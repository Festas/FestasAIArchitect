/** 2D vector geometry for plans: polygons, paths, splines, Voronoi cells, Poisson sampling and rasterization. */
import type { Rng } from "./rng.js";

export type V2 = [number, number];
export interface Bounds { minX: number; minZ: number; maxX: number; maxZ: number }

export const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: V2, k: number): V2 => [a[0] * k, a[1] * k];
export const dot = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: V2, b: V2) => a[0] * b[1] - a[1] * b[0];
export const len = (a: V2) => Math.hypot(a[0], a[1]);
export const dist = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const norm = (a: V2): V2 => { const l = len(a); return l < 1e-9 ? [1, 0] : [a[0] / l, a[1] / l]; };
/** Rotate +90 degrees (x to the right, z towards the viewer). */
export const perp = (a: V2): V2 => [-a[1], a[0]];
export const lerp2 = (a: V2, b: V2, t: number): V2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const rotate = (p: V2, angle: number): V2 => {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
};
export const rotateAround = (p: V2, center: V2, angle: number): V2 => add(rotate(sub(p, center), angle), center);
export const angleOf = (a: V2) => Math.atan2(a[1], a[0]);
export const fromAngle = (angle: number, length = 1): V2 => [Math.cos(angle) * length, Math.sin(angle) * length];
export const deg = (radians: number) => radians * 180 / Math.PI;
export const rad = (degrees: number) => degrees * Math.PI / 180;

/** Smallest absolute difference between two angles (radians), in [0, PI]. */
export function angleGap(a: number, b: number): number {
  let d = Math.abs(a - b) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d;
}

export function boundsOf(points: readonly V2[]): Bounds {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, minZ, maxX, maxZ };
}
export const expandBounds = (b: Bounds, d: number): Bounds => ({ minX: b.minX - d, minZ: b.minZ - d, maxX: b.maxX + d, maxZ: b.maxZ + d });
export const boundsOverlap = (a: Bounds, b: Bounds) => a.minX <= b.maxX && a.maxX >= b.minX && a.minZ <= b.maxZ && a.maxZ >= b.minZ;
export const boundsContain = (b: Bounds, p: V2) => p[0] >= b.minX && p[0] <= b.maxX && p[1] >= b.minZ && p[1] <= b.maxZ;
export const rectPolygon = (b: Bounds): V2[] => [[b.minX, b.minZ], [b.maxX, b.minZ], [b.maxX, b.maxZ], [b.minX, b.maxZ]];

/** Signed area; positive when the vertices run counter-clockwise in a standard x-right, z-up frame. */
export function signedArea(poly: readonly V2[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}
export const polygonArea = (poly: readonly V2[]) => Math.abs(signedArea(poly));
export const polygonPerimeter = (poly: readonly V2[]) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) s += dist(poly[i]!, poly[(i + 1) % poly.length]!);
  return s;
};

export function polygonCentroid(poly: readonly V2[]): V2 {
  const area = signedArea(poly);
  if (Math.abs(area) < 1e-9) {
    const n = poly.length || 1;
    return [poly.reduce((s, p) => s + p[0], 0) / n, poly.reduce((s, p) => s + p[1], 0) / n];
  }
  let cx = 0, cz = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const f = a[0] * b[1] - b[0] * a[1];
    cx += (a[0] + b[0]) * f;
    cz += (a[1] + b[1]) * f;
  }
  return [cx / (6 * area), cz / (6 * area)];
}

/** Even-odd containment. */
export function pointInPolygon(p: V2, poly: readonly V2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export function distToSegment(p: V2, a: V2, b: V2): { dist: number; t: number; point: V2 } {
  const ab = sub(b, a), l2 = dot(ab, ab);
  const t = l2 < 1e-12 ? 0 : Math.min(1, Math.max(0, dot(sub(p, a), ab) / l2));
  const point: V2 = [a[0] + ab[0] * t, a[1] + ab[1] * t];
  return { dist: dist(p, point), t, point };
}

/** Distance to the polygon outline, negative inside. */
export function signedDistance(p: V2, poly: readonly V2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, distToSegment(p, poly[i]!, poly[(i + 1) % poly.length]!).dist);
  return pointInPolygon(p, poly) ? -best : best;
}

