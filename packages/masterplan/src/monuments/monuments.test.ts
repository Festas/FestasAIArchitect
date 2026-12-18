import test from "node:test";
import assert from "node:assert/strict";
import { validateState } from "@festas/city-planner";
import { distToSegment, pointInPolygon, type V2 } from "../geo.js";
import { ALLOWED_MATERIALS } from "../materials.js";
import { MonumentSchema } from "../plan.js";
import type { Op } from "../writer.js";
import { MONUMENT_KINDS, describeMonuments, designMonument } from "./index.js";
import { compileFixture, monumentFixture, type Fixture } from "./fixture.js";
import { KITS } from "../materials.js";

const KIT_IDS = ["timber_town", "sunlit_sandstone", "dark_fortress"] as const;
const YAWS = [0, 37, -112] as const;
const SIZE_RANGE: Record<string, [number, number, number]> = {};
for (const line of describeMonuments()) {
  const m = /^(\w+): .*\(size (\d+)-(\d+), default (\d+)/.exec(line);
  if (m) SIZE_RANGE[m[1]!] = [Number(m[2]), Number(m[4]), Number(m[3])];
}

const baseName = (state: string) => state.slice(state.indexOf(":") + 1).replace(/\[.*$/, "");

function distToPoly(p: V2, poly: V2[]): number {
  if (pointInPolygon(p, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, distToSegment(p, poly[i]!, poly[(i + 1) % poly.length]!).dist);
  return best;
}

/** Blocks not connected through faces to blocks resting on the natural ground. */
function floating(f: Fixture, all: Op[]): Op[] {
  const ops = all.filter(o => o.state !== "minecraft:air");
  const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
  const set = new Map<string, Op>();
  for (const o of ops) set.set(key(o.x, o.y, o.z), o);
  const seen = new Set<string>();
  const stack: Op[] = [];
  for (const o of ops) {
    if (o.y <= f.hf.groundAt(o.x, o.z) + 1) { seen.add(key(o.x, o.y, o.z)); stack.push(o); }
  }
  const D = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]] as const;
  while (stack.length) {
    const o = stack.pop()!;
    for (const [dx, dy, dz] of D) {
      const k = key(o.x + dx, o.y + dy, o.z + dz), n = set.get(k);
      if (n && !seen.has(k)) { seen.add(k); stack.push(n); }
    }
  }
  return ops.filter(o => !seen.has(key(o.x, o.y, o.z)));
}

function opsDigest(ops: Op[]): string {
  let h = 2166136261;
  for (const o of ops) {
    const s = `${o.x},${o.y},${o.z},${o.state},${o.layer};`;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  }
  return `${ops.length}:${(h >>> 0).toString(16)}`;
}

test("every kind is registered and described", () => {
  assert.ok(MONUMENT_KINDS.length >= 19);
  for (const kind of ["ziggurat", "step_pyramid", "temple_hall", "pagoda", "keep", "castle", "cathedral", "amphitheater", "obelisk_avenue", "colonnade",
    "gatehouse", "round_tower", "lighthouse", "henge", "torii_avenue", "mausoleum", "observatory", "colossus", "fountain_court"]) {
    assert.ok(MONUMENT_KINDS.includes(kind), kind);
  }
  assert.equal(describeMonuments().length, MONUMENT_KINDS.length);
  assert.throws(() => designMonument("nonsense", { at: [0, 0], yaw: 0, kit: KITS.timber_town!, seed: 1 }));
});

test("designs are schema-valid, deterministic and size-robust", () => {
  for (const kind of MONUMENT_KINDS) {
    for (const size of [undefined, 1, 16, 33, 77, 160, 999]) {
      for (const yaw of [0, 45, -135, 361]) {
        const kit = KITS[KIT_IDS[(size ?? 0) % 3]!]!;
        const input = { at: [123.37, -45.9] as V2, yaw, kit, seed: 99, size };
        const a = designMonument(kind, input), b = designMonument(kind, input);
        assert.deepEqual(a, b, `${kind} deterministic`);
        const parsed = MonumentSchema.safeParse({ id: "mon_a", type: "monument", ...a });
        assert.ok(parsed.success, `${kind} size ${size} yaw ${yaw}: ${parsed.success ? "" : parsed.error.message}`);
        assert.ok(a.height >= 1 && a.height <= 160);
      }
    }
    const first = designMonument(kind, { at: [0, 0], yaw: 0, kit: KITS.timber_town!, seed: 5, size: 70 });
    const again = designMonument(kind, { at: [0, 0], yaw: 0, kit: KITS.timber_town!, seed: 5, size: 70, params: first.params });
    assert.deepEqual(again, first, `${kind} stored params round trip`);
  }
});

for (const kind of MONUMENT_KINDS) {
  test(`${kind}: valid, allowed, supported and inside its footprint`, () => {
    const [min, def, max] = SIZE_RANGE[kind]!;
    for (const kit of KIT_IDS) {
      for (const size of [min, def, max]) {
        const counts: number[] = [];
        for (const yaw of YAWS) {
          const f = monumentFixture(kind, { kit, size, yaw, seed: 7 });
          const w = compileFixture(f);
          const ops = w.ops();
          const label = `${kind} ${kit} size ${size} yaw ${yaw}`;
          assert.ok(ops.length > 20, `${label}: empty`);
          const seen = new Set<string>();
          for (const o of ops) {
            if (!seen.has(o.state)) {
              seen.add(o.state);
              assert.doesNotThrow(() => validateState(o.state), `${label}: ${o.state}`);
              assert.ok(o.state === "minecraft:air" || ALLOWED_MATERIALS.has(baseName(o.state)), `${label}: ${o.state} is not allowlisted`);
            }
          }
          const bad = new Map<string, number>();
          for (const o of ops) {
            const key = `${o.x},${o.z}`;
            if (bad.has(key)) continue;
            bad.set(key, distToPoly([o.x + 0.5, o.z + 0.5], f.el.poly));
          }
          const outside = [...bad.entries()].filter(([, d]) => d > 2.0);
          assert.equal(outside.length, 0, `${label}: ${outside.length} columns outside the footprint, e.g. ${outside.slice(0, 3).map(([k, d]) => `${k} (${d.toFixed(1)})`).join(" ")}`);
          let topY = -Infinity;
          for (const o of ops) if (o.y > topY) topY = o.y;
          const top = topY - f.el.pad!;
          assert.ok(top <= f.design.height + 3, `${label}: built ${top} high, designed ${f.design.height}`);
          const loose = floating(f, ops);
          assert.equal(loose.length, 0, `${label}: ${loose.length} floating blocks, e.g. ${loose.slice(0, 4).map(o => `${o.x},${o.y - f.el.pad!},${o.z} ${o.state}`).join(" | ")}`);
          if (yaw === 0 || yaw === 37) counts.push(ops.length);
        }
        const [a, b] = counts as [number, number];
        assert.ok(Math.abs(a - b) <= 0.25 * Math.max(a, b), `${kind} ${kit} size ${size}: ${a} blocks at yaw 0 vs ${b} at yaw 37`);
      }
    }
  });

  test(`${kind}: deterministic and tile independent`, () => {
    const [, def] = SIZE_RANGE[kind]!;
    const f = monumentFixture(kind, { kit: "gothic_stone", size: def, yaw: 29, seed: 3 });
    const whole = compileFixture(f).ops();
    assert.equal(opsDigest(compileFixture(f).ops()), opsDigest(whole));
    const mid = Math.floor((f.window.minX + f.window.maxX) / 2), midZ = Math.floor((f.window.minZ + f.window.maxZ) / 2);
    const left = compileFixture(f, { ...f.window, maxX: mid + 6 }).ops();
    const right = compileFixture(f, { ...f.window, minX: mid - 6 }).ops();
    const south = compileFixture(f, { ...f.window, minZ: midZ - 6, maxZ: midZ + 40 }).ops();
    const key = (o: Op) => `${o.x},${o.y},${o.z},${o.state},${o.layer}`;
    const inBand = (ops: Op[]) => new Set(ops.filter(o => o.x >= mid - 5 && o.x <= mid + 5).map(key));
    const a = inBand(left), b = inBand(right), c = inBand(whole);
    assert.equal(a.size, c.size, `${kind}: left tile disagrees on the overlap`);
    assert.equal(b.size, c.size, `${kind}: right tile disagrees on the overlap`);
    for (const k of c) assert.ok(a.has(k) && b.has(k), `${kind}: ${k} differs between tiles`);
    const band = (ops: Op[]) => new Set(ops.filter(o => o.z >= midZ - 5 && o.z <= midZ + 39).map(key));
    const sw = band(whole), sb = band(south);
    assert.equal(sb.size, sw.size, `${kind}: z tile disagrees`);
    for (const k of sw) assert.ok(sb.has(k), `${kind}: ${k} differs in the z tile`);
    for (const o of left) assert.ok(o.x <= mid + 6 && o.x >= f.window.minX);
  });
}

test("a 120 block castle compiles in under three seconds", () => {
  const f = monumentFixture("castle", { kit: "gothic_stone", size: 120, yaw: 20, seed: 11 });
  compileFixture(f);
  const t0 = performance.now();
  const ops = compileFixture(f).ops();
  const ms = performance.now() - t0;
  assert.ok(ms < 3000, `${Math.round(ms)} ms for ${ops.length} blocks`);
  assert.ok(ops.length > 15000, `${ops.length} blocks is too few for a 120 block castle`);
});

test("the largest monuments stay inside the block budget", () => {
  for (const kind of MONUMENT_KINDS) {
    const [, , max] = SIZE_RANGE[kind]!;
    const f = monumentFixture(kind, { kit: "royal_marble", size: max, yaw: 15, seed: 21 });
    const t0 = performance.now();
    const ops = compileFixture(f).ops();
    const ms = performance.now() - t0;
    assert.ok(ops.length < 400_000, `${kind}: ${ops.length} blocks`);
    assert.ok(ms < 8000, `${kind}: ${Math.round(ms)} ms`);
  }
});

test("monuments adapt to slopes and rise from the natural ground", () => {
  for (const kind of ["ziggurat", "keep", "castle", "colossus"]) {
    const [, def] = SIZE_RANGE[kind]!;
    const f = monumentFixture(kind, { kit: "timber_town", size: def, yaw: 10, seed: 5, preset: "hills" });
    const ops = compileFixture(f).ops();
    assert.ok(ops.length > 100, kind);
    const loose = floating(f, ops);
    assert.equal(loose.length, 0, `${kind} on hills: ${loose.length} floating, e.g. ${loose.slice(0, 3).map(o => `${o.x},${o.y},${o.z}`).join(" ")}`);
  }
});

for (const kind of ["castle", "keep", "temple_hall"]) {
  test(`${kind}: ruin weathers the build without floating blocks and agrees between tiles`, () => {
    const [, def] = SIZE_RANGE[kind]!;
    for (const [kit, yaw, preset] of [["gothic_stone", 23, "flat"], ["timber_town", -71, "hills"], ["sunlit_sandstone", 0, "flat"]] as const) {
      const size = kind === "castle" ? Math.min(def, 70) : Math.min(def, 60);
      const clean = monumentFixture(kind, { kit, size, yaw, seed: 4, preset });
      const ruined = monumentFixture(kind, { kit, size, yaw, seed: 4, preset, params: { ruin: 0.8 } });
      assert.equal(ruined.design.params.ruin, 0.8);
      const before = compileFixture(clean).ops(), ops = compileFixture(ruined).ops();
      const label = `${kind} ${kit} yaw ${yaw}`;
      assert.ok(ops.length < before.length * 0.9 && ops.length > before.length * 0.15, `${label}: ${ops.length} blocks vs ${before.length} intact`);
      for (const o of ops) {
        const state = validateState(o.state);
        assert.ok(o.state === "minecraft:air" || ALLOWED_MATERIALS.has(baseName(o.state)), `${label}: ${o.state} is not allowlisted`);
        assert.ok(state.name, label);
        assert.ok(distToPoly([o.x + 0.5, o.z + 0.5], ruined.el.poly as V2[]) <= 2, `${label}: ${o.state} at ${o.x},${o.z} is outside the footprint`);
      }
      const loose = floating(ruined, ops);
      assert.equal(loose.length, 0, `${label}: ${loose.length} floating blocks, e.g. ${loose.slice(0, 4).map(o => `${o.x},${o.y - ruined.el.pad!},${o.z} ${o.state}`).join(" | ")}`);
      assert.ok(ops.some(o => /moss|vine|cracked|leaves/.test(o.state)), `${label}: no weathering blocks`);
      assert.equal(opsDigest(compileFixture(ruined).ops()), opsDigest(ops), `${label}: not deterministic`);
    }
    const f = monumentFixture(kind, { kit: "gothic_stone", size: Math.min(def, 60), yaw: 29, seed: 3, params: { ruin: 0.6 } });
    const whole = compileFixture(f).ops();
    const mid = Math.floor((f.window.minX + f.window.maxX) / 2);
    const key = (o: Op) => `${o.x},${o.y},${o.z},${o.state},${o.layer}`;
    const band = (ops: Op[]) => new Set(ops.filter(o => o.x >= mid - 5 && o.x <= mid + 5).map(key));
    const right = band(compileFixture(f, { ...f.window, minX: mid - 6 }).ops()), all = band(whole);
    assert.equal(right.size, all.size, `${kind}: ruined tile disagrees`);
    for (const k of all) assert.ok(right.has(k), `${kind}: ${k} differs between tiles`);
  });
}
