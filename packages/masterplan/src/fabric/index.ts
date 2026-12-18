/*
 * Ground fabric rasterizers. Every function writes only into ctx.w (columns outside its window are ignored) and
 * is deterministic for a given plan/raster, so any tile of any element can be compiled independently.
 */
export { compileGround } from "./ground.js";
export { compileRoad } from "./road.js";
export { compileWall } from "./wall.js";
export { compilePlaza } from "./plaza.js";
export { compileField } from "./field.js";
export { compileGrove } from "./grove.js";
export { compilePark } from "./park.js";
export { plantTree, TREE_SPECIES, treeReach, sizeForRoom } from "./trees.js";
