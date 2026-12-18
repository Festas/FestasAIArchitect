import {
  encodeGround, fallbackCathedral, fallbackHouse, finalize, generateCathedral, generateHouse, generateStreet, Grid,
  hash, plantTree, pruneFloating, type CathedralRecipe, type HouseRecipe, type StreetRecipe, type TreeKind
} from "@festas/city-planner";
import { catenary, quadraticBezier, VoxelBuilder, warpedNoise, type VoxelPlan } from "./geometry.js";
import { buildCraft } from "./vehicles.js";

const catalogue = {
  house: "Jetty house with a timber frame, stair roof, shutters, furnished floors and garden.",
  shop: "Workshop with shopfront, street porch, upper living quarters and chimney.",
  church: "Vaulted nave, lancets, projecting transept, apse, buttresses, crossing or twin towers.",
  road: "Terrain-following road with junctions, lamps and side paths to gates.",
  plaza: "Patterned stone square with a market, benches, lights and a lime tree.",
  park: "Planted garden with walks, seasonal trees, borders, benches and lighting.",
  farm: "Contour field with separated crop rows, furrows, field paths and hay stacks.",
  bridge: "Arch viaduct or suspended deck with surveyed piers, abutments, ribs, parapets and lamps.",
  boat: "Shallow-draught fishing cutter with oaken coamings, a small mast and sail.",
  ship: "Deep keel, lofted wetted hull, deck, cabin, shrouds, masts, spars and bellied sails.",
  balloon: "Striped lathed envelope, neck, burner, suspension ropes and wicker gondola.",
  aircraft: "Lofted fuselage, swept airfoils, engine pods, cockpit, fin and tailplane.",
  airship: "Banded gas cells, keel, suspended saloon, fins and a pair of engines.",
  spaceship: "Armoured hangar ship with symmetric nacelles, luminous jets, ribs and command glass.",
  tunnel: "Walkable barrel vault with open portals, transverse arches and recessed lighting.",
  mine: "Timber shoring, lit gallery, integrated rail and descending surface access.",
  cavern: "Excavated basilica with a vaulted crown, colonnades and pools of light.",
  grader: "Feathered terrace cut/fill derived from a measured elevation grid.",
  mountain: "Domain-warped massif with stone crags and vegetated shoulders.",
  riverbank: "Meandering sloped bank with sediment, gravel and mossy edges.",
  tree: "Species-specific trunk, directional branches and persistent irregular canopy.",
  forest: "Mixed age woodland over a sampled ground grid with clustered understory.",
  ruin: "Eroded masonry, breached walls, moss and growing vegetation."
} as const;

export type SeedKind = keyof typeof catalogue;
export const SEED_ARCHETYPES = (Object.keys(catalogue) as SeedKind[]).map(kind => ({ kind, description: catalogue[kind] }));
export interface SeedParameters {
  id: string;
  kind: SeedKind;
  seed?: number;
  width?: number;
  length?: number;
  height?: number;
  floors?: number;
  house?: HouseRecipe;
  church?: CathedralRecipe;
  street?: StreetRecipe;
  tree?: TreeKind;
  waterlineY?: number;
  masts?: number;
  span?: number;
  style?: "arch" | "suspension" | "skyway";
  supportFloors?: number[];
  /** One surveyed elevation per section, or a full z-major support grid across the width. */
  bed?: number[];
  terrain?: number[];
  /** Horizontal distance to a surveyed shoreline, zero for wet cells, relative to waterlineY. */
  shore?: number[];
  entranceDepth?: number;
  palette?: Partial<Record<"foundation" | "wall" | "roof" | "detail" | "glass" | "light", string>>;
}

const range = (value: number, min: number, max: number, name: string) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`${name} outside ${min}..${max}`);
  return value;
};

const defaults: Partial<Record<SeedKind, [number,number,number]>> = {
  farm: [17,19,5], bridge: [5,25,8], boat: [5,11,7], ship: [11,31,17], aircraft: [25,27,7],
  airship: [13,35,13], spaceship: [17,37,11], balloon: [13,13,15], tunnel: [9,25,7], mine: [7,29,6],
  cavern: [21,35,14], forest: [37,37,9], mountain: [51,51,26], riverbank: [21,31,8]
};

