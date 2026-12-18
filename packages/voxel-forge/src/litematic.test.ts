import { strict as assert } from "node:assert";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { exportLitematic, exportSchematic, generateSeed, importSchematic, SchematicError, type Voxel } from "./index.js";

/** A small NBT encoder written for the test, independent of the codec's own writer. */
const name = (value: string) => Buffer.concat([Buffer.from([value.length >> 8, value.length & 255]), Buffer.from(value)]);
const i32 = (value: number) => { const b = Buffer.alloc(4); b.writeInt32BE(value); return b; };
const named = (type: number, label: string, payload: Buffer) => Buffer.concat([Buffer.from([type]), name(label), payload]);
const int = (label: string, value: number) => named(3, label, i32(value));
const text = (label: string, value: string) => named(8, label, name(value));
const compound = (label: string, ...children: Buffer[]) => named(10, label, Buffer.concat([...children, Buffer.from([0])]));
const bare = (...children: Buffer[]) => Buffer.concat([...children, Buffer.from([0])]);
const list = (label: string, items: Buffer[]) => named(9, label, Buffer.concat([Buffer.from([10]), i32(items.length), ...items]));
const longs = (label: string, values: bigint[]) => {
  const body = Buffer.alloc(4 + values.length * 8);
  body.writeInt32BE(values.length);
  values.forEach((value, n) => body.writeBigInt64BE(BigInt.asIntN(64, value), 4 + n * 8));
  return named(12, label, body);
};
const vec = (label: string, x: number, y: number, z: number) => compound(label, int("x", x), int("y", y), int("z", z));

/** One bit at a time, so a value straddling two longs is written the obvious way. */
function pack(ids: number[], bits: number) {
  const out = Array.from({ length: Math.ceil(ids.length * bits / 64) }, () => 0n);
  ids.forEach((id, index) => {
    for (let bit = 0; bit < bits; bit++) {
      if ((id >> bit) & 1) out[Math.floor((index * bits + bit) / 64)]! |= 1n << BigInt((index * bits + bit) % 64);
    }
  });
  return out;
}

const bitsFor = (size: number) => Math.max(2, Math.ceil(Math.log2(size)));
const entry = (state: string) => {
  const [base, rest] = state.split("[");
  const props = (rest ?? "").replace("]", "").split(",").filter(Boolean).map(pair => pair.split("=") as [string, string]);
  return bare(text("Name", base!), ...(props.length ? [compound("Properties", ...props.map(([k, v]) => text(k, v)))] : []));
};

function region(position: [number, number, number], size: [number, number, number], palette: string[], ids: number[]) {
  return [list("BlockStatePalette", palette.map(entry)), longs("BlockStates", pack(ids, bitsFor(palette.length))),
    vec("Position", ...position), vec("Size", ...size)];
}

function litematic(regions: Record<string, Buffer[]>, version = 6) {
  return gzipSync(compound("", compound("Metadata", text("Name", "Probe")), int("MinecraftDataVersion", 4189), int("Version", version),
    compound("Regions", ...Object.entries(regions).map(([label, children]) => compound(label, ...children)))));
}

const keyed = (blocks: readonly Voxel[]) => blocks.map(b => `${b.position.join(",")} ${b.state}`).sort();

test("a litematic round trip keeps every block of the seed archetypes", () => {
  for (const kind of ["house", "church", "ship", "cavern"] as const) {
    const plan = generateSeed({ id: `rt-${kind}`, kind, ...(kind === "ship" ? { waterlineY: 0 } : {}) });
    const solid = plan.blocks.filter(block => block.state !== "minecraft:air");
    const imported = importSchematic(exportLitematic(plan.blocks, { name: kind }), { id: kind });
    assert.equal(imported.info.format, "litematic");
    assert.equal(imported.info.version, 6);
    assert.equal(imported.info.name, kind);
    assert.deepEqual(imported.skipped, {}, kind);
    // The same blocks come back as through Sponge, which already round-trips; only the container differs.
    const viaSponge = importSchematic(exportSchematic(plan.blocks, { name: kind }), { id: kind });
    assert.equal(imported.plan.blocks.length, solid.length, kind);
    assert.deepEqual(keyed(imported.plan.blocks), keyed(viaSponge.plan.blocks), kind);
  }
});

test("ids are unpacked at every width, including values that straddle two longs", () => {
  const woods = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak", "mangrove", "cherry"];
  const states = woods.flatMap(wood => ["north", "east", "south", "west"].flatMap(facing => ["top", "bottom"].flatMap(half =>
    ["straight", "inner_left", "inner_right", "outer_left", "outer_right"].map(shape => `minecraft:${wood}_stairs[facing=${facing},half=${half},shape=${shape}]`))));
  const plain = ["minecraft:stone", "minecraft:dirt", "minecraft:cobblestone", "minecraft:gravel", "minecraft:sand", "minecraft:bricks"];
  const [w, h, d] = [7, 3, 5];
  for (const size of [2, 3, 5, 9, 17, 33, 65, 129, 300]) {
    const palette = ["minecraft:air", ...(size <= 6 ? plain : states).slice(0, size - 1)];
    // The largest id always has its top bit set, so a bit lost at a word boundary cannot hide in it.
    for (const ids of [Array.from({ length: w * h * d }, (_, n) => (n * 37 + 11) % size), Array.from({ length: w * h * d }, () => size - 1)]) {
      const result = importSchematic(litematic({ Main: region([0, 0, 0], [w, h, d], palette, ids) }));
      const cells = ids.flatMap((id, n) => id ? [{ id, at: [n % w, Math.floor(n / (w * d)), Math.floor(n / w) % d] }] : []);
      const min = [0, 1, 2].map(axis => Math.min(...cells.map(cell => cell.at[axis]!)));
      const seen = new Map(result.plan.blocks.map(b => [b.position.join(","), b.state.split("[")[0]]));
      assert.equal(seen.size, cells.length, `palette ${size}`);
      for (const { id, at } of cells) {
        assert.equal(seen.get(at.map((v, axis) => v - min[axis]!).join(",")), palette[id]!.split("[")[0], `palette ${size}, id ${id}`);
      }
    }
  }
});

