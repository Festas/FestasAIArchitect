import type { Op } from "./writer.js";

/** Read access to the blocks that exist right now (the bot's loaded chunks, or a model of them in tests). */
export interface WorldProbe {
  /** Full state string, "minecraft:air" for air, undefined when the column is not loaded. */
  block(x: number, y: number, z: number): string | undefined;
}

const GROUND = new Set(["grass_block", "dirt", "coarse_dirt", "rooted_dirt", "podzol", "mycelium", "sand", "red_sand", "gravel", "clay", "stone",
  "andesite", "diorite", "granite", "tuff", "deepslate", "moss_block", "snow_block", "dirt_path", "sandstone", "red_sandstone", "mud", "terracotta",
  "orange_terracotta", "white_terracotta", "red_terracotta", "yellow_terracotta", "brown_terracotta", "light_gray_terracotta", "calcite", "dripstone_block",
  "packed_ice", "blue_ice", "coal_ore", "iron_ore", "copper_ore", "gold_ore", "redstone_ore", "lapis_ore", "diamond_ore", "emerald_ore", "basalt",
  "smooth_basalt", "deepslate_coal_ore", "deepslate_iron_ore", "deepslate_copper_ore", "deepslate_gold_ore", "deepslate_redstone_ore",
  "deepslate_lapis_ore", "deepslate_diamond_ore", "deepslate_emerald_ore"]);
/** Natural growth the bridge may clear (it is on the replaceable list). */
const GROWTH = /(_log|_leaves|_wood|^short_grass|^tall_grass|^fern|^large_fern|^sunflower|^lilac|^rose_bush|^peony|^snow$|^azalea|^flowering_azalea|^sugar_cane|^cactus|^pumpkin|^melon|mushroom|^vine|^dead_bush|^moss_carpet|^pink_petals|^bush|^firefly_bush|^leaf_litter|dry_grass|^wildflowers|^glow_lichen|^mangrove_roots|^sweet_berry_bush|poppy|dandelion|orchid|allium|bluet|tulip|daisy|cornflower|lily_of_the_valley|^bamboo|^cocoa|^hanging_roots|^brown_mushroom|^red_mushroom)/;
const WATERY = /^(water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass|lava|ice|frosted_ice)$/;

const bare = (state: string) => state.replace(/^minecraft:/, "").replace(/\[.*$/, "");
export const isAir = (state: string | undefined) => state === undefined || /^minecraft:(air|cave_air|void_air)$/.test(state);
export const isGround = (state: string | undefined) => state !== undefined && GROUND.has(bare(state));
export const isGrowth = (state: string | undefined) => state !== undefined && GROWTH.test(bare(state));
export const isWater = (state: string | undefined) => state !== undefined && WATERY.test(bare(state));

export type ColumnOutcome = "ok" | "wet" | "unloaded" | "artificial";
export interface ColumnPlan { outcome: ColumnOutcome; ground?: number; ops: Op[] }

/**
 * Terraform one column to `target`: clear growth, cut or fill down to the target and lay the surface block.
 * `surface` is the block that ends up on top; when undefined the column keeps its natural surface (grass on new
 * fill, the exposed soil on a shallow cut, grass over a shallow cut into stone). `clearTo` is the highest y that
 * must be free of natural growth. Anything that is neither ground, air nor growth (a player build) leaves the
 * column untouched and is flagged.
 */
export function planColumn(probe: WorldProbe, x: number, z: number, target: number, surface: string | undefined, clearTo: number, search = 40): ColumnPlan {
  const top = Math.max(target, clearTo) + 24;
  let ground: number | undefined, topSurface: string | undefined;
  const growth: number[] = [];
  for (let y = top; y >= target - search; y--) {
    const s = probe.block(x, y, z);
    if (s === undefined) return { outcome: "unloaded", ops: [] };
    if (isAir(s)) continue;
    if (isWater(s)) return { outcome: "wet", ops: [] };
    if (isGrowth(s)) { growth.push(y); continue; }
    if (isGround(s)) { ground = y; topSurface = s; break; }
    return { outcome: "artificial", ops: [] };
  }
  if (ground === undefined) return { outcome: "unloaded", ops: [] };
  const ops: Op[] = [];
  const air = "minecraft:air";
  const natural = topSurface ? bare(topSurface) : "dirt";
  const loose = /^(sand|red_sand|gravel|snow_block|clay|mud|mycelium|podzol)$/.test(natural);
  // Growth above the target goes first, top-down, so nothing is left hanging.
  for (const y of growth.sort((a, b) => b - a)) if (y > target) ops.push({ x, y, z, state: air, layer: "terraform" });
  const lay = (state: string) => ops.push({ x, y: target, z, state: state.startsWith("minecraft:") ? state : `minecraft:${state}`, layer: "terraform" });
  if (ground > target) {
    for (let y = ground; y > target; y--) ops.push({ x, y, z, state: air, layer: "terraform" });
    if (surface) {
      if (bare(probe.block(x, target, z) ?? "") !== bare(surface)) lay(surface);
    } else {
      const exposed = bare(probe.block(x, target, z) ?? "");
      if (/^(stone|andesite|diorite|granite|tuff|deepslate|calcite)$/.test(exposed) && ground - target <= 5) lay("grass_block");
    }
  } else if (ground < target) {
    const fill = loose && target - ground <= 3 ? natural : "dirt";
    for (let y = ground + 1; y < target; y++) ops.push({ x, y, z, state: `minecraft:${y < target - 3 ? "stone" : fill}`, layer: "terraform" });
    lay(surface ?? (loose ? natural : "grass_block"));
  } else if (surface && bare(topSurface ?? "") !== bare(surface)) lay(surface);
  return { outcome: "ok", ground, ops };
}

/** Whether the live block already matches (so the package can skip it on resume). */
export function satisfied(probe: WorldProbe, op: Op): boolean {
  const s = probe.block(op.x, op.y, op.z);
  return s !== undefined && s === op.state;
}
