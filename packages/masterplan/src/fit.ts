import { Path, boundsOf, catmullRom, distToSegment, lerp2, type Bounds, type V2 } from "./geo.js";
import { smoothstep } from "./noise.js";
import { planBounds, type BuildingEl, type Element, type FieldEl, type GroveEl, type MasterPlan, type MonumentEl, type ParkEl, type PlazaEl, type RoadEl, type TerraceEl, type WallEl } from "./plan.js";
import { PlanRaster, SURFACES, type SurfaceKind } from "./raster.js";
import { NO_WATER, type Heightfield } from "./terrain.js";

export interface FitReport {
  /** Cubic blocks that must be cut or filled (sum of |target - natural| over graded columns). */
  earthworks: number;
  /** Columns whose target differs from natural ground. */
  gradedColumns: number;
  moved: number;
  dropped: string[];
  notes: string[];
}
export interface FitResult { plan: MasterPlan; raster: PlanRaster; report: FitReport }

/** Ownership rank inside a priority: roads beat yards and fields, buildings beat everything but monuments. */
const TYPE_RANK = { grove: 0, field: 1, park: 2, terrace: 4, plaza: 5, wall: 6, road: 7, building: 8, monument: 9 } as const;
const keyOf = (el: Element) => el.priority * 16 + TYPE_RANK[el.type];
const YARD_KEY = 30 * 16 + 3;
/** Hard claims at or above this key beat blend rings; below it (fields, parks, groves) rings win. */
const RING_OVER = 400;
const YARD = 3;
const surf = (kind: SurfaceKind) => SURFACES.indexOf(kind);

const SLOPE: Record<RoadEl["kind"], number> = { avenue: 0.45, processional: 0.4, causeway: 0.45, ring: 0.6, street: 0.6, lane: 0.75, trail: 0.9 };
const SMOOTH: Record<RoadEl["kind"], number> = { avenue: 10, processional: 12, causeway: 8, ring: 8, street: 8, lane: 6, trail: 4 };
const ROAD_SURFACE: Record<RoadEl["kind"], SurfaceKind> = { avenue: "avenue", processional: "avenue", causeway: "avenue", ring: "street", street: "street", lane: "lane", trail: "trail" };
const MONUMENT_COURT = new Set(["castle", "keep", "gatehouse", "round_tower", "lighthouse", "amphitheater", "fountain_court"]);
const FREE_PLAZA = new Set<string>(["plaza", "court", "temple", "dock", "path", "yard", "lawn", "garden", "park"]);
const CROP_SURFACE: Record<FieldEl["crop"], SurfaceKind> = { wheat: "field", carrots: "field", potatoes: "field", beetroots: "field", hay: "field", orchard: "orchard", vineyard: "field", pasture: "pasture", meadow: "lawn", pumpkin: "field", melon: "field" };
const PARK_SURFACE: Record<ParkEl["style"], SurfaceKind> = { formal: "garden", garden: "garden", wild: "park", orchard: "orchard", cemetery: "park", grove: "park" };

const SOLID_BUILDING = 1, SOLID_WALKABLE = 2, SOLID_WALL = 3;

/** Control polygon bent into a spline, the same way the road rasterizer reads it. */
function splineOf(path: readonly (readonly [number, number])[], smooth: number, closed: boolean): V2[] {
  const base: V2[] = [];
  for (const p of path) {
    const last = base[base.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.05) base.push([p[0], p[1]]);
  }
  if (closed && base.length > 2 && Math.hypot(base[0]![0] - base.at(-1)![0], base[0]![1] - base.at(-1)![1]) <= 0.05) base.pop();
  if (smooth <= 0.03 || base.length < 3) return base;
  const spline = catmullRom(base, 6 + Math.round(smooth * 6), closed);
  if (smooth >= 0.99) return spline;
  const poly = new Path(base, closed);
  return spline.map(p => lerp2(poly.nearest(p).point, p, smooth));
}

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1]!;
};
const range = (values: number[]): [number, number] => {
  let lo = Infinity, hi = -Infinity;
  for (const v of values) { if (v < lo) lo = v; if (v > hi) hi = v; }
  return [lo, hi];
};

interface Window { x0: number; z0: number; w: number; h: number; inside: Uint8Array; dist: Float32Array }

