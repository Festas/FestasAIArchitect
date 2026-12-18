import type { CompileCtx } from "../ctx.js";
import type { GroveEl } from "../plan.js";
import { fbm, smoothstep } from "../noise.js";
import { grassBlock } from "../prims.js";
import { hash } from "../rng.js";
import { clipToWindow, FLOWERS, indexOfElement, logState, mc, plant, rngAt, seedFor, wet } from "./common.js";
import { clearPlants, flowerOf } from "./flora.js";
import { treeRoomAt } from "./furniture.js";
import { polyGeoOf } from "./geometry.js";
import { plantTree } from "./trees.js";

const DAMP = new Set(["dark_oak", "pale_oak", "jungle", "mangrove", "azalea"]);

/** Ground character of a biome: arid ground is left alone, cold ground gets podzol. */
function climate(biome: string): "arid" | "cold" | "mild" {
  if (/desert|badlands|beach|savanna|stony|windswept_savanna/.test(biome)) return "arid";
  if (/taiga|snow|frozen|grove|ice|peaks/.test(biome)) return "cold";
  return "mild";
}

/**
 * Woodland: trees on a jittered hex lattice (dense or sparse by `density`), species in patches, clearings with flowers,
 * thinner and smaller trees toward the edge, forest floor, ferns, bushes, fallen logs and mossy boulders.
 */
