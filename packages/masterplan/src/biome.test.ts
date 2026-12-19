import test from "node:test";
import assert from "node:assert/strict";
import { BIOME_FAMILIES, biomeFamily, compatibleKits, describeShares, dominantFamily, familyShares, kitFit, kitMismatch, normalizeShares, type BiomeFamily, type FamilyShares } from "./biome.js";
import { KIT_IDS } from "./materials.js";

const ARID_KITS = ["sunlit_sandstone", "terracotta_mesa"];
const ARID_TOP_FORBIDDEN = ["nordic", "timber_town", "pale_elven", "sakura_shrine", "bamboo_grove", "jungle_ruin"];
const GREEN: BiomeFamily[] = ["plains", "forest", "taiga", "snow", "swamp", "jungle", "cherry", "mountain"];

test("biome ids fold into families, with or without namespace", () => {
  const expected: Record<string, BiomeFamily> = {
    plains: "plains", sunflower_plains: "plains", meadow: "plains",
    forest: "forest", birch_forest: "forest", dark_forest: "forest", flower_forest: "forest", old_growth_birch_forest: "forest",
    taiga: "taiga", old_growth_pine_taiga: "taiga", old_growth_spruce_taiga: "taiga",
    snowy_plains: "snow", snowy_taiga: "snow", snowy_slopes: "snow", ice_spikes: "snow", grove: "snow",
    desert: "desert", badlands: "badlands", eroded_badlands: "badlands", wooded_badlands: "badlands",
    jungle: "jungle", sparse_jungle: "jungle", bamboo_jungle: "jungle",
    savanna: "savanna", savanna_plateau: "savanna", windswept_savanna: "savanna",
    swamp: "swamp", mangrove_swamp: "swamp",
    windswept_hills: "mountain", windswept_gravelly_hills: "mountain", windswept_forest: "mountain", stony_peaks: "mountain", stony_shore: "mountain", jagged_peaks: "mountain", frozen_peaks: "mountain",
    beach: "coast", snowy_beach: "coast", river: "coast", frozen_river: "coast",
    ocean: "ocean", deep_ocean: "ocean", warm_ocean: "ocean", deep_frozen_ocean: "ocean", cold_ocean: "ocean",
    cherry_grove: "cherry", mushroom_fields: "mushroom",
    dripstone_caves: "other", lush_caves: "other", deep_dark: "other", nether_wastes: "other", crimson_forest: "other", the_end: "other", end_highlands: "other", the_void: "other"
  };
  for (const [name, family] of Object.entries(expected)) {
    assert.equal(biomeFamily(name), family, name);
    assert.equal(biomeFamily(`minecraft:${name}`), family, `minecraft:${name}`);
  }
  assert.equal(biomeFamily("minecraft:old_growth_pine_taiga"), "taiga");
  assert.equal(biomeFamily("  Minecraft:PLAINS "), "plains");
  assert.equal(biomeFamily("terralith:unheard_of"), "other");
  assert.equal(biomeFamily(""), "other");
  assert.equal(biomeFamily("minecraft:"), "other");
});

test("family shares are normalised, ignore junk, and 'other' only counts when nothing else is there", () => {
  const s = familyShares([["minecraft:plains", 700], ["minecraft:sunflower_plains", 100], ["minecraft:desert", 200], ["minecraft:deep_dark", 5000], ["minecraft:forest", 0], ["minecraft:taiga", -4], ["minecraft:jungle", NaN]]);
  assert.deepEqual(Object.keys(s).sort(), ["desert", "plains"]);
  assert.ok(Math.abs(s.plains! - 0.8) < 1e-12 && Math.abs(s.desert! - 0.2) < 1e-12);
  assert.deepEqual(familyShares([["minecraft:deep_dark", 3], ["minecraft:lush_caves", 1]]), { other: 1 });
  assert.deepEqual(familyShares([]), {});
  assert.deepEqual(familyShares(new Map([["minecraft:ocean", 1]])), { ocean: 1 });
  assert.deepEqual(normalizeShares({ plains: 2, forest: 2, other: 9, desert: Infinity }), { plains: 0.5, forest: 0.5 });
});

test("dominantFamily picks the largest share and breaks ties by family order", () => {
  assert.equal(dominantFamily({ plains: 0.3, desert: 0.7 }), "desert");
  assert.equal(dominantFamily({ forest: 0.5, plains: 0.5 }), "plains");
  assert.equal(dominantFamily({ other: 1 }), "other");
  assert.equal(dominantFamily({}), "other");
  assert.equal(dominantFamily({ other: 0.9, swamp: 0.1 }), "swamp");
});

