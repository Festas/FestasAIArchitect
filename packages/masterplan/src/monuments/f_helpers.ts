import type { Fam } from "../materials.js";
import { slab as slabState, stair as stairState } from "../prims.js";
import { ellipse, ngon, union, type Shape } from "./shapes.js";
import { inward } from "./parts.js";
import type { Block, Site } from "./site.js";

/** Plan of a round or octagonal tower; `rho` is the radius of the inscribed circle (octagon faces lie on the axes). */
export const towerPlan = (round: boolean, rho: number, ca = 0, cb = 0): Shape =>
  round ? ellipse(ca, cb, rho) : ngon(ca, cb, rho / Math.cos(Math.PI / 8), 8, 0);

export const polar = (rho: number, th: number): [number, number] => [Math.cos(th) * rho, Math.sin(th) * rho];
const unit = (u: number) => u - Math.floor(u);
/** Deterministic hash noise in [0, 1) for integer lattice points. */
export const grain = (seed: number, x: number, y: number, z: number) => unit(Math.sin(seed * 12.9898 + x * 78.233 + y * 37.719 + z * 4.581) * 43758.5453);

export interface TaperOpts {
  y0: number;
  y1: number;
  /** Outer radius of the layer at height y. */
  rad: (y: number) => number;
  plan?: (rho: number, y: number) => Shape;
  /** Wall thickness (a solid body when omitted). */
  thick?: number | ((y: number) => number);
  block: Block;
  /** Stair family that eases every place where the radius shrinks. */
  fam: Fam;
}

/**
 * Stack of round (or polygonal) layers of changing radius. Wherever a layer is narrower than the one below, the cells
 * left over on the lower layer become stairs rising inwards, so batters, domes and cones read as smooth slopes.
 */
export function tapered(s: Site, o: TaperOpts): void {
  const plan = o.plan ?? (rho => ellipse(0, 0, rho));
  let prev: Shape | undefined, prevRho = 0;
  for (let y = o.y0; y <= o.y1; y++) {
    const rho = o.rad(y), cur = plan(rho, y);
    const t = typeof o.thick === "function" ? o.thick(y) : o.thick ?? Infinity;
    const lower = prev;
    s.cols(lower ? union(lower, cur) : cur, (x, z, a, b) => {
      const dc = cur.sd(a, b);
      if (dc <= 0) {
        if (dc <= -t) return;
        if (lower && prevRho < rho && lower.sd(a, b) > 0) {
          const [da, db] = inward(lower, a, b);
          if (Math.hypot(da, db) > 1e-6) { s.put(x, y, z, stairState(o.fam.stairs, s.facing(da, db), "top")); return; }
        }
        const st = typeof o.block === "string" ? o.block : o.block(x, y, z, a, b);
        if (st) s.put(x, y, z, st);
        return;
      }
      const [da, db] = inward(cur, a, b);
      if (Math.hypot(da, db) > 1e-6) s.put(x, y, z, stairState(o.fam.stairs, s.facing(da, db), "bottom"));
    });
    prev = cur;
    prevRho = rho;
  }
}

/** Solid ring (cells within `t` of the outline) of one layer. */
export const ring = (s: Site, shape: Shape, y: number, block: Block, t = 1) => s.fill(shape, y, y, block, -t);

/** Cells (world columns) of a straight local segment, connected through faces. */
export function cells4(s: Site, a0: number, b0: number, a1: number, b1: number): [number, number][] {
  const n = Math.max(1, Math.ceil(Math.hypot(a1 - a0, b1 - b0) * 4));
  const out: [number, number][] = [];
  let last: [number, number] | undefined;
  for (let i = 0; i <= n; i++) {
    const t = i / n, c = s.col(a0 + (a1 - a0) * t, b0 + (b1 - b0) * t);
    if (last && last[0] === c[0] && last[1] === c[1]) continue;
    if (last && last[0] !== c[0] && last[1] !== c[1]) out.push([c[0], last[1]]);
    out.push(c);
    last = c;
  }
  return out;
}

