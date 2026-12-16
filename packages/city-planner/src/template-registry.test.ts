import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { gzipSync } from "node:zlib";
import nbt from "prismarine-nbt";
import { generateTemplate } from "./generator.js";
import { TemplateRegistry } from "./template-registry.js";
import { CityPlanner } from "./planner.js";
import { importLicensedSchematic, type LicensedSchematicDependencies } from "./licensed-schematic.js";

const options = { id: "home", kind: "house", style: "timber-and-stone", width: 5, depth: 5, height: 5 } as const;

test("registry returns canonical verifier bytes and planner-compatible immutable snapshots", () => {
  const registry = new TemplateRegistry();
  registry.register(generateTemplate(options));
  const entry = registry.get("home")!;
  assert.equal(new TextDecoder().decode(entry.templateBytes.blueprint), `${JSON.stringify(entry.blueprint.blueprint, null, 2)}\n`);
  assert.equal(new TextDecoder().decode(entry.templateBytes.model), `${JSON.stringify(entry.blueprint.model)}\n`);
  assert.deepEqual(registry.list().map(x => x.metadata.id), ["home"]);
  entry.blueprint.model.voxels[0]!.state = "minecraft:tnt";
  entry.templateBytes.model[0] = 0;
  assert.notEqual(registry.get("home")!.blueprint.model.voxels[0]!.state, "minecraft:tnt");
  assert.notEqual(registry.get("home")!.templateBytes.model[0], 0);
  assert.doesNotThrow(() => new CityPlanner({
    templates: registry.plannerTemplates(), anchors: [{ id: "a", position: [0, 0, 0] }],
    palettes: [{ id: "default", palette: {} }], model: "test",
    store: { claimPlanningTick: () => false, reserveProject: () => "reserved", saveValidatedPlan: () => ({ planHash: "" }), pauseProject: () => {}, listChronicle: () => [] },
    gateway: { call: async () => ({ text: "", inputTokens: 0, outputTokens: 0 }) },
  }));
});

test("imported templates require trusted allowlisted provenance, canonical blocks, and retain attribution", () => {
  const registry = new TemplateRegistry();
  const pack = generateTemplate({ ...options, id: "imported" }).blueprint;
  const provenance = { schemaVersion: 1 as const, author: "Example author", source: "https://assets.example.org/house.schem", license: "CC-BY-4.0", sha256: "a".repeat(64) };
  const policy = { allowedHosts: ["assets.example.org"], allowedBlocks: ["minecraft:oak_planks", "minecraft:cobblestone", "minecraft:oak_door"] };
  const imported = { package: pack, provenance };
  assert.throws(() => registry.registerImported({ ...imported, provenance: { ...provenance, source: "https://evil.example/house.schem" } }, policy));
  assert.throws(() => registry.registerImported({ ...imported, provenance: { ...provenance, sha256: "wrong" } }, policy));
  assert.throws(() => registry.registerImported(imported, { ...policy, allowedBlocks: ["minecraft:stone"] }));
  const tampered = structuredClone(imported);
  tampered.package.blueprint.billOfMaterials = {};
  assert.throws(() => registry.registerImported(tampered, policy));
  registry.registerImported(imported, policy);
  const entry = registry.get("imported")!;
  assert.deepEqual(entry.provenance, provenance);
  assert.equal(entry.metadata.license, "CC-BY-4.0");
  assert.equal(entry.metadata.style, "unclassified");
  assert.deepEqual(registry.plannerTemplates()[0]!.blueprint, pack);
});

test("registry accepts the actual licensed importer result", async () => {
  const data = gzipSync(nbt.writeUncompressed({ type: "compound", name: "Schematic", value: {
    Version: nbt.int(2), DataVersion: nbt.int(4189), Width: nbt.short(1), Height: nbt.short(1), Length: nbt.short(1),
    Palette: nbt.comp({ "minecraft:stone": nbt.int(0) }), BlockData: nbt.byteArray([0]),
  } }));
  const provenance = { schemaVersion: 1 as const, author: "Example", source: "https://assets.example.org/test.schem", license: "CC0-1.0", sha256: createHash("sha256").update(data).digest("hex") };
  const policy = { allowedHosts: ["assets.example.org"], allowedBlocks: ["minecraft:stone"], maxBytes: 4096, timeoutMs: 200 };
  const dependencies: LicensedSchematicDependencies = {
    resolve: async () => [{ address: "8.8.8.8", family: 4 }],
    request: ((options: any, callback: any) => {
      options.lookup("assets.example.org", {}, () => {});
      const req = new EventEmitter() as any;
      req.destroy = () => req;
      req.end = () => {
        const response = new PassThrough() as any;
        response.statusCode = 200;
        response.headers = {};
        callback(response);
        response.end(data);
      };
      return req;
    }) as LicensedSchematicDependencies["request"],
  };
  const imported = await importLicensedSchematic("fixture", provenance, policy, dependencies);
  const registry = new TemplateRegistry();
  registry.registerImported(imported, policy);
  assert.deepEqual(registry.get("fixture")!.provenance, provenance);
  assert.deepEqual(registry.plannerTemplates()[0]!.blueprint, imported.package);
});

test("registry rejects duplicates, inconsistent metadata, invalid packages and excess entries", () => {
  const registry = new TemplateRegistry();
  const generated = generateTemplate(options);
  registry.register(generated);
  assert.throws(() => registry.register(generated));
  const invalid = generateTemplate({ ...options, id: "other" });
  invalid.metadata.footprint = [1, 1];
  assert.throws(() => registry.register(invalid));
  invalid.metadata.footprint = [5, 5];
  invalid.blueprint.blueprint.billOfMaterials = {};
  assert.throws(() => registry.register(invalid));
  for (let i = 1; i < 32; i++) registry.register(generateTemplate({ ...options, id: `home${i}` }));
  assert.throws(() => registry.register(generateTemplate({ ...options, id: "overflow" })));
});
