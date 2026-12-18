import { lerp } from "../noise.js";
import { Rng, hash } from "../rng.js";
import type { VoxelWriter } from "../writer.js";
import { leafState, logState, petals, plantableBelow, vineState } from "./common.js";
import { FACINGS, type Facing } from "../prims.js";

export const TREE_SPECIES = ["oak", "birch", "spruce", "dark_oak", "cherry", "acacia", "jungle", "mangrove", "pale_oak", "azalea"] as const;
export type TreeSpecies = typeof TREE_SPECIES[number];

type Cell = [number, number, number];
type Axis = "x" | "y" | "z";
const TAU = Math.PI * 2;
const K = (x: number, y: number, z: number) => ((x + 64) * 128 + (z + 64)) * 192 + (y + 8);
const NEIGHBOURS = [128 * 192, -128 * 192, 192, -192, 1, -1];
const HORIZONTAL: Cell[] = [[1, 0, 0], [0, 0, 1], [-1, 0, 0], [0, 0, -1]];

/** Six-connected chain of cells between two points: logs placed along it always touch face to face. */
function path6(a: Cell, b: Cell): Cell[] {
  const n = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), Math.abs(b[2] - a[2])) * 2;
  const out: Cell[] = [[Math.round(a[0]), Math.round(a[1]), Math.round(a[2])]];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const p: Cell = [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t)];
    let c = out[out.length - 1]!;
    while (c[0] !== p[0] || c[1] !== p[1] || c[2] !== p[2]) {
      const dx = p[0] - c[0], dy = p[1] - c[1], dz = p[2] - c[2];
      if (Math.abs(dy) >= Math.abs(dx) && Math.abs(dy) >= Math.abs(dz)) c = [c[0], c[1] + Math.sign(dy), c[2]];
      else if (Math.abs(dx) >= Math.abs(dz)) c = [c[0] + Math.sign(dx), c[1], c[2]];
      else c = [c[0], c[1], c[2] + Math.sign(dz)];
      out.push(c);
    }
  }
  return out;
}

