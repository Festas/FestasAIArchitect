/**
 * Block families and style kits. Every name here must exist in Minecraft 1.21.4 and in the bridge allowlist
 * (`EXTRA_MATERIALS` lists what the allowlist needs beyond the design language's catalogue).
 */
import { DESIGN_MATERIALS, ROOF_FAMILIES, STONE_FAMILIES, WOODS, woodFamily } from "@festas/city-planner";
import type { Rng } from "./rng.js";

export interface Fam { full: string; stairs: string; slab: string; wall?: string; fence?: string }
export interface Mix { block: string; w: number }
export interface Timber { log: string; stripped: string; planks: string; stairs: string; slab: string; fence: string; gate: string; door: string; trapdoor: string }

const fam = (full: string, stem: string, wall?: string): Fam => ({ full, stairs: `${stem}_stairs`, slab: `${stem}_slab`, ...(wall ? { wall } : {}) });

export const COLORS = ["white", "light_gray", "gray", "black", "brown", "red", "orange", "yellow", "lime", "green", "cyan", "light_blue", "blue", "purple", "magenta", "pink"] as const;
export type Color = typeof COLORS[number];

/** Masonry and mineral families beyond the design language, keyed by short id. */
export const FAMILIES: Record<string, Fam> = {
  ...Object.fromEntries(Object.entries(STONE_FAMILIES).map(([k, f]) => [k, { full: f.full, stairs: f.stairs, slab: f.slab, wall: f.wall }])),
  blackstone: fam("blackstone", "blackstone", "blackstone_wall"),
  polished_blackstone: fam("polished_blackstone", "polished_blackstone", "polished_blackstone_wall"),
  blackstone_brick: fam("polished_blackstone_bricks", "polished_blackstone_brick", "polished_blackstone_brick_wall"),
  nether_brick: { ...fam("nether_bricks", "nether_brick", "nether_brick_wall"), fence: "nether_brick_fence" },
  red_nether_brick: fam("red_nether_bricks", "red_nether_brick", "red_nether_brick_wall"),
  end_brick: fam("end_stone_bricks", "end_stone_brick", "end_stone_brick_wall"),
  prismarine: fam("prismarine", "prismarine", "prismarine_wall"),
  prismarine_brick: fam("prismarine_bricks", "prismarine_brick"),
  dark_prismarine: fam("dark_prismarine", "dark_prismarine"),
  purpur: fam("purpur_block", "purpur"),
  cut_sandstone: { full: "cut_sandstone", stairs: "smooth_sandstone_stairs", slab: "cut_sandstone_slab" },
  cut_red_sandstone: { full: "cut_red_sandstone", stairs: "smooth_red_sandstone_stairs", slab: "cut_red_sandstone_slab" },
  smooth_red_sandstone: fam("smooth_red_sandstone", "smooth_red_sandstone"),
  copper: fam("waxed_cut_copper", "waxed_cut_copper"),
  copper_weathered: fam("waxed_weathered_cut_copper", "waxed_weathered_cut_copper"),
  copper_oxidized: fam("waxed_oxidized_cut_copper", "waxed_oxidized_cut_copper"),
  bamboo_mosaic: fam("bamboo_mosaic", "bamboo_mosaic")
};

const timber = (key: string, log: string, stripped: string, planks = `${key}_planks`): Timber => ({
  log, stripped, planks, stairs: `${key}_stairs`, slab: `${key}_slab`, fence: `${key}_fence`, gate: `${key}_fence_gate`,
  door: `${key}_door`, trapdoor: `${key}_trapdoor`
});
export const TIMBERS: Record<string, Timber> = {
  ...Object.fromEntries(WOODS.map(w => { const f = woodFamily(w); return [w, timber(w, f.log, f.stripped)]; })),
  bamboo: timber("bamboo", "bamboo_block", "stripped_bamboo_block"),
  crimson: timber("crimson", "crimson_stem", "stripped_crimson_stem"),
  warped: timber("warped", "warped_stem", "stripped_warped_stem")
};

