import { type Bounds, type V2, add, boundsOf, dist, fromAngle, insetPolygon, mul, norm, polygonArea, polygonCentroid, sub, perp, rad, deg, angleOf, lerp2 } from "../geo.js";
import { clamp, valueNoise } from "../noise.js";
import type { FieldEl } from "../plan.js";
import { Builder, OCC, TAU, round2 } from "./toolkit.js";
import { yawFacing } from "./roadnet.js";
import { plotFor } from "./town.js";

/** Keep the half-plane dot(p - mid, n) <= 0 of a polygon. */
function cut(poly: readonly V2[], mid: V2, n: V2): V2[] {
  const out: V2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const cur = poly[i]!, prev = poly[(i + poly.length - 1) % poly.length]!;
    const dc = (cur[0] - mid[0]) * n[0] + (cur[1] - mid[1]) * n[1], dp = (prev[0] - mid[0]) * n[0] + (prev[1] - mid[1]) * n[1];
    const hit = (): V2 => { const t = dp / (dp - dc); return [prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]; };
    if (dc <= 0) { if (dp > 0) out.push(hit()); out.push(cur); } else if (dp <= 0) out.push(hit());
  }
  return out;
}

/** Voronoi cells of the sites inside `bounds`, using only neighbours within `reach` (fast for hundreds of sites). */
export function voronoiCells(sites: readonly V2[], bounds: Bounds, reach: number): V2[][] {
  const cell = Math.max(8, reach / 2), grid = new Map<number, number[]>();
  const key = (x: number, z: number) => x * 100003 + z;
  sites.forEach((s, i) => {
    const k = key(Math.floor(s[0] / cell), Math.floor(s[1] / cell));
    const l = grid.get(k);
    if (l) l.push(i); else grid.set(k, [i]);
  });
  const r = Math.ceil(reach / cell);
  return sites.map((s, i) => {
    const near: { j: number; d: number }[] = [];
    const cx = Math.floor(s[0] / cell), cz = Math.floor(s[1] / cell);
    for (let x = cx - r; x <= cx + r; x++) for (let z = cz - r; z <= cz + r; z++) for (const j of grid.get(key(x, z)) ?? []) {
      if (j !== i) near.push({ j, d: dist(s, sites[j]!) });
    }
    near.sort((a, b) => a.d - b.d);
    let poly: V2[] = [[bounds.minX, bounds.minZ], [bounds.maxX, bounds.minZ], [bounds.maxX, bounds.maxZ], [bounds.minX, bounds.maxZ]];
    let far = Math.max(...poly.map(p => dist(p, s)));
    for (const { j, d } of near) {
      if (d / 2 > far) break;
      const o = sites[j]!, n = norm(sub(o, s));
      poly = cut(poly, [(s[0] + o[0]) / 2, (s[1] + o[1]) / 2], n);
      if (poly.length < 3) return [];
      far = Math.max(...poly.map(p => dist(p, s)));
    }
    return poly;
  });
}

/** Lloyd relaxation with the local Voronoi. */
export function relaxSites(sites: readonly V2[], bounds: Bounds, reach: number, iterations = 2): V2[] {
  let cur = [...sites];
  for (let it = 0; it < iterations; it++) {
    const cells = voronoiCells(cur, bounds, reach);
    cur = cells.map((c, i) => c.length >= 3 ? polygonCentroid(c) : cur[i]!);
  }
  return cur;
}

/** Variable-density dart throwing: `spacing(p)` is the wanted distance between neighbours at p. */
export function darts(b: Builder, bounds: Bounds, spacing: (p: V2) => number, accept: (p: V2) => boolean, trials: number): V2[] {
  const rng = b.rng.fork("darts"), out: V2[] = [];
  const cell = 14, grid = new Map<number, number[]>();
  const key = (x: number, z: number) => x * 100003 + z;
  let maxS = 0;
  for (let t = 0; t < trials; t++) {
    const p: V2 = [rng.range(bounds.minX, bounds.maxX), rng.range(bounds.minZ, bounds.maxZ)];
    if (!accept(p)) continue;
    const s = spacing(p);
    maxS = Math.max(maxS, s);
    const r = Math.ceil(Math.max(s, maxS) / cell);
    const cx = Math.floor(p[0] / cell), cz = Math.floor(p[1] / cell);
    let ok = true;
    for (let x = cx - r; x <= cx + r && ok; x++) for (let z = cz - r; z <= cz + r && ok; z++) {
      for (const j of grid.get(key(x, z)) ?? []) if (dist(out[j]!, p) < (s + spacing(out[j]!)) * 0.5) { ok = false; break; }
    }
    if (!ok) continue;
    const k = key(cx, cz), l = grid.get(k);
    if (l) l.push(out.length); else grid.set(k, [out.length]);
    out.push(p);
  }
  return out;
}

