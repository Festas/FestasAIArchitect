import assert from "node:assert/strict";
import test from "node:test";
import { validateState } from "./block-states.js";
import { fallbackHouse, generateHouse, HOUSE_PLOT, mutateHouse, normalizeHouse, synthesizeHouse } from "./house.js";
import { INTERIOR_MATERIALS } from "./index.js";
import { supported } from "./interior.js";

const FACES = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];

test("expert houses are valid, attached, phased and fit one parcel", () => {
  for (let seed = 1; seed <= 8; seed++) {
    const plan = generateHouse(fallbackHouse(seed, "residence", "minecraft:plains"), (seed % 4) * 90 as 0, "residence");
    const keys = new Set(plan.blocks.map(b => String(b.position)));
    assert.equal(keys.size, plan.blocks.length);
    for (const block of plan.blocks) validateState(block.state);
    assert.ok(plan.blocks.every(b => b.position[1] === 0 ||
      FACES.some(([dx, dy, dz]) => keys.has(String([b.position[0] + dx, b.position[1] + dy, b.position[2] + dz])))));
    assert.ok(plan.width <= HOUSE_PLOT && plan.depth <= HOUSE_PLOT && plan.height <= 30);
    assert.ok(plan.blocks.length > 600, "far richer than a box house");
    assert.ok(plan.blocks.some(b => /_stairs\[/.test(b.state)), "pitched stair roof");
    assert.equal(plan.phases.reduce((n, p) => n + p.blocks.length, 0), plan.blocks.length);
    assert.ok(plan.stances.length > 0);
  }
});

test("civic houses are widened and model recipes are normalized", async () => {
  const civic = normalizeHouse({ ...fallbackHouse(3, "residence", "plains"), width: 7, floors: 1 }, "civic");
  assert.ok(civic.width > 7 && civic.floors >= 2);
  const recipe = await synthesizeHouse({ settlement: "A", climate: "taiga", identity: "x", purpose: "residence",
    era: "EARLY_VILLAGE", district: "d", lessons: [], neighbours: [] }, "m", async () => ({ text:
    JSON.stringify({ ...fallbackHouse(5, "residence", "taiga"), name: "Haus am Hang" }) }));
  assert.equal(recipe.name, "Haus am Hang");
  await assert.rejects(synthesizeHouse({ settlement: "A", climate: "t", identity: "x", purpose: "residence",
    era: "EARLY_VILLAGE", district: "d", lessons: [], neighbours: [] }, "m", async () => ({ text: "{\"width\":99}" })));
});

test("evolution mutates one to three traits of a rated parent and stays buildable", () => {
  const parent = fallbackHouse(11, "residence", "plains", "Lindenhaus");
  const traits = ["style", "width", "depth", "floors", "jetty", "ridge", "steep", "porch", "chimney", "frame", "infill", "roof", "garden"] as const;
  let varied = 0;
  for (let seed = 100; seed < 130; seed++) {
    const child = mutateHouse(parent, seed, "residence");
    const changed = traits.filter(t => child[t] !== parent[t]).length;
    assert.ok(changed <= 4, "small steps (normalisation may adjust one more trait)");
    if (changed) varied++;
    for (const block of generateHouse(child, 0, "residence").blocks) validateState(block.state);
  }
  assert.ok(varied >= 25, "children differ from their parent");
});

test("interiors furnish every storey by purpose without blocking doors, windows or ladders", () => {
  const signature: Record<string, RegExp> = { residence: /smooth_stone|white_wool/, workshop: /crafting_table|smithing_table|anvil|loom/,
    civic: /cauldron/, warehouse: /hay_block|_wool/ };
  for (const purpose of Object.keys(signature)) for (let seed = 1; seed <= 10; seed++) {
    const plan = generateHouse(fallbackHouse(seed, purpose, "minecraft:plains"), 0, purpose);
    const r = plan.recipe, cx = (HOUSE_PLOT - 1) / 2, x0 = cx - (r.width - 1) / 2, x1 = cx + (r.width - 1) / 2;
    const zf = HOUSE_PLOT - 6, zb = zf - r.depth + 1;
    const all = new Map(plan.blocks.map(b => [String(b.position), b.state]));
    const interior = plan.phases.filter(p => p.name === "interior").flatMap(p => p.blocks);
    assert.equal(plan.phases.at(-1)?.name, "interior", "interior is the last phase");
    assert.ok(interior.length >= 30, `${purpose} ${seed}: furnished`);
    assert.ok(plan.blocks.every(({ position: [x, , z] }) => x >= 0 && z >= 0 && x < HOUSE_PLOT && z < HOUSE_PLOT), "inside the plot");
    for (const b of interior) {
      const [x, y, z] = b.position;
      validateState(b.state);
      assert.ok(INTERIOR_MATERIALS.includes(b.state.split("[")[0]), b.state);
      assert.ok(x > x0 && x < x1 && z >= zb - 1 && z <= zf && y > 0 && y < 4 * r.floors, `inside the walls ${b.position}`);
      assert.ok(supported(b, all), `supported ${b.state} at ${b.position}`);
      if (!b.state.includes("_carpet") && !b.state.includes("ladder")) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        assert.ok(!all.get(String([x + dx, y, z + dz]))?.includes("glass_pane"), `window kept clear at ${b.position}`);
      }
    }
    for (const z of [zf - 1, zf - 2]) {
      assert.ok(!all.has(String([cx, 2, z])) && (all.get(String([cx, 1, z])) ?? "carpet").includes("carpet"), "entrance clear");
    }
    assert.equal(interior.filter(b => b.state.includes("ladder")).length, 4 * (r.floors - 1), "a ladder reaches every storey");
    assert.ok(interior.some(b => signature[purpose].test(b.state)), `${purpose} program`);
    assert.ok(interior.some(b => /candle|potted_|lantern/.test(b.state)) && interior.some(b => b.state.includes("_carpet")));
  }
  const turned = generateHouse(fallbackHouse(3, "residence", "plains"), 90, "residence");
  const keys = new Map(turned.blocks.map(b => [String(b.position), b.state]));
  assert.ok(turned.phases.filter(p => p.name === "interior").flatMap(p => p.blocks).every(b => supported(b, keys)));
});