class Fit {
  readonly bounds: Bounds;
  readonly W: number;
  readonly D: number;
  readonly nat: Int16Array;
  readonly wlev: Int16Array;
  readonly blur: Float32Array;
  readonly hKey: Int32Array;
  readonly sKey: Int32Array;
  readonly tgt: Float32Array;
  readonly surface: Uint8Array;
  readonly owner: Int16Array;
  readonly solid: Uint8Array;
  readonly ringW: Float32Array;
  readonly ringH: Float32Array;
  readonly scratchD: Float32Array;
  readonly scratchS: Float32Array;
  moved = 0;
  readonly dropped: string[] = [];
  readonly notes: string[] = [];

  constructor(readonly hf: Heightfield, bounds: Bounds) {
    this.bounds = bounds;
    this.W = bounds.maxX - bounds.minX + 1;
    this.D = bounds.maxZ - bounds.minZ + 1;
    const n = this.W * this.D;
    this.nat = new Int16Array(n);
    this.wlev = new Int16Array(n).fill(NO_WATER);
    for (let z = 0; z < this.D; z++) for (let x = 0; x < this.W; x++) {
      const wx = bounds.minX + x, wz = bounds.minZ + z, i = z * this.W + x;
      this.nat[i] = hf.groundAt(wx, wz);
      if (hf.wetAt(wx, wz)) this.wlev[i] = hf.waterAt(wx, wz) ?? NO_WATER;
    }
    this.blur = this.boxBlur(2);
    this.hKey = new Int32Array(n);
    this.sKey = new Int32Array(n);
    this.tgt = new Float32Array(n);
    this.surface = new Uint8Array(n);
    this.owner = new Int16Array(n).fill(-1);
    this.solid = new Uint8Array(n);
    this.ringW = new Float32Array(n);
    this.ringH = new Float32Array(n);
    this.scratchD = new Float32Array(n).fill(1e9);
    this.scratchS = new Float32Array(n);
  }