const NEAR_CROPS: FieldEl["crop"][] = ["carrots", "potatoes", "beetroots", "wheat", "orchard", "pumpkin", "wheat", "melon"];
const MID_CROPS: FieldEl["crop"][] = ["wheat", "wheat", "hay", "carrots", "beetroots", "potatoes", "orchard", "pasture", "meadow"];
const FAR_CROPS: FieldEl["crop"][] = ["pasture", "hay", "meadow", "wheat", "pasture", "orchard", "hay"];

export interface FarmOpts {
  /** Region where fields may lie. */
  inside: (p: V2) => boolean;
  bounds: Bounds;
  /** Wanted field diameter near p. */
  spacing: (p: V2) => number;
  /** Used to grade crops by distance (near town: vegetables, far: pasture). */
  town: V2;
  townRadius: number;
  maxCount?: number;
  district?: string;
  maxSlope?: number;
  /** Row angle suggestion (degrees), e.g. to follow a road; return undefined for none. */
  angleHint?: (p: V2) => number | undefined;
  hedges?: number;
  wineSlopes?: boolean;
}

function longestEdgeAngle(poly: readonly V2[]): number {
  let best = 0, ang = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, c = poly[(i + 1) % poly.length]!, l = dist(a, c);
    if (l > best) { best = l; ang = deg(angleOf(sub(c, a))); }
  }
  return ang;
}

/** Patchwork of fields: relaxed Voronoi cells with hedge gaps, varied row angles, crops graded by distance and terrain. */
export function farmland(b: Builder, o: FarmOpts): number[] {
  const rng = b.rng.fork(`farm${o.district ?? ""}`), seed = b.input.seed;
  const area = (o.bounds.maxX - o.bounds.minX) * (o.bounds.maxZ - o.bounds.minZ);
  const minS = Math.max(14, o.spacing(o.town) * 0.7);
  const sp = (p: V2) => o.spacing(p) * 0.78, edgeRng = rng.fork("edge");
  const sites0 = darts(b, o.bounds, sp, p => b.inside(p, 0) && (o.inside(p) || edgeRng.chance(0.12)), clamp(Math.round(area / (minS * minS) * 20), 800, 60000));
  if (sites0.length < 2) return [];
  const reach = Math.max(o.spacing(o.town), o.spacing([o.town[0] + o.townRadius, o.town[1]])) * 2.6;
  const sites = relaxSites(sites0, o.bounds, reach, 2);
  const cells = voronoiCells(sites, o.bounds, reach);
  const made: number[] = [];
  const limit = o.maxCount ?? 700;
  const BLOCK = OCC.ROAD | OCC.BUILDING | OCC.SOLID | OCC.WALL;
  const free = (q: V2) => b.inside(q, 1) && (b.occ.at(q[0], q[1]) & BLOCK) === 0;
  for (let i = 0; i < cells.length && made.length < limit && b.room(60); i++) {
    const site = sites[i]!;
    let poly = cells[i]!;
    if (poly.length < 3 || !o.inside(site) || !free(site)) continue;
    const pulled: V2[] = [];
    for (const v of poly) {
      let q = v, t = 1;
      for (let k = 0; k < 10 && !(free(q) && free(lerp2(site, q, 0.5 + 0.5 * 0.9))); k++) { t *= 0.88; q = lerp2(site, v, t); }
      pulled.push(q);
    }
    poly = insetPolygon(pulled, rng.range(1.2, 2.2)) ?? [];
    if (poly.length < 3) continue;
    let tries = 0;
    while (tries < 12 && (b.occ.hits(poly, BLOCK) > 1 || poly.some(q => !free(q)))) {
      const c = polygonCentroid(poly);
      poly = poly.map(p => lerp2(c, p, 0.92));
      tries++;
    }
    if (tries >= 12 || polygonArea(poly) < 70) continue;
    const plot = b.T.plot(poly, 12);
    if (plot.wet > 0.05 || plot.slope > (o.maxSlope ?? 0.6)) continue;
    const c = polygonCentroid(poly);
    const band = dist(c, o.town) / o.townRadius;
    const set = band < 0.35 ? NEAR_CROPS : band < 0.65 ? MID_CROPS : FAR_CROPS;
    let crop = set[Math.floor((valueNoise(seed + 7, c[0], c[1], 48) * 0.6 + rng.next() * 0.4) * set.length) % set.length]!;
    if (plot.slope > 0.2 && rng.chance(0.55)) crop = o.wineSlopes ? "vineyard" : "orchard";
    const slope = b.T.slope(c[0], c[1]);
    let angle: number;
    const hint = o.angleHint?.(c);
    if (slope > 0.14) angle = deg(angleOf(perp(b.T.uphill(c))));
    else if (hint !== undefined && rng.chance(0.6)) angle = hint;
    else if (rng.chance(0.6)) angle = longestEdgeAngle(poly);
    else angle = valueNoise(seed + 11, c[0], c[1], 90) * 180 - 90;
    angle += rng.range(-4, 4);
    const pasture = crop === "pasture" || crop === "meadow";
    const idx = b.field(poly, crop, angle, { fence: pasture && rng.chance(0.6), hedge: !pasture && rng.chance(o.hedges ?? 0.3), district: o.district });
    if (idx >= 0) made.push(idx);
  }
  return made;
}

