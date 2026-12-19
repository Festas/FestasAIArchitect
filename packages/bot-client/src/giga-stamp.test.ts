import test from "node:test";
import assert from "node:assert/strict";
import { validateState } from "@festas/city-planner";
import { ALLOWED_MATERIALS, ARCHETYPE_IDS, fitPlan, generatePlan, Heightfield, KIT_IDS, SEA_LEVEL } from "@festas/masterplan";
import { decodeStamp } from "@festas/shared";
import { scanColumn } from "./giga/read.js";
import { legPlan, STAMP_TILE } from "./giga/orchestrator.js";
import { makeTiles, pickTile, tileRect } from "./giga/packages.js";
import { denialSlug, stampRequest, stampTile, terrainReader, tileSettled } from "./giga/stamp.js";
import { emptyMeta } from "./giga/types.js";
import { paperState } from "./project-batch.js";

const terrain = (preset: "hills" | "coast" | "flat" | "forest", size = 320, seed = 7) =>
  Heightfield.synthetic({ seed, minX: -size / 2, minZ: -size / 2, width: size, depth: size, preset });

test("the terrain model reads back as the surveyed ground, water and canopy", () => {
  const hf = terrain("coast", 200, 3);
  const reader = terrainReader(hf);
  let trees = 0, wet = 0;
  for (let x = -95; x < 95; x += 7) for (let z = -95; z < 95; z += 5) {
    const column = scanColumn(reader, x, z, hf.groundAt(x, z));
    assert.notEqual(column, "unloaded");
    if (column === "unloaded") continue;
    assert.equal(column.ground, hf.groundAt(x, z), `ground at ${x},${z}`);
    // The synthetic shoreline has columns whose "water" is level with the ground: no water block, as in a real scan.
    const surface = hf.waterAt(x, z);
    const water = surface !== undefined && surface > hf.groundAt(x, z) ? surface : undefined;
    assert.equal(column.water, water, `water at ${x},${z}`);
    if (water !== undefined) { wet++; continue; }
    if (hf.canopyAt(x, z) > 0) { trees++; assert.equal(column.canopy, hf.canopyAt(x, z), `canopy at ${x},${z}`); }
    else assert.ok(column.canopy <= 1, "only the layer of ground cover");
  }
  assert.ok(trees > 5 && wet > 5, `${trees} tree columns, ${wet} wet columns`);
  assert.equal(reader.block(500, 70, 500), undefined, "outside the survey nothing is known");
});

test("the ground follows the biome: sand in deserts, grass with snow on top in snowy plains, no ground cover on bare stone", () => {
  const hf = new Heightfield(0, 0, 8, 8);
  hf.set(1, 1, 70, undefined, "minecraft:desert");
  hf.set(2, 1, 70, undefined, "minecraft:snowy_plains");
  hf.set(3, 1, 70, undefined, "minecraft:stony_peaks");
  hf.set(4, 1, 70, undefined, "minecraft:plains");
  const reader = terrainReader(hf);
  assert.equal(reader.block(1, 70, 1), "minecraft:sand");
  assert.equal(reader.block(1, 71, 1), "minecraft:air");
  assert.equal(reader.block(2, 70, 1), "minecraft:grass_block");
  assert.equal(reader.block(2, 71, 1), "minecraft:snow");
  assert.equal(reader.block(3, 70, 1), "minecraft:stone");
  assert.equal(reader.block(3, 71, 1), "minecraft:air");
  assert.equal(reader.block(4, 71, 1), "minecraft:short_grass");
  assert.equal(reader.block(4, 66, 1), "minecraft:stone", "below the soil it is rock");
});

const planFor = (archetype: string, hf: Heightfield, seed: number) => {
  const plan = generatePlan(archetype, { seed, hf, center: [0, 0], radius: 130, kit: "timber_town", name: "Probe", concept: "probe" });
  return fitPlan(plan, hf);
};

