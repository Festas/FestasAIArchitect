import { type V2, dot, pointInPolygon } from "../../geo.js";
import { hash } from "../../rng.js";
import { FACINGS, FACING_STEP, type Facing, door, leaves, log, opposite, slab, stair, trapdoor, turnLeft, turnRight, wallBanner } from "../../prims.js";
import type { Feature } from "../schema.js";
import { type Build, NO_ROOF } from "./build.js";
import { type Part, type Side, facingOfVec, localNormal } from "./model.js";
import { isRing } from "./walls.js";

const OK_SURFACE = new Set(["natural", "yard", "garden", "lawn", "court", "building"]);

/** A column free for decoration: inside the grid, not under the building, not wet, not a road and not another building's. */
export function freeColumn(B: Build, x: number, z: number): boolean {
  if (!B.inGrid(x, z) || B.footprint(x, z) || B.wet(x, z)) return false;
  if (!OK_SURFACE.has(B.ctx.surface(x, z))) return false;
  const o = B.ctx.owner(x, z);
  return o < 0 || o === B.self;
}

/** Local coordinates along (a) and away from (n) one wall of a volume, so props follow the wall at any yaw. */
export class Frame {
  readonly ta: V2;
  readonly nn: V2;
  readonly facing: Facing;
  a0 = 0;
  n0 = 0;

  constructor(readonly B: Build, readonly p: Part, readonly side: Side, onDoor = true) {
    this.nn = localNormal[side];
    this.ta = [-this.nn[1], this.nn[0]];
    const w = p.dirToWorld(this.nn);
    this.facing = facingOfVec(w[0], w[1]);
    const poly = p.polys[0]!;
    let t = 0;
    while (t < 60 && pointInPolygon([this.nn[0] * (t + 0.05), this.nn[1] * (t + 0.05)], poly)) t += 0.05;
    this.n0 = t;
    const dp = onDoor ? B.doors.find(d => d.p === p && sideMatches(p, d.f, side)) : undefined;
    if (dp) {
      let s = 0;
      for (const [x, z] of dp.cells) s += dot(p.toLocal(x + 0.5, z + 0.5), this.ta);
      this.a0 = s / dp.cells.length;
    }
  }

  local(a: number, n: number): V2 { return [this.ta[0] * (a + this.a0) + this.nn[0] * (this.n0 + n), this.ta[1] * (a + this.a0) + this.nn[1] * (this.n0 + n)]; }
  cell(a: number, n: number): [number, number] { const w = this.p.toWorld(this.local(a, n)); return [Math.floor(w[0]), Math.floor(w[1])]; }
  coords(x: number, z: number): [number, number] {
    const l = this.p.toLocal(x + 0.5, z + 0.5);
    return [dot(l, this.ta) - this.a0, dot(l, this.nn) - this.n0];
  }
  /** Cells whose centres fall into a ≤ a < a1, n0 ≤ n < n1. */
  region(a0: number, a1: number, n0: number, n1: number): { x: number; z: number; a: number; n: number }[] {
    const cs = [this.cell(a0, n0), this.cell(a1, n0), this.cell(a0, n1), this.cell(a1, n1)];
    const xa = Math.min(...cs.map(c => c[0])) - 1, xb = Math.max(...cs.map(c => c[0])) + 1;
    const za = Math.min(...cs.map(c => c[1])) - 1, zb = Math.max(...cs.map(c => c[1])) + 1;
    const out: { x: number; z: number; a: number; n: number }[] = [];
    for (let z = za; z <= zb; z++) for (let x = xa; x <= xb; x++) {
      const [a, n] = this.coords(x, z);
      if (a >= a0 - 1e-7 && a < a1 - 1e-7 && n >= n0 - 1e-7 && n < n1 - 1e-7) out.push({ x, z, a, n });
    }
    return out;
  }
}

const sideMatches = (p: Part, f: Facing, side: Side) => {
  const n = localNormal[side], w = p.dirToWorld(n);
  return facingOfVec(w[0], w[1]) === f;
};

const partOf = (B: Build, f: Feature) => (f.volume ? B.part(f.volume) : undefined) ?? B.parts[0]!;
const sideOf = (_B: Build, p: Part, f: Feature): Side => f.side ?? p.v.door?.side ?? "front";
const det = true;

function put(B: Build, x: number, y: number, z: number, state: string, detail = det) { return B.buf.set(x, y, z, state, true, detail); }
function pillar(B: Build, x: number, z: number, from: number, state: string) {
  for (let y = from; y > B.ground(x, z); y--) { if (B.buf.has(x, y, z)) break; B.buf.set(x, y, z, state, true, false); }
}
/** Highest roof or wall block of a column. */
function topOf(B: Build, x: number, z: number, fallback: number) {
  const t = B.roofTop[B.cell(x, z)]!;
  return t === NO_ROOF ? fallback : t;
}
const hasRoof = (p: Part) => !["cone", "dome", "onion", "spire", "pagoda"].includes(p.v.roof.type);

