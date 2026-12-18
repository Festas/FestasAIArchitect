import assert from "node:assert/strict";
import test from "node:test";
import { didYouMean, editDistance } from "./suggest.js";

test("edit distance counts a swap of neighbours as one step and stops early", () => {
  assert.equal(editDistance("stone", "stoen"), 1);
  assert.equal(editDistance("oak_plank", "oak_planks"), 1);
  assert.equal(editDistance("kitten", "sitting"), 3);
  assert.ok(editDistance("a".repeat(40), "b".repeat(40), 2) > 2);
});

const BLOCKS = ["oak_planks", "oak_stairs", "stone_bricks", "mossy_cobblestone", "cobblestone", "spruce_planks", "glass_pane"];

test("a near miss is repaired from the allowed names, a stranger is not", () => {
  assert.deepEqual(didYouMean("minecraft:oak_plank", BLOCKS), ["oak_planks"]);
  assert.deepEqual(didYouMean("Stone Brick", BLOCKS), ["stone_bricks"]);
  assert.deepEqual(didYouMean("stoen_bricks", BLOCKS), ["stone_bricks"]);
  assert.deepEqual(didYouMean("mossy_cobble", BLOCKS), ["mossy_cobblestone"]);
  assert.deepEqual(didYouMean("diamond_block", BLOCKS), []);
  assert.deepEqual(didYouMean("ab", BLOCKS), []);
  assert.deepEqual(didYouMean("oak_planks", BLOCKS), ["oak_planks"]);
  assert.deepEqual(didYouMean("oak_plank", BLOCKS, 3), ["oak_planks"], "oak_stairs is too far to be a typo");
});

test("ties resolve alphabetically so a repair never depends on list order", () => {
  assert.deepEqual(didYouMean("oak_plankz", ["spruce_plankz", "oak_planks", "oak_plankx"], 2), ["oak_planks", "oak_plankx"]);
  assert.deepEqual(didYouMean("oak_plankz", ["oak_plankx", "oak_planks"], 2), ["oak_planks", "oak_plankx"]);
});