export function segmentsIntersect(a: V2, b: V2, c: V2, d: V2): V2 | undefined {
  const r = sub(b, a), s = sub(d, c), den = cross(r, s);
  if (Math.abs(den) < 1e-12) return undefined;
  const t = cross(sub(c, a), s) / den, u = cross(sub(c, a), r) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + r[0] * t, a[1] + r[1] * t] : undefined;
}

/** Two polygons overlap when an edge crosses or one contains a vertex of the other. */
export function polygonsOverlap(a: readonly V2[], b: readonly V2[]): boolean {
  if (!boundsOverlap(boundsOf(a), boundsOf(b))) return false;
  for (let i = 0; i < a.length; i++) {
    const p = a[i]!, q = a[(i + 1) % a.length]!;
    for (let j = 0; j < b.length; j++) if (segmentsIntersect(p, q, b[j]!, b[(j + 1) % b.length]!)) return true;
  }
  return pointInPolygon(a[0]!, b) || pointInPolygon(b[0]!, a);
}

export const ensureCCW = (poly: V2[]): V2[] => signedArea(poly) < 0 ? [...poly].reverse() : poly;

export function regularPolygon(center: V2, radius: number, sides: number, rotation = 0): V2[] {
  return Array.from({ length: sides }, (_, i) => add(center, fromAngle(rotation + i * 2 * Math.PI / sides, radius)));
}
export function ellipsePolygon(center: V2, rx: number, rz: number, sides = 24, rotation = 0): V2[] {
  return Array.from({ length: sides }, (_, i) => {
    const a = i * 2 * Math.PI / sides;
    return add(center, rotate([Math.cos(a) * rx, Math.sin(a) * rz], rotation));
  });
}
/** Rectangle of `w` x `d` around `center`, turned by `yaw` radians. */
export const orientedBox = (center: V2, w: number, d: number, yaw: number): V2[] =>
  ([[-w / 2, -d / 2], [w / 2, -d / 2], [w / 2, d / 2], [-w / 2, d / 2]] as V2[]).map(p => add(rotate(p, yaw), center));
export const transformPoly = (poly: readonly V2[], center: V2, yaw: number): V2[] => poly.map(p => add(rotate(p, yaw), center));

/** Offset a polygon inwards (d > 0) or outwards (d < 0) along miter-limited vertex normals. */
export function insetPolygon(poly: readonly V2[], d: number): V2[] | undefined {
  const ccw = signedArea(poly) >= 0;
  const out: V2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const prev = poly[(i + poly.length - 1) % poly.length]!, cur = poly[i]!, next = poly[(i + 1) % poly.length]!;
    const e1 = norm(sub(cur, prev)), e2 = norm(sub(next, cur));
    const n1 = ccw ? perp(e1) : mul(perp(e1), -1), n2 = ccw ? perp(e2) : mul(perp(e2), -1);
    const m = add(n1, n2), ml = len(m);
    if (ml < 1e-6) { out.push(add(cur, mul(n1, d))); continue; }
    const miter = Math.min(3, 2 / ml);
    out.push(add(cur, mul(norm(m), d * Math.max(1, miter))));
  }
  const result = signedArea(out) * signedArea(poly) > 0 && polygonArea(out) > 0.5 ? out : undefined;
  return d > 0 && result && polygonArea(result) > polygonArea(poly) ? undefined : result;
}

