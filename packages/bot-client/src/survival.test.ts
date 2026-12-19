import test from "node:test";
import { mkdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { ArchitecturalCharterSchema, AtlasPublishRequestSchema, baseBlock, LivingBuildRequestSchema, PhysicalProjectSchema, SettlementEraSchema, validateBuildApplyRequest } from "@festas/shared";
import { fallbackGarden, fallbackHouse, generateGarden, layoutTown } from "@festas/city-planner";
import { quotaLimited } from "./architect-provider.js";
import { nextQuotaReset, QUOTA_RESET_MARGIN_MS } from "@festas/world-brain";
import { SnapshotUnavailable, type CityArchitect } from "./architect-loop.js";
import { ProviderQuotaError } from "./llm-http.js";
import { designViewKey, SettlementLoop } from "./settlement-loop.js";
import { PIPELINE, WorldDirector } from "./world-director.js";
import { decodeSite, demolishState, houseState, landmarkBlocks, landmarkJob, parcelOrigin } from "./landmark.js";
import { actionAllowed } from "./project-site.js";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import minecraftData from "minecraft-data";
import type { Position } from "@festas/shared";
import { BotDatabase } from "./database.js";
import { SurvivalQueue, reserved } from "./survival.js";
import { SurvivalActions, Unreachable } from "./survival-actions.js";
import { Heightfield } from "@festas/masterplan";
import { GigaBuilder, type GigaHost } from "./giga/orchestrator.js";
import { parseMeta } from "./giga/types.js";
import { tally } from "./giga/packages.js";

const bounds = { world: "world", min: [-50, 50, -50] as Position, max: [50, 100, 50] as Position };
const job = {
  id: "one", purpose: "residence", mode: "HYBRID_DEPOT" as const,
  blocks: [66, 65].map(y => ({ position: [0, y, 0] as Position, state: "minecraft:oak_planks" }))
};

function setup() {
  const meta = new Map<string, string>();
  const db = {
    getArchitectMeta: (k: string) => meta.get(k),
    setArchitectMeta: (k: string, v: string) => meta.set(k, v),
    listArchitectCells: () => []
  } as unknown as BotDatabase;
  const blocks = new Map<number, string>([[64, "grass_block"]]);
  const actions: string[] = [];
  const pos = (x: number, y: number, z: number) => ({
    x, y, z, offset: (a: number, b: number, c: number) => pos(x + a, y + b, z + c),
    minus: (p: PositionVector) => pos(x - p.x, y - p.y, z - p.z),
    norm: () => Math.hypot(x, y, z), clone: () => pos(x,y,z), normalize: () => pos(x,y,z),
    floored: () => pos(Math.floor(x), Math.floor(y), Math.floor(z)),
    distanceTo: (p: PositionVector) => Math.hypot(x - p.x, y - p.y, z - p.z)
  });
  type PositionVector = { x: number; y: number; z: number };
  const item = { name: "oak_planks", count: 2 };
  const bot = {
    entity: { position: pos(2, 65, 0) }, entities: {}, game: { gameMode: "survival" }, health: 20,
    inventory: { items: () => [item] }, heldItem: item,
    blockAt: (p: PositionVector) => ({
      position: p, name: blocks.get(p.y) ?? "air", boundingBox: "block", diggable: true
    }),
    canSeeBlock: () => true, canDigBlock: () => true, equip: async () => {},
    dig: async ({ position }: { position: PositionVector }) => { actions.push("dig"); blocks.delete(position.y); },
    placeBlock: async ({ position }: { position: PositionVector }) => {
      actions.push("place"); blocks.set(position.y + 1, item.name); item.count--;
    }
  } as unknown as Bot;
  const queue = (allowed = true) => new SurvivalQueue(bot, db, bounds, async () => allowed, () => true);
  return { db, blocks, actions, queue, bot, pos };
}

test("confirmed views round-trip in SQLite without truncating generated IDs or mixing towns", t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const town = `town:${"a".repeat(32)}:`;
  const id = `generated-${"b".repeat(64)}`;
  db.setArchitectMeta(designViewKey(town, id), "front");
  assert.equal(db.getArchitectMeta(designViewKey(town, id)), "front");
  assert.ok(!db.getArchitectMeta(designViewKey(town, id.slice(0,-1)+"c")));
  assert.ok(!db.getArchitectMeta(designViewKey("another", id)));
});

test("guarded Paper construction bypasses material gathering and reconciles a lost reply after restart", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ["Date"] });
  const { bot, actions } = setup();
  bot.inventory.items = () => [];
  const key = `town:${createHash("sha256").update(JSON.stringify(bounds)).digest("hex").slice(0,32)}:`;
  db.setSettlementWork(key, JSON.stringify({
    ...job, id: crypto.randomUUID(), version: 1, schematic: "depot", purpose: "starter_depot",
    origin: [0,65,0], roads: [[0,65,0]], i: 0, j: 0
  }));
  let published = 0;
  const reader: Pick<CityArchitect, "snapshot" | "surveyFoundingSite" | "applyProjectBatch"> = {
    async surveyFoundingSite() { throw new Error("unexpected planning"); },
    async applyProjectBatch(request) {
      published++;
      assert.deepEqual(request.blocks.map(b => b.position[1]),[0,1],"both courses, lower before upper");
      assert.ok(db.getArchitectMeta(key + "bridgePending"));
      throw new Error("lost reply");
    },
    async snapshot(op, min, max, schema) {
      assert.equal(op, "volume");
      return schema.parse({ schemaVersion: 1, snapshotId: crypto.randomUUID(), claimRevision: "a",
        bounds: { world: "world", min, max }, capturedAt: new Date().toISOString(),
        indices: [0,0], palette: ["minecraft:oak_planks"] });
    }
  };
  const restart = () => new SettlementLoop(db, reader, {
    world: "world", zone: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 }, minY: 50, maxY: 100,
    maxRadiusCells: 2, intervalMs: 0, plannerIntervalMs: 1200000, resourceMode: "HYBRID_DEPOT",
    bridgeBuild: true, redisHost: "", redisPort: 0, redisUsername: "", redisPassword: ""
  }, ":memory:", "model", { ready: () => false, async call() { throw new Error("unexpected planning"); } });
  await assert.rejects(restart().step(bot, () => true), /lost reply/);
  assert.equal(await restart().step(bot, () => true), "bridge-review");
  t.mock.timers.tick(16_000);
  assert.equal(await restart().step(bot, () => true), "bridge-confirmed");
  assert.equal(published, 1);
  assert.deepEqual(actions, []);
});

function establishedTown(db:BotDatabase, extent=50, delaySnapshot?:() => void, extra:Partial<ConstructorParameters<typeof SettlementLoop>[2]> = {}) {
  const {bot} = setup();
  const area = {world:"world",min:[-extent,extra.minY ?? 50,-extent],max:[extent,extra.maxY ?? 100,extent]};
  const scope = createHash("sha256").update(JSON.stringify(area)).digest("hex").slice(0,32);
  const key = `town:${scope}:`;
  const site = { biomes:[{name:"minecraft:plains",columns:400}],elevation:{min:64,median:64,max:64},
    waterPercent:0,woods:["minecraft:oak_log"],stones:["minecraft:cobblestone"] };
  const palette = {primary:["minecraft:oak_planks"],accent:["minecraft:cobblestone"],road:"minecraft:cobblestone",light:"minecraft:torch"};
  db.evolution(scope).found(ArchitecturalCharterSchema.parse({
    schemaVersion:1,name:"Aue",identity:"Felder",siteRationale:"Lehm",
    form:{roof:"hip",roofRise:3,overhang:1,facadeRhythm:3,windows:"narrow"},
    eraPalettes:Object.fromEntries(SettlementEraSchema.options.map(era => [era,palette]))
  }));
  db.setArchitectMeta(key+"site",JSON.stringify(site));
  const town = layoutTown({seed:5,center:[0,0],cells:[]});
  db.setArchitectMeta(key+"townPlan",JSON.stringify(town));
  db.setArchitectMeta(key+"townWorks","2");
  db.setArchitectMeta(key+"scoutAfter",String(Date.now()+3_600_000));
  db.putArchitectCell({i:0,j:0,kind:"plaza",label:"platz",jobId:null,attempts:1,state:"built",updatedAt:Date.now()});
  db.putArchitectCell({i:1,j:0,kind:"street",label:"weg",jobId:null,attempts:1,state:"built",updatedAt:Date.now()});
  const director = new WorldDirector(db,key);
  const regionId = director.region(town,db.evolution(scope).charter()!,"PIONEER_CAMP");
  const live = new Map<string,string>();
  const material = (x:number,y:number,z:number) => live.get(`${x},${y},${z}`) ?? (y > 64 ? "air" : "grass_block");
  const original = bot.blockAt;
  bot.blockAt = p => {
    const b = original(p);
    if (b) b.name = material(p.x,p.y,p.z);
    return b;
  };
  let batches = 0;
  const reader:ConstructorParameters<typeof SettlementLoop>[1] = {
    async surveyFoundingSite() { throw new Error("unexpected founding"); },
    async snapshot(op,min,max,schema) {
      delaySnapshot?.();
      const columns = [], indices = [], palette:string[] = [];
      for (let x=min[0];x<=max[0];x++) for (let z=min[2];z<=max[2];z++) {
        columns.push({x,z,biome:"minecraft:plains",surfaceY:64,waterY:null,slope:0,claim:"allowed"});
        for (let y=min[1];y<=max[1];y++) {
          const block = `minecraft:${material(x,y,z)}`;
          if (!palette.includes(block)) palette.push(block);
          indices.push(palette.indexOf(block));
        }
      }
      return schema.parse({schemaVersion:1,snapshotId:crypto.randomUUID(),claimRevision:"a",
        bounds:{world:"world",min,max},capturedAt:new Date().toISOString(),
        ...(op === "volume" ? {indices,palette} : {columns})});
    },
    async applyProjectBatch(input) {
      const {origin:[x,y,z],blocks,jobId,requestId} = validateBuildApplyRequest(input);
      batches++;
      for (const {position:[u,v,w],state} of blocks) live.set(`${x+u},${y+v},${z+w}`,state.slice(10).split("[")[0]);
      return {schemaVersion:2,jobId,requestId,status:"completed",appliedBlocks:blocks.length,skippedBlocks:0,
        snapshotRevision:"a",error:null};
    }
  };
  const restart = () => new SettlementLoop(db,reader,{
    world:"world",zone:{minX:-extent,maxX:extent,minZ:-extent,maxZ:extent},minY:50,maxY:100,
    maxRadiusCells:2,intervalMs:0,plannerIntervalMs:1200000,resourceMode:"HYBRID_DEPOT",bridgeReach:47,
    bridgeBuild:true,redisHost:"",redisPort:0,redisUsername:"",redisPassword:"",...extra
  },":memory:","model",{ready:() => false,async call(){throw new Error("free provider on cooldown");}});
  return { key,town,director,regionId,reader,live,bot,restart,step:() => restart().step(bot,() => true),batches:()=>batches };
}

