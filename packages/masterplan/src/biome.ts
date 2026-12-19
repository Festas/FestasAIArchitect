/**
 * Biome families and the style-kit gate.
 *
 * Every Minecraft biome id folds into one of a few families. A style kit may only be used where the family mix of the
 * site allows it: kits that belong to one climate (sandstone, mesa, jungle, reef, bamboo, sakura) carry a HARD gate, and
 * when it fails `kitFit` is 0 and the kit is never offered, whatever its tags say. Sandstone and mesa additionally need
 * the arid families to outweigh the green ones, so a plains/forest/taiga/snow/swamp/jungle/cherry/mountain site can never
 * get them. All other kits are soft: their fit is the share-weighted mean of a per-family affinity table (0..1).
 */
import { KITS } from "./materials.js";

export type BiomeFamily = "plains" | "forest" | "taiga" | "snow" | "desert" | "badlands" | "jungle" | "savanna" | "swamp" | "mountain" | "coast" | "cherry" | "ocean" | "mushroom" | "other";
export const BIOME_FAMILIES: readonly BiomeFamily[] = ["plains", "forest", "taiga", "snow", "desert", "badlands", "jungle", "savanna", "swamp", "mountain", "coast", "cherry", "ocean", "mushroom", "other"];
/** Fractions per family, summing to about 1. */
export type FamilyShares = Partial<Record<BiomeFamily, number>>;

/** First match wins, so the order matters: windswept_savanna before windswept_*, snowy_beach before snowy_*, snowy_taiga before taiga. */
const RULES: readonly (readonly [RegExp, BiomeFamily])[] = [
  [/^(?:the_void|nether_wastes|soul_sand_valley|crimson_forest|warped_forest|basalt_deltas|dripstone_caves|lush_caves|deep_dark|small_end_islands)$|^(?:the_)?end(?:_|$)/, "other"],
  [/mushroom/, "mushroom"],
  [/ocean/, "ocean"],
  [/cherry/, "cherry"],
  [/savanna/, "savanna"],
  [/^windswept_|peaks$|^stony_shore$/, "mountain"],
  [/beach|river/, "coast"],
  [/^snowy_|^frozen_|^ice_spikes$|^grove$/, "snow"],
  [/taiga/, "taiga"],
  [/badlands|^mesa/, "badlands"],
  [/desert/, "desert"],
  [/jungle/, "jungle"],
  [/swamp|mangrove/, "swamp"],
  [/forest|^pale_garden$/, "forest"],
  [/plains|meadow/, "plains"],
  [/mountain|hills$|highlands/, "mountain"]
];

const memo = new Map<string, BiomeFamily>();

/** Family of a biome id such as "minecraft:old_growth_pine_taiga" (a bare name works too); unknown ids are "other". */
export function biomeFamily(biome: string): BiomeFamily {
  const cached = memo.get(biome);
  if (cached) return cached;
  const text = String(biome).trim().toLowerCase(), name = text.slice(text.lastIndexOf(":") + 1);
  let family: BiomeFamily = "other";
  for (const [pattern, f] of RULES) if (pattern.test(name)) { family = f; break; }
  if (memo.size > 1024) memo.clear();
  memo.set(biome, family);
  return family;
}

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** Scale raw family weights to fractions. "other" is dropped unless nothing else carries weight. */
export function normalizeShares(weights: FamilyShares): FamilyShares {
  let total = 0;
  for (const f of BIOME_FAMILIES) if (f !== "other" && positive(weights[f])) total += weights[f]!;
  const out: FamilyShares = {};
  if (total > 0) {
    for (const f of BIOME_FAMILIES) if (f !== "other" && positive(weights[f])) out[f] = weights[f]! / total;
  } else if (positive(weights.other)) out.other = 1;
  return out;
}