export function convexHull(points: readonly V2[]): V2[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const turn = (o: V2, a: V2, b: V2) => cross(sub(a, o), sub(b, o));
  const lower: V2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && turn(lower.at(-2)!, lower.at(-1)!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: V2[] = [];
  for (const p of [...pts].reverse()) {
    while (upper.length >= 2 && turn(upper.at(-2)!, upper.at(-1)!, p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Sutherland-Hodgman clip of any polygon against a convex clip polygon (counter-clockwise). */
export function clipPolygon(subject: readonly V2[], clip: readonly V2[]): V2[] {
  let output = [...subject];
  const ccwClip = ensureCCW([...clip]);
  for (let i = 0; i < ccwClip.length && output.length; i++) {
    const a = ccwClip[i]!, b = ccwClip[(i + 1) % ccwClip.length]!;
    const input = output;
    output = [];
    const inside = (p: V2) => cross(sub(b, a), sub(p, a)) >= 0;
    for (let j = 0; j < input.length; j++) {
      const cur = input[j]!, prev = input[(j + input.length - 1) % input.length]!;
      if (inside(cur)) {
        if (!inside(prev)) { const x = lineIntersection(prev, cur, a, b); if (x) output.push(x); }
        output.push(cur);
      } else if (inside(prev)) {
        const x = lineIntersection(prev, cur, a, b);
        if (x) output.push(x);
      }
    }
  }
  return output;
}
function lineIntersection(p: V2, q: V2, a: V2, b: V2): V2 | undefined {
  const r = sub(q, p), s = sub(b, a), den = cross(r, s);
  if (Math.abs(den) < 1e-12) return undefined;
  const t = cross(sub(a, p), s) / den;
  return [p[0] + r[0] * t, p[1] + r[1] * t];
}

/** Voronoi cells of `sites` inside `bounds`, one convex polygon per site (O(n^2), fine for a few hundred). */
export function voronoi(sites: readonly V2[], bounds: Bounds): V2[][] {
  return sites.map((site, i) => {
    let cell = rectPolygon(bounds);
    for (let j = 0; j < sites.length && cell.length; j++) {
      if (i === j) continue;
      const other = sites[j]!;
      const mid = lerp2(site, other, 0.5), n = sub(other, site);
      // Half-plane of points closer to `site`: dot(p - mid, n) <= 0, expressed as a large CCW clip rectangle.
      const dir = perp(norm(n)), far = 1e5;
      const a = add(mid, mul(dir, -far)), b = add(mid, mul(dir, far));
      const c = add(b, mul(norm(n), -far)), d = add(a, mul(norm(n), -far));
      cell = clipPolygon(cell, [a, b, c, d]);
    }
    return cell;
  });
}

/** Lloyd relaxation: move each site to the centroid of its cell, giving evenly sized, organic-looking blocks. */
export function relax(sites: readonly V2[], bounds: Bounds, iterations = 2): V2[] {
  let current = [...sites];
  for (let it = 0; it < iterations; it++) {
    const cells = voronoi(current, bounds);
    current = cells.map((cell, i) => cell.length >= 3 ? polygonCentroid(cell) : current[i]!);
  }
  return current;
}

/** Bridson Poisson-disc sampling; `accept` may veto points (terrain, existing buildings). */
export function poissonDisc(rng: Rng, bounds: Bounds, radius: number, accept: (p: V2) => boolean = () => true,
  tries = 18, limit = 20_000): V2[] {
  const cell = radius / Math.SQRT2;
  const cols = Math.max(1, Math.ceil((bounds.maxX - bounds.minX) / cell)), rows = Math.max(1, Math.ceil((bounds.maxZ - bounds.minZ) / cell));
  const grid = new Int32Array(cols * rows).fill(-1);
  const points: V2[] = [], active: number[] = [];
  const slot = (p: V2) => [Math.min(cols - 1, Math.floor((p[0] - bounds.minX) / cell)), Math.min(rows - 1, Math.floor((p[1] - bounds.minZ) / cell))] as const;
  const fits = (p: V2) => {
    if (!boundsContain(bounds, p) || !accept(p)) return false;
    const [cx, cz] = slot(p);
    for (let x = Math.max(0, cx - 2); x <= Math.min(cols - 1, cx + 2); x++) for (let z = Math.max(0, cz - 2); z <= Math.min(rows - 1, cz + 2); z++) {
      const k = grid[z * cols + x]!;
      if (k >= 0 && dist(points[k]!, p) < radius) return false;
    }
    return true;
  };
  const put = (p: V2) => { const [cx, cz] = slot(p); grid[cz * cols + cx] = points.length; active.push(points.length); points.push(p); };
  for (let i = 0; i < 40 && !points.length; i++) {
    const p: V2 = [rng.range(bounds.minX, bounds.maxX), rng.range(bounds.minZ, bounds.maxZ)];
    if (fits(p)) put(p);
  }
  while (active.length && points.length < limit) {
    const at = rng.int(0, active.length - 1), base = points[active[at]!]!;
    let placed = false;
    for (let k = 0; k < tries; k++) {
      const p = add(base, fromAngle(rng.range(0, 2 * Math.PI), rng.range(radius, 2 * radius)));
      if (fits(p)) { put(p); placed = true; break; }
    }
    if (!placed) active.splice(at, 1);
  }
  return points;
}

/** Polyline with cached arc length; closed paths wrap around. */
export class Path {
  readonly cum: number[];
  readonly length: number;
  constructor(readonly pts: readonly V2[], readonly closed = false) {
    if (pts.length < 2) throw new RangeError("A path needs at least two points");
    const segs = closed ? pts.length : pts.length - 1;
    this.cum = [0];
    for (let i = 0; i < segs; i++) this.cum.push(this.cum[i]! + dist(pts[i]!, pts[(i + 1) % pts.length]!));
    this.length = this.cum[segs]!;
  }
  private seg(i: number): [V2, V2] { return [this.pts[i]!, this.pts[(i + 1) % this.pts.length]!]; }
  get segments() { return this.cum.length - 1; }
  /** Point and unit tangent at arc length `s` (clamped or wrapped). */
  at(s: number): { point: V2; tangent: V2; index: number } {
    const total = this.length;
    const t = this.closed ? ((s % total) + total) % total : Math.min(total, Math.max(0, s));
    let lo = 0, hi = this.segments - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (this.cum[mid]! <= t) lo = mid; else hi = mid - 1; }
    const [a, b] = this.seg(lo);
    const l = this.cum[lo + 1]! - this.cum[lo]!;
    const f = l < 1e-9 ? 0 : (t - this.cum[lo]!) / l;
    return { point: lerp2(a, b, f), tangent: norm(sub(b, a)), index: lo };
  }
  nearest(p: V2): { dist: number; s: number; point: V2; tangent: V2; side: 1 | -1 } {
    let best = { dist: Infinity, s: 0, point: this.pts[0]!, tangent: [1, 0] as V2, side: 1 as 1 | -1 };
    for (let i = 0; i < this.segments; i++) {
      const [a, b] = this.seg(i);
      const r = distToSegment(p, a, b);
      if (r.dist < best.dist) {
        const tangent = norm(sub(b, a));
        best = { dist: r.dist, s: this.cum[i]! + r.t * (this.cum[i + 1]! - this.cum[i]!), point: r.point, tangent,
          side: cross(tangent, sub(p, r.point)) >= 0 ? 1 : -1 };
      }
    }
    return best;
  }
  /** Points `spacing` apart along the path (always includes the first, and the last for open paths). */
  resample(spacing: number): V2[] {
    const n = Math.max(1, Math.round(this.length / Math.max(0.5, spacing)));
    const out: V2[] = [];
    const steps = this.closed ? n : n;
    for (let i = 0; i <= steps; i++) {
      if (this.closed && i === steps) break;
      out.push(this.at(this.length * i / steps).point);
    }
    return out;
  }
  bounds(): Bounds { return boundsOf(this.pts); }
}

/** Chaikin corner cutting; each pass rounds every corner and keeps the end points of open paths. */
export function chaikin(path: readonly V2[], passes = 2, closed = false): V2[] {
  let pts = [...path];
  for (let k = 0; k < passes; k++) {
    const next: V2[] = [];
    const n = pts.length, segs = closed ? n : n - 1;
    if (!closed) next.push(pts[0]!);
    for (let i = 0; i < segs; i++) {
      const a = pts[i]!, b = pts[(i + 1) % n]!;
      next.push(lerp2(a, b, 0.25), lerp2(a, b, 0.75));
    }
    if (!closed) next.push(pts[n - 1]!);
    pts = next;
  }
  return pts;
}

/** Catmull-Rom spline through the control points, sampled `per` times per span. */
export function catmullRom(path: readonly V2[], per = 8, closed = false): V2[] {
  const n = path.length;
  if (n < 3) return [...path];
  const get = (i: number): V2 => closed ? path[((i % n) + n) % n]! : path[Math.min(n - 1, Math.max(0, i))]!;
  const out: V2[] = [];
  const spans = closed ? n : n - 1;
  for (let i = 0; i < spans; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    for (let k = 0; k < per; k++) {
      const t = k / per, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
      ]);
    }
  }
  if (!closed) out.push(path[n - 1]!);
  return out;
}

/** Parallel curve at signed distance `d` (left positive). */
export function offsetPath(path: readonly V2[], d: number, closed = false): V2[] {
  return path.map((p, i) => {
    const prev = closed ? path[(i + path.length - 1) % path.length]! : path[Math.max(0, i - 1)]!;
    const next = closed ? path[(i + 1) % path.length]! : path[Math.min(path.length - 1, i + 1)]!;
    return add(p, mul(perp(norm(sub(next, prev))), d));
  });
}

export const cellKey = (x: number, z: number) => (x + 33_554_432) * 67_108_864 + (z + 33_554_432);
export const cellOf = (key: number): V2 => [Math.floor(key / 67_108_864) - 33_554_432, key % 67_108_864 - 33_554_432];

/** Call `fn` for each integer column whose centre (x+0.5, z+0.5) lies inside the polygon. */
export function rasterPolygon(poly: readonly V2[], fn: (x: number, z: number) => void): void {
  if (poly.length < 3) return;
  const b = boundsOf(poly);
  for (let z = Math.floor(b.minZ); z <= Math.ceil(b.maxZ); z++) {
    const y = z + 0.5, xs: number[] = [];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const p = poly[i]!, q = poly[j]!;
      if ((p[1] > y) !== (q[1] > y)) xs.push((q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]) + p[0]);
    }
    xs.sort((a, c) => a - c);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.ceil(xs[k]! - 0.5); x <= Math.floor(xs[k + 1]! - 0.5); x++) fn(x, z);
    }
  }
}

/** Columns within `halfWidth` of the path with arc position `s`, distance `d` and side (+1 left / -1 right). */
export function rasterPath(path: Path, halfWidth: number, fn: (x: number, z: number, s: number, d: number, side: 1 | -1) => void): void {
  const seen = new Set<number>();
  for (let i = 0; i < path.segments; i++) {
    const a = path.pts[i]!, b = path.pts[(i + 1) % path.pts.length]!;
    const x0 = Math.floor(Math.min(a[0], b[0]) - halfWidth - 1), x1 = Math.ceil(Math.max(a[0], b[0]) + halfWidth + 1);
    const z0 = Math.floor(Math.min(a[1], b[1]) - halfWidth - 1), z1 = Math.ceil(Math.max(a[1], b[1]) + halfWidth + 1);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const k = cellKey(x, z);
      if (seen.has(k)) continue;
      const near = distToSegment([x + 0.5, z + 0.5], a, b);
      if (near.dist > halfWidth) continue;
      // Resolve against the whole path so a column near a bend is reported once, with its true nearest point.
      seen.add(k);
      const best = path.nearest([x + 0.5, z + 0.5]);
      if (best.dist <= halfWidth) fn(x, z, best.s, best.dist, best.side);
    }
  }
}
