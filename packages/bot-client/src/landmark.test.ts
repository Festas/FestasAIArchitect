import test from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import { encodeGround, fallbackCastle, fallbackHouse, generateCastle } from "@festas/city-planner";
import { PhysicalProjectSchema, SiteDetailSchema, type Position } from "@festas/shared";
import { walkPath } from "@festas/voxel-forge";
import { FLAGSHIPS, takeModelSlot } from "./architect-provider.js";
import { BotDatabase, type ArchitectCellRow } from "./database.js";
import { decodeSite, demolishState, designOf, encodeSite, houseState, inspectLandmark, landmarkBlocks, landmarkJob, streetState, surveyStreet, landmarkSites, landmarkState, rotationToward, surveyParcel, weatheredFabric } from "./landmark.js";
import { nearbyBatch } from "./project-batch.js";
import { forgeCrossing, forgePlot, joinTiles, livingDetails, type SurveyTile } from "./forge-site.js";
import { analyzeSpatialContext } from "@festas/world-brain";
import { surveyCell } from "./architect-city.js";
import { exportSchematic, generateSeed, importSchematic } from "@festas/voxel-forge";

function tile(river: boolean | "east" | "sea" | "hills" | "shoal", ox = 0, oz = 0): SurveyTile {
  const min: Position = [ox,40,oz], max: Position = [ox+19,120,oz+19];
  const header = { schemaVersion: 1 as const, bounds: { world:"world", min, max }, capturedAt: new Date().toISOString(),
    claimRevision:"test",snapshotId:crypto.randomUUID() };
  const indices: number[] = [], columns = [];
  for (let x=ox; x<ox+20; x++) for (let z=oz; z<oz+20; z++) {
    const wet = river === "sea" || river === "shoal" || river === "east" && x > 4 && x < 16 ||
      river === true && z > 4 && z < 16;
    const surfaceY = river === "hills" ? 64 + Math.floor((x+2*z)/9) : river === "shoal" ? 62 :
      wet ? 54 + (river === "east" ? z : x)%3 : 64;
    for (let y=min[1]; y<=max[1]; y++) indices.push(y <= surfaceY ? 1 : wet && y < 64 ? 2 : 0);
    columns.push({ x,z,surfaceY,waterY:wet ? 63 : null,claim:"allowed" as const,biome:"minecraft:river",slope:0 });
  }
  const volume = { ...header,indices,palette:["minecraft:air","minecraft:stone","minecraft:water"] };
  return { land:surveyCell(ox,oz,columns,volume),spatial:analyzeSpatialContext({ ...header,columns },volume) };
}

test("a route over a river becomes a staged, bed-anchored bridge; no bridge on dry level terrain", () => {
  const wet = tile(true);
  const crossing = forgeCrossing(wet,["n","s"],"Talweg",44,0,0);
  assert.ok(crossing);
  assert.equal(crossing.purpose,"bridge");
  const plan = designOf(crossing);
  assert.ok(plan.blocks.some(b => b.position[1] < -5));
  assert.ok(plan.blocks.every(b => b.position[1] >= -10));
  assert.equal(forgeCrossing(tile(false),["n","s"],"Talweg",44,0,0),undefined);
  for (let phase=0; phase<crossing.phases; phase++) {
    PhysicalProjectSchema.parse(landmarkJob({ ...crossing,phase },"HYBRID_DEPOT","Tal"));
  }
});

test("aerial staging builds its support first and removes exactly that support last", () => {
  const plot = forgePlot(tile(false),{ kind:"balloon", seed:3 },1,1);
  assert.ok(plot);
  const plan = designOf(plot);
  assert.equal(plan.phases[0].name,"scaffold");
  const last = plan.phases.at(-1)!;
  assert.equal(last.name,"unrig");
  assert.ok(last.blocks.every(b => b.state === "minecraft:air"));
  assert.deepEqual(last.blocks.map(b => b.position).reverse(),plan.phases[0].blocks.map(b => b.position));
  assert.deepEqual(designOf(JSON.parse(JSON.stringify(plot))).blocks,plan.blocks);
});

