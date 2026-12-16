import test from "node:test";
import assert from "node:assert/strict";
import { BridgeRequestSchema } from "@festas/shared";
import { frontierRoad, inspectBuilt, signLines } from "./frontier.js";
import type { CellSurvey } from "./architect-city.js";

const state = "minecraft:oak_planks";
const land: CellSurvey = {
  originX: 0, originZ: 0, minY: 48, maxY: 80,
  column: x => ({ claimAllowed: true, artificial: false, water: x === 7, ground: x === 7 ? undefined : 64 }),
  materialAt: (x,y) => y < 65 ? x === 7 ? "minecraft:water" : "minecraft:stone" : "minecraft:air"
};

test("frontier spans water without replacing it and stops at protected columns", () => {
  const plan = frontierRoad(land,0,0,state,"Tal","AUTONOMOUS_SURVIVAL",false,false)!;
  assert.equal(plan.route,"bridge");
  assert.deepEqual(plan.roads[7],[7,65,0]);
  assert.equal(new Set(plan.roads.map(String)).size,39);
  assert.equal(frontierRoad({...land,column: (x,z) => ({...land.column(x,z),claimAllowed: x !== 10})},
    0,0,state,"Tal","AUTONOMOUS_SURVIVAL",false,false), undefined);
});

test("rescan repairs backed terrain gaps and missing blocks twice, not occupied targets", () => {
  const plan = frontierRoad(land,0,0,state,"Tal","AUTONOMOUS_SURVIVAL",false,false)!;
  const live: CellSurvey = {...land, materialAt: (x,y) =>
    x === 3 && y === 64 ? "minecraft:air" : y === 65 ? state : land.materialAt(x,y,0)};
  const retry = inspectBuilt(plan,live).retry!;
  assert.deepEqual(retry.blocks[0].position,[3,64,0]);
  assert.equal(inspectBuilt(retry,land).retry?.repair,2);
  assert.equal(inspectBuilt({...retry,repair:2},land).retry,undefined);
  assert.equal(inspectBuilt(plan,{...land,materialAt: () => "minecraft:chest"}).retry,undefined);
});

test("sign RPC accepts a bounded single position and four plain lore lines only", () => {
  const request = {schemaVersion:1, operation:"inscribe", material:"minecraft:oak_sign",
    requestId:crypto.randomUUID(), deadline:new Date().toISOString(),
    bounds:{world:"world",min:[0,65,0],max:[0,65,0]}, lines:signLines("Großtal","EARLY_VILLAGE","bridge",4)};
  assert.ok(BridgeRequestSchema.safeParse(request).success);
  assert.ok(!BridgeRequestSchema.safeParse({...request,lines:["/test","","",""]}).success);
  assert.ok(!BridgeRequestSchema.safeParse({...request,bounds:{...request.bounds,max:[1,65,0]}}).success);
});
