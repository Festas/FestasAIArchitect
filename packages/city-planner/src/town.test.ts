import assert from "node:assert/strict";
import test from "node:test";
import { validateState } from "./block-states.js";
import { encodeGround, generateStreet, STREET_CELL } from "./street.js";
import { corridorPenalty, layoutTown, nextStreetToward, OPPOSITE, SIDE_STEP, streetDistances, streetLinks, townPlots, tradeCorridor, type CorridorTile, type TownCell } from "./town.js";

const houses: TownCell[] = [[0, 0], [1, 0], [0, 1], [-1, 0], [2, 1], [1, 2]].map(([i, j]) => ({ i, j, state: "built", kind: "residence" }));
const cells: TownCell[] = [...houses, { i: 3, j: -1, state: "skipped", kind: "skipped" }];

test("a sister market gets a contiguous trade route from a built road around occupied plots", () => {
  const first = layoutTown({seed:12,center:[0,0],cells:[]});
  const sites = [{i:0,j:0,state:"built",kind:"plaza"},{i:6,j:0,state:"built",kind:"residence"}];
  const next = layoutTown({seed:5,center:[18,0],cells:sites});
  const route = tradeCorridor(first,next,sites)!;
  assert.equal(route.link[0].i,0);
  assert.equal(route.link.at(-1)?.kind,"plaza");
  assert.equal(streetDistances(route.plan).get("0,0"),route.link.length-1);
  assert.ok(!route.link.some(c => c.i === 6 && c.j === 0));
  for (const [n,cell] of route.link.slice(1).entries()) {
    assert.equal(Math.abs(cell.i-route.link[n].i)+Math.abs(cell.j-route.link[n].j),1);
  }
  assert.equal(tradeCorridor(first,next,[]),undefined);
});

test("the master plan connects every street to the plaza and every plot faces a street", () => {
  for (const seed of [3, 17, 99]) {
    const plan = layoutTown({ seed, center: [0, 0], cells });
    const used = new Set(cells.map(c => `${c.i},${c.j}`));
    assert.ok(!used.has(plan.plaza.join(",")));
    const dist = streetDistances(plan);
    assert.equal(dist.size, plan.streets.length, "no orphan streets");
    assert.ok(plan.streets.every(s => !used.has(`${s.i},${s.j}`)), "streets avoid buildings and blocked cells");
    const plots = townPlots(plan, cells);
    assert.ok(plots.length >= 8);
    for (const plot of plots) {
      const [a, b] = SIDE_STEP[plot.side];
      assert.ok(plan.streets.some(s => s.i === plot.i + a && s.j === plot.j + b && s.kind !== "park"));
    }
    assert.ok(plots.every((p, n) => n === 0 || plots[n - 1].priority <= p.priority));
    // Old houses gained street access along desire lines.
    const access = houses.filter(h => Object.values(SIDE_STEP).some(([a, b]) => plan.streets.some(s => s.i === h.i + a && s.j === h.j + b)));
    assert.ok(access.length >= houses.length - 2);
  }
});

test("growth keeps every laid street and builds streets from the plaza outward", () => {
  const plan = layoutTown({ seed: 5, center: [0, 0], cells });
  const grown = layoutTown({ seed: 5, center: [0, 0], cells, previous: plan });
  assert.equal(grown.revision, 1);
  assert.equal(grown.radius, plan.radius + 2);
  for (const s of plan.streets) assert.ok(grown.streets.some(t => t.i === s.i && t.j === s.j && t.kind === s.kind));
  const far = [...streetDistances(plan)].sort((a, b) => b[1] - a[1])[0][0].split(",").map(Number) as [number, number];
  assert.deepEqual(nextStreetToward(plan, far, new Set())?.kind, "plaza");
  const built = new Set([plan.plaza.join(",")]);
  const next = nextStreetToward(plan, far, built)!;
  assert.equal(Math.abs(next.i - plan.plaza[0]) + Math.abs(next.j - plan.plaza[1]), 1);
  const { links } = streetLinks(plan, plan.plaza[0], plan.plaza[1], cells);
  assert.ok(links.length >= 2);
  assert.ok(links.every(side => plan.streets.some(s => s.i === plan.plaza[0] + SIDE_STEP[side][0] && s.j === plan.plaza[1] + SIDE_STEP[side][1])));
  assert.equal(OPPOSITE[links[0]] !== links[0], true);
});