test("the live-map atlas is published once per change, backs off on failure and never blocks building", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const { key,reader,step,regionId } = establishedTown(db);
  const sent: unknown[] = [];
  let failure: "none" | "throw" | "paused" = "none";
  reader.publishAtlas = async request => {
    sent.push(request);
    const { requestId,revision } = AtlasPublishRequestSchema.parse(request);
    if (failure === "throw") throw new Error("Redis down: secret-token");
    if (failure === "paused") return { schemaVersion:1,requestId,status:"error",revision:null,error:{ code:"PAUSED",message:"Paused" } };
    return { schemaVersion:1,requestId,status:"ok",revision,bluemap:"active",sets:1,markers:1,maps:1,error:null };
  };
  const house = (id:string,x:number) => db.world.record({ scope:key,id,kind:"house",regionId,version:"1",i:0,j:0,baseY:64,
    mask:[x,x+1,x+2].flatMap(u => [0,1].map(v => ({ position:[u,65+v,0] as Position,state:"minecraft:oak_planks" }))),
    score:7,builtAt:Date.now(),disposition:"active" });
  assert.equal(await step(),"atlas-published","the founded civilization alone is already worth showing");
  assert.notEqual(await step(),"atlas-published","an unchanged world is not republished, and the 10 minute pacing holds");
  assert.equal(sent.length,1);
  const warnings: string[] = [];
  t.mock.method(console,"warn",(message:string) => warnings.push(message));
  house(crypto.randomUUID(),0);
  t.mock.timers.tick(601_000);
  assert.equal(await step(),"atlas-published");
  assert.equal(sent.length,2);
  const document = AtlasPublishRequestSchema.parse(sent.at(-1));
  assert.equal(document.world,"world");
  assert.ok(document.sets.some(set => set.id === "constructs" && set.markers.length === 1));
  t.mock.timers.tick(601_000);
  assert.notEqual(await step(),"atlas-published","an unchanged world is not republished");
  assert.equal(sent.length,2);
  house(crypto.randomUUID(),10);
  failure = "throw";
  t.mock.timers.tick(601_000);
  assert.notEqual(await step(),"atlas-published");
  assert.equal(sent.length,3);
  assert.deepEqual(warnings,["Architect atlas unavailable"],"no error text, host or secret reaches the log");
  t.mock.timers.tick(120_000);
  await step();
  assert.equal(sent.length,3,"retries wait for the back-off");
  failure = "paused";
  t.mock.timers.tick(200_000);
  assert.notEqual(await step(),"atlas-published");
  assert.equal(sent.length,4);
  assert.equal(warnings.at(-1),"Architect atlas rejected (PAUSED)");
  failure = "none";
  t.mock.timers.tick(1_801_000);
  assert.equal(await step(),"atlas-published");
});

test("a terminal Paper rejection reconciles the written prefix and isolates only the unsupported fixture across restarts", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const { key,reader,step,live } = establishedTown(db);
  const fixtures = Array.from({length:24},(_,n) => ({position:[5+n,65,0] as Position,state:"minecraft:lantern"}));
  live.set(String([8,64,0]),"oak_slab");
  db.setSettlementWork(key,JSON.stringify({
    ...job,id:crypto.randomUUID(),version:1,schematic:"lighting",purpose:"landmark",
    origin:[5,65,0],roads:[[4,65,0]],i:0,j:0,blocks:fixtures,
    landmark:{id:crypto.randomUUID(),name:"Allee",phase:4,phases:5}
  }));
  const apply = reader.applyProjectBatch!;
  const sent: number[][] = [];
  reader.applyProjectBatch = async request => {
    const {origin,blocks,jobId,requestId} = validateBuildApplyRequest(request);
    const xs = blocks.map(b => origin[0]+b.position[0]);
    sent.push(xs);
    const index = xs.indexOf(8);
    if (index < 0 || sent.length > 2) return apply(request);
    for (const x of xs.slice(0,index)) live.set(`${x},65,0`,"lantern");
    return {schemaVersion:2,jobId,requestId,status:"error",worldState:index ? "partial" : "unchanged",
      appliedBlocks:index,skippedBlocks:0,snapshotRevision:"a",error:{code:"DENIED",message:"Unsupported placement"}};
  };
  assert.equal(await step(),"bridge-review");
  assert.equal(sent[0].length,24);
  assert.equal(live.get("7,65,0"),"lantern");
  assert.equal(live.has("9,65,0"),false);
  t.mock.timers.tick(5_000);
  assert.equal(await step(),"bridge-reconciled","do not wait for the lost-reply timeout after a definitive reply");
  assert.equal(db.getArchitectMeta(key+"bridgePending"),"");
  assert.equal(await step(),"bridge-written");
  assert.deepEqual(sent[1],fixtures.slice(4).map(b => b.position[0]),"continue the other 20 in one packet");
  assert.equal(await step(),"bridge-confirmed");
  assert.ok(db.settlementWork(key),"the phase is not finished without the isolated target");
  t.mock.timers.tick(181_000);
  live.set("8,64,0","stone");
  assert.equal(await step(),"bridge-written");
  assert.deepEqual(sent[2],[8]);
  assert.equal(await step(),"bridge-confirmed");
});

test("only an unambiguous support rejection parks a target; slice-wide skip totals are not a failed index", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const { key,reader,step,live } = establishedTown(db);
  const blocks = [4,5,6,7,8].map(x => ({position:[x,65,0] as Position,state:"minecraft:lantern"}));
  db.setSettlementWork(key,JSON.stringify({
    ...job,id:crypto.randomUUID(),version:1,schematic:"lighting",purpose:"landmark",
    origin:[4,65,0],roads:[[3,65,0]],i:0,j:0,blocks,
    landmark:{id:crypto.randomUUID(),name:"Tor",phase:1,phases:2}
  }));
  const sent:number[][] = [];
  reader.applyProjectBatch = async ({origin,blocks,jobId,requestId}) => {
    const xs = blocks.map(b => origin[0]+b.position[0]);
    sent.push(xs);
    const partial = sent.length === 2;
    if (partial) {
      live.set(`${xs[0]},65,0`,"lantern");
      live.set(`${xs[3]},65,0`,"lantern"); // Already present at preflight, after the failed target.
    }
    return {schemaVersion:2,jobId,requestId,status:"error",worldState:partial ? "partial" : "unchanged",
      appliedBlocks:Number(partial),skippedBlocks:Number(partial),snapshotRevision:"a",
      error:{code:"DENIED",message:"Unsupported placement"}};
  };
  assert.equal(await step(),"bridge-isolated");
  assert.equal(await step(),"bridge-review");
  assert.equal(sent[1].length,4);
  assert.ok(!sent[1].includes(sent[0][0]));
  assert.equal(await step(),"bridge-reconciled");
  assert.equal(await step(),"bridge-isolated");
  assert.deepEqual(sent[2].sort(),sent[1].slice(1,3).sort(),"do not guess which of the remaining targets failed");
});

test("a loaded but distant submerged pier can be approached from its bank when the walk is blocked",async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const {key,reader,step,bot,live,batches} = establishedTown(db,140);
  const bed = Array.from({length:20},(_,n) => n > 4 && n < 16 ? -10 : 0);
  const bridge = landmarkJob({id:crypto.randomUUID(),kind:"forge",purpose:"bridge",name:"Fluss",lore:"",
    origin:[100,64,0],i0:5,j0:0,cells:1,rotation:0,phase:0,phases:3,siteChunks:0,started:Date.now(),
    recipe:{source:{id:"crossing",kind:"bridge",width:5,span:20,style:"arch",bed}}},"HYBRID_DEPOT","Aue");
  for (let x=95;x<=105;x++) for (let z=-5;z<=5;z++) {
    live.set(`${x},54,${z}`,"stone");
    for (let y=55;y<64;y++) live.set(`${x},${y},${z}`,"water");
    live.set(`${x},64,${z}`,"air");
  }
  assert.ok(bridge.blocks.some(b => live.get(String(b.position)) === "water"));
  db.setSettlementWork(key,JSON.stringify(bridge));
  const read = bot.blockAt;
  bot.blockAt = point => {
    const block = read(point);
    if (block?.name === "water" || block?.name === "air") block.boundingBox = "empty";
    return block;
  };
  Object.assign(bot,{registry:minecraftData("1.21.4"),pathfinder:{setGoal() {},
    *getPathFromTo() { yield {result:{status:"noPath",path:[]}}; }}});
  const snapshot = reader.snapshot;
  reader.snapshot = async (op,min,max,schema) => {
    if (op !== "relocate") return snapshot(op,min,max,schema);
    const [x,y,z] = min;
    assert.ok(Math.abs(z) > 5 && y === 65,"use the actual shore rather than teleporting into water");
    bot.entity.position = bot.entity.position.offset(x-2,0,z);
    return schema.parse({schemaVersion:1,snapshotId:crypto.randomUUID(),claimRevision:"a",
      bounds:{world:"world",min,max},capturedAt:new Date().toISOString(),
      columns:[{x,z,surfaceY:y,waterY:null,claim:"allowed",biome:"minecraft:river",slope:0}]});
  };
  assert.equal(await step(),"bridge-relocated");
  assert.equal(batches(),0,"no distant write");
  assert.equal(await step(),"bridge-written");
  assert.equal(await step(),"bridge-confirmed");
  assert.ok(bridge.blocks.every(b => live.get(String(b.position)) === baseBlock(b.state)));
});