function chimney(B: Build, f: Feature, idx: number) {
  const p = partOf(B, f), pal = B.pals[p.i]!, v = p.v;
  if (!hasRoof(p)) return;
  const sgn = hash(B.spec.seed, idx, 5) < 0.5 ? -1 : 1, s = v.shape;
  const hx = s.kind === "rect" ? s.w / 2 : 3, hz = s.kind === "rect" ? s.d / 2 : 3;
  const ridgeX = v.roof.ridge === "long" ? hx >= hz : hx < hz;
  const flat = v.roof.type === "flat" || v.roof.type === "crenellated";
  const target: V2 = flat ? [sgn * (hx - 1.5), (hz - 1.5)] : ridgeX ? [sgn * (hx - 2.5), 0] : [0, sgn * (hz - 2.5)];
  const wp = p.toWorld(target);
  let best: [number, number] | undefined, bd = Infinity;
  for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
    const x = Math.floor(wp[0]) + dx, z = Math.floor(wp[1]) + dz;
    if (!p.in(p.floors - 1, x, z) || isRing(B, p.top, x, z)) continue;
    const d = (x + 0.5 - wp[0]) ** 2 + (z + 0.5 - wp[1]) ** 2;
    if (d < bd) { bd = d; best = [x, z]; }
  }
  if (!best) return;
  const [x, z] = best, top = topOf(B, x, z, p.top + 1), end = Math.max(top, p.top + 1) + 2;
  for (let y = p.top; y <= end; y++) B.buf.set(x, y, z, `minecraft:${pal.base.full}`, false, false);
  const cap = pal.base.wall ? `minecraft:${pal.base.wall}` : slab(pal.base.slab, "bottom");
  B.buf.set(x, end + 1, z, cap, false, false);
  for (const fc of FACINGS) {
    const [dx, dz] = FACING_STEP[fc];
    if (hash(B.spec.seed, idx, x + dx, z + dz) < 0.5) B.buf.set(x + dx, end, z + dz, stair(pal.base.stairs, opposite(fc), "top"), true, false);
  }
}

