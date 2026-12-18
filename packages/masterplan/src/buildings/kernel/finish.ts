import { log } from "../../prims.js";
import { type Build, SAFE_WET } from "./build.js";
import { isRing } from "./walls.js";

/** Plinth fill and piers below every ground-level volume so nothing floats over cut ground or water. */
export function foundations(B: Build) {
  const buf = B.buf, g = B.grid;
  for (const p of B.parts) {
    if (p.v.elevation > 0) continue;
    const pal = B.pals[p.i]!, pad = p.y0, mask = p.masks[0]!;
    for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
      if (mask[B.cell(x, z)] !== 1) continue;
      const gnd = Math.min(B.ground(x, z), B.natural(x, z)), wet = B.wet(x, z);
      const ring = isRing(B, pad, x, z);
      if (B.ground(x, z) > pad) {
        for (let y = pad + 1; y <= Math.min(B.ground(x, z), pad + 8); y++) B.ctx.w.carve(x, y, z);
        continue;
      }
      const gap = pad - 1 - gnd;
      if (gap <= 0) continue;
      const solid = !wet && (gap <= 3 || ring);
      const pier = ring && ((x * 7 + z * 13) % 3 === 0 || isCorner(B, x, z, pad));
      for (let y = gnd + 1; y < pad; y++) {
        if (solid) buf.set(x, y, z, `minecraft:${pal.base.full}`, true);
        else if (pier) buf.set(x, y, z, wet ? log("spruce_log", "y") : `minecraft:${pal.base.full}`, true);
      }
    }
  }
}

const isCorner = (B: Build, x: number, z: number, y: number) => {
  let n = 0;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (!B.occ(y, x + dx, z + dz)) n++;
  return n >= 2;
};

/** Elevated volumes (a tower on a roof) get posts down to whatever carries them. */
export function propElevated(B: Build) {
  const buf = B.buf;
  for (const p of B.parts) {
    if (p.v.elevation <= 0) continue;
    const pal = B.pals[p.i]!, g = B.grid, mask = p.masks[0]!;
    for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
      if (mask[B.cell(x, z)] !== 1 || !isRing(B, p.y0, x, z)) continue;
      for (let y = p.y0 - 1; y >= buf.y0; y--) {
        if (buf.solid(x, y, z) || y <= B.ground(x, z)) break;
        buf.set(x, y, z, `minecraft:${pal.base.full}`, true);
      }
    }
  }
}

/** Delete anything that is not connected to the ground through other blocks. */
export function pruneFloating(B: Build) {
  B.buf.prune((x, y, z) => B.inGrid(x, z) && y <= Math.max(B.ground(x, z), B.natural(x, z)) + 1);
}

const WOOD = /(_planks|_log|_wood|_stem|bamboo_block)$/;

/** Under natural water only the materials that survive and look right there stay; the rest becomes the nearest safe block. */
export function waterSafe(B: Build) {
  const buf = B.buf;
  const swaps: [number, number, number, string | null][] = [];
  buf.each((x, y, z, state) => {
    if (!B.inGrid(x, z) || !B.wet(x, z)) return;
    const wy = B.ctx.waterY(x, z);
    if (wy === undefined || y > wy) return;
    const name = state.slice(10).replace(/\[.*$/, "");
    if (SAFE_WET.has(name)) return;
    if (/_stairs$|_slab$/.test(name)) swaps.push([x, y, z, /sand/.test(name) ? "minecraft:sandstone" : "minecraft:stone_bricks"]);
    else if (/_log$|_stem$/.test(name)) swaps.push([x, y, z, log("spruce_log", /axis=x/.test(state) ? "x" : /axis=z/.test(state) ? "z" : "y")]);
    else if (WOOD.test(name)) swaps.push([x, y, z, "minecraft:spruce_planks"]);
    else if (/_fence$|_wall$|_pane$|iron_bars|_door$|_trapdoor$|_gate$|ladder|lantern|candle|carpet|banner|flower|vine|leaves|^short_grass|^fern|cobweb|end_rod|_sapling|moss_carpet|anvil|grindstone|cauldron|crafting|bookshelf|loom|table|hay_block/.test(name)) swaps.push([x, y, z, null]);
    else swaps.push([x, y, z, "minecraft:stone_bricks"]);
  });
  for (const [x, y, z, s] of swaps) {
    if (s === null) buf.clear(x, y, z);
    else buf.set(x, y, z, s);
  }
}