  private boxBlur(r: number): Float32Array {
    const { W, D, nat } = this;
    const tmp = new Float32Array(W * D), out = new Float32Array(W * D);
    for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
      let s = 0, c = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(W - 1, x + r); k++) { s += nat[z * W + k]!; c++; }
      tmp[z * W + x] = s / c;
    }
    for (let z = 0; z < D; z++) for (let x = 0; x < W; x++) {
      let s = 0, c = 0;
      for (let k = Math.max(0, z - r); k <= Math.min(D - 1, z + r); k++) { s += tmp[k * W + x]!; c++; }
      out[z * W + x] = s / c;
    }
    return out;
  }

  cell(x: number, z: number): number {
    const cx = Math.floor(x) - this.bounds.minX, cz = Math.floor(z) - this.bounds.minZ;
    return cx < 0 || cz < 0 || cx >= this.W || cz >= this.D ? -1 : cz * this.W + cx;
  }
  wx(i: number) { return this.bounds.minX + (i % this.W); }
  wz(i: number) { return this.bounds.minZ + Math.floor(i / this.W); }
  wet(i: number) { return this.wlev[i] !== NO_WATER; }
  /** Ground as the plan sees it: natural, or the level a stronger element already gave the column. */
  eff(i: number) { return this.hKey[i]! >= RING_OVER ? this.tgt[i]! : this.nat[i]!; }

  claim(i: number, key: number, h: number | undefined, kind: SurfaceKind | undefined, owner: number) {
    if (kind !== undefined && key >= this.sKey[i]!) { this.sKey[i] = key; this.surface[i] = surf(kind); this.owner[i] = owner; }
    if (h !== undefined && key >= this.hKey[i]!) { this.hKey[i] = key; this.tgt[i] = h; }
  }
  soft(i: number, strength: number, h: number) {
    if (strength > this.ringW[i]!) { this.ringW[i] = strength; this.ringH[i] = h; }
  }

  scan(poly: readonly (readonly [number, number])[], fn: (i: number) => void) {
    if (poly.length < 3) return;
    const bb = boundsOf(poly as V2[]);
    const z0 = Math.max(this.bounds.minZ, Math.floor(bb.minZ)), z1 = Math.min(this.bounds.maxZ, Math.ceil(bb.maxZ));
    const xs: number[] = [];
    for (let z = z0; z <= z1; z++) {
      const y = z + 0.5;
      xs.length = 0;
      for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
        const p = poly[a]!, q = poly[b]!;
        if ((p[1] > y) !== (q[1] > y)) xs.push((q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]) + p[0]);
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.max(this.bounds.minX, Math.ceil(xs[k]! - 0.5)), xb = Math.min(this.bounds.maxX, Math.floor(xs[k + 1]! - 0.5));
        for (let x = xa; x <= xb; x++) fn((z - this.bounds.minZ) * this.W + (x - this.bounds.minX));
      }
    }
  }

  cells(poly: readonly (readonly [number, number])[]): number[] {
    const out: number[] = [];
    this.scan(poly, i => out.push(i));
    return out;
  }

  /** Cells within `margin` of the polygon with the distance (in blocks) to its nearest inside cell. */
  window(poly: readonly (readonly [number, number])[], margin: number): Window {
    const bb = boundsOf(poly as V2[]);
    const x0 = Math.max(this.bounds.minX, Math.floor(bb.minX) - margin), z0 = Math.max(this.bounds.minZ, Math.floor(bb.minZ) - margin);
    const x1 = Math.min(this.bounds.maxX, Math.ceil(bb.maxX) + margin), z1 = Math.min(this.bounds.maxZ, Math.ceil(bb.maxZ) + margin);
    const w = Math.max(0, x1 - x0 + 1), h = Math.max(0, z1 - z0 + 1);
    const inside = new Uint8Array(w * h), dist = new Float32Array(w * h).fill(1e6);
    this.scan(poly, i => {
      const x = this.wx(i) - x0, z = this.wz(i) - z0;
      if (x >= 0 && z >= 0 && x < w && z < h) { inside[z * w + x] = 1; dist[z * w + x] = 0; }
    });
    const D2 = Math.SQRT2;
    for (let z = 0; z < h; z++) for (let x = 0; x < w; x++) {
      const i = z * w + x;
      let d = dist[i]!;
      if (x > 0) d = Math.min(d, dist[i - 1]! + 1);
      if (z > 0) {
        d = Math.min(d, dist[i - w]! + 1);
        if (x > 0) d = Math.min(d, dist[i - w - 1]! + D2);
        if (x < w - 1) d = Math.min(d, dist[i - w + 1]! + D2);
      }
      dist[i] = d;
    }
    for (let z = h - 1; z >= 0; z--) for (let x = w - 1; x >= 0; x--) {
      const i = z * w + x;
      let d = dist[i]!;
      if (x < w - 1) d = Math.min(d, dist[i + 1]! + 1);
      if (z < h - 1) {
        d = Math.min(d, dist[i + w]! + 1);
        if (x < w - 1) d = Math.min(d, dist[i + w + 1]! + D2);
        if (x > 0) d = Math.min(d, dist[i + w - 1]! + D2);
      }
      dist[i] = d;
    }
    return { x0, z0, w, h, inside, dist };
  }

  /**
   * Flat pad over the polygon with a skirt: `yard` blocks of pad-level ground (a hard claim), then a blend of up to
   * `maxBlend` blocks to the natural ground. Wet columns are never touched.
   */
  stampPad(win: Window, pad: number, key: number, owner: number, o: { surface: SurfaceKind; yardSurface?: SurfaceKind; yard: number; minBlend: number; maxBlend: number }) {
    let dev = 0;
    for (let z = 0; z < win.h; z++) for (let x = 0; x < win.w; x++) {
      const d = win.dist[z * win.w + x]!;
      if (d > 0 && d <= o.yard + 1.5) {
        const i = this.cell(win.x0 + x, win.z0 + z);
        if (i >= 0 && !this.wet(i)) dev = Math.max(dev, Math.abs(pad - this.nat[i]!));
      }
    }
    const blend = Math.max(o.minBlend, Math.min(o.maxBlend, Math.round(dev * 1.5) + 2));
    for (let z = 0; z < win.h; z++) for (let x = 0; x < win.w; x++) {
      const d = win.dist[z * win.w + x]!;
      if (d > o.yard + blend) continue;
      const i = this.cell(win.x0 + x, win.z0 + z);
      if (i < 0 || this.wet(i)) continue;
      if (d === 0) {
        if (this.solid[i] === SOLID_WALKABLE && o.surface !== "temple" && o.surface !== "court") continue;
        if (this.solid[i] === SOLID_WALL) continue;
        this.claim(i, key, pad, o.surface, owner);
      } else if (d <= o.yard) {
        if (this.solid[i]) continue;
        this.claim(i, o.yardSurface ? YARD_KEY : key, pad, o.yardSurface ?? o.surface, owner);
      } else {
        const s = smoothstep(0, 1, (d - o.yard) / blend);
        this.soft(i, 1 - s, pad + (this.nat[i]! - pad) * s);
      }
    }
  }

  /** Ground heights inside a field or park: flat on flat land, otherwise the blurred natural surface. */
  fieldHeights(poly: readonly (readonly [number, number])[], key: number, kind: SurfaceKind, owner: number) {
    const cells = this.cells(poly).filter(i => !this.wet(i));
    if (!cells.length) return;
    const hs = cells.map(i => this.nat[i]!).sort((a, b) => a - b);
    const lo = hs[Math.floor(hs.length * 0.1)]!, hi = hs[Math.floor(hs.length * 0.9)]!, mid = hs[hs.length >> 1]!;
    const flat = hi - lo <= 2;
    for (const i of cells) {
      const h = flat ? mid : Math.max(this.nat[i]! - 3, Math.min(this.nat[i]! + 3, Math.round(this.blur[i]!)));
      this.claim(i, key, h, kind, owner);
    }
  }

  /** Floor height of the nearest walkable (road or plaza) column around a point, if any is close. */
  walkableNear(p: V2, reach: number): number | undefined {
    let best: number | undefined, bestD = Infinity;
    for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
      const i = this.cell(p[0] + dx, p[1] + dz);
      if (i < 0 || this.solid[i] !== SOLID_WALKABLE) continue;
      const d = dx * dx + dz * dz;
      if (d < bestD) { bestD = d; best = this.tgt[i]!; }
    }
    return best;
  }

  /** Nearest distance of every column to a path, via per-segment bounding boxes; `visit` gets each touched column. */
  corridor(route: Path, reach: number, visit: (i: number, d: number, s: number) => void) {
    const touched: number[] = [];
    for (let k = 0; k < route.segments; k++) {
      const a = route.pts[k]!, b = route.pts[(k + 1) % route.pts.length]!;
      const x0 = Math.max(this.bounds.minX, Math.floor(Math.min(a[0], b[0]) - reach)), x1 = Math.min(this.bounds.maxX, Math.ceil(Math.max(a[0], b[0]) + reach));
      const z0 = Math.max(this.bounds.minZ, Math.floor(Math.min(a[1], b[1]) - reach)), z1 = Math.min(this.bounds.maxZ, Math.ceil(Math.max(a[1], b[1]) + reach));
      const segLen = route.cum[k + 1]! - route.cum[k]!;
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        const near = distToSegment([x + 0.5, z + 0.5], a, b);
        if (near.dist > reach) continue;
        const i = (z - this.bounds.minZ) * this.W + (x - this.bounds.minX);
        if (near.dist < this.scratchD[i]!) {
          if (this.scratchD[i]! >= 1e8) touched.push(i);
          this.scratchD[i] = near.dist;
          this.scratchS[i] = route.cum[k]! + near.t * segLen;
        }
      }
    }
    for (const i of touched) {
      const d = this.scratchD[i]!, s = this.scratchS[i]!;
      this.scratchD[i] = 1e9;
      visit(i, d, s);
    }
  }
}

