import { strict as assert } from "node:assert";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { AtlasDocumentSchema } from "@festas/shared";
import { buildAtlas, convexHull, footprintOf, materialsOf, plain, shoppingList, simplifyRing, WorldArchive, type ChronicleEntry, type LoreRegion } from "./index.js";

type Mask = Array<{ position: [number, number, number]; state: string }>;
const box = (x: number, y: number, z: number, w: number, h: number, d: number, state = "minecraft:stone_bricks"): Mask => {
  const blocks: Mask = [];
  for (let a = 0; a < w; a++) for (let b = 0; b < h; b++) for (let c = 0; c < d; c++) blocks.push({ position: [x + a, y + b, z + c], state });
  return blocks;
};
const record = (id: string, kind: string, regionId: string, mask: Mask, extra: Partial<Parameters<WorldArchive["record"]>[0]> = {}) => ({
  scope: "town:a:", id, regionId, kind, i: 0, j: 0, baseY: mask[0]!.position[1], version: "unleashed-2.1", builtAt: Date.UTC(2026, 11, 1),
  score: 7.5, disposition: "active" as const, mask, ...extra
});

test("footprints outline exact masks, find road centrelines and survive repair and old databases", () => {
  const db = new DatabaseSync(":memory:");
  // A database created before the atlas existed has no footprint column.
  db.exec(`CREATE TABLE world_constructs (scope TEXT NOT NULL, id TEXT NOT NULL, regionId TEXT NOT NULL, kind TEXT NOT NULL,
    i INTEGER NOT NULL, j INTEGER NOT NULL, baseY INTEGER NOT NULL, version TEXT NOT NULL, builtAt INTEGER NOT NULL,
    score REAL NOT NULL, disposition TEXT NOT NULL, auditedAt INTEGER NOT NULL, auditedVersion TEXT NOT NULL,
    integrity REAL NOT NULL, visual REAL, mask BLOB NOT NULL, PRIMARY KEY(scope,id))`);
  const archive = new WorldArchive(db);
  assert.ok(db.prepare("PRAGMA table_info(world_constructs)").all().some(c => c.name === "footprint"));
  const road: Mask = [];
  for (let x = 0; x < 60; x++) for (let z = 0; z < 3; z++) road.push({ position: [100 + x, 70 + Math.floor(x / 20), 200 + z], state: "minecraft:dirt_path" });
  assert.ok(archive.record(record("house", "house", "r1", box(10, 64, 20, 6, 5, 8))));
  assert.ok(archive.record(record("road", "road", "r1", road)));
  assert.ok(archive.record(record("gone", "house", "r1", box(0, 64, 0, 2, 2, 2), { disposition: "demolished" })));
  const found = archive.footprints("town:a:");
  assert.deepEqual(found.map(f => f.id).sort(), ["house", "road"]);
  const house = found.find(f => f.id === "house")!.footprint;
  assert.deepEqual([house.x0, house.x1, house.z0, house.z1, house.y0, house.y1, house.blocks], [10, 15, 20, 27, 64, 68, 240]);
  assert.deepEqual(house.hull.map(p => p.join(",")).sort(), ["10,20", "10,28", "16,20", "16,28"]);
  assert.deepEqual(house.centre, []);
  const line = found.find(f => f.id === "road")!.footprint;
  assert.ok(line.centre.length >= 10 && line.centre.length <= 48);
  assert.ok(line.centre[0]![0] < line.centre.at(-1)![0], "ordered along the road");
  assert.ok(line.centre.every(([, y, z]) => y >= 70 && y <= 72 && z >= 200 && z <= 203));
  assert.equal(db.prepare("SELECT footprint FROM world_constructs WHERE id='house'").get()!.footprint !== null, true);
  // The cached outline is reused, then dropped when a partial site is repaired.
  db.prepare("UPDATE world_constructs SET mask=x'00' WHERE id='house'").run();
  assert.equal(archive.footprints("town:a:").find(f => f.id === "house")!.footprint.blocks, 240);
  db.prepare("UPDATE world_constructs SET footprint='broken' WHERE id='house'").run();
  assert.equal(archive.footprints("town:a:").some(f => f.id === "house"), false, "unreadable mask is skipped, not fatal");
  assert.ok(archive.record(record("garden", "garden", "r1", box(40, 64, 40, 4, 1, 4), { disposition: "partial" })));
  archive.repair(record("garden", "garden", "r1", box(40, 64, 40, 5, 2, 5), { disposition: "active" }), Date.now());
  assert.equal(db.prepare("SELECT footprint FROM world_constructs WHERE id='garden'").get()!.footprint, null);
  assert.equal(archive.footprints("town:a:").find(f => f.id === "garden")!.footprint.blocks, 50);
  db.close();
});

