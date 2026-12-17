import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ArchitecturalCharterSchema, SettlementEraSchema } from "@festas/shared";
import { Evolution } from "./evolution.js";

const site = {
  biomes: [{ name: "minecraft:taiga", columns: 100 }], waterPercent: 0,
  woods: ["minecraft:spruce_log"], stones: ["minecraft:stone"], elevation: { min: 65, median: 66, max: 67 }
};
const charter = ArchitecturalCharterSchema.parse({
  schemaVersion: 1, name: "River Pines", identity: "Timber roofs", siteRationale: "Local spruce",
  form: { roof: "gable", roofRise: 3, overhang: 1, facadeRhythm: 2, windows: "paired" },
  eraPalettes: Object.fromEntries(SettlementEraSchema.options.map(era => [era, {
    primary: ["minecraft:stone", "minecraft:spruce_planks"], accent: ["minecraft:spruce_slab"],
    road: "minecraft:cobblestone", light: "minecraft:torch"
  }]))
});

test("only confirmed projects advance the scoped settlement, including after restart", t => {
  const path = `./evolution-test-${randomUUID()}.sqlite`;
  let db = new DatabaseSync(path);
  t.after(() => {
    db.close();
    rmSync(path);
  });
  let town = new Evolution(db, "town");
  town.found(charter);
  assert.equal(new Evolution(db, "other").summary(), undefined);
  const first = town.select(1001, 0, site, "AUTONOMOUS_SURVIVAL");
  assert.equal(first.purpose, "starter_depot");
  assert.deepEqual(first.palette, ["minecraft:spruce_planks", "minecraft:cobblestone"]);
  town.start(first, "lost", "a", 1001, 0);
  town.finish(false, 0, 512, true);
  for (let i = 0; i < 16; i++) {
    const selection = town.select(i, 0, site, "HYBRID_DEPOT");
    if (i === 0) assert.equal(selection.purpose, "starter_depot");
    if (i === 2) assert.equal(selection.era, "PIONEER_CAMP");
    if (i === 3) {
      assert.equal(selection.era, "EARLY_VILLAGE");
      const cliff = town.select(i, 0, { ...site, elevation: { min: 65, median: 66, max: 79 } }, "HYBRID_DEPOT");
      assert.notEqual(selection.district, cliff.district);
      assert.notDeepEqual(selection.palette, cliff.palette);
    }
    town.start(selection, `house-${i}`, `variant-${i}`, i, 0);
    if (i === 3) {
      db.close();
      db = new DatabaseSync(path);
      town = new Evolution(db, "town");
      assert.deepEqual(town.charter(), charter);
    }
    town.finish(true, 1, 512, true);
    town.finish(true, 1, 512, true);
  }
  assert.match(town.summary()!, /River Pines.*MATURE_CITY.*16/);
  assert.doesNotMatch(town.summary()!, /1001|house-/);
});

test("catalogue respects distance, feedback, repeated failure and invalid files", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const town = new Evolution(db, "town");
  town.found(charter);
  const pick = (x: number) => town.select(x, 0, site, "HYBRID_DEPOT");
  function build(x: number, id: string, success = true) {
    town.start(pick(x), id, id, x, 0);
    town.finish(success, 1, 0, false);
  }
  build(0, "depot");
  build(10, "a");
  town.feedback("Bob");
  build(20, "b");
  town.feedback("Ada");
  town.feedback("ada");
  assert.equal(pick(21).reuse, undefined);
  assert.ok(pick(21).avoid.includes("b"));
  assert.equal(pick(100).reuse, "a");
  assert.equal(town.select(100, 0, site, "AUTONOMOUS_SURVIVAL").reuse, undefined);
  town.feedback("Max");
  assert.equal(pick(100).reuse, "b");
  build(100, "b", false);
  build(200, "b", false);
  assert.equal(pick(300).reuse, "a");
  town.deprecate("a");
  assert.equal(pick(300).reuse, undefined);
});

test("design reviews survive restart, reject commands and influence reuse independently of fidelity", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const town = new Evolution(db, "town");
  town.found(charter);
  const pick = () => town.select(200, 0, site, "HYBRID_DEPOT");
  for (const id of ["depot", "house"]) {
    town.start(pick(), id, id, 0, 0);
    town.finish(true, 1, 0, true);
  }
  assert.equal(pick().reuse, "house");
  const review = { schemaVersion: 1, score: 3, improve: "depth", setting: "lanterns" };
  assert.throws(() => town.review("house", { ...review, command: "/op" }));
  town.review("house", review);
  assert.equal(pick().reuse, undefined);
  const restarted = new Evolution(db, "town");
  assert.equal(restarted.designAdvice()[0].improve, "depth");
  assert.equal(restarted.reviewTarget()?.id, "depot");
  assert.equal(new Evolution(db, "elsewhere").designAdvice().length, 0);
  assert.deepEqual([...restarted.scores(["house", "depot", "missing"])], [["house", { score: 3, likes: 0 }]]);
  assert.equal(new Evolution(db, "elsewhere").scores(["house"]).size, 0);
});

test("job rollbacks and failed confirmations leave the original project resumable", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const town = new Evolution(db, "town");
  town.found(charter);
  const first = town.select(0, 0, site, "HYBRID_DEPOT");
  db.exec("SAVEPOINT settlement_job");
  town.start(first, "cancelled", "a", 0, 0);
  db.exec("ROLLBACK TO settlement_job; RELEASE settlement_job");
  town.start(first, "depot", "b", 0, 0);
  assert.throws(() => town.start(first, "conflict", "c", 0, 0));
  db.exec(`CREATE TRIGGER fail_state BEFORE UPDATE ON settlement_state
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  assert.throws(() => town.finish(true, 1, 512, true), /interrupted/);
  db.exec("DROP TRIGGER fail_state");
  assert.match(town.summary()!, /Building: starter_depot/);
  db.exec("SAVEPOINT settlement_job");
  town.finish(true, 1, 512, true);
  db.exec("ROLLBACK TO settlement_job; RELEASE settlement_job");
  assert.equal(town.select(0, 0, site, "HYBRID_DEPOT").purpose, "starter_depot");
  town.finish(true, 1, 512, true);
  assert.equal(town.select(0, 0, site, "HYBRID_DEPOT").purpose, "residence");
});

test("terrain steers purpose and repeated poor vision retires a design even with a high mean", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const town = new Evolution(db, "town");
  town.found(charter);
  const select = (x: number) => town.select(x, 0, site, "HYBRID_DEPOT");
  town.start(select(0), "depot", "first", 0, 0);
  town.finish(true, 1, 0, false);
  assert.notEqual(select(1).purpose, town.select(1, 0, { ...site, waterPercent: 60 }, "HYBRID_DEPOT").purpose);
  for (const [i, score] of [1, 0.79, 0.79].entries()) {
    if (i) assert.equal(select(i * 50).reuse, "house");
    town.start(select(i * 50), "house", "roof", i * 50, 0);
    town.finish(true, score, 0, false);
  }
  assert.equal(select(200).reuse, undefined);
  assert.ok(select(200).avoid.includes("roof"));
});