test("green sites never get sandstone or mesa kits", () => {
  for (const family of GREEN) {
    const pure: FamilyShares = { [family]: 1 };
    for (const kit of ARID_KITS) assert.equal(kitFit(kit, pure), 0, `${kit} in ${family}`);
    const ids = compatibleKits(pure, 0).map(k => k.id);
    for (const kit of ARID_KITS) assert.ok(!ids.includes(kit), `${kit} offered in ${family}`);
  }
  const mixes: FamilyShares[] = [
    { plains: 0.7, desert: 0.3 }, { plains: 0.8, badlands: 0.2 }, { forest: 0.65, savanna: 0.35 }, { taiga: 0.75, desert: 0.25 }, { snow: 0.6, desert: 0.2, badlands: 0.2 },
    { swamp: 0.7, savanna: 0.3 }, { jungle: 0.9, desert: 0.1 }, { cherry: 0.7, badlands: 0.3 }, { mountain: 0.8, desert: 0.2 },
    // arid at the 40 % gate threshold but still outweighed by green land
    { plains: 0.6, desert: 0.4 }, { forest: 0.5, plains: 0.1, savanna: 0.4 }, { plains: 0.55, desert: 0.25, badlands: 0.2 }
  ];
  for (const m of mixes) {
    for (const kit of ARID_KITS) assert.equal(kitFit(kit, m), 0, `${kit} for ${JSON.stringify(m)}`);
    for (const k of compatibleKits(m, 0)) assert.ok(!ARID_KITS.includes(k.id), `${k.id} offered for ${JSON.stringify(m)}`);
  }
});

test("desert, badlands and savanna sites get arid kits and never a green kit as the top choice", () => {
  const arid: FamilyShares[] = [
    { desert: 1 }, { badlands: 1 }, { savanna: 1 }, { desert: 0.6, badlands: 0.4 }, { desert: 0.7, plains: 0.3 }, { badlands: 0.6, forest: 0.4 },
    { savanna: 0.8, plains: 0.2 }, { desert: 0.5, savanna: 0.2, plains: 0.2, mountain: 0.1 }, { desert: 0.45, ocean: 0.55 }, { badlands: 0.5, mountain: 0.3, snow: 0.2 }
  ];
  for (const m of arid) {
    const kits = compatibleKits(m);
    assert.ok(!ARID_TOP_FORBIDDEN.includes(kits[0]!.id), `${kits[0]!.id} tops ${JSON.stringify(m)}`);
    assert.ok(kits.some(k => ["sunlit_sandstone", "terracotta_mesa", "royal_marble", "steam_copper", "deep_dwarven"].includes(k.id)), JSON.stringify(m));
  }
  assert.equal(compatibleKits({ desert: 1 })[0]!.id, "sunlit_sandstone");
  assert.equal(compatibleKits({ badlands: 1 })[0]!.id, "terracotta_mesa");
  assert.equal(compatibleKits({ savanna: 1 })[0]!.id, "sunlit_sandstone");
  assert.ok(kitFit("sunlit_sandstone", { desert: 0.7, plains: 0.3 }) > 0);
  assert.ok(kitFit("terracotta_mesa", { badlands: 0.4, ocean: 0.6 }) > 0);
  for (const kit of ["jungle_ruin", "bamboo_grove", "prismarine_deep", "sakura_shrine"]) assert.equal(kitFit(kit, { desert: 1 }), 0, kit);
});

test("hard gates switch exactly at their thresholds", () => {
  assert.equal(kitFit("sunlit_sandstone", { desert: 0.39, ocean: 0.61 }), 0);
  assert.ok(kitFit("sunlit_sandstone", { desert: 0.4, ocean: 0.6 }) > 0);
  assert.ok(kitFit("terracotta_mesa", { badlands: 0.2, desert: 0.1, savanna: 0.1, ocean: 0.6 }) > 0);
  assert.equal(kitFit("jungle_ruin", { jungle: 0.2, swamp: 0.09, plains: 0.71 }), 0);
  assert.ok(kitFit("jungle_ruin", { jungle: 0.2, swamp: 0.1, plains: 0.7 }) > 0);
  assert.equal(kitFit("bamboo_grove", { jungle: 0.24, plains: 0.76 }), 0);
  assert.ok(kitFit("bamboo_grove", { jungle: 0.25, plains: 0.75 }) > 0);
  assert.ok(kitFit("bamboo_grove", { forest: 0.3, cherry: 0.2, plains: 0.5 }) > 0);
  assert.equal(kitFit("bamboo_grove", { forest: 0.3, cherry: 0.19, plains: 0.51 }), 0);
  assert.equal(kitFit("prismarine_deep", { ocean: 0.2, coast: 0.14, plains: 0.66 }), 0);
  assert.ok(kitFit("prismarine_deep", { ocean: 0.2, coast: 0.15, plains: 0.65 }) > 0);
  assert.equal(kitFit("sakura_shrine", { cherry: 0.2, forest: 0.2, plains: 0.09, taiga: 0.51 }), 0);
  assert.ok(kitFit("sakura_shrine", { cherry: 0.2, forest: 0.2, plains: 0.1, taiga: 0.5 }) > 0);
  assert.equal(kitFit("sakura_shrine", { desert: 1 }), 0);
});

