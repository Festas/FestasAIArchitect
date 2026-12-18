import type { CompileCtx } from "../ctx.js";
import { mixAt, type StyleKit } from "../materials.js";
import { FACING_STEP, door, opposite, wallBanner, type Facing } from "../prims.js";
import { hash } from "../rng.js";
import { facingToward, isWaterSafe, ladderState, lampBlock, logState, mc, slabState, stairState, waterSafe, wear } from "./common.js";

export interface Tower {
  id: number;
  /** Centre of the middle cell (x+0.5). */
  cx: number;
  cz: number;
  R: number;
  shape: "round" | "oct" | "square";
  timber: boolean;
  /** Ground floor level (y of the floor block). */
  base: number;
  /** Floor of the top deck. */
  deck: number;
  /** Last block of the shell: the deck for crenellated and timber towers, three higher under a cone. */
  top: number;
  roof: "cone" | "crenel";
  /** Cardinal direction facing away from the settlement: ladder side and banners. */
  out: Facing;
  banner: boolean;
}

const norm = (t: Tower, dx: number, dz: number) => {
  const ax = Math.abs(dx), az = Math.abs(dz);
  return t.shape === "round" ? Math.hypot(dx, dz) : t.shape === "square" ? Math.max(ax, az) : Math.max(ax, az, (ax + az) * 0.72);
};
export const inTower = (t: Tower, x: number, z: number) => norm(t, x + 0.5 - t.cx, z + 0.5 - t.cz) <= t.R + 0.3;
const isShell = (t: Tower, x: number, z: number) => inTower(t, x, z) && !(inTower(t, x + 1, z) && inTower(t, x - 1, z) && inTower(t, x, z + 1) && inTower(t, x, z - 1));

/** Floor levels from the ground floor to the top deck; the wall-walk floor is one of them when the wall has a walk. */
function floorLevels(t: Tower, walk: number | undefined): number[] {
  const set = new Set<number>([t.base, t.deck]);
  if (walk !== undefined && walk > t.base + 1 && walk < t.deck - 1) set.add(walk);
  for (let y = t.base + 5; y < t.deck - 2; y += 5) if (walk === undefined || Math.abs(y - walk) >= 3) set.add(y);
  return [...set].sort((a, b) => a - b);
}

/** Last cell of the footprint going from the centre in a cardinal direction. */
function rayEnd(t: Tower, dir: Facing): [number, number] {
  const [dx, dz] = FACING_STEP[dir];
  const x0 = Math.floor(t.cx), z0 = Math.floor(t.cz);
  let k = 0;
  while (inTower(t, x0 + dx * (k + 1), z0 + dz * (k + 1))) k++;
  return [x0 + dx * k, z0 + dz * k];
}

function shellBlock(ctx: CompileCtx, t: Tower, kit: StyleKit, seed: number, x: number, y: number, z: number, dx: number, dz: number, floors: readonly number[]): string {
  if (t.timber) {
    const edgeX = Math.abs(dx) >= t.R - 0.1, edgeZ = Math.abs(dz) >= t.R - 0.1;
    const log = isWaterSafe(kit.timber.log) || !ctx.waterY(x, z) ? kit.timber.log : "spruce_log";
    if (edgeX && edgeZ) return logState(log, "y");
    if (floors.includes(y)) return logState(log, edgeX ? "z" : "x");
    return mc(waterSafe(ctx, x, y, z, kit.timber.planks));
  }
  const h = hash(seed ^ 0x71, x, y, z);
  let b = (y - t.base) % 6 === 5 ? kit.trim.full : mixAt([{ block: kit.base.full, w: 6 }, { block: kit.trim.full, w: 2 }], h);
  if (y - t.base < 3 && hash(seed ^ 0x72, x, y, z) < 0.22) b = wear(b, h);
  else if (h > 0.97) b = wear(b, 0.9);
  return mc(waterSafe(ctx, x, y, z, b));
}

/**
 * One tower: hollow shell, floors with a ladder shaft, arrow slits, a door at the foot, doorways to the wall-walk
 * (`walkAt` returns the walk surface of a wall column next to the shell) and a stepped cone or a crenellated deck.
 */
