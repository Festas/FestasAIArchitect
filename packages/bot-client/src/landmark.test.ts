import test from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import { fallbackCastle, fallbackHouse, generateCastle } from "@festas/city-planner";
import { PhysicalProjectSchema, type Position } from "@festas/shared";
import { MODEL_POOL, takeModelSlot } from "./architect-provider.js";
import { BotDatabase, type ArchitectCellRow } from "./database.js";
import { decodeSite, demolishState, designOf, encodeSite, houseState, inspectLandmark, landmarkJob, streetState, surveyStreet, landmarkSites, landmarkState, rotationToward, surveyParcel } from "./landmark.js";
import { nearbyBatch } from "./project-batch.js";

const cell = (i: number, j: number, state: ArchitectCellRow["state"] = "built"): ArchitectCellRow =>
  ({ i, j, state, kind: "residence", label: "x", attempts: 1, jobId: null, updatedAt: 0 });

function world(at: (x: number, y: number, z: number) => string | undefined) {
  const position = { x: 0.5, y: 65, z: 0.5,
    offset(dx: number, dy: number, dz: number) { return { x: this.x + dx, y: this.y + dy, z: this.z + dz }; } };
  return { entity: { position },
    blockAt: (p: { x: number; y: number; z: number }) => {
      const name = at(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      return name === undefined ? null : { name };
    } } as unknown as Bot;
}

test("landmark readback distinguishes missing blocks eligible for repair from unloaded chunks", () => {
  const design = [
    { position: [1, 65, 0] as Position, state: "minecraft:oak_stairs[facing=east]" },
    { position: [2, 65, 0] as Position, state: "minecraft:cobblestone" },
    { position: [3, 65, 0] as Position, state: "minecraft:oak_planks" }
  ];
  const bot = world(x => x === 1 ? "oak_stairs" : x === 2 ? "air" : undefined);
  assert.deepEqual(inspectLandmark(bot, design), { missing: [design[1]], unknown: 1 });
});

test("landmark parcels sit beside the settlement and face their gate toward it", () => {
  const cells = [cell(0, 0), cell(1, 0), cell(0, 1, "pending")];
  const sites = landmarkSites(cells, new Set());
  assert.ok(sites.length > 0);
  for (const [i0, j0] of sites) for (const c of cells) assert.ok(!(c.i >= i0 && c.i < i0 + 3 && c.j >= j0 && c.j < j0 + 3));
  assert.ok(!landmarkSites(cells, new Set([sites[0].join(",")])).some(s => s.join() === sites[0].join()));
  assert.equal(rotationToward(0, -4, cells), 0);
  assert.equal(rotationToward(0, 3, cells), 180);
  assert.equal(rotationToward(-4, 0, cells), 270);
  assert.equal(rotationToward(3, 0, cells), 90);
});

test("parcel survey levels gentle terrain, clears trees and refuses player builds or water", () => {
  const plan = { width: 20, depth: 20 };
  const hill = (x: number, z: number) => 64 + (x > 15 ? 2 : 0) - (z < 2 ? 1 : 0);
  const meadow = world((x, y, z) => {
    if (x === 5 && z === 5 && y > 64 && y <= 69) return "oak_log";
    if (Math.abs(x - 5) <= 1 && Math.abs(z - 5) <= 1 && y === 69) return "oak_leaves";
    return y <= hill(x, z) ? "grass_block" : "air";
  });
  const site = surveyParcel(meadow, plan, 0, 0);
  assert.ok(typeof site === "object");
  assert.equal(site.y, 64);
  assert.ok(site.blocks.some(b => String(b.position) === "5,66,5" && b.state === "minecraft:air"));
  assert.ok(site.blocks.some(b => String(b.position) === "18,66,10" && b.state === "minecraft:air"));
  assert.ok(site.blocks.some(b => String(b.position) === "3,64,0" && b.state.startsWith("minecraft:grass_block")));
  assert.equal(surveyParcel(world((x, y, z) => x === 3 && z === 3 && y === 65 ? "chest" : y <= 64 ? "dirt" : "air"), plan, 0, 0), "artificial");
  assert.equal(surveyParcel(world((x, y) => y <= 63 ? "dirt" : y === 64 ? (x === 2 ? "water" : "dirt") : "air"), plan, 0, 0), "water");
  assert.equal(surveyParcel(world((x, y) => y <= 64 + (x >= 10 ? 20 : 0) ? "stone" : "air"), plan, 0, 0), "steep");
});

test("landmark phases are valid physical jobs: platform first, then the castle in world coordinates", () => {
  const recipe = fallbackCastle(4, "Burg Tal", "plains");
  const origin: Position = [100, 64, 200];
  const site = Array.from({ length: 5000 }, (_, n) => ({ position: [100 + n % 59, 60 + n % 17, 200 + Math.floor(n / 59)] as Position,
    state: ["minecraft:air", "minecraft:dirt", "minecraft:grass_block[snowy=false]"][n % 3] }));
  const chunks = encodeSite(site, origin);
  assert.equal(chunks.length, 2);
  assert.ok(chunks.every(chunk => chunk.length < 65_536), "fits the architect_meta value limit");
  assert.deepEqual(chunks.flatMap(chunk => decodeSite(chunk, origin)), site);
  const state = landmarkState(recipe, 90, 0, 0, origin, chunks.length);
  assert.ok(JSON.stringify(state).length < 65_536);
  const first = PhysicalProjectSchema.parse(landmarkJob(state, "AUTONOMOUS_SURVIVAL", "Tal", decodeSite(chunks[0], origin)));
  assert.equal(first.blocks.length, 3_800);
  assert.equal(first.landmark?.phases, 2 + generateCastle(recipe, 90).phases.length);
  const walls = PhysicalProjectSchema.parse(landmarkJob({ ...state, phase: 2 }, "AUTONOMOUS_SURVIVAL", "Tal"));
  assert.ok(walls.blocks.every(b => b.position[0] >= 100 && b.position[1] >= 64 && b.position[2] >= 200));
  assert.ok(walls.blocks.some(b => b.state.includes("[")));
});

test("stateful targets compare by base name and decorations wait for their supporting level", () => {
  const blocks = [
    { position: [2, 65, 0] as Position, state: "minecraft:stone_brick_stairs[facing=north,half=bottom,shape=straight,waterlogged=false]" },
    { position: [3, 65, 0] as Position, state: "minecraft:stone_bricks" },
    { position: [3, 65, 1] as Position, state: "minecraft:red_wall_banner[facing=south]" }
  ];
  const before = world((x, y, z) => y === 64 ? "stone" : x === 2 && y === 65 && z === 0 ? "stone_brick_stairs" : "air");
  assert.deepEqual(nearbyBatch(before, blocks, 0, undefined, 8).map(b => b.position), [[3, 65, 0]]);
  const after = world((x, y, z) => y === 64 ? "stone" : y === 65 && z === 0 && x >= 2 ? "stone_bricks" : "air");
  assert.deepEqual(nearbyBatch(after, blocks, 0, undefined, 8).map(b => b.position), [[3, 65, 1]]);
});

test("each pooled model keeps its own minimum gap and daily cap", () => {
  const db = new BotDatabase(":memory:");
  const model = { ...MODEL_POOL.architect[0], gapMs: 60_000, rpd: 2 };
  const t0 = Date.parse("2026-12-20T10:00:00Z");
  assert.equal(takeModelSlot(db, model, t0), true);
  assert.equal(takeModelSlot(db, model, t0 + 30_000), false);
  assert.equal(takeModelSlot(db, model, t0 + 60_000), true);
  assert.equal(takeModelSlot(db, model, t0 + 600_000), false, "daily cap reached");
  assert.equal(takeModelSlot(db, model, Date.parse("2026-12-21T00:01:00Z")), true, "new UTC day");
  assert.equal(takeModelSlot(db, MODEL_POOL.architect[1], t0), true, "caps are per model");
});

test("expert houses run through the phased pipeline on one parcel with their own purpose", () => {
  const state = houseState(fallbackHouse(9, "civic", "plains", "Rathaus"), "civic", 90, 4, -2, [100, 64, 200], 1);
  assert.equal(state.kind, "house");
  assert.equal(state.phases, 1 + designOf(state).phases.length);
  const job = PhysicalProjectSchema.parse(landmarkJob({ ...state, phase: 1 }, "HYBRID_DEPOT", "Ort"));
  assert.equal(job.purpose, "civic");
  assert.ok(job.schematic.startsWith("house-"));
  assert.ok(job.blocks.length > 0 && job.blocks.every(b => b.position[0] >= 100 && b.position[0] < 119));
});

test("street cells survey terrain, keep trees and other land, and run as a phased street job", () => {
  // Ground at y=64 rising to 65 in the east; a tree trunk at (5,5); grass tufts everywhere; one claimed column.
  const bot = world((x, y, z) => {
    if (x < 0 || x >= 20 || z < 0 || z >= 20) return "air";
    const g = x >= 10 ? 65 : 64;
    if (x === 5 && z === 5 && y > g && y < g + 5) return "oak_log";
    if (y === g + 1) return "short_grass";
    return y <= g ? "grass_block" : "air";
  });
  const survey = surveyStreet(bot, 0, 0, (x, z) => !(x === 19 && z === 19));
  if (typeof survey === "string") return assert.fail(survey);
  assert.ok(survey.y === 64 || survey.y === 65);
  assert.equal(survey.ground[5 * 20 + 5], "#");
  assert.equal(survey.ground[19 * 20 + 19], "#");
  assert.deepEqual(survey.vegetation.get("0,0"), [[0, 65, 0]]);
  const state = streetState({ schemaVersion: 1, kind: "main", name: "Brunnenstraße", links: ["n", "s"], gates: ["e"], wood: "spruce",
    stone: "cobblestone", ground: survey.ground, seed: 3 }, 2, -1, [0, survey.y, 0], 0);
  const job = PhysicalProjectSchema.parse(landmarkJob(state, "HYBRID_DEPOT", "Ort"));
  assert.equal(job.purpose, "street");
  assert.ok(job.blocks.every(b => !(b.position[0] === 5 && b.position[2] === 5)));
  assert.ok(job.blocks.every(b => b.position[1] === (b.position[0] >= 10 ? 65 : 64) || b.state.includes("_slab")), "paving replaces the ground block");
  assert.ok(job.blocks.some(b => b.state.includes("_slab")), "a ramp where the street climbs");
});

test("a street cell that is mostly water is reported blocked, not unloaded", () => {
  const bot = world((x, y) => y <= 62 ? "sand" : y <= 64 ? "water" : "air");
  assert.equal(surveyStreet(bot, 0, 0, () => true), "blocked");
});

test("demolition clears above ground, restores meadow at ground level and fills below", () => {
  const { state, site } = demolishState([[0, 66, 0], [0, 65, 0], [0, 64, 0], [1, 63, 0]], 64, [[3, 64, 3]], 1, 1, [0, 63, 0], "Haus");
  assert.equal(state.kind, "demolish");
  const blocks = site.flatMap(chunk => decodeSite(chunk, state.origin));
  assert.deepEqual(blocks.map(b => b.state), ["minecraft:air", "minecraft:air", "minecraft:grass_block[snowy=false]", "minecraft:dirt"]);
  const job = PhysicalProjectSchema.parse(landmarkJob(state, "HYBRID_DEPOT", "Ort", decodeSite(site[0], state.origin)));
  assert.equal(job.purpose, "demolition");
  assert.deepEqual(job.roads, [[3, 64, 3]]);
});

test("organic terraforming eases the plot edge into the hill instead of leaving a cliff", () => {
  const plan = { width: 10, depth: 10 };
  // Plot ground at 64, a hill rising to 70 east of the plot, a tree at x=12 and a kept street at x=-1..-4.
  const hill = (x: number) => x >= 10 ? 70 : 64;
  const terrain = world((x, y, z) => {
    if (x === 12 && z === 2 && y > 70 && y <= 74) return "oak_log";
    return y <= hill(x) ? "grass_block" : "air";
  });
  const site = surveyParcel(terrain, plan, 0, 0, false, { width: 4, keep: x => x < 0 });
  assert.ok(typeof site === "object");
  const tops = new Map<string, number>();
  for (const b of site.blocks) if (b.state.startsWith("minecraft:grass_block")) tops.set(`${b.position[0]},${b.position[2]}`, b.position[1]);
  const row = [10, 11, 12, 13].map(x => tops.get(`${x},5`));
  assert.ok(row.every(h => h === undefined || (h >= 64 && h <= 70)), "slope stays between platform and hill");
  assert.ok((tops.get("10,5") ?? 70) < 70, "the cut next to the plot is lowered");
  const defined = row.filter((h): h is number => h !== undefined);
  assert.ok(defined.every((h, n) => n === 0 || h >= defined[n - 1]), "the slope rises steadily");
  assert.ok(!site.blocks.some(b => b.position[0] < 0), "kept columns stay untouched");
  assert.ok(!site.blocks.some(b => b.position[0] === 12 && b.position[2] === 2), "trees stay standing");
  const chunks = encodeSite(site.blocks, [0, 64, 0]);
  assert.deepEqual(chunks.flatMap(chunk => decodeSite(chunk, [0, 64, 0])), site.blocks, "meadow plants survive encoding");
});

test("cathedrals and gardens run through the same phased 3x3 landmark pipeline", async () => {
  const { fallbackCathedral, fallbackGarden } = await import("@festas/city-planner");
  for (const [kind, recipe] of [["cathedral", fallbackCathedral(3, "Dom", "plains")], ["garden", fallbackGarden(1, "Garten", "plains")]] as const) {
    const state = landmarkState(recipe, 90, 0, 0, [0, 64, 0], 1, Date.now(), kind);
    assert.equal(state.kind, kind);
    assert.equal(state.phases, 1 + designOf(state).phases.length);
    const job = PhysicalProjectSchema.parse(landmarkJob({ ...state, phase: 1 }, "HYBRID_DEPOT", "Ort"));
    assert.ok(job.schematic.startsWith(`${kind}-`));
    assert.ok(job.blocks.length > 0 && job.blocks.length <= 4_000);
  }
});

test("studio designs run through the phased pipeline on a plot and on a grand parcel", async () => {
  const { fallbackDesign } = await import("@festas/city-planner");
  const { designState } = await import("./landmark.js");
  for (const [footprint, cells] of [["plot", 1], ["grand", 3]] as const) {
    const state = designState(fallbackDesign(5, footprint, "civic", "Halle"), "civic", 180, 2, 3, [10, 64, 10], 1, cells);
    assert.equal(state.kind, "design");
    assert.equal(state.phases, 1 + designOf(state).phases.length);
    const job = PhysicalProjectSchema.parse(landmarkJob({ ...state, phase: 1 }, "HYBRID_DEPOT", "Ort"));
    assert.ok(job.schematic.startsWith("design-"));
    assert.equal(job.purpose, cells === 1 ? "civic" : "landmark");
  }
});
