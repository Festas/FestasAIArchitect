import type { Fam } from "../materials.js";
import { FACING_STEP, facingOf, slab as slabState, stair as stairState, wallBanner } from "../prims.js";
import type { Shape } from "./shapes.js";
import { box2, ellipse, rect } from "./shapes.js";
import type { Block, Site } from "./site.js";

/** Evenly spaced merlons along the outline of a shape at height y: `pitch` blocks per merlon and gap. */
export function crenellate(s: Site, shape: Shape, y: number, block: Block, pitch = 1, thick = 1): void {
  const along = shape.along;
  s.fill(shape, y, y, (x, yy, z, a, b) => {
    const u = along ? along(a, b) : x + z;
    if (Math.floor(u / pitch + 4096) % 2 !== 0) return undefined;
    return typeof block === "string" ? block : block(x, yy, z, a, b);
  }, -thick);
}

export interface ColumnOpts {
  /** Flare the capital with inverted stairs on all four sides. */
  flare?: boolean;
  base?: boolean;
  fam?: Fam;
  shaft?: Block;
  /** Shaft radius in blocks; above 0.6 the column is a round (or plus-shaped) drum with a wider capital and base. */
  radius?: number;
}

/** Thick round column: a disc-shaped shaft with a base ring and a wider capital of stairs and slabs. */
function fatColumn(s: Site, a: number, b: number, y0: number, y1: number, o: ColumnOpts): void {
  const st = s.style, fam = o.fam ?? st.trim, r = o.radius!;
  const shaft = o.shaft ?? st.shaft;
  s.cols(ellipse(a, b, r + 1.6, r + 1.6), (x, z, aa, bb) => {
    const d = Math.hypot(aa - a, bb - b);
    for (let y = y0; y <= y1; y++) {
      let state: string | undefined;
      if (y === y1) state = `minecraft:${fam.full}`;
      else if (y === y1 - 1 && d <= r + 0.9) state = d > r ? st.stairs(fam, s.facing(a - aa, b - bb), "top") : `minecraft:${fam.full}`;
      else if (d > r + 0.9) continue;
      else if (y === y0 && (o.base ?? true)) state = `minecraft:${fam.full}`;
      else if (d <= r) state = typeof shaft === "string" ? shaft : shaft(x, y, z, aa, bb);
      if (state) s.put(x, y, z, state);
    }
  });
}

/** Classical column in a single block column: base, shaft, capital. y0..y1 inclusive. */
export function column(s: Site, a: number, b: number, y0: number, y1: number, o: ColumnOpts = {}): void {
  if ((o.radius ?? 0) > 0.6) return fatColumn(s, a, b, y0, y1, o);
  const st = s.style, fam = o.fam ?? st.trim;
  const shaft = o.shaft ?? st.shaft;
  const [x, z] = s.col(a, b);
  for (let y = y0; y <= y1; y++) {
    let state: string | undefined;
    if (y === y1) state = `minecraft:${fam.full}`;
    else if (y === y0 && (o.base ?? true)) state = `minecraft:${fam.full}`;
    else state = typeof shaft === "string" ? shaft : shaft(x, y, z, a, b);
    if (state) s.put(x, y, z, state);
  }
  if (o.flare ?? true) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      s.put(x + dx, y1, z + dz, stairState(fam.stairs, facingOf([-dx, -dz]), "top"));
    }
  }
}

/** Round arch (or flat lintel when `round` is false) carved through a wall: opening half width `hw`, height `h` above y0. */
export function carveOpening(s: Site, ca: number, cb: number, axis: "a" | "b", hw: number, h: number, depth: number, y0 = 1, round = true): void {
  const shape = axis === "b" ? rect(ca, cb, hw + 0.5, depth, 0) : rect(ca, cb, depth, hw + 0.5, 0);
  const spring = round ? h - hw : h;
  s.cols(shape, (x, z, a, b) => {
    const u = axis === "b" ? a - ca : b - cb;
    for (let y = y0; y < y0 + h; y++) {
      const dy = y - (y0 + spring - 0.5);
      if (dy <= 0 || Math.hypot(u, dy) <= hw + 0.45) s.clear(x, y, z);
    }
  });
}