/** Sparse tree under construction; coordinates are relative to the ground block below the trunk (first log at y=1). */
class TreeBuf {
  readonly logs = new Map<number, [number, number, number, Axis]>();
  readonly leaves = new Map<number, Cell>();
  readonly roots = new Map<number, Cell>();
  vines = false;
  constructor(readonly seed: number) {}
  n(x: number, y: number, z: number, k = 0) { return hash(this.seed ^ (k * 0x9e37), x, y, z); }
  log(x: number, y: number, z: number, axis: Axis = "y") {
    x = Math.round(x); y = Math.round(y); z = Math.round(z);
    this.leaves.delete(K(x, y, z));
    this.logs.set(K(x, y, z), [x, y, z, axis]);
  }
  leaf(x: number, y: number, z: number) {
    x = Math.round(x); y = Math.round(y); z = Math.round(z);
    if (!this.logs.has(K(x, y, z))) this.leaves.set(K(x, y, z), [x, y, z]);
  }
  root(x: number, y: number, z: number) {
    x = Math.round(x); y = Math.round(y); z = Math.round(z);
    if (!this.logs.has(K(x, y, z))) this.roots.set(K(x, y, z), [x, y, z]);
  }
  /** Logs along a line; `thick` 2 widens vertical stretches to 2x2. */
  chain(a: Cell, b: Cell, thick = 1) {
    const cells = path6(a, b);
    cells.forEach((c, i) => {
      const next = cells[i + 1], prev = cells[i - 1];
      const d: Cell = next ? [next[0] - c[0], next[1] - c[1], next[2] - c[2]] : prev ? [c[0] - prev[0], c[1] - prev[1], c[2] - prev[2]] : [0, 1, 0];
      this.log(c[0], c[1], c[2], d[1] !== 0 ? "y" : d[0] !== 0 ? "x" : "z");
      if (thick === 2) { this.log(c[0] + 1, c[1], c[2]); this.log(c[0], c[1], c[2] + 1); this.log(c[0] + 1, c[1], c[2] + 1); }
    });
  }
  /** Irregular ellipsoid of leaves; the rim is eroded by hash noise and `density` punches holes inside. */
  blob(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, density = 1) {
    for (let x = Math.floor(cx - rx - 1); x <= Math.ceil(cx + rx + 1); x++) for (let y = Math.floor(cy - ry - 1); y <= Math.ceil(cy + ry + 1); y++) {
      for (let z = Math.floor(cz - rz - 1); z <= Math.ceil(cz + rz + 1); z++) {
        const d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 + ((z - cz) / rz) ** 2;
        if (d > 1.2 || d + (this.n(x, y, z, 7) - 0.35) * 0.7 > 1) continue;
        if (d > 0.45 && this.n(x, y, z, 13) > density) continue;
        this.leaf(x, y, z);
      }
    }
  }
  /** Flat disc layer with a ragged rim. */
  disc(y: number, cx: number, cz: number, r: number, rough = 0.6) {
    for (let x = Math.floor(cx - r - 1); x <= Math.ceil(cx + r + 1); x++) for (let z = Math.floor(cz - r - 1); z <= Math.ceil(cz + r + 1); z++) {
      if (Math.hypot(x - cx, z - cz) <= r + 0.3 - this.n(x, y, z, 3) * rough) this.leaf(x, y, z);
    }
  }
  /** Trunk through (lean, bend) offsets: one cell per height. */
  trunk(H: number, lx: number, lz: number, bend = 0, ang = 0, thick = 1, from = 1): Cell[] {
    const pts: Cell[] = [];
    for (let y = from; y <= H; y++) {
      const wob = Math.sin(Math.PI * y / H) * bend;
      pts.push([Math.round(lx * y + Math.cos(ang) * wob), y, Math.round(lz * y + Math.sin(ang) * wob)]);
    }
    pts.forEach((p, i) => i === 0 ? this.chain(p, p, thick) : this.chain(pts[i - 1]!, p, thick));
    return pts;
  }
  limb(from: Cell, ang: number, len: number, rise: number): Cell {
    const end: Cell = [Math.round(from[0] + Math.cos(ang) * len), Math.round(from[1] + rise), Math.round(from[2] + Math.sin(ang) * len)];
    this.chain(from, end);
    return end;
  }
}

const spread = (r: Rng, n: number, jitter = 0.45): number[] => {
  const base = r.range(0, TAU);
  return Array.from({ length: n }, (_, i) => base + i * TAU / n + r.range(-jitter, jitter) * TAU / n);
};
const at = (pts: Cell[], y: number): Cell => pts[Math.max(0, Math.min(pts.length - 1, Math.round(y) - 1))]!;

