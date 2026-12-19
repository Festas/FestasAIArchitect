import {
  type Bounds, type V2, Path, add, boundsOf, catmullRom, chaikin, dist, distToSegment, expandBounds, fromAngle, insetPolygon, len, lerp2, mul, norm, orientedBox,
  perp, pointInPolygon, polygonArea, polygonCentroid, rad, rasterPolygon, segmentsIntersect, sub
} from "../geo.js";
import { clamp, fbm, valueNoise } from "../noise.js";
import { Rng, hash, seedOf } from "../rng.js";
import type { Heightfield } from "../terrain.js";
import { type StyleKit, kitOf } from "../materials.js";
import { compatibleKits, kitFit, type FamilyShares } from "../biome.js";
import { siteShares } from "../biome-site.js";
import { MasterPlanSchema, type BuildingEl, type District, type Element, type FieldEl, type MasterPlan, type MonumentEl, type ParkEl, type PlazaEl, type RoadEl, type TerraceEl, type WallEl, type GroveEl } from "../plan.js";
import { buildingSignature, designBuilding, footprintPolygon } from "../buildings/index.js";
import { MONUMENT_KINDS, designMonument } from "../monuments/index.js";
import type { ArchetypeInput } from "./index.js";
import { RoadIdx, doorPoint, yawFacing } from "./roadnet.js";
import { Namer } from "./names.js";

export const TAU = Math.PI * 2;
const TEXT = /[^\p{L}\p{M}\p{N} .,:;!?'’()\-–/&]/gu;

/** Make free text acceptable to the plan schema (allowed characters, length) without ever returning an empty string. */
export function sanitizeText(text: string, max: number, fallback = "Unnamed"): string {
  let s = text.replace(TEXT, " ").replace(/\s+/g, " ").trim();
  if (s.length > max) { s = s.slice(0, max); const cut = s.lastIndexOf(" "); if (cut > max * 0.6) s = s.slice(0, cut); s = s.trim(); }
  return s || fallback;
}

/** Compass bearing in degrees (0 = north = -z, 90 = east = +x) of a direction vector. */
export const bearingOf = (v: V2): number => ((Math.atan2(v[0], -v[1]) * 180 / Math.PI) % 360 + 360) % 360;
export const round2 = (p: readonly [number, number]): V2 => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];
const normYaw = (d: number) => { while (d > 180) d -= 360; while (d < -180) d += 360; return d; };

/** Terrain helper with cached slopes (2-block cells); everything the generators ask about the ground goes through it. */
export class Terr {
  private readonly cache: Float32Array;
  private readonly minX: number;
  private readonly minZ: number;
  private readonly cols: number;
  constructor(readonly hf: Heightfield, readonly center: V2, readonly radius: number) {
    const m = Math.ceil(radius) + 24;
    this.minX = Math.floor(center[0]) - m; this.minZ = Math.floor(center[1]) - m;
    this.cols = Math.ceil(m);
    this.cache = new Float32Array(this.cols * this.cols * 4).fill(NaN);
  }
  ground(x: number, z: number) { return this.hf.groundAt(x, z); }
  wet(x: number, z: number) { return this.hf.wetAt(x, z); }
  waterY(x: number, z: number) { return this.hf.waterAt(x, z); }
  slope(x: number, z: number): number {
    const cx = Math.floor((x - this.minX) / 2), cz = Math.floor((z - this.minZ) / 2);
    if (cx < 0 || cz < 0 || cx >= this.cols * 2 || cz >= this.cols * 2) return this.hf.slope(x, z);
    const k = cz * this.cols * 2 + cx;
    let v = this.cache[k]!;
    if (Number.isNaN(v)) { v = this.hf.slope(this.minX + cx * 2 + 1, this.minZ + cz * 2 + 1); this.cache[k] = v; }
    return v;
  }
  /** Dry and gentle enough to build on. */
  ok(x: number, z: number, maxSlope = 0.75) { return !this.wet(x, z) && this.slope(x, z) <= maxSlope; }
  /** Wet share, mean slope and height range over a handful of sample points of a polygon. */
  plot(poly: readonly V2[], samples = 9) {
    const c = polygonCentroid(poly), pts: V2[] = [c];
    for (const p of poly) { pts.push(lerp2(c, p, 0.8)); if (pts.length >= samples + 1) break; }
    for (let i = 0; i < poly.length && pts.length < samples + 6; i++) pts.push(lerp2(poly[i]!, poly[(i + 1) % poly.length]!, 0.5));
    let wet = 0, slope = 0, lo = Infinity, hi = -Infinity, sum = 0;
    for (const p of pts) {
      if (this.wet(p[0], p[1])) wet++;
      slope += this.slope(p[0], p[1]);
      const g = this.ground(p[0], p[1]);
      lo = Math.min(lo, g); hi = Math.max(hi, g); sum += g;
    }
    return { wet: wet / pts.length, slope: slope / pts.length, range: hi - lo, mean: sum / pts.length };
  }
  /** Mean slope on a ring of nine samples of radius r. */
  rough(p: V2, r = 8): number {
    let s = this.slope(p[0], p[1]);
    for (let i = 0; i < 8; i++) { const q = add(p, fromAngle(i * TAU / 8, r)); s += this.slope(q[0], q[1]); }
    return s / 9;
  }
  wetShare(p: V2, r: number): number {
    let w = 0;
    for (let i = 0; i < 12; i++) { const q = add(p, fromAngle(i * TAU / 12, r)); if (this.wet(q[0], q[1])) w++; }
    return w / 12 + (this.wet(p[0], p[1]) ? 1 / 12 : 0);
  }
  /** Best landmark spot within `radius` of `around`: high, dry and level. */
  crest(around: V2, radius: number, flat = 10): V2 {
    let best = around, bestScore = -Infinity;
    const lo = this.hf.stats({ minX: around[0] - radius, minZ: around[1] - radius, maxX: around[0] + radius, maxZ: around[1] + radius }, 4);
    const span = Math.max(4, lo.max - lo.min);
    for (let x = -radius; x <= radius; x += 6) for (let z = -radius; z <= radius; z += 6) {
      const p: V2 = [around[0] + x, around[1] + z];
      if (len([x, z]) > radius) continue;
      const wet = this.wetShare(p, flat);
      const score = (this.ground(p[0], p[1]) - lo.min) / span * 1.4 - this.rough(p, flat) * 3.2 - wet * 6 - len([x, z]) / radius * 0.5;
      if (score > bestScore) { bestScore = score; best = p; }
    }
    return best;
  }
  /** Ground gradient direction (uphill) as a unit vector. */
  uphill(p: V2, r = 3): V2 { const g = this.hf.gradient(p[0], p[1], r); return len(g) < 1e-6 ? [0, 0] : norm(g); }
}

