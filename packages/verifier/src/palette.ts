import { blockColor, type RenderBlock } from "./render.js";

/**
 * Zero-token palette check of a finished design. A vision model tends to praise a monotone grey box, so the
 * facts that can be measured are measured here and added to the verdict as evidence, in OkLab where equal steps
 * look equally different to a person.
 */
export interface PaletteReport {
  /** Blocks that count as building material (ground, plants, water and air are left out). */
  blocks: number;
  /** Distinct material families that hold at least 2 % of the blocks. */
  materials: number;
  /** Share of the single most used material family, 0..1. */
  dominantShare: number;
  /** OkLab lightness spread between the 10th and the 90th percentile, 0..1. */
  contrast: number;
  /** Hue sectors (of six) holding at least 5 % of the clearly coloured blocks. */
  hueFamilies: number;
  flags: PaletteFlag[];
}
export type PaletteFlag = "monotone" | "low-contrast" | "busy";

const MIN_BLOCKS = 150;
const NATURAL = /^(air|cave_air|void_air|water|lava|grass_block|dirt|coarse_dirt|rooted_dirt|podzol|mycelium|sand|red_sand|gravel|clay|mud|snow|snow_block|short_grass|tall_grass|fern|large_fern|dead_bush|vine|moss_carpet|bedrock|barrier|light|structure_void)$|leaves$|(^|_)(flower|tulip|orchid|allium|dandelion|poppy|cornflower|daisy|bluet|lily_of_the_valley|petals|sapling|azalea|bush)$/;
const FAMILY_SUFFIX = /_(stairs|slab|wall|fence_gate|fence|trapdoor|door|button|pressure_plate|pane|sign|hanging_sign)$/;

const name = (state: string) => state.replace(/^minecraft:/, "").replace(/\[.*$/, "").trim().toLowerCase();

/** "stone_brick_stairs", "stone_brick_slab" and "stone_bricks" are one material for the purpose of a palette. */
export function materialFamily(state: string) {
  return name(state).replace(FAMILY_SUFFIX, "").replace(/_planks?$/, "").replace(/s$/, "");
}

export function toOkLab([red, green, blue]: readonly [number, number, number]): [number, number, number] {
  const linear = (value: number) => {
    const c = Math.min(1, Math.max(0, value / 255));
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const r = linear(red), g = linear(green), b = linear(blue);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;

export function paletteReport(blocks: readonly Pick<RenderBlock, "state">[]): PaletteReport {
  const families = new Map<string, number>();
  const lightness: number[] = [];
  const hues = new Array<number>(6).fill(0);
  let counted = 0, coloured = 0;
  for (const { state } of blocks) {
    const base = name(state);
    if (NATURAL.test(base)) continue;
    const look = blockColor(state);
    if (!look) continue;
    counted++;
    const family = materialFamily(state);
    families.set(family, (families.get(family) ?? 0) + 1);
    const [L, a, b] = toOkLab(look.rgb);
    lightness.push(L);
    if (Math.hypot(a, b) >= 0.04) {
      coloured++;
      hues[Math.min(5, Math.floor(((Math.atan2(b, a) + Math.PI) / (2 * Math.PI)) * 6))]!++;
    }
  }
  if (!counted) return { blocks: 0, materials: 0, dominantShare: 0, contrast: 0, hueFamilies: 0, flags: [] };
  const shares = [...families.values()].sort((x, y) => y - x);
  const materials = shares.filter(count => count / counted >= 0.02).length;
  const dominantShare = shares[0]! / counted;
  lightness.sort((x, y) => x - y);
  const contrast = percentile(lightness, 0.9) - percentile(lightness, 0.1);
  const hueFamilies = hues.filter(count => coloured && count / coloured >= 0.05).length;
  const flags: PaletteFlag[] = [];
  if (counted >= MIN_BLOCKS) {
    if (dominantShare >= 0.7 || materials <= 2) flags.push("monotone");
    else if (contrast < 0.1) flags.push("low-contrast");
    if (materials > 14) flags.push("busy");
  }
  return { blocks: counted, materials, dominantShare: Math.round(dominantShare * 1000) / 1000,
    contrast: Math.round(contrast * 1000) / 1000, hueFamilies, flags };
}

const HINTS: Record<PaletteFlag, string> = {
  monotone: "The palette is monotone: add a contrasting base, timber frame, trim and roof material",
  "low-contrast": "The palette has little light and dark contrast: pair a dark roof or frame with lighter walls",
  busy: "The palette is too busy: reduce it to four to six related materials"
};

/** One concrete design change per measured palette problem, ready to join a critique. */
export function paletteHints(report: PaletteReport) {
  return report.flags.map(flag => HINTS[flag]);
}
