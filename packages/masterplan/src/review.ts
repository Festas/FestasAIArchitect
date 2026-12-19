import { buildingSignature } from "./buildings/index.js";
import { kitFit, kitMismatch } from "./biome.js";
import { siteShares } from "./biome-site.js";
import { type V2, boundsOf, boundsOverlap, cellKey, dist, pointInPolygon, polygonArea, polygonCentroid, polygonsOverlap, signedDistance } from "./geo.js";
import { type BuildingEl, type Element, type MasterPlan, type MonumentEl, type PlanReview, type PlazaEl, type RoadEl } from "./plan.js";
import type { Heightfield } from "./terrain.js";
import { buildRoadIdx, doorPoint, facingOf, pathLength, roadGraph, samplePath } from "./archetypes/roadnet.js";

type Defect = PlanReview["defects"][number];

/** Monument kinds that are made of a road-like axis and so may be crossed by roads. */
const LINEAR_MONUMENTS = new Set(["obelisk_avenue", "torii_avenue", "colonnade", "gatehouse", "amphitheater"]);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const r2 = (v: number) => Math.round(v * 100) / 100;
const ids = (list: string[], n = 4) => list.slice(0, n).join(", ") + (list.length > n ? ` +${list.length - n}` : "");

/** Distance of a bearing (degrees) from the nearest compass axis, 0..45. */
export const axisGap = (deg: number) => { const m = ((deg % 90) + 90) % 90; return Math.min(m, 90 - m); };

/** Share (0..1) of the road length that runs within `tol` degrees of a compass axis. */
export function roadAxisShare(plan: MasterPlan, tol = 8): number {
  let total = 0, axis = 0;
  for (const e of plan.elements) {
    if (e.type !== "road") continue;
    const pts = e.path as V2[], n = e.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!, l = dist(a, b);
      if (l < 0.5) continue;
      total += l;
      if (axisGap(Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180 / Math.PI) <= tol) axis += l;
    }
  }
  return total > 0 ? axis / total : 0;
}

interface Solid { el: BuildingEl | MonumentEl; i: number; poly: V2[]; box: ReturnType<typeof boundsOf>; building: boolean }

/** Number of unit cells that lie inside both polygons. */
function overlapCells(a: readonly V2[], b: readonly V2[]): number {
  const ba = boundsOf(a), bb = boundsOf(b);
  const x0 = Math.max(Math.floor(ba.minX), Math.floor(bb.minX)), x1 = Math.min(Math.ceil(ba.maxX), Math.ceil(bb.maxX));
  const z0 = Math.max(Math.floor(ba.minZ), Math.floor(bb.minZ)), z1 = Math.min(Math.ceil(ba.maxZ), Math.ceil(bb.maxZ));
  let n = 0;
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
    const p: V2 = [x + 0.5, z + 0.5];
    if (pointInPolygon(p, a) && pointInPolygon(p, b)) n++;
  }
  return n;
}

const sev = (value: number, lo: number, mid: number, hi: number) => value >= hi ? 3 : value >= mid ? 2 : value >= lo ? 1 : 0;

/**
 * Deterministic critique of a plan against the terrain. Scores 0..10 from measured metrics (no model involved):
 * variety, non-orthogonality, hierarchy, connectivity, terrain fit, earthworks, density gradient, focal point,
 * green/farm ratio, overlap and access. Defect codes: orthogonal, flat_hierarchy, isolated, dead_end, back_door,
 * overlap, wet_plot, steep_plot, earthworks, wet_road, no_focus, flat_density, sparse, monotone, repetition, outside,
 * no_gates, no_districts, style_mismatch.
 */