function oak(b: TreeBuf, r: Rng, s: number) {
  const variant = r.weighted(["round", "spreading", "gnarled", "tall"] as const, v => v === "round" ? 4 : v === "spreading" ? 3 : v === "gnarled" ? (s > 0.45 ? 2.2 : 0.5) : (s > 0.3 ? 2 : 0.5));
  const R = lerp(1.9, 4.2, s) * r.range(0.9, 1.15);
  if (variant === "round") {
    const H = Math.round(lerp(4, 12, s) + r.range(-0.8, 1));
    const pts = b.trunk(H, r.range(-0.14, 0.14), r.range(-0.14, 0.14), r.range(0, 1.5), r.range(0, TAU));
    const top = pts.at(-1)!;
    b.blob(top[0], top[1], top[2], R, R * 0.85, R * r.range(0.9, 1.1));
    for (const a of spread(r, r.int(2, 4))) {
      const end = b.limb(at(pts, H * r.range(0.45, 0.8)), a, R * r.range(0.8, 1.3), r.int(1, 2));
      b.blob(end[0], end[1], end[2], R * 0.62, R * 0.55, R * 0.62, 0.95);
    }
  } else if (variant === "spreading") {
    const H = Math.round(lerp(3, 6.5, s) + r.range(-0.5, 0.8));
    const pts = b.trunk(H, r.range(-0.25, 0.25), r.range(-0.25, 0.25), r.range(0, 1.5), r.range(0, TAU));
    const top = pts.at(-1)!;
    b.blob(top[0], top[1] + 1, top[2], R * 1.05, R * 0.6, R * 1.05);
    for (const a of spread(r, r.int(3, 4))) {
      const end = b.limb(at(pts, H - r.int(0, 1)), a, R * 1.2, r.int(1, 2));
      b.blob(end[0], end[1] + 0.5, end[2], R * 0.95, R * 0.5, R * 0.95, 0.95);
    }
  } else if (variant === "gnarled") {
    const H = Math.round(lerp(5, 12, s) + r.range(-1, 1)), thick = s > 0.4 ? 2 : 1;
    const pts = b.trunk(H, r.range(-0.3, 0.3), r.range(-0.3, 0.3), r.range(1.5, 3), r.range(0, TAU), thick);
    const base = pts[0]!;
    for (const a of spread(r, r.int(3, 5), 0.3)) b.chain([base[0], 2, base[2]], [base[0] + Math.cos(a) * (thick + 1.8), 1, base[2] + Math.sin(a) * (thick + 1.8)]);
    const top = pts.at(-1)!;
    b.blob(top[0], top[1], top[2], R * 0.9, R * 0.7, R * 0.9, 0.9);
    const limbs = spread(r, 3);
    limbs.forEach((a, i) => {
      const end = b.limb(at(pts, H * r.range(0.5, 0.85)), a, R * r.range(1.2, 1.7), r.int(0, 2) - (i === 0 ? 1 : 0));
      if (i !== 0) b.blob(end[0], end[1], end[2], R * 0.7, R * 0.5, R * 0.7, 0.8);
    });
  } else {
    const H = Math.round(lerp(6, 17, s) + r.range(-1, 1.5));
    const pts = b.trunk(H, r.range(-0.1, 0.1), r.range(-0.1, 0.1), r.range(0, 1), r.range(0, TAU));
    const top = pts.at(-1)!;
    b.blob(top[0], top[1], top[2], R * 0.85, R * 1.05, R * 0.85);
    for (const a of spread(r, r.int(2, 3))) {
      const end = b.limb(at(pts, H * r.range(0.5, 0.85)), a, 2, 1);
      b.blob(end[0], end[1], end[2], R * 0.5, R * 0.42, R * 0.5, 0.95);
    }
  }
}

function birch(b: TreeBuf, r: Rng, s: number) {
  const stems = r.chance(0.22) ? r.int(2, 3) : 1;
  const rx = lerp(1.6, 2.6, s);
  const origin = r.range(0, TAU);
  for (let k = 0; k < stems; k++) {
    const H = Math.round(lerp(5, 15, s) * (k ? r.range(0.7, 0.95) : 1) + r.range(-1, 1));
    const a = origin + k * TAU / stems, out = stems > 1 ? 0.22 : r.range(0, 0.12);
    const ox = stems > 1 && k ? Math.round(Math.cos(a)) : 0, oz = stems > 1 && k ? Math.round(Math.sin(a)) : 0;
    const pts = b.trunk(H, Math.cos(a) * out, Math.sin(a) * out, r.range(0, 1), r.range(0, TAU));
    const shift = pts.map<Cell>(p => [p[0] + ox, p[1], p[2] + oz]);
    if (ox || oz) { b.chain([ox, 1, oz], shift[0]!); for (let i = 1; i < shift.length; i++) b.chain(shift[i - 1]!, shift[i]!); }
    const top = shift.at(-1)!;
    const sx = rx * (stems > 1 ? 0.85 : 1), sy = sx * r.range(1.3, 1.7);
    b.blob(top[0], top[1] - sy * 0.2, top[2], sx, sy, sx);
    for (const t of spread(r, r.int(1, 3))) {
      const end = b.limb(at(shift, H * r.range(0.45, 0.75)), t, r.range(1, 2), 1);
      b.blob(end[0], end[1], end[2], 1.3, 1.1, 1.3, 0.9);
    }
  }
}