/** (biome id, weight) pairs, e.g. block counts, folded into normalised shares per family. */
export function familyShares(biomes: Iterable<readonly [string, number]>): FamilyShares {
  const weights: FamilyShares = {};
  for (const [biome, weight] of biomes) {
    if (!positive(weight)) continue;
    const f = biomeFamily(biome);
    weights[f] = (weights[f] ?? 0) + weight;
  }
  return normalizeShares(weights);
}

/** The family with the largest share (ties go to the earlier family of BIOME_FAMILIES); "other" when nothing else has a share. */
export function dominantFamily(shares: FamilyShares): BiomeFamily {
  let best: BiomeFamily = "other", top = 0;
  for (const f of BIOME_FAMILIES) if (f !== "other" && positive(shares[f]) && shares[f]! > top) { top = shares[f]!; best = f; }
  return best;
}

const FAMILY_DE: Record<BiomeFamily, string> = {
  plains: "Ebene", forest: "Wald", taiga: "Taiga", snow: "Schneeland", desert: "Wüste", badlands: "Badlands", jungle: "Dschungel", savanna: "Savanne",
  swamp: "Sumpf", mountain: "Gebirge", coast: "Küste", cherry: "Kirschhain", ocean: "Ozean", mushroom: "Pilzland", other: "Sonstiges"
};

/** The largest families as German text, e.g. "Ebene 70 %, Wüste 30 %"; "unbekannt" for empty shares. */
export function describeShares(shares: FamilyShares, max = 3): string {
  const rows = BIOME_FAMILIES.filter(f => positive(shares[f])).map(f => [f, shares[f]!] as const).sort((a, b) => b[1] - a[1]).slice(0, Math.max(1, max));
  return rows.length ? rows.map(([f, s]) => `${FAMILY_DE[f]} ${Math.round(s * 100)} %`).join(", ") : "unbekannt";
}

interface Clause {
  of: readonly BiomeFamily[];
  min: number;
  /** The summed share of `of` must also exceed the summed share of these families (a green site never gets an arid kit). */
  over?: readonly BiomeFamily[];
}
interface KitRule {
  /** Affinity 0..1 per family; families that are not listed count as 0. */
  fit: FamilyShares;
  /** Hard gate: the kit is allowed only if at least one clause holds. */
  gate?: readonly Clause[];
}