test("convex hull and simplification keep a bounded, enclosing ring", () => {
  const ring = convexHull([[0, 0], [10, 0], [10, 10], [0, 10], [5, 5], [5, 0], [2, 0]]);
  assert.equal(ring.length, 4);
  const circle = Array.from({ length: 90 }, (_, n) => [Math.round(50 * Math.cos(n / 14.3)), Math.round(50 * Math.sin(n / 14.3))] as [number, number]);
  const hull = convexHull(circle), simple = simplifyRing(hull, 24);
  assert.ok(hull.length > 24 && simple.length === 24);
  const area = (r: Array<[number, number]>) => Math.abs(r.reduce((s, p, n) => s + p[0] * r[(n + 1) % r.length]![1] - r[(n + 1) % r.length]![0] * p[1], 0)) / 2;
  assert.ok(area(simple) / area(hull) > 0.97);
  assert.throws(() => footprintOf([{ position: [0, 0, 0], state: "minecraft:air" }]), /at least one block/);
  assert.equal(plain("<b>Tom & Jerry</b>", 80), "b Tom Jerry /b");
  assert.equal(plain("<>", 80, "Leer"), "Leer");
});

test("the atlas turns archive, civilizations and chronicle into escaped, deterministic marker sets", () => {
  const db = new DatabaseSync(":memory:");
  const archive = new WorldArchive(db);
  archive.record(record("11111111-aaaa", "house", "hafen", box(-100, 64, 300, 8, 6, 8)));
  archive.record(record("22222222-bbbb", "cathedral", "hafen", box(-80, 64, 300, 12, 30, 30), { score: 9.2 }));
  archive.record(record("33333333-cccc", "garden", "berg", box(500, 70, 800, 20, 3, 20), { disposition: "partial", score: 3 }));
  archive.record(record("44444444-dddd", "ruin", "berg", box(530, 70, 800, 6, 4, 6), { disposition: "ruin" }));
  const road: Mask = [];
  for (let x = 0; x < 400; x++) road.push({ position: [-90 + x, 65, 310], state: "minecraft:dirt_path" }, { position: [-90 + x, 65, 311], state: "minecraft:dirt_path" });
  archive.record(record("55555555-eeee", "road", "hafen", road));
  const region = (id: string, name: string, relations: LoreRegion["relations"]): LoreRegion => ({
    id, name, culture: "Seefahrer <script>alert(1)</script>", era: "Zeit der Segel", aesthetic: "Dunkles Eichenholz & Schiefer", settlementIds: [],
    relations, updatedAt: 1,
    civilization: { factions: [{ name: "Gilde", motive: "Handel" }, { name: "Zunft", motive: "Bauen" }], export: "Salz", style: "Fachwerk",
      story: "Ein altes Volk.", diplomacy: "alliance", treaty: "Frieden am Pass" }
  });
  const regions = [region("hafen", "Hafenstadt", [{ regionId: "berg", kind: "trade", note: "Salz gegen Erz" }]),
    region("berg", "Bergfried", [{ regionId: "hafen", kind: "trade", note: "Erz gegen Salz" }])];
  const chronicle: ChronicleEntry[] = [
    { id: "c1", at: Date.UTC(2026, 11, 2), event: "build", summary: "Kathedrale <b>fertig</b> & geweiht" },
    { id: "c2", at: Date.UTC(2026, 11, 3), event: "quota", summary: "Interne Kontingentdaten" },
    { id: "c3", at: Date.UTC(2026, 11, 4), event: "lore", summary: "Eine Legende entsteht." }
  ];
  const input = { world: "world", settlement: "Tal der Linden", constructs: archive.footprints("town:a:"), regions, chronicle };
  const atlas = buildAtlas(input);
  assert.equal(AtlasDocumentSchema.safeParse(atlas).success, true);
  assert.deepEqual(atlas.sets.map(s => s.id), ["regions", "constructs", "routes", "chronicle", "quality"]);
  const set = (id: string) => atlas.sets.find(s => s.id === id)!;
  assert.equal(set("quality").defaultHidden, true);
  assert.equal(set("regions").markers.length, 4, "an outline and a banner per civilization");
  assert.equal(set("constructs").markers.length, 5);
  const marks = set("constructs").markers;
  assert.equal(marks.filter(m => m.type === "line").length, 1, "the road is a polyline");
  const garden = marks.find(m => m.type === "area" && m.color === "#d9534f");
  assert.ok(garden && garden.type === "area" && garden.opacity < 0.3, "partial work is drawn faintly in red");
  assert.deepEqual(set("routes").markers.map(m => m.type), ["line"]);
  const trade = set("routes").markers[0]!;
  assert.ok(trade.type === "line" && trade.points.length === 3 && trade.color === "#f0c040");
  const chron = set("chronicle").markers.find(m => m.id === "chronik")!;
  assert.ok(chron.type === "poi" && chron.detail);
  const text = JSON.stringify(atlas);
  assert.ok(!/[<>]/.test(text), "no markup survives in any field");
  assert.ok(atlas.sets.every(s => s.markers.every(m => !m.label.includes("&"))), "labels carry no entities");
  assert.ok(!text.includes("Kontingentdaten"), "internal quota notes stay private");
  assert.ok(chron.detail!.rows.some(([k, v]) => k.endsWith("Legende") && v === "Eine Legende entsteht."));
  assert.ok(set("chronicle").markers.some(m => m.id.startsWith("x-") && m.type === "poi" && m.icon === "ruin"));
  const hafen = set("regions").markers.find(m => m.type === "area" && m.label === "Hafenstadt");
  assert.ok(hafen && hafen.type === "area" && hafen.points.length >= 3 && hafen.points.length <= 24);
  assert.equal(buildAtlas({ ...input, constructs: [...input.constructs].reverse() }).revision, atlas.revision);
  const changed = buildAtlas({ ...input, constructs: input.constructs.map(c => c.id === "11111111-aaaa" ? { ...c, score: 2 } : c) });
  assert.notEqual(changed.revision, atlas.revision);
  assert.deepEqual(buildAtlas({ ...input, constructs: [], regions: [], chronicle: [] }).sets, []);
  db.close();
});