function dormer(B: Build, f: Feature, idx: number) {
  const p = partOf(B, f), pal = B.pals[p.i]!, buf = B.buf;
  if (!["gable", "hip", "half_hip", "mansard", "gambrel"].includes(p.v.roof.type)) return;
  const want = f.count ?? 1, side = f.side ?? (hash(B.spec.seed, idx, 9) < 0.5 ? "front" : "back");
  const fr = new Frame(B, p, side, false);
  const placed: [number, number][] = [];
  const offsets = want === 1 ? [0] : want === 2 ? [-2.5, 2.5] : [-3.5, 0, 3.5];
  for (const a of offsets) {
    let hit: { x: number; z: number; y: number; up: Facing } | undefined;
    for (let n = fr.n0 > 0 ? -fr.n0 : 0; n <= 0 && !hit; n += 0.5) {
      const [x, z] = fr.cell(a, n);
      if (!B.inGrid(x, z)) continue;
      const t = B.roofTop[B.cell(x, z)]!;
      if (t === NO_ROOF || t < p.top + 3) continue;
      const st = buf.get(x, t, z).match(/_stairs\[facing=(\w+)/);
      if (!st) continue;
      const up = st[1] as Facing, tt = turnRight(up);
      const ok = [-1, 1].every(s => buf.get(x + FACING_STEP[tt][0] * s, t, z + FACING_STEP[tt][1] * s).includes(`facing=${up}`));
      if (ok) hit = { x, z, y: t, up };
    }
    if (!hit || placed.some(q => Math.abs(q[0] - hit!.x) + Math.abs(q[1] - hit!.z) < 4)) continue;
    placed.push([hit.x, hit.z]);
    const { x, z, y, up } = hit, tt = turnRight(up), [ux, uz] = FACING_STEP[up], [tx, tz] = FACING_STEP[tt];
    for (const s of [-1, 0, 1]) {
      const cx = x + tx * s, cz = z + tz * s;
      buf.set(cx, y + 1, cz, s === 0 ? `minecraft:${pal.glass}` : `minecraft:${pal.timber.planks}`, false, false);
      buf.set(cx, y + 2, cz, stair(pal.roof.stairs, up, "bottom"), false, false);
      buf.set(cx + ux, y + 2, cz + uz, stair(pal.roof.stairs, up, "bottom"), true, false);
    }
    buf.set(x + tx * 2, y + 1, z + tz * 2, stair(pal.roof.stairs, tt === "north" ? "south" : "north", "bottom"), true, false);
    for (const s of [-2, 2]) buf.set(x + tx * s, y, z + tz * s, stair(pal.roof.stairs, up, "bottom"), true, false);
  }
}

function porch(B: Build, f: Feature, idx: number) {
  const p = partOf(B, f), pal = B.pals[p.i]!, side = sideOf(B, p, f), fr = new Frame(B, p, side);
  const w = (f.size ?? (3 + 2 * Math.floor(hash(B.spec.seed, idx, 3) * 2))), d = 2 + Math.floor(hash(B.spec.seed, idx, 4) * 2);
  const cells = fr.region(-w / 2, w / 2, 0.01, d).filter(c => freeColumn(B, c.x, c.z));
  if (cells.length < w * d * 0.7) return;
  const y = p.y0, wood = `minecraft:${pal.timber.planks}`, stone = pal.dark;
  for (const c of cells) {
    put(B, c.x, y, c.z, stone ? `minecraft:${pal.base.full}` : wood, false);
    pillar(B, c.x, c.z, y - 1, `minecraft:${pal.base.full}`);
  }
  const outer = cells.filter(c => c.n >= d - 1);
  const posts = outer.filter(c => c.a < -w / 2 + 1 || c.a >= w / 2 - 1);
  for (const c of posts) {
    for (let h = 1; h <= 3; h++) put(B, c.x, y + h, c.z, h === 3 || pal.dark ? log(pal.timber.stripped, "y") : `minecraft:${pal.timber.fence}`, false);
  }
  for (const c of cells) {
    const edge = c.n >= d - 1 || c.a < -w / 2 + 1 || c.a >= w / 2 - 1;
    put(B, c.x, y + 4, c.z, edge ? slab(pal.eave.slab, "bottom") : stair(pal.eave.stairs, fr.facing === "north" ? "south" : "north", "bottom"), false);
  }
  const mid = cells.find(c => Math.abs(c.a) < 0.6 && c.n >= d - 1.6);
  if (mid) put(B, mid.x, y + 3, mid.z, `minecraft:${pal.lamp}[hanging=true]`);
}

function balcony(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, side = f.side ?? "front", fr = new Frame(B, p, side, false);
  if (p.floors < 2) return;
  const y = p.y0 + p.fh, cells = fr.region(-2, 2, 0.01, 2).filter(c => freeColumn(B, c.x, c.z));
  if (cells.length < 5) return;
  for (const c of cells) {
    put(B, c.x, y, c.z, slab(pal.timber.slab, "bottom"), false);
    if (c.n >= 1 || c.a < -1 || c.a >= 1) put(B, c.x, y + 1, c.z, `minecraft:${pal.timber.fence}`, false);
  }
  for (const c of cells.filter(c => c.n >= 1 && (c.a < -1 || c.a >= 1))) pillar(B, c.x, c.z, y - 1, `minecraft:${pal.timber.fence}`);
  const [wx, wz] = fr.cell(0, -0.5);
  for (const h of [1, 2]) B.buf.clear(wx, y + h, wz);
}
function buttresses(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, g = B.grid, buf = B.buf, H = Math.max(3, p.fh * Math.min(p.floors, 2) - 1);
  const placed: [number, number][] = [];
  const want = f.side;
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!p.in(0, x, z) || !isRing(B, p.y0 + 1, x, z)) continue;
    const info = p.edge(0, x, z);
    if ((want && info.side !== want) || info.corner < 1.6 || Math.abs(info.nx) * Math.abs(info.nz) > 0.01) continue;
    const fc = facingOfVec(info.nx, info.nz), [dx, dz] = FACING_STEP[fc];
    const ox = x + dx, oz = z + dz;
    if (B.occ(p.y0 + 1, ox, oz)) continue;
    const m = Math.abs(info.u) % 4;
    if (m > 0.55 && m < 3.45 || Math.abs(info.u) > info.len / 2 - 1.9) continue;
    if (placed.some(q => Math.abs(q[0] - x) + Math.abs(q[1] - z) < 4) || B.reserved.has(((x + 100000) * 200003) + (z + 100000))) continue;
    if (!freeColumn(B, ox, oz) || !freeColumn(B, ox + dx, oz + dz)) continue;
    placed.push([x, z]);
    const hh = Math.min(H, p.top - p.y0 - 1);
    for (let h = 1; h < hh; h++) buf.set(ox, p.y0 + h, oz, `minecraft:${pal.base.full}`, true, false);
    buf.set(ox, p.y0 + hh, oz, stair(pal.base.stairs, fc === "north" ? "south" : fc === "south" ? "north" : fc === "east" ? "west" : "east", "bottom"), true, false);
    for (let h = 1; h < Math.ceil(hh / 2); h++) buf.set(ox + dx, p.y0 + h, oz + dz, `minecraft:${pal.base.full}`, true, false);
    buf.set(ox + dx, p.y0 + Math.ceil(hh / 2), oz + dz, stair(pal.base.stairs, opposite(fc), "bottom"), true, false);
    pillar(B, ox, oz, p.y0 - 1, `minecraft:${pal.base.full}`);
    pillar(B, ox + dx, oz + dz, p.y0 - 1, `minecraft:${pal.base.full}`);
  }
}

function awning(B: Build, f: Feature, idx: number) {
  const p = partOf(B, f), pal = B.pals[p.i]!, side = sideOf(B, p, f), fr = new Frame(B, p, side);
  const w = f.size ?? 5, cells = fr.region(-w / 2, w / 2, 0.01, 2).filter(c => freeColumn(B, c.x, c.z));
  if (cells.length < w) return;
  const wool = `minecraft:${pal.tint}_wool`, y = p.y0 + 3;
  cells.forEach(c => put(B, c.x, y, c.z, Math.floor(c.a + 100) % 2 === 0 ? wool : "minecraft:white_wool", false));
  for (const c of cells.filter(c => c.n >= 1 && (c.a < -w / 2 + 1 || c.a >= w / 2 - 1))) for (let h = 1; h <= 2; h++) put(B, c.x, p.y0 + h, c.z, `minecraft:${pal.timber.fence}`, false);
}

