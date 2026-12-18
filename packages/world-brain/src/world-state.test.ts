import { strict as assert } from "node:assert";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { SKILL_EXAMPLES } from "@festas/voxel-forge";
import {
  AutonomousWorldOrchestrator,
  analyzeSpatialContext, ArchitectChronicle, chooseWorldGoal, MetaLearningMemory, PersistentWorldGraph,
  ProceduralSkillRegistry, WorldArchive, type WorldBrainStore
} from "./index.js";
import type { TerrainSnapshot, VolumeSnapshot } from "@festas/shared";

test("spatial analysis combines topography with bounded 3D water, air and palette data", () => {
  const bounds = { world: "world", min: [0, 0, 0] as [number, number, number], max: [0, 4, 0] as [number, number, number] };
  const terrain: TerrainSnapshot = {
    schemaVersion: 1, snapshotId: "00000000-0000-4000-8000-000000000001",
    capturedAt: "2026-01-01T00:00:00.000Z", bounds, claimRevision: "r1",
    columns: [{ x: 0, z: 0, surfaceY: 1, biome: "minecraft:plains", waterY: 3, slope: 0, claim: "allowed" }]
  };
  const volume: VolumeSnapshot = {
    schemaVersion: 1, snapshotId: "00000000-0000-4000-8000-000000000002",
    capturedAt: "2026-01-01T00:00:00.000Z", bounds, claimRevision: "r1",
    palette: ["minecraft:stone", "minecraft:dirt", "minecraft:water", "minecraft:air"],
    indices: [0, 1, 2, 2, 3]
  };
  const summary = analyzeSpatialContext(terrain, volume);
  assert.equal(summary.deepestObservedWater, 2);
  assert.equal(summary.openAirBlocks, 1);
  assert.equal(summary.undergroundAirBlocks, 0);
  assert.deepEqual(summary.biomeCounts, { "minecraft:plains": 1 });
});

test("Paper X/Z/Y order preserves the riverbed, connected cavities and sky in a non-square tile", () => {
  const bounds: TerrainSnapshot["bounds"] = { world: "world", min: [-2, -1, 5], max: [-1, 3, 7] };
  const header = { schemaVersion: 1 as const, snapshotId: crypto.randomUUID(), capturedAt: new Date().toISOString(),
    claimRevision: "c", bounds };
  const terrain: TerrainSnapshot = { ...header, columns: Array.from({ length: 6 }, (_, n) => ({
    x: -2 + Math.floor(n / 3), z: 5 + n % 3, surfaceY: n === 1 ? -1 : 2, slope: 3,
    waterY: n === 1 ? 2 : null, claim: "allowed", biome: "minecraft:river"
  })) };
  const volume: VolumeSnapshot = { ...header, palette: ["minecraft:stone", "minecraft:air", "minecraft:water[level=0]", "minecraft:dirt_path"],
    indices: [0,1,0,0,1, 0,2,2,2,1, 0,0,0,0,1, 0,1,0,3,1, 0,1,0,3,1, 0,0,0,3,1] };
  const result = analyzeSpatialContext(terrain, volume);
  assert.equal(result.deepestObservedWater, 3);
  assert.equal(result.undergroundAirBlocks, 3);
  assert.equal(result.openAirBlocks, 6);
  assert.deepEqual(result.caverns.map(c => c.size), [3]);
  assert.equal(result.columns.find(c => c.x === -2 && c.z === 6)?.bedY, -1);
  assert.deepEqual(result.columns.find(c => c.x === -2 && c.z === 6)?.gradient,[3,0]);
  assert.deepEqual(result.strata.map(s => [s.baseY,s.materials["minecraft:stone"]]),[[-8,5],[0,7]]);
  assert.ok(result.roadAxes.some(axis => axis.direction === "z" && axis.length === 3));
  const fabric = analyzeSpatialContext(terrain,{ ...volume,
    palette: [...volume.palette.slice(0,3),"minecraft:oak_planks"] });
  assert.deepEqual(fabric.footprints,[{min:[-1,5],max:[-1,7],area:3,perimeter:8,clipped:true}]);
  assert.deepEqual(fabric.settlementEdge,[[-1,5],[-1,6],[-1,7]]);
  assert.throws(() => analyzeSpatialContext(terrain, { ...volume, claimRevision: "changed" }), /revision/);
});

