import { distToSegment, pointInPolygon, type V2 } from "../geo.js";

/** A 2D region in the monument's local frame: `sd` is a signed distance (negative inside) in blocks. */
export interface Shape {
  /** Local bounding box: a0..a1 across, b0..b1 depth. */
  a0: number; b0: number; a1: number; b1: number;
  sd(a: number, b: number): number;
  /** Position along the outline (blocks), for evenly spaced patterns such as crenellations. */
  along?(a: number, b: number): number;
}

const mk = (a0: number, b0: number, a1: number, b1: number, sd: (a: number, b: number) => number, along?: (a: number, b: number) => number): Shape =>
  along ? { a0, b0, a1, b1, sd, along } : { a0, b0, a1, b1, sd };

/** Rectangle with half extents (ha, hb) around (ca, cb), optionally turned by `rot` radians. */
export function rect(ca: number, cb: number, ha: number, hb: number, rot = 0): Shape {
  const along = (u: number, v: number) => Math.abs(u) / ha > Math.abs(v) / hb ? v : u;
  if (rot === 0) return mk(ca - ha, cb - hb, ca + ha, cb + hb, (a, b) => Math.max(Math.abs(a - ca) - ha, Math.abs(b - cb) - hb), (a, b) => along(a - ca, b - cb));
  const c = Math.cos(rot), s = Math.sin(rot);
  const ex = Math.abs(ha * c) + Math.abs(hb * s), ez = Math.abs(ha * s) + Math.abs(hb * c);
  return mk(ca - ex, cb - ez, ca + ex, cb + ez, (a, b) => {
    const da = a - ca, db = b - cb;
    return Math.max(Math.abs(da * c + db * s) - ha, Math.abs(-da * s + db * c) - hb);
  }, (a, b) => { const da = a - ca, db = b - cb; return along(da * c + db * s, -da * s + db * c); });
}
/** Rectangle from corner coordinates. */
export const box2 = (a0: number, b0: number, a1: number, b1: number) => rect((a0 + a1) / 2, (b0 + b1) / 2, (a1 - a0) / 2, (b1 - b0) / 2);

/** Ellipse (circle when ra === rb). The distance is exact for circles and a good estimate otherwise. */
export function ellipse(ca: number, cb: number, ra: number, rb = ra, rot = 0): Shape {
  const c = Math.cos(rot), s = Math.sin(rot), m = Math.min(ra, rb);
  const ex = Math.hypot(ra * c, rb * s), ez = Math.hypot(ra * s, rb * c);
  const around = (a: number, b: number) => Math.atan2(b - cb, a - ca) * (ra + rb) / 2;
  if (ra === rb) return mk(ca - ra, cb - rb, ca + ra, cb + rb, (a, b) => Math.hypot(a - ca, b - cb) - ra, around);
  return mk(ca - ex, cb - ez, ca + ex, cb + ez, (a, b) => {
    const da = a - ca, db = b - cb;
    const u = (da * c + db * s) / ra, v = (-da * s + db * c) / rb;
    return (Math.hypot(u, v) - 1) * m;
  }, around);
}

/** Regular polygon with `n` sides whose corners lie at radius `r` (rotated by `rot`). */
export function ngon(ca: number, cb: number, r: number, n: number, rot = 0): Shape {
  const apothem = r * Math.cos(Math.PI / n), step = 2 * Math.PI / n;
  return mk(ca - r, cb - r, ca + r, cb + r, (a, b) => {
    const da = a - ca, db = b - cb;
    const ang = Math.atan2(db, da) - rot;
    const k = Math.round(ang / step) * step;
    return da * Math.cos(rot + k) + db * Math.sin(rot + k) - apothem;
  }, (a, b) => Math.atan2(b - cb, a - ca) * r);
}

/** Arbitrary simple polygon in local coordinates (exact distance, O(vertices) per query). */
export function poly(points: readonly V2[]): Shape {
  let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
  for (const [a, b] of points) { a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); }
  const n = points.length;
  const cum = [0];
  for (let i = 0; i < n; i++) cum.push(cum[i]! + Math.hypot(points[(i + 1) % n]![0] - points[i]![0], points[(i + 1) % n]![1] - points[i]![1]));
  const nearest = (a: number, b: number) => {
    let best = Infinity, at = 0;
    const p: V2 = [a, b];
    for (let i = 0; i < n; i++) {
      const r = distToSegment(p, points[i]!, points[(i + 1) % n]!);
      if (r.dist < best) { best = r.dist; at = i; }
    }
    return { best, at, p };
  };
  return mk(a0, b0, a1, b1, (a, b) => {
    const { best, p } = nearest(a, b);
    return pointInPolygon(p, points) ? -best : best;
  }, (a, b) => {
    const { at, p } = nearest(a, b);
    return cum[at]! + distToSegment(p, points[at]!, points[(at + 1) % n]!).t * (cum[at + 1]! - cum[at]!);
  });
}

/** Region within `half` of the segment (a0,b0)-(a1,b1): a rounded corridor. */
export function capsule(ax: number, az: number, bx: number, bz: number, half: number): Shape {
  const p: V2 = [0, 0], q: V2 = [ax, az], r: V2 = [bx, bz];
  return mk(Math.min(ax, bx) - half, Math.min(az, bz) - half, Math.max(ax, bx) + half, Math.max(az, bz) + half, (a, b) => {
    p[0] = a; p[1] = b;
    return distToSegment(p, q, r).dist - half;
  });
}

/** Grow (d > 0) or shrink (d < 0) any shape. */
export const grow = (s: Shape, d: number): Shape => mk(s.a0 - d, s.b0 - d, s.a1 + d, s.b1 + d, (a, b) => s.sd(a, b) - d);
export const union = (...shapes: Shape[]): Shape => mk(
  Math.min(...shapes.map(s => s.a0)), Math.min(...shapes.map(s => s.b0)), Math.max(...shapes.map(s => s.a1)), Math.max(...shapes.map(s => s.b1)),
  (a, b) => { let d = Infinity; for (const s of shapes) d = Math.min(d, s.sd(a, b)); return d; });
export const intersect = (x: Shape, y: Shape): Shape => mk(
  Math.max(x.a0, y.a0), Math.max(x.b0, y.b0), Math.min(x.a1, y.a1), Math.min(x.b1, y.b1), (a, b) => Math.max(x.sd(a, b), y.sd(a, b)));
export const minus = (x: Shape, y: Shape): Shape => mk(x.a0, x.b0, x.a1, x.b1, (a, b) => Math.max(x.sd(a, b), -y.sd(a, b)));

export const polar = (r: number, angle: number): V2 => [Math.cos(angle) * r, Math.sin(angle) * r];
/** Points of an ellipse outline, for footprint polygons. */
export function ellipsePoints(ca: number, cb: number, ra: number, rb: number, n = 28): V2[] {
  return Array.from({ length: n }, (_, i) => [ca + Math.cos(i * 2 * Math.PI / n) * ra, cb + Math.sin(i * 2 * Math.PI / n) * rb] as V2);
}
export const rectPoints = (a0: number, b0: number, a1: number, b1: number): V2[] => [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];
/** Corners of a regular polygon, for footprint polygons. */
export const ngonPoints = (ca: number, cb: number, r: number, n: number, rot = 0): V2[] =>
  Array.from({ length: n }, (_, i) => [ca + Math.cos(rot + i * 2 * Math.PI / n) * r, cb + Math.sin(rot + i * 2 * Math.PI / n) * r] as V2);