const SHIFTS: V2[] = (() => {
  const out: V2[] = [[0, 0]];
  for (const r of [2, 4, 6, 9, 12]) for (let k = 0; k < 12; k++) out.push([Math.round(Math.cos(k * Math.PI / 6) * r), Math.round(Math.sin(k * Math.PI / 6) * r)]);
  return out;
})();

const shifted = (poly: readonly (readonly [number, number])[], s: V2): [number, number][] => poly.map(p => [p[0] + s[0], p[1] + s[1]]);

interface Profile {
  route: Path; n: number; closed: boolean; h: Float64Array; bridge: Uint8Array; blend: Uint8Array; steep: Uint8Array;
}

function roadProfile(f: Fit, el: RoadEl, key: number): Profile | undefined {
  const spline = splineOf(el.path, el.smooth, el.closed);
  if (spline.length < 2) return undefined;
  const route = new Path(spline, el.closed);
  if (route.length < 1) return undefined;
  const closed = el.closed && route.length > 12;
  const n = closed ? Math.max(8, Math.round(route.length)) : Math.max(2, Math.ceil(route.length) + 1);
  const pts: V2[] = [];
  for (let i = 0; i < n; i++) pts.push(route.at(closed ? route.length * i / n : route.length * i / (n - 1)).point);
  const hw = el.width / 2, slope = SLOPE[el.kind], cap = 6;
  const nat = new Float64Array(n), h = new Float64Array(n), anchored = new Uint8Array(n), bridge = new Uint8Array(n);
  const prev = (i: number) => closed ? (i + n - 1) % n : Math.max(0, i - 1);
  const next = (i: number) => closed ? (i + 1) % n : Math.min(n - 1, i + 1);
  const sideOf = (i: number): V2 => {
    const a = pts[prev(i)]!, b = pts[next(i)]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [-(b[1] - a[1]) / l, (b[0] - a[0]) / l];
  };
  const lateral = Math.min(hw * 0.7, 6);
  for (let i = 0; i < n; i++) {
    const p = pts[i]!, side = sideOf(i);
    let sum = 0, cnt = 0, deck = -Infinity;
    for (const off of lateral < 0.6 ? [0] : [0, -lateral, lateral]) {
      const c = f.cell(p[0] + side[0] * off, p[1] + side[1] * off);
      if (c < 0) continue;
      if (f.wet(c)) deck = Math.max(deck, f.wlev[c]! + 1);
      else { sum += f.eff(c); cnt++; }
    }
    if (deck > -Infinity) { nat[i] = deck; h[i] = deck; anchored[i] = 1; bridge[i] = 1; continue; }
    const c = f.cell(p[0], p[1]);
    nat[i] = cnt ? sum / cnt : c >= 0 ? f.nat[c]! : 0;
    h[i] = nat[i]!;
    if (c >= 0 && f.solid[c] && f.hKey[c]! > key) { h[i] = f.tgt[c]!; nat[i] = h[i]!; anchored[i] = 1; }
  }
  // Ends that stop at the edge of a stronger road or plaza meet it at its height.
  if (!closed) for (const i of [0, n - 1]) {
    if (anchored[i]) continue;
    const near = f.walkableNear(pts[i]!, Math.ceil(hw) + 2);
    if (near !== undefined) { h[i] = near; anchored[i] = 1; }
  }
  // A bridge deck is held one sample beyond the water so the abutments sit level with it.
  for (let i = 0; i < n; i++) {
    if (!bridge[i]) continue;
    for (const j of [next(i), prev(i)]) if (!bridge[j] && !anchored[j]) { h[j] = h[i]!; anchored[j] = 1; }
  }
  const at = (a: Float64Array, i: number) => a[closed ? ((i % n) + n) % n : Math.min(n - 1, Math.max(0, i))]!;
  const radius = Math.min(SMOOTH[el.kind], Math.max(1, Math.floor(n / 4)));
  for (let pass = 0; pass < 2; pass++) {
    const copy = Float64Array.from(h);
    for (let i = 0; i < n; i++) {
      if (anchored[i]) continue;
      let s = 0;
      for (let k = -radius; k <= radius; k++) s += at(copy, i + k);
      h[i] = s / (2 * radius + 1);
    }
  }
  const limit = () => {
    const laps = closed ? 2 : 1;
    for (let round = 0; round < 3; round++) {
      for (let lap = 0; lap < laps; lap++) for (let i = closed ? 0 : 1; i < n; i++) {
        const before = h[prev(i)]!;
        if (!anchored[i]) h[i] = Math.max(before - slope, Math.min(before + slope, h[i]!));
      }
      for (let lap = 0; lap < laps; lap++) for (let i = closed ? n - 1 : n - 2; i >= 0; i--) {
        const after = h[next(i)]!;
        if (!anchored[i]) h[i] = Math.max(after - slope, Math.min(after + slope, h[i]!));
      }
    }
  };
  limit();
  for (let i = 0; i < n; i++) if (!anchored[i]) h[i] = Math.max(nat[i]! - cap, Math.min(nat[i]! + cap, h[i]!));
  limit();
  const rounded = new Float64Array(n);
  for (let i = 0; i < n; i++) rounded[i] = Math.round(h[i]!);
  const blend = new Uint8Array(n), steep = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = pts[i]!, side = sideOf(i);
    let dev = 0;
    for (const sgn of [-1, 1]) {
      const c = f.cell(p[0] + side[0] * sgn * (hw + 1), p[1] + side[1] * sgn * (hw + 1));
      if (c >= 0 && !f.wet(c)) dev = Math.max(dev, Math.abs(rounded[i]! - f.nat[c]!));
    }
    blend[i] = Math.max(2, Math.min(6, Math.round(dev * 1.3) + 1));
    const g = Math.abs(at(rounded, i + 1) - at(rounded, i - 1)) / 2;
    steep[i] = g >= 0.7 && !bridge[i] && el.kind !== "avenue" && el.kind !== "processional" ? 1 : 0;
  }
  return { route, n, closed, h: rounded, bridge, blend, steep };
}