test("a rotated partial garden is replanted from matching archive evidence only, then checked as a whole across restarts",async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const {key,regionId,step,live,bot,reader,batches} = establishedTown(db,100);
  const recipe = {...fallbackGarden(1,"Ufer","plains"),style:"landscape" as const,width:41,depth:49,pond:true};
  const id = crypto.randomUUID(), label = `garden-${id}`;
  const [ox,oz] = parcelOrigin(2,-1,generateGarden(recipe,90));
  const reference = landmarkBlocks({kind:"garden",recipe,rotation:90,origin:[ox,64,oz]});
  bot.entity.position = bot.entity.position.offset(58,0,0);
  const gaps = reference.filter(b => b.position[0] > 62 && b.position[0] < 77 &&
    ["minecraft:blue_orchid","minecraft:fern"].includes(b.state)).slice(0,2);
  assert.equal(gaps.length,2);
  const mask = reference.filter(b => !gaps.includes(b));
  for (const b of mask) live.set(String(b.position),baseBlock(b.state));
  db.world.record({scope:key,id,regionId,kind:"garden",i:2,j:-1,baseY:64,version:"old",builtAt:1,
    mask,disposition:"partial",score:4});
  const entry = {kind:"garden",name:recipe.name,recipe,reviews:[]};
  db.setArchitectMeta(key+"landmarks",JSON.stringify([entry]));
  db.setArchitectMeta(key+"landmarkPartial","1");
  for (let i=2;i<=4;i++) for (let j=-1;j<=1;j++) db.putArchitectCell({i,j,kind:"landmark",label,
    state:"partial",attempts:1,jobId:id,updatedAt:1});
  const corner = db.getArchitectCell(4,1)!;
  db.putArchitectCell({...corner,label:`garden-${crypto.randomUUID()}`});
  assert.equal(await step(),"world-audited","all nine parcels must still belong to the same garden");
  assert.equal(db.settlementWork(key),undefined);
  db.putArchitectCell(corner);
  t.mock.timers.tick(86_400_001);
  db.setArchitectMeta(key+"landmarks",JSON.stringify([entry,entry]));
  assert.equal(await step(),"world-audited","two possible historical recipes must not authorize a replay");
  assert.equal(db.settlementWork(key),undefined);
  db.setArchitectMeta(key+"landmarks",JSON.stringify([entry]));
  t.mock.timers.tick(86_400_001);
  live.set(String(gaps[0].position),"glass");
  assert.equal(await step(),"world-audited","do not clear later construction for a flower");
  assert.equal(db.settlementWork(key),undefined);
  live.delete(String(gaps[0].position));
  t.mock.timers.tick(86_400_001);
  assert.equal(await step(),"garden-replant-queued");
  db.putArchitectCell({...corner,state:"built"});
  assert.equal(await step(),"garden-replant-stale","a reassigned parcel cancels even a queued repair");
  assert.equal(db.settlementWork(key),undefined);
  assert.equal(batches(),0);
  db.putArchitectCell(corner);
  assert.equal(await step(),"garden-replant-queued");
  const recovery = PhysicalProjectSchema.parse(JSON.parse(db.settlementWork(key)!));
  assert.deepEqual(recovery.blocks,gaps);
  assert.equal(recovery.landmark?.id,id);
  const apply = reader.applyProjectBatch!;
  reader.applyProjectBatch = async input => {
    assert.ok(input.blocks.every(b => b.expectedMaterial === "minecraft:air"));
    return apply(input);
  };
  assert.equal(await step(),"bridge-written");
  assert.equal(await step(),"bridge-confirmed");
  assert.equal(db.world.at(key,2,-1)?.disposition,"partial","a batch is not acceptance");
  const read = bot.blockAt;
  bot.blockAt = point => point.x === mask[0].position[0] ? null : read(point);
  assert.equal(await step(),"garden-replant-partial","even a distant unreadable column prevents completion");
  assert.equal(db.world.at(key,2,-1)?.disposition,"partial");
  assert.equal(db.world.mask(key,id).length,mask.length);
  bot.blockAt = read;
  assert.equal(await step(),"garden-replanted");
  assert.equal(batches(),1,"reread the complete garden without repeating the writes");
  const result = db.world.at(key,2,-1);
  assert.equal(result?.id,id);
  assert.equal(result?.disposition,"active");
  assert.equal(result?.builtAt,1);
  assert.equal(result?.version,PIPELINE);
  assert.equal(db.getArchitectMeta(key+"landmarkPartial"),"0");
  assert.equal(db.getArchitectMeta(key+"landmarkCount"),"1");
  assert.equal(db.world.mask(key,id).length,reference.length);
  assert.equal(db.listArchitectCells().filter(c => c.label===label && c.state==="built").length,9);
  assert.equal(JSON.parse(db.getArchitectMeta(key+"landmarks")!).length,1);
  assert.equal(db.settlementWork(key),undefined);
});

test("a commissioned field builds offline across restarts and resumes finishing at the first unconfirmed detail",async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const {key,director,town,reader,restart,step,batches} = establishedTown(db);
  await director.commission(async () => ({text:JSON.stringify({
    kind:"farm",name:"Sonnenacker",scale:1,palette:"warm",rationale:"Erntefest"
  })}),undefined,town);
  const ids = new Set<string>();
  let remaining: string[] = [];
  assert.equal(await step(),"forge-queued");
  const active = JSON.parse(db.getArchitectMeta(key+"landmark")!);
  assert.equal(active.name,"Sonnenacker");
  const project = active.id;
  reader.applySiteDetails = async input => {
      const {requestId,jobId,details} = LivingBuildRequestSchema.parse(input);
      assert.equal(jobId,project);
      assert.ok(!ids.has(requestId));
      ids.add(requestId);
      if (ids.size === 1) {
        assert.equal(details[0].kind,"channel");
        assert.equal(details[1].kind,"resident");
        remaining = details.slice(2).map(d => String(d.position));
        assert.ok(remaining.length > 0);
        throw new Error("finishing reply lost");
      }
      if (ids.size === 2) return {schemaVersion:2,jobId,requestId,status:"error",appliedBlocks:0,skippedBlocks:1,
        snapshotRevision:"a",worldState:"unchanged",error:{code:"CONFLICT",message:"Support changed"}};
      assert.deepEqual(details.map(d => String(d.position)),remaining);
      return {schemaVersion:2,jobId,requestId,status:"completed",appliedBlocks:details.length,skippedBlocks:0,
        snapshotRevision:"a",error:null};
  };
  assert.deepEqual(JSON.parse(db.getArchitectMeta(key+"orders")!),[]);
  const events = [];
  for (let n=0;n<40 && db.settlementWork(key);n++) events.push(await step());
  assert.equal(events.at(-1),"forge-built",String(events));
  assert.equal(events.filter(v => v === "bridge-confirmed").length,batches());
  assert.ok(batches() >= 2 && db.world.mask(key,project).length > 300);
  assert.equal(db.world.at(key,active.i0,active.j0)?.disposition,"active");
  assert.ok(restart().hasJob());
  await assert.rejects(step(),/finishing reply lost/);
  assert.equal(await step(),"details-incomplete");
  assert.equal(await step(),"details-built");
  assert.equal(restart().hasJob(),false);
});

test("a slow nine-tile survey renews its lease and reserves the entire expedition until final inspection",async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  let reads = 0;
  const {key,director,town,step,live} = establishedTown(db,180,() => {reads++; t.mock.timers.tick(2_000);});
  await director.commission(async () => ({text:JSON.stringify({
    kind:"mountain",name:"Hochgrat",scale:3,palette:"pale",rationale:"Grenze zur Salzstraße"
  })}),undefined,town);
  assert.equal(await step(),"forge-queued");
  assert.equal(reads,18);
  const active = JSON.parse(db.getArchitectMeta(key+"landmark")!);
  const occupied = () => db.listArchitectCells().filter(c => c.label === `forge-${active.id}`);
  assert.equal(occupied().length,9);
  assert.ok(occupied().every(c => c.state === "pending"));
  for (let n=0;n<active.phases;n++) {
    const job = PhysicalProjectSchema.parse(JSON.parse(db.settlementWork(key)!));
    for (const block of job.blocks) live.set(String(block.position),block.state.slice(10).split("[")[0]);
    assert.equal(await step(),n === active.phases-1 ? "forge-built" : "landmark-phase");
  }
  assert.equal(occupied().length,9);
  assert.ok(occupied().every(c => c.state === "built"));
  assert.ok(db.world.mask(key,active.id).length > 10_000);
});

test("a partially weathered lot resumes its exact palette after the commission has gone",async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const {key,town,director,regionId,step,live} = establishedTown(db);
  const id = "6809ca04-f8db-4677-af2a-7987c1365ea4";
  const mask = Array.from({length:8*8*8},(_,k) => ({
    position:[16+k%8,64+Math.floor(k/64),-24+Math.floor(k/8)%8] as Position,state:"minecraft:stone_bricks"
  }));
  db.world.record({scope:key,id,kind:"house",regionId,version:"1",i:1,j:-1,baseY:64,mask,score:2,builtAt:0,disposition:"active"});
  db.putArchitectCell({i:1,j:-1,kind:"residence",label:`house-${id}`,jobId:id,attempts:1,state:"built",updatedAt:0});
  await director.commission(async () => ({text:JSON.stringify({
    kind:"ruin",name:"Zunfthof",scale:1,palette:"warm",rationale:"Altes Zollhaus"
  })}),undefined,town);
  assert.equal(await step(),"demolition-queued");
  assert.equal(director.heritageOrder(),undefined);
  const job = PhysicalProjectSchema.parse(JSON.parse(db.settlementWork(key)!));
  assert.ok(job.blocks.some(b => /moss|cracked|leaves/.test(b.state)));
  for (const b of job.blocks) live.set(String(b.position),b.state.slice(10).split("[")[0]);
  const missing = job.blocks.find(b => b.state === "minecraft:air")!;
  live.set(String(missing.position),"glass");
  db.transaction(() => {
    db.setSettlementWork(key);
    db.setSettlementWork(key,JSON.stringify({...job,repair:1}));
    db.setArchitectMeta(key+"landmarkProgress",JSON.stringify({id:job.id,placed:job.blocks.length-1,at:Date.now()-3_600_000}));
  });
  assert.equal(await step(),"demolition-incomplete");
  assert.equal(db.world.weak(key,5,Date.now()).length,0);
  t.mock.timers.tick(86_400_001);
  assert.equal(await step(),"demolition-queued");
  assert.deepEqual(JSON.parse(db.settlementWork(key)!).blocks,job.blocks);
  live.set(String(missing.position),"air");
  assert.equal(await step(),"ruin-preserved");
  assert.equal(db.world.at(key,1,-1)?.disposition,"ruin");
  assert.equal(db.world.renewal(key,id),undefined);
  assert.equal(db.getArchitectCell(1,-1)?.state,"built");
  assert.ok(!db.getArchitectMeta(key+"townRedevelop"));
});

test("a legacy recipe is audited from live blocks before renewal, never from a stale label or unloaded parcel", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({ apis:["Date"],now:Date.UTC(2026,0,10) });
  const {key,regionId,step,live,bot,batches} = establishedTown(db);
  const old = houseState(fallbackHouse(7,"residence","plains"),"residence",90,1,-1,[10,64,-30],0,Date.now()-172_800_000);
  const cell = {i:1,j:-1,kind:"residence",state:"built" as const,attempts:1,updatedAt:old.started,jobId:null};
  db.setArchitectMeta(key+"landmarkCount","1");
  db.setArchitectMeta(key+"house:1,-1",JSON.stringify(old));
  db.putArchitectCell({...cell,label:`house-${crypto.randomUUID()}`});
  const blocks = landmarkBlocks(old).filter(b => b.state !== "minecraft:air");
  for (const b of blocks) live.set(String(b.position),b.state.slice(10).split("[")[0]);
  const gap = blocks.find(b => b.position[1] > 66)!;
  const log = blocks.find(b => b.state.includes("_log[") && b !== gap)!;
  const read = bot.blockAt;
  let unloaded = false;
  bot.blockAt = p => {
    const pos = `${p.x},${p.y},${p.z}`;
    if (unloaded && pos === String(gap.position)) return null;
    const block = read(p);
    if (block && pos === String(log.position)) block.getProperties = () => ({axis:"x"});
    return block;
  };
  const scout = async () => {
    db.setArchitectMeta(key+"scoutAfter","0");
    assert.equal(await step(),"world-surveyed");
  };
  await scout();
  assert.equal(db.world.at(key,1,-1),undefined);
  db.putArchitectCell({...cell,label:`house-${old.id.slice(0,8)}`});
  unloaded = true;
  await scout();
  assert.equal(db.world.at(key,1,-1),undefined);
  unloaded = false;
  live.delete(String(gap.position));
  await scout();
  const legacy = db.world.at(key,1,-1)!;
  assert.equal(legacy.regionId,regionId);
  assert.equal(legacy.builtAt,old.started);
  assert.equal(legacy.version,"legacy-recipe");
  assert.equal(legacy.disposition,"partial");
  assert.equal(db.world.dueNearby(key,Date.now(),PIPELINE,1,-1).length,0);
  const mask = db.world.mask(key,old.id);
  assert.equal(mask.length,blocks.length-1);
  assert.match(mask.find(b => String(b.position) === String(log.position))!.state,/\[axis=x\]$/);
  assert.deepEqual(JSON.parse(db.getArchitectMeta(key+"visionQueue")!).map((r:{id:string}) => r.id),[old.id]);
  assert.equal(batches(),0);
  assert.equal(await step(),"demolition-queued");
  const targets = PhysicalProjectSchema.parse(JSON.parse(db.settlementWork(key)!)).blocks;
  assert.deepEqual(new Set(targets.map(b => String(b.position))),new Set(mask.map(b => String(b.position))));
});

