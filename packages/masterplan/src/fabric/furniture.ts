import type { Bounds } from "../geo.js";
import type { CompileCtx } from "../ctx.js";
import { mixAt, wool, carpet, type Color, type StyleKit } from "../materials.js";
import { FACINGS, FACING_STEP, opposite, wallBanner, type Facing } from "../prims.js";
import { hash } from "../rng.js";
import { carvedPumpkin, facingToward, freeColumn, hay, lampBlock, mc, rngAt, slabState, stairState, texU } from "./common.js";
import { plantTree, sizeForRoom } from "./trees.js";

/** Where an element may put furniture: its own free columns, in one kit. */
export interface Site { ctx: CompileCtx; idx: number; kit: StyleKit; bounds: Bounds }

export const siteOk = (s: Site, x: number, z: number) => s.ctx.owner(x, z) === s.idx && freeColumn(s.ctx, x, z);
export const wallOf = (kit: StyleKit) => kit.base.wall ?? kit.timber.fence;
const trimWall = (kit: StyleKit) => kit.trim.wall ?? kit.base.wall ?? kit.timber.fence;

/** True when every column of the footprint is free and the ground is level with (x0,z0) within one block. */
export function footprintOk(s: Site, x0: number, z0: number, x1: number, z1: number, tol = 1) {
  const y = s.ctx.ground(x0, z0);
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
    if (!siteOk(s, x, z) || Math.abs(s.ctx.ground(x, z) - y) > tol) return false;
  }
  return true;
}

/** Largest tree size whose canopy stays within the element's compile bounds (margin 6) when planted at (x,z). */
export function treeRoomAt(b: Bounds, x: number, z: number, species: string): number {
  const room = Math.min(x - (b.minX - 6), b.maxX + 6 - x, z - (b.minZ - 6), b.maxZ + 6 - z) - 1;
  return sizeForRoom(species, room);
}

const pick = <T>(list: readonly T[], u: number): T => list[Math.min(list.length - 1, Math.floor(u * list.length))]!;
const set = (s: Site, x: number, y: number, z: number, state: string, keep = false) => s.ctx.w.set(x, y, z, state, keep);

/** Three-seat bench with its back toward `back`, centred on (x,z). */
export function bench(s: Site, x: number, z: number, back: Facing, seed: number) {
  const kit = s.kit, [bx, bz] = FACING_STEP[back], ax = bz !== 0 ? 1 : 0, az = bx !== 0 ? 1 : 0;
  const cells: [number, number][] = [[x - ax, z - az], [x, z], [x + ax, z + az]];
  if (!cells.every(([cx, cz]) => siteOk(s, cx, cz))) return;
  const y = s.ctx.ground(x, z);
  if (cells.some(([cx, cz]) => Math.abs(s.ctx.ground(cx, cz) - y) > 0)) return;
  const style = Math.floor(hash(seed, 0x61) * 3);
  cells.forEach(([cx, cz], i) => {
    if (style === 0) set(s, cx, y + 1, cz, stairState(kit.timber.stairs, back));
    else if (style === 1) set(s, cx, y + 1, cz, i === 1 ? slabState(kit.timber.slab, "bottom") : mc(kit.base.full));
    else {
      set(s, cx, y + 1, cz, slabState(kit.timber.slab, "top"));
      if (i !== 1) set(s, cx, y, cz, mc(kit.timber.log));
    }
  });
  if (style === 1) for (const [cx, cz] of [cells[0]!, cells[2]!]) set(s, cx, y + 2, cz, slabState(kit.base.slab, "bottom"));
}

/** Lamp post of wall or fence with a lantern on top. */
export function lamp(s: Site, x: number, z: number, h = 3) {
  if (!siteOk(s, x, z)) return;
  const y = s.ctx.ground(x, z), kit = s.kit;
  set(s, x, y + 1, z, mc(kit.base.full));
  for (let i = 2; i <= h; i++) set(s, x, y + i, z, mc(wallOf(kit)));
  set(s, x, y + h + 1, z, lampBlock(kit));
}

