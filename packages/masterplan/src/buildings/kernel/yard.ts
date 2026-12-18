import { Rng, hash } from "../../rng.js";
import { mixAt } from "../../materials.js";
import { fbm } from "../../noise.js";
import { FACING_STEP, type Facing, crop, farmland, gate, leaves, opposite, slab, turnRight } from "../../prims.js";
import { plantTree } from "../../fabric/index.js";
import type { Build } from "./build.js";
import { facingOfVec } from "./model.js";
import { freeColumn } from "./features.js";

const FLOWERS = ["poppy", "dandelion", "cornflower", "oxeye_daisy", "azure_bluet", "allium", "red_tulip", "white_tulip", "orange_tulip", "pink_tulip"];
const CROP_NAMES = ["wheat", "carrots", "potatoes", "beetroots"];
const CROP_AGE: Record<string, number> = { wheat: 7, carrots: 7, potatoes: 7, beetroots: 3 };

interface YardMap {
  B: Build;
  /** Chebyshev distance to the footprint, 99 where unknown. */
  dist: Uint8Array;
  free: Uint8Array;
  at(x: number, z: number): number;
  isFree(x: number, z: number): boolean;
}

function yardMap(B: Build, reach: number): YardMap {
  const g = B.grid, n = g.w * g.d, dist = new Uint8Array(n).fill(99), free = new Uint8Array(n);
  const q: number[] = [];
  for (let i = 0; i < n; i++) {
    const x = g.x0 + (i % g.w), z = g.z0 + Math.floor(i / g.w);
    if (B.footprint(x, z)) { dist[i] = 0; q.push(i); }
    else if (freeColumn(B, x, z)) free[i] = 1;
  }
  for (let h = 0; h < q.length; h++) {
    const i = q[h]!, d = dist[i]!;
    if (d >= reach) continue;
    const x = i % g.w, z = Math.floor(i / g.w);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= g.w || nz >= g.d) continue;
      const j = nz * g.w + nx;
      if (dist[j]! > d + 1) { dist[j] = d + 1; q.push(j); }
    }
  }
  const idx = (x: number, z: number) => (z - g.z0) * g.w + (x - g.x0);
  return {
    B, dist, free,
    at: (x, z) => B.inGrid(x, z) ? dist[idx(x, z)]! : 99,
    isFree: (x, z) => B.inGrid(x, z) && free[idx(x, z)] === 1
  };
}

const put = (B: Build, x: number, y: number, z: number, state: string, detail = true) => B.buf.set(x, y, z, state, true, detail);
const soil = (B: Build, x: number, z: number) => /^minecraft:(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|moss_block)/.test(B.ctx.w.get(x, B.ground(x, z), z) ?? "minecraft:grass_block");

function doorWay(B: Build): { f: Facing; cells: [number, number][] } {
  const d = B.doors[0];
  if (d) return { f: d.f, cells: d.cells };
  const p = B.parts[0]!;
  return { f: "south", cells: [[Math.floor(p.cx), Math.floor(p.cz)]] };
}

/** Cells of the path from the front door to the edge of the yard. */
function approach(B: Build, len: number): Set<number> {
  const { f, cells } = doorWay(B), out = new Set<number>();
  const [dx, dz] = FACING_STEP[f], c = cells[Math.floor(cells.length / 2)]!;
  for (let k = 1; k <= len; k++) {
    const x = c[0] + dx * k, z = c[1] + dz * k;
    out.add(B.cell(x, z));
  }
  return out;
}

