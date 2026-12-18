import { type V2, boundsOf, distToSegment, insetPolygon, pointInPolygon, rad, rotate, signedDistance } from "../../geo.js";
import type { Volume } from "../schema.js";
import { shapePolygon } from "../geometry.js";
import { FACINGS, FACING_STEP, type Facing } from "../../prims.js";

export const SIDES = ["front", "back", "left", "right"] as const;
export type Side = typeof SIDES[number];

/** Where a wall cell sits on its polygon edge. `u` is the distance from the edge midpoint along the edge. */
export interface EdgeInfo {
  e: number;
  u: number;
  len: number;
  /** Outward normal in world space. */
  nx: number;
  nz: number;
  /** Distance along the edge to the nearer end when that end is a real (sharp) corner, else a large number. */
  corner: number;
  side: Side;
}

const EPS = 1e-7;

/** Grid of world cells every part of a building is rasterized on. */
export interface Grid { x0: number; z0: number; w: number; d: number }

/** One volume placed in the world: its masks per storey, edges and vertical extent. */
export class Part {
  readonly floors: number;
  readonly fh: number;
  readonly y0: number;
  readonly top: number;
  readonly cs: number;
  readonly sn: number;
  readonly masks: Uint8Array[] = [];
  readonly polys: V2[][] = [];
  readonly rect: boolean;
  private readonly local: V2[];
  private readonly deltas: number[] = [];

  constructor(readonly i: number, readonly v: Volume, readonly cx: number, readonly cz: number, readonly yaw: number, readonly grid: Grid, pad: number) {
    this.cs = Math.cos(yaw);
    this.sn = Math.sin(yaw);
    this.floors = v.floors;
    this.fh = v.floorHeight;
    this.y0 = pad + v.elevation;
    this.top = this.y0 + v.floors * v.floorHeight;
    this.rect = v.shape.kind === "rect";
    this.local = shapePolygon(v.shape);
    const pagoda = v.roof.type === "pagoda";
    let prev: Uint8Array | undefined, prevDelta = NaN;
    for (let k = 0; k < this.floors; k++) {
      const delta = pagoda ? -k * 1 : v.jetty && k > 0 ? 1 : 0;
      this.deltas.push(delta);
      if (prev && delta === prevDelta) { this.masks.push(prev); this.polys.push(this.polys[k - 1]!); continue; }
      const poly = this.polyFor(delta);
      this.polys.push(poly);
      prev = this.raster(poly, delta);
      prevDelta = delta;
      this.masks.push(prev);
    }
  }

