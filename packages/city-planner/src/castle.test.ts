import assert from "node:assert/strict";
import test from "node:test";
import { validateState } from "./block-states.js";
import { CastleRecipeSchema, fallbackCastle, generateCastle, normalizeCastle, synthesizeCastle } from "./castle.js";

const FACES = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];

test("generated castles are valid 1.21.4 states, attached and split into bounded phases", () => {
  for (const seed of [1, 7, 21, 44]) {
    const plan = generateCastle(fallbackCastle(seed, "Burg", "minecraft:plains"));
    const keys = new Set(plan.blocks.map(b => String(b.position)));
    assert.equal(keys.size, plan.blocks.length);
    for (const block of plan.blocks) validateState(block.state);
    assert.ok(plan.blocks.length > 6_000, "a landmark is far larger than a house");
    assert.ok(plan.width <= 60 && plan.depth <= 60, "fits a 3x3 cell parcel");
    assert.ok(plan.blocks.every(b => b.position[1] === 0 ||
      FACES.some(([dx, dy, dz]) => keys.has(String([b.position[0] + dx, b.position[1] + dy, b.position[2] + dz])))));
    assert.ok(plan.phases.every(p => p.blocks.length <= 4_000));
    assert.equal(plan.phases.reduce((n, p) => n + p.blocks.length, 0), plan.blocks.length);
    assert.ok(plan.stances.length > 0);
  }
});

test("roofs get vanilla stair corner shapes and connected panes", () => {
  const plan = generateCastle({ ...fallbackCastle(21, "Burg", "plains"), keep: { width: 15, depth: 13, floors: 3, roof: "hip", turrets: false } });
  assert.ok(plan.blocks.some(b => /_stairs\[.*shape=outer_(left|right)/.test(b.state)));
  assert.ok(plan.blocks.some(b => /glass_pane\[.*(north|east|south|west)=true/.test(b.state)));
  const leaves = plan.blocks.filter(b => b.state.includes("_leaves"));
  assert.ok(leaves.length > 0 && leaves.every(b => b.state.includes("persistent=true")));
});

test("rotation turns the footprint and block facings", () => {
  const recipe = fallbackCastle(3, "Burg", "plains");
  const north = generateCastle(recipe, 0), east = generateCastle(recipe, 90);
  assert.equal(east.blocks.length, north.blocks.length);
  assert.deepEqual([east.width, east.depth], [north.depth, north.width]);
  const banners = (plan: typeof north) => plan.blocks.filter(b => b.state.includes("wall_banner")).map(b => b.state);
  assert.ok(banners(north).every(s => s.includes("facing=south")));
  assert.ok(banners(east).every(s => s.includes("facing=west")));
});

test("normalization keeps odd, well-proportioned dimensions", () => {
  const recipe = normalizeCastle({ ...fallbackCastle(5, "Burg", "plains"), width: 31, depth: 32, towerDiameter: 11,
    keep: { width: 21, depth: 21, floors: 4, roof: "gable", turrets: true } });
  assert.ok(recipe.width % 2 === 1 && recipe.depth % 2 === 1 && recipe.depth >= 37);
  assert.ok(recipe.keep.depth <= recipe.depth - 10 - 12);
  assert.equal(recipe.keep.turrets, false);
});

test("model output only selects bounded parameters", async () => {
  const valid = { ...fallbackCastle(9, "Burg Falkenstein", "taiga"), name: "Burg Falkenstein", seed: 9 };
  const recipe = await synthesizeCastle({ settlement: "Tal", climate: "taiga", identity: "stone", materials: [],
    lessons: [], principles: [], previous: [] }, "m", async () => ({ text: "```json\n" + JSON.stringify(valid) + "\n```" }));
  assert.equal(recipe.name, "Burg Falkenstein");
  await assert.rejects(synthesizeCastle({ settlement: "Tal", climate: "", identity: "", materials: [], lessons: [], principles: [], previous: [] },
    "m", async () => ({ text: JSON.stringify({ ...valid, command: "/op" }) })));
  assert.throws(() => CastleRecipeSchema.parse({ ...valid, palette: "minecraft:tnt" }));
});