export const OCC = { ROAD: 1, BUILDING: 2, SOLID: 4, WALL: 8, SOFT: 16 } as const;

/** Per-block occupancy flags over the plan area: where roads, buildings, monuments, walls and soft land uses already are. */
export class Occ {
  readonly w: number;
  readonly d: number;
  readonly data: Uint8Array;
  constructor(readonly b: Bounds) {
    this.w = Math.ceil(b.maxX - b.minX) + 1; this.d = Math.ceil(b.maxZ - b.minZ) + 1;
    this.data = new Uint8Array(this.w * this.d);
  }
  at(x: number, z: number): number {
    const i = Math.floor(x) - Math.floor(this.b.minX), k = Math.floor(z) - Math.floor(this.b.minZ);
    return i < 0 || k < 0 || i >= this.w || k >= this.d ? 255 : this.data[k * this.w + i]!;
  }
  private put(x: number, z: number, flag: number) {
    const i = x - Math.floor(this.b.minX), k = z - Math.floor(this.b.minZ);
    if (i >= 0 && k >= 0 && i < this.w && k < this.d) this.data[k * this.w + i]! |= flag;
  }
  markPoly(poly: readonly V2[], flag: number, margin = 0) {
    const p = margin > 0 ? insetPolygon(poly, -margin) ?? poly : poly;
    rasterPolygon(p, (x, z) => this.put(x, z, flag));
  }
  markPath(pts: readonly V2[], hw: number, flag: number, closed = false) {
    const path = new Path(pts, closed);
    const r = Math.ceil(hw);
    for (const p of path.resample(1)) {
      for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) if (x * x + z * z <= hw * hw + 0.5) this.put(Math.floor(p[0]) + x, Math.floor(p[1]) + z, flag);
    }
  }
  /** Number of block columns of the polygon that carry any flag of `mask`. */
  hits(poly: readonly V2[], mask: number): number {
    let n = 0;
    rasterPolygon(poly, (x, z) => { if (this.at(x, z) & mask) n++; });
    return n;
  }
  free(poly: readonly V2[], mask: number): boolean { return this.hits(poly, mask) === 0; }
}

class MinHeap {
  private readonly keys: number[] = [];
  private readonly vals: number[] = [];
  get size() { return this.keys.length; }
  push(k: number, v: number) {
    let i = this.keys.length;
    this.keys.push(k); this.vals.push(v);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p]! <= k) break;
      this.keys[i] = this.keys[p]!; this.vals[i] = this.vals[p]!; i = p;
    }
    this.keys[i] = k; this.vals[i] = v;
  }
  pop(): number {
    const top = this.vals[0]!, lk = this.keys.pop()!, lv = this.vals.pop()!;
    const n = this.keys.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = i * 2 + 1;
        if (c >= n) break;
        if (c + 1 < n && this.keys[c + 1]! < this.keys[c]!) c++;
        if (this.keys[c]! >= lk) break;
        this.keys[i] = this.keys[c]!; this.vals[i] = this.vals[c]!; i = c;
      }
      this.keys[i] = lk; this.vals[i] = lv;
    }
    return top;
  }
}

