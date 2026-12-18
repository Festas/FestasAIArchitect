import assert from "node:assert/strict";
import test from "node:test";
import { AtlasDocumentSchema, AtlasPublishRequestSchema, AtlasResultSchema, MAX_ATLAS_MARKERS } from "./atlas-bridge.js";
import { RedisBridgeClient } from "./redis-bridge.js";

const revision = "b".repeat(64);
const document = {
  schemaVersion: 1 as const,
  world: "world",
  revision,
  sets: [{
    id: "constructs", label: "Bauten", defaultHidden: false, sorting: 10,
    markers: [
      { type: "area" as const, id: "house-1", label: "Haus am Fluss", points: [[0, 0], [8, 0], [8, 9]] as Array<[number, number]>,
        minY: 64, maxY: 78, color: "#aa7744", opacity: 0.4, extrude: true,
        detail: { title: "Haus am Fluss", rows: [["Typ", "house"], ["Bewertung", "7.5 von 10"]] as Array<[string, string]> } },
      { type: "poi" as const, id: "chronik", label: "Chronik", position: [4, 70, 4] as [number, number, number], icon: "chronicle" as const },
      { type: "line" as const, id: "weg", label: "Handelsweg", points: [[0, 70, 0], [30, 70, 30]] as Array<[number, number, number]>,
        color: "#ffcc00", width: 3 }
    ]
  }]
};
const request = {
  ...document,
  requestId: "123e4567-e89b-42d3-a456-426614174000",
  deadline: new Date(Date.now() + 60_000).toISOString(),
  operation: "atlas.publish" as const
};

test("atlas documents accept the three marker shapes and refuse markup or ambiguity", () => {
  assert.equal(AtlasDocumentSchema.safeParse(document).success, true);
  assert.equal(AtlasPublishRequestSchema.safeParse(request).success, true);
  const marker = document.sets[0]!.markers[0]!;
  const withMarker = (patch: Record<string, unknown>) =>
    ({ ...document, sets: [{ ...document.sets[0]!, markers: [{ ...marker, ...patch }] }] });
  for (const bad of [
    { label: "<script>alert(1)</script>" },
    { label: "Tom & Jerry" },
    { color: "red" },
    { points: [[0, 0], [1, 1]] },
    { minY: 80, maxY: 70 },
    { id: "Has Space" },
    { detail: { title: "Ok", rows: [["Typ", "<img src=x>"]] } },
    { detail: { title: "Ok", rows: [], onclick: "x" } }
  ]) assert.equal(AtlasDocumentSchema.safeParse(withMarker(bad)).success, false, JSON.stringify(bad));
  assert.equal(AtlasDocumentSchema.safeParse({ ...document, sets: [document.sets[0], document.sets[0]] }).success, false);
  assert.equal(AtlasDocumentSchema.safeParse({
    ...document, sets: [{ ...document.sets[0]!, markers: [marker, marker] }]
  }).success, false);
  const many = Array.from({ length: 4 }, (_, n) => ({
    ...document.sets[0]!, id: `set-${n}`,
    markers: Array.from({ length: 600 }, (_, m) => ({ ...marker, id: `m-${m}` }))
  }));
  assert.equal(MAX_ATLAS_MARKERS, 2_000);
  assert.equal(AtlasDocumentSchema.safeParse({ ...document, sets: many.slice(0, 3) }).success, true);
  assert.equal(AtlasDocumentSchema.safeParse({ ...document, sets: many }).success, false);
  assert.equal(AtlasPublishRequestSchema.safeParse({ ...request, operation: "build.apply" }).success, false);
  assert.equal(AtlasPublishRequestSchema.safeParse({ ...request, extra: true }).success, false);
});

test("atlas publish uses the private request stream and binds the reply to its request", async () => {
  const commands: string[][] = [];
  const ok = { schemaVersion: 1, status: "ok", revision, bluemap: "active", sets: 1, markers: 3, maps: 2, error: null };
  const bridge = new RedisBridgeClient({
    clientFactory: () => ({
      isOpen: true,
      async connect() {},
      async sendCommand(command) {
        commands.push(command);
        if (command[0] === "XADD") return "1-0";
        return JSON.stringify({ ...ok, requestId: command[1]!.split(":").at(-1) });
      },
      async close() {}
    })
  });
  const result = await bridge.publishAtlas(request);
  assert.equal(AtlasResultSchema.parse(result).status, "ok");
  const added = commands.find(([verb]) => verb === "XADD")!;
  assert.equal(added[1], "festas:ai:rpc:requests");
  assert.equal(JSON.parse(added[4]!).operation, "atlas.publish");
  await assert.rejects(() => bridge.publishAtlas({ ...request, sets: [{ ...document.sets[0]!, label: "<b>" }] }));
  const forged = new RedisBridgeClient({
    clientFactory: () => ({
      isOpen: true, async connect() {}, async close() {},
      async sendCommand(command) {
        return command[0] === "XADD" ? "1-0"
          : JSON.stringify({ ...ok, requestId: "223e4567-e89b-42d3-a456-426614174000" });
      }
    })
  });
  await assert.rejects(() => forged.publishAtlas(request), /does not match/);
  const failure = new RedisBridgeClient({
    clientFactory: () => ({
      isOpen: true, async connect() {}, async close() {},
      async sendCommand(command) {
        return command[0] === "XADD" ? "1-0" : JSON.stringify({
          schemaVersion: 1, requestId: command[1]!.split(":").at(-1), status: "error", revision: null,
          error: { code: "PAUSED", message: "Atlas disabled" }
        });
      }
    })
  });
  assert.equal((await failure.publishAtlas(request)).status, "error");
});
