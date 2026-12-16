import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { gzipSync } from "node:zlib";
import nbt from "prismarine-nbt";
import { importLicensedSchematic, type LicensedSchematicDependencies } from "./licensed-schematic.js";

function fixture(state = "minecraft:stone", extra: string[] = []) {
  const palette = Object.fromEntries(["minecraft:air", state, ...extra].map((s, i) => [s, nbt.int(i)]));
  return gzipSync(nbt.writeUncompressed({ type: "compound", name: "Schematic", value: {
    Version: nbt.int(2), DataVersion: nbt.int(4189), Width: nbt.short(1), Height: nbt.short(1), Length: nbt.short(1),
    Palette: nbt.comp(palette), BlockData: nbt.byteArray([1]),
  } }));
}
const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const source = "https://assets.example.org/house.schem";
const data = fixture();
const metadata = { schemaVersion: 1 as const, author: "Example author", source, license: "CC-BY-4.0", sha256: hash(data) };
const policy = { allowedHosts: ["assets.example.org"], allowedBlocks: ["minecraft:stone"], maxBytes: 4096, timeoutMs: 200 };

function fake(body = data, addresses = ["8.8.8.8"], status = 200) {
  let requests = 0;
  let pinned = "";
  const dependencies: LicensedSchematicDependencies = {
    resolve: async () => addresses.map(address => ({ address, family: 4 })),
    request: ((options: any, callback: any) => {
      requests++;
      options.lookup("assets.example.org", {}, (_error: unknown, address: string) => { pinned = address; });
      const req = new EventEmitter() as any;
      req.destroy = () => req;
      req.end = () => {
        const response = new PassThrough() as any;
        response.statusCode = status;
        response.headers = {};
        callback(response);
        response.end(body);
      };
      return req;
    }) as LicensedSchematicDependencies["request"],
  };
  return { dependencies, get requests() { return requests; }, get pinned() { return pinned; } };
}

test("downloads a pinned public address and retains verified provenance", async () => {
  const net = fake();
  const result = await importLicensedSchematic("house", metadata, policy, net.dependencies);
  assert.equal(net.pinned, "8.8.8.8");
  assert.deepEqual(result.provenance, metadata);
  assert.equal(result.package.model.voxels[0].state, "minecraft:stone");
});

test("rejects source, license, credentials and digest before fetching", async () => {
  for (const change of [
    { source: "http://assets.example.org/house.schem" },
    { source: "https://assets.example.org.evil.test/house.schem" },
    { source: `https://${"user"}:${"password"}@assets.example.org/house.schem` },
    { source: `${source}?token=secret` },
    { source: "https://127.0.0.1/house.schem" },
    { license: "unknown" }, { license: "CC-BY-NC-4.0" }, { author: "" }, { sha256: "wrong" },
  ]) {
    const net = fake();
    await assert.rejects(importLicensedSchematic("house", { ...metadata, ...change }, policy, net.dependencies));
    assert.equal(net.requests, 0);
  }
});

test("rejects private, mixed, special and IPv6 DNS answers before connecting", async () => {
  for (const answers of [["127.0.0.1"], ["10.0.0.1"], ["169.254.169.254"], ["192.168.1.1"],
    ["100.64.0.1"], ["192.0.2.1"], ["198.18.0.1"], ["8.8.8.8", "10.0.0.1"], ["::ffff:127.0.0.1"], []]) {
    const net = fake(data, answers);
    await assert.rejects(importLicensedSchematic("house", metadata, policy, net.dependencies));
    assert.equal(net.requests, 0);
  }
});

test("requires explicit bounded source and block policies", async () => {
  for (const change of [
    { allowedHosts: [] }, { allowedHosts: ["*.example.org"] }, { allowedBlocks: [] },
    { allowedBlocks: ["minecraft:chest"] }, { maxBytes: 2 * 1024 * 1024 + 1 },
    { timeoutMs: 0 }, { timeoutMs: 30_001 },
  ]) {
    const net = fake();
    await assert.rejects(importLicensedSchematic("house", metadata, { ...policy, ...change }, net.dependencies));
    assert.equal(net.requests, 0);
  }
});

test("rejects redirects, excessive responses, hash mismatches and timeouts", async () => {
  const stalled = fake();
  stalled.dependencies.request = (() => {
    const req = new EventEmitter() as any;
    req.destroy = () => req;
    req.end = () => {};
    return req;
  }) as LicensedSchematicDependencies["request"];
  for (const [net, config, meta] of [
    [fake(data, ["8.8.8.8"], 302), policy, metadata],
    [fake(data), { ...policy, maxBytes: 1 }, metadata],
    [fake(data), policy, { ...metadata, sha256: "0".repeat(64) }],
    [{ dependencies: { ...fake().dependencies, resolve: () => new Promise<never>(() => {}) } }, { ...policy, timeoutMs: 10 }, metadata],
    [stalled, { ...policy, timeoutMs: 10 }, metadata],
  ] as const) {
    await assert.rejects(importLicensedSchematic("house", meta, config, net.dependencies));
  }
});

test("checks all palette entries against bridge rules and explicit block allowlist", async () => {
  for (const [bytes, allowedBlocks] of [
    [fixture("minecraft:stone", ["minecraft:oak_planks"]), ["minecraft:stone"]],
    [fixture("minecraft:chest"), ["minecraft:chest"]],
    [fixture("minecraft:stone", ["minecraft:water"]), ["minecraft:stone", "minecraft:water"]],
    [fixture("minecraft:oak_stairs[waterlogged=true]"), ["minecraft:oak_stairs"]],
    [fixture("minecraft:stone", ["minecraft:oak_stairs[waterlogged=true]"]), ["minecraft:stone", "minecraft:oak_stairs"]],
  ] as const) {
    await assert.rejects(importLicensedSchematic("house", { ...metadata, sha256: hash(bytes) },
      { ...policy, allowedBlocks: [...allowedBlocks] }, fake(bytes).dependencies));
  }
});

test("never leaks URL, credentials or provider error details", async () => {
  const net = fake();
  net.dependencies.resolve = async () => { throw new Error("secret DNS token"); };
  await assert.rejects(importLicensedSchematic("house", metadata, policy, net.dependencies),
    (error: Error) => !error.message.includes("secret") && !error.message.includes("assets.example.org"));
});