test("a popup lists the materials a builder would carry, in stacks and left-overs", () => {
  const mask: Mask = [...box(0, 64, 0, 10, 4, 11, "minecraft:oak_planks"), ...box(0, 68, 0, 3, 1, 3, "minecraft:stone_brick_slab[type=double,waterlogged=false]"),
    ...box(20, 64, 0, 1, 1, 17, "minecraft:oak_wall_sign[facing=north]"), ...box(30, 64, 0, 2, 1, 2, "minecraft:water[level=0]"),
    ...box(40, 64, 0, 2, 1, 2, "minecraft:air"), ...box(50, 64, 0, 1, 1, 1, "minecraft:light[level=15]")];
  assert.deepEqual(materialsOf(mask), [["oak_planks", 440], ["stone_brick_slab", 18], ["oak_wall_sign", 17]], "double slabs count twice; water, air and light are no materials");
  assert.equal(shoppingList([["oak_planks", 440], ["oak_wall_sign", 17], ["stone_bricks", 30], ["glass_pane", 64]]),
    "440 Oak Planks (6 St. + 56), 17 Oak Wall Sign (1 St. + 1), 30 Stone Bricks, 64 Glass Pane (1 St.)");
  const many = Array.from({ length: 12 }, (_, n) => ({ state: `minecraft:wool_${n}` }));
  assert.equal(materialsOf(many).length, 6, "only the largest few are kept");

  const db = new DatabaseSync(":memory:");
  const archive = new WorldArchive(db);
  archive.record(record("haus", "house", "r1", mask));
  const popup = (atlas: ReturnType<typeof buildAtlas>) => {
    const marker = atlas.sets.find(s => s.id === "constructs")!.markers[0]!;
    return marker.detail!.rows.find(([k]) => k === "Baustoffe")?.[1];
  };
  const input = (list = archive.footprints("town:a:")) => ({ world: "world", settlement: "S", constructs: list, regions: [], chronicle: [] });
  assert.match(popup(buildAtlas(input()))!, /^440 Oak Planks \(6 St\. \+ 56\)/);
  assert.equal(AtlasDocumentSchema.safeParse(buildAtlas(input())).success, true);

  // An outline cached before materials existed is completed once, and survives a mask that cannot be read.
  const legacy = JSON.parse(db.prepare("SELECT footprint FROM world_constructs WHERE id='haus'").get()!.footprint as string);
  delete legacy.materials;
  db.prepare("UPDATE world_constructs SET footprint=? WHERE id='haus'").run(JSON.stringify(legacy));
  assert.ok(archive.footprints("town:a:")[0]!.footprint.materials.length > 0);
  assert.ok(JSON.parse(db.prepare("SELECT footprint FROM world_constructs WHERE id='haus'").get()!.footprint as string).materials);
  db.prepare("UPDATE world_constructs SET footprint=?,mask=x'00' WHERE id='haus'").run(JSON.stringify(legacy));
  const kept = archive.footprints("town:a:");
  assert.equal(kept.length, 1, "the outline is not lost");
  assert.equal(popup(buildAtlas(input(kept))), undefined, "no materials row without data");
  db.close();
});