test("street cells follow the terrain, keep trees and water untouched and use valid 1.21.4 states", () => {
  const ground = encodeGround((x, z) => x === 15 && z === 15 ? "keep" : x < 2 ? "water" : Math.floor((x + z) / 10));
  for (const kind of ["plaza", "main", "lane", "park"] as const) {
    const plan = generateStreet({ schemaVersion: 1, kind, name: "Lindenweg", links: ["n", "e"], gates: ["s"], wood: "oak",
      stone: "cobblestone", ground, seed: 7 });
    for (const block of plan.blocks) validateState(block.state);
    const height = (x: number, z: number) => Math.floor((x + z) / 10);
    assert.ok(plan.blocks.every(({ position: [x, y, z] }) => x >= 2 && x < STREET_CELL && z >= 0 && z < STREET_CELL && !(x === 15 && z === 15)));
    assert.ok(plan.blocks.every(({ position: [x, y, z] }) => y >= height(x, z) && y <= height(x, z) + 8), "on the ground");
    assert.ok(plan.blocks.some(b => b.state.startsWith("minecraft:lantern")) || kind === "park");
    assert.ok(plan.phases[0].blocks.every(b => b.position[1] === height(b.position[0], b.position[2]) ||
      b.state.includes("_slab")), "paving first, at ground level");
    assert.ok(plan.stances.length > 0);
  }
});

test("a priced corridor swerves around water and a ravine and never changes an unpriced route", () => {
  const first = layoutTown({seed:12,center:[0,0],cells:[]});
  const sites = [{i:0,j:0,state:"built",kind:"plaza"}];
  const next = layoutTown({seed:5,center:[14,0],cells:sites});
  const flat = tradeCorridor(first,next,sites)!;
  assert.deepEqual(tradeCorridor(first,next,sites,new Map())!.link, flat.link, "no survey, same road");
  const lake = (i:number,j:number) => i >= 4 && i <= 9 && j >= -1 && j <= 1;
  const tiles = new Map<string,CorridorTile>();
  for (let i = -4; i <= 24; i++) for (let j = -6; j <= 6; j++) {
    tiles.set(`${i},${j}`, { slope:0, wet:lake(i,j) ? 300 : 0, caverns:0, obstacles:0, ravines:0 });
  }
  const around = tradeCorridor(first,next,sites,tiles)!;
  assert.ok(flat.link.some(c => lake(c.i,c.j)), "the plain route would wade through the lake");
  assert.ok(!around.link.some(c => lake(c.i,c.j)), "the priced route goes around it");
  assert.equal(around.link[0].i, 0, "it ends on the built road");
  assert.deepEqual([around.link.at(-1)?.i, around.link.at(-1)?.j], next.plaza);
  for (const [n,cell] of around.link.slice(1).entries()) {
    assert.equal(Math.abs(cell.i-around.link[n].i)+Math.abs(cell.j-around.link[n].j),1, "still contiguous");
  }
  // When the water has no end within reach, bridging beats an endless detour.
  for (let i = 4; i <= 9; i++) for (let j = -40; j <= 40; j++) tiles.set(`${i},${j}`, { slope:0, wet:300, caverns:0, obstacles:0, ravines:0 });
  const bridged = tradeCorridor(first,next,sites,tiles)!;
  assert.ok(bridged.link.length <= flat.link.length + 2, "no absurd detour when every way is wet");
});

test("slope, ravines and unknown ground are priced in order of how much they hurt", () => {
  const easy = { slope:0, wet:0, caverns:0, obstacles:0, ravines:0 };
  assert.equal(corridorPenalty(easy), 0);
  assert.ok(corridorPenalty(undefined) > 0 && corridorPenalty(undefined) < corridorPenalty({ ...easy, slope:1.2 }));
  assert.ok(corridorPenalty({ ...easy, slope:1.2 }) < corridorPenalty({ ...easy, wet:150 }));
  assert.ok(corridorPenalty({ ...easy, wet:150 }) < corridorPenalty({ ...easy, ravines:90 }));
  assert.equal(corridorPenalty({ slope:9, wet:999, caverns:9, obstacles:9, ravines:999 }), 6 + 8 + 4 + 2 + 1);
});
