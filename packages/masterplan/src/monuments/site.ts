import type { CompileCtx } from "../ctx.js";
import type { Fam } from "../materials.js";
import type { MonumentEl } from "../plan.js";
import { facingOf, lantern, slab as slabState, stair as stairState, type Facing } from "../prims.js";
import type { Layer } from "../writer.js";
import type { Shape } from "./shapes.js";
import { box2 } from "./shapes.js";
import type { Style } from "./style.js";

/** A block, or a function choosing one per position (x, y relative to the floor, z, local a, local b); undefined skips. */
export type Block = string | ((x: number, y: number, z: number, a: number, b: number) => string | undefined);

const WATER_SAFE = new Set(["stone_bricks", "polished_andesite", "spruce_planks", "dark_oak_planks", "spruce_log", "cobblestone", "sandstone"]);

export interface SkinOptions {
  /** Layers of solid blocks kept under the top surface (at least 2 keeps slopes face-connected). */
  thick?: number;
  /** Use stairs where the surface is steep. */
  stairs?: boolean;
  steep?: number;
  full?: Block;
}

/**
 * The frame every monument builder draws in: local coordinates (a across, b depth, front towards +b) rotated by the
 * yaw around the column that contains `at`, heights relative to the floor (y = 0 is the floor block, 1 is where people
 * stand). All loops are clipped to the compile window, so the result never depends on the tile.
 */
export class Site {
  readonly w;
  readonly hf;
  readonly y0: number;
  readonly ox: number;
  readonly oz: number;
  readonly c: number;
  readonly s: number;
  readonly yaw: number;
  private readonly wet: boolean;

  constructor(readonly ctx: CompileCtx, readonly el: MonumentEl, readonly style: Style, readonly seed: number) {
    this.w = ctx.w;
    this.hf = ctx.hf;
    this.ox = Math.floor(el.at[0]) + 0.5;
    this.oz = Math.floor(el.at[1]) + 0.5;
    this.yaw = el.yaw * Math.PI / 180;
    this.c = Math.cos(this.yaw);
    this.s = Math.sin(this.yaw);
    this.y0 = el.pad ?? ctx.ground(Math.floor(el.at[0]), Math.floor(el.at[1]));
    this.wet = this.anyWater();
  }

  private anyWater(): boolean {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const [x, z] of this.el.poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
    for (let x = Math.floor(minX) - 2; x <= Math.ceil(maxX) + 2; x += 3) {
      for (let z = Math.floor(minZ) - 2; z <= Math.ceil(maxZ) + 2; z += 3) {
        if (this.hf.wetAt(x, z)) return true;
      }
    }
    return false;
  }

  wx(a: number, b: number) { return this.ox + a * this.c - b * this.s; }
  wz(a: number, b: number) { return this.oz + a * this.s + b * this.c; }
  /** World point of a local point as a [x, z] block column. */
  col(a: number, b: number): [number, number] { return [Math.floor(this.wx(a, b)), Math.floor(this.wz(a, b))]; }
  /** Cardinal facing of a local direction. */
  facing(da: number, db: number): Facing { return facingOf([da * this.c - db * this.s, da * this.s + db * this.c]); }
  /** Log axis (x or z) a local direction is closest to. */
  axis(da: number, db: number): "x" | "z" { const f = this.facing(da, db); return f === "east" || f === "west" ? "x" : "z"; }

  /** A frame of its own: origin at local (ca, cb) and height dy, turned by `rot` radians against this frame. Shares the writer. */
  sub(ca: number, cb: number, o: { dy?: number; rot?: number } = {}): Site {
    const child = Object.create(this) as Site;
    const yaw = this.yaw + (o.rot ?? 0);
    Object.defineProperties(child, {
      ox: { value: this.wx(ca, cb) }, oz: { value: this.wz(ca, cb) }, y0: { value: this.y0 + (o.dy ?? 0) },
      yaw: { value: yaw }, c: { value: Math.cos(yaw) }, s: { value: Math.sin(yaw) }
    });
    return child;
  }

