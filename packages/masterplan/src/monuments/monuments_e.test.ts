import test from "node:test";
import assert from "node:assert/strict";
import { validateState } from "@festas/city-planner";
import { distToSegment, pointInPolygon, type V2 } from "../geo.js";
import { ALLOWED_MATERIALS } from "../materials.js";
import type { Op } from "../writer.js";
import { describeMonuments } from "./index.js";
import { compileFixture, monumentFixture, type Fixture } from "./fixture.js";

type Params = Record<string, number | string | boolean>;

const KINDS = ["amphitheater", "colonnade", "fountain_court", "henge"] as const;
const KITS_E = ["royal_marble", "sunlit_sandstone", "nordic"] as const;
const SIZE_RANGE: Record<string, [number, number, number]> = {};
for (const line of describeMonuments()) {
  const m = /^(\w+): .*\(size (\d+)-(\d+), default (\d+)/.exec(line);
  if (m) SIZE_RANGE[m[1]!] = [Number(m[2]), Number(m[4]), Number(m[3])];
}

const VARIANTS: Record<(typeof KINDS)[number], Params[]> = {
  amphitheater: [{}, { colonnade: false, awning: true, gates: false }, { rows: 2, stories: 0, finish: 2 }, { vom: 8, stories: 3, ratio: 0.95 }],
  colonnade: [{ bend: 0, roof: "pitched" }, { bend: 150, roof: "flat", backWall: false }, { roof: "shed", rows: 2, statues: true, finish: 2 }, { steps: false, spacing: 3, colH: 6 }],
  fountain_court: [{ shape: "square", arcade: true }, { shape: "octagon", arcade: false, statues: 8 }, { basins: 4, pillars: true, finish: 2, mosaic: false }, { shape: "octagon", arcadeD: 8, arcadeH: 9 }, { spacing: 6, finish: 1 }],
  henge: [{}, { lintels: false, inner: true, ruin: 1, lean: 1 }, { n: 48, tril: 7, Av: 40, finish: 2 }, { altar: false, bank: 3, moss: 0 }]
};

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

/** Allowlist, state validity, footprint, height and support checks for one compiled monument. */
function audit(f: Fixture, ops: Op[], label: string): void {
  assert.ok(ops.length > 100, `${label}: only ${ops.length} blocks`);
  const seen = new Set<string>();
  for (const o of ops) {
    if (seen.has(o.state)) continue;
    seen.add(o.state);
    assert.doesNotThrow(() => validateState(o.state), `${label}: ${o.state}`);
    assert.ok(o.state === "minecraft:air" || ALLOWED_MATERIALS.has(baseName(o.state)), `${label}: ${o.state} is not allowlisted`);
    assert.ok(!/water|lava/.test(baseName(o.state)), `${label}: ${o.state}`);
  }
  const cols = new Map<string, number>();
  let topY = -Infinity;
  for (const o of ops) {
    if (o.y > topY) topY = o.y;
    const key = `${o.x},${o.z}`;
    if (!cols.has(key)) cols.set(key, distToPoly([o.x + 0.5, o.z + 0.5], f.el.poly));
  }
  const outside = [...cols.entries()].filter(([, d]) => d > 2.0);
  assert.equal(outside.length, 0, `${label}: ${outside.length} columns outside the footprint, e.g. ${outside.slice(0, 3).map(([k, d]) => `${k} (${d.toFixed(1)})`).join(" ")}`);
  assert.ok(topY - f.el.pad! <= f.design.height + 3, `${label}: built ${topY - f.el.pad!} high, designed ${f.design.height}`);
  const loose = floating(f, ops);
  assert.equal(loose.length, 0, `${label}: ${loose.length} floating blocks, e.g. ${loose.slice(0, 4).map(o => `${o.x},${o.y - f.el.pad!},${o.z} ${o.state}`).join(" | ")}`);
}

for (const kind of KINDS) {
  test(`${kind}: every variant is valid, supported and inside its footprint on several kits and yaws`, () => {
    const [, def] = SIZE_RANGE[kind]!;
    VARIANTS[kind].forEach((params, i) => {
      const kit = KITS_E[i % KITS_E.length]!, yaw = [0, 37, -112, 90, 211][i % 5]!;
      const f = monumentFixture(kind, { kit, size: def, yaw, seed: 3 + i, params });
      for (const [k, v] of Object.entries(params)) assert.equal(f.design.params[k], v, `${kind}: param ${k} lost in the design`);
      audit(f, compileFixture(f).ops(), `${kind} ${JSON.stringify(params)} ${kit} yaw ${yaw}`);
    });
  });

  test(`${kind}: smallest and largest sizes work and respect the budget`, () => {
    const [min, , max] = SIZE_RANGE[kind]!;
    for (const [size, kit, yaw] of [[min, "nordic", 15], [max, "royal_marble", 37], [Math.round((min + max) / 2), "sunlit_sandstone", -60]] as const) {
      const f = monumentFixture(kind, { kit, size, yaw, seed: 9 });
      const t0 = performance.now();
      const ops = compileFixture(f).ops();
      const ms = performance.now() - t0;
      audit(f, ops, `${kind} size ${size} ${kit} yaw ${yaw}`);
      assert.ok(ops.length < 400_000 && ms < 8000, `${kind} size ${size}: ${ops.length} blocks in ${Math.round(ms)} ms`);
    }
  });

  test(`${kind}: block counts do not depend on the yaw`, () => {
    const [, def] = SIZE_RANGE[kind]!;
    for (const kit of KITS_E) {
      const counts = [0, 37, 90, -143].map(yaw => compileFixture(monumentFixture(kind, { kit, size: def, yaw, seed: 5 })).ops().length);
      const lo = Math.min(...counts), hi = Math.max(...counts);
      assert.ok(hi - lo <= 0.25 * hi, `${kind} ${kit}: ${counts.join(" / ")} blocks over the yaws`);
    }
  });

  test(`${kind}: deterministic, tile independent and rich in materials`, () => {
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
    assert.ok(new Set(whole.map(o => baseName(o.state))).size >= 14, `${kind}: only ${new Set(whole.map(o => baseName(o.state))).size} distinct blocks`);
  });

  test(`${kind}: kits and seeds give visibly different builds`, () => {
    const [, def] = SIZE_RANGE[kind]!;
    const palette = (kit: string, seed: number) => {
      const ops = compileFixture(monumentFixture(kind, { kit, size: def, yaw: 0, seed })).ops();
      return { digest: opsDigest(ops), blocks: new Set(ops.map(o => baseName(o.state))) };
    };
    const kits = KITS_E.map(kit => palette(kit, 4));
    assert.equal(new Set(kits.map(k => k.digest)).size, KITS_E.length, `${kind}: kits produce identical builds`);
    const [first, second] = [kits[0]!.blocks, kits[1]!.blocks];
    assert.ok([...first].some(b => !second.has(b)) || [...second].some(b => !first.has(b)), `${kind}: kits share one palette`);
    const seeds = new Set([1, 2, 3, 4, 5, 6].map(seed => palette("sunlit_sandstone", seed).digest));
    assert.ok(seeds.size >= 4, `${kind}: only ${seeds.size} distinct builds over 6 seeds`);
  });
}
