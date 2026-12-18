import { ALLOWED_MATERIALS } from "../../materials.js";
import { hash } from "../../rng.js";
import { fbm } from "../../noise.js";
import { FACINGS, FACING_STEP, type Facing, leaves, opposite, slab } from "../../prims.js";
import type { Build } from "./build.js";
import { NO_ROOF } from "./build.js";

const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v;

/** Break walls and roofs: ragged column heights, holes, lost furnishing and rubble. Runs before the support prune. */
export function ruinCollapse(B: Build) {
  const r = B.spec.ruin;
  if (r <= 0) return;
  const buf = B.buf, g = B.grid, seed = B.spec.seed, pad = B.pad;
  const wallCells: [number, number, number][] = [];
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!B.footprint(x, z) && B.roofTop[B.cell(x, z)] === NO_ROOF) continue;
    let top = pad;
    for (let y = buf.y1; y > pad; y--) if (buf.has(x, y, z)) { top = y; break; }
    const H = top - pad;
    if (H <= 0) continue;
    const n = fbm(seed + 5, x, z, 3.4, 3), n2 = fbm(seed + 9, x, z, 9, 2);
    const keep = clamp01(1.02 - 1.15 * r ** 1.2 + (n - 0.5) * (0.5 + r) + (n2 - 0.5) * 0.3);
    const cut = pad + Math.floor(H * keep);
    for (let y = top; y > cut; y--) buf.clear(x, y, z);
    if (cut > pad && buf.has(x, cut, z) && buf.solid(x, cut, z) && hash(seed, x, z, 61) < 0.45) buf.set(x, cut, z, slab(hash(seed, x, z, 62) < 0.5 ? "mossy_cobblestone_slab" : "stone_brick_slab", "bottom"));
    for (let y = pad + 1; y <= cut; y++) if (buf.solid(x, y, z)) wallCells.push([x, y, z]);
  }
  const holes = Math.round(2 + r * 9);
  for (let k = 0; k < holes && wallCells.length; k++) {
    const [cx, cy, cz] = wallCells[Math.floor(hash(seed, k, 63) * wallCells.length)]!, rad = 1.2 + hash(seed, k, 64) * 1.6;
    for (let dz = -3; dz <= 3; dz++) for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      if (dx * dx + dy * dy * 1.4 + dz * dz > rad * rad || cy + dy <= pad) continue;
      buf.clear(cx + dx, cy + dy, cz + dz);
    }
  }
  const lost = Math.min(1, r * 1.6);
  buf.each((x, y, z) => { if (y > pad && buf.isDetail(x, y, z) && hash(seed, x, y, z, 65) < lost) buf.clear(x, y, z); });
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!B.footprint(x, z) || B.wet(x, z)) continue;
    const q = hash(seed, x, z, 66), y = B.ground(x, z) + 1;
    if (buf.has(x, y, z) || y !== pad + 1) continue;
    if (q < 0.05 + 0.06 * r) buf.set(x, y, z, `minecraft:${q < 0.03 ? "mossy_cobblestone" : "cobblestone"}`);
    else if (q < 0.09 + 0.07 * r) buf.set(x, y, z, slab(q < 0.07 ? "mossy_stone_brick_slab" : "cobblestone_slab", "bottom"));
  }
}

const MOSSY: [RegExp, string][] = [
  [/^stone_bricks$/, "mossy_stone_bricks"], [/^cobblestone$/, "mossy_cobblestone"], [/^stone_brick_stairs$/, "mossy_stone_brick_stairs"],
  [/^stone_brick_slab$/, "mossy_stone_brick_slab"], [/^cobblestone_stairs$/, "mossy_cobblestone_stairs"], [/^cobblestone_slab$/, "mossy_cobblestone_slab"],
  [/^stone_brick_wall$/, "mossy_stone_brick_wall"], [/^cobblestone_wall$/, "mossy_cobblestone_wall"]
];
const WEATHER = ["cracked_stone_bricks", "mossy_stone_bricks"];