export function generateSeed(input: SeedParameters): VoxelPlan {
  if (!input || !Object.hasOwn(catalogue,input.kind)) throw new TypeError("Unknown seed archetype");
  const { kind } = input;
  const [width,length,height] = defaults[kind] ?? [11,11,9];
  const w = range(input.width ?? width, 5, kind === "house" || kind === "shop" ? 13 : 256, "width");
  const d = range(input.length ?? length, 5, 512, "length");
  const h = range(input.height ?? height, 5, 180, "height");
  const seed = range(input.seed ?? 73, 0, 2_147_483_647, "seed");
  const b = new VoxelBuilder(input.id,kind);
  const p = { foundation: "minecraft:stone_bricks", wall: "minecraft:oak_planks", roof: "minecraft:dark_oak_planks",
    detail: "minecraft:spruce_log[axis=y]", glass: "minecraft:glass", light: "minecraft:lantern", ...input.palette };
  const finishExpert = (plan: Pick<VoxelPlan,"blocks">) => {
    for (const { position, state } of plan.blocks) b.set(position,state);
    return b.finish();
  };
  if (kind === "house" || kind === "shop") {
    const purpose = kind === "house" ? "residence" : "workshop";
    const recipe = input.house ?? { ...fallbackHouse(seed,purpose,"plains"), width: w, depth: d,
      floors: input.floors ?? 2, ...(kind === "shop" ? { porch: true, chimney: true, jetty: true } : {}) };
    return finishExpert(generateHouse(recipe,0,purpose));
  }
  if (kind === "church") {
    const recipe = fallbackCathedral(seed,"Dom","plains");
    return finishExpert(generateCathedral(input.church ?? { ...recipe, style: "gothic", buttresses: true, spire: true,
      transept: true, naveWidth: input.width ?? 11, towerHeight: input.height ?? 45, length: input.length ?? 35
    },0,{ stainedGlass: true }));
  }
  if (kind === "park" || kind === "road" || kind === "plaza") {
    return finishExpert(generateStreet(input.street ?? { schemaVersion: 1, seed, name: kind, kind: kind === "road" ? "main" : kind,
      links: kind === "road" ? ["n","s"] : ["n","s","e","w"], gates: [], wood: "spruce", stone: "stone_bricks",
      ground: encodeGround(() => 0) }));
  }
  const r = Math.floor(w/2), start = -Math.floor(d/2);
  if (kind === "bridge") {
    const n = range(input.span ?? d,5,512,"span"), z0 = -Math.floor(n/2), end = z0+n-1;
    if (w % 2 === 0) throw new RangeError("Bridge width must be odd");
    const { bed, supportFloors } = input;
    if (bed ? bed.length !== n && bed.length !== n*w : supportFloors?.length !== 2) throw new RangeError("Bridge requires surveyed support floors");
    for (const floor of bed ?? supportFloors!) range(floor,-384,0,"support floor");
    const floor = (x: number, k: number) => bed ? bed[bed.length === n ? k : k*w+x+r] : supportFloors![k ? 1 : 0];
    const bays = bed && input.style !== "suspension" ? Math.ceil(n / 15) : 1;
    const piers = Array.from({ length: bays+1 }, (_, k) => Math.round(k*(n-1)/bays));
    for (let k = 0; k < n; k++) {
      const z = z0+k;
      b.line([-r,0,z],[r,0,z],p.foundation);
      for (const x of [-r,r]) {
        b.set([x,1,z],"minecraft:stone_brick_wall");
        if (k % 7 === 0 && input.style !== "suspension") b.set([x,2,z],p.light);
      }
      if (!piers.includes(k)) continue;
      for (let x = -r; x <= r; x++) {
        const y = floor(x,k);
        b.line([x,y,z],[x,0,z],Math.abs(x) === r ? "minecraft:polished_andesite" : p.foundation);
      }
    }
    for (const x of [-r,r]) {
      if (input.style === "suspension" || input.style === "skyway") {
        const tower = Math.min(h,Math.max(4,Math.ceil(n/5)));
        for (const z of [z0,end]) b.line([x,1,z],[x,tower,z],p.foundation).set([x,tower+1,z],p.light);
        const cord = catenary([x,tower,z0],[x,tower,end],tower-3,n-1);
        b.spline(cord,"minecraft:chain[axis=z]");
        for (let k = 2; k < n-1; k += 3) b.line([x,2,z0+k],[x,Math.round(cord[k][1]),z0+k],"minecraft:chain[axis=y]");
      } else {
        for (let i = 1; i < piers.length; i++) {
          const left = piers[i-1], right = piers[i], rise = Math.min(Math.ceil((right-left)/3),-floor(x,left),-floor(x,right));
          const arch = quadraticBezier([x,-rise,z0+left],[x,rise-1,z0+(left+right)/2],[x,-rise,z0+right],right-left);
          b.spline(arch,p.foundation);
          for (let k = 1; k < right-left; k++) {
            b.line([x,Math.round(arch[k][1]),z0+left+k],[x,0,z0+left+k],p.foundation);
          }
        }
      }
    }
    return b.finish(true);
  }
  if (kind === "ship" || kind === "boat" || kind === "balloon" || kind === "aircraft" || kind === "airship" || kind === "spaceship") {
    buildCraft(b,input,w,d,h,p);
    return b.finish();
  }
  if (kind === "tunnel" || kind === "mine" || kind === "cavern") {
    const depth = range(input.entranceDepth ?? (kind === "mine" ? 6 : 0),0,Math.floor((d-5)/2),"entrance depth");
    const spring = Math.max(3,Math.floor(h*.45));
    for (let z = start; z < start+d; z++) {
      const portal = z === start || z === start+d-1;
      const rib = portal || (z-start)%5 === 0;
      const level = Math.max(-depth,start-z,z-(start+d-1));
      const onRamp = level > -depth;
      for (let x = -r; x <= r; x++) {
        const crown = spring + Math.round((h-spring)*Math.sqrt(1-(x/r)**2));
        const pillar = Math.abs(x) === r || rib && Math.abs(x) === r-1;
        const roof = crown - Number(rib && !pillar);
        const lip = x === 0 ? roof : Math.min(roof,spring + Math.round((h-spring)*Math.sqrt(Math.max(0,1-((Math.abs(x)+1)/r)**2))));
        const side = kind === "mine" && rib ? p.detail : p.foundation;
        b.set([x,level,z], x === 0 && kind === "mine" ? p.wall : p.foundation);
        if (onRamp) b.set([x,level-1,z],p.foundation);
        for (let y = 1; y <= crown; y++) {
          const point = [x,level+y,z] as const;
          if (pillar || y >= Math.max(3,lip-Number(onRamp))) b.set(point,side);
          else b.carve(point);
        }
        if (rib && Math.abs(x) === r-1) b.set([x,level+2,z],"minecraft:sea_lantern");
        if (kind === "cavern" && rib && Math.abs(x) === Math.floor(r*.6)) {
          b.line([x,level+1,z],[x,level+roof,z],"minecraft:polished_andesite");
          b.set([x,level+3,z],"minecraft:sea_lantern");
        }
        if (onRamp && !pillar && !x) b.set([x,level,z],facingRamp(z < 0));
        if (kind === "mine" && !onRamp && !x) b.set([x,level+1,z],"minecraft:rail[shape=north_south]");
      }
    }
    return b.finish();
  }
  const heights = input.terrain;
  if (heights && (heights.length !== w*d || !heights.every(v => Number.isInteger(v) && Math.abs(v) <= 384))) {
    throw new RangeError("Terrain requires a complete surveyed elevation grid");
  }
  if (input.shore && (kind !== "riverbank" || input.shore.length !== w*d ||
      !input.shore.every(value => Number.isFinite(value) && value >= 0))) {
    throw new RangeError("Riverbank requires a complete shoreline profile");
  }
  if (kind === "tree" || kind === "forest") {
    const g = new Grid();
    if (kind === "tree") {
      plantTree(g,input.tree ?? "oak",0,-1,0,seed, Math.max(0,Math.round(h/3)-2));
      pruneFloating(g);
    } else {
      const trees: TreeKind[] = ["spruce","oak","birch","cherry","dark_oak"];
      for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
        const y = heights?.[z*w+x] ?? 0;
        const density = warpedNoise(seed,x,z,9);
        if (x%5 === 2 && z%5 === 2 && density > .33) {
          plantTree(g,input.tree ?? trees[Math.floor(hash(seed,x,z)*trees.length)],x,y,z,seed,
            Math.floor(density*4),(u,v) => u >= 0 && u < w && v >= 0 && v < d);
        } else if (hash(seed,z,x) < .18) g.fill(x,y+1,z, density > .58 ? "fern" : "short_grass");
      }
      pruneFloating(g,({x,y,z}) => y === (heights?.[z*w+x] ?? 0)+1);
    }
    return finishExpert(finalize(g,0,w,d));
  }
  if (kind === "ruin") {
    b.box([-r,0,start],[r,0,start+d-1],p.foundation);
    for (const z of [start,start+d-1]) for (const x of [-r,r]) b.line([x,0,z],[x,h,z],p.foundation);
    for (let y = 1; y <= h; y++) {
      for (const x of [-r,r]) b.line([x,y,start],[x,y,start+d-1],p.foundation);
      for (const z of [start,start+d-1]) for (let x = 2; x <= r; x++) {
        for (const side of [-x,x]) b.set([side,y,z],p.foundation);
      }
    }
    return weather(b.finish(),seed,.56);
  }
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
    const ground = heights?.[z*w+x] ?? 0, noise = warpedNoise(seed,x,z,Math.max(3,w/5));
    const shore = input.shore?.[z*w+x];
    if (shore !== undefined && (shore === 0 || shore > 6)) continue;
    const u = Math.abs(2*x/(w-1)-1), v = Math.abs(2*z/(d-1)-1);
    if (kind === "farm") {
      const margin = x === 0 || x === w-1 || z === 0 || z === d-1;
      const furrow = x%5 === 0 || z === Math.floor(d/2);
      if (margin || furrow) {
        b.set([x,ground,z],margin ? "minecraft:grass_block" : "minecraft:dirt_path");
        if (margin && z === 0 && x > 0 && x%6 === 1) b.set([x,ground+1,z],"minecraft:hay_block[axis=x]");
      } else {
        const crop = ["wheat","carrots","potatoes"][Math.floor(x/5)%3];
        b.set([x,ground,z],"minecraft:farmland[moisture=7]");
        b.set([x,ground+1,z],`minecraft:${crop}[age=${Math.min(7,4+Math.round(noise*4))}]`);
      }
      continue;
    }
    const edge = Math.max(0,Math.min(1,(1-Math.max(u,v))/.42));
    const blend = edge*edge*(3-2*edge);
    const peak = Math.max(0,1-Math.hypot(u,v) + (noise-.5)*.36*edge);
    const bank = shore === undefined ? (x/(w-1) - .5) * h + (noise-.5)*3 :
      (input.waterlineY ?? 0) + Math.max(0,(shore-1)*.6 + (noise-.5)*1.5);
    const weight = shore === undefined ? blend : blend*(1-(shore-1)/5);
    const target = Math.round(kind === "mountain" ? ground+h*peak**1.45
      : ground*(1-weight) + weight*(kind === "grader" ? 0 : bank));
    for (let y = ground; y > target; y--) b.carve([x,y,z]);
    for (let y = ground; y < target; y++) b.set([x,y,z],target-y > 3 ? "minecraft:stone" : "minecraft:dirt");
    const surface = kind === "mountain" && peak > .52 ? (noise > .56 ? "andesite" : "stone")
      : kind === "riverbank" && (shore !== undefined ? shore <= 2 : bank < 1) ? (noise > .5 ? "sand" : "gravel") : "grass_block";
    b.set([x,target,z],`minecraft:${surface}`);
  }
  return b.finish();
}