test("a temporarily skipped redevelopment releases the town for scouting and retries the same lot after a day", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const {key,regionId,step} = establishedTown(db);
  const id = crypto.randomUUID();
  db.world.record({scope:key,id,regionId,kind:"house",version:"1",i:1,j:-1,baseY:64,score:2,builtAt:0,
    mask:[{position:[20,65,-20],state:"minecraft:oak_planks"}],disposition:"demolished"});
  db.setArchitectMeta(key+"townRedevelop","1,-1");
  db.setArchitectMeta(key+"renew:1,-1",id);
  db.setArchitectMeta(key+"scoutAfter","0");
  db.putArchitectCell({i:1,j:-1,kind:"skipped",state:"skipped",label:"reserved",jobId:null,attempts:1,updatedAt:Date.now()});
  assert.equal(await step(),"world-surveyed");
  assert.equal(db.getArchitectMeta(key+"townRedevelop"),"");
  assert.equal(db.getArchitectCell(1,-1)?.state,"skipped");
  t.mock.timers.tick(86_400_001);
  assert.equal(await step(),"house-queued");
  const replacement = JSON.parse(db.getArchitectMeta(key+"landmark")!);
  assert.deepEqual([replacement.i0,replacement.j0],[1,-1]);
  assert.equal(db.getArchitectMeta(key+"renew:1,-1"),id);
});

test("renewal survives restart, refuses partial clearance and reopens the plot only after complete readback", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({ apis:["Date"], now:Date.UTC(2026,0,1) });
  const { bot } = setup();
  const key = `town:${createHash("sha256").update(JSON.stringify(bounds)).digest("hex").slice(0,32)}:`;
  const id = crypto.randomUUID();
  const mask = Array.from({length:20},(_,i) => ({ position:[i-10,66,0] as Position,state:"minecraft:oak_planks" }));
  db.world.record({ scope:key,id,kind:"house",regionId:"village",version:"1",i:0,j:0,baseY:64,mask,score:2,
    builtAt:0,disposition:"active" });
  const previous = { i:0,j:0,state:"built",kind:"residence",label:`house-${id.slice(0,8)}`,jobId:id,attempts:1,updatedAt:0 };
  const queue = () => {
    const { state,site } = demolishState(mask.map(b => b.position),64,[[0,64,1]],0,0,[0,64,0],"Renew");
    state.removing = id;
    db.setArchitectMeta(key+"demolishPrevious",JSON.stringify(previous));
    db.setArchitectMeta(key+"landmark",JSON.stringify(state));
    db.setArchitectMeta(key+"landmarkSite0",site[0]);
    db.setSettlementWork(key,JSON.stringify({ ...landmarkJob(state,"HYBRID_DEPOT","Town",decodeSite(site[0],state.origin)),repair:1 }));
  };
  const reader: Pick<CityArchitect,"snapshot"|"surveyFoundingSite"|"applyProjectBatch"> = {
    async surveyFoundingSite() { throw new Error("unexpected planning"); },
    async snapshot() { throw new Error("unexpected snapshot"); },
    async applyProjectBatch() { throw new Error("must never remove the changed block"); }
  };
  const step = () => new SettlementLoop(db,reader,{
    world:"world",zone:{ minX:-50,maxX:50,minZ:-50,maxZ:50 },minY:50,maxY:100,
    maxRadiusCells:2,intervalMs:0,plannerIntervalMs:1200000,resourceMode:"HYBRID_DEPOT",
    bridgeBuild:true,redisHost:"",redisPort:0,redisUsername:"",redisPassword:""
  },":memory:","model",{ ready:() => false, async call() { throw new Error("unexpected planning"); } }).step(bot,() => true);
  let changed = true;
  const original = bot.blockAt;
  bot.blockAt = p => {
    const b = original(p);
    if (b && changed && p.x === 0 && p.y === 66) b.name = "stone_bricks";
    return b;
  };
  queue();
  const active = JSON.parse(db.settlementWork(key)!);
  db.setArchitectMeta(key+"landmarkProgress",JSON.stringify({ id:active.id,placed:19,at:Date.now()-3_600_000 }));
  assert.equal(await step(),"demolition-incomplete");
  assert.equal(db.world.at(key,0,0)?.disposition,"partial");
  assert.equal(db.getArchitectMeta(key+"townRedevelop"),undefined);
  assert.equal(db.world.mask(key,id).length,20);
  changed=false;
  queue();
  assert.equal(await step(),"demolished");
  assert.equal(db.world.at(key,0,0),undefined);
  assert.equal(db.getArchitectMeta(key+"townRedevelop"),"0,0");
  assert.equal(db.getArchitectMeta(key+"renew:0,0"),id);
});

test("an unloaded batch readback expires instead of blocking the guarded Paper queue", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({ apis: ["Date"] });
  const { bot, blocks } = setup();
  const key = `town:${createHash("sha256").update(JSON.stringify(bounds)).digest("hex").slice(0,32)}:`;
  const id = crypto.randomUUID();
  db.setSettlementWork(key, JSON.stringify({
    ...job, id, version: 1, schematic: "depot", purpose: "starter_depot", origin: [0,65,0], roads: [[0,65,0]], i: 0, j: 0
  }));
  db.setArchitectMeta(key + "bridgePending", JSON.stringify({
    project: id, positions: [String(job.blocks[0].position)], deadline: Date.now() - 1
  }));
  const reader: Pick<CityArchitect, "snapshot" | "surveyFoundingSite" | "applyProjectBatch"> = {
    async surveyFoundingSite() { throw new Error("unexpected planning"); },
    async applyProjectBatch() { throw new Error("unexpected write"); },
    async snapshot() { throw new Error("UNLOADED"); }
  };
  const loop = new SettlementLoop(db, reader, {
    world: "world", zone: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 }, minY: 50, maxY: 100,
    maxRadiusCells: 2, intervalMs: 0, plannerIntervalMs: 1200000, resourceMode: "HYBRID_DEPOT",
    bridgeBuild: true, redisHost: "", redisPort: 0, redisUsername: "", redisPassword: ""
  }, ":memory:", "model", { ready: () => false, async call() { throw new Error("unexpected planning"); } });
  assert.equal(await loop.step(bot, () => true), "bridge-review");
  t.mock.timers.tick(61_000);
  await loop.step(bot, () => true).catch(() => undefined);
  assert.equal(db.getArchitectMeta(key + "bridgePending"), "");
  // When the client already sees the written block, that evidence confirms the batch at once.
  blocks.set(66, "oak_planks");
  db.setArchitectMeta(key + "bridgePending", JSON.stringify({
    project: id, positions: [String(job.blocks[0].position)], deadline: Date.now() - 1
  }));
  assert.equal(await loop.step(bot, () => true), "bridge-confirmed");
});

test("founding and starter depot survive restart; a daily 429 does not suspend physical work", async t => {
  const directory = `.town-test-${crypto.randomUUID()}`;
  mkdirSync(directory);
  const path = join(directory, "town.sqlite");
  let db = new BotDatabase(path);
  t.after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });
  const { bot, pos } = setup();
  Object.assign(bot, {
    registry: { blocksByName: Object.fromEntries(["oak", "spruce", "birch", "acacia", "jungle", "cherry"]
      .map((species, id) => [`${species}_log`, { id }])) },
    findBlocks: () => [pos(24, 65, 0)]
  });
  let stale = false, protectedPoint = true, readbackDelay = 0;
  const reader: Pick<CityArchitect, "surveyFoundingSite" | "snapshot"> = {
    async surveyFoundingSite(x) {
      return { biomes: [{ name: "minecraft:forest", columns: 144 }], elevation: { min: 64, median: 64, max: 64 },
        waterPercent: 0, woods: x === 24 ? ["minecraft:oak_log"] : [], stones: ["minecraft:stone"] };
    },
    async snapshot(op, min, max, schema) {
      if (op === "terrain" && readbackDelay) t.mock.timers.tick(readbackDelay);
      const columns = [], indices = [];
      for (let x = min[0]; x <= max[0]; x++) for (let z = min[2]; z <= max[2]; z++) {
        columns.push({ x, z, biome: "minecraft:forest", surfaceY: op === "action_claim" ? min[1] : 64,
          waterY: null, slope: 0, claim: op === "action_claim" && protectedPoint ? "protected" : "allowed" });
        for (let y = min[1]; y <= max[1]; y++) indices.push(y > 64 ? 0 : 1);
      }
      return schema.parse({ schemaVersion: 1, snapshotId: crypto.randomUUID(), claimRevision: "a",
        bounds: { world: "world", min, max }, capturedAt: new Date(stale ? 0 : Date.now()).toISOString(),
        ...(op === "volume" ? { indices, palette: ["minecraft:air", "minecraft:grass_block"] } : { columns }) });
    }
  };
  assert.equal(await actionAllowed(reader, bounds, [0, 65, 0]), false);
  protectedPoint = false;
  stale = true;
  await assert.rejects(actionAllowed(reader, bounds, [0, 65, 0]), /Stale/);
  stale = false;
  const wall = "minecraft:oak_planks", accent = "minecraft:cobblestone";
  const responses = [{
    schemaVersion: 1, name: "River", identity: "Raised roofs", siteRationale: "Rain",
    form: { roof: "gable", roofRise: 3, overhang: 1, facadeRhythm: 3, windows: "paired" },
    eraPalettes: Object.fromEntries(SettlementEraSchema.options.map(era => [era, {
      primary: [wall], accent: [accent], road: accent, light: "minecraft:torch"
    }]))
  }, { schemaVersion: 1, width: 9, depth: 9, wallHeight: 3, footprint: "hall", ridge: "north-south",
    wall, floor: accent, accent, roof: wall }];
  let calls = 0;
  const restart = () => new SettlementLoop(db, reader, {
    world: "world", zone: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 }, minY: 50, maxY: 100,
    maxRadiusCells: 2, intervalMs: 0, plannerIntervalMs: 1200000, resourceMode: "AUTONOMOUS_SURVIVAL",
    redisHost: "", redisPort: 0, redisUsername: "", redisPassword: ""
  }, path, "model", {
    ready: () => !db.getArchitectMeta("gemini-quota-until"),
    async call() { return { text: JSON.stringify(responses[calls++]) }; }
  });
  const loop = restart();
  assert.equal(await loop.step(bot, () => true), "founded");
  assert.equal(await loop.step(bot, () => true), "queued");
  db.close();
  db = new BotDatabase(path);
  const resumed = restart();
  assert.match(resumed.summary()!, /starter_depot/);
  const provider = quotaLimited(db, { async generateText() { throw new ProviderQuotaError("daily", 0); } });
  const now = Date.now();
  await assert.rejects(provider.generateText({ model: "model", systemPrompt: "", userMessage: "", maxOutputTokens: 1,
    timeoutMs: 1000 }), ProviderQuotaError);
  // The used-up day ends at the next Pacific midnight, never earlier.
  assert.ok(Number(db.getArchitectMeta("gemini-quota-until")) >= nextQuotaReset(now) + QUOTA_RESET_MARGIN_MS);
  const placed = new Map<string, string>();
  assert.equal(await resumed.step(bot, () => true, {
    stock: 0, async tick(project) {
      assert.equal(project.purpose, "starter_depot");
      const block = project.blocks[0];
      placed.set(String(block.position), block.state);
      return "pending";
    }
  }), "pending");
  assert.equal(placed.size, 1);
  assert.equal(calls, 2);
  assert.ok(resumed.hasJob());
  const project = db.listArchitectCells().find(c => c.state === "pending")!;
  const { i, j } = project;
  const farX = i * 20 + 36;
  Object.assign(bot.entity, { position: pos(farX, 65, j * 20) });
  const blockAt = bot.blockAt;
  bot.blockAt = point => point.x < farX - 18 ? null : blockAt(point);
  const travel = t.mock.method(SurvivalActions.prototype, "travel", async (destination: Position) => {
    if (destination[0] <= farX - 8) throw new Unreachable();
    assert.ok(destination[0] >= farX - 1);
  });
  t.mock.method(SurvivalActions.prototype, "travelToward", async () => { throw new Unreachable(); });
  assert.equal(await resumed.step(bot, () => true), "not-loaded");
  assert.equal(await resumed.step(bot, () => true), "not-loaded");
  assert.equal(await resumed.step(bot, () => true), "pending");
  assert.equal(travel.mock.callCount(), 2);
  assert.equal(db.getArchitectCell(i,j)?.jobId, project.jobId);
  assert.equal(calls, 2);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  assert.equal(await resumed.step(bot, () => true, {
    stock: 0, async tick() { t.mock.timers.tick(31_000); return "completed"; }
  }), "paused");
  assert.equal(db.getArchitectCell(i,j)?.jobId, project.jobId);
  readbackDelay = 10_000;
  assert.equal(await resumed.step(bot, () => true, {
    stock: 0, async tick() { t.mock.timers.tick(25_000); return "completed"; }
  }), "repair");
  assert.notEqual(db.getArchitectCell(i,j)?.jobId, project.jobId);
});