export interface FarmsteadOpts {
  count: number;
  inside: (p: V2) => boolean;
  bounds: Bounds;
  district?: string;
  /** Minimum spacing between farmsteads. */
  spacing: number;
  maxLane?: number;
}

/** Farmhouse with a barn (and sometimes a cottage) beside it, joined to the road net by a lane. */
export function farmsteads(b: Builder, o: FarmsteadOpts): number[] {
  const rng = b.rng.fork(`steads${o.district ?? ""}`), placed: number[] = [], spots: V2[] = [];
  for (let tries = 0; tries < o.count * 40 && spots.length < o.count && b.room(30); tries++) {
    const p: V2 = [rng.range(o.bounds.minX, o.bounds.maxX), rng.range(o.bounds.minZ, o.bounds.maxZ)];
    if (!o.inside(p) || !b.inside(p, 14) || b.occ.at(p[0], p[1]) !== 0 || !b.T.ok(p[0], p[1], 0.35) || spots.some(s => dist(s, p) < o.spacing)) continue;
    const near = b.roads.nearest(p, o.maxLane ?? 70);
    if (!near) continue;
    const toward = norm(sub(near.point, p));
    const plot = plotFor(rng, "farmhouse");
    const house = b.building({ role: "farmhouse", at: p, yaw: yawFacing(toward) + rng.range(-12, 12), w: plot.w, d: plot.d, height: "mid", district: o.district, maxSlope: 0.45 });
    if (house < 0) continue;
    spots.push(p);
    placed.push(house);
    const side = rng.sign(), lat = perp(toward);
    const barnAt = add(add(p, mul(lat, side * rng.range(12, 16))), mul(toward, rng.range(-3, 4)));
    const bp = plotFor(rng, "barn");
    const barn = b.building({ role: "barn", at: barnAt, yaw: yawFacing(rng.chance(0.5) ? toward : mul(lat, -side)) + rng.range(-10, 10), w: bp.w, d: bp.d, height: "mid", district: o.district, maxSlope: 0.45 });
    if (barn >= 0) placed.push(barn);
    if (rng.chance(0.4)) {
      const cp = plotFor(rng, "cottage"), cat = add(add(p, mul(lat, -side * rng.range(11, 15))), mul(toward, rng.range(-2, 5)));
      const cot = b.building({ role: rng.chance(0.5) ? "cottage" : "hut", at: cat, yaw: yawFacing(toward) + rng.range(-14, 14), w: cp.w, d: cp.d, height: "low", district: o.district, maxSlope: 0.45 });
      if (cot >= 0) placed.push(cot);
    }
    if (!b.connect(house, 6, o.maxLane ?? 90)) { for (const i of placed.splice(placed.indexOf(house))) b.drop(i); spots.pop(); continue; }
    for (const i of placed) if (i !== house && b.buildingAt(i) && !b.connect(i, 6, 30)) b.drop(i);
  }
  return placed.filter(i => b.buildingAt(i));
}

/** Windmills on the best-exposed spots of a region. */
export function windmills(b: Builder, o: { count: number; inside: (p: V2) => boolean; bounds: Bounds; district?: string; spacing?: number }): number[] {
  const rng = b.rng.fork("mills"), cand: { p: V2; h: number }[] = [];
  for (let t = 0; t < 160; t++) {
    const p: V2 = [rng.range(o.bounds.minX, o.bounds.maxX), rng.range(o.bounds.minZ, o.bounds.maxZ)];
    if (!o.inside(p) || !b.inside(p, 12) || b.occ.at(p[0], p[1]) !== 0 || !b.T.ok(p[0], p[1], 0.3) || b.T.rough(p, 6) > 0.35) continue;
    if (!b.roads.nearest(p, 80)) continue;
    cand.push({ p, h: b.T.ground(p[0], p[1]) });
  }
  cand.sort((a, c) => c.h - a.h);
  const out: number[] = [], chosen: V2[] = [];
  for (const { p } of cand) {
    if (out.length >= o.count) break;
    if (chosen.some(c => dist(c, p) < (o.spacing ?? 70))) continue;
    const near = b.roads.nearest(p, 80)!;
    const idx = b.building({ role: "windmill", at: p, yaw: yawFacing(norm(sub(near.point, p))), w: 9, d: 9, height: "tall", district: o.district, maxSlope: 0.35 });
    if (idx < 0) continue;
    if (!b.connect(idx, 6, 90)) { b.drop(idx); continue; }
    chosen.push(p);
    out.push(idx);
  }
  return out;
}

export { TAU, round2, rad, fromAngle };
