import { VoxelWriter } from "../writer.js";
import { PlanRaster } from "../raster.js";
import { Heightfield } from "../terrain.js";
import { makeCtx, type CompileCtx } from "../ctx.js";
import type { MasterPlan, BuildingEl } from "../plan.js";
import { type V2, rasterPolygon } from "../geo.js";
import { kitOf } from "../materials.js";
import { renderOpsIso } from "../preview.js";
import { type BuildingSpec } from "./schema.js";
import { compileBuilding } from "./compile.js";
import { footprintPolygon } from "./geometry.js";

/** A flat test world with a raster and a writer; every building in the tests and previews is compiled in one of these. */
export interface TestWorld {
  w: VoxelWriter;
  ctx: CompileCtx;
  hf: Heightfield;
  raster: PlanRaster;
  ground: number;
  els: BuildingEl[];
}

export function makeWorld(opts: { size?: number; seed?: number; kit?: string; preset?: "flat" | "hills" | "coast" | "valley"; origin?: number } = {}): TestWorld {
  const size = opts.size ?? 96, o = opts.origin ?? 0, seed = opts.seed ?? 7;
  const hf = Heightfield.synthetic({ seed, minX: o, minZ: o, width: size, depth: size, preset: opts.preset ?? "flat" });
  const raster = new PlanRaster({ minX: o, minZ: o, maxX: o + size - 1, maxZ: o + size - 1 });
  const w = new VoxelWriter({ minX: o, minZ: o, maxX: o + size - 1, maxZ: o + size - 1 });
  const els: BuildingEl[] = [];
  const plan = { version: 1, id: "test-world", name: "Test", archetype: "test", concept: "t", seed, revision: 0, center: [o + size / 2, o + size / 2], radius: size / 2, kit: opts.kit ?? "timber_town", districts: [], elements: els, gates: [], chronicle: [] } as unknown as MasterPlan;
  const ctx = makeCtx(plan, raster, hf, w);
  const ground = hf.groundAt(o + 1, o + 1);
  w.layer = "fabric";
  for (let x = o; x < o + size; x++) for (let z = o; z < o + size; z++) {
    const g = ctx.ground(x, z);
    w.set(x, g, z, "minecraft:grass_block");
    for (let y = g - 1; y >= g - 3; y--) w.set(x, y, z, "minecraft:dirt");
  }
  w.layer = "structure";
  return { w, ctx, hf, raster, ground, els };
}

/** Add a building element, claim its footprint in the raster and compile it. */
export function placeBuilding(world: TestWorld, spec: BuildingSpec, at: V2, yaw: number, pad?: number): BuildingEl {
  const poly = footprintPolygon(spec, at, yaw);
  const el = { id: `b${world.els.length}`, priority: 50, type: "building", at, yaw, poly, spec, pad } as unknown as BuildingEl;
  const index = world.els.push(el) - 1;
  rasterPolygon(poly, (x, z) => world.raster.setSurface(x, z, "building", index));
  compileBuilding(el, world.ctx);
  return el;
}

export function renderWorld(world: TestWorld, size = 1400): Uint8Array {
  return renderOpsIso(world.w, { views: ["sw"], maxSize: size });
}
export { kitOf };
