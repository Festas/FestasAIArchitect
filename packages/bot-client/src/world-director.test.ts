import test from "node:test";
import assert from "node:assert/strict";
import { SKILL_EXAMPLES } from "@festas/voxel-forge";
import { QuotaDeferredError } from "@festas/world-brain";
import { BotDatabase } from "./database.js";
import { ProviderQuotaError } from "./llm-http.js";
import { WorldDirector, assessBuild } from "./world-director.js";
import { fallbackGarden, generateGarden, generateHouse, fallbackHouse, layoutTown } from "@festas/city-planner";
import { ArchitecturalCharterSchema, SettlementEraSchema } from "@festas/shared";

test("the world director stores real completed positions, selects an old low-score replacement and learns from feedback", t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const director = new WorldDirector(db,"town:a:");
  const {blocks} = generateHouse(fallbackHouse(3,"residence","plains"));
  const live = blocks.slice(0,-3);
  const report = assessBuild("house",live,blocks.length);
  assert.ok(report.score < 10 && report.walkable > 0);
  director.built({ id:"old", i:1,j:3,baseY:0,kind:"house", mask:live,complete:false,expected:blocks.length,region:"A" });
  director.review("old",3,"More roof contrast");
  assert.equal(db.world.mask("town:a:","old").length,live.length);
  const resumed = new WorldDirector(db,"town:a:");
  assert.ok(resumed.advice().some(s => s.includes("roof contrast")));
  const choice = resumed.decide({ infrastructure:true, available:false, grand:true, weak:true,
    survey:false, review:false, lore:true, works:12, rebuild:false });
  assert.equal(choice.goal,"renewal");
  assert.equal(choice.productiveMode,"cpu");
});

test("novel tools require two completed but invalid free experiments; a provider failure never counts", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const director = new WorldDirector(db,"town:a:");
  let paid = 0, free = 0;
  const synthesize = () => director.synthesize("water-clock", async () => {
    if (++free === 1) throw new Error("provider busy");
    return { text:"{}" };
  },async reason => {
    paid++;
    assert.deepEqual(reason,{kind:"novel-tool-synthesis",existingSkill:false,failedFreeTrials:2});
    return { text:JSON.stringify({ ...SKILL_EXAMPLES[0],id:"water-clock" }) };
  });
  await assert.rejects(synthesize(),/busy/);
  assert.equal(await synthesize(),false);
  assert.equal(paid,0);
  assert.equal(await synthesize(),true);
  assert.equal(paid,1);
  assert.equal(await synthesize(),false);
  assert.equal(paid,1);
  const resumed = new WorldDirector(db,"town:a:");
  assert.equal(resumed.skills.program("tool-water-clock").id,"water-clock");
});

test("returning to an older market restores its culture, records eras and preserves two-way trade", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const d = new WorldDirector(db,"town:a:");
  const charter = ArchitecturalCharterSchema.parse({schemaVersion:1,name:"Altstadt",identity:"Ton und Kupfer",
    siteRationale:"Lehm",form:{roof:"hip",roofRise:3,overhang:1,facadeRhythm:3,windows:"wide"},
    eraPalettes:Object.fromEntries(SettlementEraSchema.options.map(era => [era,{
      primary:["minecraft:oak_planks"],accent:["minecraft:cobblestone"],road:"minecraft:stone",light:"minecraft:torch"
    }]))});
  const first = layoutTown({seed:12,center:[0,0],cells:[]});
  const second = layoutTown({seed:78,center:[22,7],cells:[]});
  const culture = { factions:[{name:"Ruderer",motive:"Anleger"},{name:"Meister",motive:"Werft"}],
    story:"Auf dem Fluss",style:"Hoch auf Stelzen",export:"Tuch",diplomacy:"alliance",treaty:"Freie Wege" };
  const a = d.region(first,charter,"EARLY_VILLAGE");
  assert.ok(await d.foundCulture(first,async () => ({text:JSON.stringify(culture)})));
  d.region(first,charter,"GROWING_TOWN");
  const b = d.region(second,charter,"PIONEER_CAMP");
  assert.deepEqual(d.stories(),[]);
  assert.equal(d.graph.region(b)?.relations[0].kind,"history");
  d.trade(a,b,16);
  const resumed = new WorldDirector(db,"town:a:");
  assert.equal(resumed.region(first,charter,"GROWING_TOWN"),a);
  assert.ok(resumed.stories().includes(culture.story));
  assert.ok(resumed.advice().includes(culture.style));
  assert.deepEqual(resumed.graph.region(a)?.eras?.map(e => e.name),["EARLY_VILLAGE","GROWING_TOWN"]);
  for (const id of [a,b]) assert.ok(resumed.graph.region(id)?.relations.some(r => r.kind === "trade" && r.regionId !== id));
});