test("rotating the river rotates the pier samples and both deck ends", () => {
  const land = tile("east");
  const state = forgeCrossing(land,["w","e"],"Ostweg",48,0,0);
  assert.ok(state);
  const blocks = landmarkBlocks(state);
  for (let x=0; x<20; x++) assert.ok(blocks.some(b => String(b.position) === `${x},64,10`));
  for (let z=8; z<=12; z++) {
    const pier = blocks.filter(b => b.position[2] === z && b.position[1] < 64);
    assert.equal(Math.min(...pier.map(b => b.position[1])),54+z%3);
  }
});

test("a sailing ship displaces actual water and is moored to its measured bed, not a shallow shoal", () => {
  const sea = tile("sea");
  const order = {kind:"ship",seed:22,scale:2} as const;
  const ship = forgePlot(sea,order,0,0);
  assert.ok(ship);
  assert.equal(ship.origin[1],63);
  const blocks = landmarkBlocks(ship);
  const keel = blocks.filter(b => b.position[1] <= 63);
  assert.ok(keel.length > 40);
  assert.ok(keel.every(b => sea.land.materialAt(...b.position) === "minecraft:water"));
  const foot = keel.sort((a,b) => a.position[1]-b.position[1])[0].position;
  assert.equal(sea.land.materialAt(foot[0],foot[1]-1,foot[2]),"minecraft:stone");
  assert.ok(blocks.some(b => b.state.includes("wool") && b.position[1] > 66));
  assert.equal(forgePlot(tile("shoal"),order,0,0),undefined);
});

test("channels replay as sealed empty chambers before finishing; the cavern route stays open", () => {
  for (const kind of ["farm","cavern"] as const) {
    const state = forgePlot(tile(false),{kind,seed:9},0,0);
    assert.ok(state);
    const blocks = landmarkBlocks(state);
    const byPosition = new Map(blocks.map(b => [String(b.position),b.state]));
    const details = livingDetails(state,blocks.filter(b => b.state !== "minecraft:air"),[],
      p => (byPosition.get(String(p)) ?? "minecraft:air") === "minecraft:air");
    details.forEach(d => SiteDetailSchema.parse(d));
    const channel = details.find(d => d.kind === "channel");
    assert.ok(channel);
    assert.ok(!livingDetails(state,[],[],() => true).some(d => d.kind === "channel"));
    assert.equal(channel.fluid,kind === "farm" ? "water" : "lava");
    const [x,y,z] = channel.position;
    for (const dx of [-1,0,1]) {
      assert.equal(byPosition.get(`${x+dx},${y},${z}`),"minecraft:air");
      assert.equal(byPosition.get(`${x+dx},${y+1},${z}`),"minecraft:glass");
      for (const [dy,dz] of [[0,-1],[-1,0],[0,1]]) {
        assert.equal(byPosition.get(`${x+dx},${y+dy},${z+dz}`),"minecraft:stone_bricks");
      }
    }
    for (const dx of [-2,2]) assert.equal(byPosition.get(`${x+dx},${y},${z}`),"minecraft:stone_bricks");
    assert.ok(details.some(d => d.kind === "biome"));
    if (kind === "farm") assert.ok(details.some(d => d.kind === "resident"));
    else {
      const plan = designOf(state);
      assert.ok(walkPath({schemaVersion:1,kind,id:"vault",dimensions:{x:plan.width,y:plan.height,z:plan.depth},
        blocks:plan.blocks},[0,1,-8],[0,1,8]));
    }
    assert.deepEqual(landmarkBlocks(JSON.parse(JSON.stringify(state))),blocks);
  }
});

