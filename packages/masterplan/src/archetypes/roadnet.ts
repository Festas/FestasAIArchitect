import { type V2, cellKey, distToSegment, dist, norm, sub, pointInPolygon, signedDistance, boundsOf } from "../geo.js";
import type { Element, MasterPlan, PlazaEl, RoadEl } from "../plan.js";

export interface RoadHit {
  /** Distance to the centre line. */
  dist: number;
  /** Distance to the nearest edge of the carriageway (can be negative inside it). */
  edge: number;
  point: V2;
  tangent: V2;
  /** Index of the road in the owner's element list. */
  road: number;
  hw: number;
  kind: string;
}

interface Seg { a: V2; b: V2; hw: number; road: number; kind: string }

/** Spatial hash over road segments; shared by the generators, the critic, the reviser and the fitter. */
export class RoadIdx {
  private readonly grid = new Map<number, Seg[]>();
  private readonly cell = 12;
  count = 0;

  add(road: number, pts: readonly V2[], width: number, kind: string, closed = false): void {
    const hw = width / 2, n = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      const seg: Seg = { a, b, hw, road, kind };
      const x0 = Math.floor((Math.min(a[0], b[0]) - hw) / this.cell), x1 = Math.floor((Math.max(a[0], b[0]) + hw) / this.cell);
      const z0 = Math.floor((Math.min(a[1], b[1]) - hw) / this.cell), z1 = Math.floor((Math.max(a[1], b[1]) + hw) / this.cell);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        const k = cellKey(x, z);
        const list = this.grid.get(k);
        if (list) list.push(seg); else this.grid.set(k, [seg]);
      }
    }
    this.count++;
  }

  /** Nearest road edge within `maxDist` of the centre line; `skip` excludes a road (for junction tests). */
  nearest(p: V2, maxDist = 30, skip = -1): RoadHit | undefined {
    const r = Math.ceil(maxDist / this.cell);
    const cx = Math.floor(p[0] / this.cell), cz = Math.floor(p[1] / this.cell);
    let best: RoadHit | undefined;
    const seen = new Set<Seg>();
    for (let x = cx - r; x <= cx + r; x++) for (let z = cz - r; z <= cz + r; z++) {
      const list = this.grid.get(cellKey(x, z));
      if (!list) continue;
      for (const s of list) {
        if (s.road === skip || seen.has(s)) continue;
        seen.add(s);
        const h = distToSegment(p, s.a, s.b);
        if (h.dist > maxDist + s.hw) continue;
        const edge = h.dist - s.hw;
        if (!best || edge < best.edge) best = { dist: h.dist, edge, point: h.point, tangent: norm(sub(s.b, s.a)), road: s.road, hw: s.hw, kind: s.kind };
      }
    }
    return best && best.edge <= maxDist ? best : undefined;
  }
}

export function buildRoadIdx(plan: MasterPlan): RoadIdx {
  const idx = new RoadIdx();
  plan.elements.forEach((e, i) => { if (e.type === "road") idx.add(i, e.path as V2[], e.width, e.kind, e.closed); });
  return idx;
}

/** Points along a polyline every `step` blocks, including the ends. */
export function samplePath(pts: readonly V2[], step: number, closed = false): V2[] {
  const out: V2[] = [];
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
    const l = dist(a, b), k = Math.max(1, Math.ceil(l / step));
    for (let j = 0; j < k; j++) out.push([a[0] + (b[0] - a[0]) * j / k, a[1] + (b[1] - a[1]) * j / k]);
  }
  if (!closed) out.push(pts[pts.length - 1]!);
  return out;
}

class Dsu {
  private readonly parent: Int32Array;
  constructor(n: number) { this.parent = Int32Array.from({ length: n }, (_, i) => i); }
  find(x: number): number { while (this.parent[x] !== x) { this.parent[x] = this.parent[this.parent[x]!]!; x = this.parent[x]!; } return x; }
  union(a: number, b: number) { const ra = this.find(a), rb = this.find(b); if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb); }
}