/** Archivolt: ring of trim blocks round an opening (written over the wall face). */
export function archTrim(s: Site, ca: number, cb: number, axis: "a" | "b", hw: number, h: number, depthIn: number, block: Block, y0 = 1): void {
  // a relief may stand out at most 0.6 from the wall face, or at diagonal yaws it only touches the wall by an edge
  const depth = Math.min(depthIn, 0.6);
  const shape = axis === "b" ? rect(ca, cb, hw + 1.5, depth, 0) : rect(ca, cb, depth, hw + 1.5, 0);
  const spring = h - hw;
  s.cols(shape, (x, z, a, b) => {
    const u = axis === "b" ? a - ca : b - cb;
    for (let y = y0; y <= y0 + h; y++) {
      const dy = y - (y0 + spring - 0.5), r = dy <= 0 ? Math.abs(u) : Math.hypot(u, dy);
      if (r > hw + 0.45 && r <= hw + 1.45 && (dy > 0 || Math.abs(u) > hw)) {
        const st = typeof block === "string" ? block : block(x, y, z, a, b);
        if (st) s.put(x, y, z, st);
      }
    }
  });
}

export interface Spiral {
  /** Number of steps per turn. */
  n: number;
  /** Step index (0..n-1) of the wedge a point belongs to. */
  step(a: number, b: number): number;
  /** Is this column cut open above/below a floor at height y (so that the climber has headroom)? */
  hole(a: number, b: number, y: number): boolean;
}

/** Spiral stair around a newel in a round shaft: exact polar maths, one step per block of height. */
export function spiral(s: Site, ca: number, cb: number, rOut: number, y0: number, y1: number, fam: Fam, o: { n?: number; rNewel?: number; start?: number; newel?: Block } = {}): Spiral {
  const n = o.n ?? 12, rNewel = o.rNewel ?? 1.05, start = o.start ?? 0;
  const step = (a: number, b: number) => {
    const ph = Math.atan2(b - cb, a - ca) - start;
    const f = ph / (2 * Math.PI);
    return ((Math.floor((f - Math.floor(f)) * n) % n) + n) % n;
  };
  const sp: Spiral = { n, step, hole: (a, b, y) => {
    const d = Math.hypot(a - ca, b - cb);
    if (d <= rNewel || d > rOut) return false;
    const t = step(a, b), f = (((y - y0) % n) + n) % n;
    return t === (f - 1 + n) % n || t === (f - 2 + 2 * n) % n;
  } };
  const circle = ellipse(ca, cb, rOut, rOut);
  s.cols(circle, (x, z, a, b) => {
    const d = Math.hypot(a - ca, b - cb);
    if (d <= rNewel) {
      for (let y = y0; y <= y1; y++) {
        const st = typeof o.newel === "string" ? o.newel : o.newel ? o.newel(x, y, z, a, b) : s.style.stone(x, y, z);
        if (st) s.put(x, y, z, st);
      }
      return;
    }
    const t = step(a, b), ph = Math.atan2(b - cb, a - ca);
    for (let y = y0 + t; y <= y1; y += n) s.stairAt(a, b, y, fam, -Math.sin(ph), Math.cos(ph));
  });
  return sp;
}

/** A pole with a coloured pennant: wool flag blown towards local direction (da, db). */
export function flag(s: Site, a: number, b: number, y0: number, h: number, color: string, da = 1, db = 0): void {
  const [dx, dz] = FACING_STEP[s.facing(da, db)], [x, z] = s.col(a, b);
  s.on("detail", () => {
    for (let y = y0; y < y0 + h; y++) s.put(x, y, z, "minecraft:end_rod[facing=up]");
    for (let k = 1; k <= 3; k++) for (let j = 0; j < 2; j++) s.put(x + dx * k, y0 + h - 1 - j, z + dz * k, `minecraft:${color}_wool`);
  });
}

