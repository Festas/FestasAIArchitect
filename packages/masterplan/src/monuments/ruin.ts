import type { CompileCtx } from "../ctx.js";
import { pointInPolygon } from "../geo.js";
import { ALLOWED_MATERIALS } from "../materials.js";
import type { MonumentEl } from "../plan.js";
import { fbm, valueNoise } from "../noise.js";
import { hash } from "../rng.js";
import { AIR, VoxelWriter, type Layer, type Op } from "../writer.js";

const baseOf = (state: string) => {
  const i = state.indexOf("[");
  const n = i < 0 ? state : state.slice(0, i);
  return n.startsWith("minecraft:") ? n.slice(10) : n;
};
const propsOf = (state: string) => { const i = state.indexOf("["); return i < 0 ? "" : state.slice(i); };
const ok = (name: string) => ALLOWED_MATERIALS.has(name);

const PARTIAL = /(_stairs|_slab|_fence|_wall|_pane|iron_bars|lantern|banner|_door|_trapdoor|_leaves|carpet|_gate|chain|ladder|_sign|torch|candle|vine|cobweb|end_rod|flower_pot|potted_\w+|_button|_pressure_plate|_head|_skull)$/;
const FRAGILE = /(lantern|glowstone|shroomlight|glass|_pane|_door|banner|candle|chain|iron_bars|end_rod|sea_lantern|_trapdoor|ladder)/;
const sturdy = (name: string) => !PARTIAL.test(name) && name !== "air" && !FRAGILE.test(name);

function mossy(name: string): string | undefined {
  let to: string | undefined;
  if (name === "stone_bricks") to = "mossy_stone_bricks";
  else if (/^stone_brick_(stairs|slab|wall)$/.test(name) || /^cobblestone(_stairs|_slab|_wall)?$/.test(name)) to = `mossy_${name}`;
  return to && ok(to) ? to : undefined;
}
const CRACKED: Record<string, string> = {
  stone_bricks: "cracked_stone_bricks", deepslate_bricks: "cracked_deepslate_bricks", deepslate_tiles: "cracked_deepslate_tiles",
  polished_blackstone_bricks: "cracked_polished_blackstone_bricks", nether_bricks: "cracked_nether_bricks"
};
function slabName(name: string): string | undefined {
  const cands = [`${name}_slab`, name.replace(/_planks$/, "_slab"), name.replace(/bricks$/, "brick_slab"), name.replace(/tiles$/, "tile_slab")];
  return cands.find(c => c !== name && ok(c));
}

const VINE_FACES = [["east", 1, 0, "west"], ["west", -1, 0, "east"], ["south", 0, 1, "north"], ["north", 0, -1, "south"]] as const;

/** Blocks removed by the support pass since start-up (a diagnostic: a healthy builder never loses any). */
export const settleStats = { removed: 0 };

/**
 * Builds a monument into a private buffer, drops whatever is not connected to the ground through block faces and copies
 * the part inside the real window. With `ruin` above zero the buffer covers the whole footprint and the structure is
 * weathered first: damage depends only on world columns and the seed and the support pass sees the entire structure,
 * so every tile agrees. Without ruin the buffer is the footprint clipped to the window, and blocks on its border count
 * as supported (their anchor may lie in the next tile).
 */
export function compileIsolated(ctx: CompileCtx, el: MonumentEl, ruin: number, seed: number, build: (c: CompileCtx) => void): void {
  const R = Math.min(1, Math.max(0, ruin));
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of el.poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  const win = ctx.w.window;
  const full = { minX: Math.floor(minX) - 3, maxX: Math.ceil(maxX) + 3, minZ: Math.floor(minZ) - 3, maxZ: Math.ceil(maxZ) + 3 };
  if (full.maxX < win.minX || full.minX > win.maxX || full.maxZ < win.minZ || full.minZ > win.maxZ) return;
  const box = R > 0 ? full : { minX: Math.max(full.minX, win.minX), maxX: Math.min(full.maxX, win.maxX), minZ: Math.max(full.minZ, win.minZ), maxZ: Math.min(full.maxZ, win.maxZ) };
  const tmp = new VoxelWriter(box, ctx.w.minY, ctx.w.maxY);
  build({ ...ctx, w: tmp });
  const out = weather(ctx, el, tmp.ops(), R, seed, box);
  const w = ctx.w, layer = w.layer;
  for (const op of out) {
    if (!w.inWindow(op.x, op.z)) continue;
    w.layer = op.layer;
    w.set(op.x, op.y, op.z, op.state);
  }
  w.layer = layer;
}

