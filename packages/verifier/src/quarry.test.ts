import assert from "node:assert/strict";
import test from "node:test";
import type { SnapshotBounds } from "@festas/shared";
import { planQuarryTerraces } from "./quarry.js";

test("quarry preserves the rim and a one-block terrace at each successive depth", () => {
  const parcel: SnapshotBounds = { world: "world", min: [-8, 60, -8], max: [0, 64, 0] };
  const blocks = planQuarryTerraces(parcel, parcel);
  assert.deepEqual([64, 63, 62, 61].map(y => blocks.filter(block => block[1] === y).length), [49, 25, 9, 1]);
  assert.deepEqual(blocks.at(-1), [-4, 61, -4]);
  assert.equal(blocks.some(([x, , z]) => x === -8 || x === 0 || z === -8 || z === 0), false);
  assert.throws(() => planQuarryTerraces(parcel, { ...parcel, world: "other" }), /bounds/);
});
