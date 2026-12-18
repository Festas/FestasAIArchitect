import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportLitematic, exportSchematic, generateSeed, importSchematic } from "@festas/voxel-forge";
import { BotDatabase } from "./database.js";
import { SchematicLibrary } from "./schematic-library.js";
import { WorldDirector } from "./world-director.js";

function library() {
  const directory = mkdtempSync(join(tmpdir(), "schematics-"));
  const house = exportSchematic(generateSeed({ id: "h", kind: "house" }).blocks, { name: "Fachwerkhaus <b>" });
  writeFileSync(join(directory, "Fachwerkhaus.schem"), house);
  writeFileSync(join(directory, "zweites Haus (2).schem"), exportSchematic(generateSeed({ id: "h2", kind: "shop" }).blocks, { name: "Laden" }));
  writeFileSync(join(directory, "Kathedrale.schem"), exportSchematic(generateSeed({ id: "c", kind: "church" }).blocks, { name: "Zu gross" }));
  writeFileSync(join(directory, "kaputt.schem"), Buffer.from("this is not a schematic at all"));
  writeFileSync(join(directory, "notiz.txt"), "ignored");
  symlinkSync(join(directory, "Fachwerkhaus.schem"), join(directory, "Verweis.schem"));
  return { directory, house, clean: () => rmSync(directory, { recursive: true, force: true }) };
}

test("the library offers only valid single-parcel schematics and never trusts a file twice", t => {
  const { directory, clean } = library();
  t.after(clean);
  const books = new SchematicLibrary(directory);
  const listed = books.list();
  assert.deepEqual(listed.map(entry => entry.id), ["fachwerkhaus", "zweites-haus-2"]);
  assert.equal(listed[0]!.name, "Fachwerkhaus b", "the title keeps letters and digits only");
  assert.ok(listed.every(entry => entry.width <= 20 && entry.length <= 20 && entry.height <= 96));
  const source = books.prepare("fachwerkhaus", 1)!;
  assert.equal(source.rotation, 1);
  assert.ok(importSchematic(Buffer.from(source.data, "base64"), { rotation: 1 }).plan.blocks.length > 100);
  assert.equal(books.prepare("kathedrale", 0), undefined);
  assert.equal(books.prepare("../etc/passwd", 0), undefined);
  assert.equal(new SchematicLibrary(undefined).list().length, 0);
  assert.equal(new SchematicLibrary(join(directory, "missing")).pick(3), undefined);
  assert.equal(books.pick(0)!.id, "fachwerkhaus");
  assert.equal(books.pick(1)!.id, "zweites-haus-2");
  writeFileSync(join(directory, "Fachwerkhaus.schem"), "damaged since the last scan");
  assert.equal(books.prepare("fachwerkhaus", 0), undefined, "a file changed after the scan is rejected, not replayed");
  assert.equal(books.has("fachwerkhaus"), false);
});

test("the director commissions a library build when no order waits, and ignores an empty library", t => {
  const { directory, clean } = library();
  t.after(clean);
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const withBooks = new WorldDirector(db, "town:a:", new SchematicLibrary(directory));
  const order = withBooks.chooseOrder(false, false, 2);
  assert.equal(order.kind, "schematic");
  assert.ok(order.schematic && order.name);
  assert.equal(withBooks.chooseOrder(false, false, 3).kind !== "schematic", true, "only one seed in four is a craft build");
  assert.equal(withBooks.chooseOrder(true, false, 2).kind !== "schematic", true, "a flooded parcel never gets a house");
  assert.equal(withBooks.chooseOrder(false, true, 2).kind !== "schematic", true, "caves ask for mines");
  const bare = new WorldDirector(db, "town:b:");
  assert.notEqual(bare.chooseOrder(false, false, 2).kind, "schematic");
});

test("Litematica files are offered like Sponge files, and are re-read every time they are used", t => {
  const directory = mkdtempSync(join(tmpdir(), "litematics-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "Marktstand.litematic"), exportLitematic(generateSeed({ id: "m", kind: "shop" }).blocks, { name: "Marktstand" }));
  writeFileSync(join(directory, "Kathedrale.LITEMATIC"), exportLitematic(generateSeed({ id: "c", kind: "church" }).blocks, { name: "Zu gross" }));
  writeFileSync(join(directory, "kaputt.litematic"), Buffer.from("not a litematic"));
  const books = new SchematicLibrary(directory);
  assert.deepEqual(books.list().map(entry => `${entry.id}:${entry.name}`), ["marktstand:Marktstand"]);
  const source = books.prepare("marktstand", 2)!;
  assert.ok(importSchematic(Buffer.from(source.data, "base64"), { rotation: 2 }).plan.blocks.length > 100);
  writeFileSync(join(directory, "Marktstand.litematic"), "damaged since the last scan");
  assert.equal(books.prepare("marktstand", 0), undefined);
});
