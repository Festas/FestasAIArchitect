import { z } from "zod";

/**
 * DesignScript: a compact architectural language the model writes as JSON. This module holds the strict schema and
 * the material catalogue; `design-compile.ts` turns a script into voxels and `design.ts` is the public entry point.
 */

export const WOODS = ["oak", "spruce", "dark_oak", "birch", "cherry", "mangrove", "acacia", "jungle", "pale_oak"] as const;
export type WoodKey = typeof WOODS[number];

/** A masonry family: full block plus matching stairs, slab and wall, and weathered variants mixed in by noise. */
export interface Family { full: string; stairs: string; slab: string; wall: string; weather: string[]; alt?: string }
const fam = (full: string, stem: string, wall: string, weather: string[] = [], alt?: string): Family =>
  ({ full, stairs: `${stem}_stairs`, slab: `${stem}_slab`, wall, weather, alt });

export const STONE_FAMILIES: Record<string, Family> = {
  stone_brick: fam("stone_bricks", "stone_brick", "stone_brick_wall", ["mossy_stone_bricks", "cracked_stone_bricks"], "mossy_stone_brick"),
  mossy_stone_brick: fam("mossy_stone_bricks", "mossy_stone_brick", "mossy_stone_brick_wall", ["stone_bricks"], "stone_brick"),
  cobblestone: fam("cobblestone", "cobblestone", "cobblestone_wall", ["mossy_cobblestone"], "mossy_cobblestone"),
  mossy_cobblestone: fam("mossy_cobblestone", "mossy_cobblestone", "mossy_cobblestone_wall", ["cobblestone"], "cobblestone"),
  brick: fam("bricks", "brick", "brick_wall", ["mud_bricks"], "mud_brick"),
  mud_brick: fam("mud_bricks", "mud_brick", "mud_brick_wall", ["packed_mud"], "brick"),
  deepslate_brick: fam("deepslate_bricks", "deepslate_brick", "deepslate_brick_wall", ["deepslate_tiles", "cobbled_deepslate"], "deepslate_tile"),
  deepslate_tile: fam("deepslate_tiles", "deepslate_tile", "deepslate_tile_wall", ["deepslate_bricks"], "cobbled_deepslate"),
  cobbled_deepslate: fam("cobbled_deepslate", "cobbled_deepslate", "cobbled_deepslate_wall", ["deepslate_tiles"], "deepslate_tile"),
  polished_deepslate: fam("polished_deepslate", "polished_deepslate", "polished_deepslate_wall", ["deepslate_bricks"], "deepslate_brick"),
  tuff_brick: fam("tuff_bricks", "tuff_brick", "tuff_brick_wall", ["polished_tuff", "tuff"], "polished_tuff"),
  polished_tuff: fam("polished_tuff", "polished_tuff", "polished_tuff_wall", ["tuff_bricks"], "tuff_brick"),
  sandstone: fam("sandstone", "sandstone", "sandstone_wall", ["smooth_sandstone"], "smooth_sandstone"),
  smooth_sandstone: fam("smooth_sandstone", "smooth_sandstone", "sandstone_wall", ["sandstone"], "sandstone"),
  red_sandstone: fam("red_sandstone", "red_sandstone", "red_sandstone_wall", ["granite"]),
  andesite: fam("andesite", "andesite", "andesite_wall", ["cobblestone", "stone"], "polished_andesite"),
  polished_andesite: fam("polished_andesite", "polished_andesite", "andesite_wall", ["andesite"], "andesite"),
  diorite: fam("diorite", "diorite", "diorite_wall", ["polished_diorite"]),
  polished_diorite: fam("polished_diorite", "polished_diorite", "diorite_wall", ["diorite", "calcite"]),
  granite: fam("granite", "granite", "granite_wall", ["polished_granite"]),
  polished_granite: fam("polished_granite", "polished_granite", "granite_wall", ["granite"]),
  quartz: fam("quartz_block", "quartz", "diorite_wall", ["smooth_quartz", "calcite"], "smooth_quartz"),
  smooth_quartz: fam("smooth_quartz", "smooth_quartz", "diorite_wall", ["quartz_block", "calcite"], "quartz"),
  stone: fam("stone", "stone", "cobblestone_wall", ["andesite", "cobblestone"], "cobblestone")
};
const WOOD_ALT: Record<WoodKey, WoodKey> = {
  oak: "birch", spruce: "dark_oak", dark_oak: "spruce", birch: "oak", cherry: "birch", mangrove: "dark_oak",
  acacia: "jungle", jungle: "acacia", pale_oak: "birch"
};
/** Roof / trim families: masonry plus every wood (planks, stairs, slab, fence as "wall"). */
export const ROOF_FAMILIES: Record<string, Family> = {
  ...Object.fromEntries(WOODS.map(w => [w, fam(`${w}_planks`, w, `${w}_fence`, [], WOOD_ALT[w])])),
  ...STONE_FAMILIES
};
export interface WoodFamily { key: WoodKey; log: string; stripped: string; planks: string; stairs: string; slab: string; fence: string;
  gate: string; door: string; trapdoor: string }