/** Statue on a stepped pedestal; the figure is built from walls, stairs and full blocks and faces `facing`. */
export function statue(s: Site, cx: number, cz: number, facing: Facing, seed: number) {
  if (!footprintOk(s, cx - 1, cz - 1, cx + 1, cz + 1)) return;
  const kit = s.kit, y = s.ctx.ground(cx, cz), variant = Math.floor(hash(seed, 0x71) * 4), [fx, fz] = FACING_STEP[facing], sx = Math.abs(fz), sz = Math.abs(fx);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) set(s, cx + dx, y + 1, cz + dz, mc(kit.trim.full));
  for (const f of FACINGS) {
    const [dx, dz] = FACING_STEP[f];
    set(s, cx + dx * 2, y + 1, cz + dz * 2, stairState(kit.trim.stairs, opposite(f)), true);
  }
  set(s, cx, y + 2, cz, mc(kit.base.full));
  const leg = wallOf(kit), top = trimWall(kit);
  if (variant === 2) {
    set(s, cx, y + 3, cz, stairState(kit.base.stairs, facing));
    set(s, cx, y + 4, cz, mc(kit.base.full));
  } else {
    set(s, cx, y + 3, cz, mc(leg));
    set(s, cx, y + 4, cz, mc(leg));
  }
  set(s, cx, y + 5, cz, mc(kit.base.full));
  set(s, cx + sx, y + 5, cz + sz, mc(top));
  set(s, cx - sx, y + 5, cz - sz, mc(top));
  set(s, cx, y + 6, cz, mc(kit.trim.full));
  if (variant === 0) {
    set(s, cx + sx, y + 6, cz + sz, mc(top));
    for (let i = 7; i <= 9; i++) set(s, cx + sx, y + i, cz + sz, mc(top));
    set(s, cx + sx, y + 10, cz + sz, mc("end_rod[facing=up]"));
  } else if (variant === 1) {
    set(s, cx + fx, y + 5, cz + fz, wallBanner(kit.banner, facing));
    set(s, cx, y + 7, cz, stairState(kit.trim.stairs, facing));
  } else if (variant === 2) {
    set(s, cx + sx, y + 6, cz + sz, mc(top));
    set(s, cx - sx, y + 6, cz - sz, mc(top));
    set(s, cx, y + 7, cz, slabState(kit.trim.slab, "bottom"));
  } else {
    set(s, cx - sx, y + 6, cz - sz, mc(top));
    set(s, cx - sx, y + 7, cz - sz, mc(top));
    set(s, cx - sx, y + 8, cz - sz, lampBlock(kit));
    set(s, cx, y + 7, cz, slabState(kit.trim.slab, "bottom"));
  }
}

/** Tapering obelisk: stepped plinth, square shaft, pyramid cap. */
export function obelisk(s: Site, cx: number, cz: number, seed: number) {
  if (!footprintOk(s, cx - 2, cz - 2, cx + 2, cz + 2)) return;
  const kit = s.kit, y = s.ctx.ground(cx, cz), h = 9 + Math.floor(hash(seed, 0x81) * 6);
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) set(s, cx + dx, y + 1, cz + dz, slabState(kit.trim.slab, "bottom"));
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    set(s, cx + dx, y + 1, cz + dz, mc(kit.trim.full));
    set(s, cx + dx, y + 2, cz + dz, mc(kit.base.full));
  }
  for (const f of FACINGS) {
    const [dx, dz] = FACING_STEP[f];
    set(s, cx + dx, y + 3, cz + dz, stairState(kit.base.stairs, f));
  }
  for (let i = 3; i <= h; i++) set(s, cx, y + i, cz, mc(i % 4 === 0 ? kit.trim.full : kit.base.full));
  for (const f of FACINGS) {
    const [dx, dz] = FACING_STEP[f];
    set(s, cx + dx, y + h - 1, cz + dz, stairState(kit.trim.stairs, f));
    set(s, cx + dx, y + h, cz + dz, slabState(kit.trim.slab, "bottom"));
  }
  set(s, cx, y + h + 1, cz, mc(kit.trim.full));
  set(s, cx, y + h + 2, cz, mc("end_rod[facing=up]"));
}

