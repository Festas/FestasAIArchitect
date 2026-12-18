import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { blockColor, renderIso, type RenderBlock } from "./render.js";

const header = (png: Uint8Array) => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20), type: String.fromCharCode(...png.slice(12, 16)) };
};
const house: RenderBlock[] = [];
for (let x = 0; x < 6; x++) for (let z = 0; z < 5; z++) for (let y = 0; y < 4; y++) {
  if (y === 0 || x === 0 || x === 5 || z === 0 || z === 4) {
    house.push({ position: [x, y, z], state: y === 3 && x === 2 ? "minecraft:glass_pane" : "minecraft:stone_bricks" });
  }
}
house.push({ position: [2, 4, 2], state: "minecraft:oak_stairs[facing=north,half=bottom]" });
house.push({ position: [3, 4, 2], state: "minecraft:lantern[hanging=false]" });

test("renders a valid, deterministic PNG with two views by default", () => {
  const png = renderIso(house);
  assert.deepEqual([...png.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { width, height, type } = header(png);
  assert.equal(type, "IHDR");
  assert.ok(width <= 768 && width > 600, `width ${width}`);
  assert.ok(height > 50 && height <= 768);
  assert.deepEqual(renderIso(house), png);
  const single = header(renderIso(house, { views: ["nw"], maxSize: 256 }));
  assert.ok(single.width <= 256);
  // IDAT inflates to exactly one filter byte plus RGB per row.
  const length = new DataView(png.buffer, png.byteOffset).getUint32(33);
  assert.equal(inflateSync(png.slice(41, 41 + length)).length, (width * 3 + 1) * height);
});

test("empty and air-only input yields a small sky image; invalid input is rejected", () => {
  for (const blocks of [[], [{ position: [0, 0, 0] as [number, number, number], state: "minecraft:air" }]]) {
    const { width, height } = header(renderIso(blocks));
    assert.ok(width > 0 && height > 0);
  }
  assert.throws(() => renderIso([{ position: [0.5, 0, 0], state: "stone" }]));
  assert.throws(() => renderIso(house, { maxSize: 10 }));
  assert.throws(() => renderIso(house, { views: ["up" as "ne"] }));
});

test("colour table covers common families with keyword fallbacks and translucent glass", () => {
  assert.notDeepEqual(blockColor("minecraft:spruce_planks")?.rgb, blockColor("minecraft:birch_planks")?.rgb);
  assert.ok(blockColor("minecraft:red_stained_glass_pane")!.alpha < 1);
  assert.deepEqual(blockColor("minecraft:red_wool")?.rgb, blockColor("minecraft:red_carpet")?.rgb);
  assert.equal(blockColor("minecraft:air"), undefined);
  assert.ok(blockColor("minecraft:some_future_stone_tiles"));
});

test("renders 40k blocks quickly", () => {
  const blocks: RenderBlock[] = [];
  const states = ["minecraft:stone_bricks", "minecraft:oak_planks", "minecraft:glass", "minecraft:spruce_stairs[facing=east]"];
  for (let x = 0; x < 40; x++) for (let z = 0; z < 40; z++) for (let y = 0; y < 25; y++) {
    blocks.push({ position: [x, y, z], state: states[(x * 7 + y * 3 + z) % states.length] });
  }
  const start = performance.now();
  const png = renderIso(blocks);
  assert.ok(performance.now() - start < 1_500, `took ${performance.now() - start} ms`);
  assert.ok(header(png).width <= 768);
});