export const woodFamily = (w: WoodKey): WoodFamily => ({ key: w, log: `${w}_log`, stripped: `stripped_${w}_log`, planks: `${w}_planks`,
  stairs: `${w}_stairs`, slab: `${w}_slab`, fence: `${w}_fence`, gate: `${w}_fence_gate`, door: `${w}_door`, trapdoor: `${w}_trapdoor` });

const PANES = ["glass_pane", "white_stained_glass_pane", "light_gray_stained_glass_pane", "brown_stained_glass_pane",
  "light_blue_stained_glass_pane", "yellow_stained_glass_pane", "orange_stained_glass_pane", "red_stained_glass_pane",
  "blue_stained_glass_pane", "purple_stained_glass_pane"] as const;
const PLANKS = WOODS.map(w => `${w}_planks`);
const WALL_BLOCKS = [
  "white_terracotta", "terracotta", "light_gray_terracotta", "orange_terracotta", "red_terracotta", "brown_terracotta",
  "calcite", "packed_mud", "mud_bricks", "bricks", "white_concrete", "light_gray_concrete", "stone_bricks", "mossy_stone_bricks",
  "cracked_stone_bricks", "cobblestone", "mossy_cobblestone", "stone", "andesite", "polished_andesite", "diorite", "polished_diorite",
  "granite", "polished_granite", "tuff", "tuff_bricks", "polished_tuff", "deepslate_bricks", "deepslate_tiles", "cobbled_deepslate",
  "polished_deepslate", "sandstone", "smooth_sandstone", "red_sandstone", "quartz_block", "smooth_quartz", "smooth_stone",
  "dripstone_block", ...PLANKS
] as const;

/** Allowed values per palette slot (all blocks on the bridge allowlist). */
export const DESIGN_PALETTE_CHOICES = {
  wall: WALL_BLOCKS,
  accent: Object.keys(STONE_FAMILIES),
  frame: WOODS,
  base: Object.keys(STONE_FAMILIES),
  roof: Object.keys(ROOF_FAMILIES),
  roofTrim: Object.keys(ROOF_FAMILIES),
  window: PANES,
  floor: [...PLANKS, "polished_andesite", "smooth_stone", "stone_bricks", "polished_tuff", "bricks", "polished_deepslate",
    "polished_diorite", "polished_granite", "smooth_sandstone", "mud_bricks", "deepslate_tiles", "tuff_bricks", "smooth_quartz"],
  path: ["dirt_path", "gravel", "cobblestone", "mossy_cobblestone", "stone_bricks", "polished_andesite", "coarse_dirt", "packed_mud",
    "mud_bricks", "sandstone", "smooth_sandstone", "bricks", "tuff_bricks", "deepslate_tiles", "cobbled_deepslate", "polished_tuff", "andesite"],
  detail: ["chiseled_stone_bricks", "polished_granite", "red_terracotta", "orange_terracotta", "light_gray_terracotta", "white_terracotta",
    "quartz_block", "smooth_quartz", "smooth_stone", "calcite", "polished_diorite", "polished_andesite", "dripstone_block", "bricks",
    "red_sandstone", "polished_deepslate", "mud_bricks", "terracotta", "brown_terracotta"]
} as const satisfies Record<string, readonly string[]>;
export type PaletteSlot = keyof typeof DESIGN_PALETTE_CHOICES;