function stampRoad(f: Fit, el: RoadEl, idx: number, key: number) {
  const prof = roadProfile(f, el, key);
  if (!prof) return;
  const hw = el.width / 2;
  const route = new Path(prof.route.resample(1.5), prof.closed);
  const base = ROAD_SURFACE[el.kind];
  const perBlock = prof.closed ? prof.n / route.length : (prof.n - 1) / route.length;
  f.corridor(route, hw + 6.5, (i, d, s) => {
    let j = Math.round(s * perBlock);
    j = prof.closed ? ((j % prof.n) + prof.n) % prof.n : Math.min(prof.n - 1, Math.max(0, j));
    const H = prof.h[j]!;
    if (d <= hw) {
      const bridge = prof.bridge[j] === 1;
      if ((f.wet(i) && !bridge) || f.solid[i] === SOLID_BUILDING || f.hKey[i]! > key) return;
      f.claim(i, key, H, bridge ? "bridge" : prof.steep[j] ? "stairs" : base, idx);
      f.solid[i] = SOLID_WALKABLE;
    } else if (!f.wet(i) && d <= hw + prof.blend[j]!) {
      const s2 = smoothstep(0, 1, (d - hw) / prof.blend[j]!);
      f.soft(i, 1 - s2, H + (f.nat[i]! - H) * s2);
    }
  });
}