function garden(B: Build, Y: YardMap, wide: boolean) {
  const g = B.grid, rng = B.rng("garden"), reach = wide ? 7 : 5;
  const path = approach(B, reach + 1), species = ["oak", "birch", "azalea"], leafKind = rng.pick(species);
  const f1 = rng.pick(FLOWERS), f2 = rng.pick(FLOWERS), f3 = rng.pick(FLOWERS);
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    const d = Y.at(x, z);
    if (d < 1 || d > reach || !Y.isFree(x, z)) continue;
    const gy = B.ground(x, z), c = B.cell(x, z);
    if (path.has(c)) { if (soil(B, x, z)) put(B, x, gy, z, mixAt([{ block: "dirt_path", w: 3 }, { block: "gravel", w: 1 }, { block: "coarse_dirt", w: 1 }], hash(B.spec.seed, x, z, 1)).replace(/^/, "minecraft:"), false); continue; }
    if (d === 1 && hash(B.spec.seed, x, z, 7) < 0.35) { if (!B.buf.has(x, gy + 1, z)) put(B, x, gy + 1, z, leaves(leafKind)); continue; }
    const n = fbm(B.spec.seed + 11, x, z, 3.2, 2), r = hash(B.spec.seed, x, z, 3);
    if (n > 0.6 && r < 0.75) put(B, x, gy + 1, z, `minecraft:${r < 0.3 ? f1 : r < 0.55 ? f2 : f3}`);
    else if (n > 0.5 && r < 0.25) put(B, x, gy + 1, z, `minecraft:${r < 0.1 ? "fern" : "short_grass"}`);
    else if (n < 0.28 && r < 0.18 && d >= 3) put(B, x, gy + 1, z, leaves(leafKind));
  }
}

function paved(B: Build, Y: YardMap, reach: number, lamps: boolean) {
  const g = B.grid, mixes = B.kit.road.court, edge: [number, number][] = [];
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    const d = Y.at(x, z);
    if (d < 1 || d > reach || !Y.isFree(x, z)) continue;
    const jitter = hash(B.spec.seed, x, z, 4) < 0.15 ? 1 : 0;
    if (d > reach - jitter) continue;
    put(B, x, B.ground(x, z), z, `minecraft:${mixAt(mixes, hash(B.spec.seed, x, z, 5))}`, false);
    if (d === reach) edge.push([x, z]);
  }
  if (!lamps) return;
  const pal = B.pals[0]!;
  edge.filter(([x, z]) => (x * 7 + z * 13) % 9 === 0).slice(0, 4).forEach(([x, z]) => {
    const y = B.ground(x, z) + 1;
    put(B, x, y, z, `minecraft:${pal.base.full}`, false);
    put(B, x, y + 1, z, `minecraft:${pal.timber.fence}`, false);
    put(B, x, y + 2, z, `minecraft:${pal.lamp}[hanging=false]`);
  });
}

function fenced(B: Build, Y: YardMap, R: number, inner: "grass" | "hay" | "none") {
  const g = B.grid, pal = B.pals[0]!, fence = `minecraft:${pal.timber.fence}`;
  const { f, cells } = doorWay(B), [dx, dz] = FACING_STEP[f], mid = cells[Math.floor(cells.length / 2)]!;
  const gateCell = B.cell(mid[0] + dx * R, mid[1] + dz * R);
  const inside = (x: number, z: number) => Y.at(x, z) <= R;
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!inside(x, z) || B.footprint(x, z) || !Y.isFree(x, z)) continue;
    let rim = false;
    for (let j = -1; j <= 1 && !rim; j++) for (let i = -1; i <= 1; i++) if (!inside(x + i, z + j)) { rim = true; break; }
    const y = B.ground(x, z) + 1;
    if (rim) {
      const isGate = B.cell(x, z) === gateCell;
      put(B, x, y, z, isGate ? gate(`${pal.timber.fence}_gate`, f, false) : fence, false);
      continue;
    }
    if (inner === "none" || Y.at(x, z) < 2) continue;
    const r = hash(B.spec.seed, x, z, 8);
    if (inner === "grass") { if (r < 0.2) put(B, x, y, z, `minecraft:${r < 0.05 ? "fern" : "short_grass"}`); }
    else if (r < 0.06) put(B, x, y, z, "minecraft:hay_block[axis=y]", false);
    else if (r < 0.09) put(B, x, y, z, "minecraft:cauldron", false);
  }
}