export interface RouteOpts {
  step?: number;
  /** Cost multiplier for steepness (grade squared). */
  slope?: number;
  /** Extra cost per wet cell. */
  wet?: number;
  /** Amplitude of noise in the cost: higher values wander more. */
  wander?: number;
  seed?: number;
  pad?: number;
  bounds?: Bounds;
  avoid?: (x: number, z: number) => number;
  /** Spline the result into a smooth curve (default true). */
  smooth?: boolean;
}

const MOVES: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2]];

/** Least-cost route over the terrain (A* on a coarse grid, 16 move directions): follows contours and avoids water. */
export function routePath(T: Terr, a: V2, b: V2, o: RouteOpts = {}): V2[] {
  const step = o.step ?? 4, slopeW = o.slope ?? 5, wetW = o.wet ?? 30, wander = o.wander ?? 0.5, seed = o.seed ?? 1;
  const pad = o.pad ?? Math.max(24, dist(a, b) * 0.3);
  const box = o.bounds ?? expandBounds(boundsOf([a, b]), pad);
  const cols = Math.floor((box.maxX - box.minX) / step) + 1, rows = Math.floor((box.maxZ - box.minZ) / step) + 1;
  const n = cols * rows;
  const cellOf = (p: V2) => clamp(Math.round((p[0] - box.minX) / step), 0, cols - 1) + clamp(Math.round((p[1] - box.minZ) / step), 0, rows - 1) * cols;
  const start = cellOf(a), goal = cellOf(b);
  const g = new Float32Array(n).fill(Infinity), from = new Int32Array(n).fill(-1), nc = new Float32Array(n).fill(NaN), height = new Float32Array(n).fill(NaN);
  const gx = (i: number) => box.minX + (i % cols) * step, gz = (i: number) => box.minZ + Math.floor(i / cols) * step;
  const node = (i: number) => {
    let c = nc[i]!;
    if (Number.isNaN(c)) {
      const x = gx(i), z = gz(i);
      c = 1 + (T.wet(x, z) ? wetW : 0) + valueNoise(seed, x, z, 36) * wander + (o.avoid ? o.avoid(x, z) : 0);
      nc[i] = c; height[i] = T.ground(x, z);
    }
    return c;
  };
  const heap = new MinHeap();
  g[start] = 0; node(start);
  heap.push(0, start);
  const gxp = gx(goal), gzp = gz(goal);
  while (heap.size) {
    const cur = heap.pop();
    if (cur === goal) break;
    const cx = cur % cols, cz = Math.floor(cur / cols);
    for (const [dx, dz] of MOVES) {
      const x = cx + dx, z = cz + dz;
      if (x < 0 || z < 0 || x >= cols || z >= rows) continue;
      const nx = x + z * cols, l = Math.hypot(dx, dz) * step;
      const cn = node(nx);
      const grade = Math.abs(height[nx]! - height[cur]!) / l;
      const cost = g[cur]! + l * ((node(cur) + cn) / 2) * (1 + slopeW * grade * grade);
      if (cost < g[nx]!) {
        g[nx] = cost; from[nx] = cur;
        heap.push(cost + Math.hypot(gx(nx) - gxp, gz(nx) - gzp), nx);
      }
    }
  }
  const cells: V2[] = [];
  if (!Number.isFinite(g[goal]!)) return [a, b];
  for (let c = goal; c >= 0; c = from[c]!) { cells.push([gx(c), gz(c)]); if (c === start) break; }
  cells.reverse();
  cells[0] = a; cells[cells.length - 1] = b;
  const simple = simplifyPath(cells, step * 0.7);
  return o.smooth === false ? simple : catmullRom(simple, 6);
}

/** Ramer-Douglas-Peucker. */
export function simplifyPath(pts: readonly V2[], eps: number): V2[] {
  if (pts.length < 3) return [...pts];
  let worst = 0, at = 0;
  const a = pts[0]!, b = pts[pts.length - 1]!;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSegment(pts[i]!, a, b).dist;
    if (d > worst) { worst = d; at = i; }
  }
  if (worst <= eps) return [a, b];
  return [...simplifyPath(pts.slice(0, at + 1), eps).slice(0, -1), ...simplifyPath(pts.slice(at), eps)];
}

/** Resample to roughly `spacing` and cap the number of points. */
export function resampleSmooth(pts: readonly V2[], spacing: number, closed = false, maxPoints = 150): V2[] {
  const dedup: V2[] = [];
  for (const p of pts) if (!dedup.length || dist(dedup[dedup.length - 1]!, p) > 0.25) dedup.push(p);
  if (closed && dedup.length > 2 && dist(dedup[0]!, dedup[dedup.length - 1]!) < 0.25) dedup.pop();
  if (dedup.length < 2) return dedup;
  const path = new Path(dedup, closed);
  return path.resample(Math.max(spacing, path.length / maxPoints)).map(round2);
}

export interface ContourOpts { length: number; step?: number; seed?: number; stop?: (p: V2) => boolean; hold?: number }