const facingRamp = (north: boolean) => `minecraft:stone_brick_stairs[facing=${north ? "north" : "south"},half=bottom]`;

/** Erode the source mask, then prune detached debris and regrow moss on exposed ledges. */
export function weather(plan: VoxelPlan, seed: number, decay: number) {
  if (!Number.isFinite(decay) || decay <= 0 || decay >= 1) throw new RangeError("Invalid decay");
  const g = new Grid();
  for (const { position: [x,y,z], state } of plan.blocks) {
    if (state === "minecraft:air" || /door|glass|ladder|lantern|banner|sign|torch/.test(state)) continue;
    const wear = warpedNoise(seed,x,z,5);
    if (y > 0 && y / plan.dimensions.y + decay*wear*1.7 > 1) continue;
    const [material, raw] = state.slice(10).split("[");
    const props = Object.fromEntries(raw ? raw.slice(0,-1).split(",").map(kv => kv.split("=")) : []);
    const name = material === "stone_bricks" && wear > .35 ? (wear > .55 ? "mossy_stone_bricks" : "cracked_stone_bricks") : material;
    g.set(x,y,z,name,props);
  }
  pruneFloating(g);
  for (const { x,y,z,name } of [...g.cells.values()]) {
    if (!/bricks|stone|planks/.test(name) || g.get(x,y+1,z) || hash(seed,x,y,z) > decay) continue;
    if (hash(seed,z,y,x) < .2) g.set(x,y+1,z,"oak_leaves",{ persistent: "true" });
    else g.set(x,y+1,z,"moss_carpet");
  }
  const out = new VoxelBuilder(plan.id,"ruin");
  for (const { position, state } of finalize(g,0,0,0).blocks) out.set(position,state);
  return out.finish();
}