  /** Does the local box touch the compile window at all? */
  visible(a0: number, b0: number, a1: number, b1: number): boolean {
    const xs = [this.wx(a0, b0), this.wx(a1, b0), this.wx(a0, b1), this.wx(a1, b1)], zs = [this.wz(a0, b0), this.wz(a1, b0), this.wz(a0, b1), this.wz(a1, b1)];
    const win = this.w.window;
    return Math.max(...xs) + 1 >= win.minX && Math.min(...xs) - 1 <= win.maxX && Math.max(...zs) + 1 >= win.minZ && Math.min(...zs) - 1 <= win.maxZ;
  }

  /** Visit every window column whose centre lies inside the shape; `d` is the signed distance there. */
  cols(shape: Shape, fn: (x: number, z: number, a: number, b: number, d: number) => void): void {
    const { c, s, ox, oz } = this, win = this.w.window;
    const xs = [this.wx(shape.a0, shape.b0), this.wx(shape.a1, shape.b0), this.wx(shape.a0, shape.b1), this.wx(shape.a1, shape.b1)];
    const zs = [this.wz(shape.a0, shape.b0), this.wz(shape.a1, shape.b0), this.wz(shape.a0, shape.b1), this.wz(shape.a1, shape.b1)];
    const x0 = Math.max(Math.floor(Math.min(...xs)) - 1, win.minX), x1 = Math.min(Math.ceil(Math.max(...xs)) + 1, win.maxX);
    const z0 = Math.max(Math.floor(Math.min(...zs)) - 1, win.minZ), z1 = Math.min(Math.ceil(Math.max(...zs)) + 1, win.maxZ);
    for (let x = x0; x <= x1; x++) {
      const dx = x + 0.5 - ox;
      for (let z = z0; z <= z1; z++) {
        const dz = z + 0.5 - oz;
        const a = dx * c + dz * s, b = -dx * s + dz * c;
        if (a < shape.a0 || a > shape.a1 || b < shape.b0 || b > shape.b1) continue;
        const d = shape.sd(a, b);
        if (d <= 0) fn(x, z, a, b, d);
      }
    }
  }

  private safe(x: number, ay: number, z: number, state: string): string {
    const wy = this.hf.waterAt(x, z);
    if (wy === undefined || ay > wy || ay <= this.hf.groundAt(x, z)) return state;
    const cut = state.indexOf("[");
    const name = state.slice(state.indexOf(":") + 1, cut < 0 ? undefined : cut), props = cut < 0 ? "" : state.slice(cut);
    if (WATER_SAFE.has(name)) return state;
    if (name.endsWith("_stairs")) return `minecraft:stone_brick_stairs${props}`;
    if (name.endsWith("_slab")) return `minecraft:stone_brick_slab${props}`;
    if (name.endsWith("_wall")) return "minecraft:stone_brick_wall";
    return "minecraft:stone_bricks";
  }
  /** Place a block at an absolute height. Anything that would stand in water is swapped for a water-safe material. */
  putAbs(x: number, ay: number, z: number, state: string, keep = false): boolean {
    return this.w.set(x, ay, z, this.wet ? this.safe(x, ay, z, state) : state, keep);
  }
  put(x: number, y: number, z: number, state: string, keep = false): boolean { return this.putAbs(x, this.y0 + y, z, state, keep); }
  /** Place at a local point. */
  at(a: number, b: number, y: number, state: string, keep = false): boolean {
    return this.putAbs(Math.floor(this.wx(a, b)), this.y0 + y, Math.floor(this.wz(a, b)), state, keep);
  }
  clear(x: number, y: number, z: number) { this.w.delete(x, this.y0 + y, z); }
  clearAt(a: number, b: number, y: number) { this.clear(Math.floor(this.wx(a, b)), y, Math.floor(this.wz(a, b))); }
  stateAt(x: number, y: number, z: number): string | undefined { return this.w.get(x, this.y0 + y, z); }
  hasAt(a: number, b: number, y: number): boolean { return this.w.has(Math.floor(this.wx(a, b)), this.y0 + y, Math.floor(this.wz(a, b))); }

  /** Run drawing code on another layer ("detail" for ornaments and lights). */
  on(layer: Layer, fn: () => void) {
    const old = this.w.layer;
    this.w.layer = layer;
    try { fn(); } finally { this.w.layer = old; }
  }