function spruce(b: TreeBuf, r: Rng, s: number) {
  const variant = r.weighted(["classic", "slim", "fat", "mega"] as const, v => v === "mega" ? (s > 0.7 ? 1.5 : 0) : v === "classic" ? 4 : 2);
  const mega = variant === "mega";
  const H = Math.round(lerp(6, 17, s) * (mega ? 1.2 : 1) + r.range(-1, 1));
  const maxR = lerp(2, 4.2, s) * (variant === "slim" ? 0.72 : variant === "fat" ? 1.25 : mega ? 1.3 : 1);
  const low = Math.max(2, Math.round(H * (variant === "fat" ? 0.18 : 0.26)));
  const pts = b.trunk(H, r.range(-0.04, 0.04), r.range(-0.04, 0.04), r.range(0, 0.8), r.range(0, TAU), mega ? 2 : 1);
  const cx = mega ? 0.5 : 0, cz = mega ? 0.5 : 0;
  const tier = variant === "fat" ? 2 : 3;
  for (let y = low; y <= H; y++) {
    const p = at(pts, y);
    const f = (y - low) / (H - low + 1);
    const phase = (y - low) % tier;
    const rad = Math.max(y < H - 2 ? 1.25 : y < H ? 1.05 : 0.4, maxR * Math.pow(1 - f, 0.85) * (phase === 0 ? 1 : phase === 1 ? 0.74 : 0.5));
    b.disc(y, cx + p[0], cz + p[2], rad, 0.8);
  }
  const top = pts.at(-1)!;
  b.leaf(top[0], H + 1, top[2]); b.leaf(top[0], H + 2, top[2]);
  if (mega) { b.leaf(top[0] + 1, H + 1, top[2]); b.leaf(top[0], H + 1, top[2] + 1); }
}

function darkOak(b: TreeBuf, r: Rng, s: number) {
  const H = Math.round(lerp(5, 13, s) + r.range(-1, 1)), R = lerp(3, 5.2, s) * r.range(0.9, 1.1);
  const pts = b.trunk(H, r.range(-0.1, 0.1), r.range(-0.1, 0.1), r.range(0, 1.5), r.range(0, TAU), 2);
  const top = pts.at(-1)!, cx = top[0] + 0.5, cz = top[2] + 0.5;
  b.blob(cx, H, cz, R, R * 0.5 + 0.5, R * r.range(0.9, 1.1));
  b.blob(cx, H - 1.6, cz, R * 1.1, 1.3, R * 1.05, 0.8);
  b.blob(cx, H + 1.5, cz, R * 0.6, 1.2, R * 0.6);
  for (const a of spread(r, r.int(3, 4))) {
    const end = b.limb([top[0] + (Math.cos(a) > 0 ? 1 : 0), H - r.int(1, 2), top[2] + (Math.sin(a) > 0 ? 1 : 0)], a, R * 0.85, r.int(0, 1));
    b.blob(end[0], end[1] + 0.5, end[2], R * 0.6, 1.5, R * 0.6, 0.9);
  }
}

function cherry(b: TreeBuf, r: Rng, s: number) {
  const H = Math.round(lerp(3.5, 8, s) + r.range(-0.5, 0.8)), R = lerp(2.4, 4.4, s) * r.range(0.9, 1.1);
  const pts = b.trunk(H, r.range(-0.3, 0.3), r.range(-0.3, 0.3), r.range(1, 2.4), r.range(0, TAU));
  const top = pts.at(-1)!;
  b.blob(top[0], top[1] + 1, top[2], R * 0.9, R * 0.62, R * 0.9);
  for (const a of spread(r, r.int(2, 4))) {
    const end = b.limb(at(pts, H - r.int(0, 1)), a, R * r.range(0.9, 1.25), r.int(1, 3));
    b.blob(end[0], end[1] + 0.4, end[2], R * 0.78, R * 0.5, R * 0.78, 0.92);
    if (r.chance(0.5)) b.blob(end[0], end[1] - 1.4, end[2], R * 0.45, 1, R * 0.45, 0.55);
  }
}

