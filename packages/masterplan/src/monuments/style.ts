import { FAMILIES, ROOFS, TIMBERS, mixAt, pane, type Color, type Fam, type Mix, type StyleKit } from "../materials.js";
import { hash } from "../rng.js";
import { valueNoise } from "../noise.js";
import { log, slab as slabState, stair as stairState, type Facing } from "../prims.js";

let famIndex: Map<string, Fam> | undefined;
/** Family (stairs, slab, wall) of a full block, if the catalogue has one. */
export function famOfFull(full: string): Fam | undefined {
  if (!famIndex) {
    famIndex = new Map();
    for (const f of [...Object.values(FAMILIES), ...Object.values(ROOFS)]) if (!famIndex.has(f.full)) famIndex.set(f.full, f);
  }
  return famIndex.get(full);
}

const STONE_LIKE = /(stone|brick|quartz|sandstone|deepslate|blackstone|andesite|diorite|granite|prismarine|tuff|calcite|mud|concrete|copper|purpur|cobble)/;
const WOODY_KITS = /^(nordic|bamboo_grove|timber_town)$/;

export interface Style {
  readonly kit: StyleKit;
  readonly seed: number;
  /** Deterministic noise in [0,1) for a block; low-frequency drift plus per-block grain. */
  n(x: number, y: number, z: number): number;
  /** Plaster or facing walls of the kit. */
  wall(x: number, y: number, z: number): string;
  /** Masonry: kit trim and base blended with the stone-like wall blocks. */
  stone(x: number, y: number, z: number): string;
  /** Foundation and plinth rubble. */
  rubble(x: number, y: number, z: number): string;
  body: Fam;
  trim: Fam;
  base: Fam;
  roof: Fam;
  roofAlt: Fam;
  accent: string;
  glass: string;
  glow: string;
  lamp: "lantern" | "soul_lantern";
  color: Color;
  /** Colour accents for stained glass and cloth. */
  palette: Color[];
  /** Column shaft state for a vertical pillar. */
  shaft: string;
  /** Heavy dark block for doorways, joints and shadows. */
  dark: string;
  floor(x: number, y: number, z: number): string;
  timberLog(axis?: "x" | "y" | "z"): string;
  timberPlanks: string;
  paneOf(c: Color): string;
  stairs(f: Fam, rise: Facing, half?: "bottom" | "top"): string;
  slab(f: Fam, type?: "bottom" | "top" | "double"): string;
}

export function makeStyle(kit: StyleKit, seed: number): Style {
  const wallMix: Mix[] = kit.walls;
  const stoneWalls = wallMix.filter(m => STONE_LIKE.test(m.block) && !/terracotta/.test(m.block));
  const masonry: Mix[] = [{ block: kit.trim.full, w: 5 }, { block: kit.base.full, w: 2 }, ...stoneWalls];
  const heaviest = [...stoneWalls].sort((a, b) => b.w - a.w).find(m => famOfFull(m.block));
  const body = (heaviest && famOfFull(heaviest.block)) || kit.trim;
  const rubbleMix: Mix[] = [{ block: kit.base.full, w: 4 }, { block: kit.trim.full, w: 1 }, { block: "cobblestone", w: 1 }];
  const roof = kit.roofs[Math.floor(hash(seed, 11) * kit.roofs.length)]!;
  const roofAlt = kit.roofs[(kit.roofs.indexOf(roof) + 1) % kit.roofs.length]!;
  const id = kit.id;
  const glow = /prismarine|pale|royal/.test(id) ? "sea_lantern" : /jungle|dark_fortress|bamboo|nordic|timber/.test(id) ? "shroomlight" : "glowstone";
  const dark = /dark|dwarven|gothic/.test(id) ? "polished_blackstone" : "deepslate_bricks";
  const n = (x: number, y: number, z: number) => 0.55 * hash(seed, x, y, z) + 0.45 * valueNoise(seed + 5, x + y * 1.7, z + y * 0.9, 4);
  const quartz = /quartz/.test(kit.trim.full);
  const shaft = quartz ? "minecraft:quartz_pillar[axis=y]" : WOODY_KITS.test(id) && id !== "timber_town" ? log(kit.timber.stripped) : `minecraft:${kit.trim.full}`;
  const palette = [kit.awning[0] ?? "red", kit.awning[1] ?? "blue", kit.awning[2] ?? "yellow"] as Color[];
  return {
    kit, seed, n, body, trim: kit.trim, base: kit.base, roof, roofAlt, accent: kit.detail, glass: kit.glass, glow, lamp: kit.lamp,
    color: palette[0]!, palette, shaft, dark,
    wall: (x, y, z) => mixAt(wallMix, n(x, y, z)),
    stone: (x, y, z) => mixAt(masonry, n(x, y, z)),
    rubble: (x, y, z) => mixAt(rubbleMix, n(x, y, z)),
    floor: (x, y, z) => mixAt(kit.road.temple, n(x, y, z)),
    timberLog: (axis = "y") => log(kit.timber.log, axis),
    timberPlanks: kit.timber.planks,
    paneOf: c => pane(c),
    stairs: (f, rise, half = "bottom") => stairState(f.stairs, rise, half),
    slab: (f, type = "bottom") => slabState(f.slab, type)
  };
}

export { TIMBERS };