/** Column monument: stepped base, tall shaft with capital, lantern ring. */
export function monument(s: Site, cx: number, cz: number, seed: number) {
  if (!footprintOk(s, cx - 3, cz - 3, cx + 3, cz + 3)) return;
  const kit = s.kit, y = s.ctx.ground(cx, cz), h = 7 + Math.floor(hash(seed, 0x91) * 4);
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
    const d = Math.max(Math.abs(dx), Math.abs(dz));
    if (d === 3) set(s, cx + dx, y + 1, cz + dz, slabState(kit.trim.slab, "bottom"));
    else if (d === 2) set(s, cx + dx, y + 1, cz + dz, mc(kit.trim.full));
    else set(s, cx + dx, y + 1, cz + dz, mc(kit.base.full));
  }
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) set(s, cx + dx, y + 2, cz + dz, slabState(kit.trim.slab, "bottom"));
  for (let i = 2; i <= h; i++) set(s, cx, y + i, cz, mc(i === 2 ? kit.trim.full : kit.base.full));
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (dx || dz) set(s, cx + dx, y + h + 1, cz + dz, slabState(kit.trim.slab, "bottom"));
  set(s, cx, y + h + 1, cz, mc(kit.trim.full));
  for (const [dx, dz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) set(s, cx + dx, y + h + 2, cz + dz, lampBlock(kit));
  set(s, cx, y + h + 2, cz, mc(wallOf(kit)));
  set(s, cx, y + h + 3, cz, mc("end_rod[facing=up]"));
}

/** Well with a stone curb, a dark shaft and a small roof on two posts. */
export function well(s: Site, cx: number, cz: number, seed: number) {
  if (!footprintOk(s, cx - 1, cz - 1, cx + 1, cz + 1)) return;
  const kit = s.kit, y = s.ctx.ground(cx, cz), along = hash(seed, 0xa1) < 0.5 ? "x" : "z", [ax, az] = along === "x" ? [1, 0] : [0, 1];
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    if (!dx && !dz) { set(s, cx, y, cz, mc("black_concrete")); continue; }
    set(s, cx + dx, y + 1, cz + dz, mc(dx && dz ? kit.base.full : kit.trim.full));
  }
  for (const k of [-1, 1]) for (let i = 2; i <= 4; i++) set(s, cx + ax * k, y + i, cz + az * k, mc(i === 2 ? kit.timber.log : kit.timber.fence));
  for (let k = -1; k <= 1; k++) set(s, cx + ax * k, y + 5, cz + az * k, mc(kit.timber.planks));
  for (const k of [-1, 1]) for (const j of [-1, 1]) {
    set(s, cx + ax * k + az * j, y + 5, cz + az * k + ax * j, slabState(kit.timber.slab, "bottom"));
  }
  set(s, cx, y + 4, cz, lampBlock(kit, true));
}

/** Dry, stepped fountain: blue basin floors, rims, pillars and a jet of end rods. No water is placed. */
export function fountain(s: Site, cx: number, cz: number, r: number, seed: number) {
  const x0 = Math.floor(cx - r - 1), x1 = Math.ceil(cx + r), z0 = Math.floor(cz - r - 1), z1 = Math.ceil(cz + r);
  if (!footprintOk(s, x0, z0, x1, z1, 1)) return;
  const kit = s.kit, y = s.ctx.ground(Math.floor(cx), Math.floor(cz)), r2 = Math.max(1.6, r * 0.45);
  const floor = (x: number, z: number) => mixAt([{ block: "light_blue_concrete", w: 5 }, { block: "cyan_concrete", w: 1 }, { block: "light_blue_terracotta", w: 1 }], texU(seed, x, z, 3, 0.6));
  for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
    const d = Math.hypot(x + 0.5 - cx, z + 0.5 - cz), g = s.ctx.ground(x, z);
    if (d > r + 0.6) continue;
    const base = g;
    if (d > r - 0.6) {
      set(s, x, base, z, mc(kit.trim.full));
      set(s, x, base + 1, z, slabState(kit.trim.slab, "bottom"));
    } else if (d > r2 + 0.5) {
      set(s, x, base, z, mc(floor(x, z)));
    } else if (d > r2 - 0.6) {
      set(s, x, base, z, mc(kit.trim.full));
      set(s, x, base + 1, z, mc(kit.base.full));
      set(s, x, base + 2, z, slabState(kit.trim.slab, "bottom"));
    } else {
      set(s, x, base, z, mc(kit.trim.full));
      set(s, x, base + 1, z, mc(floor(x, z)));
    }
  }
  const px = Math.floor(cx), pz = Math.floor(cz);
  for (let i = 2; i <= 4; i++) set(s, px, y + i, pz, mc(i === 2 ? kit.trim.full : wallOf(kit)));
  set(s, px, y + 5, pz, slabState(kit.trim.slab, "bottom"));
  set(s, px, y + 6, pz, "minecraft:end_rod[facing=up]");
  set(s, px, y + 7, pz, "minecraft:end_rod[facing=up]");
  set(s, px, y + 8, pz, "minecraft:light_blue_stained_glass");
  for (const f of FACINGS) {
    const [dx, dz] = FACING_STEP[f], qx = Math.floor(cx + dx * r), qz = Math.floor(cz + dz * r);
    if (!siteOk(s, qx, qz)) continue;
    const g = s.ctx.ground(qx, qz);
    for (let i = 2; i <= 3; i++) set(s, qx, g + i, qz, mc(wallOf(kit)));
    set(s, qx, g + 4, qz, lampBlock(kit));
  }
}