function acacia(b: TreeBuf, r: Rng, s: number) {
  const H1 = Math.round(lerp(3, 7, s) + r.range(-0.5, 0.8)), R = lerp(2.5, 4.2, s) * r.range(0.9, 1.1);
  const a1 = r.range(0, TAU), k1 = Math.round(lerp(2, 4.5, s) + r.range(-0.5, 1));
  const top = b.trunk(H1, 0, 0).at(-1)!;
  const dir = (a: number): [number, number] => Math.abs(Math.cos(a)) > Math.abs(Math.sin(a)) ? [Math.sign(Math.cos(a)), 0] : [0, Math.sign(Math.sin(a))];
  const crown = (c: Cell, rr: number) => { b.disc(c[1] + 1, c[0], c[2], rr); b.disc(c[1] + 2, c[0], c[2], rr * 0.62); b.disc(c[1], c[0], c[2], rr * 0.55); };
  const [dx1, dz1] = dir(a1);
  const tip1: Cell = [top[0] + dx1 * k1, top[1] + k1, top[2] + dz1 * k1];
  b.chain(top, tip1);
  crown(tip1, R);
  if (r.chance(0.85)) {
    const [dx2, dz2] = dir(a1 + Math.PI + r.range(-0.9, 0.9));
    const k2 = Math.max(1, k1 - r.int(0, 2));
    const from: Cell = [top[0], top[1] - 1, top[2]];
    const tip2: Cell = [from[0] + dx2 * k2, from[1] + k2, from[2] + dz2 * k2];
    b.chain(from, tip2);
    crown(tip2, R * r.range(0.7, 0.95));
  }
}

function jungle(b: TreeBuf, r: Rng, s: number) {
  const H = Math.round(lerp(9, 22, s) + r.range(-1, 2)), thick = H >= 15 ? 2 : 1, Rj = lerp(2.8, 4.6, s);
  const pts = b.trunk(H, r.range(-0.04, 0.04), r.range(-0.04, 0.04), r.range(0, 1.2), r.range(0, TAU), thick);
  const top = pts.at(-1)!, cx = top[0] + (thick === 2 ? 0.5 : 0), cz = top[2] + (thick === 2 ? 0.5 : 0);
  b.disc(H - 1, cx, cz, Rj); b.disc(H, cx, cz, Rj + 1); b.disc(H + 1, cx, cz, Rj); b.disc(H + 2, cx, cz, Math.max(1, Rj - 1.5));
  for (const [dx, , dz] of HORIZONTAL) {
    const ox = dx > 0 && thick === 2 ? 1 : 0, oz = dz > 0 && thick === 2 ? 1 : 0;
    b.log(pts[0]![0] + dx + ox, 1, pts[0]![2] + dz + oz, dx ? "x" : "z");
    if (r.chance(0.6)) b.log(pts[0]![0] + dx * 2 + ox, 1, pts[0]![2] + dz * 2 + oz, dx ? "x" : "z");
    if (r.chance(0.7)) b.log(pts[0]![0] + dx + ox, 2, pts[0]![2] + dz + oz, "y");
  }
  for (const a of spread(r, r.int(2, 3))) {
    const end = b.limb(at(pts, H * r.range(0.5, 0.75)), a, r.range(2, 3.5), 1);
    b.blob(end[0], end[1], end[2], 2.2, 1.4, 2.2, 0.92);
  }
  b.vines = true;
}

function mangrove(b: TreeBuf, r: Rng, s: number) {
  const H = Math.round(lerp(5, 11, s) + r.range(-1, 1)), R = lerp(2.6, 4.2, s) * r.range(0.9, 1.1);
  const pts = b.trunk(H, r.range(-0.12, 0.12), r.range(-0.12, 0.12), r.range(1, 2.4), r.range(0, TAU), 1, 3);
  const base = pts[0]!;
  b.root(base[0], 2, base[2]);
  for (const a of spread(r, r.int(3, 5), 0.3)) {
    const len = r.range(2, 4);
    const end: Cell = [base[0] + Math.cos(a) * len, 1, base[2] + Math.sin(a) * len];
    for (const c of path6([base[0], 3, base[2]], end).slice(1)) b.root(c[0], c[1], c[2]);
  }
  const top = pts.at(-1)!;
  b.blob(top[0], top[1], top[2], R * 1.1, R * 0.6, R * 1.1);
  b.blob(top[0], top[1] - 1.5, top[2], R * 0.8, 1.1, R * 0.8, 0.8);
  for (const a of spread(r, r.int(2, 3))) {
    const end = b.limb(at(pts, H * r.range(0.6, 0.9)), a, R * 0.9, r.int(0, 1));
    b.blob(end[0], end[1], end[2], R * 0.65, R * 0.5, R * 0.65, 0.9);
  }
}