test("living details use observed supports and separate free positions for public books and villagers", () => {
  const state = streetState({schemaVersion:1,kind:"plaza",name:"Markt West",links:["n","s"],gates:[],wood:"oak",
    stone:"stone_bricks",ground:encodeGround(() => 0),seed:7},0,0,[0,64,0],0);
  state.lore = "Tal & Fluss";
  const mask = [1,2,3].map(x => ({position:[x,64,1] as Position,state:"minecraft:stone_bricks"}));
  const details = livingDetails(state,mask,["Zunft: Weber."],([x,y]) => x !== 1 || y !== 66);
  const book = details.find(d => d.kind === "chronicle");
  const resident = details.find(d => d.kind === "resident");
  assert.ok(book && resident);
  assert.equal(resident.species,"villager");
  assert.deepEqual(book.pages,["Tal Fluss","Zunft: Weber."]);
  assert.deepEqual([book.position[0],resident.position[0]].sort(),[2,3]);
  assert.deepEqual(livingDetails(state,[],[],() => true),[]);
  for (const d of details) SiteDetailSchema.parse(d);
});

test("a nine-tile expedition follows terrain seams, splits phases and replays a large craft", () => {
  const tiles = Array.from({length:9},(_,n) => tile(false,(n%3-1)*20,(Math.floor(n/3)-1)*20));
  const site = joinTiles(tiles);
  assert.throws(() => joinTiles([...tiles.slice(1),tiles[1]]),/Missing survey tile/);
  const massif = forgePlot(site,{kind:"mountain",seed:37,scale:3},-1,-1);
  assert.ok(massif);
  const mountain = landmarkBlocks(massif);
  assert.ok(mountain.length > 12_000);
  assert.ok(mountain.some(b => b.position[1] > 88));
  assert.ok(JSON.stringify(massif).length < 65_536);
  const ship = forgePlot(site,{kind:"spaceship",seed:37,scale:3},-1,-1);
  assert.ok(ship);
  assert.equal(ship.cells,3);
  const design = designOf(ship);
  assert.ok(design.depth > 50);
  assert.equal(design.phases.at(-1)?.name,"unrig");
  assert.deepEqual(landmarkBlocks(JSON.parse(JSON.stringify(ship))),landmarkBlocks(ship));
  for (const state of [massif,ship]) {
    for (let phase=0; phase<state.phases; phase++) {
      const job = PhysicalProjectSchema.parse(landmarkJob({...state,phase},"HYBRID_DEPOT","Mosaik"));
      assert.deepEqual([job.i,job.j],[0,0]);
    }
  }
});

test("terrain profiles use the measured grid, and riverbanks keep the wet channel unobstructed", () => {
  const hills = tile("hills");
  const forest = forgePlot(hills,{kind:"forest",seed:3},0,0);
  assert.ok(forest);
  const trunks = landmarkBlocks(forest).filter(b => b.state.includes("_log"));
  assert.ok(trunks.some(({position:[x,y,z]}) => y === hills.land.column(x,z).ground!+1));
  const river = tile(true);
  const bank = forgePlot(river,{kind:"riverbank",seed:8},0,0);
  assert.ok(bank);
  const ground = landmarkBlocks(bank);
  assert.ok(ground.some(b => /sand|gravel/.test(b.state)));
  assert.ok(ground.every(({position:[x,,z]}) => !river.land.column(x,z).water));
});

test("renewal weathers a recorded home in place and persists every remaining target without enlarging its mask", () => {
  const origin:Position = [-17060,64,24520];
  const home = houseState(fallbackHouse(317,"residence","plains"),"residence",90,-853,1226,origin,0);
  const original = landmarkBlocks(home);
  const retained = weatheredFabric(original,64,187);
  assert.ok(retained);
  const {state,site} = demolishState(original.map(b => b.position),64,[origin],-853,1226,origin,"Säulenhof",1,retained);
  const targets = site.flatMap(chunk => decodeSite(chunk,state.origin));
  assert.deepEqual(new Set(targets.map(b => String(b.position))),new Set(original.map(b => String(b.position))));
  assert.ok(targets.some(b => b.state === "minecraft:air"));
  assert.ok(targets.some(b => /moss|cracked|leaves/.test(b.state)));
  for (const {position,state} of targets) {
    const preserved = retained.get(String(position));
    if (preserved) assert.equal(state,preserved);
  }
  assert.throws(() => decodeSite("1.1.1?",origin),/Invalid site phase/);
});

const cell = (i: number, j: number, state: ArchitectCellRow["state"] = "built"): ArchitectCellRow =>
  ({ i, j, state, kind: "residence", label: "x", attempts: 1, jobId: null, updatedAt: 0 });

