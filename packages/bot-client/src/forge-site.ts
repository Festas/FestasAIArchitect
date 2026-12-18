import { createHash, randomUUID } from "node:crypto";
import { finalize, Grid, validateState, type Side } from "@festas/city-planner";
import { baseBlock, type PhysicalProject, type Position, type SiteDetail } from "@festas/shared";
import { executeSkill, generateSeed, importSchematic, inspectVoxelPlan, VoxelBuilder, walkPath, type SeedParameters, type SkillProgram, type VoxelPlan } from "@festas/voxel-forge";
import type { SpatialSummary } from "@festas/world-brain";
import { CELL_SIZE, isAirMaterial, isNaturalMaterial, type CellSurvey } from "./architect-city.js";
import type { DesignPlan, LandmarkState } from "./landmark.js";
import { WET_CONSTRUCTION } from "./project-batch.js";
import type { SchematicSource } from "./schematic-library.js";

export interface SurveyTile {
  land: CellSurvey;
  spatial: Pick<SpatialSummary,"columns" | "minSurfaceY" | "maxSurfaceY" | "waterColumns">;
}

/** Join a square of independently verified Paper windows, preserving absolute coordinates across seams. */
export function joinTiles(tiles:SurveyTile[]):SurveyTile {
  const side = Math.sqrt(tiles.length);
  if (!Number.isInteger(side) || !side) throw new Error("Incomplete survey mosaic");
  const originX = Math.min(...tiles.map(t => t.land.originX)), originZ = Math.min(...tiles.map(t => t.land.originZ));
  const byOrigin = new Map(tiles.map(t => [`${t.land.originX},${t.land.originZ}`,t.land]));
  const at = (x:number,z:number) => byOrigin.get(
    `${originX+Math.floor((x-originX)/CELL_SIZE)*CELL_SIZE},${originZ+Math.floor((z-originZ)/CELL_SIZE)*CELL_SIZE}`);
  for (let x=0; x<side; x++) for (let z=0; z<side; z++) {
    if (!at(originX+x*CELL_SIZE,originZ+z*CELL_SIZE)) throw new Error("Missing survey tile");
  }
  const columns = tiles.flatMap(t => t.spatial.columns);
  if (columns.length !== tiles.length*CELL_SIZE**2) throw new Error("Incomplete survey columns");
  return {
    land:{ originX,originZ,minY:Math.max(...tiles.map(t => t.land.minY)),maxY:Math.min(...tiles.map(t => t.land.maxY)),
      materialAt:(x,y,z) => at(x,z)?.materialAt(x,y,z),
      column:(x,z) => {
        const tile = at(originX+x,originZ+z);
        if (!tile) throw new RangeError("Column outside survey mosaic");
        return tile.column(x+originX-tile.originX,z+originZ-tile.originZ);
      }
    },
    spatial:{columns,minSurfaceY:Math.min(...tiles.map(t => t.spatial.minSurfaceY)),
      maxSurfaceY:Math.max(...tiles.map(t => t.spatial.maxSurfaceY)),waterColumns:tiles.reduce((sum,t) => sum+t.spatial.waterColumns,0)}
  };
}
export type PlotKind = "balloon" | "airship" | "aircraft" | "spaceship" | "boat" | "ship" | "mine" | "tunnel" |
  "cavern" | "farm" | "forest" | "ruin" | "skill" | "grader" | "mountain" | "tree" | "riverbank" | "schematic";
export interface Commission {
  kind: PlotKind;
  seed: number;
  name?: string;
  scale?: number;
  program?: SkillProgram;
  schematic?: SchematicSource;
  palette?: "warm" | "pale" | "dark";
}
export interface ForgeRecipe {
  source: SeedParameters | { program: SkillProgram; scale: number } | { schematic: SchematicSource };
  eastWest?: boolean;
  scaffold?: Position[];
  mooring?: Position[];
  channel?: Position;
}

export const airborne = new Set(["airship","aircraft","spaceship","balloon"]);
export const maritime = new Set(["boat","ship","bridge"]);
const underground = new Set(["cavern","mine","tunnel"]);
const contours = new Set(["farm","forest","mountain","grader","riverbank"]);
const fixtures = /lantern|torch|_leaves|_carpet|wheat|carrots|potatoes|rail|grass$|fern$/;