export const FLOWER_BLOCKS = ["poppy", "dandelion", "cornflower", "oxeye_daisy", "azure_bluet", "allium", "lily_of_the_valley",
  "red_tulip", "white_tulip", "orange_tulip", "pink_tulip", "blue_orchid"];
const TREE_BLOCKS = ["oak", "birch", "cherry", "spruce", "dark_oak"].flatMap(w => [`${w}_log`, `${w}_leaves`]);
const INTERIOR = ["red_carpet", "brown_carpet", "green_carpet", "white_carpet", "potted_fern", "potted_red_tulip", "potted_cornflower",
  "potted_azure_bluet", "potted_oxeye_daisy", "crafting_table", "smithing_table", "anvil", "grindstone", "stonecutter", "loom",
  "fletching_table", "cartography_table", "bookshelf", "white_wool", "red_wool", "hay_block", "lantern", "soul_lantern", "chain",
  "ladder", "flower_pot", "candle", "cauldron", "smooth_stone", "iron_bars", "red_wall_banner", "white_wall_banner", "red_banner",
  "white_banner"];
const GROUND = ["grass_block", "dirt", "coarse_dirt", "podzol", "rooted_dirt", "moss_block", "moss_carpet", "gravel", "dirt_path", "sand",
  "short_grass", "fern", "large_fern", "azalea_leaves", "flowering_azalea_leaves", "pink_petals", "pumpkin", "melon", "smooth_stone_slab"];

/** Every base block the design compiler may emit (namespaced). */
export const DESIGN_MATERIALS: readonly string[] = [...new Set([
  ...Object.values(ROOF_FAMILIES).flatMap(f => [f.full, f.stairs, f.slab, f.wall, ...f.weather]),
  ...WOODS.flatMap(w => Object.values(woodFamily(w)).filter(v => v !== w)),
  ...Object.values(STONE_FAMILIES).flatMap(f => [f.full, f.stairs, f.slab, f.wall, ...f.weather]),
  ...WALL_BLOCKS, ...PANES, ...DESIGN_PALETTE_CHOICES.floor, ...DESIGN_PALETTE_CHOICES.path, ...DESIGN_PALETTE_CHOICES.detail, ...FLOWER_BLOCKS, ...TREE_BLOCKS, ...INTERIOR, ...GROUND
])].map(n => `minecraft:${n}`).sort();

export const ROOF_TYPES = ["gable", "hip", "half_hip", "gambrel", "mansard", "cone", "spire", "dome", "flat_parapet", "crenellated",
  "lean_to"] as const;
export const WALL_STYLES = ["plain", "timber_frame", "half_timber", "banded", "buttressed", "rusticated", "open", "arcade"] as const;
export const WINDOWS = ["none", "slit", "small", "tall", "arched", "round", "double", "lancet"] as const;
export const DOORS = ["none", "single", "double", "arched", "portal"] as const;
export const FEATURES = ["tower", "buttresses", "dormer", "chimney", "oriel", "loggia", "porch", "stair", "balcony", "bridge", "wall",
  "colonnade", "statue", "fountain", "well", "lanterns", "benches", "trees", "hedge", "flowerbed", "path", "terrace", "steps",
  "market_stall", "banners", "clock", "pergola", "motif"] as const;
export const ROOMS = ["kitchen", "dining", "bedroom", "library", "living", "workshop", "storage", "tavern", "bar", "armory", "hall",
  "chapel", "shop", "empty"] as const;
export const KINDS = ["oak", "birch", "cherry", "spruce", "dark_oak", "azalea", "plain", "crenellated", "covered", "open"] as const;