/** Market stall: counter, four posts, striped awning, a few goods. Faces `front`; (x,z) is its minimum corner. */
export function stall(s: Site, x: number, z: number, front: Facing, seed: number) {
  if (!footprintOk(s, x, z, x + 2, z + 2, 0)) return;
  const kit = s.kit, y = s.ctx.ground(x, z), [fx, fz] = FACING_STEP[front];
  const [ux, uz] = fx ? [0, 1] : [1, 0];
  const cell = (u: number, v: number): [number, number] => {
    const vx = fx > 0 ? 2 - v : fx < 0 ? v : 0, vz = fz > 0 ? 2 - v : fz < 0 ? v : 0;
    return [x + (ux ? u : vx), z + (uz ? u : vz)];
  };
  const colors = kit.awning, c1 = pick(colors, hash(seed, 0xb1)) as Color, c2 = (colors.length > 1 ? colors[(colors.indexOf(c1) + 1 + Math.floor(hash(seed, 0xb2) * (colors.length - 1))) % colors.length]! : "white") as Color;
  const goods = ["pumpkin", "melon", "hay_block", "flower_pot", "potted_red_tulip", "potted_cornflower", "cauldron", "candle"];
  for (let u = 0; u < 3; u++) {
    const [qx, qz] = cell(u, 0);
    set(s, qx, y + 1, qz, mc(kit.timber.planks));
    const g = pick(goods, hash(seed, 0xb3, u));
    set(s, qx, y + 2, qz, g === "hay_block" ? hay("y") : g === "candle" ? "minecraft:candle[candles=2,lit=false,waterlogged=false]" : g === "cauldron" ? "minecraft:cauldron" : mc(g), true);
    for (let v = 0; v < 3; v++) {
      const [ax, az] = cell(u, v);
      set(s, ax, y + 4, az, mc(wool(u % 2 === 0 ? c1 : c2)));
    }
    const [fxk, fzk] = cell(u, -1);
    if (siteOk(s, fxk, fzk)) set(s, fxk, y + 4, fzk, mc(carpet(u % 2 === 0 ? c1 : c2)));
  }
  for (const u of [0, 2]) for (const v of [0, 2]) {
    const [qx, qz] = cell(u, v);
    for (let i = 1; i <= 3; i++) set(s, qx, y + i, qz, mc(i === 1 && v === 0 ? kit.timber.log : kit.timber.fence));
  }
  const [bx, bz] = cell(1, 2);
  set(s, bx, y + 1, bz, mc(kit.timber.planks));
  set(s, bx, y + 2, bz, hash(seed, 0xb4) < 0.5 ? carvedPumpkin(front) : mc("hay_block"));
}

/** Small tree standing in a bed of grass inside paving. */
export function planter(s: Site, x: number, z: number, species: string, size: number, seed: number) {
  if (!footprintOk(s, x - 1, z - 1, x + 1, z + 1, 0)) return;
  const y = s.ctx.ground(x, z);
  for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
    if (dx || dz) set(s, x + dx, y, z + dz, mc(hash(seed, 0xc1, dx, dz) < 0.5 ? "coarse_dirt" : "podzol"));
    else set(s, x, y, z, "minecraft:grass_block[snowy=false]");
  }
  plantTree(s.ctx.w, species, x, y, z, rngAt(seed, 0xc2), size);
}

export const facingOut = (nx: number, nz: number): Facing => facingToward(nx, nz);
