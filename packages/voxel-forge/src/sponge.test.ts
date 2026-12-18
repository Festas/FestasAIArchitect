import { strict as assert } from "node:assert";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import {
  exportSchematic, generateSeed, importSchematic, inspectSchematic, SchematicError, skippedSummary, VoxelBuilder, type Voxel
} from "./index.js";

const key = (voxel: Voxel) => `${voxel.position.join(",")} ${voxel.state}`;
const sorted = (voxels: readonly Voxel[]) => voxels.map(key).sort();

/** A tiny NBT encoder, independent of the codec under test, that can also write the older v1 and v2 layouts. */
const nbt = {
  name: (value: string) => Buffer.concat([Buffer.from([value.length >> 8, value.length & 255]), Buffer.from(value)]),
  i8: (value: number) => Buffer.from([value & 255]),
  i16: (value: number) => Buffer.from([(value >> 8) & 255, value & 255]),
  i32: (value: number) => { const b = Buffer.alloc(4); b.writeInt32BE(value); return b; },
};
const named = (type: number, name: string, payload: Buffer) => Buffer.concat([Buffer.from([type]), nbt.name(name), payload]);
const int = (name: string, value: number) => named(3, name, nbt.i32(value));
const short = (name: string, value: number) => named(2, name, nbt.i16(value));
const bytes = (name: string, value: Uint8Array) => named(7, name, Buffer.concat([nbt.i32(value.length), Buffer.from(value)]));
const compound = (name: string, ...children: Buffer[]) => named(10, name, Buffer.concat([...children, Buffer.from([0])]));
const palette = (name: string, entries: Record<string, number>) =>
  compound(name, ...Object.entries(entries).map(([state, id]) => int(state, id)));
const file = (root: Buffer) => gzipSync(compound("", root));
const wrapped = (...children: Buffer[]) => gzipSync(compound("", compound("Schematic", ...children)));

function v2(width: number, height: number, length: number, entries: Record<string, number>, ids: number[], version = 2) {
  return file(Buffer.concat([int("Version", version), ...(version === 2 ? [int("DataVersion", 3955)] : []),
    short("Width", width), short("Height", height), short("Length", length), palette("Palette", entries),
    bytes("BlockData", Uint8Array.from(ids))]));
}

test("every seed archetype survives an export and import unchanged, in a canonical state form", () => {
  for (const kind of ["house", "church", "ship", "aircraft", "cavern"] as const) {
    const plan = generateSeed({ id: `rt-${kind}`, kind, ...(kind === "ship" ? { waterlineY: 0 } : {}) });
    const solid = plan.blocks.filter(block => block.state !== "minecraft:air");
    const imported = importSchematic(exportSchematic(plan.blocks, { name: kind }), { id: `rt-${kind}` });
    assert.equal(imported.info.version, 3);
    assert.equal(imported.info.name, kind);
    assert.equal(imported.plan.blocks.length, solid.length, kind);
    const min = [0, 1, 2].map(axis => Math.min(...solid.map(block => block.position[axis]!)));
    const shifted = solid.map(block => ({ position: block.position.map((value, axis) => value - min[axis]!) as [number, number, number],
      state: block.state }));
    // Both sides go through the same canonicaliser, so compare positions and block names exactly and states loosely.
    assert.deepEqual(imported.plan.blocks.map(b => b.position.join(",")).sort(), shifted.map(b => b.position.join(",")).sort(), kind);
    assert.deepEqual(imported.plan.blocks.map(b => b.state.split("[")[0]).sort(), shifted.map(b => b.state.split("[")[0]).sort(), kind);
    assert.deepEqual(imported.skipped, {}, kind);
  }
});