function paleOak(b: TreeBuf, r: Rng, s: number) {
  const H = Math.round(lerp(6, 14, s) + r.range(-1, 1)), R = lerp(2.6, 4.4, s);
  const pts = b.trunk(H, r.range(-0.08, 0.08), r.range(-0.08, 0.08), r.range(0, 1.8), r.range(0, TAU), 2);
  const top = pts.at(-1)!;
  b.blob(top[0] + 0.5, H + 0.5, top[2] + 0.5, R * 0.9, R * 0.55, R * 0.9, 0.78);
  for (const a of spread(r, r.int(4, 5), 0.35)) {
    const from = at(pts, H * r.range(0.55, 0.95));
    const end = b.limb([from[0] + (Math.cos(a) > 0 ? 1 : 0), from[1], from[2] + (Math.sin(a) > 0 ? 1 : 0)], a, R * r.range(1, 1.5), r.int(1, 3));
    b.blob(end[0], end[1], end[2], R * 0.65, R * 0.45, R * 0.65, 0.72);
    for (let i = 0; i < 3; i++) {
      const x = end[0] + r.int(-1, 1), z = end[2] + r.int(-1, 1), drop = r.int(1, 3);
      for (let k = 1; k <= drop; k++) b.leaf(x, end[1] - k, z);
    }
  }
}

function azalea(b: TreeBuf, r: Rng, s: number) {
  const H = r.int(1, 3) + (s > 0.6 ? 1 : 0), R = lerp(1.5, 2.6, s);
  const pts = b.trunk(H, r.range(-0.15, 0.15), r.range(-0.15, 0.15), 0, 0);
  const top = pts.at(-1)!;
  b.blob(top[0], top[1] + 0.3, top[2], R * 1.15, R * 0.85, R * 1.15, 0.95);
  if (s > 0.5) for (const a of spread(r, 2)) { const end = b.limb(at(pts, H), a, 2, 1); b.blob(end[0], end[1], end[2], R * 0.6, R * 0.5, R * 0.6); }
}

const BUILDERS: Record<TreeSpecies, (b: TreeBuf, r: Rng, s: number) => void> = {
  oak, birch, spruce, dark_oak: darkOak, cherry, acacia, jungle, mangrove, pale_oak: paleOak, azalea
};

function hangVines(b: TreeBuf, r: Rng) {
  const free = (x: number, y: number, z: number) => !b.logs.has(K(x, y, z)) && !b.leaves.has(K(x, y, z)) && !b.roots.has(K(x, y, z));
  const out = new Map<number, [Cell, string]>();
  for (const [, [x, y, z]] of b.leaves) {
    if (b.n(x, y, z, 31) > 0.1) continue;
    const di = Math.floor(b.n(x, y, z, 33) * 4), [dx, , dz] = HORIZONTAL[di]!;
    const nx = x + dx, nz = z + dz;
    if (!free(nx, y, nz)) continue;
    // the vine clings to the face that touches the leaf
    const attach: Facing = di === 0 ? "west" : di === 1 ? "north" : di === 2 ? "east" : "south";
    const len = 1 + Math.floor(b.n(x, y, z, 35) * 4);
    for (let i = 0; i < len && free(nx, y - i, nz); i++) out.set(K(nx, y - i, nz), [[nx, y - i, nz], vineState(attach)]);
  }
  return out;
}