const schematicPlans = new Map<string,VoxelPlan>();
/** Decoding a stored file is the costly part of every replay step, so the last few plans are kept. */
function schematicPlan({ data,rotation,name }: SchematicSource): VoxelPlan {
  const key = `${rotation}:${createHash("sha256").update(data).digest("hex")}`;
  const known = schematicPlans.get(key);
  if (known) return structuredClone(known);
  const { plan } = importSchematic(Buffer.from(data,"base64"),{ id:name.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-+|-+$/g,"") || "schematic",rotation });
  if (schematicPlans.size >= 4) schematicPlans.delete(schematicPlans.keys().next().value!);
  schematicPlans.set(key,structuredClone(plan));
  return plan;
}

function forgeBlocks(recipe: ForgeRecipe) {
  const src = recipe.source;
  const plan = "schematic" in src ? schematicPlan(src.schematic) : "program" in src ? executeSkill(src.program,src.scale) : generateSeed(src);
  if (recipe.channel) {
    const [x,y,z] = recipe.channel;
    const b = new VoxelBuilder(plan.id,plan.kind);
    for (const block of plan.blocks) {
      if (block.state === "minecraft:air") b.carve(block.position);
      else b.set(block.position,block.state);
    }
    // The air core is inspected before Paper can fill the sealed rill.
    b.box([x-2,y,z-1],[x+2,y,z+1],"minecraft:stone_bricks");
    for (let a=x-1; a<=x+1; a++) {
      b.set([a,y-1,z],"minecraft:stone_bricks").carve([a,y,z]).set([a,y+1,z],"minecraft:glass");
    }
    if (plan.kind === "farm") {
      for (let a=x-2;a<=x+2;a++) for (let c=z-1;c<=z+1;c++) {
        if (c !== z) b.carve([a,y+1,c]);
        else if (Math.abs(a-x) === 2) b.set([a,y+1,c],"minecraft:stone_bricks");
      }
    }
    return b.finish();
  }
  if (recipe.eastWest) {
    const g = new Grid();
    for (const { position:[x,y,z],state } of plan.blocks) {
      const data = validateState(state);
      g.set(x,y,z,baseBlock(state),data.properties);
    }
    plan.blocks = finalize(g,90,1,1).blocks;
    [plan.dimensions.x,plan.dimensions.z] = [plan.dimensions.z,plan.dimensions.x];
  }
  return plan;
}

/** The recipe (including measured footing levels) is replayable without a second world read. */
export function forgeDesign(recipe: ForgeRecipe): DesignPlan {
  const plan = forgeBlocks(recipe);
  type Blocks = DesignPlan["blocks"];
  const blocks: Blocks = [], cut: Blocks = [], structural: Blocks = [], details: Blocks = [];
  const phases: DesignPlan["phases"] = [];
  const phase = (name: string, items: Blocks) => {
    for (let n=0; n<items.length; n+=3800) phases.push({ name, blocks:items.slice(n,n+3800) });
  };
  if (recipe.scaffold) phase("scaffold",recipe.scaffold.map(position => ({ position,state:"minecraft:dirt" })));
  if (recipe.mooring) {
    const posts = recipe.mooring.map(position => ({ position,state:"minecraft:spruce_log[axis=y]" }));
    phase("mooring",posts);
    blocks.push(...posts);
  }
  for (const { position:[x,y,z], state } of plan.blocks) {
    const block = { position:[x,y,z] as Position, state };
    blocks.push(block);
    if (state === "minecraft:air") cut.push(block);
    else if (fixtures.test(baseBlock(state)) && !state.endsWith(":sea_lantern")) details.push(block);
    else structural.push(block);
  }
  phase("excavate",cut.reverse());
  const base = structural[0]?.position[1] ?? 0;
  phase("foundation",structural.filter(b => b.position[1] <= base+1));
  const upper = plan.kind === "ship" || plan.kind === "boat" ? "rigging" : plan.kind === "balloon" ? "envelope"
    : airborne.has(plan.kind) ? "hull" : underground.has(plan.kind) ? "vault" : undefined;
  const split = upper ? Math.max(base+2,base+Math.floor(plan.dimensions.y*.55)) : Infinity;
  phase("structure",structural.filter(b => b.position[1] > base+1 && b.position[1] < split));
  if (upper) phase(upper,structural.filter(b => b.position[1] >= split));
  phase("details",details);
  if (recipe.scaffold) {
    const clear = [...recipe.scaffold].reverse().map(position => ({ position,state:"minecraft:air" }));
    phase("unrig",clear);
    blocks.push(...clear);
  }
  const stances = structural.filter(b => b.position[1] === 0).map(b => b.position).slice(0,100);
  const gate: Position = stances[0] ?? [0,0,0];
  const { x:width,y:height,z:depth } = plan.dimensions;
  return { width,height,depth,blocks,phases,gate,stances,sign:{ target:gate,feet:gate },variant:plan.id };
}