function orchard(B: Build, Y: YardMap) {
  const g = B.grid, rng = new Rng(B.spec.seed ^ 0x0c4a), species = B.kit.trees, trees: [number, number][] = [];
  const step = 5 + (B.spec.seed & 1), ox = Math.floor(hash(B.spec.seed, 2) * step), oz = Math.floor(hash(B.spec.seed, 3) * step);
  for (let z = g.z0 + 2; z < g.z0 + g.d - 2; z++) for (let x = g.x0 + 2; x < g.x0 + g.w - 2; x++) {
    const jx = Math.floor((hash(B.spec.seed, x, z, 9) - 0.5) * 2), jz = Math.floor((hash(B.spec.seed, x, z, 10) - 0.5) * 2);
    if ((x - g.x0 + ox) % step !== 0 || (z - g.z0 + oz) % step !== 0) continue;
    const tx = x + jx, tz = z + jz, d = Y.at(tx, tz);
    if (d < 3 || d > 9 || !Y.isFree(tx, tz) || B.ground(tx, tz) < B.pad - 2 || B.ground(tx, tz) > B.pad + 3) continue;
    let ok = true;
    for (let j = -2; j <= 2 && ok; j++) for (let i = -2; i <= 2; i++) if (!Y.isFree(tx + i, tz + j) && Y.at(tx + i, tz + j) !== 0 && B.inGrid(tx + i, tz + j) && B.ctx.surface(tx + i, tz + j) !== "natural") { ok = false; break; }
    if (!ok || trees.some(t => Math.hypot(t[0] - tx, t[1] - tz) < 4.5)) continue;
    trees.push([tx, tz]);
  }
  for (const [x, z] of trees.slice(0, 7)) plantTree(B.ctx.w, species[Math.floor(rng.next() * species.length)]!, x, B.ground(x, z), z, new Rng(rng.next() * 4e9 | 0), 0.22 + rng.next() * 0.2);
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!Y.isFree(x, z) || Y.at(x, z) > 8 || B.buf.has(x, B.ground(x, z) + 1, z)) continue;
    const r = hash(B.spec.seed, x, z, 12);
    if (r < 0.1) put(B, x, B.ground(x, z) + 1, z, `minecraft:${r < 0.03 ? "fern" : "short_grass"}`);
  }
}

function stall(B: Build, x0: number, z0: number, f: Facing, k: number) {
  const pal = B.pals[0]!, tint = B.kit.awning, a = tint[k % tint.length]!, wool = `minecraft:${a}_wool`;
  const along = turnRight(f), [ax, az] = FACING_STEP[along], [fx, fz] = FACING_STEP[f];
  const y = B.ground(x0, z0) + 1;
  for (let i = -1; i <= 2; i++) for (let j = 0; j <= 1; j++) {
    const x = x0 + ax * i + fx * j, z = z0 + az * i + fz * j, post = (i === -1 || i === 2) && j === 1;
    if (post) for (let h = 0; h < 3; h++) put(B, x, y + h, z, `minecraft:${pal.timber.fence}`, false);
    put(B, x, y + 3, z, (i + 5) % 2 === 0 ? wool : "minecraft:white_wool", false);
  }
  for (let i = 0; i <= 1; i++) {
    const x = x0 + ax * i + fx * 1, z = z0 + az * i + fz * 1;
    put(B, x, y, z, `minecraft:${pal.timber.planks}`, false);
    const r = hash(B.spec.seed, x, z, 14 + k);
    put(B, x, y + 1, z, r < 0.3 ? "minecraft:melon" : r < 0.55 ? "minecraft:pumpkin" : r < 0.8 ? "minecraft:hay_block[axis=y]" : "minecraft:moss_block");
  }
  put(B, x0 + ax * 0, y, z0 + az * 0, `minecraft:${pal.timber.planks}`, false);
  put(B, x0 + ax * 1, y, z0 + az * 1, `minecraft:${pal.timber.log}[axis=y]`, false);
}

function market(B: Build, Y: YardMap) {
  const { f, cells } = doorWay(B), mid = cells[Math.floor(cells.length / 2)]!, [dx, dz] = FACING_STEP[f], [tx, tz] = FACING_STEP[turnRight(f)];
  const n = 2 + (hash(B.spec.seed, 41) < 0.5 ? 1 : 0), used: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const side = k % 2 === 0 ? -1 : 1, lane = Math.floor(k / 2);
    const base: [number, number] = [mid[0] + dx * (3 + lane * 4) + tx * side * 4, mid[1] + dz * (3 + lane * 4) + tz * side * 4];
    const face = opposite(f);
    let ok = true;
    for (let i = -2; i <= 3 && ok; i++) for (let j = -1; j <= 2; j++) {
      const x = base[0] + (side * tx) * 0 + tx * i + dx * j, z = base[1] + tz * i + dz * j;
      if (!Y.isFree(x, z) || used.some(u => Math.abs(u[0] - x) + Math.abs(u[1] - z) < 1)) { ok = false; break; }
    }
    if (!ok) continue;
    stall(B, base[0], base[1], face, k);
    used.push(base);
  }
  paved(B, Y, 2, false);
}

