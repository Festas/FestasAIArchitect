import type { CompileCtx } from "../ctx.js";
import { type V2, boundsOf, rad, rotate } from "../geo.js";
import { kitOf } from "../materials.js";
import type { BuildingEl } from "../plan.js";
import { Rng, seedOf } from "../rng.js";
import { shapePolygon } from "./geometry.js";
import type { Build } from "./kernel/build.js";
import { NO_ROOF, paletteFor } from "./kernel/build.js";
import { BlockBuf } from "./kernel/buf.js";
import { buildBody, decorateWindows, placeDoors, planDoors } from "./kernel/walls.js";
import { buildRoofs } from "./kernel/roof.js";
import { buildInterior } from "./kernel/interior.js";
import { buildFeatures } from "./kernel/features.js";
import { buildYard } from "./kernel/yard.js";
import { ruinCollapse, ruinDecor } from "./kernel/ruin.js";
import { foundations, propElevated, pruneFloating, waterSafe } from "./kernel/finish.js";
import { type Grid, Part } from "./kernel/model.js";

const MARGIN = 10;

/**
 * Write the blocks of one building into `ctx.w` (the writer ignores columns outside its window).
 * The floor block sits at `el.pad`; walkers stand at pad+1.
 */
export function compileBuilding(el: BuildingEl, ctx: CompileCtx): void {
  const B = prepare(el, ctx);
  planDoors(B);
  buildBody(B);
  buildRoofs(B);
  placeDoors(B);
  decorateWindows(B);
  buildInterior(B);
  buildFeatures(B);
  buildYard(B);
  foundations(B);
  propElevated(B);
  ruinCollapse(B);
  pruneFloating(B);
  ruinDecor(B);
  waterSafe(B);
  B.buf.flush(ctx.w);
}

/** Resolve the placement: part centres and yaws, the world grid, the block buffer and the lookup helpers. */
export function prepare(el: BuildingEl, ctx: CompileCtx): Build {
  const spec = el.spec, kit = kitOf(spec.kit), yaw = rad(el.yaw);
  const pad = el.pad ?? ctx.ground(Math.floor(el.at[0]), Math.floor(el.at[1]));
  const centres = spec.volumes.map(v => {
    const o = rotate([v.at[0], v.at[1]], yaw);
    return [el.at[0] + o[0], el.at[1] + o[1]] as V2;
  });
  const main = spec.volumes[0]!, mainYaw = yaw + rad(main.yaw);
  const turns = mainYaw / (Math.PI / 2), quarter = Math.abs(turns - Math.round(turns)) * 90;
  if (quarter < 2) {
    const c = centres[0]!, cs = Math.cos(mainYaw), sn = Math.sin(mainYaw);
    const b = boundsOf(shapePolygon(main.shape).map(p => [c[0] + cs * p[0] - sn * p[1], c[1] + sn * p[0] + cs * p[1]] as V2));
    const dx = Math.round(b.minX) - b.minX, dz = Math.round(b.minZ) - b.minZ;
    for (const c2 of centres) { c2[0] += dx; c2[1] += dz; }
  }
  const world: V2[] = [];
  spec.volumes.forEach((v, i) => {
    const t = yaw + rad(v.yaw), c = centres[i]!, cs = Math.cos(t), sn = Math.sin(t);
    for (const p of shapePolygon(v.shape)) world.push([c[0] + cs * p[0] - sn * p[1], c[1] + sn * p[0] + cs * p[1]]);
  });
  const bb = boundsOf(world);
  const grid: Grid = { x0: Math.floor(bb.minX) - MARGIN, z0: Math.floor(bb.minZ) - MARGIN, w: Math.ceil(bb.maxX) - Math.floor(bb.minX) + 2 * MARGIN + 1, d: Math.ceil(bb.maxZ) - Math.floor(bb.minZ) + 2 * MARGIN + 1 };
  const parts = spec.volumes.map((v, i) => new Part(i, v, centres[i]![0], centres[i]![1], yaw + rad(v.yaw), grid, pad));
  const pals = spec.volumes.map((v, i) => paletteFor(spec, kit, v, i));
  const n = grid.w * grid.d;
  const gnd = new Int16Array(n), nat = new Int16Array(n), wetMap = new Uint8Array(n), fp = new Uint8Array(n);
  let lo = pad, hi = pad;
  for (let z = 0; z < grid.d; z++) for (let x = 0; x < grid.w; x++) {
    const i = z * grid.w + x, wx = grid.x0 + x, wz = grid.z0 + z;
    gnd[i] = ctx.ground(wx, wz);
    nat[i] = ctx.natural(wx, wz);
    wetMap[i] = ctx.waterY(wx, wz) !== undefined ? 1 : 0;
    lo = Math.min(lo, gnd[i]!, nat[i]!);
    hi = Math.max(hi, gnd[i]!);
  }
  for (const p of parts) for (const m of p.masks) for (let i = 0; i < n; i++) if (m[i] === 1) fp[i] = 1;
  const topOf = Math.max(...parts.map(p => p.top)), reach = Math.max(...parts.map(p => Math.max(...p.polys[0]!.map(q => Math.hypot(q[0], q[1])))));
  const buf = new BlockBuf(grid.x0, Math.max(lo - 2, pad - 40), grid.z0, grid.x0 + grid.w - 1, Math.max(hi, topOf) + 24 + Math.ceil(reach * 4.5), grid.z0 + grid.d - 1);
  const B: Build = {
    el, spec, ctx, kit, buf, grid, parts, pals, pad, self: ctx.owner(Math.floor(el.at[0]), Math.floor(el.at[1])),
    roofTop: new Int16Array(n).fill(NO_ROOF), doors: [], windows: [], reserved: new Set(),
    rng: label => new Rng(spec.seed ^ seedOf(label)),
    ground: (x, z) => gnd[(z - grid.z0) * grid.w + (x - grid.x0)] ?? pad,
    natural: (x, z) => nat[(z - grid.z0) * grid.w + (x - grid.x0)] ?? pad,
    wet: (x, z) => wetMap[(z - grid.z0) * grid.w + (x - grid.x0)] === 1,
    occ: (y, x, z) => {
      if (x < grid.x0 || z < grid.z0 || x >= grid.x0 + grid.w || z >= grid.z0 + grid.d) return false;
      const c = (z - grid.z0) * grid.w + (x - grid.x0);
      for (const p of parts) if (y >= p.y0 && y <= p.top && p.masks[Math.min(p.floors - 1, Math.floor((y - p.y0) / p.fh))]![c] === 1) return true;
      return false;
    },
    cell: (x, z) => (z - grid.z0) * grid.w + (x - grid.x0),
    inGrid: (x, z) => x >= grid.x0 && z >= grid.z0 && x < grid.x0 + grid.w && z < grid.z0 + grid.d,
    part: id => parts.find(p => p.v.id === id),
    footprint: (x, z) => x >= grid.x0 && z >= grid.z0 && x < grid.x0 + grid.w && z < grid.z0 + grid.d && fp[(z - grid.z0) * grid.w + (x - grid.x0)] === 1
  };
  return B;
}