function fit(tile: SurveyTile, recipe: ForgeRecipe, origin: Position, i: number, j: number, name: string, purpose: string) {
  const { land } = tile;
  const plan = forgeDesign(recipe);
  const cells = Math.sqrt(tile.spatial.columns.length)/CELL_SIZE;
  if (!Number.isInteger(cells) || !plan.blocks.length) return;
  for (const { position:[x,y,z],state } of plan.blocks) {
    const u = x+origin[0], v = y+origin[1], w = z+origin[2];
    if (u < land.originX || u >= land.originX+cells*CELL_SIZE || w < land.originZ || w >= land.originZ+cells*CELL_SIZE) return;
    const column = land.column(u-land.originX,w-land.originZ);
    const actual = land.materialAt(u,v,w);
    if (!column.claimAllowed || column.artificial || !actual || (!isAirMaterial(actual) && !isNaturalMaterial(actual) &&
        !(maritime.has(purpose) && actual === "minecraft:water" && WET_CONSTRUCTION.has(baseBlock(state))))) return;
  }
  return { id:randomUUID(),kind:"forge",name:name.slice(0,48),purpose,lore:`${purpose}: ${name}`,cells,
    recipe,rotation:0,i0:i,j0:j,origin,siteChunks:0,phase:0,phases:plan.phases.length,started:Date.now() } satisfies LandmarkState;
}

export function forgeCrossing(tile: SurveyTile, links: Side[], name: string, seed: number, i: number, j: number) {
  const { spatial,land } = tile;
  if (links.length !== 2 || !spatial.waterColumns && spatial.maxSurfaceY-spatial.minSurfaceY < 4) return;
  const eastWest = links.includes("e") && links.includes("w");
  if (!eastWest && !(links.includes("n") && links.includes("s"))) return;
  const width = 5, half = Math.floor(CELL_SIZE/2);
  const u = land.originX + (eastWest ? half-1 : half), w = land.originZ + half;
  const lookup = new Map(spatial.columns.map(c => [`${c.x},${c.z}`,c]));
  const profile = [];
  for (let z = -half; z < half; z++) for (let x=-2; x<=2; x++) {
    const col = lookup.get(`${u+(eastWest ? -z : x)},${w+(eastWest ? x : z)}`);
    if (!col || col.built) return;
    profile.push(col);
  }
  const ends = [...profile.slice(0,width),...profile.slice(-width)];
  if (ends.some(c => c.waterY !== null)) return;
  const deck = Math.max(...ends.map(c => c.bedY),...profile.map(c => c.waterY === null ? -Infinity : c.waterY+1));
  if (ends.some(c => deck-c.bedY > 1) || profile.some(c => c.bedY > deck) ||
      !profile.some(c => c.waterY !== null || c.bedY <= deck-4)) return;
  const source: SeedParameters = { id:"river-crossing",kind:"bridge",width,span:CELL_SIZE,seed,
    bed:profile.map(c => c.bedY-deck),style:profile.some(c => c.bedY < deck-15) ? "suspension" : "arch" };
  const plan = generateSeed(source);
  if (!walkPath(plan,[0,1,-half],[0,1,half-1])) return;
  return fit(tile,{ source,eastWest },[u,deck,w],i,j,name,"bridge");
}

function bounds(plan: VoxelPlan) {
  let x=Infinity, y=Infinity, z=Infinity;
  for (const b of plan.blocks) {
    x=Math.min(x,b.position[0]); y=Math.min(y,b.position[1]); z=Math.min(z,b.position[2]);
  }
  return { x,y,z };
}

