import { boundsOf, expandBounds, type Bounds, type V2 } from "../geo.js";
import { makeCtx } from "../ctx.js";
import { MasterPlanSchema, type MasterPlan, type MonumentEl } from "../plan.js";
import { PlanRaster } from "../raster.js";
import { Heightfield } from "../terrain.js";
import { VoxelWriter } from "../writer.js";
import { KITS } from "../materials.js";
import { compileMonument, designMonument, type MonumentDesign } from "./index.js";

export interface FixtureOptions {
  kit?: string;
  size?: number;
  yaw?: number;
  seed?: number;
  at?: V2;
  preset?: "flat" | "hills" | "plains" | "coast";
  params?: Record<string, number | string | boolean>;
  /** Floor level; defaults to the flat ground level. */
  pad?: number;
}
export interface Fixture { plan: MasterPlan; raster: PlanRaster; hf: Heightfield; el: MonumentEl; design: MonumentDesign; window: Bounds; kit: string }

/** A one-monument plan over synthetic terrain, independent of the fitter and the archetypes. */
export function monumentFixture(kind: string, o: FixtureOptions = {}): Fixture {
  const kit = o.kit ?? "timber_town", seed = o.seed ?? 4242, at = o.at ?? [200.4, 300.6] as V2;
  const design = designMonument(kind, { at, yaw: o.yaw ?? 0, kit: KITS[kit]!, seed, size: o.size, params: o.params });
  const box = expandBounds(boundsOf(design.poly), 14);
  const bounds = { minX: Math.floor(box.minX), minZ: Math.floor(box.minZ), maxX: Math.ceil(box.maxX), maxZ: Math.ceil(box.maxZ) };
  const hf = Heightfield.synthetic({ seed, minX: bounds.minX - 24, minZ: bounds.minZ - 24, width: bounds.maxX - bounds.minX + 49, depth: bounds.maxZ - bounds.minZ + 49, preset: o.preset ?? "flat" });
  const raster = new PlanRaster(expandBounds(bounds, 24));
  const level = o.pad ?? hf.groundAt(Math.floor(at[0]), Math.floor(at[1]));
  raster.target.fill(level);
  const plan = MasterPlanSchema.parse({
    version: 1, id: "monument-test", name: "Monument test", archetype: "test", concept: "Fixture", seed, center: at, radius: 100, kit, districts: [],
    elements: [{ id: "mon_one", type: "monument", ...design, pad: o.pad ?? level }]
  });
  return { plan, raster, hf, el: plan.elements[0] as MonumentEl, design, window: bounds, kit };
}

/** Compile just the monument (no ground) into a writer, on the structure layer, and derive connections. */
export function compileFixture(f: Fixture, window: Bounds = f.window): VoxelWriter {
  const w = new VoxelWriter(window);
  const ctx = makeCtx(f.plan, f.raster, f.hf, w);
  w.layer = "structure";
  compileMonument(f.el, ctx);
  w.connect();
  return w;
}