/** Follow a line of constant elevation from `start` heading roughly along `dir`; the result is a smooth terrace street. */
export function contourPath(T: Terr, start: V2, dir: V2, o: ContourOpts): V2[] {
  const step = o.step ?? 3, target = o.hold ?? T.ground(start[0], start[1]);
  const pts: V2[] = [start];
  let p = start, heading = norm(dir), travelled = 0;
  while (travelled < o.length) {
    const g = T.hf.gradient(p[0], p[1], 3), gl = len(g);
    let t = heading;
    if (gl > 0.04) {
      const along = perp(norm(g));
      t = along[0] * heading[0] + along[1] * heading[1] >= 0 ? along : mul(along, -1);
      const here = T.hf.sample(p[0], p[1]);
      const fix = clamp((target - here) / Math.max(gl, 0.15), -2, 2);
      t = norm(add(mul(t, 1), mul(norm(g), fix * 0.5)));
    }
    t = norm(add(mul(heading, 0.45), mul(t, 0.55)));
    p = add(p, mul(t, step));
    heading = t;
    travelled += step;
    if (T.wet(p[0], p[1]) || (o.stop && o.stop(p))) break;
    pts.push(p);
  }
  return pts.length > 2 ? chaikin(pts, 1) : pts;
}

/** Closed ring around a hill that stops where the ground drops away: a curtain wall that hugs the crest. */
export function hillRing(T: Terr, center: V2, rMin: number, rMax: number, o: { n?: number; drop?: number; steep?: number; seed?: number } = {}): V2[] {
  const n = o.n ?? 48, top = T.hf.sample(center[0], center[1]), drop = o.drop ?? 7, steep = o.steep ?? 0.8;
  const rs: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = i * TAU / n, dir = fromAngle(a);
    let r = rMin;
    for (; r < rMax; r += 2) {
      const p = add(center, mul(dir, r));
      if (T.wet(p[0], p[1]) || T.ground(p[0], p[1]) < top - drop || T.slope(p[0], p[1]) > steep * 1.5) break;
    }
    rs.push(clamp(r - 3 + (valueNoise(o.seed ?? 3, Math.cos(a) * 40, Math.sin(a) * 40, 25) - 0.5) * 6, rMin, rMax));
  }
  for (let pass = 0; pass < 3; pass++) for (let i = 0; i < n; i++) rs[i] = (rs[(i + n - 1) % n]! + rs[i]! * 2 + rs[(i + 1) % n]!) / 4;
  return rs.map((r, i) => round2(add(center, fromAngle(i * TAU / n, r))));
}

/** Closed polygon around `center` whose radius wobbles with a few random harmonics (never a perfect circle). */
export function wobbleRing(center: V2, r: number, rng: Rng, o: { n?: number; amp?: number; stretch?: number; rot?: number; harmonics?: number } = {}): V2[] {
  const n = o.n ?? 56, amp = o.amp ?? 0.12, rot = o.rot ?? rng.range(0, TAU), stretch = o.stretch ?? 0.1;
  const hs = Array.from({ length: o.harmonics ?? 4 }, (_, i) => ({ k: i + 2, a: rng.range(0.4, 1) * amp / (i + 1.4), ph: rng.range(0, TAU) }));
  return Array.from({ length: n }, (_, i) => {
    const a = i * TAU / n;
    let rr = 1;
    for (const h of hs) rr += h.a * Math.sin(h.k * a + h.ph);
    const p: V2 = [Math.cos(a) * r * rr * (1 + stretch), Math.sin(a) * r * rr * (1 - stretch)];
    const c = Math.cos(rot), s = Math.sin(rot);
    return round2(add(center, [p[0] * c - p[1] * s, p[0] * s + p[1] * c]));
  });
}

/** Irregular convex-ish polygon (a pond, a grove, a green). */
export function blob(center: V2, rx: number, rz: number, rng: Rng, verts = 9, jag = 0.22, rot = rng.range(0, TAU)): V2[] {
  const c = Math.cos(rot), s = Math.sin(rot);
  return Array.from({ length: verts }, (_, i) => {
    const a = (i + rng.range(-0.3, 0.3)) * TAU / verts, k = 1 - jag * rng.next();
    const p: V2 = [Math.cos(a) * rx * k, Math.sin(a) * rz * k];
    return round2(add(center, [p[0] * c - p[1] * s, p[0] * s + p[1] * c]));
  });
}

/** Wandering control points from a to b: a street that is never ruler-straight. */
export function wanderLine(a: V2, b: V2, rng: Rng, bend = 0.12, count = 4): V2[] {
  const d = sub(b, a), l = len(d), n = perp(norm(d));
  const pts: V2[] = [a];
  let side: number = rng.sign();
  for (let i = 1; i <= count; i++) {
    const t = i / (count + 1);
    pts.push(add(lerp2(a, b, t), mul(n, side * l * bend * rng.range(0.3, 1) * Math.sin(Math.PI * t))));
    if (rng.chance(0.6)) side = -side;
  }
  pts.push(b);
  return pts;
}