/** Slit through a wall seen along the ray at angle `th`: openings `h` high from y, splayed on the inside. Returns the outermost cell. */
export function slit(s: Site, th: number, planAt: (y: number) => Shape, thick: number, y: number, h: number, splay = true, pane?: string): void {
  const ca = Math.cos(th), sa = Math.sin(th);
  for (let k = 0; k < h; k++) {
    const shape = planAt(y + k), seen = new Set<string>();
    let outer: [number, number] | undefined;
    for (let rho = 0; rho < 80; rho += 0.35) {
      const a = ca * rho, b = sa * rho, d = shape.sd(a, b);
      if (d < -thick - 0.4) continue;
      if (d > 0.55) break;
      const wide = splay && d < -thick * 0.45;
      for (const v of wide ? [-1, 0, 1] : [0]) {
        const [x, z] = s.col(a - sa * v, b + ca * v), key = `${x},${z}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const had = s.stateAt(x, y + k, z) !== undefined;
        s.clear(x, y + k, z);
        if (v === 0 && had) outer = [x, z];
      }
    }
    if (pane && outer) s.put(outer[0], y + k, outer[1], pane);
  }
}

export const slabOn = (fam: Fam, type: "bottom" | "top" | "double" = "bottom") => slabState(fam.slab, type);

/** Inverted stair course with a full-block backing, `depth` blocks wide, hugging a shape outline. */
export function corbelRing(s: Site, shape: Shape, y: number, depth: number, back: string, fam: Fam = s.style.trim) {
  s.fill(shape, y, y, (_x, _y, _z, a, b) => {
    if (shape.sd(a, b) > -1) {
      const [da, db] = inward(shape, a, b);
      return Math.hypot(da, db) > 1e-6 ? stairState(fam.stairs, s.facing(da, db), "top") : back;
    }
    return back;
  }, -depth);
}

/** Seeded pick of 0..n-1 per angular sector so repeated details differ. */
export const pickIdx = (seed: number, k: number, n: number) => Math.floor(grain(seed, k, 3, 11) * n) % n;

/**
 * Safety net for details drawn on a rotated cell grid: any run of blocks inside `shape` (y0..y1) that touches neither
 * the surrounding wall nor the ground gets a pillar down to the nearest block below, or is removed when `block` is null.
 */
export function anchorInterior(s: Site, shape: Shape, y0: number, y1: number, block: string | null) {
  const cols = new Set<string>(), list: [number, number][] = [];
  s.cols(shape, (x, z) => { cols.add(`${x},${z}`); list.push([x, z]); });
  const solid = (x: number, y: number, z: number) => s.stateAt(x, y, z) !== undefined;
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const H = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
  const cells = new Map<string, [number, number, number]>(), seen = new Set<string>(), stack: [number, number, number][] = [];
  for (const [x, z] of list) for (let y = y0; y <= y1; y++) {
    if (!solid(x, y, z)) continue;
    cells.set(key(x, y, z), [x, y, z]);
    if ((y === y0 && solid(x, y - 1, z)) || H.some(([dx, dz]) => !cols.has(`${x + dx},${z + dz}`) && solid(x + dx, y, z + dz))) { seen.add(key(x, y, z)); stack.push([x, y, z]); }
  }
  const flood = (visit?: (x: number, y: number, z: number) => void) => {
    while (stack.length) {
      const [x, y, z] = stack.pop()!;
      visit?.(x, y, z);
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]] as const) {
        const k = key(x + dx, y + dy, z + dz);
        if (cells.has(k) && !seen.has(k)) { seen.add(k); stack.push(cells.get(k)!); }
      }
    }
  };
  flood();
  for (const [k, [x, y, z]] of [...cells.entries()].sort((p, q) => p[1][1] - q[1][1] || p[1][0] - q[1][0] || p[1][2] - q[1][2])) {
    if (seen.has(k)) continue;
    if (block !== null) for (let yy = y - 1; yy >= y0 - 1 && !solid(x, yy, z); yy--) s.put(x, yy, z, block);
    seen.add(k); stack.push([x, y, z]);
    flood(block === null ? (cx, cy, cz) => s.clear(cx, cy, cz) : undefined);
  }
}