/** A spot of free columns in a w × d box, nearest to the wall of a volume. */
function spot(B: Build, w: number, d: number, seed: number, near: number, far: number): [number, number] | undefined {
  const g = B.grid, cands: { x: number; z: number; s: number }[] = [];
  for (let z = g.z0 + 1; z < g.z0 + g.d - d; z++) for (let x = g.x0 + 1; x < g.x0 + g.w - w; x++) {
    let ok = true;
    for (let j = 0; j < d && ok; j++) for (let i = 0; i < w && ok; i++) if (!freeColumn(B, x + i, z + j) || B.buf.has(x + i, B.ground(x + i, z + j) + 1, z + j)) ok = false;
    if (!ok) continue;
    let dist = Infinity;
    for (let j = -1; j <= d; j++) for (let i = -1; i <= w; i++) if (B.footprint(x + i, z + j)) dist = Math.min(dist, Math.max(Math.abs(i < 0 ? i : i >= w ? i - w + 1 : 0), Math.abs(j < 0 ? j : j >= d ? j - d + 1 : 0)));
    if (dist > far || dist < near) continue;
    cands.push({ x, z, s: hash(B.spec.seed, seed, x, z) });
  }
  cands.sort((a, b) => a.s - b.s);
  return cands[0] ? [cands[0].x, cands[0].z] : undefined;
}

function well(B: Build, idx: number) {
  const s = spot(B, 3, 3, 30 + idx, 2, 8);
  if (!s) return;
  const pal = B.pals[0]!, [x0, z0] = s, y = B.ground(x0 + 1, z0 + 1) + 1;
  for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
    const x = x0 + i, z = z0 + j;
    if (i === 1 && j === 1) { put(B, x, y, z, "minecraft:cauldron"); continue; }
    put(B, x, y, z, `minecraft:${pal.base.full}`, false);
    pillar(B, x, z, y - 1, `minecraft:${pal.base.full}`);
  }
  for (const [px, pz] of [[x0, z0 + 1], [x0 + 2, z0 + 1]] as const) for (let h = 1; h <= 3; h++) put(B, px, y + h, pz, `minecraft:${pal.timber.fence}`, false);
  for (let j = 0; j < 3; j++) { put(B, x0, y + 4, z0 + j, slab(pal.timber.slab, "bottom")); put(B, x0 + 1, y + 4, z0 + j, `minecraft:${pal.timber.planks}`); put(B, x0 + 2, y + 4, z0 + j, slab(pal.timber.slab, "bottom")); }
  put(B, x0 + 1, y + 3, z0 + 1, "minecraft:chain[axis=y]");
  put(B, x0 + 1, y + 2, z0 + 1, `minecraft:${pal.lamp}[hanging=true]`);
}

function cart(B: Build, idx: number) {
  const s = spot(B, 2, 3, 40 + idx, 1, 7);
  if (!s) return;
  const pal = B.pals[0]!, [x0, z0] = s, y = B.ground(x0, z0) + 1;
  for (let j = 0; j < 2; j++) {
    put(B, x0, y, z0 + j, `minecraft:${pal.timber.planks}`, false);
    put(B, x0 + 1, y, z0 + j, slab(pal.timber.slab, "bottom"), false);
    put(B, x0, y + 1, z0 + j, hash(B.spec.seed, idx, j) < 0.6 ? "minecraft:hay_block[axis=y]" : `minecraft:${pal.timber.fence}`);
  }
  put(B, x0 - 1, y, z0, trapdoor(pal.timber.trapdoor, "west", true), false);
  put(B, x0 + 2, y, z0, trapdoor(pal.timber.trapdoor, "east", true), false);
  put(B, x0, y, z0 + 2, `minecraft:${pal.timber.fence}`, false);
  put(B, x0 + 1, y, z0 + 2, `minecraft:${pal.timber.fence}`, false);
}

function crates(B: Build, f: Feature, idx: number, hayOnly = false) {
  const n = f.count ?? 3, pal = B.pals[0]!;
  const s = spot(B, 2, 2, 50 + idx, 0, 3);
  if (!s) return;
  const [x0, z0] = s;
  for (let k = 0; k < n; k++) {
    const x = x0 + (k % 2), z = z0 + Math.floor(k / 2) % 2, y = B.ground(x, z) + 1, r = hash(B.spec.seed, idx, k);
    put(B, x, y, z, hayOnly ? "minecraft:hay_block[axis=y]" : `minecraft:${r < 0.7 ? pal.timber.planks : pal.timber.log}`.replace(/_log$/, "_log[axis=y]"), false);
    if (r < 0.4) put(B, x, y + 1, z, hayOnly ? "minecraft:hay_block[axis=y]" : r < 0.2 ? "minecraft:pumpkin" : "minecraft:melon", false);
  }
}