export interface RoadGraph {
  idx: RoadIdx;
  /** Component id (the smallest element index in it) per element index, -1 for elements that are not walkable. */
  comp: Int32Array;
  /** Component of the network with the greatest road length. */
  main: number;
  length: Map<number, number>;
  /** Road ends (open roads) that touch nothing: [element index, point]. */
  deadEnds: { road: number; at: V2 }[];
}

/** Connectivity of roads and plazas: two walkable elements are joined when their carriageways touch. */
export function roadGraph(plan: MasterPlan, idx = buildRoadIdx(plan)): RoadGraph {
  const els = plan.elements, dsu = new Dsu(els.length);
  const plazas = els.map((e, i) => ({ e, i })).filter((x): x is { e: PlazaEl; i: number } => x.e.type === "plaza")
    .map(x => ({ i: x.i, poly: x.e.poly as V2[], box: boundsOf(x.e.poly as V2[]) }));
  const walk = new Uint8Array(els.length);
  const length = new Map<number, number>();
  const deadEnds: { road: number; at: V2 }[] = [];
  els.forEach((e, i) => {
    if (e.type !== "road") return;
    walk[i] = 1;
    const pts = e.path as V2[];
    for (const p of samplePath(pts, 3, e.closed)) {
      const hit = idx.nearest(p, e.width / 2 + 4, i);
      if (hit && hit.edge <= e.width / 2 + 1.2) dsu.union(i, hit.road);
      for (const pl of plazas) {
        if (p[0] < pl.box.minX - 2 || p[0] > pl.box.maxX + 2 || p[1] < pl.box.minZ - 2 || p[1] > pl.box.maxZ + 2) continue;
        if (pointInPolygon(p, pl.poly) || signedDistance(p, pl.poly) < 1.5 + e.width / 2) { dsu.union(i, pl.i); walk[pl.i] = 1; }
      }
    }
  });
  const comp = new Int32Array(els.length).fill(-1);
  els.forEach((e, i) => {
    if (!walk[i]) return;
    comp[i] = dsu.find(i);
    if (e.type === "road") length.set(comp[i]!, (length.get(comp[i]!) ?? 0) + pathLength(e.path as V2[], e.closed));
  });
  let main = -1, best = -1;
  for (const [c, l] of length) if (l > best) { best = l; main = c; }
  els.forEach((e, i) => {
    if (e.type !== "road" || e.closed) return;
    const pts = e.path as V2[];
    for (const at of [pts[0]!, pts[pts.length - 1]!]) {
      const hit = idx.nearest(at, e.width / 2 + 5, i);
      if (!hit || hit.edge > e.width / 2 + 1.5) deadEnds.push({ road: i, at });
    }
  });
  return { idx, comp, main, length, deadEnds };
}

export function pathLength(pts: readonly V2[], closed = false): number {
  let s = 0;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) s += dist(pts[i]!, pts[(i + 1) % pts.length]!);
  return s;
}

/** Unit vector the front door of a building looks along (the building's +z axis turned by yaw degrees). */
export function facingOf(yawDeg: number): V2 {
  const y = yawDeg * Math.PI / 180;
  return [-Math.sin(y), Math.cos(y)];
}
/** Yaw in degrees (normalised to [-180, 180]) for a door that faces along `f`. */
export function yawFacing(f: V2): number {
  let d = Math.atan2(-f[0], f[1]) * 180 / Math.PI;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/** Where a building's door opens: just past the footprint along its facing direction. */
export function doorPoint(at: V2, yawDeg: number, poly: readonly V2[]): V2 {
  const f = facingOf(yawDeg);
  let reach = 0;
  for (const p of poly) reach = Math.max(reach, (p[0] - at[0]) * f[0] + (p[1] - at[1]) * f[1]);
  return [at[0] + f[0] * (reach + 0.8), at[1] + f[1] * (reach + 0.8)];
}

export type Walkable = RoadEl | PlazaEl;
export const isRoad = (e: Element): e is RoadEl => e.type === "road";