function world(at: (x: number, y: number, z: number) => string | undefined) {
  const position = { x: 0.5, y: 65, z: 0.5,
    offset(dx: number, dy: number, dz: number) { return { x: this.x + dx, y: this.y + dy, z: this.z + dz }; } };
  return { entity: { position },
    blockAt: (p: { x: number; y: number; z: number }) => {
      const name = at(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      return name === undefined ? null : { name };
    } } as unknown as Bot;
}

test("landmark readback distinguishes missing blocks eligible for repair from unloaded chunks", () => {
  const design = [
    { position: [1, 65, 0] as Position, state: "minecraft:oak_stairs[facing=east]" },
    { position: [2, 65, 0] as Position, state: "minecraft:cobblestone" },
    { position: [3, 65, 0] as Position, state: "minecraft:oak_planks" }
  ];
  const bot = world(x => x === 1 ? "oak_stairs" : x === 2 ? "air" : undefined);
  assert.deepEqual(inspectLandmark(bot, design), { missing: [design[1]], unknown: 1 });
});

test("landmark parcels sit beside the settlement and face their gate toward it", () => {
  const cells = [cell(0, 0), cell(1, 0), cell(0, 1, "pending")];
  const sites = landmarkSites(cells, new Set());
  assert.ok(sites.length > 0);
  for (const [i0, j0] of sites) for (const c of cells) assert.ok(!(c.i >= i0 && c.i < i0 + 3 && c.j >= j0 && c.j < j0 + 3));
  assert.ok(!landmarkSites(cells, new Set([sites[0].join(",")])).some(s => s.join() === sites[0].join()));
  assert.equal(rotationToward(0, -4, cells), 0);
  assert.equal(rotationToward(0, 3, cells), 180);
  assert.equal(rotationToward(-4, 0, cells), 270);
  assert.equal(rotationToward(3, 0, cells), 90);
});

test("parcel survey levels gentle terrain, clears trees and refuses player builds or water", () => {
  const plan = { width: 20, depth: 20 };
  const hill = (x: number, z: number) => 64 + (x > 15 ? 2 : 0) - (z < 2 ? 1 : 0);
  const meadow = world((x, y, z) => {
    if (x === 5 && z === 5 && y > 64 && y <= 69) return "oak_log";
    if (Math.abs(x - 5) <= 1 && Math.abs(z - 5) <= 1 && y === 69) return "oak_leaves";
    return y <= hill(x, z) ? "grass_block" : "air";
  });
  const site = surveyParcel(meadow, plan, 0, 0);
  assert.ok(typeof site === "object");
  assert.equal(site.y, 64);
  assert.ok(site.blocks.some(b => String(b.position) === "5,66,5" && b.state === "minecraft:air"));
  assert.ok(site.blocks.some(b => String(b.position) === "18,66,10" && b.state === "minecraft:air"));
  assert.ok(site.blocks.some(b => String(b.position) === "3,64,0" && b.state.startsWith("minecraft:grass_block")));
  assert.equal(surveyParcel(world((x, y, z) => x === 3 && z === 3 && y === 65 ? "chest" : y <= 64 ? "dirt" : "air"), plan, 0, 0), "artificial");
  assert.equal(surveyParcel(world((x, y) => y <= 63 ? "dirt" : y === 64 ? (x === 2 ? "water" : "dirt") : "air"), plan, 0, 0), "water");
  assert.equal(surveyParcel(world((x, y) => y <= 64 + (x >= 10 ? 20 : 0) ? "stone" : "air"), plan, 0, 0), "steep");
});

test("landmark phases are valid physical jobs: platform first, then the castle in world coordinates", () => {
  const recipe = fallbackCastle(4, "Burg Tal", "plains");
  const origin: Position = [100, 64, 200];
  const site = Array.from({ length: 5000 }, (_, n) => ({ position: [100 + n % 59, 60 + n % 17, 200 + Math.floor(n / 59)] as Position,
    state: ["minecraft:air", "minecraft:dirt", "minecraft:grass_block[snowy=false]"][n % 3] }));
  const chunks = encodeSite(site, origin);
  assert.equal(chunks.length, 2);
  assert.ok(chunks.every(chunk => chunk.length < 65_536), "fits the architect_meta value limit");
  assert.deepEqual(chunks.flatMap(chunk => decodeSite(chunk, origin)), site);
  const state = landmarkState(recipe, 90, 0, 0, origin, chunks.length);
  assert.ok(JSON.stringify(state).length < 65_536);
  const first = PhysicalProjectSchema.parse(landmarkJob(state, "AUTONOMOUS_SURVIVAL", "Tal", decodeSite(chunks[0], origin)));
  assert.equal(first.blocks.length, 3_800);
  assert.equal(first.landmark?.phases, 2 + generateCastle(recipe, 90).phases.length);
  const walls = PhysicalProjectSchema.parse(landmarkJob({ ...state, phase: 2 }, "AUTONOMOUS_SURVIVAL", "Tal"));
  assert.ok(walls.blocks.every(b => b.position[0] >= 100 && b.position[1] >= 64 && b.position[2] >= 200));
  assert.ok(walls.blocks.some(b => b.state.includes("[")));
});

test("stateful targets compare by base name and a wall banner follows its support in placement order", () => {
  const blocks = [
    { position: [2, 65, 0] as Position, state: "minecraft:stone_brick_stairs[facing=north,half=bottom,shape=straight,waterlogged=false]" },
    { position: [3, 65, 0] as Position, state: "minecraft:stone_bricks" },
    { position: [3, 65, 1] as Position, state: "minecraft:red_wall_banner[facing=south]" }
  ];
  const before = world((x, y, z) => y === 64 ? "stone" : x === 2 && y === 65 && z === 0 ? "stone_brick_stairs" : "air");
  assert.deepEqual(nearbyBatch(before, [blocks[2]], 0, undefined, 8), []);
  assert.deepEqual(nearbyBatch(before, blocks, 0, undefined, 8).map(b => b.position), [[3, 65, 0], [3, 65, 1]]);
  assert.deepEqual(nearbyBatch(before, blocks, 0, undefined, 8, 1).map(b => b.position), [[3, 65, 0]]);
  const after = world((x, y, z) => y === 64 ? "stone" : y === 65 && z === 0 && x >= 2 ? "stone_bricks" : "air");
  assert.deepEqual(nearbyBatch(after, blocks, 0, undefined, 8).map(b => b.position), [[3, 65, 1]]);
});

test("each pooled model keeps its own minimum gap and daily cap", () => {
  const db = new BotDatabase(":memory:");
  const model = { ...FLAGSHIPS[0], gapMs: 60_000, rpd: 2 };
  const t0 = Date.parse("2026-12-20T10:00:00Z");
  assert.equal(takeModelSlot(db, model, t0), true);
  assert.equal(takeModelSlot(db, model, t0 + 30_000), false);
  assert.equal(takeModelSlot(db, model, t0 + 60_000), true);
  assert.equal(takeModelSlot(db, model, t0 + 600_000), false, "daily cap reached");
  assert.equal(takeModelSlot(db, model, Date.parse("2026-12-21T00:01:00Z")), true, "new UTC day");
  assert.equal(takeModelSlot(db, FLAGSHIPS[1], t0), true, "caps are per model");
});

test("expert houses run through the phased pipeline on one parcel with their own purpose", () => {
  const state = houseState(fallbackHouse(9, "civic", "plains", "Rathaus"), "civic", 90, 4, -2, [100, 64, 200], 1);
  assert.equal(state.kind, "house");
  assert.equal(state.phases, 1 + designOf(state).phases.length);
  const job = PhysicalProjectSchema.parse(landmarkJob({ ...state, phase: 1 }, "HYBRID_DEPOT", "Ort"));
  assert.equal(job.purpose, "civic");
  assert.ok(job.schematic.startsWith("house-"));
  assert.ok(job.blocks.length > 0 && job.blocks.every(b => b.position[0] >= 100 && b.position[0] < 119));
});

test("street cells survey terrain, keep trees and other land, and run as a phased street job", () => {
  // Ground at y=64 rising to 65 in the east; a tree trunk at (5,5); grass tufts everywhere; one claimed column.
  const bot = world((x, y, z) => {
    if (x < 0 || x >= 20 || z < 0 || z >= 20) return "air";
    const g = x >= 10 ? 65 : 64;
    if (x === 5 && z === 5 && y > g && y < g + 5) return "oak_log";
    if (y === g + 1) return "short_grass";
    return y <= g ? "grass_block" : "air";
  });
  const survey = surveyStreet(bot, 0, 0, (x, z) => !(x === 19 && z === 19));
  if (typeof survey === "string") return assert.fail(survey);
  assert.ok(survey.y === 64 || survey.y === 65);
  assert.equal(survey.ground[5 * 20 + 5], "#");
  assert.equal(survey.ground[19 * 20 + 19], "#");
  assert.deepEqual(survey.vegetation.get("0,0"), [[0, 65, 0]]);
  const state = streetState({ schemaVersion: 1, kind: "main", name: "Brunnenstraße", links: ["n", "s"], gates: ["e"], wood: "spruce",
    stone: "cobblestone", ground: survey.ground, seed: 3 }, 2, -1, [0, survey.y, 0], 0);
  const job = PhysicalProjectSchema.parse(landmarkJob(state, "HYBRID_DEPOT", "Ort"));
  assert.equal(job.purpose, "street");
  assert.ok(job.blocks.every(b => !(b.position[0] === 5 && b.position[2] === 5)));
  assert.ok(job.blocks.every(b => b.position[1] === (b.position[0] >= 10 ? 65 : 64) || b.state.includes("_slab")), "paving replaces the ground block");
  assert.ok(job.blocks.some(b => b.state.includes("_slab")), "a ramp where the street climbs");
});

test("a street cell that is mostly water is reported blocked, not unloaded", () => {
  const bot = world((x, y) => y <= 62 ? "sand" : y <= 64 ? "water" : "air");
  assert.equal(surveyStreet(bot, 0, 0, () => true), "blocked");
});

test("demolition clears above ground, restores meadow at ground level and fills below", () => {
  const { state, site } = demolishState([[0, 66, 0], [0, 65, 0], [0, 64, 0], [1, 63, 0]], 64, [[3, 64, 3]], 1, 1, [0, 63, 0], "Haus");
  assert.equal(state.kind, "demolish");
  const blocks = site.flatMap(chunk => decodeSite(chunk, state.origin));
  assert.deepEqual(blocks.map(b => b.state), ["minecraft:air", "minecraft:air", "minecraft:dirt", "minecraft:grass_block[snowy=false]"]);
  assert.deepEqual(blocks.map(b => b.position[1]),[66,65,63,64],"remove top down, then fill from below");
  const job = PhysicalProjectSchema.parse(landmarkJob(state, "HYBRID_DEPOT", "Ort", decodeSite(site[0], state.origin)));
  assert.equal(job.purpose, "demolition");
  assert.deepEqual(job.roads, [[3, 64, 3]]);
});

test("organic terraforming eases the plot edge into the hill instead of leaving a cliff", () => {
  const plan = { width: 10, depth: 10 };
  // Plot ground at 64, a hill rising to 70 east of the plot, a tree at x=12 and a kept street at x=-1..-4.
  const hill = (x: number) => x >= 10 ? 70 : 64;
  const terrain = world((x, y, z) => {
    if (x === 12 && z === 2 && y > 70 && y <= 74) return "oak_log";
    return y <= hill(x) ? "grass_block" : "air";
  });
  const site = surveyParcel(terrain, plan, 0, 0, false, { width: 4, keep: x => x < 0 });
  assert.ok(typeof site === "object");
  const tops = new Map<string, number>();
  for (const b of site.blocks) if (b.state.startsWith("minecraft:grass_block")) tops.set(`${b.position[0]},${b.position[2]}`, b.position[1]);
  const row = [10, 11, 12, 13].map(x => tops.get(`${x},5`));
  assert.ok(row.every(h => h === undefined || (h >= 64 && h <= 70)), "slope stays between platform and hill");
  assert.ok((tops.get("10,5") ?? 70) < 70, "the cut next to the plot is lowered");
  const defined = row.filter((h): h is number => h !== undefined);
  assert.ok(defined.every((h, n) => n === 0 || h >= defined[n - 1]), "the slope rises steadily");
  assert.ok(!site.blocks.some(b => b.position[0] < 0), "kept columns stay untouched");
  assert.ok(!site.blocks.some(b => b.position[0] === 12 && b.position[2] === 2), "trees stay standing");
  const chunks = encodeSite(site.blocks, [0, 64, 0]);
  assert.deepEqual(chunks.flatMap(chunk => decodeSite(chunk, [0, 64, 0])), site.blocks, "meadow plants survive encoding");
});

test("cathedrals and gardens run through the same phased 3x3 landmark pipeline", async () => {
  const { fallbackCathedral, fallbackGarden } = await import("@festas/city-planner");
  for (const [kind, recipe] of [["cathedral", fallbackCathedral(3, "Dom", "plains")], ["garden", fallbackGarden(1, "Garten", "plains")]] as const) {
    const state = landmarkState(recipe, 90, 0, 0, [0, 64, 0], 1, Date.now(), kind);
    assert.equal(state.kind, kind);
    assert.equal(state.phases, 1 + designOf(state).phases.length);
    const job = PhysicalProjectSchema.parse(landmarkJob({ ...state, phase: 1 }, "HYBRID_DEPOT", "Ort"));
    assert.ok(job.schematic.startsWith(`${kind}-`));
    assert.ok(job.blocks.length > 0 && job.blocks.length <= 4_000);
  }
});

test("studio designs run through the phased pipeline on a plot and on a grand parcel", async () => {
  const { fallbackDesign } = await import("@festas/city-planner");
  const { designState } = await import("./landmark.js");
  for (const [footprint, cells] of [["plot", 1], ["grand", 3]] as const) {
    const state = designState(fallbackDesign(5, footprint, "civic", "Halle"), "civic", 180, 2, 3, [10, 64, 10], 1, cells);
    assert.equal(state.kind, "design");
    assert.equal(state.phases, 1 + designOf(state).phases.length);
    const job = PhysicalProjectSchema.parse(landmarkJob({ ...state, phase: 1 }, "HYBRID_DEPOT", "Ort"));
    assert.ok(job.schematic.startsWith("design-"));
    assert.equal(job.purpose, cells === 1 ? "civic" : "landmark");
  }
});

test("a library schematic is planted on level ground, replays from its own recipe and stays out of water", () => {
  const house = exportSchematic(generateSeed({ id:"h",kind:"house" }).blocks,{ name:"Fachwerkhaus" });
  const schematic = { name:"Fachwerkhaus",data:Buffer.from(house).toString("base64"),rotation:1 as const };
  const plot = forgePlot(tile(false),{ kind:"schematic",seed:4,name:"Fachwerkhaus",schematic },0,0);
  assert.ok(plot);
  assert.equal(plot.kind,"forge");
  assert.equal(plot.purpose,"schematic");
  const plan = designOf(plot);
  const expected = importSchematic(house,{ rotation:1 }).plan;
  assert.deepEqual([plan.width,plan.height,plan.depth],[expected.dimensions.x,expected.dimensions.y,expected.dimensions.z]);
  assert.ok(plan.blocks.length >= expected.blocks.length);
  assert.deepEqual(designOf(JSON.parse(JSON.stringify(plot))).blocks,plan.blocks,"the stored recipe alone replays the build");
  for (let phase=0; phase<plot.phases; phase++) PhysicalProjectSchema.parse(landmarkJob({ ...plot,phase },"HYBRID_DEPOT","Tal"));
  assert.equal(forgePlot(tile("hills"),{ kind:"schematic",seed:4,schematic },0,0),undefined,"sloping ground is refused");
  assert.equal(forgePlot(tile("sea"),{ kind:"schematic",seed:4,schematic },0,0),undefined,"open water is refused");
  assert.throws(() => forgePlot(tile(false),{ kind:"schematic",seed:4 },0,0),/Missing schematic/);
});
