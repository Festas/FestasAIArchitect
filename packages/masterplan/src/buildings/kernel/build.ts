import type { BuildingEl } from "../../plan.js";
import type { CompileCtx } from "../../ctx.js";
import { type Color, COLORS, type Fam, type Mix, type StyleKit, type Timber, TIMBERS, ROOFS, FAMILIES } from "../../materials.js";
import { Rng, hash, seedOf } from "../../rng.js";
import type { BuildingSpec, Volume } from "../schema.js";
import type { Facing } from "../../prims.js";
import { BlockBuf } from "./buf.js";
import { type Grid, Part } from "./model.js";

export interface DoorPlan {
  p: Part;
  /** Cells of the opening along the wall (1 for single, 2 for double, 3 for a portal). */
  cells: [number, number][];
  f: Facing;
  style: "single" | "double" | "arched" | "portal";
}
export interface WinCell { x: number; y: number; z: number; f: Facing; p: Part; style: Volume["windows"]; lo: number; hi: number }

/** Materials of one volume, resolved once from the kit, the palette hints and the seed. */
export interface PartPal {
  wall: Mix[];
  upper: Mix[];
  base: Fam;
  trim: Fam;
  timber: Timber;
  roof: Fam;
  eave: Fam;
  floor: string;
  glass: string;
  lamp: "lantern" | "soul_lantern";
  tint: Color;
  quoins: boolean;
  dark: boolean;
  /** Seed for positional texture noise. */
  noise: number;
}

export const NO_ROOF = -32768;
export const SAFE_WET = new Set(["stone_bricks", "polished_andesite", "spruce_planks", "dark_oak_planks", "spruce_log", "cobblestone", "sandstone"]);

export interface Build {
  el: BuildingEl;
  spec: BuildingSpec;
  ctx: CompileCtx;
  kit: StyleKit;
  buf: BlockBuf;
  grid: Grid;
  parts: Part[];
  pals: PartPal[];
  pad: number;
  /** Plan index of this building, used to tell its columns from a neighbour's. */
  self: number;
  /** Highest roof block per grid column. */
  roofTop: Int16Array;
  doors: DoorPlan[];
  windows: WinCell[];
  /** Columns kept free of windows and wall furniture (doors and their neighbours). */
  reserved: Set<number>;
  rng(label: string): Rng;
  ground(x: number, z: number): number;
  natural(x: number, z: number): number;
  wet(x: number, z: number): boolean;
  /** Whether the cell is part of any volume's body at row y. */
  occ(y: number, x: number, z: number): boolean;
  cell(x: number, z: number): number;
  inGrid(x: number, z: number): boolean;
  part(id: string | undefined): Part | undefined;
  /** Ground-floor footprint column of any volume. */
  footprint(x: number, z: number): boolean;
}

const DARK_KITS = new Set(["dark_fortress", "deep_dwarven", "gothic_stone", "prismarine_deep"]);

function pickGroup(kit: StyleKit, rng: Rng, hint: number | undefined): Mix[] {
  const all = [...kit.walls, ...kit.wallsAlt];
  const idx = hint !== undefined ? hint % all.length : -1;
  if (idx < 0) {
    const main = rng.weighted(kit.walls, m => m.w);
    return texture(kit.walls, main);
  }
  const main = all[idx]!, group = idx < kit.walls.length ? kit.walls : kit.wallsAlt;
  return texture(group, main);
}
function texture(group: readonly Mix[], main: Mix): Mix[] {
  const out: Mix[] = [{ block: main.block, w: 6 }];
  for (const m of group) if (m.block !== main.block && out.length < 3) out.push({ block: m.block, w: out.length === 1 ? 1.5 : 0.8 });
  return out;
}

export function paletteFor(spec: BuildingSpec, kit: StyleKit, v: Volume, index: number): PartPal {
  const rng = new Rng(spec.seed ^ seedOf(`pal${index === 0 ? "" : v.id}`));
  const hint = spec.palette;
  const wall = v.accent ? textureOf(kit.trim.full, kit.base.full) : pickGroup(kit, rng, hint?.wall);
  const upper = v.accent ? wall : hint?.upper !== undefined ? pickGroup(kit, rng, hint.upper) : wall;
  const timber = (hint?.timber && TIMBERS[hint.timber]) || kit.timber;
  const roofIdx = hint?.roof ?? Math.floor(new Rng(spec.seed ^ 0x51ed).next() * kit.roofs.length);
  const roof = kit.roofs[roofIdx % kit.roofs.length]!;
  const woody = /planks|_stem|_log|bamboo/.test(roof.full);
  const eave = woody ? (kit.trim.stairs === roof.stairs ? FAMILIES.cobblestone! : kit.trim) : ({ full: timber.planks, stairs: timber.stairs, slab: timber.slab });
  const tints = kit.awning, tint = (hint?.tint && (COLORS as readonly string[]).includes(hint.tint) ? hint.tint : tints[Math.floor(new Rng(spec.seed ^ 0x7777).next() * tints.length)]) as Color;
  return {
    wall, upper, base: kit.base, trim: kit.trim, timber, roof, eave, floor: kit.floor, glass: kit.glass, lamp: kit.lamp, tint,
    quoins: hash(spec.seed, 31) < 0.55, dark: DARK_KITS.has(kit.id), noise: (spec.seed ^ seedOf(v.id)) | 0
  };
}
const textureOf = (a: string, b: string): Mix[] => [{ block: a, w: 6 }, { block: b, w: 1 }];

export { ROOFS };