/** Roof families: wooden and masonry ones from the design language plus the new ones. */
export const ROOFS: Record<string, Fam> = {
  ...Object.fromEntries(Object.entries(ROOF_FAMILIES).map(([k, f]) => [k, { full: f.full, stairs: f.stairs, slab: f.slab, wall: f.wall }])),
  ...Object.fromEntries(Object.entries(TIMBERS).filter(([k]) => !(WOODS as readonly string[]).includes(k)).map(([k, t]) => [k, { full: t.planks, stairs: t.stairs, slab: t.slab, fence: t.fence }])),
  ...FAMILIES
};

export const terracotta = (c: Color | "plain") => c === "plain" ? "terracotta" : `${c}_terracotta`;
export const concrete = (c: Color) => `${c}_concrete`;
export const wool = (c: Color) => `${c}_wool`;
export const carpet = (c: Color) => `${c}_carpet`;
export const pane = (c: Color | "clear") => c === "clear" ? "glass_pane" : `${c}_stained_glass_pane`;

const mix = (...items: [string, number][]): Mix[] => items.map(([block, w]) => ({ block, w }));
export function pickMix(rng: Rng, m: readonly Mix[]): string { return rng.weighted(m, i => i.w).block; }
/** Deterministic pick from a mix using a unit value (e.g. positional noise). */
export function mixAt(m: readonly Mix[], u: number): string {
  const total = m.reduce((s, i) => s + i.w, 0);
  let at = u * total;
  for (const i of m) { at -= i.w; if (at < 0) return i.block; }
  return m[m.length - 1]!.block;
}

export interface StyleKit {
  id: string;
  label: string;
  /** Free-form tags the planner matches against biome and mood (e.g. "arid", "forest", "sacred", "dark"). */
  tags: string[];
  walls: Mix[];
  wallsAlt: Mix[];
  base: Fam;
  trim: Fam;
  timber: Timber;
  roofs: Fam[];
  glass: string;
  floor: string;
  detail: string;
  road: { avenue: Mix[]; street: Mix[]; lane: Mix[]; plaza: Mix[]; court: Mix[]; temple: Mix[] };
  yard: Mix[];
  lamp: "lantern" | "soul_lantern";
  banner: "red" | "white";
  /** Market awnings and accent cloth. */
  awning: Color[];
  /** Plant species of the surrounding trees. */
  trees: string[];
}

const F = FAMILIES, R = ROOFS, T = TIMBERS;
const dirt = (): Mix[] => mix(["dirt_path", 5], ["coarse_dirt", 2], ["gravel", 1]);