/** First point where a polyline crosses a ring (closed polygon): the point and the ring fraction 0..1 along the ring. */
export function crossRing(line: readonly V2[], ring: readonly V2[]): { point: V2; fraction: number; index: number } | undefined {
  const total = new Path(ring, true);
  for (let i = 0; i < line.length - 1; i++) for (let j = 0; j < ring.length; j++) {
    const hit = segmentsIntersect(line[i]!, line[i + 1]!, ring[j]!, ring[(j + 1) % ring.length]!);
    if (hit) return { point: hit, fraction: total.nearest(hit).s / total.length, index: i };
  }
  return undefined;
}

export const DEFAULT_PRIORITY = { avenue: 72, processional: 78, ring: 66, street: 66, causeway: 70, lane: 60, trail: 56 } as const;

export interface RoadSpec {
  kind: RoadEl["kind"]; pts: V2[]; width: number; closed?: boolean; spline?: boolean; spacing?: number;
  lamps?: RoadEl["lamps"]; curb?: boolean; district?: string; priority?: number;
}
export interface BuildingSpecIn {
  role: string; at: V2; yaw: number; w?: number; d?: number; district?: string; kit?: string; wealth?: number; complexity?: number;
  height?: "low" | "mid" | "tall"; priority?: number; maxSlope?: number; maxRange?: number; name?: string; allowOver?: number;
}
export interface MonumentSpecIn {
  kind: string; at: V2; yaw: number; size: number; params?: Record<string, number | string | boolean>; district?: string; priority?: number; kit?: string;
  /** Placement limits; a monument that does not fit is not added (-1). */
  maxSlope?: number; maxRange?: number; allowOver?: number; wetOk?: boolean; noCheck?: boolean;
}

const GATE_KINDS = ["main", "side", "postern", "harbor"] as const;

/**
 * Collects a plan while a generator works: designs buildings and monuments, keeps an occupancy grid and a road index so
 * placements can be tested cheaply, and validates the finished plan against the schema.
 */
export class Builder {
  readonly rng: Rng;
  readonly T: Terr;
  readonly hf: Heightfield;
  readonly center: V2;
  readonly radius: number;
  readonly kit: StyleKit;
  /** Biome mix of the site: a companion kit these forbid (sandstone in green land) is never used for a district, a building or a monument. */
  private readonly shares: FamilyShares;
  readonly occ: Occ;
  readonly roads = new RoadIdx();
  readonly namer: Namer;
  readonly els: (Element | null)[] = [];
  readonly districts: District[] = [];
  readonly gates: MasterPlan["gates"] = [];
  readonly chronicle: string[] = [];
  readonly name: string;
  cap = 2450;
  private counter = 0;
  private readonly recent = new Map<string, string[]>();
  private readonly districtBoxes: { box: Bounds; poly: V2[]; kit: string; id: string }[] = [];

  constructor(readonly input: ArchetypeInput, readonly archetype: string, salt = 0) {
    this.rng = new Rng(input.seed ^ seedOf(archetype) ^ Math.imul(salt + 1, 0x9e3779b1));
    this.hf = input.hf;
    this.center = input.center;
    this.radius = clamp(input.radius, 40, 400);
    this.kit = kitOf(input.kit);
    this.shares = siteShares(input.hf, this.center, this.radius, 12);
    this.T = new Terr(input.hf, this.center, this.radius);
    const m = this.radius + 20;
    this.occ = new Occ({ minX: this.center[0] - m, minZ: this.center[1] - m, maxX: this.center[0] + m, maxZ: this.center[1] + m });
    this.namer = new Namer(this.rng.fork("names"), this.kit.id);
    this.name = input.name && input.name.trim() ? sanitizeText(input.name, 48) : this.namer.settlement();
  }

  get count() { return this.els.length; }
  inside(p: V2, margin = 0) { return dist(p, this.center) <= this.radius - margin - 0.5; }
  clamp(p: V2): V2 {
    const d = dist(p, this.center), max = this.radius - 0.75;
    return d <= max ? p : round2(add(this.center, mul(norm(sub(p, this.center)), max)));
  }
  private id(prefix: string) { return `${prefix}${++this.counter}`; }
  private seedFor(label: string): number { return Math.floor(hash(this.input.seed, seedOf(label), this.counter) * 2_147_483_647); }
  /** True while there is room for more elements (low-priority fill stops first). */
  room(reserve = 0) { return this.els.length < this.cap - reserve; }

  districtAt(p: V2): { id: string; kit: string } | undefined {
    for (const d of this.districtBoxes) {
      if (p[0] < d.box.minX || p[0] > d.box.maxX || p[1] < d.box.minZ || p[1] > d.box.maxZ) continue;
      if (pointInPolygon(p, d.poly)) return d;
    }
    return undefined;
  }
  kitAt(p: V2): StyleKit { const d = this.districtAt(p); return d ? kitOf(d.kit) : this.kit; }