test("a stamp is the whole tile in apply order, made of valid states inside the tile", () => {
  const hf = terrain("hills", 360, 11);
  const { plan, raster } = planFor(ARCHETYPE_IDS[0]!, hf, 5);
  const tiles = makeTiles(raster);
  const rect = tileRect(tiles, pickTile(tiles, [0, 0], [0, 0])!);
  const tile = stampTile({ plan, raster, hf, rect });
  assert.equal(tile.kind, "ready");
  if (tile.kind !== "ready") return;
  assert.ok(tile.blocks.length > 500, `${tile.blocks.length} blocks`);
  for (const block of tile.blocks) {
    assert.doesNotThrow(() => validateState(block.state), block.state);
    assert.ok(block.position[0] >= rect.minX && block.position[0] <= rect.maxX && block.position[2] >= rect.minZ && block.position[2] <= rect.maxZ);
  }
  // Clearing runs top-down before anything is placed on the same column, so nothing is left hanging.
  const firstSolid = tile.blocks.findIndex(b => b.state !== "minecraft:air");
  const lastAirBeforeSolids = tile.blocks.slice(0, Math.max(1, firstSolid)).filter(b => b.state === "minecraft:air");
  for (let n = 1; n < lastAirBeforeSolids.length; n++) {
    const a = lastAirBeforeSolids[n - 1]!.position, b = lastAirBeforeSolids[n]!.position;
    if (a[0] === b[0] && a[2] === b[2]) assert.ok(b[1] <= a[1], "air runs top-down within a column");
  }
  const request = stampRequest("world", tile.blocks, 1_700_000_000_000);
  assert.equal(request.operation, "build.stamp");
  assert.equal(request.count, tile.blocks.length);
  assert.deepEqual(decodeStamp(request).map(b => [b.position, b.state]), tile.blocks.map(b => [b.position, paperState(b.state)]), "the bridge applies the order it was sent");
});

test("ground cover is cleared where the plan lays its surface, so no grass tufts grow through plazas and floors", () => {
  const hf = terrain("flat", 360, 2);
  const { plan, raster } = planFor(ARCHETYPE_IDS[1]!, hf, 8);
  const tiles = makeTiles(raster);
  const rect = tileRect(tiles, pickTile(tiles, [0, 0], [0, 0])!);
  const tile = stampTile({ plan, raster, hf, rect });
  assert.equal(tile.kind, "ready");
  if (tile.kind !== "ready") return;
  const ground = hf.groundAt(0, 0);
  const cleared = tile.blocks.filter(b => b.state === "minecraft:air" && b.position[1] === ground + 1);
  assert.ok(cleared.length > 50, `${cleared.length} ground-cover cells cleared above the surface`);
});

test("a tile counts as settled unless the bridge refused a real share of it", () => {
  assert.ok(tileSettled({ applied: 9_000, skipped: 100, refused: 0 }, 9_100));
  assert.ok(tileSettled({ applied: 9_000, skipped: 100, refused: 7 }, 9_107), "a handful of stubborn blocks is fine");
  assert.ok(!tileSettled({ applied: 9_000, skipped: 100, refused: 400 }, 9_500));
  assert.ok(!tileSettled({ applied: 100, skipped: 0, refused: 0, failed: "TIMEOUT" }, 9_500), "an error is never settled");
});

/**
 * The bridge's static rules for a palette entry, as `BuildRules.isAllowedState` and the interactive-block check of
 * `StampService.start` state them (plugins/paper-ai-bridge): one entry that fails turns the whole stamp away.
 * Keep it in step with the Java lists.
 */
const BRIDGE_FORBIDDEN = new Set(["air", "cave_air", "void_air", "water", "lava", "flowing_water", "flowing_lava", "tnt", "spawner", "trial_spawner",
  "command_block", "chain_command_block", "repeating_command_block", "structure_block", "structure_void", "jigsaw", "bedrock", "barrier",
  "end_portal", "end_gateway", "nether_portal", "fire", "soul_fire", "end_crystal", "iron_door", "iron_trapdoor"]);
