import type { Bounds } from "./geo.js";
import { type StyleKit, kitOf } from "./materials.js";
import { pointInPolygon } from "./geo.js";
import type { MasterPlan } from "./plan.js";
import { PlanRaster, type SurfaceKind } from "./raster.js";
import { Rng, seedOf } from "./rng.js";
import type { Heightfield } from "./terrain.js";
import type { VoxelWriter } from "./writer.js";

/** Everything a rasterizer may read while writing one window of blocks. */
export interface CompileCtx {
  readonly w: VoxelWriter;
  readonly plan: MasterPlan;
  readonly raster: PlanRaster;
  readonly hf: Heightfield;
  /** y of the top surface block after grading (natural ground where the plan leaves the terrain alone). */
  ground(x: number, z: number): number;
  natural(x: number, z: number): number;
  surface(x: number, z: number): SurfaceKind;
  /** Index into plan.elements of the element that owns the column, or -1. */
  owner(x: number, z: number): number;
  /** Natural water surface y, if the column is wet. */
  waterY(x: number, z: number): number | undefined;
  /** Style kit of the district containing the column, else the plan's kit. */
  kitAt(x: number, z: number): StyleKit;
  /** Independent deterministic stream for a labelled sub-task of this plan. */
  rng(label: string | number): Rng;
}

export function makeCtx(plan: MasterPlan, raster: PlanRaster, hf: Heightfield, w: VoxelWriter): CompileCtx {
  const base = kitOf(plan.kit);
  const districts = plan.districts.map(d => ({ d, kit: kitOf(d.kit), box: polyBounds(d.poly) }));
  return {
    w, plan, raster, hf,
    ground: (x, z) => raster.targetAt(x, z) ?? hf.groundAt(x, z),
    natural: (x, z) => hf.groundAt(x, z),
    surface: (x, z) => raster.surfaceAt(x, z),
    owner: (x, z) => raster.ownerAt(x, z),
    waterY: (x, z) => hf.waterAt(x, z),
    kitAt: (x, z) => {
      for (const { d, kit, box } of districts) {
        if (x >= box.minX && x <= box.maxX && z >= box.minZ && z <= box.maxZ && pointInPolygon([x + 0.5, z + 0.5], d.poly)) return kit;
      }
      return base;
    },
    rng: label => new Rng(plan.seed ^ seedOf(String(label)))
  };
}
function polyBounds(poly: readonly (readonly [number, number])[]): Bounds {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const [x, z] of poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  return { minX, minZ, maxX, maxZ };
}