test("survival clears only small plants, builds bottom-up and resumes from observed blocks", async () => {
  const { blocks, actions, queue } = setup();
  blocks.set(65, "fern");
  for (let i = 0; i < 3; i++) assert.equal(await queue().tick(job), "pending");
  assert.equal(await queue().tick(job), "completed");
  assert.deepEqual(actions, ["dig", "place", "place"]);
});

test("survival builds on moss accepted by site planning", async () => {
  const { blocks, actions, queue } = setup();
  blocks.set(64, "moss_block");
  assert.equal(await queue().tick(job), "pending");
  assert.deepEqual(actions, ["place"]);
  assert.equal(blocks.get(65), "oak_planks");
});

test("placement selects an available hotbar stack instead of moving a duplicate main-inventory stack", async () => {
  const { bot, queue, actions } = setup();
  const main = { name: "oak_planks", slot: 9, count: 8 };
  const hotbar = { name: "oak_planks", slot: 37, count: 4 };
  const selected: number[] = [];
  Object.assign(bot, {
    heldItem: undefined, inventory: { items: () => [main, hotbar], hotbarStart: 36 },
    equip: async (item: typeof hotbar) => { selected.push(item.slot); Object.assign(bot, { heldItem: item }); }
  });
  assert.equal(await queue().tick(job), "pending");
  assert.deepEqual(selected, [37]);
  assert.deepEqual(actions, ["place"]);
});

test("unsupported targets hand control back for a world rescan rather than consuming one retry budget per block", async () => {
  const { blocks, actions, queue } = setup();
  blocks.delete(64);
  assert.equal(await queue().tick(job), "completed");
  assert.deepEqual(actions, []);
});

test("a supported clear target can be built before a closer target needs clearing", async () => {
  const { bot, queue, actions } = setup();
  const blockAt = bot.blockAt;
  bot.blockAt = (p) => {
    const block = blockAt(p);
    if (block && p.x === 2 && p.y === 65) block.name = "fern";
    return block;
  };
  const project = { ...job, blocks: [
    { position: [2,65,0] as Position, state: "minecraft:oak_planks" }, job.blocks[1]
  ] };
  assert.equal(await queue().tick(project), "pending");
  assert.deepEqual(actions, ["place"]);
});

test("clearing a visible fern at the bot's feet does not require repositioning", async () => {
  const { blocks, actions, queue, bot, pos } = setup();
  blocks.set(65, "fern");
  Object.assign(bot.entity, { position: pos(.5, 65, .5) });
  const blockAt = bot.blockAt;
  bot.blockAt = (p) => {
    const block = blockAt(p);
    if (block?.name === "fern") block.boundingBox = "empty";
    return block;
  };
  bot.canSeeBlock = () => false;
  Object.assign(bot, { world: { raycast: () => null } });
  assert.equal(await queue(false).tick(job), "blocked");
  assert.deepEqual(actions, []);
  assert.equal(await queue().tick(job), "pending");
  assert.deepEqual(actions, ["dig"]);
});

test("clearance prefers nearby natural leaves and preserves persistent foliage", async () => {
  const { blocks, actions, queue, bot, pos } = setup();
  blocks.set(65, "oak_leaves");
  let persistent = true;
  const blockAt = bot.blockAt;
  bot.blockAt = (p) => {
    const block = blockAt(p);
    if (block?.name === "oak_leaves") block.getProperties = () => ({ persistent });
    return block;
  };
  Object.assign(bot, { canSeeBlock: () => false, world: { raycast: () => null } });
  assert.equal(await queue().tick(job), "blocked");
  assert.deepEqual(actions, []);
  persistent = false;
  const dig = bot.dig;
  bot.dig = async (block) => {
    assert.deepEqual([block.position.x, block.position.y, block.position.z], [2,65,0]);
    await dig(block);
  };
  Object.assign(bot.entity, { position: pos(2,65,0) });
  const project = { ...job, blocks: [[0,65,0], [2,65,0]].map(p =>
    ({ position: p as Position, state: "minecraft:oak_planks" })) };
  assert.equal(await queue().tick(project), "pending");
  assert.deepEqual(actions, ["dig"]);
});

test("the approach to a future road stays on existing ground until the road is built", () => {
  const { blocks, bot } = setup();
  const walker = new SurvivalActions(bot, bounds, async () => true, () => true);
  assert.deepEqual(walker.roadStance([0,65,0]), [0,65,0]);
  blocks.set(65, "oak_planks");
  assert.deepEqual(walker.roadStance([0,65,0]), [0,66,0]);
  blocks.set(67, "stone");
  assert.equal(walker.roadStance([0,65,0]), undefined);
});

test("return steps only nominate loaded footing closer to an unloaded project", () => {
  const { bot, pos } = setup();
  Object.assign(bot.entity, { position: pos(40,65,0) });
  const blockAt = bot.blockAt;
  bot.blockAt = p => p.x <= 25 ? null : blockAt(p);
  const walker = new SurvivalActions(bot, bounds, async () => true, () => true);
  assert.deepEqual(walker.approachStances([0,65,0]), [
    [32,65,0], [32,65,4], [32,65,-4], [32,65,8], [32,65,-8],
    [36,65,0], [36,65,4], [36,65,-4], [36,65,8], [36,65,-8]
  ]);
});

test("survival movement resumes a partial pathfinder search before walking", async () => {
  const { bot, pos } = setup();
  const destination: Position = [0,65,0];
  const steps: string[] = [];
  Object.assign(bot, {
    registry: minecraftData("1.21.4"),
    pathfinder: {
      *getPathFromTo() {
        steps.push("partial");
        yield { result: { status: "partial", path: [] } };
        steps.push("success");
        yield { result: { status: "success", path: [{ x: 0, y: 65, z: 0, toBreak: [], toPlace: [] }] } };
      },
      setMovements() {},
      setGoal() {},
      async goto() {
        steps.push("walk");
        Object.assign(bot.entity, { position: pos(...destination) });
      }
    }
  });
  await new SurvivalActions(bot, bounds, async () => true, () => true).travel(destination);
  assert.deepEqual(steps, ["partial", "success", "walk"]);
});

test("unreachable placements retry across restarts and only assist a permitted, stocked target once", async () => {
  const { bot, db, blocks, actions } = setup();
  bot.canSeeBlock = () => false;
  Object.assign(bot, { world: { raycast: () => true } });
  const single = { ...job, blocks: [job.blocks[1]] };
  const step = (allowed: boolean) => new SurvivalQueue(bot, db, bounds, async p => p[1] === 64 || allowed,
    () => true, async (p, state) => { actions.push(`${p}:${state}`); return false; }).tick(single);
  await step(true);
  assert.deepEqual(actions, []);
  await step(true);
  assert.equal(await step(true), "completed");
  assert.deepEqual(actions, ["0,65,0:minecraft:oak_planks"]);
  assert.equal(blocks.get(65), undefined);
  for (let n = 0; n < 4; n++) await step(false);
  assert.equal(actions.length, 1);
});

test("stalled bootstrap and missing supply cannot strand a later stocked target", async () => {
  const { queue, actions } = setup();
  const project = { ...job, purpose: "starter_depot", blocks: [
    { position: [1,65,0] as Position, state: "minecraft:cobblestone" }, job.blocks[1]
  ] };
  for (let n = 0; n < 4; n++) await queue().tick(project);
  assert.deepEqual(actions, ["place"]);
  for (let n = 0; n < 3; n++) await queue().tick(project);
  assert.equal(await queue().tick(project), "completed");
});

test("the bootstrap retries another workbench site on forest ground after a denied claim", async () => {
  const { db, blocks, actions, bot } = setup();
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [], quarries: [], stored: {}, crafting_table: [12,65,0]
  }));
  blocks.set(64, "podzol");
  const table = { name: "crafting_table", count: 1 };
  Object.assign(bot, { inventory: { items: () => [table] }, heldItem: table });
  bot.placeBlock = async (block) => {
    assert.equal(block.name, "podzol");
    actions.push("table");
    blocks.set(block.position.y + 1, "crafting_table");
  };
  const project = { ...job, purpose: "starter_depot" };
  const tick = () => new SurvivalQueue(bot, db, bounds, async ([x,,z]) => x !== 4 || z !== 2, () => true).tick(project);
  assert.equal(await tick(), "blocked");
  assert.equal(await tick(), "pending");
  assert.deepEqual(actions, ["table"]);
});

test("stone supply replaces a missing saved workbench even after a depot chest was registered", async () => {
  const { db, queue, bot, blocks } = setup();
  const missing = [12, 65, 0];
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [], quarries: [], stored: {}, crafting_table: missing, chest: [10,65,0]
  }));
  const table = { name: "crafting_table", count: 1 };
  Object.assign(bot, {
    registry: minecraftData("1.21.4"),
    inventory: { items: () => [table, { name: "oak_planks", count: 3 }, { name: "stick", count: 2 }] },
    heldItem: table,
    placeBlock: async () => { blocks.set(65, "crafting_table"); }
  });
  const project = { ...job, mode: "AUTONOMOUS_SURVIVAL" as const, blocks: [
    { position: [0,65,0] as Position, state: "minecraft:cobblestone" }
  ] };
  assert.equal(await queue().tick(project), "pending");
  assert.notDeepEqual(JSON.parse(db.getArchitectMeta("survival:v1")!).crafting_table, missing);
  assert.equal(blocks.get(65), "crafting_table");
});