/** Inverted-stair cornice course along the outline of a shape at height y (rise towards the wall). */
export function cornice(s: Site, shape: Shape, y: number, fam: Fam, inwards = true): void {
  const { c, s: sn } = s;
  s.cols(shape, (x, z, a, b, d) => {
    if (d <= -1) return;
    const e = 0.75;
    const ga = (shape.sd(a + e, b) - shape.sd(a - e, b)), gb = (shape.sd(a, b + e) - shape.sd(a, b - e));
    const gx = ga * c - gb * sn, gz = ga * sn + gb * c;
    const inx = inwards ? -gx : gx, inz = inwards ? -gz : gz;
    if (Math.hypot(inx, inz) < 1e-6) { s.put(x, y, z, `minecraft:${fam.full}`); return; }
    s.put(x, y, z, stairState(fam.stairs, facingOf([inx, inz]), "top"));
  });
}

export const slabTop = (fam: Fam) => slabState(fam.slab, "top");

export type Dir = readonly [number, number];
/** Front (+b), back, right (+a), left. */
export const DIRS: readonly Dir[] = [[0, 1], [0, -1], [1, 0], [-1, 0]];

/**
 * Visit the columns of a band that runs away from the centre along an axis direction `d`: `r` is the distance along d
 * (r0..r1) and `u` the coordinate across (u0..u1).
 */
export function bandCols(s: Site, d: Dir, r0: number, r1: number, u0: number, u1: number, fn: (x: number, z: number, r: number, u: number, a: number, b: number) => void): void {
  const [da, db] = d;
  const shape = da === 0 ? box2(u0, db > 0 ? r0 : -r1, u1, db > 0 ? r1 : -r0) : box2(da > 0 ? r0 : -r1, u0, da > 0 ? r1 : -r0, u1);
  s.cols(shape, (x, z, a, b) => fn(x, z, da * a + db * b, da === 0 ? a : b, a, b));
}

/** Direction (in local coordinates) pointing towards the inside of a shape at a point. */
export function inward(shape: Shape, a: number, b: number): [number, number] {
  const e = 0.75;
  return [shape.sd(a - e, b) - shape.sd(a + e, b), shape.sd(a, b - e) - shape.sd(a, b + e)];
}

/**
 * Stepped base: `levels` rings of stairs climbing from the outline to a flat deck at height `levels` (floor at y 0),
 * solid underneath and founded on the natural ground.
 */
export function stepBase(s: Site, shape: Shape, levels: number, o: { top?: Block; fam?: Fam } = {}): void {
  const st = s.style, fam = o.fam ?? st.body;
  s.foundation(shape);
  s.cols(shape, (x, z, a, b, d) => {
    const j = Math.floor(-d), top = Math.min(j, levels);
    for (let y = 0; y < top; y++) s.put(x, y, z, st.stone(x, y, z));
    if (j >= levels) {
      const t = o.top;
      s.put(x, top, z, t === undefined ? st.floor(x, top, z) : typeof t === "string" ? t : t(x, top, z, a, b) ?? st.floor(x, top, z));
    } else {
      s.put(x, top, z, st.stone(x, top, z));
      const [da, db] = inward(shape, a, b);
      if (Math.hypot(da, db) < 1e-6) s.put(x, top + 1, z, `minecraft:${fam.full}`);
      else s.stairCol(x, top + 1, z, fam, da, db);
    }
  });
}

/** Replace the wall blocks inside a local window (an opening `hw` wide and across `axis`) by `block`, for y0..y1. */
export function windowSlit(s: Site, ca: number, cb: number, axis: "a" | "b", hw: number, y0: number, y1: number, block: Block): void {
  const shape = axis === "b" ? rect(ca, cb, hw, 1.6) : rect(ca, cb, 1.6, hw);
  s.cols(shape, (x, z, a, b) => {
    for (let y = y0; y <= y1; y++) {
      if (!s.stateAt(x, y, z)) continue;
      const st = typeof block === "string" ? block : block(x, y, z, a, b);
      if (st) s.put(x, y, z, st);
    }
  });
}

