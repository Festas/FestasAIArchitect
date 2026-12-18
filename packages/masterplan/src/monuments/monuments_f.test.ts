import test from "node:test";
import assert from "node:assert/strict";
import { validateState } from "@festas/city-planner";
import { distToSegment, pointInPolygon, type V2 } from "../geo.js";
import { ALLOWED_MATERIALS, KITS } from "../materials.js";
import { MonumentSchema } from "../plan.js";
import type { Op } from "../writer.js";
import { designMonument, describeMonuments } from "./index.js";
import { compileFixture, monumentFixture, type Fixture } from "./fixture.js";

const KINDS = ["obelisk_avenue", "torii_avenue", "round_tower", "lighthouse"] as const;
const SIZES: Record<string, [number, number, number]> = {};
for (const line of describeMonuments()) {
  const m = /^(\w+): .*\(size (\d+)-(\d+), default (\d+)/.exec(line);
  if (m) SIZES[m[1]!] = [Number(m[2]), Number(m[4]), Number(m[3])];
}
const KIT_IDS = ["timber_town", "sunlit_sandstone", "dark_fortress", "sakura_shrine"] as const;
const YAWS = [0, 37, -112] as const;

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
  for (const o of ops) if (o.y <= f.hf.groundAt(o.x, o.z) + 1) { seen.add(key(o.x, o.y, o.z)); stack.push(o); }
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

/** Shared validity checks for one compiled monument; returns the ops. */
function verify(f: Fixture, label: string): Op[] {
  const ops = compileFixture(f).ops();
  assert.ok(ops.length > 20, `${label}: empty`);
  const seen = new Set<string>();
  for (const o of ops) {
    if (seen.has(o.state)) continue;
    seen.add(o.state);
    assert.doesNotThrow(() => validateState(o.state), `${label}: ${o.state}`);
    assert.ok(o.state === "minecraft:air" || ALLOWED_MATERIALS.has(baseName(o.state)), `${label}: ${o.state} is not allowlisted`);
  }
  const cols = new Map<string, number>();
  for (const o of ops) {
    const key = `${o.x},${o.z}`;
    if (!cols.has(key)) cols.set(key, distToPoly([o.x + 0.5, o.z + 0.5], f.el.poly));
  }
  const outside = [...cols.entries()].filter(([, d]) => d > 2.0);
  assert.equal(outside.length, 0, `${label}: ${outside.length} columns outside the footprint, e.g. ${outside.slice(0, 3).map(([k, d]) => `${k} (${d.toFixed(1)})`).join(" ")}`);
  let topY = -Infinity;
  for (const o of ops) if (o.y > topY) topY = o.y;
  assert.ok(topY - f.el.pad! <= f.design.height + 3, `${label}: built ${topY - f.el.pad!} high, designed ${f.design.height}`);
  const loose = floating(f, ops);
  assert.equal(loose.length, 0, `${label}: ${loose.length} floating blocks, e.g. ${loose.slice(0, 4).map(o => `${o.x},${o.y - f.el.pad!},${o.z} ${o.state}`).join(" | ")}`);
  return ops;
}

for (const kind of KINDS) {
  test(`${kind}: valid, allowed, supported and inside its footprint at every size and yaw`, () => {
    for (const kit of KIT_IDS) {
      for (const size of SIZES[kind]) {
        const counts: number[] = [];
        for (const yaw of YAWS) {
          const ops = verify(monumentFixture(kind, { kit, size, yaw, seed: 7 }), `${kind} ${kit} size ${size} yaw ${yaw}`);
          if (yaw === 0 || yaw === 37) counts.push(ops.length);
        }
        const [a, b] = counts as [number, number];
        assert.ok(Math.abs(a - b) <= 0.25 * Math.max(a, b), `${kind} ${kit} size ${size}: ${a} blocks at yaw 0 vs ${b} at yaw 37`);
      }
    }
  });

  test(`${kind}: stands on coasts and hills without floating`, () => {
    for (const preset of ["coast", "hills", "plains"] as const) {
      for (const seed of [3, 11]) verify(monumentFixture(kind, { kit: "gothic_stone", size: SIZES[kind][1], yaw: 20, seed, preset }), `${kind} ${preset} seed ${seed}`);
    }
  });

  test(`${kind}: deterministic and tile independent`, () => {
    const f = monumentFixture(kind, { kit: "gothic_stone", size: SIZES[kind][1], yaw: 29, seed: 3 });
    const whole = compileFixture(f).ops();
    assert.equal(opsDigest(compileFixture(f).ops()), opsDigest(whole));
    const mid = Math.floor((f.window.minX + f.window.maxX) / 2);
    const left = compileFixture(f, { ...f.window, maxX: mid + 6 }).ops();
    const right = compileFixture(f, { ...f.window, minX: mid - 6 }).ops();
    const key = (o: Op) => `${o.x},${o.y},${o.z},${o.state},${o.layer}`;
    const inBand = (ops: Op[]) => new Set(ops.filter(o => o.x >= mid - 5 && o.x <= mid + 5).map(key));
    const a = inBand(left), b = inBand(right), c = inBand(whole);
    assert.equal(a.size, c.size, `${kind}: left tile disagrees on the overlap`);
    assert.equal(b.size, c.size, `${kind}: right tile disagrees on the overlap`);
    for (const k of c) assert.ok(a.has(k) && b.has(k), `${kind}: ${k} differs between tiles`);
  });

  test(`${kind}: stored params round-trip and vary with the seed and kit`, () => {
    const input = { at: [10, 20] as V2, yaw: 0, kit: KITS.timber_town!, seed: 5, size: SIZES[kind][1] };
    const first = designMonument(kind, input);
    assert.deepEqual(designMonument(kind, { ...input, params: first.params }), first, `${kind} round trip`);
    assert.ok(MonumentSchema.safeParse({ id: "mon_f", type: "monument", ...first }).success);
    const seen = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) seen.add(JSON.stringify(designMonument(kind, { ...input, seed }).params));
    assert.ok(seen.size >= 6, `${kind}: only ${seen.size} distinct designs from 12 seeds`);
    const digests = new Set<string>();
    for (const kit of ["timber_town", "sunlit_sandstone", "gothic_stone", "sakura_shrine"] as const) {
      digests.add(opsDigest(compileFixture(monumentFixture(kind, { kit, size: SIZES[kind][1], yaw: 0, seed: 4 })).ops()));
    }
    assert.equal(digests.size, 4, `${kind}: kits should change the result`);
  });
}