test("invalid vision verdicts rotate and cannot hide another job or override structural failure", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const director = new WorldDirector(db,"town:a:");
  const {blocks} = generateHouse(fallbackHouse(4,"civic","plains"));
  for (const i of [1,2]) director.built({id:`item${i}`,i,j:0,baseY:0,kind:"house",region:"A",mask:blocks.slice(0,60),
    complete:false,expected:blocks.length});
  const bad = async () => ({model:"free",text:"oops"});
  await director.critique(bad);
  await director.critique(async request => {
    assert.ok(request.images[0].data.length > 100);
    return {model:"free",text:'{"score":10,"note":"Gute Giebel"}'};
  });
  assert.ok(db.world.at("town:a:",2,0)!.score <= 4);
  assert.equal(JSON.parse(db.getArchitectMeta("town:a:visionQueue")!)[0].id,"item1");
  assert.ok(director.advice().some(l => l.includes("Gute Giebel")));
  await director.critique(bad);
  await director.critique(bad);
  assert.equal(await director.critique(bad),false);
});

test("vision failures yield to newer work across restarts without mistaking quota pauses for bad verdicts", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  t.mock.timers.enable({ apis:["Date"], now:Date.UTC(2026,0,10) });
  const key = "town:vision:";
  const resume = () => new WorldDirector(db,key);
  const {blocks} = generateHouse(fallbackHouse(4,"civic","plains"));
  const add = (i:number) => resume().built({id:`site${i}`,i,j:0,baseY:0,kind:"house",region:"A",
    mask:blocks.slice(0,60),complete:false,expected:blocks.length});
  add(1);
  const initial = db.getArchitectMeta(key+"visionQueue");
  for (const pause of [new ProviderQuotaError("short",120_000),new QuotaDeferredError("free",Date.now()+60_000)]) {
    await assert.rejects(resume().critique(async () => { throw pause; }),error => error === pause);
    assert.equal(db.getArchitectMeta(key+"visionQueue"),initial);
  }
  let allowance = 0;
  await assert.rejects(resume().critique(async request => {
    allowance = request.maxOutputTokens;
    add(2); // Construction completes while the request is in flight.
    throw new Error("truncated",{cause:"max-tokens"});
  }),/truncated/);
  const ok = async () => ({model:"free",text:'{"score":8,"note":"Guter Kontrast"}'});
  assert.equal(await resume().critique(ok),true);
  const queue = JSON.parse(db.getArchitectMeta(key+"visionQueue")!);
  assert.deepEqual(queue.map((r:{id:string}) => r.id),["site1"]);
  assert.equal(queue[0].rejected,undefined);
  assert.equal(await resume().critique(ok),false,"a single delayed review must not monopolize the studio");
  t.mock.timers.tick(3_600_000);
  await assert.rejects(resume().critique(async request => {
    assert.ok(request.maxOutputTokens > allowance && request.maxOutputTokens <= 2_048);
    throw new Error("offline",{cause:"network"});
  }),/offline/);
  assert.equal(await resume().critique(ok),false);
  t.mock.timers.tick(3_600_000);
  assert.equal(await resume().critique(ok),true);
  assert.equal(await resume().critique(ok),false);
});

test("a delayed visual verdict for an earlier mask cannot consume the repaired site's review", async t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const key = "town:repair:";
  const director = new WorldDirector(db,key);
  const {blocks} = generateGarden(fallbackGarden(1,"Ufer","plains"));
  const item = { id:"garden",kind:"garden",region:"A",i:1,j:3,baseY:0,mask:blocks.slice(0,400),
    complete:false,expected:blocks.length };
  director.built(item);
  const completed = await director.critique(async () => {
    // A fresh inspection can have identical summary statistics to its predecessor.
    director.built({ ...item, repair:true });
    return {model:"free",text:'{"score":1,"note":"Veralteter Eindruck"}'};
  });
  assert.equal(completed,false);
  assert.equal(await director.critique(async () => ({model:"free",text:'{"score":7,"note":"Neuer Eindruck"}'})),true);
  assert.ok(!director.advice().some(s => s.includes("Veralteter Eindruck")));
});

test("a renewal campaign finishes neighbouring plots across a road before a distant block, rechecking scores", t => {
  const db = new BotDatabase(":memory:");
  t.after(() => db.close());
  const scope = "town:campaign:";
  for (const [i,score] of [[1,1],[12,2],[3,3],[4,4]]) {
    db.world.record({scope,id:`old-${i}`,kind:"house",i,j:0,version:"old",baseY:60,regionId:"silver",
      builtAt:0,mask:[{position:[20*i,60,0],state:"minecraft:stone_bricks"}],score,disposition:"active"});
  }
  const next = () => new WorldDirector(db,scope).renewal(db.world.weak(scope,5,1,"silver"));
  assert.equal(next()?.i,1);
  db.world.disposition(scope,"old-1","replaced");
  db.world.review(scope,"old-3",8,10,"new","cpu");
  assert.equal(next()?.i,4);
  db.world.disposition(scope,"old-4","demolished");
  assert.equal(next()?.i,12);
});