function fitBuilding(f: Fit, el: BuildingEl, idx: number): BuildingEl | undefined {
  const cap = 6;
  let best: { cost: number; shift: V2; pad: number } | undefined;
  const yaw = el.yaw * Math.PI / 180, face: V2 = [-Math.sin(yaw), Math.cos(yaw)];
  let reachOut = 0;
  for (const p of el.poly) reachOut = Math.max(reachOut, (p[0] - el.at[0]) * face[0] + (p[1] - el.at[1]) * face[1]);
  for (const sh of SHIFTS) {
    const poly = sh[0] || sh[1] ? shifted(el.poly, sh) : el.poly;
    const cells = f.cells(poly);
    if (cells.length < 4) continue;
    let wet = 0, solid = 0, walk = 0, water = -Infinity;
    const hs: number[] = [];
    for (const i of cells) {
      if (f.wet(i)) { wet++; continue; }
      if (f.solid[i] === SOLID_BUILDING) solid++;
      else if (f.solid[i]) walk++;
      hs.push(f.eff(i));
    }
    if (wet > 0 || solid > 0 || walk > cells.length * 0.1) continue;
    const [lo, hi] = range(hs);
    if (hi - lo > cap * 2) continue;
    const win = f.window(poly, 4);
    for (let z = 0; z < win.h; z++) for (let x = 0; x < win.w; x++) {
      if (win.dist[z * win.w + x]! > 4) continue;
      const c = f.cell(win.x0 + x, win.z0 + z);
      if (c >= 0 && f.wet(c)) water = Math.max(water, f.wlev[c]! + 1);
    }
    let pad = median(hs);
    const road = f.walkableNear([el.at[0] + sh[0] + face[0] * (reachOut + 1.5), el.at[1] + sh[1] + face[1] * (reachOut + 1.5)], 7);
    if (road !== undefined) pad = Math.max(road - 1, Math.min(road + 3, pad));
    if (water > -Infinity) pad = Math.max(pad, water);
    pad = Math.round(Math.max(hi - cap, Math.min(lo + cap, pad)));
    if (water > -Infinity && pad < water) continue;
    let work = 0;
    for (const h of hs) work += Math.abs(h - pad);
    const cost = work / hs.length + Math.hypot(sh[0], sh[1]) * 0.8 + (road === undefined ? 0 : Math.abs(pad - road) * 0.3);
    if (!best || cost < best.cost) best = { cost, shift: sh, pad };
    if (!sh[0] && !sh[1] && work / hs.length < 2.2) break;
  }
  if (!best) return undefined;
  const moved = best.shift[0] !== 0 || best.shift[1] !== 0;
  const out: BuildingEl = moved ? { ...el, at: [el.at[0] + best.shift[0], el.at[1] + best.shift[1]], poly: shifted(el.poly, best.shift) } : { ...el };
  if (moved) f.moved++;
  out.pad = Math.max(-64, Math.min(319, best.pad));
  for (const i of f.cells(out.poly)) f.solid[i] = f.solid[i] || SOLID_BUILDING;
  f.stampPad(f.window(out.poly, YARD + 9), out.pad, keyOf(out), idx, { surface: "building", yardSurface: "yard", yard: YARD, minBlend: 3, maxBlend: 9 });
  return out;
}