test("obelisk_avenue: every guardian kind and finish builds supported", () => {
  for (const guard of ["obelisk", "sphinx", "ram", "statue"]) {
    for (const finish of [0, 1, 2]) {
      for (const pylon of [true, false]) {
        const f = monumentFixture("obelisk_avenue", { kit: "sunlit_sandstone", size: 100, yaw: 37, seed: 5, params: { guard, finish, pylon, guardH: guard === "statue" ? 16 : 9 } });
        verify(f, `obelisk_avenue ${guard} finish ${finish} pylon ${pylon}`);
      }
    }
  }
});

test("torii_avenue: shrine, steps and moss options build supported", () => {
  for (const shrine of [true, false]) {
    for (const steps of [true, false]) {
      verify(monumentFixture("torii_avenue", { kit: "sakura_shrine", size: 90, yaw: 37, seed: 9, params: { shrine, steps, moss: steps } }), `torii shrine ${shrine} steps ${steps}`);
    }
  }
});

test("round_tower: every top variant and plan builds supported", () => {
  for (const variant of ["battlement", "conical", "wizard"]) {
    for (const plan of ["round", "octagon"]) {
      for (const bands of [0, 2]) {
        verify(monumentFixture("round_tower", { kit: "gothic_stone", size: 36, yaw: 37, seed: 2, params: { variant, plan, bands } }), `round_tower ${variant} ${plan} bands ${bands}`);
      }
    }
  }
});

test("lighthouse: stripe styles, keeper's house and sea wall build supported", () => {
  for (const stripe of ["ring", "spiral"]) {
    for (const sea of [true, false]) {
      verify(monumentFixture("lighthouse", { kit: "nordic", size: 56, yaw: 37, seed: 6, preset: "coast", params: { stripe, sea } }), `lighthouse ${stripe} sea ${sea}`);
    }
  }
});