test("repeated unreachable workbench access leaves the old block alone and re-sits the station", async () => {
  const { db, queue, bot, blocks } = setup();
  const unreachable = [30,65,0];
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [], quarries: [], stored: {}, crafting_table: unreachable, chest: [10,65,0]
  }));
  const table = { name: "crafting_table", count: 1 };
  const blockAt = bot.blockAt;
  bot.blockAt = point => {
    const block = blockAt(point)!;
    if (point.x === 30 && point.y === 65 && point.z === 0) block.name = "crafting_table";
    return block;
  };
  Object.assign(bot, {
    registry: minecraftData("1.21.4"), world: { raycast: () => null },
    pathfinder: { *getPathFromTo() { yield { result: { status: "noPath" } }; } },
    inventory: { items: () => [table, { name: "oak_planks", count: 3 }, { name: "stick", count: 2 }] },
    heldItem: table,
    placeBlock: async () => { blocks.set(65, "crafting_table"); }
  });
  const project = { ...job, mode: "AUTONOMOUS_SURVIVAL" as const, blocks: [
    { position: [0,65,0] as Position, state: "minecraft:cobblestone" }
  ] };
  assert.equal(await queue().tick(project), "blocked");
  assert.deepEqual(JSON.parse(db.getArchitectMeta("survival:v1")!).crafting_table, unreachable);
  assert.equal(await queue().tick(project), "blocked");
  assert.equal(JSON.parse(db.getArchitectMeta("survival:v1")!).crafting_table, undefined);
  assert.equal(await queue().tick(project), "pending");
  assert.notDeepEqual(JSON.parse(db.getArchitectMeta("survival:v1")!).crafting_table, unreachable);
  assert.equal(blocks.get(65), "crafting_table");
});

test("a crafted chest does not block the depot floor while its placement is still unsupported", async () => {
  const { db, queue, bot, actions } = setup();
  const blockAt = bot.blockAt;
  bot.blockAt = (p) => {
    const block = blockAt(p);
    if (block && p.x === -3 && p.y === 65) block.name = "crafting_table";
    if (block && p.x === 4 && p.y === 64) block.name = "oak_planks";
    return block;
  };
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [], quarries: [], stored: {}, crafting_table: [-3,65,0]
  }));
  const items = ["oak_planks", "chest", "wooden_axe", "wooden_pickaxe"].map(name => ({ name, count: 1 }));
  Object.assign(bot, { inventory: { items: () => items }, heldItem: items[0] });
  const project = { ...job, purpose: "starter_depot", blocks: [
    { position: [4,64,0] as Position, state: "minecraft:oak_planks" }, job.blocks[1]
  ] };
  assert.equal(await queue().tick(project), "pending");
  assert.deepEqual(actions, ["place"]);
});

test("a stalled target expires by wall clock across restarted queues", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { queue, actions } = setup();
  const single = { ...job, blocks: [job.blocks[1]] };
  assert.equal(await queue(false).tick(single), "blocked");
  t.mock.timers.tick(120_000);
  assert.equal(await queue().tick(single), "pending");
  assert.equal(await queue().tick(single), "completed");
  assert.deepEqual(actions, []);
});

test("an elevated placement uses an isolated step, steps down and removes it after restart", async () => {
  const { bot, db, pos, actions } = setup();
  const inventory = [{ name: "oak_planks", count: 1 }, { name: "scaffolding", count: 1 }];
  const high = { ...job, blocks: [69,70].map(y => ({ position: [0,y,0] as Position, state: "minecraft:oak_planks" })) };
  const world = new Map([["0,69,0","oak_planks"]]);
  type Point = ReturnType<typeof pos>;
  Object.assign(bot, {
    entity: { position: pos(3.5,65,.5) }, inventory: { items: () => inventory },
    world: { raycast: () => true },
    blockAt: (position: Point) => ({
      position, diggable: true, boundingBox: "block", name: position.y === 64 ? "grass_block" :
        world.get([position.x,position.y,position.z].join()) ?? "air"
    }),
    canSeeBlock: (b: { position: Point }) => b.position.y < 69 || bot.entity.position.y === 66,
    equip: async (item: unknown) => Object.assign(bot, { heldItem: item }),
    placeBlock: async ({ position: p }: { position: Point }) => {
      actions.push(bot.heldItem!.name);
      world.set([p.x,p.y+1,p.z].join(), bot.heldItem!.name);
    },
    dig: async ({ position: p }: { position: Point }) => {
      actions.push("remove");
      world.delete([p.x,p.y,p.z].join());
    }
  });
  class StepQueue extends SurvivalQueue {
    protected override async stand([x,y,z]: Position) {
      actions.push(`stand ${y}`);
      Object.assign(bot.entity, { position: pos(x+.5,y,z+.5) });
    }
  }
  const tick = (allowed: boolean) => new StepQueue(bot, db, bounds, async () => allowed, () => true).tick(high);
  assert.equal(await tick(true), "pending");
  assert.equal(world.get("1,65,0"), "scaffolding");
  assert.equal(await tick(true), "pending");
  assert.deepEqual(actions, ["scaffolding", "stand 66", "oak_planks", "stand 65", "remove"]);
  assert.equal(world.has("1,65,0"), false);
  assert.equal(await tick(true), "completed");
});

test("an exhausted sapling search persists without blocking construction, then replants", async () => {
  const { db, queue, actions, bot } = setup();
  const root = [4,65,0];
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [{ root, species: "oak", height: 3, planted: false }], quarries: [], stored: {}
  }));
  Object.assign(bot, { registry: { blocksByName: { oak_leaves: { id: 1 } } }, findBlocks: () => [] });
  assert.equal(await queue().tick(job), "pending");
  assert.deepEqual(actions, ["place"]);
  assert.deepEqual(JSON.parse(db.getArchitectMeta("survival:v1")!).pending_replants[0].root, root);
  const original = bot.blockAt;
  let planted = false;
  Object.assign(bot, {
    inventory: { items: () => [{ name: "oak_sapling", count: 1 }] },
    blockAt: (p: Parameters<Bot["blockAt"]>[0]) => p.x === 4 && p.y === 65
      ? { ...original(p), name: planted ? "oak_sapling" : "air" } : original(p),
    equip: async (item: unknown) => Object.assign(bot, { heldItem: item }),
    placeBlock: async () => { planted = true; }
  });

  assert.equal(await queue().tick(job), "pending");
  assert.ok(planted);
  assert.deepEqual(JSON.parse(db.getArchitectMeta("survival:v1")!).pending_replants, []);
});

test("a lease lost during grove maintenance does not also consume the next construction turn", async () => {
  const { db, actions, bot } = setup();
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [{ root: [4,65,0], species: "oak", height: 3, planted: false }], quarries: [], stored: {}
  }));
  let active = true;
  const blockAt = bot.blockAt;
  bot.blockAt = (p) => {
    const block = blockAt(p);
    if (block && p.x === 4 && p.y === 66 && p.z === 0) block.name = "oak_log";
    return block;
  };
  bot.dig = async () => { active = false; };
  const tick = () => new SurvivalQueue(bot, db, bounds, async () => true, () => active).tick(job);
  assert.equal(await tick(), "blocked");
  assert.equal(active, false);
  active = true;
  assert.equal(await tick(), "pending");
  assert.deepEqual(actions, ["place"]);
});

test("restarting after every leaf cannot reset a grove's search budget", async () => {
  const { db, queue, actions, bot, pos } = setup();
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [{ root: [4,65,0], species: "oak", height: 3, planted: false }], quarries: [], stored: {}
  }));
  let leaves = 0;
  const original = bot.blockAt;
  Object.assign(bot, {
    registry: { blocksByName: { oak_leaves: { id: 1 } } },
    findBlocks: () => [pos(4,66,leaves % 3)],
    blockAt: (p: Parameters<Bot["blockAt"]>[0]) => p.x === 4 && p.y === 66 && p.z === leaves % 3
      ? { ...original(p), name: "oak_leaves", getProperties: () => ({ persistent: false }) } : original(p),
    dig: async () => { leaves++; }
  });
  for (let n = 0; n < 5; n++) assert.equal(await queue().tick(job), "pending");
  assert.equal(leaves, 4);
  assert.deepEqual(actions, ["place"]);
});

test("no writes on a denied claim, occupied footprint, forbidden block, or bad reservation", async () => {
  const { db, blocks, actions, queue } = setup();
  assert.equal(await queue(false).tick(job), "blocked");
  blocks.set(66, "chest");
  assert.equal(await queue().tick(job), "blocked");
  blocks.delete(66);
  assert.equal(await queue().tick({ ...job, blocks: [{ ...job.blocks[1], state: "minecraft:tnt" }] }), "blocked");
  db.setArchitectMeta("survival:v1", "bad");
  assert.ok(reserved(db, 0, 0));
  assert.equal(await queue().tick(job), "blocked");
  assert.deepEqual(actions, []);
});

test("autonomous grove excludes reserved cells and replants matching saplings on forest soil", async () => {
  const { db, actions, queue, bot, pos } = setup();
  const world = new Map<string, string>([
    ["4,64,0", "podzol"], ["4,65,0", "oak_log"], ["4,66,0", "oak_log"], ["4,67,0", "oak_log"],
    ["4,68,0", "oak_leaves"], ["0,64,0", "grass_block"]
  ]);
  const items: { name: string; count: number }[] = [];
  const key = ({ x, y, z }: { x: number; y: number; z: number }) => [x, y, z].join();
  Object.assign(bot, {
    inventory: { items: () => items }, registry: { blocksByName: { oak_log: { id: 1 } } },
    findBlocks: () => [pos(4, 65, 0)],
    blockAt: (position: ReturnType<typeof pos>) => ({
      name: world.get(key(position)) ?? "air", position, diggable: true, boundingBox: "block",
      getProperties: () => ({ axis: "y", persistent: false })
    }),
    dig: async (block: { position: ReturnType<typeof pos> }) => {
      actions.push("cut");
      world.delete(key(block.position));
    },
    equip: async (item: unknown) => Object.assign(bot, { heldItem: item }),
    placeBlock: async () => { actions.push("plant"); world.set("4,65,0", "oak_sapling"); }
  });
  const autonomous = { ...job, mode: "AUTONOMOUS_SURVIVAL" as const };
  Object.assign(db, { listArchitectCells: () => [{ i: 0, j: 0, state: "pending" }] });
  assert.equal(await queue().tick(autonomous), "blocked");
  assert.equal(reserved(db, 4, 0), false);
  Object.assign(db, { listArchitectCells: () => [{ i: 0, j: 0, state: "skipped" }] });
  for (let y = 64; y <= 68; y++) world.set(`4,${y},8`, world.get(`4,${y},0`)!);
  Object.assign(bot, { findBlocks: () => [pos(4,65,8), pos(4,65,0)] });
  assert.equal(await new SurvivalQueue(bot, db, bounds, async p => p[2] !== 8, () => true).tick(autonomous), "pending");
  assert.equal(reserved(db, 4, 8), false);
  assert.equal(world.get("4,65,8"), "oak_log");
  assert.ok(reserved(db, 7, 0));
  assert.equal(reserved(db, 8, 0), false);
  assert.equal(await queue(false).tick(autonomous), "blocked");
  for (let n = 0; n < 2; n++) assert.equal(await queue().tick(autonomous), "pending");
  items.push({ name: "oak_sapling", count: 1 });
  assert.equal(await queue().tick(autonomous), "pending");
  assert.deepEqual(actions, ["cut", "cut", "cut", "plant"]);
  assert.ok(reserved(db, 4, 0));
});

