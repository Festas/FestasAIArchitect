import { boundsOf, boundsOverlap, expandBounds, type Bounds, Path } from "./geo.js";
import { makeCtx } from "./ctx.js";
import { compileBuilding } from "./buildings/index.js";
import { compileField, compileGround, compileGrove, compilePark, compilePlaza, compileRoad, compileWall } from "./fabric/index.js";
import { compileMonument } from "./monuments/index.js";
import type { Element, MasterPlan } from "./plan.js";
import type { PlanRaster } from "./raster.js";
import type { Heightfield } from "./terrain.js";
import { VoxelWriter } from "./writer.js";

/** Extent of an element in blocks including the margin in which it writes (lamps, yards, towers, overhangs). */
export function elementBounds(el: Element): Bounds {
  switch (el.type) {
    case "road": return expandBounds(new Path(el.path.map(p => [p[0], p[1]])).bounds(), el.width / 2 + 6);
    case "wall": return expandBounds(boundsOf(el.path.map(p => [p[0], p[1]] as [number, number])), el.thickness + (el.towers?.radius ?? 0) + 6);
    case "building": return expandBounds(boundsOf(el.poly.map(p => [p[0], p[1]] as [number, number])), 12);
    case "monument": return expandBounds(boundsOf(el.poly.map(p => [p[0], p[1]] as [number, number])), 10);
    default: return expandBounds(boundsOf(el.poly.map(p => [p[0], p[1]] as [number, number])), 6);
  }
}

/**
 * Compile one rectangular window of the graded plan into blocks, in layers: ground surfaces and road furniture
 * ("fabric"), buildings and monuments ("structure"), trees and decoration ("detail"). Deterministic: compiling
 * two overlapping windows yields identical blocks in the overlap.
 */
export function compileWindow(plan: MasterPlan, raster: PlanRaster, hf: Heightfield, window: Bounds): VoxelWriter {
  const w = new VoxelWriter(window);
  const ctx = makeCtx(plan, raster, hf, w);
  w.layer = "fabric";
  compileGround(ctx);
  const order = plan.elements.map((el, index) => ({ el, index })).sort((a, b) => a.el.priority - b.el.priority || a.index - b.index);
  const area = expandBounds(window, 0);
  for (const { el } of order) {
    if (!boundsOverlap(elementBounds(el), area)) continue;
    w.layer = el.type === "building" || el.type === "monument" ? "structure" : "fabric";
    switch (el.type) {
      case "road": compileRoad(el, ctx); break;
      case "wall": w.layer = "structure"; compileWall(el, ctx); break;
      case "plaza": compilePlaza(el, ctx); break;
      case "field": compileField(el, ctx); break;
      case "grove": w.layer = "detail"; compileGrove(el, ctx); break;
      case "park": compilePark(el, ctx); break;
      case "building": compileBuilding(el, ctx); break;
      case "monument": compileMonument(el, ctx); break;
      case "terrace": break;
    }
  }
  w.connect();
  w.settle();
  return w;
}