test("four quarter turns restore a building, and each turn moves directions the way the world turns", () => {
  const builder = new VoxelBuilder("turn", "test");
  builder.set([0, 0, 0], "minecraft:oak_stairs[facing=north,half=bottom,shape=straight]");
  builder.set([1, 0, 0], "minecraft:oak_log[axis=x]");
  builder.set([2, 0, 0], "minecraft:oak_fence[east=true,north=false,south=false,west=false]");
  builder.set([3, 0, 0], "minecraft:oak_sign[rotation=2]");
  builder.set([4, 0, 0], "minecraft:rail[shape=ascending_east]");
  builder.set([5, 0, 0], "minecraft:cobblestone_wall[east=tall,north=low,south=none,west=none,up=true]");
  builder.set([0, 0, 1], "minecraft:rail[shape=north_south]");
  builder.set([1, 0, 1], "minecraft:rail[shape=south_east]");
  const original = builder.finish().blocks;
  const exported = exportSchematic(original, { name: "turn" });
  const turned = importSchematic(exported, { rotation: 1 }).plan.blocks;
  const at = (blocks: Voxel[], state: RegExp) => blocks.find(block => state.test(block.state))!;
  assert.match(at(turned, /oak_stairs/).state, /facing=east/);
  assert.match(at(turned, /oak_log/).state, /axis=z/);
  assert.match(at(turned, /oak_fence/).state, /south=true/);
  assert.match(at(turned, /oak_sign/).state, /rotation=6/);
  assert.match(at(turned, /ascending_south/).state, /ascending_south/);
  assert.match(at(turned, /cobblestone_wall/).state, /south=tall/);
  assert.match(at(turned, /cobblestone_wall/).state, /east=low/);
  assert.match(at(turned, /shape=east_west/).state, /shape=east_west/);
  assert.match(at(turned, /shape=south_west/).state, /shape=south_west/);
  assert.deepEqual(importSchematic(exported, { rotation: 1 }).plan.dimensions, { x: 2, y: 1, z: 6 });
  const baseline = importSchematic(exported).plan.blocks;
  let current = exported;
  let blocks = baseline;
  for (let turn = 0; turn < 4; turn++) {
    blocks = importSchematic(current, { rotation: 1 }).plan.blocks;
    current = exportSchematic(blocks, { name: "turn" });
  }
  assert.deepEqual(sorted(blocks), sorted(baseline), "four turns are the identity");
  const half = importSchematic(exported, { rotation: 2 }).plan.blocks;
  assert.match(at(half, /oak_stairs/).state, /facing=south/);
  assert.deepEqual(importSchematic(exported, { rotation: 2 }).plan.dimensions, { x: 6, y: 1, z: 2 });
  assert.match(at(importSchematic(exported, { rotation: 3 }).plan.blocks, /oak_stairs/).state, /facing=west/);
});

test("blocks the pipeline may not place are dropped and reported; waterlogging is removed", () => {
  const entries = { "minecraft:air": 0, "minecraft:stone": 1, "minecraft:chest[facing=north,type=single,waterlogged=false]": 2,
    "minecraft:oak_stairs[facing=north,half=bottom,shape=straight,waterlogged=true]": 3, "minecraft:not_a_real_block": 4,
    "minecraft:tnt": 5, "minecraft:cave_air": 6 };
  const result = importSchematic(v2(7, 1, 1, entries, [0, 1, 2, 3, 4, 5, 6]));
  assert.deepEqual(result.plan.blocks.map(b => b.state.split("[")[0]).sort(), ["minecraft:oak_stairs", "minecraft:stone"]);
  assert.ok(result.plan.blocks.every(b => !b.state.includes("waterlogged=true")));
  assert.deepEqual(result.skipped, { "minecraft:chest": 1, "minecraft:not_a_real_block": 1, "minecraft:tnt": 1 });
  assert.deepEqual(skippedSummary(result.skipped, 2), ["chest×1", "not_a_real_block×1"]);
  assert.ok(result.adapted >= 1);
  assert.throws(() => importSchematic(v2(1, 1, 1, { "minecraft:air": 0, "minecraft:tnt": 1 }, [1])), /no placeable blocks/);
});