function flowerBoxes(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, buf = B.buf;
  let n = 0;
  for (const w of B.windows) {
    if (w.p !== p || (f.side && p.edge(p.storeyAt(w.y), w.x, w.z).side !== f.side)) continue;
    if (w.y !== p.y0 + p.storeyAt(w.y) * p.fh + w.lo || hash(B.spec.seed, w.x, w.z, 61) < 0.4) continue;
    const [dx, dz] = FACING_STEP[w.f], x = w.x + dx, z = w.z + dz;
    if (w.y <= p.y0 + 1 ? !freeColumn(B, x, z) : B.occ(w.y, x, z)) continue;
    if (buf.has(x, w.y, z) || buf.has(x, w.y - 1, z)) continue;
    buf.set(x, w.y - 1, z, slab(pal.timber.slab, "top"), true, true);
    buf.set(x, w.y, z, `minecraft:${["potted_azure_bluet", "potted_cornflower", "potted_fern", "potted_oxeye_daisy", "potted_red_tulip"][Math.floor(hash(B.spec.seed, w.x, w.z, 62) * 5)]}`, true, true);
    if (++n >= 8) break;
  }
}
function weathervane(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!;
  const c = p.toWorld([0, 0]), x = Math.floor(c[0]), z = Math.floor(c[1]);
  const t = topOf(B, x, z, p.top + 1);
  for (let h = 1; h <= 2; h++) B.buf.set(x, t + h, z, `minecraft:${pal.timber.fence}`, true, true);
  B.buf.set(x, t + 3, z, "minecraft:end_rod[facing=up]", true, true);
}

function gargoyles(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, g = B.grid, y = p.top - 1;
  let n = 0;
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!p.in(p.floors - 1, x, z) || !isRing(B, y, x, z)) continue;
    const info = p.edge(p.floors - 1, x, z);
    if (info.corner > 1.2 || Math.abs(info.nx) * Math.abs(info.nz) > 0.01) continue;
    const fc = facingOfVec(info.nx, info.nz), [dx, dz] = FACING_STEP[fc];
    if (B.occ(y, x + dx, z + dz)) continue;
    B.buf.set(x + dx, y, z + dz, stair(pal.base.stairs, opposite(fc), "top"), true, false);
    if (++n >= 6) return;
  }
}

function colonnade(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, side = sideOf(B, p, f), fr = new Frame(B, p, side);
  const w = f.size ?? Math.min(9, Math.max(5, Math.round(fr.n0 * 1.6))), h = Math.max(3, p.fh - 1), y = p.y0;
  const cells = fr.region(-w / 2, w / 2, 0.01, 3).filter(c => freeColumn(B, c.x, c.z));
  if (cells.length < w * 2) return;
  for (const c of cells) {
    put(B, c.x, y, c.z, `minecraft:${pal.trim.full}`, false);
    pillar(B, c.x, c.z, y - 1, `minecraft:${pal.base.full}`);
    put(B, c.x, y + h + 1, c.z, c.n >= 2 ? `minecraft:${pal.trim.full}` : slab(pal.trim.slab, "bottom"), false);
  }
  const cols = cells.filter(c => c.n >= 2 && Math.abs(((c.a + 100) % 2)) < 0.6 + 0.5 * Math.abs(p.sn * p.cs));
  const used = new Set<number>();
  for (const c of cols) {
    const key = Math.round(c.a * 0.5);
    if (used.has(key)) continue;
    used.add(key);
    for (let k = 1; k <= h; k++) put(B, c.x, y + k, c.z, k === 1 || k === h ? stair(pal.trim.stairs, fr.facing, k === h ? "top" : "bottom") : `minecraft:${pal.trim.full}`, false);
  }
}

function hoist(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, side = f.side ?? "front", fr = new Frame(B, p, side, false);
  const [wx, wz] = fr.cell(0, -0.5);
  const y = Math.min(topOf(B, wx, wz, p.top) - 1, p.top + 4), len = 3;
  const axisX = fr.facing === "east" || fr.facing === "west";
  const [dx, dz] = FACING_STEP[fr.facing];
  for (let k = 1; k <= len; k++) {
    const x = wx + dx * k, z = wz + dz * k;
    if (!freeColumn(B, x, z) && B.footprint(x, z)) return;
    B.buf.set(x, y, z, log(pal.timber.log, axisX ? "x" : "z"), true, false);
  }
  B.buf.set(wx + dx, y - 1, wz + dz, stair(pal.timber.stairs, fr.facing === "north" ? "south" : fr.facing === "south" ? "north" : fr.facing === "east" ? "west" : "east", "top"), true, false);
  const ex = wx + dx * len, ez = wz + dz * len;
  for (let k = 1; k <= 3; k++) B.buf.set(ex, y - k, ez, "minecraft:chain[axis=y]", true, true);
  B.buf.set(ex, y - 4, ez, hash(B.spec.seed, 77) < 0.5 ? "minecraft:hay_block[axis=y]" : `minecraft:${pal.timber.planks}`, true, true);
}