test("climate kits only appear where their biome is", () => {
  const ids = (m: FamilyShares) => compatibleKits(m, 0).map(k => k.id);
  assert.ok(ids({ jungle: 1 }).includes("jungle_ruin") && ids({ jungle: 1 }).includes("bamboo_grove"));
  assert.ok(ids({ cherry: 1 })[0] === "sakura_shrine");
  assert.ok(ids({ ocean: 0.8, coast: 0.2 })[0] === "prismarine_deep");
  assert.ok(!ids({ plains: 1 }).some(id => ["jungle_ruin", "prismarine_deep", "bamboo_grove"].includes(id)));
  assert.equal(compatibleKits({ taiga: 1 })[0]!.id, "nordic");
  assert.equal(compatibleKits({ snow: 1 })[0]!.id, "nordic");
  assert.equal(compatibleKits({ mountain: 1 })[0]!.id, "deep_dwarven");
  assert.equal(compatibleKits({ coast: 1 })[0]!.id, "harbor_brick");
  assert.equal(compatibleKits({ plains: 1 })[0]!.id, "timber_town");
  assert.equal(compatibleKits({ forest: 1 })[0]!.id, "pale_elven");
});

test("kit fit is 0..1, zero only when forbidden, and every known kit is reachable", () => {
  for (const id of KIT_IDS) {
    let best = 0;
    for (const f of BIOME_FAMILIES) {
      const v = kitFit(id, { [f]: 1 });
      assert.ok(v >= 0 && v <= 1, `${id} ${f}`);
      best = Math.max(best, v);
    }
    assert.ok(best >= 0.75, `${id} has no home biome (${best})`);
  }
  assert.equal(kitFit("not_a_kit", { plains: 1 }), 0);
  assert.equal(kitFit("constructor", { plains: 1 }), 0);
  assert.equal(kitFit("timber_town", {}), 0.5);
  assert.equal(kitFit("sunlit_sandstone", {}), 0);
  assert.equal(kitFit("timber_town", { plains: NaN, forest: -1 }), 0.5);
  assert.ok(kitFit("timber_town", { desert: 1 }) > 0, "soft kits never drop to zero");
});

test("brute force over biome mixes: arid kits need an arid majority, never in a green-dominated site", () => {
  const families: BiomeFamily[] = ["plains", "forest", "taiga", "snow", "desert", "badlands", "jungle", "savanna", "swamp", "mountain", "coast", "cherry", "ocean", "mushroom"];
  const arid = new Set<BiomeFamily>(["desert", "badlands", "savanna"]);
  let checked = 0;
  for (const a of families) for (const b of families) for (let w = 0; w <= 10; w++) {
    const raw: FamilyShares = {};
    raw[a] = (raw[a] ?? 0) + w / 10;
    raw[b] = (raw[b] ?? 0) + (10 - w) / 10;
    const s = normalizeShares(raw);
    const aridShare = [...arid].reduce((sum, f) => sum + (s[f] ?? 0), 0), greenShare = GREEN.reduce((sum, f) => sum + (s[f] ?? 0), 0);
    for (const kit of ARID_KITS) {
      const fit = kitFit(kit, s);
      if (aridShare < 0.4 - 1e-9 || greenShare >= aridShare - 1e-9) assert.equal(fit, 0, `${kit} ${JSON.stringify(s)}`);
      else assert.ok(fit > 0, `${kit} ${JSON.stringify(s)}`);
    }
    if (arid.has(dominantFamily(s)) && aridShare >= 0.6) assert.ok(!ARID_TOP_FORBIDDEN.includes(compatibleKits(s)[0]!.id), JSON.stringify(s));
    checked++;
  }
  assert.ok(checked > 1000);
});