test("persistent lore and construct registries round-trip, and goal choice ignores unavailable work", () => {
  const values = new Map<string, string>();
  const store: WorldBrainStore = { get: key => values.get(key), set: (key, value) => values.set(key, value) };
  const graph = new PersistentWorldGraph(store);
  graph.upsert({
    id: "north", name: "Northreach", culture: "maritime", era: "founding", aesthetic: "stone-and-oak",
    settlementIds: ["port-1"], relations: [], updatedAt: 1
  });
  assert.equal(new PersistentWorldGraph(store).regions()[0]?.name, "Northreach");
  const skills = new ProceduralSkillRegistry(store);
  skills.register({
    id: "seed-house", version: "1", kind: "house", generator: "house", description: "Vernacular house",
    digest: "a".repeat(64), seed: true, successfulRuns: 1, averageScore: 8
  });
  assert.equal(new ProceduralSkillRegistry(store).list()[0]?.successfulRuns, 1);
  skills.initialize();
  assert.ok(skills.list().some(entry => entry.kind === "ship"));
  const custom = skills.install(SKILL_EXAMPLES[0]);
  skills.score(custom.id,8);
  const restored = new ProceduralSkillRegistry(store);
  restored.initialize();
  assert.equal(restored.list().find(s => s.id === custom.id)?.successfulRuns,1);
  assert.equal(restored.program(custom.id).id,SKILL_EXAMPLES[0].id);
  assert.throws(() => restored.install({ ...SKILL_EXAMPLES[1], parts: [] }));
  assert.equal(restored.list().filter(s => !s.seed).length,1);
  const learning = new MetaLearningMemory(store);
  learning.record({ id: "roof-1", category: "proportion", summary: "Use deeper roof overhangs.", score: 8, recordedAt: 3 });
  assert.equal(new MetaLearningMemory(store).lessons()[0]?.score, 8);
  const chronicle = new ArchitectChronicle(store);
  chronicle.append({ id: "event-1", at: 4, event: "critique", summary: "The plaza needs more shade." });
  assert.equal(new ArchitectChronicle(store).entries()[0]?.event, "critique");
  assert.equal(chooseWorldGoal([
    { goal: "renewal", urgency: 1, impact: 1, novelty: 1, cost: 0, ready: false },
    { goal: "infrastructure", urgency: 0.7, impact: 0.8, novelty: 0.4, cost: 0.2, ready: true }
  ])?.goal, "infrastructure");
});

test("large exact material masks survive restart, revision audits and an incomplete demolition", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const archive = new WorldArchive(db);
  const mask = Array.from({ length: 100_000 }, (_, k) => ({
    position: [k%100-10000, Math.floor(k/10000)-12, 10100+Math.floor(k/100)%100] as [number,number,number],
    state: k%2 ? "minecraft:stone" : "minecraft:oak_log[axis=z]"
  }));
  archive.record({ scope:"a", id:"harbor", regionId:"north", kind:"shipyard", i:3, j:4,
    version:"v1", builtAt:1, score:4, disposition:"active", baseY: -9, mask });
  const after = new WorldArchive(db);
  assert.deepEqual(after.mask("a","harbor"),mask);
  assert.equal(after.at("b",3,4),undefined);
  assert.equal(after.due("a",2,"v2")?.id,"harbor");
  after.review("a","harbor",6,3,"v2");
  assert.equal(after.due("a",4,"v2")?.id,"harbor","vision must not postpone a pending pipeline audit");
  after.disposition("a","harbor","partial");
  assert.equal(after.at("a",3,4)?.score,4,"a visual verdict cannot erase integrity problems");
  after.review("a","harbor",9,4,"v2","cpu");
  assert.equal(after.due("a",5,"v2"),undefined);
  assert.equal(after.at("a",3,4)?.score,6);
  assert.equal(after.mask("a","harbor").length,mask.length);
  after.disposition("a","harbor","demolished");
  assert.equal(after.at("a",3,4),undefined);
});

test("spatial analysis rejects snapshots with differing volumes", () => {
  const terrain = { bounds: { world: "a", min: [0, 0, 0], max: [0, 0, 0] }, columns: [] } as unknown as TerrainSnapshot;
  const volume = { bounds: { world: "b", min: [0, 0, 0], max: [0, 0, 0] }, indices: [], palette: [] } as unknown as VolumeSnapshot;
  assert.throws(() => analyzeSpatialContext(terrain, volume), /same bounds/);
});

test("autonomy falls back to deterministic goals while free quota is unavailable", () => {
  const values = new Map<string, string>();
  const store: WorldBrainStore = { get: key => values.get(key), set: (key, value) => values.set(key, value) };
  const orchestrator = new AutonomousWorldOrchestrator(store, () => 123);
  const decision = orchestrator.decide([
    { goal: "lore", urgency: 1, impact: 1, novelty: 1, cost: 0, ready: true },
    { goal: "survey", urgency: 0.6, impact: 0.8, novelty: 0.5, cost: 0.1, ready: true },
    { goal: "renewal", urgency: 0.7, impact: 0.9, novelty: 0.7, cost: 0.2, ready: true }
  ], false);
  assert.ok(decision);
  assert.equal(decision.productiveMode, "cpu");
  assert.notEqual(decision.goal, "lore");
  assert.equal(orchestrator.lastDecision()?.chosenAt, 123);
});