function tank(B: Build, idx: number) {
  const pal = B.pals[0]!, s = spot(B, 5, 5, 70 + idx, 1, 6);
  if (!s) return;
  const cx = s[0] + 2, cz = s[1] + 2, y0 = B.ground(cx, cz) + 1, H = 6;
  for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
    const r = Math.hypot(i, j);
    if (r > 2.4) continue;
    const x = cx + i, z = cz + j, ring = r > 1.4;
    for (let h = 0; h < H; h++) {
      if (ring) put(B, x, y0 + h, z, `minecraft:${h % 3 === 0 ? pal.trim.full : pal.roof.full}`, false);
      else if (h === 0 || h === H - 1) put(B, x, y0 + h, z, `minecraft:${pal.roof.full}`, false);
    }
    pillar(B, x, z, y0 - 1, `minecraft:${pal.base.full}`);
  }
  for (let h = 1; h < H; h++) put(B, cx + 3, y0 + h, cz, "minecraft:iron_bars", false);
  put(B, cx, y0 + H, cz, slab(pal.roof.slab, "bottom"), false);
}
function pergola(B: Build, idx: number) {
  const s = spot(B, 3, 4, 80 + idx, 1, 6);
  if (!s) return;
  const pal = B.pals[0]!, [x0, z0] = s;
  for (let j = 0; j < 4; j++) for (const i of [0, 2]) {
    const x = x0 + i, z = z0 + j, y = B.ground(x, z) + 1;
    if (j % 3 === 0) for (let h = 0; h < 3; h++) put(B, x, y + h, z, h === 2 ? log(pal.timber.log, "z") : `minecraft:${pal.timber.fence}`, false);
  }
  const y = B.ground(x0, z0) + 3;
  for (let j = 0; j < 4; j++) {
    put(B, x0, y, z0 + j, log(pal.timber.log, "z"), false);
    put(B, x0 + 2, y, z0 + j, log(pal.timber.log, "z"), false);
    put(B, x0 + 1, y, z0 + j, j % 2 === 0 ? slab(pal.timber.slab, "top") : leaves(pal.timber.log.replace(/_log$|_stem$/, "") === "dark_oak" ? "dark_oak" : "oak"), false);
  }
}

/** Connect two frame cells with 6-connected blocks, whatever the yaw. */
function link(B: Build, a: [number, number], b: [number, number], y: number, state: string) {
  if (a[0] !== b[0] && a[1] !== b[1]) B.buf.set(b[0], y, a[1], state, true, false);
  B.buf.set(b[0], y, b[1], state, true, false);
}

function sails(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, side = f.side ?? "front", fr = new Frame(B, p, side, false);
  const hubY = p.y0 + Math.max(4, Math.floor(p.floors * p.fh * 0.75)), L = f.size ?? Math.max(5, Math.min(9, Math.round(p.floors * p.fh * 0.7)));
  const axis = fr.facing === "east" || fr.facing === "west" ? "x" : "z";
  const hub = fr.cell(0, 1.0), out = fr.cell(0, 2.0);
  if (!freeColumn(B, hub[0], hub[1]) || !freeColumn(B, out[0], out[1])) return;
  B.buf.set(hub[0], hubY, hub[1], log(pal.timber.log, axis), true, false);
  B.buf.set(out[0], hubY, out[1], log(pal.timber.log, axis), true, false);
  const blade = `minecraft:${pal.tint}_wool`, spar = `minecraft:${pal.timber.fence}`;
  for (const [da, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    let prev = out;
    for (let t = 1; t <= L; t++) {
      const c = fr.cell(da * t, 2.0), y = hubY + dy * t;
      link(B, prev, c, y, spar);
      prev = c;
      if (t < 2) continue;
      if (dy === 0) for (const s of [-1, 1]) B.buf.set(c[0], y + s, c[1], blade, true, false);
      else for (const s of [-1, 1]) link(B, c, fr.cell(s, 2.0), y, blade);
    }
  }
}
function wheel(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, side = f.side ?? "left", fr = new Frame(B, p, side, false);
  const R = f.size ?? 3, [gx, gz] = fr.cell(0, 1), cy = Math.max(B.ground(gx, gz) + R, p.y0 + R);
  const axis = fr.facing === "east" || fr.facing === "west" ? "z" : "x", along = axis === "z" ? "x" : "z";
  const at = (n: number, y: number, state: string) => {
    const [x, z] = fr.cell(0, n);
    if (!B.footprint(x, z) && B.inGrid(x, z)) B.buf.set(x, y, z, state, true, false);
  };
  for (let k = 0; k < 32; k++) {
    const t = k / 32 * Math.PI * 2;
    at(1.5 + R + Math.cos(t) * R, Math.round(cy + Math.sin(t) * R), `minecraft:${pal.timber.planks}`);
  }
  for (let k = 0; k < 8; k++) {
    const t = k / 8 * Math.PI * 2;
    for (let r = 1; r < R; r++) at(1.5 + R + Math.cos(t) * r, Math.round(cy + Math.sin(t) * r), `minecraft:${pal.timber.fence}`);
  }
  at(1.5 + R, cy, log(pal.timber.log, axis));
  for (let n = 0.5; n < 1.5 + R; n++) at(n, cy, log(pal.timber.log, along));
}
function torii(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, fr = new Frame(B, p, sideOf(B, p, f));
  const n = f.size ?? 6, w = 4;
  for (const a of [-w / 2, w / 2 - 1]) {
    const [x, z] = fr.cell(a + 0.5, n);
    if (!freeColumn(B, x, z)) return;
    for (let h = 1; h <= 5; h++) put(B, x, B.ground(x, z) + h, z, log(pal.timber.log, "y"), false);
  }
  const axis = fr.facing === "east" || fr.facing === "west" ? "z" : "x";
  for (let a = -w / 2 - 1; a <= w / 2 + 1; a++) {
    const [x, z] = fr.cell(a + 0.5, n), y = B.ground(x, z) + 5;
    if (!B.inGrid(x, z) || B.footprint(x, z)) continue;
    put(B, x, y + 1, z, Math.abs(a + 0.5) > w / 2 ? slab(pal.timber.slab, "bottom") : log(pal.timber.log, axis), false);
    if (Math.abs(a + 0.5) <= w / 2) put(B, x, y - 1, z, `minecraft:${pal.timber.planks}`, false);
  }
}

function cupola(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, c = p.toWorld([0, 0]), cx = Math.floor(c[0]), cz = Math.floor(c[1]);
  const base = topOf(B, cx, cz, p.top + 1) + 1, bell = f.type === "bell";
  if (base > p.top + 28) return;
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) for (let h = 0; h < 3; h++) B.buf.set(cx + dx, base + h, cz + dz, h === 2 ? log(pal.timber.log, "y") : `minecraft:${pal.timber.fence}`, true, false);
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const e = Math.abs(i) === 1 || Math.abs(j) === 1;
    B.buf.set(cx + i, base + 3, cz + j, e ? stair(pal.roof.stairs, Math.abs(i) >= Math.abs(j) ? (i > 0 ? "west" : "east") : j > 0 ? "north" : "south", "bottom") : `minecraft:${pal.roof.full}`, true, false);
  }
  B.buf.set(cx, base + 4, cz, slab(pal.roof.slab, "bottom"), true, false);
  B.buf.set(cx, base + 2, cz, bell ? "minecraft:chain[axis=y]" : `minecraft:${pal.lamp}[hanging=true]`, true, true);
  B.buf.set(cx, base + 1, cz, bell ? `minecraft:${pal.lamp}[hanging=true]` : "minecraft:air", true, true);
}