  /**
   * The kit to build with when `kitId` is asked for: itself when the site's biomes allow it, otherwise the plan's own kit
   * (or, when that is forbidden too, the best allowed one). Companion kits such as marble-with-sandstone would otherwise
   * carry a desert look into green land; the plan's kit stays the caller's choice (see gateKits).
   */
  private allowed(kitId: string): string {
    if (kitFit(kitId, this.shares) > 0) return kitId;
    return kitFit(this.kit.id, this.shares) > 0 ? this.kit.id : compatibleKits(this.shares)[0]!.id;
  }

  district(role: District["role"], name: string, poly: readonly V2[], kit = this.kit.id, story?: string): string {
    kit = this.allowed(kit);
    const id = `d${this.districts.length + 1}_${role}`.slice(0, 24);
    const p = poly.length > 96 ? simplifyPoly(poly, 96) : poly.map(round2);
    this.districts.push({ id, name: sanitizeText(name, 40), role, poly: p, kit, ...(story ? { story: sanitizeText(story, 200) } : {}) });
    this.districtBoxes.push({ box: boundsOf(p), poly: p, kit, id });
    return id;
  }

  /** Roads that end inside a monument's core stop at its edge instead of running through the building. */
  private stopAtMonuments(pts: V2[]): V2[] {
    const cores = this.els.flatMap(e => e && e.type === "monument" && !["obelisk_avenue", "torii_avenue", "colonnade", "gatehouse", "amphitheater"].includes(e.kind)
      ? [{ poly: e.poly as V2[], c: e.at as V2, r: Math.sqrt(polygonArea(e.poly as V2[])) * 0.3 }] : []);
    if (!cores.length) return pts;
    const inside = (p: V2) => cores.some(k => dist(p, k.c) < k.r && pointInPolygon(p, k.poly));
    let a = 0, b = pts.length;
    while (a < b - 1 && inside(pts[a]!)) a++;
    while (b - 1 > a && inside(pts[b - 1]!)) b--;
    return a === 0 && b === pts.length ? pts : pts.slice(a, b);
  }

  road(s: RoadSpec): number {
    if (!this.room()) return -1;
    let pts = s.pts.map(p => this.clamp(p));
    const closed = s.closed ?? false;
    if (s.spline !== false && pts.length >= 3) pts = catmullRom(pts, 6, closed);
    pts = resampleSmooth(pts, s.spacing ?? 5, closed);
    if (!closed && s.kind !== "processional" && s.kind !== "causeway") pts = this.stopAtMonuments(pts);
    if (pts.length < 2 || new Path(pts, closed).length < 4) return -1;
    const idx = this.els.length;
    const el: RoadEl = {
      type: "road", id: this.id("r"), priority: s.priority ?? DEFAULT_PRIORITY[s.kind], kind: s.kind, path: pts, closed, width: Math.round(clamp(s.width, 1, 21)),
      lamps: s.lamps ?? (s.kind === "avenue" || s.kind === "processional" ? "regular" : s.kind === "trail" ? "none" : "sparse"), curb: s.curb ?? (s.kind === "avenue" || s.kind === "processional"),
      smooth: 0.15, ...(s.district ? { district: s.district } : {})
    };
    this.els.push(el);
    this.roads.add(idx, pts, el.width, el.kind, closed);
    this.occ.markPath(pts, el.width / 2 + 0.6, OCC.ROAD, closed);
    return idx;
  }

  wall(s: { kind: WallEl["kind"]; pts: V2[]; closed?: boolean; height: number; thickness: number; towers?: WallEl["towers"]; gates?: { point: V2; width: number }[]; crenellated?: boolean; district?: string; priority?: number; spacing?: number }): number {
    if (!this.room()) return -1;
    const closed = s.closed ?? false;
    const pts = resampleSmooth(s.pts.map(p => this.clamp(p)), s.spacing ?? 4, closed);
    if (pts.length < 2) return -1;
    const path = new Path(pts, closed);
    const gates = (s.gates ?? []).map(g => ({ at: clamp(path.nearest(g.point).s / path.length, 0, 1), width: Math.round(clamp(g.width, 3, 15)) }))
      .sort((a, b) => a.at - b.at).filter((g, i, all) => i === 0 || g.at - all[i - 1]!.at > 0.004).slice(0, 12);
    const idx = this.els.length;
    this.els.push({
      type: "wall", id: this.id("w"), priority: s.priority ?? 58, kind: s.kind, path: pts, closed, height: Math.round(clamp(s.height, 2, 32)),
      thickness: Math.round(clamp(s.thickness, 1, 8)), gates, crenellated: s.crenellated ?? s.kind === "stone",
      ...(s.towers ? { towers: s.towers } : {}), ...(s.district ? { district: s.district } : {})
    });
    this.occ.markPath(pts, s.thickness / 2 + 1.2, OCC.WALL, closed);
    return idx;
  }

  plaza(poly: readonly V2[], o: { surface?: string; features?: PlazaEl["features"]; district?: string; priority?: number } = {}): number {
    if (!this.room() || poly.length < 3) return -1;
    const p = poly.map(q => this.clamp(q)).map(round2);
    const idx = this.els.length;
    this.els.push({ type: "plaza", id: this.id("p"), priority: o.priority ?? 79, poly: p, surface: o.surface ?? "plaza", features: o.features ?? [], ...(o.district ? { district: o.district } : {}) });
    this.occ.markPoly(p, OCC.SOLID);
    return idx;
  }