export function compileGrove(el: GroveEl, ctx: CompileCtx): void {
  const idx = indexOfElement(ctx, el);
  if (idx < 0) return;
  const geo = polyGeoOf(el), clip = clipToWindow(ctx.w, geo.bounds, 6);
  if (!clip) return;
  const seed = seedFor(ctx.plan.seed, el.id), w = ctx.w, n = el.species.length;
  const spacing = 2.8 + 7.2 * Math.pow(1 - el.density, 1.35), clearThreshold = 0.66 - el.clearings * 0.2;
  const clearing = (x: number, z: number) => smoothstep(clearThreshold, clearThreshold + 0.06, fbm(seed ^ 0x201, x, z, 20, 2));
  const speciesAt = (x: number, z: number) => {
    if (n === 1) return el.species[0]!;
    const u = fbm(seed ^ 0x202, x, z, 28, 2) + (hash(seed ^ 0x203, x, z) - 0.5) * 0.05;
    return el.species[Math.min(n - 1, Math.max(0, Math.floor(smoothstep(0.32, 0.68, u) * n)))]!;
  };
  const mineAt = (x: number, z: number) => ctx.owner(x, z) === idx && !wet(ctx, x, z);

  for (let x = clip.x0; x <= clip.x1; x++) for (let z = clip.z0; z <= clip.z1; z++) {
    if (!mineAt(x, z)) continue;
    const sd = geo.sdf(x, z);
    if (sd > 0) continue;
    const arid = climate(ctx.hf.biomeAt(x, z)), c = clearing(x, z);
    const y = ctx.ground(x, z), h = hash(seed ^ 0x204, x, z);
    if (arid === "arid") continue;
    const species = speciesAt(x, z), damp = DAMP.has(species), n1 = fbm(seed ^ 0x205, x, z, 7, 2);
    clearPlants(w, x, y, z);
    let floor = "grass_block";
    if (arid === "cold" || species === "spruce") floor = n1 > 0.52 ? "podzol" : h < 0.08 ? "coarse_dirt" : "grass_block";
    else if (damp && n1 > 0.58) floor = h < 0.55 ? "moss_block" : "grass_block";
    else if (n1 > 0.74) floor = "podzol";
    else if (h < 0.025) floor = "coarse_dirt";
    if (species === "dark_oak" && n1 > 0.64 && c < 0.5) floor = "rooted_dirt";
    w.set(x, y, z, floor === "grass_block" ? grassBlock : mc(floor));
    const shade = 1 - c;
    const p = hash(seed ^ 0x206, x, z);
    if (c > 0.35) {
      if (p < 0.5 * c) plant(w, x, y + 1, z, hash(seed ^ 0x207, x, z) < 0.55 ? flowerOf(seed, x, z, 4) : "short_grass");
      else if (p < 0.6 * c + 0.12) plant(w, x, y + 1, z, p < 0.57 * c + 0.1 ? "tall_grass" : "short_grass");
    } else if (floor !== "rooted_dirt") {
      if (p < 0.16 * shade) plant(w, x, y + 1, z, damp || arid === "cold" || p < 0.04 ? (p < 0.015 ? "large_fern" : "fern") : "short_grass");
      else if (p < 0.16 * shade + 0.025) plant(w, x, y + 1, z, FLOWERS[Math.floor(hash(seed ^ 0x208, Math.floor(x / 7), Math.floor(z / 7)) * FLOWERS.length)]!);
    }
  }

  // trees
  const rowH = spacing * 0.866, margin = 17;
  for (let j = Math.floor((clip.z0 - margin) / rowH) - 1; j <= Math.ceil((clip.z1 + margin) / rowH); j++) {
    for (let i = Math.floor((clip.x0 - margin) / spacing) - 1; i <= Math.ceil((clip.x1 + margin) / spacing); i++) {
      const x = Math.floor((i + (j & 1) * 0.5) * spacing + (hash(seed, 0x211, i, j) - 0.5) * spacing * 0.85);
      const z = Math.floor(j * rowH + (hash(seed, 0x212, i, j) - 0.5) * spacing * 0.7);
      if (!mineAt(x, z)) continue;
      const sd = geo.sdf(x, z);
      if (sd > -1.2) continue;
      const edge = Math.min(1, (-sd - 1) / 7), c = clearing(x, z);
      if (hash(seed, 0x213, i, j) > (0.4 + 0.6 * edge) * (1 - c * 0.97)) continue;
      const species = speciesAt(x, z), room = treeRoomAt(geo.bounds, x, z, species);
      if (room < 0) continue;
      const wild = hash(seed, 0x214, i, j), base = 0.3 + wild * 0.6, size = Math.min(room, base * (0.55 + 0.45 * edge) * (1 - 0.22 * el.density));
      const young = hash(seed, 0x215, i, j) < 0.1 && species !== "azalea";
      const y = ctx.ground(x, z);
      plantTree(w, young ? "azalea" : species, x, y, z, rngAt(seed, 0x216, i, j), young ? Math.min(0.9, 0.3 + wild * 0.5) : size);
    }
  }

  // fallen logs and boulders
  const pl = 19;
  for (let gx = Math.floor((clip.x0 - 5) / pl); gx <= Math.ceil((clip.x1 + 5) / pl); gx++) for (let gz = Math.floor((clip.z0 - 5) / pl); gz <= Math.ceil((clip.z1 + 5) / pl); gz++) {
    const kind = hash(seed, 0x221, gx, gz);
    if (kind > 0.45) continue;
    const x = Math.floor((gx + hash(seed, 0x222, gx, gz)) * pl), z = Math.floor((gz + hash(seed, 0x223, gx, gz)) * pl);
    if (geo.sdf(x, z) > -4 || !mineAt(x, z) || climate(ctx.hf.biomeAt(x, z)) === "arid") continue;
    const rng = rngAt(seed, 0x224, gx, gz);
    const species = speciesAt(x, z);
    if (kind < 0.25) {
      const axis = rng.chance(0.5) ? "x" : "z", len = rng.int(3, 5), [ax, az] = axis === "x" ? [1, 0] : [0, 1], logName = species === "azalea" ? "oak_log" : `${species}_log`;
      for (let k = 0; k < len; k++) {
        const bx = x + ax * k, bz = z + az * k;
        if (!mineAt(bx, bz)) break;
        const gy = ctx.ground(bx, bz);
        clearPlants(w, bx, gy, bz);
        w.set(bx, gy + 1, bz, logState(logName, axis));
        if (rng.chance(0.4)) plant(w, bx + az, gy + 1, bz + ax, "fern");
      }
    } else {
      const cells: [number, number][] = [[0, 0], [1, 0], [0, 1], [-1, 0]].slice(0, rng.int(1, 4)) as [number, number][];
      for (const [dx, dz] of cells) {
        if (!mineAt(x + dx, z + dz)) continue;
        const gy = ctx.ground(x + dx, z + dz);
        clearPlants(w, x + dx, gy, z + dz);
        w.set(x + dx, gy + 1, z + dz, mc(rng.chance(0.6) ? "mossy_cobblestone" : "cobblestone"));
      }
    }
  }
}