const ARID: readonly BiomeFamily[] = ["desert", "badlands", "savanna"];
const GREEN: readonly BiomeFamily[] = ["plains", "forest", "taiga", "snow", "swamp", "jungle", "cherry", "mountain"];
const ARID_GATE: Clause = { of: ARID, min: 0.4, over: GREEN };
/** Climate kits without a matching biome are never acceptable; everything else is a matter of degree. */
const KIT_RULES: ReadonlyMap<string, KitRule> = new Map<string, KitRule>([
  ["timber_town", { fit: { plains: 1, forest: 0.9, coast: 0.65, cherry: 0.55, taiga: 0.45, mushroom: 0.4, swamp: 0.35, mountain: 0.35, snow: 0.3, savanna: 0.12, jungle: 0.1, ocean: 0.1 } }],
  ["gothic_stone", { fit: { mountain: 0.9, plains: 0.8, forest: 0.75, taiga: 0.7, snow: 0.5, coast: 0.45, swamp: 0.4, cherry: 0.4, mushroom: 0.35, savanna: 0.1, badlands: 0.1, ocean: 0.1, desert: 0.05, jungle: 0.05 } }],
  ["nordic", { fit: { taiga: 1, snow: 1, mountain: 0.8, forest: 0.65, plains: 0.4, coast: 0.35, swamp: 0.2, cherry: 0.2, mushroom: 0.2, ocean: 0.1 } }],
  ["sunlit_sandstone", { fit: { desert: 1, savanna: 0.85, badlands: 0.6, coast: 0.4, mountain: 0.2, plains: 0.05 }, gate: [ARID_GATE] }],
  ["terracotta_mesa", { fit: { badlands: 1, savanna: 0.8, desert: 0.75, mountain: 0.2, coast: 0.2, plains: 0.05 }, gate: [ARID_GATE] }],
  ["sakura_shrine", { fit: { cherry: 1, forest: 0.7, plains: 0.55, coast: 0.35, mountain: 0.3, mushroom: 0.3, taiga: 0.25, jungle: 0.2, snow: 0.15, swamp: 0.1, ocean: 0.1 }, gate: [{ of: ["cherry", "forest", "plains"], min: 0.5 }] }],
  ["jungle_ruin", { fit: { jungle: 1, swamp: 0.8, forest: 0.3, savanna: 0.2, coast: 0.2, mountain: 0.15, cherry: 0.1, plains: 0.05 }, gate: [{ of: ["jungle", "swamp"], min: 0.3 }] }],
  ["deep_dwarven", { fit: { mountain: 1, snow: 0.6, badlands: 0.5, taiga: 0.45, desert: 0.3, forest: 0.2, savanna: 0.15, plains: 0.15, coast: 0.1, mushroom: 0.1 } }],
  ["harbor_brick", { fit: { coast: 1, ocean: 0.7, plains: 0.5, forest: 0.4, swamp: 0.35, mushroom: 0.3, savanna: 0.2, mountain: 0.2, jungle: 0.2, taiga: 0.2, cherry: 0.2, snow: 0.15, desert: 0.1, badlands: 0.1 } }],
  ["steam_copper", { fit: { badlands: 0.85, mountain: 0.8, desert: 0.8, plains: 0.7, savanna: 0.7, coast: 0.5, forest: 0.3, taiga: 0.3, mushroom: 0.3, snow: 0.25, swamp: 0.2, jungle: 0.1, ocean: 0.1, cherry: 0.1 } }],
  ["pale_elven", { fit: { forest: 1, cherry: 0.9, mushroom: 0.7, taiga: 0.6, plains: 0.5, snow: 0.35, swamp: 0.3, jungle: 0.3, mountain: 0.3, coast: 0.2, savanna: 0.05, ocean: 0.05 } }],
  ["dark_fortress", { fit: { mountain: 0.95, swamp: 0.75, taiga: 0.6, snow: 0.55, forest: 0.5, badlands: 0.5, plains: 0.25, desert: 0.2, coast: 0.2, jungle: 0.2, mushroom: 0.2, savanna: 0.15, ocean: 0.1, cherry: 0.05 } }],
  ["bamboo_grove", { fit: { jungle: 0.9, cherry: 0.8, forest: 0.6, swamp: 0.4, plains: 0.3, taiga: 0.2, coast: 0.2, mountain: 0.2, snow: 0.05 }, gate: [{ of: ["jungle"], min: 0.25 }, { of: ["forest", "cherry"], min: 0.5 }] }],
  ["prismarine_deep", { fit: { ocean: 1, coast: 0.8, mushroom: 0.3, swamp: 0.2, plains: 0.1 }, gate: [{ of: ["ocean", "coast"], min: 0.35 }] }],
  ["royal_marble", { fit: { plains: 0.85, desert: 0.8, savanna: 0.75, coast: 0.7, mountain: 0.65, badlands: 0.6, cherry: 0.5, forest: 0.45, taiga: 0.35, snow: 0.35, jungle: 0.3, mushroom: 0.3, swamp: 0.2, ocean: 0.15 } }]
]);

const EPS = 1e-9;
/** Fit of a soft kit on land it knows nothing about (no biome data, or only unclassified biomes). */
const NEUTRAL = 0.5;
/** A kit that passes its gate (or has none) never drops to 0, so 0 always means "forbidden". */
const FLOOR = 0.02;