const BRIDGE_CONTAINERS = new Set(["chest", "trapped_chest", "ender_chest", "barrel", "hopper", "furnace", "blast_furnace", "smoker", "dispenser",
  "dropper", "brewing_stand", "crafter", "lectern", "decorated_pot", "chiseled_bookshelf", "beacon"]);
const BRIDGE_MECHANICAL = new Set(["lever", "repeater", "comparator", "note_block", "daylight_detector", "observer", "piston", "sticky_piston",
  "redstone_wire", "redstone_torch", "redstone_wall_torch", "tripwire_hook", "target", "crafting_table", "cartography_table", "fletching_table",
  "smithing_table", "loom", "stonecutter", "grindstone", "enchanting_table", "respawn_anchor", "cake", "jukebox", "command_block", "bell", "lodestone",
  "conduit", "cauldron", "composter"]);
const BRIDGE_WORKSTATIONS = new Set(["crafting_table", "cartography_table", "fletching_table", "smithing_table", "loom", "stonecutter", "grindstone", "anvil", "cauldron"]);
const bridgeAllowed = new Set([...ALLOWED_MATERIALS].map(name => paperState(`minecraft:${name}`)));

function bridgeRefusal(state: string): string | undefined {
  if (state === "minecraft:air") return undefined;
  if (state.length > 256 || !/^[a-z0-9_.-]+:[a-z0-9_./-]+(?:\[[a-z0-9_.,=-]+\])?$/.test(state)) return "malformed";
  const material = state.split("[")[0]!, name = material.replace(/^minecraft:/, "");
  if (!material.startsWith("minecraft:") || BRIDGE_FORBIDDEN.has(name) || BRIDGE_CONTAINERS.has(name) || name.endsWith("_shulker_box")) return "forbidden";
  if (state.includes("waterlogged=true")) return "waterlogged";
  if (!bridgeAllowed.has(material)) return "not on the allowlist";
  const mechanical = BRIDGE_MECHANICAL.has(name) || ["_button", "_pressure_plate", "_bed", "anvil", "_sign_post"].some(suffix => name.endsWith(suffix));
  const simple = BRIDGE_WORKSTATIONS.has(name) || ["_sign", "_wall_sign", "_banner", "_wall_banner", "_torch", "_lantern", "_door", "_trapdoor", "_fence_gate"].some(suffix => name.endsWith(suffix))
    || ["flower_pot", "torch", "lantern", "glowstone", "sea_lantern", "redstone_lamp", "shroomlight"].includes(name);
  return mechanical && !simple ? "interactive" : undefined;
}

test("a stamp speaks the server's block names: chain is iron_chain, and nothing else the planner builds is turned away", () => {
  assert.equal(bridgeRefusal("minecraft:chain[axis=y]"), "not on the allowlist", "the server's allowlist knows chains as iron_chain only");
  const request = stampRequest("world", [{ position: [0, 70, 0], state: "minecraft:chain[axis=y]" }, { position: [1, 70, 0], state: "minecraft:stone" },
    { position: [2, 70, 0], state: "minecraft:lantern[hanging=true,waterlogged=false]" }], 1_700_000_000_000);
  assert.deepEqual(request.palette, ["minecraft:iron_chain[axis=y]", "minecraft:stone", "minecraft:lantern[hanging=true,waterlogged=false]"]);

  // Chandeliers, bell ropes and rigging made one tile in ten unbuildable before: every palette of the real plans must pass.
  let chains = 0, tiles = 0;
  for (const [archetype, kit, preset] of [["harbor_town", "harbor_brick", "coast"], ["citadel_city", "gothic_stone", "hills"],
    ["monastery_gardens", "timber_town", "forest"], ["ruined_realm", "pale_elven", "hills"]] as const) {
    const hf = terrain(preset, 360, 11);
    const { plan, raster } = fitPlan(generatePlan(archetype, { seed: 5, hf, center: [0, 0], radius: 130, kit, name: "Probe", concept: "probe" }), hf);
    const grid = makeTiles(raster);
    for (let index = 0; index < grid.state.length; index++) {
      if (grid.state[index] === "s") continue;
      const tile = stampTile({ plan, raster, hf, rect: tileRect(grid, index) });
      if (tile.kind !== "ready") continue;
      tiles++;
      const palette = stampRequest("world", tile.blocks, 1_700_000_000_000).palette;
      if (palette.some(state => state.startsWith("minecraft:iron_chain"))) chains++;
      for (const state of palette) assert.equal(bridgeRefusal(state), undefined, `${archetype}/${kit}: ${state}`);
    }
  }
  assert.ok(chains >= 3 && tiles >= 40, `${chains} of ${tiles} tiles carry a chain`);
});