  private polyFor(delta: number): V2[] {
    const s = this.v.shape;
    if (delta === 0) return this.local;
    switch (s.kind) {
      case "rect": { const hx = s.w / 2 + delta, hz = s.d / 2 + delta; return [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]]; }
      case "ell": return shapePolygon({ kind: "ell", w: Math.max(2, s.w + 2 * delta), d: Math.max(2, s.d + 2 * delta) } as never);
      case "ngon": return shapePolygon({ kind: "ngon", r: Math.max(1, s.r + delta), n: s.n });
      case "poly": return insetPolygon(this.local, -delta) ?? this.local;
    }
  }

  private raster(poly: V2[], delta: number): Uint8Array {
    const { x0, z0, w, d } = this.grid, m = new Uint8Array(w * d);
    const b = boundsOf(poly.map(p => this.toWorld(p)));
    const xa = Math.max(x0, Math.floor(b.minX) - 1), xb = Math.min(x0 + w - 1, Math.ceil(b.maxX) + 1);
    const za = Math.max(z0, Math.floor(b.minZ) - 1), zb = Math.min(z0 + d - 1, Math.ceil(b.maxZ) + 1);
    const s = this.v.shape;
    const hx = s.kind === "rect" ? s.w / 2 + delta : 0, hz = s.kind === "rect" ? s.d / 2 + delta : 0;
    for (let z = za; z <= zb; z++) for (let x = xa; x <= xb; x++) {
      const l = this.toLocal(x + 0.5, z + 0.5);
      const inside = s.kind === "rect" ? l[0] >= -hx - EPS && l[0] < hx - EPS && l[1] >= -hz - EPS && l[1] < hz - EPS : pointInPolygon(l, poly);
      if (inside) m[(z - z0) * w + (x - x0)] = 1;
    }
    return m;
  }

  toLocal(px: number, pz: number): V2 {
    const dx = px - this.cx, dz = pz - this.cz;
    return [this.cs * dx + this.sn * dz, -this.sn * dx + this.cs * dz];
  }
  toWorld(p: V2): V2 { return [this.cx + this.cs * p[0] - this.sn * p[1], this.cz + this.sn * p[0] + this.cs * p[1]]; }
  dirToWorld(p: V2): V2 { return [this.cs * p[0] - this.sn * p[1], this.sn * p[0] + this.cs * p[1]]; }

  storeyAt(y: number) { return Math.max(0, Math.min(this.floors - 1, Math.floor((y - this.y0) / this.fh))); }
  /** Whether row y belongs to the part's body (floor row to plate row). */
  spans(y: number) { return y >= this.y0 && y <= this.top; }
  isFloorRow(y: number) { return (y - this.y0) % this.fh === 0; }

  cellIndex(x: number, z: number) { return (z - this.grid.z0) * this.grid.w + (x - this.grid.x0); }
  in(k: number, x: number, z: number) {
    const g = this.grid;
    return x >= g.x0 && z >= g.z0 && x < g.x0 + g.w && z < g.z0 + g.d && this.masks[k]![(z - g.z0) * g.w + (x - g.x0)] === 1;
  }
  /** A cell of the mask with a 4-neighbour outside it. */
  edgeCell(k: number, x: number, z: number) {
    return this.in(k, x, z) && (!this.in(k, x + 1, z) || !this.in(k, x - 1, z) || !this.in(k, x, z + 1) || !this.in(k, x, z - 1));
  }

  /** Polygon edge nearest to the cell centre and the position along it. */
  edge(k: number, x: number, z: number): EdgeInfo {
    const poly = this.polys[k]!, l = this.toLocal(x + 0.5, z + 0.5);
    let best = Infinity, e = 0, t = 0;
    for (let i = 0; i < poly.length; i++) {
      const r = distToSegment(l, poly[i]!, poly[(i + 1) % poly.length]!);
      if (r.dist < best - 1e-9) { best = r.dist; e = i; t = r.t; }
    }
    const a = poly[e]!, b = poly[(e + 1) % poly.length]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const ex = (b[0] - a[0]) / len, ez = (b[1] - a[1]) / len;
    const mid: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let n: V2 = [ez, -ex];
    if (pointInPolygon([mid[0] + n[0] * 0.05, mid[1] + n[1] * 0.05], poly)) n = [-ez, ex];
    const w = this.dirToWorld(n);
    const prev = poly[(e + poly.length - 1) % poly.length]!, next = poly[(e + 2) % poly.length]!;
    const sharpA = turn(prev, a, b) > 0.5, sharpB = turn(a, b, next) > 0.5;
    const along = t * len;
    const corner = Math.min(sharpA ? along : 99, sharpB ? len - along : 99);
    return { e, u: along - len / 2, len, nx: w[0], nz: w[1], corner, side: sideOf(n) };
  }

  /** The point's signed distance to the base outline (negative inside), in blocks. */
  depth(x: number, z: number) { return signedDistance(this.toLocal(x + 0.5, z + 0.5), this.polys[0]!); }
}

const turn = (a: V2, b: V2, c: V2) => {
  const ux = b[0] - a[0], uz = b[1] - a[1], vx = c[0] - b[0], vz = c[1] - b[1];
  const lu = Math.hypot(ux, uz) || 1, lv = Math.hypot(vx, vz) || 1;
  return 1 - (ux * vx + uz * vz) / (lu * lv);
};

/** Side of the volume (in its own frame) a local outward normal points to. */
export function sideOf(n: V2): Side {
  return Math.abs(n[0]) > Math.abs(n[1]) ? (n[0] > 0 ? "right" : "left") : (n[1] > 0 ? "front" : "back");
}

export const localNormal: Record<Side, V2> = { front: [0, 1], back: [0, -1], left: [-1, 0], right: [1, 0] };

/** Cardinal facing that best matches a world vector. */
export function facingOfVec(x: number, z: number): Facing {
  return Math.abs(x) > Math.abs(z) ? (x > 0 ? "east" : "west") : (z > 0 ? "south" : "north");
}

export function stepOf(f: Facing): V2 { return FACING_STEP[f]; }
export function tangentOf(f: Facing): V2 { const [x, z] = FACING_STEP[f]; return [-z, x]; }
export const ALL_FACINGS = FACINGS;
export { rad, rotate };