export const KITS: Record<string, StyleKit> = {
  timber_town: {
    id: "timber_town", label: "Fachwerkstadt", tags: ["temperate", "forest", "plains", "market", "medieval"],
    walls: mix(["white_terracotta", 5], ["calcite", 2], ["light_gray_terracotta", 1]), wallsAlt: mix(["oak_planks", 3], ["spruce_planks", 1]),
    base: F.cobblestone!, trim: F.stone_brick!, timber: T.dark_oak!, roofs: [R.spruce!, R.dark_oak!, R.brick!, R.stone_brick!],
    glass: "glass_pane", floor: "oak_planks", detail: "stripped_dark_oak_log",
    road: { avenue: mix(["stone_bricks", 4], ["cobblestone", 3], ["mossy_cobblestone", 1]), street: mix(["cobblestone", 4], ["gravel", 2], ["mossy_cobblestone", 1]),
      lane: dirt(), plaza: mix(["stone_bricks", 4], ["polished_andesite", 2], ["cobblestone", 2]), court: mix(["cobblestone", 3], ["stone_bricks", 2]), temple: mix(["stone_bricks", 3], ["polished_andesite", 2]) },
    yard: mix(["grass_block", 6], ["coarse_dirt", 1], ["dirt_path", 1]), lamp: "lantern", banner: "red", awning: ["red", "white", "blue", "yellow"], trees: ["oak", "birch"]
  },
  gothic_stone: {
    id: "gothic_stone", label: "Gotische Steinstadt", tags: ["temperate", "hills", "sacred", "medieval", "castle"],
    walls: mix(["stone_bricks", 6], ["mossy_stone_bricks", 1], ["cracked_stone_bricks", 1]), wallsAlt: mix(["andesite", 2], ["polished_andesite", 1]),
    base: F.cobblestone!, trim: F.polished_andesite!, timber: T.spruce!, roofs: [R.deepslate_tile!, R.stone_brick!, R.spruce!],
    glass: "light_gray_stained_glass_pane", floor: "polished_andesite", detail: "chiseled_stone_bricks",
    road: { avenue: mix(["stone_bricks", 5], ["polished_andesite", 2], ["cobblestone", 1]), street: mix(["cobblestone", 4], ["stone_bricks", 2], ["gravel", 1]),
      lane: dirt(), plaza: mix(["polished_andesite", 3], ["stone_bricks", 3], ["smooth_stone", 1]), court: mix(["stone_bricks", 3], ["cobblestone", 2]), temple: mix(["polished_andesite", 3], ["smooth_stone", 2], ["stone_bricks", 2]) },
    yard: mix(["grass_block", 5], ["cobblestone", 1], ["gravel", 1]), lamp: "lantern", banner: "red", awning: ["red", "white", "gray"], trees: ["oak", "spruce"]
  },
  nordic: {
    id: "nordic", label: "Nordische Holzsiedlung", tags: ["cold", "forest", "taiga", "mountain", "medieval"],
    walls: mix(["spruce_planks", 4], ["dark_oak_planks", 2], ["stripped_spruce_log", 1]), wallsAlt: mix(["cobblestone", 2], ["stone_bricks", 1]),
    base: F.cobblestone!, trim: F.stone_brick!, timber: T.dark_oak!, roofs: [R.spruce!, R.dark_oak!],
    glass: "glass_pane", floor: "spruce_planks", detail: "dark_oak_log",
    road: { avenue: mix(["gravel", 3], ["cobblestone", 3], ["coarse_dirt", 1]), street: mix(["gravel", 3], ["coarse_dirt", 2], ["dirt_path", 2]),
      lane: dirt(), plaza: mix(["cobblestone", 3], ["stone_bricks", 2], ["gravel", 2]), court: mix(["cobblestone", 3], ["gravel", 2]), temple: mix(["stone_bricks", 3], ["cobblestone", 2]) },
    yard: mix(["grass_block", 4], ["podzol", 2], ["coarse_dirt", 1]), lamp: "lantern", banner: "white", awning: ["blue", "white", "red"], trees: ["spruce"]
  },
  sunlit_sandstone: {
    id: "sunlit_sandstone", label: "Sandsteinstadt", tags: ["arid", "desert", "market", "trade", "temple"],
    walls: mix(["smooth_sandstone", 4], ["sandstone", 3], ["cut_sandstone", 2]), wallsAlt: mix(["white_terracotta", 2], ["orange_terracotta", 1]),
    base: F.sandstone!, trim: F.cut_sandstone!, timber: T.acacia!, roofs: [R.smooth_sandstone!, R.sandstone!, R.acacia!],
    glass: "glass_pane", floor: "smooth_sandstone", detail: "chiseled_sandstone",
    road: { avenue: mix(["smooth_sandstone", 3], ["sandstone", 3], ["cut_sandstone", 1]), street: mix(["sandstone", 3], ["sand", 2], ["coarse_dirt", 1]),
      lane: mix(["sand", 3], ["coarse_dirt", 2], ["dirt_path", 1]), plaza: mix(["cut_sandstone", 3], ["smooth_sandstone", 3], ["terracotta", 1]), court: mix(["sandstone", 3], ["cut_sandstone", 2]), temple: mix(["cut_sandstone", 3], ["smooth_sandstone", 2], ["chiseled_sandstone", 1]) },
    yard: mix(["sand", 4], ["coarse_dirt", 2], ["dirt_path", 1]), lamp: "lantern", banner: "red", awning: ["orange", "red", "yellow", "white", "cyan"], trees: ["acacia"]
  },
  terracotta_mesa: {
    id: "terracotta_mesa", label: "Lehmziegelstadt", tags: ["arid", "badlands", "desert", "adobe"],
    walls: mix(["packed_mud", 4], ["mud_bricks", 3], ["orange_terracotta", 2], ["terracotta", 1]), wallsAlt: mix(["white_terracotta", 2], ["brown_terracotta", 1]),
    base: F.mud_brick!, trim: F.red_sandstone!, timber: T.jungle!, roofs: [R.mud_brick!, R.red_sandstone!, R.jungle!],
    glass: "glass_pane", floor: "packed_mud", detail: "chiseled_red_sandstone",
    road: { avenue: mix(["packed_mud", 3], ["mud_bricks", 2], ["coarse_dirt", 1]), street: mix(["coarse_dirt", 3], ["packed_mud", 2], ["red_sand", 1]),
      lane: mix(["coarse_dirt", 3], ["dirt_path", 2]), plaza: mix(["mud_bricks", 3], ["terracotta", 2], ["packed_mud", 1]), court: mix(["mud_bricks", 3], ["packed_mud", 2]), temple: mix(["red_sandstone", 3], ["cut_red_sandstone", 2]) },
    yard: mix(["red_sand", 3], ["coarse_dirt", 3], ["dirt_path", 1]), lamp: "lantern", banner: "red", awning: ["red", "orange", "yellow", "green"], trees: ["acacia"]
  },
  sakura_shrine: {
    id: "sakura_shrine", label: "Kirschblüten-Schreinstadt", tags: ["temperate", "forest", "sacred", "calm", "garden"],
    walls: mix(["white_terracotta", 4], ["calcite", 2], ["smooth_quartz", 1]), wallsAlt: mix(["cherry_planks", 2], ["stripped_cherry_log", 1]),
    base: F.stone_brick!, trim: F.polished_andesite!, timber: T.cherry!, roofs: [R.deepslate_tile!, R.cherry!, R.dark_oak!],
    glass: "white_stained_glass_pane", floor: "cherry_planks", detail: "stripped_dark_oak_log",
    road: { avenue: mix(["stone_bricks", 3], ["polished_andesite", 2], ["gravel", 1]), street: mix(["gravel", 3], ["stone_bricks", 2], ["coarse_dirt", 1]),
      lane: mix(["gravel", 3], ["dirt_path", 2], ["coarse_dirt", 1]), plaza: mix(["polished_andesite", 3], ["stone_bricks", 2], ["smooth_stone", 1]), court: mix(["gravel", 3], ["stone_bricks", 2]), temple: mix(["polished_andesite", 3], ["smooth_stone", 2]) },
    yard: mix(["grass_block", 4], ["moss_block", 2], ["gravel", 1]), lamp: "lantern", banner: "red", awning: ["red", "white", "pink"], trees: ["cherry"]
  },
  jungle_ruin: {
    id: "jungle_ruin", label: "Dschungelstadt", tags: ["jungle", "humid", "sacred", "ancient", "overgrown"],
    walls: mix(["mossy_stone_bricks", 4], ["stone_bricks", 3], ["cracked_stone_bricks", 2], ["moss_block", 1]), wallsAlt: mix(["jungle_planks", 2], ["mossy_cobblestone", 1]),
    base: F.mossy_cobblestone!, trim: F.mossy_stone_brick!, timber: T.jungle!, roofs: [R.jungle!, R.mossy_stone_brick!, R.mud_brick!],
    glass: "glass_pane", floor: "mossy_stone_bricks", detail: "chiseled_stone_bricks",
    road: { avenue: mix(["mossy_stone_bricks", 3], ["stone_bricks", 3], ["moss_block", 1]), street: mix(["mossy_cobblestone", 3], ["coarse_dirt", 2], ["moss_block", 1]),
      lane: mix(["dirt_path", 3], ["coarse_dirt", 2], ["moss_block", 1]), plaza: mix(["mossy_stone_bricks", 3], ["stone_bricks", 2], ["cracked_stone_bricks", 1]), court: mix(["mossy_cobblestone", 3], ["stone_bricks", 2]), temple: mix(["mossy_stone_bricks", 3], ["chiseled_stone_bricks", 1], ["stone_bricks", 2]) },
    yard: mix(["grass_block", 3], ["moss_block", 3], ["podzol", 1]), lamp: "lantern", banner: "red", awning: ["green", "lime", "yellow"], trees: ["jungle"]
  },
  deep_dwarven: {
    id: "deep_dwarven", label: "Zwergenfestung", tags: ["mountain", "dark", "underground", "military", "mining"],
    walls: mix(["deepslate_bricks", 4], ["polished_deepslate", 2], ["deepslate_tiles", 2], ["blackstone", 1]), wallsAlt: mix(["polished_blackstone", 2], ["stone_bricks", 1]),
    base: F.cobbled_deepslate!, trim: F.polished_blackstone!, timber: T.dark_oak!, roofs: [R.deepslate_tile!, R.blackstone_brick!, R.polished_deepslate!],
    glass: "gray_stained_glass_pane", floor: "polished_deepslate", detail: "chiseled_polished_blackstone",
    road: { avenue: mix(["polished_deepslate", 3], ["deepslate_tiles", 3], ["polished_blackstone", 1]), street: mix(["cobbled_deepslate", 3], ["deepslate_tiles", 2], ["gravel", 1]),
      lane: mix(["gravel", 3], ["cobbled_deepslate", 2]), plaza: mix(["polished_blackstone", 3], ["deepslate_tiles", 3], ["polished_deepslate", 1]), court: mix(["cobbled_deepslate", 3], ["deepslate_bricks", 2]), temple: mix(["polished_blackstone", 3], ["deepslate_tiles", 2]) },
    yard: mix(["gravel", 3], ["coarse_dirt", 2], ["stone", 1]), lamp: "soul_lantern", banner: "red", awning: ["gray", "black", "red"], trees: ["dark_oak", "spruce"]
  },
  harbor_brick: {
    id: "harbor_brick", label: "Hafenstadt", tags: ["coast", "river", "trade", "harbor", "temperate"],
    walls: mix(["bricks", 3], ["white_terracotta", 3], ["light_gray_terracotta", 1], ["stone_bricks", 1]), wallsAlt: mix(["spruce_planks", 3], ["dark_oak_planks", 1]),
    base: F.stone_brick!, trim: F.polished_andesite!, timber: T.spruce!, roofs: [R.brick!, R.spruce!, R.stone_brick!, R.dark_oak!],
    glass: "glass_pane", floor: "spruce_planks", detail: "stripped_spruce_log",
    road: { avenue: mix(["stone_bricks", 4], ["cobblestone", 2], ["bricks", 1]), street: mix(["cobblestone", 4], ["gravel", 2], ["stone_bricks", 1]),
      lane: mix(["gravel", 3], ["dirt_path", 2], ["cobblestone", 1]), plaza: mix(["stone_bricks", 3], ["bricks", 2], ["cobblestone", 2]), court: mix(["cobblestone", 3], ["stone_bricks", 2]), temple: mix(["stone_bricks", 3], ["polished_andesite", 2]) },
    yard: mix(["grass_block", 3], ["coarse_dirt", 2], ["gravel", 2]), lamp: "lantern", banner: "white", awning: ["blue", "white", "red", "yellow"], trees: ["oak", "birch"]
  },
  steam_copper: {
    id: "steam_copper", label: "Kupferstadt", tags: ["industrial", "sky", "trade", "steampunk", "hills"],
    walls: mix(["stone_bricks", 3], ["polished_andesite", 2], ["smooth_stone", 2], ["light_gray_concrete", 1]), wallsAlt: mix(["waxed_weathered_cut_copper", 2], ["dark_oak_planks", 1]),
    base: F.stone_brick!, trim: F.copper!, timber: T.dark_oak!, roofs: [R.copper_oxidized!, R.copper_weathered!, R.dark_oak!],
    glass: "light_blue_stained_glass_pane", floor: "dark_oak_planks", detail: "waxed_cut_copper",
    road: { avenue: mix(["polished_andesite", 3], ["stone_bricks", 3], ["smooth_stone", 1]), street: mix(["cobblestone", 3], ["stone_bricks", 2], ["gravel", 1]),
      lane: mix(["gravel", 3], ["cobblestone", 2]), plaza: mix(["smooth_stone", 3], ["polished_andesite", 3], ["waxed_cut_copper", 1]), court: mix(["stone_bricks", 3], ["cobblestone", 2]), temple: mix(["polished_andesite", 3], ["smooth_stone", 2]) },
    yard: mix(["grass_block", 3], ["gravel", 2], ["coarse_dirt", 1]), lamp: "lantern", banner: "red", awning: ["orange", "cyan", "gray"], trees: ["oak"]
  },
  pale_elven: {
    id: "pale_elven", label: "Helle Elbenstadt", tags: ["forest", "sacred", "calm", "magic", "garden"],
    walls: mix(["calcite", 3], ["smooth_quartz", 2], ["white_terracotta", 2], ["birch_planks", 1]), wallsAlt: mix(["pale_oak_planks", 2], ["stripped_birch_log", 1]),
    base: F.polished_diorite!, trim: F.quartz!, timber: T.birch!, roofs: [R.birch!, R.pale_oak!, R.smooth_quartz!, R.copper_oxidized!],
    glass: "white_stained_glass_pane", floor: "birch_planks", detail: "chiseled_quartz_block",
    road: { avenue: mix(["polished_diorite", 3], ["smooth_quartz", 2], ["stone_bricks", 1]), street: mix(["polished_andesite", 2], ["gravel", 2], ["coarse_dirt", 1]),
      lane: mix(["gravel", 3], ["dirt_path", 2], ["moss_block", 1]), plaza: mix(["smooth_quartz", 3], ["polished_diorite", 3], ["calcite", 1]), court: mix(["polished_diorite", 3], ["quartz_bricks", 2]), temple: mix(["smooth_quartz", 3], ["quartz_pillar", 1], ["polished_diorite", 2]) },
    yard: mix(["grass_block", 5], ["moss_block", 2], ["podzol", 1]), lamp: "lantern", banner: "white", awning: ["white", "light_blue", "pink"], trees: ["birch", "cherry", "pale_oak"]
  },
  dark_fortress: {
    id: "dark_fortress", label: "Schwarze Feste", tags: ["dark", "military", "castle", "mountain", "ominous"],
    walls: mix(["blackstone", 3], ["polished_blackstone_bricks", 3], ["deepslate_bricks", 2], ["cracked_stone_bricks", 1]), wallsAlt: mix(["nether_bricks", 2], ["polished_blackstone", 1]),
    base: F.cobbled_deepslate!, trim: F.nether_brick!, timber: T.crimson!, roofs: [R.blackstone_brick!, R.nether_brick!, R.deepslate_tile!, R.red_nether_brick!],
    glass: "red_stained_glass_pane", floor: "polished_blackstone", detail: "chiseled_polished_blackstone",
    road: { avenue: mix(["polished_blackstone", 3], ["deepslate_tiles", 3], ["blackstone", 1]), street: mix(["blackstone", 3], ["cobbled_deepslate", 3], ["gravel", 1]),
      lane: mix(["gravel", 3], ["blackstone", 2], ["coarse_dirt", 1]), plaza: mix(["polished_blackstone", 3], ["polished_blackstone_bricks", 3], ["red_nether_bricks", 1]), court: mix(["blackstone", 3], ["deepslate_bricks", 2]), temple: mix(["polished_blackstone", 3], ["red_nether_bricks", 1], ["deepslate_tiles", 2]) },
    yard: mix(["coarse_dirt", 3], ["gravel", 3], ["podzol", 1]), lamp: "soul_lantern", banner: "red", awning: ["black", "red", "gray"], trees: ["dark_oak", "spruce"]
  },
  bamboo_grove: {
    id: "bamboo_grove", label: "Bambusdorf", tags: ["jungle", "humid", "calm", "forest", "garden"],
    walls: mix(["bamboo_planks", 3], ["bamboo_mosaic", 2], ["white_terracotta", 1]), wallsAlt: mix(["stripped_bamboo_block", 2], ["jungle_planks", 1]),
    base: F.stone_brick!, trim: F.bamboo_mosaic!, timber: T.bamboo!, roofs: [R.bamboo!, R.bamboo_mosaic!, R.jungle!],
    glass: "glass_pane", floor: "bamboo_planks", detail: "stripped_bamboo_block",
    road: { avenue: mix(["stone_bricks", 3], ["gravel", 2], ["bamboo_planks", 1]), street: mix(["gravel", 3], ["dirt_path", 2], ["coarse_dirt", 1]),
      lane: mix(["dirt_path", 3], ["gravel", 2], ["moss_block", 1]), plaza: mix(["stone_bricks", 3], ["polished_andesite", 2], ["bamboo_planks", 1]), court: mix(["gravel", 3], ["stone_bricks", 2]), temple: mix(["polished_andesite", 3], ["stone_bricks", 2]) },
    yard: mix(["grass_block", 4], ["moss_block", 2], ["podzol", 1]), lamp: "lantern", banner: "red", awning: ["green", "lime", "white"], trees: ["jungle", "oak"]
  },
  prismarine_deep: {
    id: "prismarine_deep", label: "Tiefenstadt", tags: ["coast", "ocean", "sacred", "ancient", "harbor"],
    walls: mix(["prismarine_bricks", 3], ["prismarine", 2], ["dark_prismarine", 1], ["stone_bricks", 1]), wallsAlt: mix(["white_terracotta", 2], ["light_gray_terracotta", 1]),
    base: F.stone_brick!, trim: F.dark_prismarine!, timber: T.spruce!, roofs: [R.prismarine_brick!, R.dark_prismarine!, R.stone_brick!, R.copper_oxidized!],
    glass: "cyan_stained_glass_pane", floor: "stone_bricks", detail: "sea_lantern",
    road: { avenue: mix(["stone_bricks", 3], ["prismarine_bricks", 2], ["cobblestone", 1]), street: mix(["cobblestone", 3], ["gravel", 2], ["stone_bricks", 1]),
      lane: mix(["gravel", 3], ["sand", 2], ["dirt_path", 1]), plaza: mix(["prismarine_bricks", 3], ["stone_bricks", 3], ["sandstone", 1]), court: mix(["cobblestone", 3], ["stone_bricks", 2]), temple: mix(["prismarine_bricks", 3], ["dark_prismarine", 1], ["stone_bricks", 2]) },
    yard: mix(["sand", 3], ["grass_block", 3], ["gravel", 1]), lamp: "lantern", banner: "white", awning: ["cyan", "light_blue", "white"], trees: ["mangrove", "oak"]
  },
  royal_marble: {
    id: "royal_marble", label: "Marmorresidenz", tags: ["temperate", "sacred", "trade", "capital", "temple"],
    walls: mix(["smooth_quartz", 3], ["quartz_block", 2], ["calcite", 2], ["white_concrete", 1]), wallsAlt: mix(["polished_diorite", 2], ["stone_bricks", 1]),
    base: F.polished_andesite!, trim: F.smooth_quartz!, timber: T.birch!, roofs: [R.copper_oxidized!, R.smooth_quartz!, R.deepslate_tile!, R.purpur!],
    glass: "white_stained_glass_pane", floor: "smooth_quartz", detail: "chiseled_quartz_block",
    road: { avenue: mix(["smooth_quartz", 2], ["polished_diorite", 3], ["stone_bricks", 2]), street: mix(["stone_bricks", 3], ["polished_andesite", 2], ["cobblestone", 1]),
      lane: mix(["gravel", 3], ["cobblestone", 2], ["dirt_path", 1]), plaza: mix(["smooth_quartz", 3], ["polished_diorite", 3], ["quartz_bricks", 1]), court: mix(["polished_diorite", 3], ["stone_bricks", 2]), temple: mix(["smooth_quartz", 3], ["quartz_pillar", 1], ["polished_diorite", 2]) },
    yard: mix(["grass_block", 6], ["gravel", 1], ["dirt_path", 1]), lamp: "lantern", banner: "white", awning: ["white", "blue", "purple", "red"], trees: ["oak", "birch"]
  }
};
export const KIT_IDS = Object.keys(KITS);
export const kitOf = (id: string): StyleKit => KITS[id] ?? KITS.timber_town!;