function graveyard(B: Build, Y: YardMap) {
  const g = B.grid, p = B.parts[0]!, step = 3;
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    const d = Y.at(x, z);
    if (d < 2 || d > 8 || !Y.isFree(x, z)) continue;
    const l = p.toLocal(x + 0.5, z + 0.5), i = Math.floor(l[0]), j = Math.floor(l[1]);
    const y = B.ground(x, z) + 1;
    if (i % step === 0 && j % step === 0 && hash(B.spec.seed, i, j, 21) < 0.7) {
      const n = hash(B.spec.seed, i, j, 22);
      put(B, x, y, z, `minecraft:${n < 0.5 ? "mossy_cobblestone_wall" : "stone_brick_wall"}`, false);
      put(B, x, y + 1, z, slab(n < 0.5 ? "mossy_stone_brick_slab" : "stone_brick_slab", "bottom"), false);
      const w = p.dirToWorld([0, 1]), face = FACING_STEP[facingOfVec(w[0], w[1])], fx = x + face[0], fz = z + face[1];
      if (Y.isFree(fx, fz) && soil(B, fx, fz)) put(B, fx, B.ground(fx, fz), fz, "minecraft:coarse_dirt", false);
    } else if (hash(B.spec.seed, x, z, 23) < 0.12) put(B, x, y, z, `minecraft:${hash(B.spec.seed, x, z, 24) < 0.3 ? "fern" : "short_grass"}`);
  }
}

function crops(B: Build, Y: YardMap) {
  const g = B.grid, p = B.parts[0]!, kinds = [0, 1].map(k => CROP_NAMES[Math.floor(hash(B.spec.seed, 31, k) * CROP_NAMES.length)]!);
  const keep = approach(B, 9);
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    const d = Y.at(x, z);
    if (d < 2 || d > 9 || !Y.isFree(x, z) || !soil(B, x, z) || keep.has(B.cell(x, z))) continue;
    const l = p.toLocal(x + 0.5, z + 0.5), row = Math.floor(l[0]), gy = B.ground(x, z);
    if (row % 4 === 0) { put(B, x, gy, z, "minecraft:dirt_path", false); continue; }
    const kind = kinds[Math.floor(row / 4) & 1]!;
    put(B, x, gy, z, farmland(7), false);
    put(B, x, gy + 1, z, crop(kind, CROP_AGE[kind]!));
  }
  const gy = (x: number, z: number) => B.ground(x, z) + 1;
  const { f, cells } = doorWay(B), c = cells[0]!, [dx, dz] = FACING_STEP[f];
  const sx = c[0] + dx * 3 + FACING_STEP[turnRight(f)][0] * 3, sz = c[1] + dz * 3 + FACING_STEP[turnRight(f)][1] * 3;
  if (Y.isFree(sx, sz)) {
    put(B, sx, gy(sx, sz), sz, `minecraft:${B.pals[0]!.timber.fence}`, false);
    put(B, sx, gy(sx, sz) + 1, sz, "minecraft:hay_block[axis=y]", false);
    put(B, sx, gy(sx, sz) + 2, sz, "minecraft:carved_pumpkin[facing=" + f + "]", false);
  }
}

/** Decorate the ground around the building according to the spec's yard kind, on free columns only. */
export function buildYard(B: Build) {
  const kind = B.spec.yard;
  if (kind === "none") return;
  const reach = kind === "orchard" || kind === "crops" || kind === "market" || kind === "graveyard" ? 10 : 8;
  const Y = yardMap(B, reach);
  switch (kind) {
    case "garden": garden(B, Y, hash(B.spec.seed, 51) < 0.5); break;
    case "court": paved(B, Y, 3, true); break;
    case "paved": paved(B, Y, 5, true); break;
    case "fenced": { const r = 4 + Math.floor(hash(B.spec.seed, 52) * 3); fenced(B, Y, r, "grass"); break; }
    case "stable": fenced(B, Y, 6, "hay"); break;
    case "orchard": orchard(B, Y); break;
    case "market": market(B, Y); break;
    case "graveyard": graveyard(B, Y); break;
    case "crops": crops(B, Y); break;
  }
}