  park(poly: readonly V2[], style: ParkEl["style"], features: ParkEl["features"] = [], o: { district?: string; priority?: number; solid?: boolean } = {}): number {
    if (!this.room() || poly.length < 3) return -1;
    const p = poly.map(q => this.clamp(q)).map(round2);
    const idx = this.els.length;
    this.els.push({ type: "park", id: this.id("k"), priority: o.priority ?? 38, poly: p, style, features, ...(o.district ? { district: o.district } : {}) });
    this.occ.markPoly(p, o.solid === false ? OCC.SOFT : OCC.SOLID);
    return idx;
  }

  grove(poly: readonly V2[], species: GroveEl["species"], density: number, o: { clearings?: number; district?: string; priority?: number; mark?: boolean } = {}): number {
    if (!this.room() || poly.length < 3) return -1;
    const p = poly.map(q => this.clamp(q)).map(round2);
    const idx = this.els.length;
    this.els.push({ type: "grove", id: this.id("g"), priority: o.priority ?? 12, poly: p, species, density: clamp(density, 0.02, 1), clearings: o.clearings ?? 0.15, ...(o.district ? { district: o.district } : {}) });
    if (o.mark !== false) this.occ.markPoly(p, OCC.SOFT);
    return idx;
  }

  field(poly: readonly V2[], crop: FieldEl["crop"], angle: number, o: { fence?: boolean; hedge?: boolean; district?: string; priority?: number } = {}): number {
    if (!this.room() || poly.length < 3) return -1;
    const p = poly.map(q => this.clamp(q)).map(round2);
    const idx = this.els.length;
    this.els.push({ type: "field", id: this.id("f"), priority: o.priority ?? 20, poly: p, crop, angle: Math.round(normYaw(angle) * 10) / 10, fence: o.fence ?? false, hedge: o.hedge ?? false, ...(o.district ? { district: o.district } : {}) });
    this.occ.markPoly(p, OCC.SOFT);
    return idx;
  }

  terrace(poly: readonly V2[], level?: number, o: { blend?: number; district?: string; priority?: number } = {}): number {
    if (!this.room() || poly.length < 3) return -1;
    const p = poly.map(q => this.clamp(q)).map(round2);
    const idx = this.els.length;
    const el: TerraceEl = { type: "terrace", id: this.id("t"), priority: o.priority ?? 26, poly: p, blend: o.blend ?? 6, ...(level !== undefined ? { level: Math.round(level) } : {}), ...(o.district ? { district: o.district } : {}) };
    this.els.push(el);
    return idx;
  }

  gate(at: V2, outward: V2, kind: typeof GATE_KINDS[number] = "main") {
    if (this.gates.length >= 12) return;
    this.gates.push({ at: round2(this.clamp(at)), bearing: Math.round(bearingOf(outward) * 10) / 10, kind });
  }

  /** Is a footprint polygon clear of everything solid and on acceptable ground? */
  placeable(poly: readonly V2[], o: { maxSlope?: number; maxRange?: number; allow?: number } = {}): boolean {
    if (poly.some(p => !this.inside(p, 1))) return false;
    if (this.occ.hits(poly, (OCC.BUILDING | OCC.SOLID | OCC.WALL | OCC.ROAD) & ~(o.allow ?? 0)) > 0) return false;
    const t = this.T.plot(poly);
    return t.wet === 0 && t.slope <= (o.maxSlope ?? 0.7) && t.range <= (o.maxRange ?? 4.5);
  }

  /** Design a building and place it; -1 when the plot is blocked, wet, too steep or the budget is used up. */
  building(s: BuildingSpecIn): number {
    if (!this.room() || !this.inside(s.at, 4)) return -1;
    const w = Math.max(3, Math.round(s.w ?? 8)), d = Math.max(3, Math.round(s.d ?? 8)), yaw = normYaw(s.yaw);
    const check = { maxSlope: s.maxSlope, maxRange: s.maxRange, allow: s.allowOver };
    if (!this.placeable(orientedBox(s.at, w, d, rad(yaw)), check)) return -1;
    const district = s.district ?? this.districtAt(s.at)?.id;
    const kit = kitOf(this.allowed(s.kit ?? this.kitAt(s.at).id));
    const key = `${district ?? "-"}/${s.role}`;
    const avoid = this.recent.get(key) ?? [];
    const spec = designBuilding({ role: s.role, kit, seed: this.seedFor(`b${s.role}`), width: w, depth: d, height: s.height, wealth: s.wealth, complexity: s.complexity, avoid });
    const named = s.name ? { ...spec, name: sanitizeText(s.name, 40) } : spec;
    let poly = footprintPolygon(named, s.at, yaw);
    if (poly.length > 96) poly = simplifyPoly(poly, 96);
    poly = poly.map(round2);
    if (!this.placeable(poly, check)) return -1;
    const sig = buildingSignature(named);
    this.recent.set(key, [...avoid.slice(-7), sig]);
    const idx = this.els.length;
    this.els.push({ type: "building", id: this.id("b"), priority: s.priority ?? 80, at: round2(s.at), yaw: Math.round(yaw * 10) / 10, poly, spec: named, ...(district ? { district } : {}) } as BuildingEl);
    this.occ.markPoly(poly, OCC.BUILDING, 1.1);
    return idx;
  }