function fitMonument(f: Fit, el: MonumentEl, idx: number): MonumentEl | undefined {
  const cap = 8;
  let best: { cost: number; shift: V2; pad: number; wet: number } | undefined;
  for (const sh of SHIFTS.filter((_, k) => k === 0 || k % 3 === 1)) {
    const poly = sh[0] || sh[1] ? shifted(el.poly, sh) : el.poly;
    const cells = f.cells(poly);
    if (!cells.length) continue;
    let wet = 0, overlap = 0, water = -Infinity;
    const hs: number[] = [];
    for (const i of cells) {
      if (f.solid[i] === SOLID_BUILDING) overlap++;
      if (f.wet(i)) { wet++; water = Math.max(water, f.wlev[i]! + 1); continue; }
      hs.push(f.eff(i));
    }
    if (!hs.length) continue;
    const [lo, hi] = range(hs);
    let pad = median(hs);
    if (water > -Infinity) pad = Math.max(pad, water);
    pad = Math.round(hi - lo <= cap * 2 ? Math.max(hi - cap, Math.min(lo + cap, pad)) : pad);
    let work = 0, excess = 0;
    for (const h of hs) { work += Math.abs(h - pad); if (Math.abs(h - pad) > cap) excess++; }
    const cost = wet / cells.length * 300 + excess / hs.length * 200 + work / hs.length * 3 + overlap / cells.length * 400 + Math.hypot(sh[0], sh[1]) * 0.6;
    if (!best || cost < best.cost) best = { cost, shift: sh, pad, wet: wet / cells.length };
    if (!sh[0] && !sh[1] && cost < 8) break;
  }
  if (!best || best.wet > 0.6) return undefined;
  const moved = best.shift[0] !== 0 || best.shift[1] !== 0;
  const out: MonumentEl = moved ? { ...el, at: [el.at[0] + best.shift[0], el.at[1] + best.shift[1]], poly: shifted(el.poly, best.shift) } : { ...el };
  if (moved) f.moved++;
  out.pad = Math.max(-64, Math.min(319, best.pad));
  for (const i of f.cells(out.poly)) f.solid[i] = f.solid[i] || SOLID_BUILDING;
  f.stampPad(f.window(out.poly, 16), out.pad, keyOf(out), idx, { surface: MONUMENT_COURT.has(out.kind) ? "court" : "temple", yard: 0, minBlend: 4, maxBlend: 14 });
  return out;
}

function fitPlaza(f: Fit, el: PlazaEl, idx: number) {
  const dock = el.surface === "dock";
  const surface = FREE_PLAZA.has(el.surface) ? el.surface as SurfaceKind : "plaza";
  const cells = f.cells(el.poly);
  const dry = cells.filter(i => !f.wet(i));
  if (!dry.length && !dock) return;
  let h: number;
  if (dock) {
    let water = -Infinity;
    for (const i of cells) if (f.wet(i)) water = Math.max(water, f.wlev[i]! + 1);
    h = water > -Infinity ? water : median(dry.map(i => f.eff(i)));
  } else {
    const hs = dry.map(i => f.eff(i)), [lo, hi] = range(hs);
    h = Math.round(Math.max(hi - 8, Math.min(lo + 8, median(hs))));
  }
  const key = keyOf(el);
  for (const i of cells) {
    if ((f.wet(i) && !dock) || f.solid[i] === SOLID_BUILDING) continue;
    f.claim(i, key, h, surface, idx);
    if (f.sKey[i] === key) f.solid[i] = SOLID_WALKABLE;
  }
  f.stampPad(f.window(el.poly, 12), h, key, idx, { surface, yard: 0, minBlend: 3, maxBlend: 8 });
}

function fitTerrace(f: Fit, el: TerraceEl, idx: number): TerraceEl {
  const cells = f.cells(el.poly).filter(i => !f.wet(i));
  if (!cells.length) return el;
  const level = el.level ?? Math.round(median(cells.map(i => f.nat[i]!)));
  const key = keyOf(el);
  for (const i of cells) f.claim(i, key, level, undefined, idx);
  const win = f.window(el.poly, el.blend);
  for (let z = 0; z < win.h; z++) for (let x = 0; x < win.w; x++) {
    const d = win.dist[z * win.w + x]!;
    if (d <= 0 || d > el.blend) continue;
    const i = f.cell(win.x0 + x, win.z0 + z);
    if (i < 0 || f.wet(i)) continue;
    const s = smoothstep(0, 1, d / el.blend);
    f.soft(i, 1 - s, level + (f.nat[i]! - level) * s);
  }
  return { ...el, level };
}