  /** Fill a prism: shape extruded from y0 to y1 (inclusive, relative to the floor). Columns with d <= minSd are skipped. */
  fill(shape: Shape, y0: number, y1: number, block: Block, minSd = -Infinity): void {
    const lo = Math.ceil(y0), hi = Math.floor(y1);
    if (lo > hi) return;
    const fixed = typeof block === "string" ? block : undefined;
    this.cols(shape, (x, z, a, b, d) => {
      if (d <= minSd) return;
      for (let y = lo; y <= hi; y++) {
        const st = fixed ?? (block as Exclude<Block, string>)(x, y, z, a, b);
        if (st) this.put(x, y, z, st);
      }
    });
  }
  /** Walls: the part of the shape within `t` blocks of its outline. */
  shell(shape: Shape, t: number, y0: number, y1: number, block: Block): void { this.fill(shape, y0, y1, block, -t); }
  /** Remove blocks written earlier inside a prism. */
  clearShape(shape: Shape, y0: number, y1: number): void {
    const lo = Math.ceil(y0), hi = Math.floor(y1);
    this.cols(shape, (x, z) => { for (let y = lo; y <= hi; y++) this.clear(x, y, z); });
  }
  /** Vertical run of blocks in one column given in local coordinates. */
  post(a: number, b: number, y0: number, y1: number, block: Block): void {
    const [x, z] = this.col(a, b);
    for (let y = y0; y <= y1; y++) {
      const st = typeof block === "string" ? block : block(x, y, z, a, b);
      if (st) this.put(x, y, z, st);
    }
  }

  /** Fill from the natural ground up to the floor under a shape so nothing floats on slopes. */
  foundation(shape: Shape, depth = 40): void {
    this.cols(shape, (x, z) => {
      const top = this.y0 - 1, lo = Math.max(this.ctx.natural(x, z) + 1, top - depth);
      for (let ay = lo; ay <= top; ay++) this.putAbs(x, ay, z, ay >= this.y0 - 3 ? this.style.stone(x, ay, z) : this.style.rubble(x, ay, z));
    });
  }

  /** Stone down from relative y - 1 to the first block below or to the natural ground, so a step never hangs over a gap. */
  prop(x: number, y: number, z: number, block: (x: number, y: number, z: number) => string): void {
    const nat = this.ctx.natural(x, z) - this.y0;
    for (let yy = y - 1; yy > nat && yy > y - 64 && !this.w.has(x, this.y0 + yy, z); yy--) this.put(x, yy, z, block(x, yy, z));
  }

  /**
   * Column-local safety net run after a build: a block at floor level over ground that lies lower, with nothing at all
   * between them, gets a rubble pier down to the natural ground, so no ornament or step hangs on a slope.
   */
  skirt(depth = 40): void {
    const win = this.w.window;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of this.el.poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
    for (let x = Math.max(win.minX, Math.floor(minX) - 3); x <= Math.min(win.maxX, Math.ceil(maxX) + 3); x++) {
      for (let z = Math.max(win.minZ, Math.floor(minZ) - 3); z <= Math.min(win.maxZ, Math.ceil(maxZ) + 3); z++) {
        if (!this.w.has(x, this.y0, z)) continue;
        const lo = Math.max(this.ctx.natural(x, z) + 1, this.y0 - depth);
        let empty = true;
        for (let y = lo; y < this.y0 && empty; y++) if (this.w.has(x, y, z)) empty = false;
        if (!empty) continue;
        for (let y = lo; y < this.y0; y++) this.putAbs(x, y, z, this.style.rubble(x, y, z));
      }
    }
  }