const id = z.string().regex(/^[a-z][a-z0-9_]{0,15}$/);
const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[\p{L}\p{M}\p{N} ,.'’():-]+$/u);
const int = (min: number, max: number) => z.int().min(min).max(max);
const choice = <S extends PaletteSlot>(slot: S) => z.enum(DESIGN_PALETTE_CHOICES[slot] as unknown as [string, ...string[]]);
const xz = z.tuple([int(0, 58), int(0, 58)]);
const side = z.enum(["n", "e", "s", "w"]);

const SideSchema = z.strictObject({
  rhythm: int(2, 6).optional(), window: z.enum(WINDOWS).optional(), shutters: z.boolean().optional(), sills: z.boolean().optional(),
  lintel: z.boolean().optional(), balconies: int(0, 4).optional(), door: z.enum(DOORS).optional()
});
export const VolumeSchema = z.strictObject({
  id, x: int(0, 58), z: int(0, 58), w: int(3, 59), d: int(3, 59),
  shape: z.enum(["rect", "round", "octagon"]).optional(),
  floors: int(1, 6), floorHeight: int(3, 6).optional(),
  on: id.optional(), elevation: int(0, 8).optional(),
  walls: z.strictObject({ style: z.enum(WALL_STYLES), jetty: int(0, 1).optional() }).optional(),
  roof: z.strictObject({
    type: z.enum(ROOF_TYPES), pitch: z.enum(["low", "mid", "steep"]).optional(), ridge: z.enum(["x", "z"]).optional(),
    overhang: int(0, 2).optional(), eaves: z.boolean().optional()
  }).optional(),
  openings: z.strictObject({ all: SideSchema.optional(), n: SideSchema.optional(), e: SideSchema.optional(), s: SideSchema.optional(),
    w: SideSchema.optional() }).optional()
});
export const FeatureSchema = z.strictObject({
  type: z.enum(FEATURES), volume: id.optional(), target: id.optional(), side: side.optional(),
  corner: z.enum(["ne", "nw", "se", "sw"]).optional(), offset: int(-29, 29).optional(), floor: int(0, 5).optional(),
  at: xz.optional(), to: xz.optional(), size: int(1, 11).optional(), height: int(1, 24).optional(), count: int(1, 12).optional(),
  spacing: int(1, 12).optional(), kind: z.enum(KINDS).optional(), name: id.optional(),
  shape: z.enum(["rect", "round", "octagon"]).optional(), roof: z.enum(ROOF_TYPES).optional(), floors: int(1, 6).optional()
});
export const MotifSchema = z.strictObject({
  name: id, size: z.tuple([int(1, 7), int(1, 7), int(1, 7)]),
  blocks: z.array(z.tuple([int(0, 6), int(0, 6), int(0, 6), z.string().max(96).regex(/^[$a-z0-9_:[\]=,]+$/)])).min(1).max(80)
});
export const DesignScriptSchema = z.strictObject({
  schemaVersion: z.literal(1),
  name: text(48),
  footprint: z.enum(["plot", "grand"]),
  site: z.tuple([int(9, 59), int(9, 59)]).optional(),
  purpose: text(40).optional(),
  seed: int(0, 2_147_483_647),
  palette: z.strictObject({
    wall: choice("wall"), accent: choice("accent"), frame: choice("frame"), base: choice("base"), roof: choice("roof"),
    roofTrim: choice("roofTrim"), window: choice("window"), floor: choice("floor"), path: choice("path"), detail: choice("detail"),
    stained: choice("window").optional(), banner: z.enum(["red", "white"]).optional(), light: z.enum(["lantern", "soul_lantern"]).optional(),
    mix: z.array(z.strictObject({ block: choice("wall"), weight: int(1, 10) })).max(3).optional()
  }),
  volumes: z.array(VolumeSchema).min(1).max(10),
  features: z.array(FeatureSchema).max(24).optional(),
  motifs: z.array(MotifSchema).max(6).optional(),
  interior: z.array(z.strictObject({ volume: id, floor: int(0, 5), room: z.enum(ROOMS) })).max(40).optional(),
  grounds: z.strictObject({
    surface: z.enum(["natural", "grass", "garden", "paved", "gravel", "sand"]).optional(),
    border: z.enum(["none", "fence", "hedge", "wall"]).optional(), flowers: int(0, 3).optional(), trees: int(0, 8).optional()
  }).optional()
});
export type DesignScript = z.infer<typeof DesignScriptSchema>;
export type DesignVolume = z.infer<typeof VolumeSchema>;
export type DesignFeature = z.infer<typeof FeatureSchema>;
export type DesignSide = z.infer<typeof SideSchema>;