function weather(ctx: CompileCtx, el: MonumentEl, ops: Op[], R: number, seed: number, box: { minX: number; maxX: number; minZ: number; maxZ: number }): Op[] {
  let lo = Infinity, hi = -Infinity;
  for (const o of ops) { if (o.state !== AIR) { if (o.y < lo) lo = o.y; if (o.y > hi) hi = o.y; } }
  if (lo > hi) return ops;
  const W = box.maxX - box.minX + 1, D = box.maxZ - box.minZ + 1, H = hi - lo + 6;
  const grid = new Int32Array(W * D * H);
  const alive = new Uint8Array(ops.length).fill(1);
  const at = (o: { x: number; y: number; z: number }) => ((o.x - box.minX) * D + (o.z - box.minZ)) * H + (o.y - lo);
  ops.forEach((o, i) => { if (o.state !== AIR) grid[at(o)] = i + 1; });

  const y0 = el.pad ?? ctx.ground(Math.floor(el.at[0]), Math.floor(el.at[1]));
  const h = Math.max(2, hi - y0 + 1);
  const intact = R <= 0;
  const extent = Math.max(box.maxX - box.minX, box.maxZ - box.minZ);
  const cols = W * D;
  const keep = new Float32Array(cols), moss = new Float32Array(cols), ground = new Int32Array(cols), natural = new Int32Array(cols);
  const lowest = new Int32Array(cols).fill(1 << 30);
  for (let ix = 0; ix < W; ix++) {
    for (let iz = 0; iz < D; iz++) {
      const x = box.minX + ix, z = box.minZ + iz, c = ix * D + iz;
      natural[c] = ctx.natural(x, z);
      if (intact) continue;
      const m = Math.min(1, Math.max(0, (fbm(seed + 17, x, z, Math.max(6, extent * 0.14), 4) - 0.25) / 0.5));
      const f = Math.min(0.96, Math.max(0, R * (0.08 + 1.1 * m) + (hash(seed + 5, x, z) - 0.5) * 0.14 * R));
      keep[c] = f;
      moss[c] = fbm(seed + 41, x, z, 6, 3);
      ground[c] = ctx.ground(x, z);
    }
  }

  const kill = (i: number) => {
    const o = ops[i]!, c = (o.x - box.minX) * D + (o.z - box.minZ);
    alive[i] = 0;
    grid[at(o)] = 0;
    if (o.y < lowest[c]!) lowest[c] = o.y;
  };
  for (let i = 0; i < ops.length && !intact; i++) {
    const o = ops[i]!;
    if (o.state === AIR || o.y <= y0 + 1) continue;
    const c = (o.x - box.minX) * D + (o.z - box.minZ);
    if (o.y > y0 + 1 + Math.floor((h - 1) * (1 - keep[c]!))) { kill(i); continue; }
    const name = baseOf(o.state);
    if (FRAGILE.test(name) && hash(seed + 9, o.x, o.y, o.z) < R * 0.55) { kill(i); continue; }
    if (valueNoise(seed + 29, o.x + o.y * 2.3, o.z - o.y * 1.9, 2.6) > 1 - R * 0.4) kill(i);
  }

  // Whatever lost its support collapses: keep only what connects to the natural ground through faces.
  const seen = new Uint8Array(grid.length);
  const stack: number[] = [];
  for (let i = 0; i < ops.length; i++) {
    const o = ops[i]!;
    if (!alive[i] || o.state === AIR) continue;
    const border = intact && (o.x === box.minX || o.x === box.maxX || o.z === box.minZ || o.z === box.maxZ);
    if (border || o.y <= natural[(o.x - box.minX) * D + (o.z - box.minZ)]! + 1) { const g = at(o); seen[g] = 1; stack.push(g); }
  }
  while (stack.length) {
    const g = stack.pop()!;
    const y = g % H, col = (g - y) / H, z = col % D, x = (col - z) / D;
    const visit = (n: number) => { if (grid[n] && !seen[n]) { seen[n] = 1; stack.push(n); } };
    if (y > 0) visit(g - 1);
    if (y < H - 1) visit(g + 1);
    if (z > 0) visit(g - H);
    if (z < D - 1) visit(g + H);
    if (x > 0) visit(g - D * H);
    if (x < W - 1) visit(g + D * H);
  }
  for (let i = 0; i < ops.length; i++) {
    if (alive[i] && ops[i]!.state !== AIR && !seen[at(ops[i]!)]) { kill(i); settleStats.removed++; }
  }
  if (intact) return ops.filter((_, i) => alive[i]);

  // Dressing: moss, cracks, rubble slabs, bushes and hanging vines, only on cells that touch a surviving block.
  const adds = new Map<number, { state: string; layer: Layer }>();
  const vines = new Map<number, number>();
  const inside = (x: number, z: number) => pointInPolygon([x + 0.5, z + 0.5], el.poly);
  const free = (g: number) => grid[g] === 0 && !adds.has(g) && !vines.has(g);
  const states = new Map<number, string>();
  for (let i = 0; i < ops.length; i++) {
    if (!alive[i]) continue;
    const o = ops[i]!;
    if (o.state === AIR) continue;
    const g = at(o), c = (o.x - box.minX) * D + (o.z - box.minZ), name = baseOf(o.state);
    const mo = moss[c]!, rel = Math.min(1, Math.max(0, (o.y - y0) / h));
    const dmg = lowest[c]! < (1 << 30);
    let state = o.state;
    if (o.y > y0) {
      const u = hash(seed + 7, o.x, o.y, o.z);
      const pm = R * (0.12 + 0.6 * mo) * (1 - 0.6 * rel), pc = 0.15 * R;
      const mn = mossy(name);
      if (u < pm && mn) state = `minecraft:${mn}${propsOf(o.state)}`;
      else if (u < pm + pc && CRACKED[name] && ok(CRACKED[name]!)) state = `minecraft:${CRACKED[name]}`;
      else if (u < pm * 0.5 && sturdy(name) && !mn && ok("moss_block") && grid[g + 1] === 0) state = "minecraft:moss_block";
    }
    if (state !== o.state) states.set(i, state);
    if (!sturdy(name) || o.y <= y0) continue;
    const above = g + 1, up = o.y + 1;
    if (up <= ground[c]!) continue;
    if (free(above) && inside(o.x, o.z)) {
      const u = hash(seed + 11, o.x, o.y, o.z);
      const pRub = dmg ? 0.22 * R : 0, pLeaf = dmg ? 0.05 * R * (0.4 + mo) : 0.006 * R, pCarpet = 0.3 * R * mo;
      const slab = slabName(name);
      if (u < pRub && slab && grid[above + 1] === 0) adds.set(above, { state: `minecraft:${slab}[type=bottom,waterlogged=false]`, layer: "structure" });
      else if (u < pRub + pLeaf) {
        const leaf = hash(seed + 13, o.x, o.z) < 0.5 ? "azalea_leaves" : "flowering_azalea_leaves";
        if (ok(leaf)) {
          adds.set(above, { state: `minecraft:${leaf}[distance=1,persistent=true,waterlogged=false]`, layer: "detail" });
          for (const [, dx, dz] of VINE_FACES) {
            const n = above + dx * D * H + dz * H;
            if (o.x + dx >= box.minX && o.x + dx <= box.maxX && o.z + dz >= box.minZ && o.z + dz <= box.maxZ && grid[n - 1] > 0 && free(n)
              && sturdy(baseOf(ops[grid[n - 1]! - 1]!.state)) && hash(seed + 15, o.x + dx, o.y, o.z + dz) < 0.3) {
              adds.set(n, { state: `minecraft:${leaf}[distance=1,persistent=true,waterlogged=false]`, layer: "detail" });
            }
          }
        }
      } else if (u < pRub + pLeaf + pCarpet && ok("moss_carpet")) adds.set(above, { state: "minecraft:moss_carpet", layer: "detail" });
    }
    for (const [, dx, dz, face] of VINE_FACES) {
      const nx = o.x + dx, nz = o.z + dz;
      if (nx < box.minX || nx > box.maxX || nz < box.minZ || nz > box.maxZ) continue;
      const nc = (nx - box.minX) * D + (nz - box.minZ);
      if (hash(seed + 21 + dx * 3 + dz, o.x, o.y, o.z) >= 0.09 * R * (0.3 + mo) || !inside(nx, nz)) continue;
      const len = 1 + Math.floor(hash(seed + 23, o.x, o.y, o.z) * (3 + 5 * R));
      for (let k = 0; k < len; k++) {
        const y = o.y - k, wall = g - k, cell = g + dx * D * H + dz * H - k;
        if (y <= ground[nc]! || y <= y0 || !grid[wall] || !sturdy(baseOf(ops[grid[wall]! - 1]!.state)) || grid[cell] !== 0 || adds.has(cell)) break;
        vines.set(cell, (vines.get(cell) ?? 0) | (1 << VINE_FACES.findIndex(f => f[3] === face)));
      }
    }
  }

  const result: Op[] = [];
  for (let i = 0; i < ops.length; i++) {
    if (!alive[i]) continue;
    const o = ops[i]!, s = states.get(i);
    result.push(s ? { ...o, state: s } : o);
  }
  const place = (g: number, state: string, layer: Layer) => {
    const y = g % H, col = (g - y) / H, z = col % D, x = (col - z) / D;
    result.push({ x: box.minX + x, y: lo + y, z: box.minZ + z, state, layer });
  };
  for (const [g, a] of adds) place(g, a.state, a.layer);
  for (const [g, mask] of vines) {
    const faces = VINE_FACES.map((v, k) => `${v[3]}=${Boolean(mask & (1 << k))}`).sort();
    place(g, `minecraft:vine[${faces.join(",")},up=false]`, "detail");
  }
  return result;
}
