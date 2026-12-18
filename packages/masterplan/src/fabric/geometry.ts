import { Path, boundsOf, catmullRom, distToSegment, lerp2, pointInPolygon, polygonArea, polygonCentroid, signedDistance, type Bounds, type V2 } from "../geo.js";

const dedupe = (pts: readonly (readonly [number, number])[], closed: boolean): V2[] => {
  const out: V2[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.05) out.push([p[0], p[1]]);
  }
  if (closed && out.length > 2 && Math.hypot(out[0]![0] - out.at(-1)![0], out[0]![1] - out.at(-1)![1]) <= 0.05) out.pop();
  return out;
};

/** Control polygon bent into a spline; smooth 0 keeps the polyline, 1 is a full Catmull-Rom curve. */
export function splineOf(path: readonly (readonly [number, number])[], smooth: number, closed: boolean): V2[] {
  const base = dedupe(path, closed);
  if (smooth <= 0.03 || base.length < 3) return base;
  const spline = dedupe(catmullRom(base, 6 + Math.round(smooth * 6), closed), closed);
  if (smooth >= 0.99) return spline;
  const poly = new Path(base, closed);
  return spline.map(p => lerp2(poly.nearest(p).point, p, smooth));
}

export interface Near { dist: number; s: number; point: V2; tangent: V2; side: 1 | -1; index: number }

/** A polyline with arc length and a bucket index so thousands of nearest-point queries stay cheap. */
export class Centerline {
  readonly path: Path;
  readonly bounds: Bounds;
  private readonly cell = 8;
  private readonly grid = new Map<number, number[]>();
  private readonly stamp: Int32Array;
  private tick = 0;

  constructor(readonly pts: readonly V2[], readonly closed: boolean) {
    this.path = new Path(pts, closed);
    this.bounds = boundsOf(pts);
    this.stamp = new Int32Array(this.path.segments);
    for (let i = 0; i < this.path.segments; i++) {
      const a = pts[i]!, b = pts[(i + 1) % pts.length]!;
      for (let cx = Math.floor(Math.min(a[0], b[0]) / this.cell); cx <= Math.floor(Math.max(a[0], b[0]) / this.cell); cx++) {
        for (let cz = Math.floor(Math.min(a[1], b[1]) / this.cell); cz <= Math.floor(Math.max(a[1], b[1]) / this.cell); cz++) {
          const key = this.key(cx, cz);
          const list = this.grid.get(key);
          if (list) list.push(i); else this.grid.set(key, [i]);
        }
      }
    }
  }
  private key(cx: number, cz: number) { return (cx + 100_000) * 200_003 + (cz + 100_000); }
  get length() { return this.path.length; }
  at(s: number) { return this.path.at(s); }

  /** Nearest centerline point to a block centre within `maxDist`. */
  nearest(x: number, z: number, maxDist: number): Near | undefined {
    const px = x + 0.5, pz = z + 0.5, p: V2 = [px, pz];
    const c0 = Math.floor((px - maxDist) / this.cell), c1 = Math.floor((px + maxDist) / this.cell);
    const d0 = Math.floor((pz - maxDist) / this.cell), d1 = Math.floor((pz + maxDist) / this.cell);
    this.tick++;
    let best: Near | undefined;
    for (let cx = c0; cx <= c1; cx++) for (let cz = d0; cz <= d1; cz++) {
      const list = this.grid.get(this.key(cx, cz));
      if (!list) continue;
      for (const i of list) {
        if (this.stamp[i] === this.tick) continue;
        this.stamp[i] = this.tick;
        const a = this.pts[i]!, b = this.pts[(i + 1) % this.pts.length]!;
        const r = distToSegment(p, a, b);
        if (r.dist > maxDist || best && r.dist >= best.dist) continue;
        const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
        const tangent: V2 = [dx / l, dz / l];
        best = { dist: r.dist, s: this.path.cum[i]! + r.t * (this.path.cum[i + 1]! - this.path.cum[i]!), point: r.point, tangent,
          side: tangent[0] * (pz - r.point[1]) - tangent[1] * (px - r.point[0]) >= 0 ? 1 : -1, index: i };
      }
    }
    return best;
  }
}

/** Polygon with cached bounds, centroid, a visual centre and edge distance helpers. */
export class PolyGeo {
  readonly bounds: Bounds;
  readonly centroid: V2;
  readonly area: number;
  /** Direction of the longest edge in radians: the natural grain of the shape. */
  readonly grain: number;
  private poleCache: V2 | undefined;
  constructor(readonly poly: readonly V2[]) {
    this.bounds = boundsOf(poly);
    this.centroid = polygonCentroid(poly);
    this.area = polygonArea(poly);
    let best = -1, angle = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!, b = poly[(i + 1) % poly.length]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (l > best) { best = l; angle = Math.atan2(b[1] - a[1], b[0] - a[0]); }
    }
    this.grain = angle;
  }
  inside(x: number, z: number) {
    return x >= this.bounds.minX && x <= this.bounds.maxX + 1 && z >= this.bounds.minZ && z <= this.bounds.maxZ + 1 && pointInPolygon([x + 0.5, z + 0.5], this.poly);
  }
  /** Distance of the block centre to the outline, negative inside. */
  sdf(x: number, z: number) { return signedDistance([x + 0.5, z + 0.5], this.poly); }
  /** Point inside the polygon far from its edge (the centroid when that lies well inside). */
  get pole(): V2 {
    if (this.poleCache) return this.poleCache;
    let best: V2 = this.centroid, bestD = pointInPolygon(this.centroid, this.poly) ? -signedDistance(this.centroid, this.poly) : -1;
    const step = Math.max(1, Math.max(this.bounds.maxX - this.bounds.minX, this.bounds.maxZ - this.bounds.minZ) / 14);
    for (let x = this.bounds.minX; x <= this.bounds.maxX; x += step) for (let z = this.bounds.minZ; z <= this.bounds.maxZ; z += step) {
      const d = -signedDistance([x, z], this.poly);
      if (d > bestD * 1.15) { bestD = d; best = [x, z]; }
    }
    return this.poleCache = best;
  }
}

const roadLines = new WeakMap<object, Centerline>();
/** Cached centerline of a road-like element (road/wall paths); `smooth` and `closed` shape it. */
export function centerlineOf(el: { path: readonly (readonly [number, number])[]; closed: boolean; smooth?: number }): Centerline {
  let cl = roadLines.get(el);
  if (!cl) { cl = new Centerline(splineOf(el.path, el.smooth ?? 0, el.closed), el.closed); roadLines.set(el, cl); }
  return cl;
}

const polyGeos = new WeakMap<object, PolyGeo>();
export function polyGeoOf(el: { poly: readonly (readonly [number, number])[] }): PolyGeo {
  let g = polyGeos.get(el);
  if (!g) { g = new PolyGeo(el.poly.map(p => [p[0], p[1]] as V2)); polyGeos.set(el, g); }
  return g;
}