test("hybrid withdraws only from the registered single chest and refreshes its stock", async () => {
  const { db, queue, bot, pos, actions } = setup();
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [], quarries: [], chest: [4, 65, 0], stored: { oak_planks: 40 }
  }));
  const items: { name: string; count: number }[] = [];
  const original = bot.blockAt;
  let single = false;
  Object.assign(bot, {
    inventory: { items: () => items },
    blockAt: (point: Parameters<Bot["blockAt"]>[0]) => point.x === 4 && point.y === 65
      ? { name: "chest", position: pos(4, 65, 0), getProperties: () => ({ type: single ? "single" : "left" }) }
      : original(point),
    openChest: async () => ({
      containerItems: () => items.length ? [] : [{ type: 1, name: "oak_planks", count: 30 }],
      withdraw: async () => { items.push({ name: "oak_planks", count: 30 }); actions.push("withdraw"); },
      close: async () => { actions.push("close"); }
    })
  });
  assert.equal(await queue().tick(job), "blocked");
  single = true;
  assert.equal(await queue(false).tick(job), "blocked");
  assert.equal(await queue().tick(job), "pending");
  assert.deepEqual(actions, ["withdraw", "close"]);
  assert.equal(queue().stock, 30);
});

test("starter depot registers its own chest on the finished, covered floor", async () => {
  const { db, queue, bot, actions } = setup();
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [], quarries: [], crafting_table: [12, 65, 0], stored: {}
  }));
  const floor: typeof job.blocks = [];
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
    floor.push({ position: [x, 64, z] as Position, state: "minecraft:oak_planks" });
  }
  floor.push({ position: [0, 68, 0], state: "minecraft:oak_planks" });
  const items = ["wooden_axe", "wooden_pickaxe", "chest"].map(name => ({ name, count: 1 }));
  let chest = false;
  Object.assign(bot, {
    inventory: { items: () => items },
    blockAt: (position: Parameters<Bot["blockAt"]>[0]) => ({
      position, boundingBox: "block",
      name: position.x === 12 && position.y === 65 && position.z === 0 ? "crafting_table" :
        position.y === 64 || position.y === 68 ? "oak_planks" :
        chest && position.x === 0 && position.z === 0 && position.y === 65 ? "chest" : "air"
    }),
    equip: async (item: unknown) => Object.assign(bot, { heldItem: item }),
    placeBlock: async () => { chest = true; actions.push("place"); }
  });
  const starter = { ...job, purpose: "starter_depot", blocks: floor };
  assert.equal(await queue(false).tick(starter), "blocked");
  assert.equal(await queue().tick(starter), "pending");
  assert.deepEqual(actions, ["place"]);
  assert.deepEqual(JSON.parse(db.getArchitectMeta("survival:v1")!).chest, [0, 65, 0]);
});

test("road lighting uses the planned torch recipe and real observed input", async () => {
  const { bot, queue, actions } = setup();
  const items = [{ name: "charcoal", count: 1 }, { name: "stick", count: 1 }];
  Object.assign(bot, {
    inventory: { items: () => items },
    registry: { itemsByName: { torch: { id: 1 } }, items: { 2: { name: "charcoal" }, 3: { name: "stick" } } },
    recipesFor: () => [{ requiresTable: false, result: { count: 4 }, delta: [{ id: 2, count: -1 }, { id: 3, count: -1 }] }],
    craft: async () => { actions.push("craft"); items.splice(0, 2, { name: "torch", count: 4 }); }
  });
  const lamp = { ...job, blocks: [{ position: job.blocks[1].position, state: "minecraft:torch" }] };
  assert.equal(await queue(false).tick(lamp), "blocked");
  assert.equal(await queue().tick(lamp), "pending");
  assert.deepEqual(actions, ["craft"]);
  assert.equal(queue().stock, 4);
});

test("after a wood supply failure the resumed queue crafts another needed material", async () => {
  const { bot, queue, actions } = setup();
  const items = [{ name: "charcoal", count: 1 }, { name: "stick", count: 1 }];
  Object.assign(bot, {
    inventory: { items: () => items },
    registry: { blocksByName: {}, itemsByName: { torch: { id: 1 } }, items: { 2: { name: "charcoal" }, 3: { name: "stick" } } },
    recipesFor: () => [{ requiresTable: false, result: { count: 4 }, delta: [{ id: 2, count: -1 }, { id: 3, count: -1 }] }],
    craft: async () => { actions.push("craft"); items.splice(0, 2, { name: "torch", count: 4 }); }
  });
  const project = { ...job, mode: "AUTONOMOUS_SURVIVAL" as const, blocks: [
    { position: [2,65,0] as Position, state: "minecraft:oak_planks" },
    { position: [0,65,0] as Position, state: "minecraft:torch" }
  ] };
  assert.equal(await queue().tick(project), "blocked");
  assert.equal(await queue().tick(project), "pending");
  assert.deepEqual(actions, ["craft"]);
});

test("quarry checks the floor and neighbours before disturbing a terrace and persists its cursor", async () => {
  const { bot, db, queue, actions } = setup();
  const parcel = { world: "world", min: [3, 58, -1], max: [17, 64, 13] };
  db.setArchitectMeta("survival:v1", JSON.stringify({
    bounds, grove: [], quarries: [{ parcel, cursor: 0 }], stored: {}
  }));
  let adjacent = "lava";
  let dug = false;
  Object.assign(bot, {
    inventory: { items: () => [{ name: "wooden_pickaxe", count: 1 }] },
    blockAt: (position: Parameters<Bot["blockAt"]>[0]) => {
      const { x, y, z } = position;
      const name = y > 64 || (dug && x === 4 && y === 64 && z === 0) ? "air" :
        x === 5 && y === 64 ? adjacent : y === 64 ? "grass_block" : "dirt";
      return { name, position, diggable: true, boundingBox: "block" };
    },
    dig: async () => { actions.push("dig"); dug = true; }
  });
  const project = { ...job, mode: "AUTONOMOUS_SURVIVAL" as const,
    blocks: [{ position: job.blocks[1].position, state: "minecraft:cobblestone" }] };
  assert.ok(reserved(db, 3, -1));
  assert.equal(reserved(db, 2, -1), false);
  assert.equal(await queue().tick(project), "blocked");
  adjacent = "grass_block";
  assert.equal(await queue(false).tick(project), "blocked");
  assert.equal(await queue().tick(project), "pending");
  assert.deepEqual(actions, ["dig"]);
  assert.equal(JSON.parse(db.getArchitectMeta("survival:v1")!).quarries[0].cursor, 1);
});

test("the quarry survey uses a compact terraced parcel when the terrain has no wide flat footprint", async () => {
  const { bot, db, queue, actions, pos } = setup();
  Object.assign(bot.entity, { position: pos(2.5,65,.5) });
  const dug = new Set<string>();
  const key = ({x,y,z}: {x: number; y: number; z: number}) => `${x},${y},${z}`;
  Object.assign(bot, {
    inventory: { items: () => [{ name: "wooden_pickaxe", count: 1 }] },
    blockAt: (position: Parameters<Bot["blockAt"]>[0]) => {
      const {x,y,z} = position;
      const cliffTop = x >= 4 && x <= 8 && Math.abs(z) <= 2 ? 64 : (x + z) % 2 === 0 ? 63 : 61;
      const name = dug.has(key(position)) || y > cliffTop ? "air" : y === cliffTop ? "grass_block" : "stone";
      return { name, position, diggable: true, boundingBox: "block" };
    },
    dig: async ({ position }: { position: Parameters<Bot["blockAt"]>[0] }) => {
      actions.push("dig"); dug.add(key(position));
    }
  });
  const project = { ...job, mode: "AUTONOMOUS_SURVIVAL" as const, blocks: [
    { position: [0,64,0] as Position, state: "minecraft:cobblestone" }
  ] };
  assert.equal(await queue(false).tick(project), "blocked");
  assert.deepEqual(JSON.parse(db.getArchitectMeta("survival:v1")!).quarries, []);
  assert.equal(await queue().tick(project), "pending");
  const { parcel, cursor } = JSON.parse(db.getArchitectMeta("survival:v1")!).quarries[0];
  assert.deepEqual(parcel.min, [4,62,-2]);
  assert.deepEqual(parcel.max, [8,64,2]);
  assert.equal(cursor, 1);
  assert.deepEqual(actions, ["dig"]);
});

test("an unreachable intact first quarry block releases its reservation but a started terrace persists", async () => {
  for (const cursor of [0, 1]) {
    const { bot, db, queue, actions } = setup();
    const parcel = { world: "world", min: [20,62,-2], max: [24,64,2] };
    db.setArchitectMeta("survival:v1", JSON.stringify({
      bounds, grove: [], quarries: [{ parcel, cursor }], stored: {}
    }));
    Object.assign(bot, {
      registry: minecraftData("1.21.4"), world: { raycast: () => null },
      pathfinder: { *getPathFromTo() { yield { result: { status: "noPath" } }; } },
      inventory: { items: () => [{ name: "wooden_pickaxe", count: 1 }] }
    });
    const blockAt = bot.blockAt;
    bot.blockAt = (position, extra) => {
      const block = blockAt(position, extra)!;
      if (position.y < 64) block.name = "stone";
      if (cursor === 1 && position.x === 21 && position.y === 64 && position.z === -1) block.name = "air";
      return block;
    };
    const project = { ...job, mode: "AUTONOMOUS_SURVIVAL" as const, blocks: [
      { position: [0,65,0] as Position, state: "minecraft:cobblestone" }
    ] };
    assert.equal(await queue().tick(project), "blocked");
    const state = JSON.parse(db.getArchitectMeta("survival:v1")!);
    assert.equal(state.quarries.length, cursor);
    assert.deepEqual(state.quarryCooldowns?.[0]?.corner, cursor === 0 ? parcel.min : undefined);
    assert.deepEqual(actions, []);
  }
});

