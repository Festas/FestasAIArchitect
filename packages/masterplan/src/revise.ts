import { type V2, add, boundsOf, dist, lerp2, mul, norm, perp, pointInPolygon, sub } from "./geo.js";
import { gateKits, siteShares } from "./biome-site.js";
import { MasterPlanSchema, type BuildingEl, type Element, type MasterPlan, type MonumentEl, type PlanReview, type RoadEl } from "./plan.js";
import { Rng, hash } from "./rng.js";
import type { Heightfield } from "./terrain.js";
import { buildRoadIdx, doorPoint, roadGraph, samplePath, yawFacing, facingOf, type RoadIdx } from "./archetypes/roadnet.js";

const round2 = (v: number) => Math.round(v * 100) / 100;
const centroid = (poly: readonly V2[]): V2 => { let x = 0, z = 0; for (const p of poly) { x += p[0]; z += p[1]; } return [x / poly.length, z / poly.length]; };
const rotAround = (poly: readonly V2[], c: V2, deg: number): V2[] => {
  const a = deg * Math.PI / 180, cs = Math.cos(a), sn = Math.sin(a);
  return poly.map(p => [round2(c[0] + (p[0] - c[0]) * cs - (p[1] - c[1]) * sn), round2(c[1] + (p[0] - c[0]) * sn + (p[1] - c[1]) * cs)] as V2);
};
const wrapYaw = (d: number) => { while (d > 180) d -= 360; while (d < -180) d += 360; return d; };

function overlapCells(a: readonly V2[], b: readonly V2[]): number {
  const ba = boundsOf(a), bb = boundsOf(b);
  const x0 = Math.max(Math.floor(ba.minX), Math.floor(bb.minX)), x1 = Math.min(Math.ceil(ba.maxX), Math.ceil(bb.maxX));
  const z0 = Math.max(Math.floor(ba.minZ), Math.floor(bb.minZ)), z1 = Math.min(Math.ceil(ba.maxZ), Math.ceil(bb.maxZ));
  let n = 0;
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) if (pointInPolygon([x + 0.5, z + 0.5], a) && pointInPolygon([x + 0.5, z + 0.5], b)) n++;
  return n;
}

const keepNote = (chronicle: string[], note: string) => {
  const out = chronicle.filter(l => !l.startsWith("Revision "));
  while (out.length >= 12) out.pop();
  out.push(note.slice(0, 200));
  return out;
};

/**
 * Apply deterministic repairs for the defects of `review` (move or drop overlapping elements, add connecting lanes,
 * re-roll monotone buildings, turn doors towards streets, clear water and steep plots, restyle a kit of another climate ...)
 * and return a new plan with
 * `revision + 1`. `step` varies the strategy between rounds: later rounds nudge further, drop sooner and re-roll more.
 */