function stackFeature(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, side = f.side ?? "back", fr = new Frame(B, p, side, false);
  const cells = fr.region(-1, 1, 0.01, 2).filter(c => freeColumn(B, c.x, c.z));
  if (cells.length < 4) return;
  const top = p.top + (f.size ?? 6);
  for (const c of cells) {
    for (let y = B.ground(c.x, c.z) + 1; y <= top; y++) B.buf.set(c.x, y, c.z, y > top - 2 ? `minecraft:${pal.trim.full}` : `minecraft:${y % 5 === 0 ? pal.trim.full : pal.base.full}`, true, false);
  }
}

function arch(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, fr = new Frame(B, p, sideOf(B, p, f)), n = f.size ?? 5;
  const left = fr.cell(-1.5, n), right = fr.cell(1.5, n);
  if (!freeColumn(B, left[0], left[1]) || !freeColumn(B, right[0], right[1])) return;
  for (const [x, z] of [left, right]) for (let h = 1; h <= 4; h++) put(B, x, B.ground(x, z) + h, z, `minecraft:${h === 1 ? pal.base.full : pal.trim.full}`, false);
  const y = B.ground(left[0], left[1]) + 5;
  for (let a = -2; a <= 2; a++) {
    const [x, z] = fr.cell(a, n);
    put(B, x, y, z, Math.abs(a) === 2 ? slab(pal.trim.slab, "bottom") : `minecraft:${pal.trim.full}`, false);
  }
  const [mx, mz] = fr.cell(0, n);
  put(B, mx, y - 1, mz, `minecraft:${pal.lamp}[hanging=true]`);
}

function stilts(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, g = B.grid;
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!p.in(0, x, z) || !isRing(B, p.y0, x, z) || (x + z) % 2 !== 0) continue;
    for (let y = p.y0 - 1; y > B.natural(x, z) && y > p.y0 - 24; y--) { if (B.buf.has(x, y, z)) break; B.buf.set(x, y, z, log("spruce_log", "y"), true, false); }
  }
}

function banners(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, y = p.y0 + Math.min(p.fh - 1, 3), buf = B.buf;
  const dp = B.doors.find(d => d.p === p);
  if (!dp) return;
  const [tx, tz] = FACING_STEP[turnRight(dp.f)], [sx, sz] = FACING_STEP[dp.f];
  const first = dp.cells[0]!, last = dp.cells[dp.cells.length - 1]!;
  for (const [c, s] of [[first, -2], [last, 2]] as const) {
    const x = c[0] + tx * s + sx, z = c[1] + tz * s + sz, wx = c[0] + tx * s, wz = c[1] + tz * s;
    if (buf.solid(wx, y, wz) && !B.occ(y, x, z) && !buf.has(x, y, z)) buf.set(x, y, z, wallBanner(pal.tint, dp.f), true, true);
  }
}