test("a viaduct of the longest span is laid in every kit from blocks the bridge accepts, with a deck above the water and supports below", () => {
  const surface = SEA_LEVEL - 1, edges = { west: 30, east: 140 };
  // Flat land at 70 cut by a channel 109 blocks wide, a few blocks short of the longest span a stretch bridges.
  const hf = new Heightfield(-60, -60, 300, 120);
  for (let x = hf.minX; x <= hf.maxX; x++) for (let z = hf.minZ; z <= hf.maxZ; z++) {
    if (x > edges.west && x < edges.east) hf.set(x, z, 57, surface, "minecraft:river");
    else hf.set(x, z, 70, undefined, "minecraft:plains");
  }
  assert.ok(KIT_IDS.length >= 10);
  for (const kit of KIT_IDS) {
    const meta = emptyMeta(`leg-${kit}`, [3_000, 0], 9);
    Object.assign(meta, { name: "Fernweg", archetype: "fernweg", center: [0, 0], kit });
    const { plan, raster } = fitPlan(legPlan(meta, [[-40, 0], [170, 0]], kit), hf);
    const grid = makeTiles(raster, STAMP_TILE);
    let deck = 0, supports = 0;
    for (let index = 0; index < grid.state.length; index++) {
      if (grid.state[index] === "s") continue;
      const tile = stampTile({ plan, raster, hf, rect: tileRect(grid, index) });
      if (tile.kind !== "ready") continue;
      for (const state of stampRequest("world", tile.blocks, 1_700_000_000_000).palette) assert.equal(bridgeRefusal(state), undefined, `${kit}: ${state}`);
      for (const b of tile.blocks) {
        if (b.position[0] <= edges.west || b.position[0] >= edges.east || b.state === "minecraft:air" || b.state.startsWith("minecraft:water")) continue;
        if (b.position[1] > surface) deck++;
        else if (b.position[1] < surface - 2) supports++;
      }
    }
    assert.ok(deck >= 3 * (edges.east - edges.west - 1), `${kit}: a deck stands over the whole channel (${deck} blocks)`);
    assert.ok(supports > 0, `${kit}: supports reach into the water`);
  }
});

test("the bridge's reason for turning a stamp away becomes one fixed word", () => {
  assert.equal(denialSlug("A stamp block is not in the configured safe allowlist"), "allowlist");
  assert.equal(denialSlug("Stamp block state is invalid"), "invalid-state");
  assert.equal(denialSlug("Stamp block state is not placeable"), "unplaceable");
  assert.equal(denialSlug("Interactive block states are forbidden"), "interactive");
  assert.equal(denialSlug("Stamp palette entries must be unique"), "duplicate");
  assert.equal(denialSlug("Stamp palette entry is invalid"), "schema");
  assert.equal(denialSlug("Stamp request contains unknown or missing fields"), "schema");
  assert.equal(denialSlug("Build actor unavailable"), "no-actor");
  assert.equal(denialSlug("Stamp data is not valid base64"), "data");
  assert.equal(denialSlug("claimed"), "other");
  assert.equal(denialSlug(undefined), "other");
});