function fitWall(f: Fit, el: WallEl, idx: number) {
  const spline = splineOf(el.path, 0.15, el.closed);
  if (spline.length < 2) return;
  const route = new Path(new Path(spline, el.closed).resample(1), el.closed);
  const key = keyOf(el), half = Math.max(0.8, el.thickness / 2 + 0.3);
  const gates = el.gates.map(g => ({ s: g.at * route.length, half: g.width / 2 + 0.5 }));
  f.corridor(route, half, (i, _d, s) => {
    if (f.wet(i) || f.solid[i]) return;
    for (const g of gates) {
      const gap = Math.abs(g.s - s);
      if (gap <= g.half || (el.closed && route.length - gap <= g.half)) return;
    }
    f.claim(i, key, f.eff(i), "wall", idx);
    if (f.sKey[i] === key) f.solid[i] = SOLID_WALL;
  });
}

/**
 * Fit the plan to the terrain and produce the graded raster: pads for buildings/monuments/plazas, smoothed road
 * profiles, terraces, surface kinds and ownership. Elements that cannot be fitted are moved or dropped.
 */
export function fitPlan(plan: MasterPlan, hf: Heightfield): FitResult {
  const f = new Fit(hf, planBounds(plan, 30));
  const els = plan.elements;
  const result: (Element | undefined)[] = els.slice();
  const order = (type: Element["type"]) => els.map((el, i) => ({ el, i })).filter(e => e.el.type === type).sort((a, b) => keyOf(b.el) - keyOf(a.el) || a.i - b.i);

  for (const { el, i } of order("terrace")) result[i] = fitTerrace(f, el as TerraceEl, i);
  for (const { el, i } of order("plaza")) fitPlaza(f, el as PlazaEl, i);
  for (const { el, i } of order("monument")) {
    const fitted = fitMonument(f, el as MonumentEl, i);
    if (fitted) result[i] = fitted;
    else { result[i] = undefined; f.dropped.push(el.id); f.notes.push(`monument ${el.id} stood mostly in water`); }
  }
  for (const { el, i } of order("road")) stampRoad(f, el as RoadEl, i, keyOf(el));
  for (const { el, i } of order("wall")) fitWall(f, el as WallEl, i);
  let lost = 0;
  for (const { el, i } of order("building")) {
    const fitted = fitBuilding(f, el as BuildingEl, i);
    if (fitted) result[i] = fitted;
    else { result[i] = undefined; f.dropped.push(el.id); lost++; }
  }
  if (lost) f.notes.push(`${lost} building(s) found no dry, free, gentle spot`);
  for (const { el, i } of order("field")) f.fieldHeights((el as FieldEl).poly, keyOf(el), CROP_SURFACE[(el as FieldEl).crop], i);
  for (const { el, i } of order("park")) f.fieldHeights((el as ParkEl).poly, keyOf(el), PARK_SURFACE[(el as ParkEl).style], i);
  for (const { el, i } of order("grove")) for (const c of f.cells((el as GroveEl).poly)) f.claim(c, keyOf(el), undefined, "natural", i);

  const remap = new Int16Array(els.length + 1).fill(-1);
  const kept: Element[] = [];
  result.forEach((el, i) => { if (el) { remap[i] = kept.length; kept.push(el); } });
  const raster = new PlanRaster(f.bounds);
  let earthworks = 0, graded = 0;
  for (let i = 0; i < f.nat.length; i++) {
    const hard = f.hKey[i]! > 0 ? f.tgt[i]! : undefined;
    const h = f.ringW[i]! > 0.04 && (hard === undefined || f.hKey[i]! < RING_OVER) ? f.ringH[i]! : hard;
    if (h !== undefined) {
      const t = Math.max(-64, Math.min(319, Math.round(h)));
      raster.target[i] = t;
      const d = Math.abs(t - f.nat[i]!);
      if (d > 0) { earthworks += d; graded++; }
    }
    raster.surface[i] = f.surface[i]!;
    const o = f.owner[i]!;
    raster.owner[i] = o >= 0 ? remap[o]! : -1;
  }
  return { plan: { ...plan, elements: kept }, raster, report: { earthworks, gradedColumns: graded, moved: f.moved, dropped: f.dropped, notes: f.notes } };
}