function sourceFor(order: Commission, span:number): ForgeRecipe["source"] {
  const { kind,seed } = order;
  if (kind === "skill") {
    if (!order.program) throw new Error("Missing custom generator");
    return { program:order.program,scale:order.scale ?? 1 };
  }
  if (kind === "schematic") {
    if (!order.schematic) throw new Error("Missing schematic");
    return { schematic:order.schematic };
  }
  const deep = underground.has(kind);
  const large = span > CELL_SIZE;
  const size = large ? span-5 : order.scale === 2 ? 19 : 17;
  const depth = Math.floor((size-5)/2);
  const palette = order.palette === "dark" ? { wall:"minecraft:dark_oak_planks",foundation:"minecraft:deepslate_bricks",roof:"minecraft:deepslate_bricks" }
    : order.palette === "pale" ? { wall:"minecraft:calcite",foundation:"minecraft:smooth_sandstone",roof:"minecraft:smooth_quartz" } : undefined;
  return { id:`${kind}-${seed}`,kind,seed,palette,
      ...(large ? { width:contours.has(kind) ? size : kind === "aircraft" ? 49 : kind === "ship" ? 15 :
          kind === "spaceship" ? 29 : kind === "cavern" ? 31 : deep ? 11 : 21,
        length:size,height:kind === "mountain" ? 32 : kind === "cavern" ? 17 : deep ? 7 : kind === "ship" ? 29 : 18,
        ...(kind === "ship" ? { masts:3 } : {}) }
        : kind === "balloon" ? { width:size-6,height:size-5 } : kind === "boat" ? { width:5,length:11 } :
        { width: contours.has(kind) || kind === "aircraft" ? size :
          kind === "cavern" ? 13 : deep ? 7 : 9, length:size, height:deep ? 6 : 11 }),
      ...(deep ? { entranceDepth:depth } : {}),
      ...(maritime.has(kind) ? { waterlineY:0 } : {}) };
}

export function previewCommission(order: Commission) {
  return forgeBlocks({source:sourceFor(order,order.scale === 3 ? CELL_SIZE*3 : CELL_SIZE)});
}

export function forgePlot(tile: SurveyTile, order: Commission, i: number, j: number) {
  const { spatial,land } = tile, { kind } = order;
  const wet = maritime.has(kind), flying = airborne.has(kind), deep = underground.has(kind);
  const water = spatial.columns.find(c => c.waterY !== null)?.waterY;
  if (wet && water == null || !wet && !flying && !contours.has(kind) &&
      (spatial.waterColumns || spatial.maxSurfaceY-spatial.minSurfaceY > 3)) return;
  if (kind === "riverbank" && (water == null || !spatial.columns.some(c => c.coast))) return;
  const span = Math.sqrt(spatial.columns.length);
  const source = sourceFor(order,span);
  const size = "kind" in source ? source.length! : span;
  const recipe: ForgeRecipe = { source };
  const plan = forgeBlocks(recipe);
  const lo = bounds(plan), { x,y,z } = plan.dimensions;
  if (x > span || z > span) return;
  const ox = land.originX+(contours.has(kind) ? Math.floor((span-size)/2) : Math.floor((span-x)/2)-lo.x);
  const oz = land.originZ+(contours.has(kind) ? Math.floor((span-size)/2) : Math.floor((span-z)/2)-lo.z);
  const ground = spatial.columns.map(c => c.bedY).sort((a,b) => a-b)[Math.floor(spatial.columns.length/2)];
  const oy = wet || kind === "riverbank" ? water! : flying ? spatial.maxSurfaceY+Math.max(8,36-y)-lo.y : kind === "tree" ? ground+1 : ground;
  const origin: Position = [ox,oy,oz];
  if (flying || wet) {
    if (!inspectVoxelPlan(plan,{allowFloating:true}).passed) return;
    const lowest = plan.blocks.filter(b => b.position[1] === lo.y).sort((a,b) =>
      Math.hypot(a.position[0],a.position[2])-Math.hypot(b.position[0],b.position[2]))[0].position;
    const col = spatial.columns.find(c => c.x === ox+lowest[0] && c.z === oz+lowest[2]);
    if (!col || !wet && col.waterY !== null || wet && col.waterY !== water) return;
    const posts: Position[] = [];
    for (let h=col.bedY+1; h<oy+lowest[1]; h++) {
      const actual = land.materialAt(col.x,h,col.z);
      if (wet ? actual !== "minecraft:water" : !isAirMaterial(actual)) return;
      posts.push([lowest[0],h-oy,lowest[2]]);
    }
    if (wet) {
      if (plan.blocks.some(({ position:[a,b,c] }) => b <= 0 && land.materialAt(ox+a,oy+b,oz+c) !== "minecraft:water")) return;
      if (posts.length) recipe.mooring = posts;
    } else {
      if (!posts.length || plan.blocks.some(({ position:[a,b,c] }) => !isAirMaterial(land.materialAt(ox+a,oy+b,oz+c)))) return;
      recipe.scaffold = posts;
    }
  } else if (deep) {
    const start = -Math.floor(size/2);
    if (kind === "cavern" && "kind" in source) recipe.channel = [0,-source.entranceDepth!-1,0];
    if (!walkPath(forgeBlocks(recipe),[0,1,start],[0,1,-start])) return;
  } else if (contours.has(kind) && "kind" in source) {
    const terrain = [], shore = [];
    const wetCells = kind === "riverbank" ? spatial.columns.filter(c => c.waterY === water) : [];
    for (let c=0; c<size; c++) for (let a=0; a<size; a++) {
      const height = land.column(ox+a-land.originX,oz+c-land.originZ).ground;
      if (kind === "riverbank") {
        const distance = wetCells.reduce((d,p) => Math.min(d,Math.hypot(p.x-ox-a,p.z-oz-c)),Infinity);
        shore.push(distance);
        if (height === undefined && distance !== 0) return;
      } else if (height === undefined) return;
      terrain.push((height ?? oy)-oy);
    }
    source.terrain = terrain;
    if (kind === "riverbank") {
      if (!shore.some(d => d > 0 && d <= 6)) return;
      source.shore = shore;
      source.waterlineY = 0;
    }
    if (kind === "farm" && terrain.every(h => h === 0)) recipe.channel = [Math.floor(size/2),0,Math.floor(size/2)];
  } else if (spatial.maxSurfaceY !== spatial.minSurfaceY) return;
  return fit(tile,recipe,origin,i,j,order.name ?? kind,kind === "skill" ? `tool-${order.program!.id}` : kind);
}

