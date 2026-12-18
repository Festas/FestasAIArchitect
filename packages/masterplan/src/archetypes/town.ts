import { type Bounds, type V2, Path, add, dist, fromAngle, mul, norm, perp, poissonDisc, pointInPolygon, boundsOf, sub, rad } from "../geo.js";
import { clamp } from "../noise.js";
import type { Rng } from "../rng.js";
import type { GroveEl } from "../plan.js";
import { Builder, OCC, TAU, blob } from "./toolkit.js";
import { facingOf, yawFacing } from "./roadnet.js";

export type RoleMix = readonly (readonly [string, number])[];

/** Which buildings a district of each role is made of (weights). */
export const ROLE_MIX: Record<string, RoleMix> = {
  core: [["townhouse", 3], ["shop", 2], ["guildhall", 0.5], ["inn", 0.7], ["tavern", 0.6], ["townhall", 0.12], ["library", 0.2]],
  market: [["shop", 5], ["inn", 1], ["tavern", 1], ["bakery", 1.3], ["townhouse", 2], ["guildhall", 0.3]],
  residential: [["house", 6], ["cottage", 2.5], ["townhouse", 3], ["shop", 0.6], ["bakery", 0.3], ["chapel", 0.08]],
  craft: [["workshop", 3], ["smithy", 1.3], ["bakery", 0.8], ["warehouse", 1.1], ["house", 2.5], ["tavern", 0.3]],
  farm: [["farmhouse", 2], ["barn", 2], ["cottage", 1]],
  sacred: [["chapel", 1], ["shrine", 0.5], ["library", 0.6], ["house", 1.5]],
  military: [["barracks", 3], ["tower_house", 0.8], ["smithy", 1], ["warehouse", 1], ["watchtower", 0.4]],
  harbor: [["warehouse", 3], ["boathouse", 1.5], ["tavern", 1.2], ["inn", 0.6], ["shop", 1.5], ["hut", 1.2], ["house", 1.5]],
  outskirts: [["cottage", 3], ["hut", 1.5], ["farmhouse", 1.5], ["house", 2], ["barn", 1]],
  ruin: [["ruin", 1]],
  garden: [["villa", 1], ["cottage", 1], ["shrine", 0.3]],
  civic: [["townhall", 0.3], ["library", 0.8], ["guildhall", 1], ["townhouse", 3], ["shop", 1]]
};

interface Plot { w: [number, number]; d: [number, number]; height?: "low" | "mid" | "tall"; wealth?: number }
/** Plot ranges in blocks (width along the street, depth away from it). */
export const PLOTS: Record<string, Plot> = {
  house: { w: [7, 10], d: [7, 10], height: "mid" }, cottage: { w: [5, 8], d: [5, 8], height: "low" }, townhouse: { w: [6, 9], d: [8, 12], height: "tall" },
  farmhouse: { w: [8, 11], d: [7, 10], height: "mid" }, barn: { w: [9, 13], d: [10, 15], height: "mid" }, windmill: { w: [9, 9], d: [9, 9], height: "tall" },
  shop: { w: [6, 9], d: [7, 10], height: "mid" }, inn: { w: [10, 14], d: [9, 12], height: "tall", wealth: 0.6 }, tavern: { w: [8, 11], d: [8, 11], height: "mid" },
  smithy: { w: [8, 10], d: [8, 11], height: "low" }, bakery: { w: [6, 8], d: [7, 9], height: "low" }, chapel: { w: [8, 10], d: [12, 16], height: "tall", wealth: 0.6 },
  church: { w: [11, 15], d: [18, 26], height: "tall", wealth: 0.7 }, cathedral: { w: [20, 26], d: [34, 46], height: "tall", wealth: 0.9 },
  guildhall: { w: [11, 15], d: [10, 14], height: "tall", wealth: 0.75 }, townhall: { w: [13, 18], d: [11, 15], height: "tall", wealth: 0.8 },
  library: { w: [10, 13], d: [10, 14], height: "tall", wealth: 0.7 }, watchtower: { w: [6, 7], d: [6, 7], height: "tall" }, tower_house: { w: [7, 9], d: [7, 9], height: "tall" },
  barracks: { w: [12, 18], d: [8, 10], height: "mid" }, warehouse: { w: [11, 16], d: [9, 13], height: "mid" }, boathouse: { w: [9, 12], d: [8, 12], height: "low" },
  shrine: { w: [6, 9], d: [6, 9], height: "low", wealth: 0.6 }, temple_small: { w: [9, 12], d: [11, 15], height: "mid", wealth: 0.7 }, pagoda_house: { w: [8, 10], d: [8, 10], height: "tall", wealth: 0.7 },
  workshop: { w: [8, 11], d: [8, 11], height: "mid" }, hut: { w: [5, 6], d: [5, 6], height: "low" }, villa: { w: [11, 15], d: [10, 14], height: "mid", wealth: 0.85 },
  manor: { w: [14, 18], d: [12, 16], height: "tall", wealth: 0.9 }, ruin: { w: [6, 12], d: [6, 12], height: "mid" }
};
const DEFAULT_PLOT: Plot = { w: [7, 10], d: [7, 10] };