/** Blocks of one tree are computed relative to the trunk, pruned to leaves within 6 of a log and written. */
function emit(w: VoxelWriter, b: TreeBuf, r: Rng, species: TreeSpecies, ox: number, oy: number, oz: number) {
  for (const k of b.roots.keys()) b.leaves.delete(k);
  const dist = new Map<number, number>();
  let frontier: number[] = [...b.logs.keys()];
  for (const k of frontier) dist.set(k, 0);
  for (let d = 1; d <= 6 && frontier.length; d++) {
    const next: number[] = [];
    for (const k of frontier) for (const dk of NEIGHBOURS) {
      const n = k + dk;
      if (b.leaves.has(n) && !dist.has(n)) { dist.set(n, d); next.push(n); }
    }
    frontier = next;
  }
  const logName = species === "azalea" ? "oak_log" : `${species}_log`;
  for (const [x, y, z, axis] of b.logs.values()) w.set(ox + x, oy + y, oz + z, logState(logName, axis));
  for (const [x, y, z] of b.roots.values()) w.set(ox + x, oy + y, oz + z, "minecraft:mangrove_roots[waterlogged=false]", true);
  for (const [k, [x, y, z]] of b.leaves) {
    const d = dist.get(k);
    if (d === undefined) { b.leaves.delete(k); continue; }
    const name = species === "azalea" ? (b.n(x, y, z, 5) < 0.3 ? "flowering_azalea" : "azalea") : species;
    w.set(ox + x, oy + y, oz + z, leafState(name, d), true);
  }
  if (b.vines) for (const [, [[x, y, z], state]] of hangVines(b, r)) w.set(ox + x, oy + y, oz + z, state, true);
}

/** Horizontal extent (blocks from the trunk) a tree can write, measured over many seeds with a safety margin: [at size 0, extra per unit size]. */
const REACH: Record<TreeSpecies, [number, number]> = {
  oak: [8, 7.5], birch: [7, 2], spruce: [6, 2.5], dark_oak: [8, 4], cherry: [8.5, 4], acacia: [8, 3], jungle: [8.5, 1.5], mangrove: [8, 2.5], pale_oak: [9.5, 3.5], azalea: [3, 2.5]
};
const speciesOf = (species: string): TreeSpecies => (TREE_SPECIES as readonly string[]).includes(species) ? species as TreeSpecies : "oak";
/** Extent in blocks from the trunk within which a tree of this species and size can write. */
export const treeReach = (species: string, size: number) => {
  const [a, b] = REACH[speciesOf(species)];
  return Math.ceil(a + b * Math.min(1, Math.max(0, size)));
};
/** Largest size whose canopy still fits `room` blocks around the trunk, or -1 when even the smallest tree does not. */
export const sizeForRoom = (species: string, room: number) => {
  const [a, b] = REACH[speciesOf(species)];
  return room < a ? -1 : Math.min(1, (room - a) / b);
};

/**
 * One tree of the species standing on `groundY` at (x,z); `size` 0..1 scales it. Many shapes per species
 * (round/spreading/gnarled oaks, clumped birches, layered spruces, forked acacias, buttressed jungle giants ...).
 * Every leaf is persistent and connects to a log within six leaf steps. Layer is whatever the writer currently has.
 */
export function plantTree(w: VoxelWriter, species: string, x: number, groundY: number, z: number, rng: Rng, size = 0.7): void {
  const seed = Math.floor(rng.next() * 4_294_967_296);
  const sp = speciesOf(species);
  const reach = treeReach(sp, size) + 1;
  if (x < w.window.minX - reach || x > w.window.maxX + reach || z < w.window.minZ - reach || z > w.window.maxZ + reach) return;
  const r = new Rng(seed), s = Math.min(1, Math.max(0, size));
  const buf = new TreeBuf(seed);
  BUILDERS[sp](buf, r, s);
  emit(w, buf, r, sp, Math.floor(x), groundY, Math.floor(z));
  if (sp === "cherry") {
    for (let i = 0; i < 7; i++) {
      const px = Math.floor(x) + r.int(-4, 4), pz = Math.floor(z) + r.int(-4, 4);
      if (!w.has(px, groundY + 1, pz) && plantableBelow(w, px, groundY, pz)) w.set(px, groundY + 1, pz, petals(FACINGS[r.int(0, 3)]!, r.int(1, 4)), true);
    }
  }
}
