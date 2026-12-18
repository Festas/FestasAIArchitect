import type { CompileCtx } from "../ctx.js";
import type { Mix } from "../materials.js";
import { mixAt } from "../materials.js";
import { FACINGS, FACING_STEP } from "../prims.js";
import type { RoadEl } from "../plan.js";
import { hash } from "../rng.js";
import { compileBridges } from "./bridge.js";
import { PAVED, ROAD_SURFACES, clipToWindow, freeColumn, indexOfElement, lampBlock, lampPost, mc, rngAt, slabState, wear, wet } from "./common.js";
import { centerlineOf, type Centerline } from "./geometry.js";
import { medianHalf, roadInfo } from "./ground.js";
import { plantTree } from "./trees.js";

const SIDES = FACINGS.map(f => FACING_STEP[f]);

/** Masonry of a retaining face: kit base stone with moss and cracks creeping in. */
function masonry(ctx: CompileCtx, x: number, y: number, z: number): string {
  const kit = ctx.kitAt(x, z), h = hash(ctx.plan.seed ^ 0x1a1, x, y, z);
  const mix: Mix[] = [{ block: kit.base.full, w: 5 }, { block: wear(kit.base.full, 0), w: 1.5 }, { block: kit.trim.full, w: 1 }];
  return mc(mixAt(mix, h));
}

function shoulder(ctx: CompileCtx, x: number, y: number, z: number, nx: number, nz: number) {
  const w = ctx.w, kit = ctx.kitAt(nx, nz), N = ctx.ground(nx, nz);
  if (wet(ctx, nx, nz)) return;
  if (y - N >= 2) {
    for (let py = N + 1; py < y; py++) w.set(nx, py, nz, masonry(ctx, nx, py, nz));
    w.set(nx, y, nz, mc(kit.trim.full));
    if (y - N >= 4) w.set(nx, y + 1, nz, mc(kit.base.wall ?? kit.timber.fence), true);
  } else if (N - y >= 3) {
    for (let py = y + 1; py <= y + Math.min(3, N - y); py++) w.set(nx, py, nz, masonry(ctx, nx, py, nz));
  }
}

const OUTER_BLOCKED = new Set(["building", "wall", "bridge", "dock", "stairs"]);

function edgeWork(ctx: CompileCtx, el: RoadEl, x: number, z: number, y: number) {
  const w = ctx.w, kit = ctx.kitAt(x, z);
  for (const [dx, dz] of SIDES) {
    const nx = x + dx, nz = z + dz, ns = ctx.surface(nx, nz);
    if (PAVED.has(ns) || OUTER_BLOCKED.has(ns)) continue;
    shoulder(ctx, x, y, z, nx, nz);
    if (el.curb && ctx.ground(nx, nz) <= y && !w.has(x, y + 1, z)) w.set(x, y + 1, z, slabState(kit.trim.slab), true);
  }
}

function centreWork(ctx: CompileCtx, el: RoadEl, x: number, z: number, y: number) {
  const info = roadInfo(ctx, x, z);
  if (!info) return;
  const kit = ctx.kitAt(x, z), median = medianHalf(el);
  if (median) {
    if (info.near.dist < median) {
      for (const [dx, dz] of SIDES) {
        const i2 = roadInfo(ctx, x + dx, z + dz);
        if (i2 && i2.el === el && i2.near.dist >= median) { ctx.w.set(x, y + 1, z, slabState(kit.trim.slab), true); break; }
      }
    }
  } else if ((el.kind === "avenue" || el.kind === "processional") && el.width >= 7 && info.near.dist < 0.6 && ctx.surface(x, z) === "avenue") {
    ctx.w.set(x, y, z, slabState(kit.base.slab));
  }
}

/** Arc positions of furniture along a road: spacing varies with a hash of the running index only, so every window agrees. */
function stations(seed: number, length: number, lo: number, hi: number, start: number): number[] {
  const out: number[] = [];
  for (let s = start + hash(seed, 0) * (hi - lo), k = 1; s < length; k++) { out.push(s); s += lo + hash(seed, k) * (hi - lo); }
  return out;
}

function offsetPoint(line: Centerline, s: number, side: 1 | -1, offset: number): [number, number] {
  const { point, tangent } = line.at(s);
  return [Math.floor(point[0] - tangent[1] * offset * side), Math.floor(point[1] + tangent[0] * offset * side)];
}

function placeLamp(ctx: CompileCtx, cx: number, cz: number, y: number, style: number, toward: [number, number]) {
  const w = ctx.w, kit = ctx.kitAt(cx, cz);
  if (style === 2) {
    const post = kit.base.wall ?? kit.timber.fence;
    for (let i = 1; i <= 4; i++) w.set(cx, y + i, cz, mc(post));
    const ax = cx + toward[0], az = cz + toward[1];
    w.set(ax, y + 4, az, mc(kit.timber.fence));
    w.set(ax, y + 3, az, lampBlock(kit, true));
  } else lampPost(w, cx, y, cz, kit, style === 0 ? 3 : 4, style);
}