function lampPost(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, fr = new Frame(B, p, sideOf(B, p, f));
  for (const a of [-2.5, 2.5]) {
    const [x, z] = fr.cell(a, 1.5);
    if (!freeColumn(B, x, z)) continue;
    const y = B.ground(x, z) + 1;
    put(B, x, y, z, `minecraft:${pal.base.full}`, false);
    for (let h = 1; h <= 2; h++) put(B, x, y + h, z, `minecraft:${pal.timber.fence}`, false);
    put(B, x, y + 3, z, `minecraft:${pal.lamp}[hanging=false]`);
  }
}

function chainLamp(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, dp = B.doors.find(d => d.p === p);
  if (!dp) return;
  const [tx, tz] = FACING_STEP[turnRight(dp.f)], [sx, sz] = FACING_STEP[dp.f], y = p.y0 + 3;
  for (const [c, s] of [[dp.cells[0]!, -1], [dp.cells[dp.cells.length - 1]!, 1]] as const) {
    const wx = c[0] + tx * s, wz = c[1] + tz * s, x = wx + sx, z = wz + sz;
    if (!B.buf.solid(wx, y, wz) || B.occ(y, x, z)) continue;
    B.buf.set(x, y, z, `minecraft:${pal.timber.fence}`, true, true);
    B.buf.set(x, y - 1, z, `minecraft:${pal.lamp}[hanging=true]`, true, true);
  }
}

function sign(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, dp = B.doors.find(d => d.p === p);
  if (!dp) return;
  const [sx, sz] = FACING_STEP[dp.f], c = dp.cells[Math.floor(dp.cells.length / 2)]!, y = p.y0 + 3;
  const x = c[0] + sx, z = c[1] + sz;
  if (!B.occ(y, c[0], c[1]) || B.occ(y, x, z)) return;
  B.buf.set(x, y, z, wallBanner(pal.tint, dp.f), true, true);
}

function outerStairs(B: Build, f: Feature) {
  const p = partOf(B, f), pal = B.pals[p.i]!, buf = B.buf, side = f.side ?? "left", fr = new Frame(B, p, side, false);
  if (p.floors < 2 || Math.abs(Math.round(Math.atan2(p.sn, p.cs) / (Math.PI / 2)) * (Math.PI / 2) - Math.atan2(p.sn, p.cs)) > 0.04) return;
  const run = Math.min(p.fh, 5), up = p.y0 + p.fh, dir = turnRight(fr.facing), [dx, dz] = FACING_STEP[dir];
  const start = fr.cell(-run / 2, 1.0), cells: [number, number][] = [];
  for (let k = 0; k <= run; k++) cells.push([start[0] + dx * k, start[1] + dz * k]);
  if (!cells.every(c => freeColumn(B, c[0], c[1]))) return;
  cells.forEach((c, k) => {
    const y = p.y0 + 1 + k;
    if (k < run) buf.set(c[0], y, c[1], stair(pal.timber.stairs, dir, "bottom"), true, true);
    else buf.set(c[0], up, c[1], slab(pal.timber.slab, "bottom"), true, true);
    for (let h = y - 1; h > B.ground(c[0], c[1]); h--) buf.set(c[0], h, c[1], `minecraft:${pal.timber.planks}`, true, false);
  });
  const [lx, lz] = cells[run]!, [wx, wz] = [lx - FACING_STEP[fr.facing][0], lz - FACING_STEP[fr.facing][1]];
  if (buf.solid(wx, up + 1, wz) && buf.solid(wx, up + 2, wz)) {
    const [lo, hi] = door(pal.timber.door, fr.facing, "left", false);
    buf.set(wx, up + 1, wz, lo);
    buf.set(wx, up + 2, wz, hi);
    buf.set(lx, up + 1, lz, `minecraft:${pal.timber.fence}`, true, true);
  }
}

/** All feature builders by type; features of a type that does not suit the volume are skipped. */
export function buildFeatures(B: Build) {
  B.spec.features.forEach((f, idx) => {
    switch (f.type) {
      case "chimney": chimney(B, f, idx); break;
      case "dormer": dormer(B, f, idx); break;
      case "porch": porch(B, f, idx); break;
      case "balcony": balcony(B, f); break;
      case "buttresses": buttresses(B, f); break;
      case "awning": awning(B, f, idx); break;
      case "well": well(B, idx); break;
      case "cart": cart(B, idx); break;
      case "crates": crates(B, f, idx); break;
      case "hay": crates(B, f, idx, true); break;
      case "flower_boxes": flowerBoxes(B, f); break;
      case "weathervane": case "tower_cap": weathervane(B, f); break;
      case "gargoyles": gargoyles(B, f); break;
      case "colonnade": colonnade(B, f); break;
      case "hoist": hoist(B, f); break;
      case "tank": tank(B, idx); break;
      case "pergola": pergola(B, idx); break;
      case "sails": sails(B, f); break;
      case "wheel": wheel(B, f); break;
      case "torii": torii(B, f); break;
      case "cupola": case "bell": cupola(B, f); break;
      case "stack": stackFeature(B, f); break;
      case "arch": arch(B, f); break;
      case "stilts": stilts(B, f); break;
      case "banner": banners(B, f); break;
      case "lantern_post": lampPost(B, f); break;
      case "chain_lamp": chainLamp(B, f); break;
      case "sign": sign(B, f); break;
      case "stairs": outerStairs(B, f); break;
    }
  });
}
