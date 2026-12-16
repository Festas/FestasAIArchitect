import assert from "node:assert/strict";
import test from "node:test";
import type { Position } from "@festas/shared";
import { visionScore } from "./recipe.js";

test("projected views distinguish depth and material but ignore hidden interiors and log axes", () => {
  const blocks = Array.from({ length: 27 }, (_, i) => ({
    position: [i % 3, Math.floor(i / 9), Math.floor(i / 3) % 3] as Position, state: "minecraft:oak_log[axis=y]"
  }));
  assert.equal(visionScore(blocks, () => undefined), 0);
  assert.equal(visionScore(blocks, () => "stone"), 0);
  assert.equal(visionScore(blocks, p => p.join() === "1,1,1" ? "stone" : "oak_log"), 1);
  const damaged = visionScore(blocks, p => p.join() === "1,1,0" ? undefined : "minecraft:oak_log[axis=x]");
  assert.ok(damaged > 0 && damaged < 1);
  assert.equal(visionScore([], () => "oak_log"), 0);
});