/** Cloth and decoration colours the engine may use beyond the kit palettes. */
export const CROPS = ["wheat", "carrots", "potatoes", "beetroots"] as const;
export const EXTRA_BLOCKS = [
  "farmland", "hay_block", "melon", "pumpkin", "carved_pumpkin", "jack_o_lantern", "cobweb", "moss_block", "moss_carpet", "iron_bars",
  "sea_lantern", "glowstone", "shroomlight", "end_rod", "lantern", "soul_lantern", "bamboo", "mangrove_roots", "short_grass", "tall_grass",
  "fern", "large_fern", "oak_sapling", "spruce_sapling", "birch_sapling", "cherry_sapling", "azalea", "flowering_azalea", "vine", "podzol",
  "rooted_dirt", "coarse_dirt", "dirt_path", "gravel", "sand", "red_sand", "sandstone", "stone", "cobblestone", "dirt", "grass_block", "smooth_stone",
  "smooth_stone_slab", "stone_bricks", "white_banner", "red_banner", "white_wall_banner", "red_wall_banner", "bookshelf", "crafting_table"
];

/** Every base block name (without namespace) the kits, colours and fixtures can emit. */
export function kitMaterials(): Set<string> {
  const names = new Set<string>(EXTRA_BLOCKS);
  const add = (n: string | undefined) => { if (n) names.add(n); };
  const addFam = (f: Fam) => { add(f.full); add(f.stairs); add(f.slab); add(f.wall); add(f.fence); };
  for (const f of Object.values(FAMILIES)) addFam(f);
  for (const f of Object.values(ROOFS)) addFam(f);
  for (const t of Object.values(TIMBERS)) for (const v of Object.values(t)) add(v);
  for (const kit of Object.values(KITS)) {
    for (const m of [...kit.walls, ...kit.wallsAlt, ...kit.yard, ...Object.values(kit.road).flat()]) add(m.block);
    addFam(kit.base); addFam(kit.trim);
    for (const r of kit.roofs) addFam(r);
    add(kit.glass); add(kit.floor); add(kit.detail); add(kit.lamp);
    for (const c of kit.awning) { add(wool(c)); add(carpet(c)); add(terracotta(c)); add(pane(c)); }
    for (const tree of kit.trees) { add(`${tree}_log`); add(`${tree}_leaves`); }
  }
  for (const c of COLORS) { add(terracotta(c)); add(concrete(c)); add(wool(c)); add(carpet(c)); add(pane(c)); add(`${c}_stained_glass`); add(`${c}_banner`); add(`${c}_wall_banner`); }
  add("terracotta"); add("glass"); add("glass_pane"); add("tinted_glass");
  for (const c of CROPS) add(c);
  return names;
}

const baseline = new Set(DESIGN_MATERIALS.map(n => n.replace(/^minecraft:/, "")));
for (const crop of [...CROPS, "farmland"]) baseline.add(crop);
/** What the bridge allowlist needs in addition to the design language catalogue (see scripts/bridge-allowlist.mjs). */
export const EXTRA_MATERIALS: string[] = [...kitMaterials()].filter(n => !baseline.has(n)).sort();
export const ALLOWED_MATERIALS: ReadonlySet<string> = new Set([...baseline, ...EXTRA_MATERIALS]);