/** Usable family shares: finite and positive, rescaled to a sum of 1 if they add up to more. */
function usable(shares: FamilyShares): FamilyShares {
  const out: FamilyShares = {};
  let total = 0;
  for (const f of BIOME_FAMILIES) if (positive(shares[f])) { out[f] = shares[f]!; total += shares[f]!; }
  if (total > 1 + 1e-6) for (const f of BIOME_FAMILIES) if (out[f] !== undefined) out[f] = out[f]! / total;
  return out;
}

const sumOf = (shares: FamilyShares, families: readonly BiomeFamily[]) => families.reduce((s, f) => s + (shares[f] ?? 0), 0);
const holds = (c: Clause, shares: FamilyShares) => sumOf(shares, c.of) >= c.min - EPS && (!c.over || sumOf(shares, c.of) > sumOf(shares, c.over) + EPS);
const passes = (rule: KitRule, shares: FamilyShares) => !rule.gate || rule.gate.some(c => holds(c, shares));

/**
 * How well a kit suits the biome mix of a site, 0..1. 0 means the kit is FORBIDDEN here (its hard gate failed, or the
 * kit is unknown); soft kits score the share-weighted mean of their affinities, at least 0.02.
 */
export function kitFit(kitId: string, shares: FamilyShares): number {
  const rule = KIT_RULES.get(kitId);
  if (!rule) return 0;
  const s = usable(shares);
  if (!passes(rule, s)) return 0;
  let total = 0, weighted = 0;
  for (const f of BIOME_FAMILIES) {
    const w = s[f];
    if (w === undefined) continue;
    total += w;
    weighted += w * (f === "other" ? NEUTRAL : rule.fit[f] ?? 0);
  }
  return Math.min(1, Math.max(FLOOR, total > 0 ? weighted / total : NEUTRAL));
}

/**
 * Kits allowed for these shares with a fit of at least `minFit`, best first (ties by id). Never empty: without a kit that
 * reaches `minFit` it returns the best three allowed kits, and as a last resort timber_town.
 */
export function compatibleKits(shares: FamilyShares, minFit = 0.3): { id: string; fit: number }[] {
  const floor = Number.isFinite(minFit) ? minFit : 0.3;
  const allowed = [...KIT_RULES.keys()].map(id => ({ id, fit: kitFit(id, shares) })).filter(k => k.fit > 0)
    .sort((a, b) => b.fit - a.fit || (a.id < b.id ? -1 : 1));
  const good = allowed.filter(k => k.fit >= floor - EPS);
  if (good.length) return good;
  return allowed.length ? allowed.slice(0, 3) : [{ id: "timber_town", fit: FLOOR }];
}

const pct = (v: number) => `${Math.round(v * 100)} %`;
const listDe = (items: readonly string[]) => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} und ${items[items.length - 1]}`;

/** A German one-line reason why the kit does not suit the site: its gate failed or the fit is below 0.25; undefined when it is fine. */
export function kitMismatch(kitId: string, shares: FamilyShares): string | undefined {
  const rule = KIT_RULES.get(kitId);
  if (!rule) return `Unbekannter Baukasten „${kitId.replace(/[^\w-]/g, "").slice(0, 32)}“.`;
  const fit = kitFit(kitId, shares), label = Object.hasOwn(KITS, kitId) ? KITS[kitId]!.label : kitId, mix = describeShares(shares);
  if (fit === 0) {
    const need = (rule.gate ?? []).map(c => `mindestens ${pct(c.min)} ${listDe(c.of.map(f => FAMILY_DE[f]))}${c.of.length > 1 ? " zusammen" : ""}${c.over ? " und mehr als die grünen Biome" : ""}`).join(" oder ");
    return `${label} ist hier gesperrt: sie braucht ${need} (Gelände: ${mix}).`;
  }
  if (fit >= 0.25) return undefined;
  return fit < 0.1 ? `${label} passt nicht zu diesem Gelände (${mix}).` : `${label} passt kaum zu diesem Gelände (${mix}; Passung ${pct(fit)}).`;
}