export function plotFor(rng: Rng, role: string, scale = 1): { w: number; d: number; height?: Plot["height"]; wealth?: number } {
  const p = PLOTS[role] ?? DEFAULT_PLOT;
  const k = clamp(scale, 0.7, 1.6);
  return { w: Math.round(rng.range(p.w[0], p.w[1]) * (role === "ruin" ? 1 : Math.sqrt(k))), d: Math.round(rng.range(p.d[0], p.d[1]) * (role === "ruin" ? 1 : Math.sqrt(k))), height: p.height, wealth: p.wealth };
}

export function pickRole(rng: Rng, districtRole: string, kit: string): string {
  const mix = ROLE_MIX[districtRole] ?? ROLE_MIX.residential!;
  const role = rng.weighted(mix, m => m[1])[0];
  if ((kit === "sakura_shrine" || kit === "bamboo_grove") && (role === "townhouse" || role === "guildhall") && rng.chance(0.4)) return "pagoda_house";
  return role;
}

export interface FrontageOpts {
  closed?: boolean;
  width: number;
  sides?: (1 | -1)[];
  setback?: [number, number];
  /** Lot scale at a point: below 1 dense small lots, above 1 generous ones. */
  scaleAt?: (p: V2) => number;
  gapAt?: (p: V2) => number;
  roleAt: (p: V2) => string;
  /** Probability that a lot is built at all (rest stays open). */
  fill?: (p: V2) => number;
  jitter?: number;
  skip?: (p: V2) => boolean;
  margin?: number;
  maxSlope?: number;
  maxRange?: number;
  wealthAt?: (p: V2) => number | undefined;
  priority?: number;
}

/** Walk along a street and line both sides with buildings whose doors face the carriageway. Returns the indices placed. */
export function frontage(b: Builder, pts: readonly V2[], o: FrontageOpts): number[] {
  const rng = b.rng, path = new Path(pts, o.closed ?? false), placed: number[] = [];
  const hw = o.width / 2, setback = o.setback ?? [1.5, 3.2], margin = o.margin ?? 3;
  for (const side of o.sides ?? [1, -1]) {
    let s = margin + rng.range(0, 4);
    const end = path.length - margin;
    let guard = 0;
    while (s < end && guard++ < 600) {
      const probe = path.at(s).point;
      const role = o.roleAt(probe);
      const plot = plotFor(rng, role, o.scaleAt?.(probe) ?? 1);
      const mid = path.at(s + plot.w / 2), t = mid.tangent;
      const n = mul(perp(t), side);
      const sb = rng.range(setback[0], setback[1]);
      const at = add(mid.point, mul(n, hw + sb + plot.d / 2));
      if (o.skip?.(at) || (o.fill && !rng.chance(o.fill(at)))) { s += plot.w * 0.8 + 1; continue; }
      const yaw = yawFacing(mul(n, -1)) + rng.range(-(o.jitter ?? 5), o.jitter ?? 5);
      const idx = b.building({ role, at, yaw, w: plot.w, d: plot.d, height: plot.height, wealth: o.wealthAt?.(at) ?? plot.wealth, maxSlope: o.maxSlope, maxRange: o.maxRange, priority: o.priority });
      if (idx < 0) { s += 2.5; continue; }
      placed.push(idx);
      const el = b.buildingAt(idx)!;
      let lo = Infinity, hi = -Infinity;
      for (const p of el.poly) { const k = (p[0] - mid.point[0]) * t[0] + (p[1] - mid.point[1]) * t[1]; lo = Math.min(lo, k); hi = Math.max(hi, k); }
      s += Math.max(plot.w * 0.6, hi - lo) + (o.gapAt?.(at) ?? rng.range(0.5, 2.5)) - (mid.point === probe ? 0 : 0);
    }
  }
  return placed;
}

export interface InfillOpts {
  bounds: Bounds;
  inside: (p: V2) => boolean;
  spacing: number;
  density: (p: V2) => number;
  roleAt: (p: V2) => string;
  scaleAt?: (p: V2) => number;
  reach?: number;
  maxCount?: number;
  maxSlope?: number;
  maxRange?: number;
  /** Aim the door at this point when no road is near. */
  focus?: V2;
}