export function buildTower(ctx: CompileCtx, t: Tower, walkAt: (x: number, z: number) => number | undefined, walkLevel: number | undefined) {
  const w = ctx.w, win = w.window, reach = t.R + 3;
  const x0 = Math.floor(t.cx - reach), x1 = Math.floor(t.cx + reach), z0 = Math.floor(t.cz - reach), z1 = Math.floor(t.cz + reach);
  if (x1 < win.minX || x0 > win.maxX || z1 < win.minZ || z0 > win.maxZ) return;
  const kit = ctx.kitAt(Math.floor(t.cx), Math.floor(t.cz));
  const seed = (ctx.plan.seed ^ Math.imul(t.id + 1, 0x9e3779b1)) >>> 0;
  const floors = floorLevels(t, walkLevel);
  const [sx, sz] = rayEnd(t, t.out);
  const outStep = FACING_STEP[t.out];
  const shaft: [number, number] = [sx - outStep[0], sz - outStep[1]];
  const inward = opposite(t.out);
  const [dxd, dzd] = rayEnd(t, inward);
  const planks = kit.timber.planks;
  const wallBlock = kit.base.wall ?? kit.timber.fence;
  const slitAt = (y: number, dx: number, dz: number) => floors.some(f => f !== t.deck && y === f + 2) && (Math.abs(dx) < 0.6 || Math.abs(dz) < 0.6);

  for (let x = Math.max(x0, win.minX); x <= Math.min(x1, win.maxX); x++) for (let z = Math.max(z0, win.minZ); z <= Math.min(z1, win.maxZ); z++) {
    if (!inTower(t, x, z)) continue;
    const dx = x + 0.5 - t.cx, dz = z + 0.5 - t.cz;
    const yf = Math.min(ctx.ground(x, z), ctx.natural(x, z), t.base) - 1;
    if (isShell(t, x, z)) {
      const doorwayTo = ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).map(([ax, az]) => walkAt(x + ax, z + az)).find(v => v !== undefined);
      const isDoor = x === dxd && z === dzd, isShaft = x === sx && z === sz;
      for (let y = yf; y <= t.top; y++) {
        const atWalkDoor = doorwayTo !== undefined && y > doorwayTo && y <= doorwayTo + 2;
        if (isDoor && y > t.base && y <= t.base + 2 || atWalkDoor || !isShaft && y > t.base && slitAt(y, dx, dz)) continue;
        w.set(x, y, z, shellBlock(ctx, t, kit, seed, x, y, z, dx, dz, floors));
      }
      if (doorwayTo !== undefined) w.set(x, doorwayTo, z, mc(planks));
      if (isDoor) {
        const [lo, up] = door(kit.timber.door, t.out, "left", false);
        w.set(x, t.base + 1, z, lo);
        w.set(x, t.base + 2, z, up);
      }
      if (t.timber) {
        if (Math.abs(dx) >= t.R - 0.1 && Math.abs(dz) >= t.R - 0.1) for (let y = t.top + 1; y <= t.top + 3; y++) w.set(x, y, z, logState(kit.timber.log, "y"));
        else if (!isDoor) w.set(x, t.top + 1, z, mc(kit.timber.fence));
      } else if (t.roof === "crenel") {
        if ((x + z) % 2 === 0 || isShaft) {
          w.set(x, t.deck + 1, z, mc(kit.base.full));
          if ((x + z) % 4 === 0 && !isShaft) w.set(x, t.deck + 2, z, slabState(kit.base.slab));
        } else w.set(x, t.deck + 1, z, mc(wallBlock));
      }
      continue;
    }
    for (let y = yf; y < t.base; y++) w.set(x, y, z, mc(waterSafe(ctx, x, y, z, kit.base.full)));
    for (const f of floors) {
      if (f === t.base) w.set(x, f, z, mc(waterSafe(ctx, x, f, z, planks)));
      else if (x !== shaft[0] || z !== shaft[1]) w.set(x, f, z, mc(planks));
    }
    if (x === shaft[0] && z === shaft[1]) for (let y = t.base + 1; y <= t.deck + 1; y++) w.set(x, y, z, ladderState(inward));
  }

  if (t.timber || t.roof === "cone") roof(ctx, t, kit, seed);
  if (t.banner) {
    const bx = sx + outStep[0], bz = sz + outStep[1], y = t.deck - 3;
    if (ctx.waterY(bx, bz) === undefined && y > t.base + 1) w.set(bx, y, bz, wallBanner(kit.banner, t.out), true);
  }
}

/** Stacked discs: stairs on the rim, solid inside, shrinking by one block a layer up to a finial. */
function roof(ctx: CompileCtx, t: Tower, kit: StyleKit, seed: number) {
  const w = ctx.w, win = w.window;
  const fam = t.timber ? { full: kit.timber.planks, stairs: kit.timber.stairs } : kit.roofs[Math.floor(hash(seed, 0x91) * kit.roofs.length)]!;
  const start = t.timber ? t.top + 4 : t.top + 1;
  const outer = t.R + 1.3;
  const x0 = Math.floor(t.cx - outer - 1), x1 = Math.floor(t.cx + outer + 1), z0 = Math.floor(t.cz - outer - 1), z1 = Math.floor(t.cz + outer + 1);
  if (x1 < win.minX || x0 > win.maxX || z1 < win.minZ || z0 > win.maxZ) return;
  let topY = start;
  for (let k = 0; outer - k > 0.4; k++) {
    const rho = outer - k, y = start + k;
    topY = y;
    for (let x = Math.max(x0, win.minX); x <= Math.min(x1, win.maxX); x++) for (let z = Math.max(z0, win.minZ); z <= Math.min(z1, win.maxZ); z++) {
      const dx = x + 0.5 - t.cx, dz = z + 0.5 - t.cz, n = norm(t, dx, dz);
      if (n > rho) continue;
      if (n > rho - 1 && n > 0.9) w.set(x, y, z, stairState(fam.stairs, facingToward(-dx, -dz)));
      else w.set(x, y, z, mc(fam.full));
    }
  }
  const cx = Math.floor(t.cx), cz = Math.floor(t.cz);
  w.set(cx, topY + 1, cz, mc(kit.timber.fence));
  w.set(cx, topY + 2, cz, mc(kit.timber.fence));
  w.set(cx, topY + 3, cz, lampBlock(kit));
}
