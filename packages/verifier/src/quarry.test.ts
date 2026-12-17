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

test("quarry rejects depths without room for retreat and walks contiguous rows", () => {
  const zone: SnapshotBounds = { world: "world", min: [0, 60, 0], max: [20, 70, 20] };
  assert.throws(() => planQuarryTerraces({ ...zone, max: [4, 63, 6] }, zone), /bounds/);
  const path = planQuarryTerraces({ ...zone, max: [6, 63, 6] }, zone);
  for (const [i, [x, y, z]] of path.entries()) {
    const previous = path[i - 1];
    if (previous?.[1] === y) assert.equal(Math.abs(x - previous[0]) + Math.abs(z - previous[2]), 1);
  }
});

test("mirrored approaches start on the selected side without changing the excavated volume", () => {
  const parcel: SnapshotBounds = { world: "world", min: [0,60,0], max: [6,63,8] };
  const original = planQuarryTerraces(parcel, parcel);
  const mirrored = planQuarryTerraces(parcel, parcel, 3);
  assert.deepEqual(original[0], [1,63,1]);
  assert.deepEqual(mirrored[0], [5,63,7]);
  assert.deepEqual(new Set(mirrored.map(String)), new Set(original.map(String)));
});