/** Poisson-sampled back-lot buildings that turn towards the nearest street; unreachable ones get a lane or are dropped. */
export function infill(b: Builder, o: InfillOpts): number[] {
  const rng = b.rng, placed: number[] = [];
  const sites = rng.shuffle(poissonDisc(rng.fork("infill"), o.bounds, o.spacing, p => o.inside(p) && b.occ.at(p[0], p[1]) === 0 && b.T.ok(p[0], p[1], o.maxSlope ?? 0.7), 14, 6000));
  for (const site of sites) {
    if (placed.length >= (o.maxCount ?? 1e9) || !b.room(80)) break;
    if (!rng.chance(o.density(site))) continue;
    const near = b.roads.nearest(site, o.reach ?? 30);
    const toward = near ? sub(near.point, site) : o.focus ? sub(o.focus, site) : fromAngle(rng.range(0, TAU));
    const role = o.roleAt(site);
    const plot = plotFor(rng, role, o.scaleAt?.(site) ?? 1);
    const idx = b.building({ role, at: site, yaw: yawFacing(norm(toward)) + rng.range(-8, 8), w: plot.w, d: plot.d, height: plot.height, wealth: plot.wealth, maxSlope: o.maxSlope, maxRange: o.maxRange });
    if (idx >= 0) placed.push(idx);
  }
  return placed;
}

/** Landmark buildings spread around a plaza or green, each facing the middle. */
export function surround(b: Builder, c: V2, poly: readonly V2[], roles: readonly string[], o: { setback?: number; scale?: number; maxSlope?: number; priority?: number; district?: string; wealth?: number } = {}): number[] {
  const rng = b.rng.fork("surround"), out: number[] = [];
  const a0 = rng.range(0, TAU);
  const edge = (a: number) => { let r = 1; const d = fromAngle(a); while (r < 200 && pointInPolygon(add(c, mul(d, r)), poly)) r += 1; return r; };
  roles.forEach((role, i) => {
    const plot = plotFor(rng, role, o.scale ?? 1.1);
    for (let t = 0; t < 18; t++) {
      const a = a0 + i * TAU / Math.max(1, roles.length) + (t === 0 ? 0 : (t % 2 ? 1 : -1) * Math.ceil(t / 2) * 0.16);
      const at = add(c, mul(fromAngle(a), edge(a) + (o.setback ?? 2.5) + plot.d / 2));
      const idx = b.building({ role, at, yaw: yawFacing(norm(sub(c, at))) + rng.range(-3, 3), w: plot.w, d: plot.d, height: plot.height, wealth: o.wealth ?? plot.wealth, maxSlope: o.maxSlope ?? 0.8, district: o.district, priority: o.priority });
      if (idx >= 0) { out.push(idx); return; }
    }
  });
  return out;
}

/** Give every listed building a way out: lane to the nearest street, or remove it when none can be built. */
export function ensureAccess(b: Builder, ids: readonly number[], reach = 7, maxDist = 46): number {
  let dropped = 0;
  for (const i of ids) {
    if (!b.buildingAt(i)) continue;
    if (!b.connect(i, reach, maxDist)) { b.drop(i); dropped++; }
  }
  return dropped;
}

/** Scatter small groves in free land inside a region. */
export function scatterGroves(b: Builder, o: { bounds: Bounds; inside: (p: V2) => boolean; count: number; radius: [number, number]; species: GroveEl["species"]; density?: [number, number]; district?: string }): number {
  let made = 0;
  for (let tries = 0; tries < o.count * 6 && made < o.count && b.room(40); tries++) {
    const p: V2 = [b.rng.range(o.bounds.minX, o.bounds.maxX), b.rng.range(o.bounds.minZ, o.bounds.maxZ)];
    if (!o.inside(p) || b.occ.at(p[0], p[1]) !== 0 || b.T.wet(p[0], p[1])) continue;
    const r = b.rng.range(o.radius[0], o.radius[1]);
    const poly = blob(p, r, r * b.rng.range(0.6, 1), b.rng, b.rng.int(7, 11));
    if (poly.some(q => !o.inside(q) || b.T.wet(q[0], q[1])) || b.occ.hits(poly, OCC.BUILDING | OCC.SOLID | OCC.WALL | OCC.ROAD | OCC.SOFT) > 0) continue;
    const d = o.density ?? [0.3, 0.6];
    b.grove(poly, b.rng.chance(0.3) ? [...o.species].slice(0, 2) : o.species.slice(0, 3), b.rng.range(d[0], d[1]), { clearings: b.rng.range(0.05, 0.3), district: o.district });
    made++;
  }
  return made;
}

/** Radial polar helpers: points in a disc around a centre. */
export const polar = (c: V2, r: number, a: number): V2 => add(c, fromAngle(a, r));
export const insideDisc = (c: V2, r: number) => (p: V2) => dist(p, c) <= r;
export const insidePoly = (poly: readonly V2[]) => { const box = boundsOf(poly); return (p: V2) => p[0] >= box.minX && p[0] <= box.maxX && p[1] >= box.minZ && p[1] <= box.maxZ && pointInPolygon(p, poly); };
export { facingOf, rad };