/** Overgrowth of what is left of a ruin: moss, cracks, vines, leaf litter and weeds. Runs after the support prune. */
export function ruinDecor(B: Build) {
  const r = B.spec.ruin;
  if (r <= 0) return;
  const buf = B.buf, seed = B.spec.seed, g = B.grid, swaps: [number, number, number, string][] = [];
  buf.each((x, y, z, state) => {
    const name = state.slice(10).replace(/\[.*$/, ""), props = state.includes("[") ? state.slice(state.indexOf("[")) : "";
    const n = fbm(seed + 21, x + y * 0.5, z, 3, 2);
    if (n * hash(seed, x, y, z, 67) * 2.2 > 1 - r * 0.9) return;
    if (hash(seed, x, y, z, 68) > 0.35 + r * 0.6) return;
    const m = MOSSY.find(([re]) => re.test(name));
    if (m && ALLOWED_MATERIALS.has(m[1])) { swaps.push([x, y, z, `minecraft:${m[1]}${props}`]); return; }
    if (name === "stone_bricks" || /deepslate_bricks|^bricks$|sandstone$|^smooth_/.test(name)) {
      const w = name === "stone_bricks" ? WEATHER[hash(seed, x, y, z, 69) < 0.5 ? 0 : 1]! : undefined;
      if (w) swaps.push([x, y, z, `minecraft:${w}`]);
    }
  });
  for (const [x, y, z, s] of swaps) buf.set(x, y, z, s, false, buf.isDetail(x, y, z));
  const vineFaces: [number, number, number, Facing, number][] = [];
  buf.each((x, y, z) => {
    if (!buf.solid(x, y, z) || hash(seed, x, y, z, 70) > 0.07 + 0.14 * r) return;
    const f = FACINGS[Math.floor(hash(seed, x, y, z, 71) * 4)]!, [dx, dz] = FACING_STEP[f];
    if (buf.has(x + dx, y, z + dz)) return;
    vineFaces.push([x + dx, y, z + dz, opposite(f), Math.floor(1 + hash(seed, x, y, z, 72) * 3 * (0.5 + r))]);
  });
  for (const [vx, vy, vz, face, len] of vineFaces) {
    const [dx, dz] = FACING_STEP[face];
    for (let k = 0; k < len; k++) {
      const y = vy - k;
      if (buf.has(vx, y, vz) || !buf.solid(vx + dx, y, vz + dz) || (y <= B.ground(vx, vz) && !B.inGrid(vx, vz))) break;
      buf.set(vx, y, vz, `minecraft:vine[east=${face === "east"},north=${face === "north"},south=${face === "south"},up=false,west=${face === "west"}]`, true, true);
    }
  }
  const species = ["oak", "birch", "azalea"][Math.floor(hash(seed, 73) * 3)]!;
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    const near = B.footprint(x, z);
    if (!near && !(B.inGrid(x, z) && hash(seed, x, z, 74) < 0.04 * r)) continue;
    const y = B.ground(x, z) + 1;
    for (let k = 0; k < 14; k++) {
      if (buf.solid(x, y + k, z) && !buf.has(x, y + k + 1, z) && hash(seed, x, y + k, z, 75) < 0.35 * r) { buf.set(x, y + k + 1, z, "minecraft:moss_carpet", true, true); break; }
    }
    if (!near || buf.has(x, y, z) || B.wet(x, z) || y !== B.pad + 1) continue;
    const q = hash(seed, x, z, 76), n = fbm(seed + 31, x, z, 2.6, 2);
    if (n > 0.55 && q < 0.35 * r + 0.1) buf.set(x, y, z, leaves(species), true, true);
    else if (q < 0.3) buf.set(x, y, z, `minecraft:${q < 0.06 ? "fern" : "short_grass"}`, true, true);
  }
}