const sideToward = (side: 1 | -1, line: Centerline, s: number): [number, number] => {
  const t = line.at(s).tangent;
  return [Math.round(t[1] * side), Math.round(-t[0] * side)];
};

function furniture(ctx: CompileCtx, el: RoadEl, line: Centerline, idx: number) {
  const w = ctx.w, hw = el.width / 2, seed = ctx.plan.seed ^ (idx * 0x9e37);
  const boulevard = el.kind === "avenue" || el.kind === "processional" || el.kind === "ring";
  const lampStyle = Math.floor(hash(seed, 0x51) * 3);
  if (el.lamps !== "none") {
    const [lo, hi] = el.lamps === "regular" ? [7, 9.5] : [11, 15];
    const both = el.lamps === "regular" || el.width >= 6;
    for (const side of [1, -1] as const) {
      const sideSeed = seed ^ (side > 0 ? 0xa11 : 0xb22);
      const list = stations(sideSeed, line.length, lo, hi, side > 0 ? 2 : lo / 2 + 2);
      list.forEach((s, k) => {
        if (!both && (k + (side > 0 ? 0 : 1)) % 2) return;
        const skip = hash(sideSeed, 0xdd, k) < (el.lamps === "sparse" ? 0.12 : 0.04);
        if (skip) return;
        for (const off of [hw + 0.9, hw + 1.9]) {
          const [cx, cz] = offsetPoint(line, s, side, off);
          if (!freeColumn(ctx, cx, cz)) continue;
          if (cx >= w.window.minX - 2 && cx <= w.window.maxX + 2 && cz >= w.window.minZ - 2 && cz <= w.window.maxZ + 2) placeLamp(ctx, cx, cz, ctx.ground(cx, cz), lampStyle, sideToward(side, line, s));
          return;
        }
      });
    }
  }
  if (boulevard && el.width >= 7) {
    const kit = (x: number, z: number) => ctx.kitAt(x, z).trees;
    for (const side of [1, -1] as const) {
      const sideSeed = seed ^ (side > 0 ? 0xc33 : 0xd44);
      stations(sideSeed, line.length, 6.5, 9, 4.5).forEach((s, k) => {
        const [cx, cz] = offsetPoint(line, s, side, hw + 2.6);
        if (!freeColumn(ctx, cx, cz)) return;
        const list = kit(cx, cz);
        plantTree(w, list[Math.floor(hash(seed, 0xe1, k) * list.length)]!, cx, ctx.ground(cx, cz), cz, rngAt(seed, 0xe2, k, side), 0.18 + hash(seed, 0xe3, k) * 0.16);
      });
    }
  }
  const median = medianHalf(el);
  if (median) {
    stations(seed ^ 0xf55, line.length, 6, 8.5, 3).forEach((s, k) => {
      const [cx, cz] = offsetPoint(line, s, 1, 0);
      if (ctx.surface(cx, cz) !== "avenue") return;
      const y = ctx.ground(cx, cz);
      if (k % 2) placeLamp(ctx, cx, cz, y, 1, [0, 0]);
      else {
        const trees = ctx.kitAt(cx, cz).trees;
        plantTree(w, trees[Math.floor(hash(seed, 0xe4, k) * trees.length)]!, cx, y, cz, rngAt(seed, 0xe5, k), 0.2 + hash(seed, 0xe6, k) * 0.15);
      }
    });
  }
}

/** Everything a road adds above its surface: kerbs, median, shoulders and retaining walls, lamps, street trees and bridges. */
export function compileRoad(el: RoadEl, ctx: CompileCtx): void {
  const line = centerlineOf(el), hw = el.width / 2;
  const area = clipToWindow(ctx.w, line.bounds, hw + 6);
  if (!area) return;
  const idx = indexOfElement(ctx, el);
  for (let x = area.x0 - 1; x <= area.x1 + 1; x++) for (let z = area.z0 - 1; z <= area.z1 + 1; z++) {
    if (ctx.owner(x, z) !== idx || !(ROAD_SURFACES.has(ctx.surface(x, z)) || ctx.surface(x, z) === "stairs") || wet(ctx, x, z)) continue;
    const y = ctx.ground(x, z);
    edgeWork(ctx, el, x, z, y);
    if (ctx.w.inWindow(x, z)) centreWork(ctx, el, x, z, y);
  }
  furniture(ctx, el, line, idx);
  compileBridges(ctx, el, line, idx);
}