  /** Whether the monument designer offers `kind` right now. */
  canMonument(kind: string) { return MONUMENT_KINDS.includes(kind); }

  monument(s: MonumentSpecIn): number {
    if (!this.room()) return -1;
    const kit = kitOf(this.allowed(s.kit ?? this.kitAt(s.at).id));
    const design = designMonument(s.kind, { at: s.at, yaw: normYaw(s.yaw), kit, seed: this.seedFor(`m${s.kind}`), size: s.size, params: s.params });
    let poly = design.poly.map(p => round2(p as V2));
    if (poly.length > 96) poly = simplifyPoly(poly, 96);
    if (!s.noCheck) {
      const t = this.T.plot(poly, 18);
      const hits = this.occ.hits(poly, (OCC.BUILDING | OCC.SOLID | OCC.WALL | OCC.ROAD) & ~(s.allowOver ?? 0));
      if (poly.some(p => !this.inside(p, 0)) || hits > 0 || (!s.wetOk && t.wet > 0.1) || t.slope > (s.maxSlope ?? 1.1) || t.range > (s.maxRange ?? 14)) return -1;
    }
    const district = s.district ?? this.districtAt(s.at)?.id;
    const idx = this.els.length;
    this.els.push({
      type: "monument", id: this.id("m"), priority: s.priority ?? 90, kind: design.kind, at: round2(design.at as V2), yaw: normYaw(design.yaw), poly,
      params: design.params, height: design.height, ...(district ? { district } : {})
    } as MonumentEl);
    this.occ.markPoly(poly, OCC.SOLID, 2);
    return idx;
  }

  el(i: number): Element | undefined { return this.els[i] ?? undefined; }
  buildingAt(i: number): BuildingEl | undefined { const e = this.els[i]; return e && e.type === "building" ? e : undefined; }
  drop(i: number) { this.els[i] = null; }
  note(line: string) { if (this.chronicle.length < 12) this.chronicle.push(sanitizeText(line, 200)); }

  /** Elements that are still alive, in order. */
  live(): Element[] { return this.els.filter((e): e is Element => e !== null); }

  /** Lane from a door to the nearest road when the building is out of reach. Returns whether the building is reachable. */
  connect(i: number, reach = 7, maxDist = 46): boolean {
    const b = this.buildingAt(i);
    if (!b) return false;
    const door = doorPoint(b.at as V2, b.yaw, b.poly as V2[]);
    const near = this.roads.nearest(door, maxDist);
    if (!near) return false;
    if (near.edge <= reach) return true;
    const route = routePath(this.T, door, near.point, {
      step: 2, pad: 8, wander: 0.2, slope: 3,
      avoid: (x, z) => (this.occ.at(x, z) & (OCC.BUILDING | OCC.SOLID | OCC.WALL)) ? 60 : 0
    });
    if (route.some(p => this.occ.at(p[0], p[1]) & (OCC.BUILDING | OCC.SOLID))) return false;
    return this.road({ kind: "lane", pts: [door, ...route.slice(1)], width: 2, spline: false, spacing: 3 }) >= 0;
  }

  finish(opts: { concept: string; extra?: string[] }): MasterPlan {
    const elements = this.live();
    const slug = this.archetype.replace(/_/g, "-");
    const plan = {
      version: 1 as const,
      id: `${slug}-${this.input.seed}`.slice(0, 41),
      name: this.name,
      archetype: this.archetype,
      concept: sanitizeText(opts.concept, 600, this.name),
      seed: this.input.seed,
      revision: 0,
      center: round2(this.center),
      radius: this.radius,
      kit: this.kit.id,
      districts: this.districts,
      elements,
      gates: this.gates,
      chronicle: [...this.chronicle, ...(opts.extra ?? [])].slice(0, 12).map(c => sanitizeText(c, 200))
    };
    return MasterPlanSchema.parse(plan);
  }
}

/** Reduce a polygon to at most `max` vertices by dropping the least significant ones (smallest triangle area). */
export function simplifyPoly(poly: readonly V2[], max: number): V2[] {
  const pts = poly.map(p => [p[0], p[1]] as V2);
  while (pts.length > max) {
    let best = 0, bestArea = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length]!, b = pts[i]!, c = pts[(i + 1) % pts.length]!;
      const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
      if (area < bestArea) { bestArea = area; best = i; }
    }
    pts.splice(best, 1);
  }
  return pts.map(round2);
}

export { fbm, polygonArea, yawFacing };