test("compatibleKits is sorted, honours minFit, and is never empty", () => {
  const all: FamilyShares[] = [...BIOME_FAMILIES.map(f => ({ [f]: 1 }) as FamilyShares), {}, { other: 1 }, { plains: NaN }, { plains: 0.5, desert: 0.5 }];
  for (const m of all) {
    for (const minFit of [0, 0.3, 0.6, 0.95, 1, 2, NaN, -1]) {
      const kits = compatibleKits(m, minFit);
      assert.ok(kits.length >= 1, `${JSON.stringify(m)} ${minFit}`);
      for (let i = 1; i < kits.length; i++) assert.ok(kits[i - 1]!.fit >= kits[i]!.fit, "sorted by fit desc");
      for (const k of kits) assert.ok(KIT_IDS.includes(k.id) && k.fit > 0 && k.fit <= 1);
    }
    assert.ok(compatibleKits(m).every(k => k.fit >= 0.3 - 1e-9) || compatibleKits(m).length <= 3);
  }
  assert.ok(compatibleKits({ plains: 1 }, 0.7).every(k => k.fit >= 0.7));
  // nothing reaches 0.99 for an ocean+plains blend, so the best three come back instead
  const fallback = compatibleKits({ ocean: 0.5, plains: 0.5 }, 0.99);
  assert.equal(fallback.length, 3);
  assert.ok(fallback[0]!.fit >= fallback[2]!.fit);
  assert.deepEqual(compatibleKits({ plains: 1 }), compatibleKits({ plains: 1 }, 0.3));
  assert.equal(new Set(compatibleKits({ plains: 1 }, 0).map(k => k.id)).size, compatibleKits({ plains: 1 }, 0).length);
});

test("kitMismatch explains forbidden and poor kits in German and stays silent for good ones", () => {
  const gate = kitMismatch("sunlit_sandstone", { plains: 0.7, desert: 0.3 });
  assert.ok(gate && gate.includes("Sandsteinstadt") && gate.includes("gesperrt") && gate.includes("Wüste") && gate.includes("Ebene 70 %") && gate.includes("40 %"), String(gate));
  const jungle = kitMismatch("jungle_ruin", { savanna: 1 });
  assert.ok(jungle && jungle.includes("Dschungelstadt") && jungle.includes("Dschungel und Sumpf"), String(jungle));
  const bamboo = kitMismatch("bamboo_grove", { plains: 1 });
  assert.ok(bamboo && bamboo.includes("oder"), String(bamboo));
  const greenOutweighs = kitMismatch("terracotta_mesa", { plains: 0.6, badlands: 0.4 });
  assert.ok(greenOutweighs && greenOutweighs.includes("grünen Biome"), String(greenOutweighs));
  assert.match(kitMismatch("deep_dwarven", { plains: 1 })!, /passt kaum.*Passung 15 %/);
  assert.match(kitMismatch("nordic", { desert: 1 })!, /passt nicht zu diesem Gelände/);
  assert.match(kitMismatch("prismarine_deep", {})!, /gesperrt.*unbekannt/);
  assert.equal(kitMismatch("timber_town", { plains: 1 }), undefined);
  assert.equal(kitMismatch("sunlit_sandstone", { desert: 1 }), undefined);
  assert.equal(kitMismatch("royal_marble", { desert: 0.5, plains: 0.5 }), undefined);
  assert.match(kitMismatch("nope<script>", { plains: 1 })!, /^Unbekannter Baukasten „nopescript“\.$/);
  // exactly the kits that fail or fit poorly are reported
  for (const id of KIT_IDS) for (const f of BIOME_FAMILIES) {
    const fit = kitFit(id, { [f]: 1 }), msg = kitMismatch(id, { [f]: 1 });
    assert.equal(msg === undefined, fit >= 0.25, `${id}/${f} fit ${fit}`);
  }
});

test("describeShares lists the largest families", () => {
  assert.equal(describeShares({ plains: 0.7, desert: 0.3 }), "Ebene 70 %, Wüste 30 %");
  assert.equal(describeShares({ plains: 0.4, forest: 0.3, taiga: 0.2, snow: 0.1 }), "Ebene 40 %, Wald 30 %, Taiga 20 %");
  assert.equal(describeShares({ plains: 0.4, forest: 0.3, taiga: 0.2, snow: 0.1 }, 1), "Ebene 40 %");
  assert.equal(describeShares({}), "unbekannt");
});