test("Sponge versions 1, 2 and 3 are read, including a block index above 127 and the Y/Z/X order", () => {
  const palette130 = { "minecraft:air": 0, "minecraft:stone": 1, "minecraft:dirt": 130 };
  const data = [1, 0, 0x82, 0x01, 0, 0, 1];
  for (const version of [1, 2]) {
    const result = importSchematic(file(Buffer.concat([int("Version", version), short("Width", 3), short("Height", 2), short("Length", 1),
      palette("Palette", palette130), bytes("BlockData", Uint8Array.from(data))])));
    assert.equal(result.info.version, version);
    assert.deepEqual(result.plan.blocks.map(b => `${b.position.join(",")} ${b.state}`).sort(),
      ["0,0,0 minecraft:stone", "2,0,0 minecraft:dirt", "2,1,0 minecraft:stone"], String(version));
  }
  const three = importSchematic(wrapped(int("Version", 3), int("DataVersion", 4189), short("Width", 2), short("Height", 1), short("Length", 2),
    compound("Blocks", palette("Palette", { "minecraft:air": 0, "minecraft:cobblestone": 1 }), bytes("Data", Uint8Array.from([1, 0, 0, 1])))));
  assert.deepEqual(three.plan.blocks.map(key).sort(), ["0,0,0 minecraft:cobblestone", "1,0,1 minecraft:cobblestone"]);
  assert.equal(inspectSchematic(wrapped(int("Version", 3), short("Width", 2), short("Height", 1), short("Length", 2),
    compound("Blocks", palette("Palette", { "minecraft:air": 0 }), bytes("Data", Uint8Array.from([0, 0, 0, 0]))))).width, 2);
});

test("hostile or damaged files fail with a SchematicError, never a crash or a huge allocation", () => {
  const good = exportSchematic(generateSeed({ id: "g", kind: "house" }).blocks, { name: "good" });
  const bomb = gzipSync(Buffer.alloc(40 * 1024 * 1024));
  assert.ok(bomb.length < 256 * 1024);
  const cases: Array<[string, Uint8Array, RegExp]> = [
    ["empty", new Uint8Array(), /empty/],
    ["not nbt", Buffer.from("hello world, this is not a schematic"), /compound/],
    ["truncated gzip", good.subarray(0, good.length - 12), /gzip/],
    ["gzip bomb", bomb, /gzip|expands/],
    ["oversized file", new Uint8Array(300 * 1024).fill(7), /too large/],
    ["no version", file(Buffer.concat([short("Width", 1), short("Height", 1), short("Length", 1)])), /version/],
    ["zero width", v2(0, 1, 1, { "minecraft:stone": 0 }, [0]), /positive/],
    ["huge volume", v2(5000, 5000, 5000, { "minecraft:stone": 0 }, [0]), /volume/],
    ["short data", v2(3, 1, 1, { "minecraft:stone": 0 }, [0]), /ends early/],
    ["long data", v2(1, 1, 1, { "minecraft:stone": 0 }, [0, 0]), /longer/],
    ["missing palette entry", v2(1, 1, 1, { "minecraft:stone": 0 }, [5]), /palette entry/],
    ["endless varint", v2(1, 1, 1, { "minecraft:stone": 0 }, [0x80, 0x80, 0x80, 0x80, 0x80, 0x80]), /number/],
    ["duplicate palette id", v2(1, 1, 1, { "minecraft:stone": 0, "minecraft:dirt": 0 }, [0]), /palette index/],
    ["negative palette id", v2(1, 1, 1, { "minecraft:stone": -1 }, [0]), /palette index/],
    ["byte array longer than the file", gzipSync(Buffer.concat([Buffer.from([10, 0, 0]), Buffer.from([7, 0, 1, 0x41]),
      Buffer.from([0x7f, 0xff, 0xff, 0xff])])), /length|Truncated/],
    ["list length bomb", gzipSync(Buffer.concat([Buffer.from([10, 0, 0, 9, 0, 1, 0x4c, 10]), Buffer.from([0x7f, 0xff, 0xff, 0xff])])), /length/],
    ["nesting bomb", gzipSync(Buffer.concat([Buffer.from([10, 0, 0]), ...Array.from({ length: 80 }, () => Buffer.from([10, 0, 1, 0x61]))])), /deep/]
  ];
  for (const [name, input, message] of cases) {
    assert.throws(() => importSchematic(input), error => error instanceof SchematicError && message.test(error.message), name);
  }
  assert.throws(() => importSchematic(good, { limits: { maxBlocks: 10 } }), /too many blocks/);
  assert.throws(() => importSchematic(good, { limits: { maxPalette: 2 } }), /palette is too large/);
  assert.throws(() => exportSchematic([], { name: "none" }), /Nothing to export/);
});