export function revisePlan(plan: MasterPlan, review: PlanReview, hf: Heightfield, step: number): MasterPlan {
  const rng = new Rng(hash(plan.seed, plan.revision * 131 + step * 17 + 5));
  const codes = new Set(review.defects.map(d => d.code));
  const els: (Element | null)[] = plan.elements.map(e => JSON.parse(JSON.stringify(e)) as Element);
  const R = plan.radius, C = plan.center;
  const notes: string[] = [];
  const dropped = new Set<number>();
  const reach = 1 + step * 0.45;
  let serial = 0;
  const newId = (p: string) => `${p}${(plan.revision + 1).toString(36)}${step}_${serial++}`.slice(0, 24);
  const live = () => els.map((e, i) => ({ e, i })).filter((x): x is { e: Element; i: number } => x.e !== null);
  const drop = (i: number) => { els[i] = null; dropped.add(i); };
  const idxNow = () => buildRoadIdx({ ...plan, elements: live().map(x => x.e) });
  // Mirrors the critic: any wet column, a height range above 6 or an average slope above 0.9 is a bad plot; `margin` demands better for a new spot.
  const footprintBad = (poly: readonly V2[], margin = 1): { bad: boolean; wet: boolean } => {
    let wet = 0, slope = 0, n = 0, lo = Infinity, hi = -Infinity;
    const b = boundsOf(poly);
    for (let x = Math.floor(b.minX); x <= Math.ceil(b.maxX); x++) for (let z = Math.floor(b.minZ); z <= Math.ceil(b.maxZ); z++) {
      if (!pointInPolygon([x + 0.5, z + 0.5], poly)) continue;
      n++;
      const h = hf.groundAt(x, z);
      lo = Math.min(lo, h); hi = Math.max(hi, h); slope += hf.slope(x, z);
      if (hf.wetAt(x, z)) wet++;
    }
    return { wet: wet > 0, bad: wet > 0 || (n > 0 && (hi - lo > 6 * margin || slope / n > 0.9 * margin)) };
  };
  const moveEl = (e: BuildingEl | MonumentEl, to: V2) => {
    const d: V2 = [to[0] - e.at[0], to[1] - e.at[1]];
    e.at = [round2(to[0]), round2(to[1])];
    e.poly = e.poly.map(p => [round2(p[0] + d[0]), round2(p[1] + d[1])] as V2);
  };
  const solidRoad = (poly: readonly V2[], roads: RoadIdx): boolean => {
    let hits = 0;
    const c = centroid(poly);
    for (const p of [c, ...poly]) { const h = roads.nearest(p, 12); if (h && h.edge < 0.2) hits++; }
    return hits >= 2;
  };

  // Outside the plan disc.
  if (codes.has("outside")) {
    let n = 0;
    for (const { e, i } of live()) if ((e.type === "building" || e.type === "monument") && dist(e.at as V2, C) > R - 1) { drop(i); n++; }
    if (n) notes.push(`dropped ${n} outside`);
  }

  // Wet or steep plots: slide to the nearest dry, gentle spot, otherwise drop the building.
  if (codes.has("wet_plot") || codes.has("steep_plot")) {
    let moved = 0, gone = 0;
    for (const { e, i } of live()) {
      if (e.type !== "building") continue;
      if (!footprintBad(e.poly as V2[]).bad) continue;
      let ok = false;
      for (let r = 3; r <= 22 * reach && !ok; r += 3) for (let k = 0; k < 8 && !ok; k++) {
        const a = k * Math.PI / 4 + rng.range(0, 0.4), to: V2 = [e.at[0] + Math.cos(a) * r, e.at[1] + Math.sin(a) * r];
        const probe = { ...e, at: to as V2, poly: (e.poly as V2[]).map(p => [p[0] + to[0] - e.at[0], p[1] + to[1] - e.at[1]] as V2) };
        if (!footprintBad(probe.poly, 0.8).bad && dist(to, C) < R - 4) { moveEl(e, to); ok = true; moved++; }
      }
      if (!ok) { drop(i); gone++; }
    }
    if (moved || gone) notes.push(`moved ${moved}, dropped ${gone} wet/steep plots`);
  }

  // Building overlaps and building/road clashes: nudge apart, else drop the lower-priority one.
  if (codes.has("overlap")) {
    const roads = idxNow();
    const b = live().filter(x => x.e.type === "building" || x.e.type === "monument");
    let moved = 0, gone = 0;
    for (let a = 0; a < b.length; a++) {
      const A = b[a]!;
      if (!els[A.i]) continue;
      for (let c = a + 1; c < b.length; c++) {
        const B = b[c]!;
        if (!els[B.i] || !els[A.i]) continue;
        const ea = A.e as BuildingEl | MonumentEl, eb = B.e as BuildingEl | MonumentEl;
        if (dist(ea.at as V2, eb.at as V2) > 70 || overlapCells(ea.poly as V2[], eb.poly as V2[]) < 3) continue;
        const loser = ea.type === "monument" && eb.type === "building" ? B : eb.type === "monument" && ea.type === "building" ? A : ea.priority >= eb.priority ? B : A;
        const el = loser.e as BuildingEl | MonumentEl, other = (loser === A ? eb : ea);
        if (el.type === "monument") continue;
        const away = norm(sub(el.at as V2, other.at as V2));
        let fixed = false;
        for (let k = 1; k <= 4 && !fixed; k++) {
          const to = add(el.at as V2, mul(Math.hypot(away[0], away[1]) < 1e-6 ? [1, 0] : away, 3 * k * reach));
          const probe = (el.poly as V2[]).map(p => [p[0] + to[0] - el.at[0], p[1] + to[1] - el.at[1]] as V2);
          if (overlapCells(probe, other.poly as V2[]) === 0 && !solidRoad(probe, roads) && !footprintBad(probe).wet && dist(to, C) < R - 4) { moveEl(el, to); fixed = true; moved++; }
        }
        if (!fixed) { drop(loser.i); gone++; }
      }
    }
    for (const { e, i } of live()) {
      if (e.type !== "building" || !solidRoad(e.poly as V2[], roads)) continue;
      const c = centroid(e.poly as V2[]), h = roads.nearest(c, 20);
      let fixed = false;
      if (h) for (let k = 1; k <= 4 && !fixed; k++) {
        const dir = norm(sub(c, h.point)), to = add(e.at as V2, mul(dir, (h.hw + 1.5) * 0.5 * k + 1));
        const probe = (e.poly as V2[]).map(p => [p[0] + to[0] - e.at[0], p[1] + to[1] - e.at[1]] as V2);
        if (!solidRoad(probe, roads) && !footprintBad(probe).wet) { moveEl(e, to); fixed = true; moved++; }
      }
      if (!fixed) { drop(i); gone++; }
    }
    if (moved || gone) notes.push(`resolved overlaps (${moved} moved, ${gone} dropped)`);
  }

  // Doors that face away from the street.
  if (codes.has("back_door") || codes.has("orthogonal")) {
    const roads = idxNow();
    let turned = 0;
    for (const { e } of live()) {
      if (e.type !== "building") continue;
      const h = roads.nearest(e.at as V2, 24);
      if (!h) continue;
      const want = yawFacing(norm(sub(h.point, e.at as V2))), f = facingOf(e.yaw), toRoad = norm(sub(h.point, e.at as V2));
      const faces = f[0] * toRoad[0] + f[1] * toRoad[1] > 0.45;
      if (!faces && !(h.edge > 24)) {
        const jitter = rng.range(-9, 9), yaw = wrapYaw(want + jitter);
        e.poly = rotAround(e.poly as V2[], e.at as V2, wrapYaw(yaw - e.yaw));
        e.yaw = round2(yaw);
        e.access = [round2(h.point[0]), round2(h.point[1])];
        turned++;
      } else if (codes.has("orthogonal")) {
        const off = ((e.yaw % 90) + 90) % 90;
        if (Math.min(off, 90 - off) < 6) { const d = rng.sign() * rng.range(7, 16); e.poly = rotAround(e.poly as V2[], e.at as V2, d); e.yaw = round2(wrapYaw(e.yaw + d)); turned++; }
      }
    }
    if (turned) notes.push(`turned ${turned} buildings to the street`);
  }

  // Isolated buildings and gates: lanes to the main network.
  if (codes.has("isolated") || codes.has("dead_end")) {
    const snapshot = { ...plan, elements: live().map(x => x.e) };
    const roads = buildRoadIdx(snapshot);
    const g = roadGraph(snapshot, roads);
    const liveIdx = live();
    const mainEls = new Set<number>();
    liveIdx.forEach((x, k) => { if (g.comp[k] === g.main) mainEls.add(k); });
    const nearestMain = (p: V2, max: number) => {
      let best: { point: V2; d: number } | undefined;
      for (const k of mainEls) {
        const e = liveIdx[k]!.e;
        if (e.type !== "road") continue;
        const pts = e.path as V2[];
        for (let s = 0; s + 1 < pts.length; s++) {
          const a = pts[s]!, b = pts[s + 1]!, ab = sub(b, a), l2 = ab[0] * ab[0] + ab[1] * ab[1] || 1;
          const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / l2)), q: V2 = [a[0] + ab[0] * t, a[1] + ab[1] * t], d = dist(p, q);
          if (d < max && (!best || d < best.d)) best = { point: q, d };
        }
      }
      return best;
    };
    let lanes = 0, gone = 0;
    const blockers = liveIdx.flatMap(x => x.e.type === "building" || x.e.type === "monument" ? [{ poly: x.e.poly as V2[], box: boundsOf(x.e.poly as V2[]) }] : []);
    const blocked = (a: V2, c: V2) => {
      const n = Math.ceil(dist(a, c) / 2);
      for (let k = 1; k < n; k++) {
        const p = lerp2(a, c, k / n);
        for (const bl of blockers) if (p[0] > bl.box.minX && p[0] < bl.box.maxX && p[1] > bl.box.minZ && p[1] < bl.box.maxZ && pointInPolygon(p, bl.poly)) return true;
      }
      return false;
    };
    const lane = (from: V2, to: V2, kind: RoadEl["kind"], width: number) => {
      const mid = add(mul(add(from, to), 0.5), mul(perp(norm(sub(to, from))), rng.range(-1, 1) * Math.min(5, dist(from, to) * 0.12)));
      if (blocked(from, mid) || blocked(mid, to)) return;
      els.push({ type: "road", id: newId("rl"), priority: 40, kind, path: [from, mid, to].map(p => [round2(p[0]), round2(p[1])] as V2), closed: false, width, lamps: "none", curb: false, smooth: 0.5 } as RoadEl);
      lanes++;
    };
    if (codes.has("isolated")) {
      // Whole road clusters that never touch the main network first: one link each, from the closest pair of points.
      const clusters = new Map<number, number[]>();
      liveIdx.forEach((x, k) => { if (x.e.type === "road" && g.comp[k] !== g.main && g.comp[k]! >= 0) (clusters.get(g.comp[k]!) ?? clusters.set(g.comp[k]!, []).get(g.comp[k]!)!).push(k); });
      for (const members of [...clusters.values()].sort((p, q) => q.length - p.length).slice(0, 8)) {
        const cands: { from: V2; to: V2; d: number }[] = [];
        for (const k of members) for (const p of samplePath((liveIdx[k]!.e as RoadEl).path as V2[], 7, false)) {
          const t = nearestMain(p, 90 * reach);
          if (t && t.d > 2.5) cands.push({ from: p, to: t.point, d: t.d });
        }
        cands.sort((p, q) => p.d - q.d);
        const before = lanes;
        for (const c of cands.slice(0, 6)) { lane(c.from, c.to, "lane", 3); if (lanes > before) break; }
        if (lanes > before) for (const k of members) mainEls.add(k);
      }
      for (let k = 0; k < liveIdx.length; k++) {
        const e = liveIdx[k]!.e;
        if (e.type !== "building") continue;
        const door = doorPoint(e.at as V2, e.yaw, e.poly as V2[]);
        const h = roads.nearest(door, 9);
        if (h && h.edge <= 8 && (g.comp[h.road] === g.main || mainEls.has(h.road))) continue;
        const target = nearestMain(door, 52 * reach);
        if (target && target.d > 3) lane(door, target.point, "lane", 2);
        else if (!target) { drop(liveIdx[k]!.i); gone++; }
      }
      for (const gate of plan.gates) {
        const h = roads.nearest(gate.at as V2, 14);
        if (h && (g.comp[h.road] === g.main || mainEls.has(h.road))) continue;
        const target = nearestMain(gate.at as V2, 120);
        if (target) lane(gate.at as V2, target.point, "street", 4);
      }
    }
    if (codes.has("dead_end")) {
      for (const d of g.deadEnds.slice(0, 6)) {
        const e = els[liveIdx[d.road]?.i ?? -1];
        if (!e || e.type !== "road" || dist(d.at, C) > R * 0.8) continue;
        const h = roads.nearest(d.at, 46, d.road);
        if (h && h.dist > 6 && g.comp[h.road] === g.main) lane(d.at, h.point, e.kind === "trail" ? "trail" : "lane", e.kind === "trail" ? 2 : 3);
      }
    }
    if (lanes || gone) notes.push(`${lanes} connecting lanes, ${gone} cut-off buildings dropped`);
  }

  // Monotone or repetitive rows: re-roll seeds, wealth and heights, and swap compatible roles on later steps.
  if (codes.has("monotone") || codes.has("repetition")) {
    const swap: Record<string, string[]> = { house: ["cottage", "townhouse", "shop"], cottage: ["house", "hut"], townhouse: ["house", "shop", "bakery"], shop: ["workshop", "bakery", "house"], workshop: ["smithy", "shop"], hut: ["cottage"] };
    let n = 0;
    for (const { e } of live()) {
      if (e.type !== "building" || !rng.chance(0.55 + 0.1 * step)) continue;
      const spec = e.spec as Record<string, unknown>;
      spec.seed = rng.int(1, 2_000_000_000);
      if (typeof spec.wealth === "number") spec.wealth = round2(Math.max(0.05, Math.min(1, spec.wealth + rng.range(-0.25, 0.25))));
      if (typeof spec.complexity === "number") spec.complexity = round2(Math.max(0.1, Math.min(1, spec.complexity + rng.range(-0.25, 0.25))));
      if (step >= 1 && typeof spec.role === "string" && swap[spec.role] && rng.chance(0.3)) spec.role = rng.pick(swap[spec.role]!);
      n++;
    }
    if (n) notes.push(`re-rolled ${n} buildings`);
  }

  // No focus: carve a market square at the heart of the built area.
  if (codes.has("no_focus")) {
    const bs = live().flatMap(x => x.e.type === "building" ? [x.e.at as V2] : []);
    const core = bs.length ? [bs.reduce((s, p) => s + p[0], 0) / bs.length, bs.reduce((s, p) => s + p[1], 0) / bs.length] as V2 : C;
    const rad = Math.min(14, 8 + R * 0.03);
    const poly: V2[] = Array.from({ length: 12 }, (_, k) => { const a = k * Math.PI / 6, rr = rad * (0.85 + 0.2 * Math.sin(k * 2.3 + step)); return [round2(core[0] + Math.cos(a) * rr), round2(core[1] + Math.sin(a) * rr)] as V2; });
    for (const { e, i } of live()) if (e.type === "building" && overlapCells(e.poly as V2[], poly) > 0) drop(i);
    els.push({ type: "plaza", id: newId("pz"), priority: 80, poly, surface: "plaza", features: ["market", "fountain", "lanterns"] } as Element);
    notes.push("added market square");
  }

  // Sparse plan: groves and orchards in the free corners.
  if (codes.has("sparse")) {
    const taken = live().map(x => x.e).filter(e => e.type !== "grove" && "poly" in e);
    let n = 0;
    for (let t = 0; t < 160 && n < 14; t++) {
      const a = rng.range(0, Math.PI * 2), r = Math.sqrt(rng.next()) * (R - 14), p: V2 = [C[0] + Math.cos(a) * r, C[1] + Math.sin(a) * r], rad = rng.range(7, 15);
      const poly: V2[] = Array.from({ length: 9 }, (_, k) => [round2(p[0] + Math.cos(k * 0.698) * rad * rng.range(0.7, 1.05)), round2(p[1] + Math.sin(k * 0.698) * rad * rng.range(0.6, 1))] as V2);
      if (hf.isKnown(p[0], p[1]) && hf.wetAt(p[0], p[1])) continue;
      if (taken.some(e => "poly" in e && dist(centroid(e.poly as V2[]), p) < 60 && overlapCells(e.poly as V2[], poly) > 0)) continue;
      if (live().some(x => x.e.type === "road" && (x.e as RoadEl).path.some(q => dist(q as V2, p) < rad + 4))) continue;
      els.push({ type: "grove", id: newId("gv"), priority: 20, poly, species: ["oak", "birch"], density: round2(rng.range(0.25, 0.55)), clearings: 0.2 } as Element);
      n++;
    }
    if (n) notes.push(`planted ${n} groves`);
  }

  const elements = els.filter((e): e is Element => e !== null).slice(0, 2500);
  // A kit of another climate is swapped for the best kit the site's biomes allow, in the plan, its districts and its buildings.
  const repaired: MasterPlan = { ...plan, elements };
  let restyled = repaired;
  if (codes.has("style_mismatch")) {
    restyled = gateKits(repaired, siteShares(hf, C, Math.max(24, R), 10));
    if (restyled.kit !== plan.kit) notes.push(`restyled ${plan.kit} as ${restyled.kit}`);
    else if (restyled !== repaired) notes.push("restyled districts and buildings");
  }
  const note = `Revision ${plan.revision + 1}: ${notes.length ? notes.join("; ") : "no repair applicable"}.`.replace(/[^\p{L}\p{M}\p{N} .,:;!?'’()\-–/&]/gu, " ");
  return MasterPlanSchema.parse({ ...plan, kit: restyled.kit, districts: restyled.districts, elements: restyled.elements, revision: plan.revision + 1, chronicle: keepNote(plan.chronicle, note), review: undefined });
}