test("regions keep their offsets, and a negative size grows backwards from its position", () => {
  const result = importSchematic(litematic({
    A: region([0, 0, 0], [2, 1, 2], ["minecraft:air", "minecraft:stone"], [1, 1, 1, 1]),
    B: region([5, 2, 1], [-2, 1, 1], ["minecraft:air", "minecraft:oak_planks", "minecraft:dirt"], [1, 2])
  }));
  assert.deepEqual([result.info.width, result.info.height, result.info.length], [6, 3, 2]);
  // B covers x 4..5 at y 2, z 1: planks at 4 (first stored cell), dirt at 5.
  assert.deepEqual(keyed(result.plan.blocks), ["0,0,0 minecraft:stone", "0,0,1 minecraft:stone", "1,0,0 minecraft:stone", "1,0,1 minecraft:stone",
    "4,2,1 minecraft:oak_planks", "5,2,1 minecraft:dirt"]);
  // Regions share one palette, so the same block in two regions is one entry; a later solid block wins an overlap.
  const overlap = importSchematic(litematic({
    A: region([0, 0, 0], [1, 1, 1], ["minecraft:air", "minecraft:stone"], [1]),
    B: region([0, 0, 0], [1, 1, 1], ["minecraft:air", "minecraft:dirt"], [1])
  }));
  assert.deepEqual(keyed(overlap.plan.blocks), ["0,0,0 minecraft:dirt"]);
  assert.equal(overlap.plan.blocks.length, 1);
});

test("the block state of a palette entry survives: properties, rotation and dropped blocks", () => {
  const palette = ["minecraft:air", "minecraft:oak_stairs[facing=north,half=bottom,shape=straight,waterlogged=true]", "minecraft:tnt"];
  const file = litematic({ Main: region([0, 0, 0], [3, 1, 1], palette, [1, 2, 1]) });
  const turned = importSchematic(file, { rotation: 1 });
  assert.ok(turned.plan.blocks.every(b => /facing=east/.test(b.state) && !/waterlogged=true/.test(b.state)));
  assert.deepEqual(turned.skipped, { "minecraft:tnt": 1 });
  assert.deepEqual(turned.plan.dimensions, { x: 1, y: 1, z: 3 });
});

test("damaged or hostile litematic files fail with a SchematicError", () => {
  const stone = ["minecraft:air", "minecraft:stone"];
  const cases: Array<[string, Uint8Array, RegExp]> = [
    ["old version", litematic({ Main: region([0, 0, 0], [2, 1, 1], stone, [1, 1]) }, 3), /version/],
    ["future version", litematic({ Main: region([0, 0, 0], [2, 1, 1], stone, [1, 1]) }, 99), /version/],
    ["no regions", gzipSync(compound("", int("Version", 6), compound("Regions"))), /no regions/],
    ["zero size", litematic({ Main: region([0, 0, 0], [0, 1, 1], stone, [1]) }), /invalid size/],
    ["huge size", litematic({ Main: region([0, 0, 0], [9000, 9000, 9000], stone, [1]) }), /volume/],
    ["data too short", litematic({ Main: [list("BlockStatePalette", stone.map(entry)), longs("BlockStates", []), vec("Position", 0, 0, 0), vec("Size", 4, 4, 4)] }), /ends early/],
    ["id past the palette", litematic({ Main: [list("BlockStatePalette", ["minecraft:air", "minecraft:stone", "minecraft:dirt"].map(entry)), longs("BlockStates", [3n]),
      vec("Position", 0, 0, 0), vec("Size", 1, 1, 1)] }), /missing palette entry/],
    ["empty palette", litematic({ Main: [list("BlockStatePalette", []), longs("BlockStates", [0n]), vec("Position", 0, 0, 0), vec("Size", 1, 1, 1)] }), /palette is empty/],
    ["no position", litematic({ Main: [list("BlockStatePalette", stone.map(entry)), longs("BlockStates", [1n]), vec("Size", 1, 1, 1)] }), /Position/],
    ["regions flung apart", litematic({ A: region([0, 0, 0], [1, 1, 1], stone, [1]), B: region([100000, 0, 100000], [1, 1, 1], stone, [1]) }), /volume/],
    ["only air", litematic({ Main: region([0, 0, 0], [2, 1, 1], stone, [0, 0]) }), /no placeable blocks/]
  ];
  for (const [label, input, message] of cases) {
    assert.throws(() => importSchematic(input), error => error instanceof SchematicError && message.test(error.message), label);
  }
  assert.throws(() => exportLitematic([], { name: "none" }), /Nothing to export/);
});