export function reviewPlan(plan: MasterPlan, hf: Heightfield): PlanReview {
  const defects: Defect[] = [], strengths: string[] = [], metrics: Record<string, number> = {};
  const els = plan.elements;
  const R = plan.radius, C = plan.center, discArea = Math.PI * R * R;
  const buildings = els.map((e, i) => ({ e, i })).filter((x): x is { e: BuildingEl; i: number } => x.e.type === "building");
  const monuments = els.map((e, i) => ({ e, i })).filter((x): x is { e: MonumentEl; i: number } => x.e.type === "monument");
  const roads = els.map((e, i) => ({ e, i })).filter((x): x is { e: RoadEl; i: number } => x.e.type === "road");
  const plazas = els.map((e, i) => ({ e, i })).filter((x): x is { e: PlazaEl; i: number } => x.e.type === "plaza");
  const add = (code: string, severity: number, detail: string) => { if (severity > 0) defects.push({ code, severity, detail: detail.slice(0, 200) }); };
  metrics.buildings = buildings.length;
  metrics.monuments = monuments.length;
  metrics.roads = roads.length;
  metrics.elements = els.length;
  metrics.radius = R;

  // Orthogonality: road bearings (length weighted) and building yaws.
  const roadShare = roadAxisShare(plan);
  let yawAxis = 0;
  for (const b of buildings) if (axisGap(b.e.yaw) <= 8) yawAxis++;
  const yawShare = buildings.length ? yawAxis / buildings.length : 0;
  metrics.road_axis_share = r2(roadShare);
  metrics.building_axis_share = r2(yawShare);
  const ortho = buildings.length >= 8 ? roadShare * 0.6 + yawShare * 0.4 : roadShare;
  metrics.orthogonality = r2(ortho);
  if (ortho > 0.6) add("orthogonal", sev(ortho, 0.6, 0.72, 0.85), `Layout is grid-like: ${Math.round(roadShare * 100)}% of road length and ${Math.round(yawShare * 100)}% of buildings sit on the 0/90 axes. Curve, fan or diagonalize streets and turn buildings to face them.`);
  else if (ortho < 0.4 && roads.length > 3) strengths.push("Streets and buildings follow curved and diagonal lines rather than a grid.");

  // Curvature and hierarchy.
  let sinSum = 0, sinW = 0, roadLen = 0;
  const widths = new Set<number>(), kinds = new Set<string>();
  for (const { e } of roads) {
    const pts = e.path as V2[], len = pathLength(pts, e.closed), chord = e.closed ? len : dist(pts[0]!, pts[pts.length - 1]!);
    roadLen += len;
    widths.add(e.width);
    kinds.add(e.kind);
    if (len >= 30 && chord > 5) { sinSum += len / chord * len; sinW += len; }
  }
  metrics.road_length = Math.round(roadLen);
  metrics.sinuosity = r2(sinW ? sinSum / sinW : 1);
  metrics.road_kinds = kinds.size;
  if (roads.length >= 8 && kinds.size < 2) add("flat_hierarchy", 1, "All roads have the same kind; add a main avenue or street plus lanes so the network has a hierarchy.");
  else if (kinds.size >= 3) strengths.push(`Road hierarchy uses ${kinds.size} kinds (${[...kinds].join(", ")}).`);

  // Connectivity and access.
  const idx = buildRoadIdx(plan), graph = roadGraph(plan, idx);
  const mainOf = (i: number) => graph.comp[i] === graph.main;
  let reach = 0, facing = 0, withRoad = 0;
  const cut: string[] = [], turned: string[] = [];
  for (const { e } of buildings) {
    const door = doorPoint(e.at as V2, e.yaw, e.poly as V2[]);
    const hit = idx.nearest(door, 8);
    const plazaHit = !hit ? plazas.find(p => pointInPolygon(door, p.e.poly as V2[]) || dist(polygonCentroid(p.e.poly as V2[]), door) < Math.sqrt(polygonArea(p.e.poly as V2[])) * 0.7 + 6) : undefined;
    if ((hit && mainOf(hit.road)) || (plazaHit && mainOf(plazaHit.i))) reach++; else cut.push(e.id);
    const near = idx.nearest(e.at as V2, 16);
    if (near) {
      withRoad++;
      const f = facingOf(e.yaw), to = [near.point[0] - e.at[0], near.point[1] - e.at[1]], l = Math.hypot(to[0]!, to[1]!) || 1;
      if (f[0] * to[0]! / l + f[1] * to[1]! / l > 0.25) facing++; else turned.push(e.id);
    }
  }
  metrics.reach_share = r2(buildings.length ? reach / buildings.length : 1);
  metrics.facing_share = r2(withRoad ? facing / withRoad : 1);
  if (buildings.length) {
    const lost = cut.length / buildings.length;
    if (cut.length) add("isolated", sev(lost, 0.0001, 0.06, 0.2), `${cut.length} building(s) have no road or plaza within 8 blocks of their door that joins the main network (${ids(cut)}). Add lanes to them or move them to a street.`);
    else strengths.push("Every building is connected to the road network.");
    if (withRoad >= 6 && turned.length / withRoad > 0.3) add("back_door", sev(turned.length / withRoad, 0.3, 0.45, 0.65), `${turned.length} building(s) face away from the nearest road (${ids(turned)}). Rotate them so doors face the street.`);
    else if (withRoad >= 6) strengths.push("Doors face the streets.");
  }
  const gateCut: string[] = [];
  plan.gates.forEach((g, k) => { const h = idx.nearest(g.at as V2, 14); if (!h || !mainOf(h.road)) gateCut.push(`gate ${k + 1}`); });
  if (gateCut.length) add("isolated", 2, `${gateCut.join(", ")} not connected to the main road network.`);
  if (R >= 60 && !plan.gates.length) add("no_gates", 1, "No gates are declared, so the settlement has no long-distance connections.");
  const ends = graph.deadEnds.filter(d => {
    const road = els[d.road] as RoadEl;
    if (road.kind === "trail" || road.kind === "lane" || dist(d.at, C) > R * 0.82) return false;
    if (plan.gates.some(g => dist(g.at as V2, d.at) < 24)) return false;
    return !monuments.some(m => signedDistance(d.at, m.e.poly as V2[]) < 8) && !plazas.some(p => signedDistance(d.at, p.e.poly as V2[]) < 8);
  });
  metrics.dead_ends = ends.length;
  if (ends.length > 3) add("dead_end", sev(ends.length, 4, 8, 14), `${ends.length} avenues/streets end in the open without a plaza or junction (${ids(ends.map(d => els[d.road]!.id))}).`);

  // Overlaps.
  const solids: Solid[] = [...buildings.map(b => ({ el: b.e, i: b.i, building: true })), ...monuments.map(m => ({ el: m.e, i: m.i, building: false }))]
    .map(s => ({ ...s, poly: s.el.poly as V2[], box: boundsOf(s.el.poly as V2[]) }));
  const grid = new Map<number, Solid[]>();
  for (const s of solids) {
    for (let x = Math.floor(s.box.minX / 24); x <= Math.floor(s.box.maxX / 24); x++) for (let z = Math.floor(s.box.minZ / 24); z <= Math.floor(s.box.maxZ / 24); z++) {
      const k = cellKey(x, z), l = grid.get(k);
      if (l) l.push(s); else grid.set(k, [s]);
    }
  }
  const pairs = new Set<string>(), clash: string[] = [];
  let overlapArea = 0;
  for (const list of grid.values()) {
    for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++) {
      const p = list[a]!, q = list[b]!, key = p.i < q.i ? `${p.i}:${q.i}` : `${q.i}:${p.i}`;
      if (pairs.has(key) || !boundsOverlap(p.box, q.box) || !polygonsOverlap(p.poly, q.poly)) continue;
      pairs.add(key);
      const cells = overlapCells(p.poly, q.poly);
      if (cells < 2 && p.building && q.building) continue;
      overlapArea += cells;
      clash.push(`${p.el.id}/${q.el.id}`);
    }
  }
  const roadHits: string[] = [];
  for (const b of buildings) {
    const poly = b.e.poly as V2[];
    let inside = 0;
    const probes = [polygonCentroid(poly), ...poly];
    for (const p of probes) { const h = idx.nearest(p, 0.5); if (h && h.edge < -0.3) inside++; }
    if (inside >= 2) roadHits.push(b.e.id);
  }
  for (const m of monuments) {
    if (LINEAR_MONUMENTS.has(m.e.kind)) continue;
    const poly = m.e.poly as V2[], box = boundsOf(poly);
    for (const { e, i } of roads) {
      if (e.kind === "processional" || e.kind === "causeway") continue;
      const pts = e.path as V2[];
      if (!boundsOverlap(box, boundsOf(pts))) continue;
      const inner = samplePath(pts, 4, e.closed).filter(p => pointInPolygon(p, poly) && dist(p, m.e.at as V2) < Math.sqrt(polygonArea(poly)) * 0.3);
      if (inner.length >= 2) roadHits.push(`${els[i]!.id}x${m.e.id}`);
    }
  }
  metrics.overlap_pairs = clash.length;
  metrics.overlap_area = Math.round(overlapArea);
  metrics.road_clashes = roadHits.length;
  const clashCount = clash.length + roadHits.length;
  if (clashCount) add("overlap", sev(clashCount / Math.max(8, buildings.length) * 100, 0.01, 3, 10), `${clash.length} footprint overlap(s) (${ids(clash)}) and ${roadHits.length} building/road clash(es) (${ids(roadHits)}). Move or remove them.`);
  else if (solids.length > 4) strengths.push("No footprints overlap each other or the roads.");

  // Terrain fit.
  const wetB: string[] = [], steepB: string[] = [];
  let work = 0, cellsTotal = 0;
  for (const b of buildings) {
    const poly = b.e.poly as V2[], box = boundsOf(poly);
    const hs: number[] = [];
    let wet = 0, slope = 0;
    for (let x = Math.floor(box.minX); x <= Math.ceil(box.maxX); x++) for (let z = Math.floor(box.minZ); z <= Math.ceil(box.maxZ); z++) {
      if (!pointInPolygon([x + 0.5, z + 0.5], poly)) continue;
      hs.push(hf.groundAt(x, z));
      slope += hf.slope(x, z);
      if (hf.wetAt(x, z)) wet++;
    }
    if (!hs.length) continue;
    const sorted = [...hs].sort((p, q) => p - q), med = sorted[sorted.length >> 1]!;
    let dev = 0;
    for (const h of hs) dev += Math.abs(h - med);
    work += dev;
    cellsTotal += hs.length;
    if (wet > 0) wetB.push(b.e.id);
    if (sorted.at(-1)! - sorted[0]! > 6 || slope / hs.length > 0.9) steepB.push(b.e.id);
  }
  const wetM: string[] = [];
  for (const m of monuments) {
    const box = boundsOf(m.e.poly as V2[]);
    let n = 0, wet = 0;
    for (let x = Math.floor(box.minX); x <= box.maxX; x += 3) for (let z = Math.floor(box.minZ); z <= box.maxZ; z += 3) {
      if (!pointInPolygon([x + 0.5, z + 0.5], m.e.poly as V2[])) continue;
      n++;
      if (hf.wetAt(x, z)) wet++;
    }
    if (n && wet / n > 0.3 && m.e.kind !== "lighthouse") wetM.push(m.e.id);
  }
  metrics.wet_plots = wetB.length + wetM.length;
  metrics.steep_plots = steepB.length;
  const perCell = cellsTotal ? work / cellsTotal : 0;
  metrics.earthwork_per_cell = r2(perCell);
  if (wetB.length || wetM.length) add("wet_plot", sev((wetB.length + wetM.length * 4) / Math.max(10, buildings.length) * 100, 0.01, 2, 8), `${wetB.length} building(s) and ${wetM.length} monument(s) stand on water (${ids([...wetB, ...wetM])}). Shift them to dry ground.`);
  if (steepB.length) add("steep_plot", sev(steepB.length / Math.max(10, buildings.length) * 100, 2, 8, 20), `${steepB.length} building(s) sit on steep ground (${ids(steepB)}); they need big cuts. Move them to gentler slopes or terrace them.`);
  if (perCell > 1.8) add("earthworks", perCell > 3.2 ? 3 : perCell > 2.4 ? 2 : 1, `Footprints need about ${perCell.toFixed(1)} blocks of cut/fill per column on average; favour flatter plots or follow the contours.`);
  let wetLen = 0;
  for (const { e } of roads) {
    if (e.kind === "causeway") continue;
    const pts = samplePath(e.path as V2[], 4, e.closed);
    for (const p of pts) if (hf.wetAt(p[0], p[1])) wetLen += 4;
  }
  metrics.wet_road_length = Math.round(wetLen);
  if (roadLen > 0 && wetLen / roadLen > 0.12) add("wet_road", sev(wetLen / roadLen, 0.12, 0.25, 0.4), `${Math.round(wetLen)} blocks of road run over water and would need long bridges. Reroute along the shore.`);

  // Focus, density, green space.
  const CIVIC = new Set(["church", "cathedral", "chapel", "townhall", "guildhall", "temple_small", "shrine", "library", "windmill", "watchtower", "tower_house", "inn", "tavern"]);
  const landmarks = [
    ...monuments.map(m => ({ at: m.e.at as V2 })),
    ...plazas.filter(p => polygonArea(p.e.poly as V2[]) >= 30).map(p => ({ at: polygonCentroid(p.e.poly as V2[]) })),
    ...els.filter(e => e.type === "park" && polygonArea(e.poly as V2[]) >= 150).map(e => ({ at: polygonCentroid((e as { poly: V2[] }).poly) })),
    ...buildings.filter(b => CIVIC.has(b.e.spec.role) && b.e.spec.role !== "windmill").map(b => ({ at: b.e.at as V2 }))
  ];
  const focusDist = landmarks.length ? Math.min(...landmarks.map(l => dist(l.at, C))) / R : 1;
  metrics.focus_distance = r2(focusDist);
  if (R >= 70 && buildings.length >= 20 && focusDist > 0.5) add("no_focus", focusDist > 0.8 ? 3 : 2, "No monument or plaza anchors the core of the plan. Add a market square, a monument or a church near the centre.");
  else if (landmarks.length && focusDist <= 0.35) strengths.push("A landmark anchors the core of the plan.");
  const ring = [0, 0, 0];
  for (const b of buildings) ring[Math.min(2, Math.floor(dist(b.e.at as V2, C) / R * 3))]!++;
  const inner = ring[0]! / (Math.PI / 9), outer = ring[2]! / (Math.PI * 5 / 9);
  metrics.density_gradient = r2(outer > 0 ? inner / outer : inner > 0 ? 9 : 1);
  if (buildings.length >= 60 && inner < outer * 1.1) add("flat_density", inner < outer * 0.7 ? 2 : 1, "Buildings are not denser in the core than at the edge; pack the centre and thin the outskirts.");
  let green = 0, plazaArea = 0, footprint = 0, monumentArea = 0;
  for (const e of els) {
    if (e.type === "field" || e.type === "park" || e.type === "grove") green += polygonArea(e.poly as V2[]);
    else if (e.type === "plaza") plazaArea += polygonArea(e.poly as V2[]);
    else if (e.type === "building") footprint += polygonArea(e.poly as V2[]);
    else if (e.type === "monument") monumentArea += polygonArea(e.poly as V2[]);
  }
  let roadArea = 0;
  for (const { e } of roads) roadArea += pathLength(e.path as V2[], e.closed) * e.width;
  const used = (green + plazaArea + footprint + monumentArea + roadArea) / discArea;
  metrics.green_share = r2(green / discArea);
  metrics.coverage = r2(used);
  if (R >= 50 && used < 0.22) add("sparse", used < 0.1 ? 3 : used < 0.16 ? 2 : 1, `Only ${Math.round(used * 100)}% of the plan disc is used. Add fields, groves, parks and infill or shrink the radius.`);
  if (R >= 60 && green / discArea > 0.12 && green / discArea < 0.8) strengths.push(`Green and farm land covers ${Math.round(green / discArea * 100)}% of the plan.`);

  // Variety.
  const roleCount = new Map<string, number>(), sigs = new Set<string>(), sigOf = new Map<number, string>();
  const areas: number[] = [];
  for (const b of buildings) {
    roleCount.set(b.e.spec.role, (roleCount.get(b.e.spec.role) ?? 0) + 1);
    const s = buildingSignature(b.e.spec);
    sigs.add(s);
    sigOf.set(b.i, s);
    areas.push(polygonArea(b.e.poly as V2[]));
  }
  let entropy = 0;
  for (const c of roleCount.values()) { const p = c / Math.max(1, buildings.length); entropy -= p * Math.log2(p); }
  const roleEntropy = roleCount.size > 1 ? entropy / Math.log2(roleCount.size) : 0;
  const mean = areas.reduce((s, v) => s + v, 0) / Math.max(1, areas.length);
  const cv = mean > 0 ? Math.sqrt(areas.reduce((s, v) => s + (v - mean) ** 2, 0) / areas.length) / mean : 0;
  const sigShare = buildings.length ? sigs.size / buildings.length : 1;
  metrics.role_kinds = roleCount.size;
  metrics.role_entropy = r2(roleEntropy);
  metrics.plot_variation = r2(cv);
  metrics.signature_share = r2(sigShare);
  if (buildings.length >= 20) {
    const fewSigs = sigs.size < 6 + buildings.length * 0.04;
    if (roleCount.size < 4 || cv < 0.18 || fewSigs) add("monotone", sev((roleCount.size < 4 ? 1 : 0) + (cv < 0.18 ? 1 : 0) + (fewSigs ? 1 : 0), 1, 2, 3), `Buildings are too alike: ${roleCount.size} roles, footprint variation ${cv.toFixed(2)}, ${sigs.size} distinct silhouettes for ${buildings.length} buildings.`);
    else if (roleCount.size >= 7 && sigShare > 0.35) strengths.push(`${roleCount.size} building roles and ${sigs.size} distinct silhouettes.`);
  }
  let repeats = 0;
  const bgrid = new Map<number, number[]>();
  buildings.forEach((b, n) => { const k = cellKey(Math.floor(b.e.at[0] / 12), Math.floor(b.e.at[1] / 12)); const l = bgrid.get(k); if (l) l.push(n); else bgrid.set(k, [n]); });
  buildings.forEach((b, n) => {
    const cx = Math.floor(b.e.at[0] / 12), cz = Math.floor(b.e.at[1] / 12);
    for (let x = cx - 1; x <= cx + 1; x++) for (let z = cz - 1; z <= cz + 1; z++) {
      for (const m of bgrid.get(cellKey(x, z)) ?? []) {
        if (m === n) continue;
        const o = buildings[m]!;
        if (dist(o.e.at as V2, b.e.at as V2) < 12 && sigOf.get(o.i) === sigOf.get(b.i) && b.e.spec.role !== "hut") { repeats++; return; }
      }
    }
  });
  const repeatShare = buildings.length ? repeats / buildings.length : 0;
  metrics.repeat_share = r2(repeatShare);
  if (buildings.length >= 20 && repeatShare > 0.4) add("repetition", sev(repeatShare, 0.4, 0.55, 0.7), `${Math.round(repeatShare * 100)}% of buildings have an identical neighbour within 12 blocks. Re-roll seeds and roles within districts.`);

  // Extent and structure.
  const outside: string[] = [];
  for (const e of els) {
    const pts: V2[] = "poly" in e ? e.poly as V2[] : "path" in e ? e.path as V2[] : [];
    if (pts.some(p => dist(p, C) > R * 1.08 + 4)) outside.push(e.id);
  }
  if (outside.length) add("outside", sev(outside.length, 1, 6, 20), `${outside.length} element(s) lie beyond the plan radius (${ids(outside)}).`);
  if (R >= 100 && plan.districts.length < 2) add("no_districts", 1, "Large plan without districts; declare quarters with roles and kits.");
  metrics.districts = plan.districts.length;
  metrics.gates = plan.gates.length;
  metrics.area_blocks = Math.round(discArea);

  // Style: a kit of another climate (sandstone in green land) is never acceptable, however well the layout works.
  // That covers the kit each building was designed in, not only the labels of the plan and its districts.
  const shares = siteShares(hf, C, Math.max(24, R), 10);
  const builtIn = new Map<string, number>();
  for (const e of els) if (e.type === "building") builtIn.set(e.spec.kit, (builtIn.get(e.spec.kit) ?? 0) + 1);
  const kits = [...new Set([plan.kit, ...plan.districts.map(d => d.kit), ...builtIn.keys()])];
  const worst = kits.reduce((m, k) => Math.min(m, kitFit(k, shares)), 1);
  metrics.kit_fit = r2(kitFit(plan.kit, shares));
  const mismatch = kits.map(k => {
    const why = kitMismatch(k, shares), houses = builtIn.get(k);
    return why !== undefined && houses ? `${why} Betrifft ${houses} Gebäude.` : why;
  }).find(m => m !== undefined);
  if (mismatch) add("style_mismatch", worst === 0 ? 3 : 1, mismatch);

  // Score.
  const weight: Record<string, number> = {
    orthogonal: 1.1, flat_hierarchy: 0.3, isolated: 0.9, dead_end: 0.3, back_door: 0.4, overlap: 0.9, wet_plot: 0.6, steep_plot: 0.35, earthworks: 0.45,
    wet_road: 0.4, no_focus: 0.8, flat_density: 0.3, sparse: 0.7, monotone: 0.6, repetition: 0.45, outside: 0.6, no_gates: 0.3, no_districts: 0.3,
    style_mismatch: 1.4
  };
  let score = 10;
  for (const d of defects) score -= d.severity * (weight[d.code] ?? 0.4);
  if (defects.length === 0) strengths.push("No structural defects found.");
  return { score: r2(clamp(score, 0, 10)), metrics, defects: defects.slice(0, 24), strengths: strengths.slice(0, 8).map(s => s.slice(0, 160)) };
}

/** Plain-text digest of a review for prompts. */
export function describeReview(review: PlanReview): string {
  const lines = [`score ${review.score.toFixed(1)}/10`];
  for (const d of review.defects) lines.push(`- [${d.severity}] ${d.code}: ${d.detail}`);
  for (const s of review.strengths) lines.push(`+ ${s}`);
  return lines.join("\n");
}

export type { Element };