/** Lantern hanging from the block above it (skipped when nothing is there). */
export function hangLamp(s: Site, a: number, b: number, y: number): void {
  if (s.hasAt(a, b, y + 1)) s.lamp(a, b, y, true);
}

/** Spire: a mast with graded rings and a glowing tip. */
export function finial(s: Site, a: number, b: number, y0: number, h: number): void {
  const st = s.style, fam = st.trim;
  s.post(a, b, y0, y0 + h - 2, `minecraft:${fam.full}`);
  const rings = Math.max(2, Math.floor(h / 3));
  for (let k = 0; k < rings; k++) {
    const y = y0 + 1 + Math.round(k * (h - 3) / Math.max(1, rings - 1)), r = k === 0 ? 2.1 : k === rings - 1 ? 1.2 : 1.6 - 0.2 * k;
    s.cols(ellipse(a, b, Math.max(1.1, r), Math.max(1.1, r)), (x, z, aa, bb, d) => {
      if (Math.hypot(aa - a, bb - b) < 0.5) return;
      s.put(x, y, z, d > -0.7 ? slabState(fam.slab, "bottom") : `minecraft:${fam.full}`);
    });
  }
  s.glowAt(a, b, y0 + h - 1);
}

/** Inset (in blocks) of a battered wall at layer y: one block every 1/rate layers, at most `max`. */
export const batterInset = (y: number, y0: number, rate: number, max: number) => Math.min(max, Math.floor((y - y0 + 1) * rate));

/** Solid block of rectangular plan whose walls lean in: stairs ease every step of the batter. Layers y0..y1 inclusive. */
export function battered(s: Site, ca: number, cb: number, ha: number, hb: number, y0: number, y1: number, rate: number, block: Block, fam: Fam, max = 3): void {
  let prev = 0;
  for (let y = y0; y <= y1; y++) {
    const inset = batterInset(y, y0, rate, max), cur = rect(ca, cb, ha - inset, hb - inset);
    if (inset > prev) {
      const before = rect(ca, cb, ha - prev, hb - prev);
      s.cols(before, (x, z, a, b) => {
        if (cur.sd(a, b) <= 0) { const st = typeof block === "string" ? block : block(x, y, z, a, b); if (st) s.put(x, y, z, st); return; }
        const [da, db] = inward(before, a, b);
        s.stairCol(x, y, z, fam, da, db);
      });
    } else s.fill(cur, y, y, block);
    prev = inset;
  }
}

/** Pyramid roof of rectangular plan (half extents ha, hb) from layer `lo`: `slope` blocks of rise per block inwards. */
export function pyramidRoof(s: Site, ca: number, cb: number, ha: number, hb: number, lo: number, slope: number, fam: Fam, o: { thick?: number } = {}): void {
  s.skin(rect(ca, cb, ha, hb), lo, (a, b) => lo + 0.4 + Math.min(ha - Math.abs(a - ca), hb - Math.abs(b - cb) ) * slope, fam, { thick: o.thick ?? 2, steep: 0.55 });
}

/** Wall banner hung on a wall face at a local point; (da, db) is the local direction the banner faces. Needs a wall block behind it. */
export function hangBanner(s: Site, a: number, b: number, y: number, color: string, da: number, db: number): void {
  const f = s.facing(da, db), [dx, dz] = FACING_STEP[f], [x, z] = s.col(a, b);
  if (s.stateAt(x, y, z) || !s.stateAt(x - dx, y, z - dz)) return;
  s.on("detail", () => { s.put(x, y, z, wallBanner(color, f)); });
}

/** Replace the wall block at one local point by `block` (a narrow window or slit); nothing happens in open air. */
export function slitAt(s: Site, a: number, b: number, y: number, block: string, h = 2): void {
  const [x, z] = s.col(a, b);
  for (let k = 0; k < h; k++) if (s.stateAt(x, y + k, z)) s.put(x, y + k, z, block);
}