/** Select exact supports from the observed build, not from prose or a second footprint guess. */
export function livingDetails(state:LandmarkState, mask:PhysicalProject["blocks"], history:string[],
  free:(point:Position) => boolean): SiteDetail[] {
  const kind = state.kind === "street" || state.kind === "forge" ? state.purpose : state.kind;
  if (!kind || !["park","plaza","farm","forest","cavern","cathedral","garden"].includes(kind)) return [];
  const result:SiteDetail[] = [];
  const channel = state.kind === "forge" && (state.recipe as ForgeRecipe).channel;
  if (channel && (kind === "cavern" || kind === "farm")) {
    const [x,y,z] = channel;
    const position:Position = [state.origin[0]+x,state.origin[1]+y,state.origin[2]+z];
    const seen = new Map(mask.map(b => [String(b.position),baseBlock(b.state)]));
    const lined = (dx:number,dy:number,dz:number,material = "stone_bricks") =>
      seen.get(`${position[0]+dx},${position[1]+dy},${position[2]+dz}`) === material;
    if (lined(-2,0,0) && lined(2,0,0) && [-1,0,1].every(dx => lined(dx,-1,0) && lined(dx,1,0,"glass") &&
        lined(dx,0,1) && lined(dx,0,-1) && free([position[0]+dx,position[1],position[2]]))) {
      result.push({ kind:"channel",position,fluid:kind === "cavern" ? "lava" : "water" });
    }
  }
  const biomes = new Set<string>();
  const open:Position[] = [];
  for (const { position:[x,y,z],state:block } of mask) {
    if (!/^(stone_bricks|mossy_stone_bricks|cobblestone|smooth_sandstone|mud_bricks|deepslate_bricks|packed_mud|hay_block|dirt_path|.*_planks|.*_log)$/.test(baseBlock(block))) continue;
    if (y > state.origin[1]+1) continue;
    const position:Position = [x,y+1,z];
    const cell = `${x>>2},${(y+1)>>2},${z>>2}`;
    if (kind !== "plaza" && kind !== "cathedral" && !biomes.has(cell) && biomes.size < 24) {
      biomes.add(cell);
      result.push({ kind:"biome",position,biome:kind === "cavern" ? "lush_caves" : kind === "farm" ? "meadow" :
        kind === "forest" ? "cherry_grove" : "flower_forest" });
    }
    if (free(position) && free([x,y+2,z])) open.push(position);
  }
  const text = (s:string,max:number) => s.replace(/[^\p{L}\p{N} .,:;!?'()_-]/gu," ").replace(/\s+/g," ").trim().slice(0,max).trim();
  if (open.length && (kind === "plaza" || kind === "cathedral")) {
    const pages = [state.lore,...history].map(s => text(s,240)).filter(Boolean).slice(0,8);
    if (pages.length) result.push({ kind:"chronicle",position:open.splice(Math.floor(open.length/3),1)[0],
      title:text(state.name,32) || "Chronik",pages });
  }
  if (open.length && (kind === "plaza" || kind === "farm")) {
    const position = open[Math.floor(open.length/2)];
    result.push({ kind:"resident",position,species:kind === "plaza" ? "villager" : state.i0%2 ? "cow" : "sheep" });
  }
  return result.sort((a,b) => Number(a.kind === "biome")-Number(b.kind === "biome"));
}
