import assert from "node:assert/strict";
import test from "node:test";
import { Grid } from "./voxel-kit.js";
import { Furnisher, INTERIOR_MATERIALS } from "./interior.js";
import { validateState } from "./block-states.js";

test("interior materials are valid, non-container 1.21.4 blocks", () => {
  for (const name of INTERIOR_MATERIALS) validateState(name);
  assert.ok(!INTERIOR_MATERIALS.some(n => /chest|barrel|_bed$|sign|furnace|smoker|lectern|campfire|shulker|hopper|dispenser|dropper|brewing|decorated_pot|bell/.test(n)));
});

test("furnisher keeps walkways, ladder shafts and windows clear", () => {
  const g = new Grid();
  g.set(0, 2, 2, "glass_pane");
  const f = new Furnisher(g, { x0: 1, x1: 5, z0: 1, z1: 5, floor: 0, ceiling: 4 }, 1, "oak");
  f.reserve(3, 3);
  f.reserve(4, 4, true);
  assert.equal(f.one(3, 1, 3, "oak_fence"), false);
  assert.equal(f.one(3, 1, 3, "red_carpet"), true);
  assert.equal(f.one(4, 1, 4, "red_carpet"), false);
  assert.equal(f.one(1, 2, 2, "bookshelf"), false, "window");
  assert.equal(f.one(1, 1, 2, "bookshelf"), true, "below the window");
  assert.equal(f.one(1, 4, 1, "bookshelf"), false, "ceiling");
  assert.equal(f.place([[2, 1, 2, "oak_fence"], [6, 1, 2, "oak_fence"]]), false, "all or nothing");
  assert.equal(g.get(2, 1, 2), undefined);
});