  /**
   * Solid body below a height field with a skin of stairs on steep parts and slabs for half steps. `h` is the height of
   * the top surface above the floor plane (a block at y fills up to y + 1).
   */
  skin(shape: Shape, lo: number, h: (a: number, b: number) => number, fam: Fam, o: SkinOptions = {}): void {
    const base = Math.max(1, o.thick ?? 2), steep = o.steep ?? 0.6, useStairs = o.stairs ?? true;
    const full = o.full ?? fam.full;
    const { c, s } = this;
    const slabBottom = this.style.slab(fam), body = (x: number, y: number, z: number, a: number, b: number) => typeof full === "string" ? full : full(x, y, z, a, b);
    this.cols(shape, (x, z, a, b) => {
      const hh = h(a, b);
      if (!(hh > lo)) return;
      const ga = (h(a + 1, b) - h(a - 1, b)) / 2, gb = (h(a, b + 1) - h(a, b - 1)) / 2;
      const gx = ga * c - gb * s, gz = ga * s + gb * c, g = Math.hypot(gx, gz);
      // the drop to the four world neighbours decides how deep the shell must reach to stay face-connected (apexes have no gradient)
      let drop = 0;
      for (const [da, db] of [[c, -s], [-c, s], [s, c], [-s, -c]] as const) drop = Math.max(drop, hh - h(a + da, b + db));
      const thick = Math.max(base, Math.ceil(Math.max(g, drop)) + 1);
      if (useStairs && g >= steep) {
        const ty = Math.floor(hh - 0.25);
        for (let y = Math.max(Math.ceil(lo), ty - thick + 1); y < ty; y++) { const st = body(x, y, z, a, b); if (st) this.put(x, y, z, st); }
        if (ty >= lo) this.put(x, ty, z, stairState(fam.stairs, facingOf([gx, gz]), "bottom"));
        return;
      }
      const top = Math.floor(hh + 1e-9);
      for (let y = Math.max(Math.ceil(lo), top - thick); y < top; y++) { const st = body(x, y, z, a, b); if (st) this.put(x, y, z, st); }
      if (hh - top >= 0.5 && top >= lo) this.put(x, top, z, slabBottom);
    });
  }

  /** Fill a 3D signed-distance body inside a local box; cells with f <= 0 (and f > -shellT when given) are written. */
  sdf(a0: number, b0: number, a1: number, b1: number, y0: number, y1: number, f: (a: number, b: number, y: number) => number, block: Block, shellT = Infinity): void {
    const lo = Math.ceil(y0), hi = Math.floor(y1);
    this.cols(box2(a0, b0, a1, b1), (x, z, a, b) => {
      for (let y = lo; y <= hi; y++) {
        const d = f(a, b, y + 0.5);
        if (d > 0 || d <= -shellT) continue;
        const st = typeof block === "string" ? block : block(x, y, z, a, b);
        if (st) this.put(x, y, z, st);
      }
    });
  }

  /** Lantern standing on a block or hanging below one (the caller guarantees the support), on the detail layer. */
  lamp(a: number, b: number, y: number, hanging = false): void {
    const st = lantern(this.style.lamp, hanging);
    this.on("detail", () => { this.at(a, b, y, st); });
  }
  /** A glowing block set into a surface. */
  glowAt(a: number, b: number, y: number): void { this.on("detail", () => { this.at(a, b, y, `minecraft:${this.style.glow}`); }); }
  slabOf(fam: Fam, type: "bottom" | "top" | "double" = "bottom") { return slabState(fam.slab, type); }
  /** Remove blocks inside a 3D signed-distance body (cells with f <= 0), inside a local box. */
  sdfClear(a0: number, b0: number, a1: number, b1: number, y0: number, y1: number, f: (a: number, b: number, y: number) => number): void {
    const lo = Math.ceil(y0), hi = Math.floor(y1);
    this.cols(box2(a0, b0, a1, b1), (x, z, a, b) => { for (let y = lo; y <= hi; y++) if (f(a, b, y + 0.5) <= 0) this.clear(x, y, z); });
  }
  /** Highest block at or below `ymax` (relative to the floor) in the column of a local point, or -1. */
  topAt(a: number, b: number, ymax: number): number {
    const [x, z] = this.col(a, b);
    for (let y = ymax; y >= 0; y--) if (this.w.has(x, this.y0 + y, z)) return y;
    return -1;
  }
  /** Brazier of glowing block on the highest surface of a column (a trim post below it). */
  brazier(a: number, b: number, ymax: number, post = 1): void {
    const t = this.topAt(a, b, ymax);
    if (t < 0) return;
    this.post(a, b, t + 1, t + post, `minecraft:${this.style.trim.full}`);
    this.glowAt(a, b, t + 1 + post);
  }
  /** Stair at a local point whose high side points along the local direction (da, db). */
  stairAt(a: number, b: number, y: number, fam: Fam, da: number, db: number, half: "bottom" | "top" = "bottom"): void {
    this.at(a, b, y, stairState(fam.stairs, this.facing(da, db), half));
  }
  /** Stair in a world column whose high side points along the local direction (da, db). */
  stairCol(x: number, y: number, z: number, fam: Fam, da: number, db: number, half: "bottom" | "top" = "bottom"): void {
    this.put(x, y, z, stairState(fam.stairs, this.facing(da, db), half));
  }
}