test("a bot standing beside its own sign steps aside instead of stalling on an unauthorised spot", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const { bot } = setup();
  const ops: string[] = [];
  const reader: Pick<CityArchitect, "snapshot" | "surveyFoundingSite" | "applyProjectBatch"> = {
    async surveyFoundingSite() { throw new Error("unexpected planning"); },
    async applyProjectBatch() { throw new Error("unexpected write"); },
    async snapshot(op, min, max, schema) {
      ops.push(op);
      if (op === "frontier") throw new SnapshotUnavailable("CLAIMS_UNKNOWN", "point-not-authorized");
      return schema.parse({ schemaVersion: 1, snapshotId: crypto.randomUUID(), claimRevision: "a",
        bounds: { world: "world", min, max }, capturedAt: new Date().toISOString(),
        columns: [{ x: min[0], z: min[2], biome: "minecraft:plains", surfaceY: min[1], waterY: null, slope: 0, claim: "allowed" }] });
    }
  };
  const loop = new SettlementLoop(db, reader, {
    world: "world", zone: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 }, minY: 50, maxY: 100,
    maxRadiusCells: 2, intervalMs: 0, plannerIntervalMs: 1200000, resourceMode: "HYBRID_DEPOT",
    bridgeBuild: true, frontier: true, redisHost: "", redisPort: 0, redisUsername: "", redisPassword: ""
  }, ":memory:", "model", { ready: () => false, async call() { throw new Error("unexpected planning"); } });
  assert.equal(await loop.step(bot, () => true), "bridge-stepped-aside");
  assert.deepEqual(ops, ["frontier", "relocate"]);
  assert.equal(await loop.step(bot, () => true), "bridge-unavailable", "relocation is rate limited");
});

test("a gigabuild package goes through the physical pipeline, resumes after every restart and never touches the town", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const {key,bot,live,reader,step,batches} = establishedTown(db,900,undefined,{giga:true,minY:0,maxY:200});
  const snapshot = reader.snapshot.bind(reader);
  reader.snapshot = (async (op,min,max,schema,action) => {
    if (op !== "relocate") return snapshot(op,min,max,schema,action);
    // The server teleports the bot to the authorised stance; the fake world has to move it by hand.
    const here = bot.entity.position;
    bot.entity.position = here.offset(min[0] + 0.5 - here.x,min[1] - here.y,min[2] + 0.5 - here.z);
    return schema.parse({schemaVersion:1,snapshotId:crypto.randomUUID(),claimRevision:"a",bounds:{world:"world",min,max},
      capturedAt:new Date().toISOString(),
      columns:[{x:min[0],z:min[2],biome:"minecraft:plains",surfaceY:min[1],waterY:null,slope:0,claim:"allowed"}]});
  }) as typeof reader.snapshot;
  const townCells = JSON.stringify(db.listArchitectCells());
  const giga = new GigaBuilder(db,key);
  const host:GigaHost = { bot,alive:() => true,now:() => Date.now(),travel:async () => "arrived",
    queue:() => { throw new Error("seed host must not queue"); },note:() => undefined,say:() => undefined };
  assert.equal(await giga.step(host,12),"giga-founded");
  const id = giga.active()!.id;
  const row = db.getGiga(id)!;
  const meta = parseMeta(row.meta);
  const ground = new Heightfield(-270,-270,541,541);
  for (let x=-270;x<=270;x++) for (let z=-270;z<=270;z++) ground.set(x,z,64,undefined,"minecraft:plains");
  Object.assign(meta,{center:[0,0],y:64,stage:"concept",seed:31338});
  meta.atelier.waits = 12;
  db.putGiga({...row,meta:JSON.stringify(meta),terrain:ground.serialize()});

  const outcomes:string[] = [];
  for (let n=0;n<120 && !outcomes.includes("giga-package-done") && !outcomes.includes("giga-package-partial");n++) {
    outcomes.push(await step());
    t.mock.timers.tick(6_000);
  }
  const tail = outcomes.slice(-6).join();
  assert.ok(outcomes.includes("giga-concept") && outcomes.includes("giga-revised-final"),tail);
  assert.ok(outcomes.includes("giga-package-done"),tail);
  const after = parseMeta(db.getGiga(id)!.meta);
  assert.equal(tally(after.tiles!).done,1,"the first tile is closed");
  assert.ok(batches() >= 1 && live.size > 300,`${live.size} blocks placed`);
  assert.equal(db.settlementWork(key),undefined,"the package leaves no job behind");
  assert.ok(!db.getArchitectMeta(key+"landmark"));
  assert.ok(!db.getArchitectMeta(key+"landmarkSite0"));
  assert.equal(JSON.stringify(db.listArchitectCells()),townCells,"the town's cell table is untouched");
  assert.throws(() => db.world.mask(key,id),/Missing construct mask/,"no parcel record for a gigabuild");
});

test("a gigabuild scout offers alternative stances when the server refuses one, instead of walking blind", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const {key,bot,reader,restart} = establishedTown(db,900,undefined,{giga:true,minY:0,maxY:200});
  const snapshot = reader.snapshot.bind(reader);
  const asked:string[] = [];
  reader.snapshot = (async (op,min,max,schema,action) => {
    if (op !== "relocate") return snapshot(op,min,max,schema,action);
    asked.push(`${min[0]},${min[2]}`);
    if (asked.length <= 2) throw new SnapshotUnavailable("BOUNDS");
    bot.entity.position = bot.entity.position.offset(min[0] + 0.5 - bot.entity.position.x,min[1] - bot.entity.position.y,min[2] + 0.5 - bot.entity.position.z);
    return schema.parse({schemaVersion:1,snapshotId:crypto.randomUUID(),claimRevision:"a",bounds:{world:"world",min,max},
      capturedAt:new Date().toISOString(),
      columns:[{x:min[0],z:min[2],biome:"minecraft:plains",surfaceY:min[1],waterY:null,slope:0,claim:"allowed"}]});
  }) as typeof reader.snapshot;
  const giga = new GigaBuilder(db,key);
  const host:GigaHost = { bot,alive:() => true,now:() => Date.now(),travel:async () => "arrived",
    queue:() => { throw new Error("seed host must not queue"); },note:() => undefined,say:() => undefined };
  assert.equal(await giga.step(host,12),"giga-founded");
  const row = db.getGiga(giga.active()!.id)!;
  const meta = parseMeta(row.meta);
  Object.assign(meta,{stage:"scout",center:[400,0],y:64});
  Object.assign(meta.scout,{waypoints:[[400,0]],next:0,stuck:0});
  db.putGiga({...row,meta:JSON.stringify(meta),terrain:new Heightfield(130,-270,541,541).serialize()});
  assert.equal(await restart().step(bot,() => true),"giga-scout-travel");
  assert.equal(asked.length,3,`two refusals and one accepted stance: ${asked.join(" ")}`);
  const reaches = asked.map(a => Number(a.split(",")[0]));
  assert.ok(reaches[0]! > reaches[1]! && reaches[1]! > reaches[2]!,`each alternative is a shorter hop: ${reaches.join(" ")}`);
  assert.ok(bot.entity.position.x > 40 && bot.entity.position.x < 110,`the bot hopped to x ${bot.entity.position.x}`);
  assert.equal(parseMeta(db.getGiga(row.id)!.meta).scout.stuck,0,"a relocation is no failed hop");
});

test("a gigabuild scout fans out to another heading when water lies dead ahead", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const {key,bot,live,reader,restart} = establishedTown(db,900,undefined,{giga:true,minY:0,maxY:200});
  // The fake bot is asked for block centres, so the water has to be keyed by them.
  for (let x=10;x<=140;x++) for (let z=-40;z<=40;z++) live.set(`${x+0.5},63.5,${z+0.5}`,"water");
  const snapshot = reader.snapshot.bind(reader);
  const asked:Position[] = [];
  reader.snapshot = (async (op,min,max,schema,action) => {
    if (op !== "relocate") return snapshot(op,min,max,schema,action);
    asked.push(min);
    bot.entity.position = bot.entity.position.offset(min[0] + 0.5 - bot.entity.position.x,min[1] - bot.entity.position.y,min[2] + 0.5 - bot.entity.position.z);
    return schema.parse({schemaVersion:1,snapshotId:crypto.randomUUID(),claimRevision:"a",bounds:{world:"world",min,max},
      capturedAt:new Date().toISOString(),
      columns:[{x:min[0],z:min[2],biome:"minecraft:plains",surfaceY:min[1],waterY:null,slope:0,claim:"allowed"}]});
  }) as typeof reader.snapshot;
  const giga = new GigaBuilder(db,key);
  const host:GigaHost = { bot,alive:() => true,now:() => Date.now(),travel:async () => "arrived",
    queue:() => { throw new Error("seed host must not queue"); },note:() => undefined,say:() => undefined };
  assert.equal(await giga.step(host,12),"giga-founded");
  const row = db.getGiga(giga.active()!.id)!;
  const meta = parseMeta(row.meta);
  Object.assign(meta,{stage:"scout",center:[400,0],y:64});
  Object.assign(meta.scout,{waypoints:[[400,0]],next:0,stuck:0});
  db.putGiga({...row,meta:JSON.stringify(meta),terrain:new Heightfield(130,-270,541,541).serialize()});
  assert.equal(await restart().step(bot,() => true),"giga-scout-travel");
  assert.equal(asked.length,1,"one hop around the lake");
  const [x,,z] = asked[0]!;
  assert.ok(Math.abs(z) > 40 && x > 10,`hopped to ${x},${z}, beside the water and toward the goal`);
});

test("the design studio stands aside while a gigabuild designs and works again afterwards", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({apis:["Date"],now:Date.UTC(2026,0,10)});
  const {key,bot,reader} = establishedTown(db,900,undefined,{giga:true,minY:0,maxY:200});
  let asked = 0;
  const planner = { ready:() => false,async call():Promise<{text:string}> { throw new Error("free provider on cooldown"); },
    studioReady:() => { asked++; return false; },async studio():Promise<{text:string}> { throw new Error("the studio must not run"); },
    visionReady:() => false,async see() { return undefined; } };
  const loop = () => new SettlementLoop(db,reader,{
    world:"world",zone:{minX:-900,maxX:900,minZ:-900,maxZ:900},minY:0,maxY:200,maxRadiusCells:2,intervalMs:0,plannerIntervalMs:1200000,
    resourceMode:"HYBRID_DEPOT",bridgeReach:47,bridgeBuild:true,giga:true,redisHost:"",redisPort:0,redisUsername:"",redisPassword:""
  },":memory:","model",planner);
  const giga = new GigaBuilder(db,key);
  const host:GigaHost = { bot,alive:() => true,now:() => Date.now(),travel:async () => "arrived",
    queue:() => { throw new Error("seed host must not queue"); },note:() => undefined,say:() => undefined };
  assert.equal(await giga.step(host,12),"giga-founded");
  const id = giga.active()!.id;
  const meta = parseMeta(db.getGiga(id)!.meta);
  Object.assign(meta,{stage:"revise"});
  meta.atelier.waitUntil = Date.now() + 3_600_000;
  db.setGigaMeta(id,"planning",JSON.stringify(meta),Date.now());
  assert.equal(giga.designing(),true);
  await loop().step(bot,() => true);
  assert.equal(asked,0,"a project at its revision rounds has the free key to itself");

  db.setGigaMeta(id,"complete",JSON.stringify({...meta,stage:"done"}),Date.now());
  assert.equal(giga.designing(),false);
  await loop().step(bot,() => true);
  assert.ok(asked > 0,"once it is built the studio is asked again");
  for (const status of ["scouting","building"]) {
    db.setGigaMeta(id,status,JSON.stringify(meta),Date.now());
    assert.equal(giga.designing(),false,`a project that is ${status} does not hold the studio back`);
  }
});
