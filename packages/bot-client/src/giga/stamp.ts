import { randomUUID } from "node:crypto";
import { NO_WATER, type Bounds, type Heightfield, type MasterPlan, type PlanRaster } from "@festas/masterplan";
import { encodeStamp, STAMP_MAX_BLOCKS, type BuildStampRequest, type StampBlock } from "@festas/shared";
import { buildPackage } from "./packages.js";
import { paperState } from "../project-batch.js";
import type { WorldReader } from "./read.js";

/** A request above this many blocks is split: it stays far below the bridge's own limit and its Redis reply cap. */
export const STAMP_SOFT_MAX = Math.min(STAMP_MAX_BLOCKS, 90_000);

const AIR = "minecraft:air";

interface Surface { top: string; under: string; deep: string; plant?: string }
const GRASS: Surface = { top: "grass_block", under: "dirt", deep: "stone", plant: "short_grass" };
/** What the ground of a biome is made of, in the order the generator lays it; only used to model the terrain. */
const SURFACES: [RegExp, Surface][] = [
  [/ice_spikes|frozen_peaks|jagged_peaks|snowy_slopes|grove/, { top: "snow_block", under: "snow_block", deep: "stone" }],
  [/snowy|frozen/, { top: "grass_block", under: "dirt", deep: "stone", plant: "snow" }],
  [/desert/, { top: "sand", under: "sand", deep: "sandstone" }],
  [/badlands|mesa/, { top: "red_sand", under: "terracotta", deep: "terracotta" }],
  [/beach|river|ocean|shore/, { top: "sand", under: "sand", deep: "stone" }],
  [/mushroom/, { top: "mycelium", under: "dirt", deep: "stone" }],
  [/stony|windswept|peaks|slopes/, { top: "stone", under: "stone", deep: "stone" }],
  [/old_growth|taiga/, { top: "podzol", under: "dirt", deep: "stone", plant: "fern" }]
];

/**
 * A reader over the surveyed terrain: natural ground by biome, trees as leaves up to the measured canopy, water up
 * to its surface and one layer of ground cover on dry grassland. The planner compiles a tile against it exactly as it
 * would against the loaded chunks, so the stamp needs neither the bot nor the chunks nearby. Blocks the model does not
 * know (an odd flower, a bee nest) are met by the bridge, which only replaces what it may.
 */
export function terrainReader(hf: Heightfield): WorldReader {
  const surfaces = new Map<number, Surface>();
  const surfaceOf = (i: number): Surface => {
    const id = hf.biome[i]!;
    let surface = surfaces.get(id);
    if (!surface) {
      const name = hf.biomes[id] ?? "minecraft:plains";
      surface = SURFACES.find(([pattern]) => pattern.test(name))?.[1] ?? GRASS;
      surfaces.set(id, surface);
    }
    return surface;
  };
  const block = (x: number, y: number, z: number): string | undefined => {
    if (!hf.inside(x, z)) return undefined;
    const i = hf.index(x, z);
    const ground = hf.ground[i]!, water = hf.water[i]!, canopy = hf.canopy[i]!;
    if (y > ground) {
      if (water !== NO_WATER && y <= water) return "minecraft:water";
      if (canopy > 0 && y <= ground + canopy) return "minecraft:oak_leaves";
      if (y === ground + 1 && water === NO_WATER) {
        const plant = surfaceOf(i).plant;
        return plant ? `minecraft:${plant}` : AIR;
      }
      return AIR;
    }
    const surface = surfaceOf(i);
    return `minecraft:${y === ground ? surface.top : y >= ground - 3 ? surface.under : surface.deep}`;
  };
  return {
    block,
    name: (x, y, z) => block(x, y, z)?.replace(/^minecraft:/, ""),
    exact: block,
    biome: (x, _y, z) => hf.inside(x, z) ? hf.biomeAt(x, z) : undefined
  };
}

export type StampTile = { kind: "empty" } | { kind: "ready"; blocks: StampBlock[]; wet: number; artificial: number };

/** The blocks of one plan rectangle in apply order (terraform, fabric, structures, details; clearing before building). */
export function stampTile(input: { plan: MasterPlan; raster: PlanRaster; hf: Heightfield; rect: Bounds }): StampTile {
  const outcome = buildPackage({ ...input, reader: terrainReader(input.hf), tolerateUnloaded: true });
  if (outcome.kind !== "ready") return { kind: "empty" };
  return { kind: "ready", blocks: outcome.blocks.map(b => ({ position: [b.position[0], b.position[1], b.position[2]] as [number, number, number], state: b.state })),
    wet: outcome.wet, artificial: outcome.artificial };
}

/**
 * A ready-to-send bridge request; throws RangeError when the blocks cannot be packed (too many, too wide, too many states).
 * The states go out under the server's names: one the live registry does not know (chain became iron_chain) is not in
 * the bridge's allowlist, and a single such palette entry makes the bridge turn the whole tile away.
 */
export function stampRequest(world: string, blocks: readonly StampBlock[], now: number): BuildStampRequest {
  return {
    schemaVersion: 4, requestId: randomUUID(), jobId: randomUUID(), deadline: new Date(now + 280_000).toISOString(),
    operation: "build.stamp", world, ...encodeStamp(blocks.map(block => {
      const state = paperState(block.state);
      return state === block.state ? block : { position: block.position, state };
    }))
  };
}

/** What the bridge did with one stamp; `failed` carries its error code (and the bridge's message) when the stamp did not run to the end. */
export interface StampOutcome { applied: number; skipped: number; refused: number; failed?: string; detail?: string }

/**
 * Why the bridge turned a stamp away, as one fixed word for the logs. The bridge's messages are fixed sentences, so the
 * word never carries a name or a coordinate.
 */
export function denialSlug(detail: string | undefined): string {
  const text = (detail ?? "").toLowerCase();
  if (text.includes("allowlist")) return "allowlist";
  if (text.includes("palette entry") || text.includes("unknown or missing") || text.includes("schema version")) return "schema";
  if (text.includes("block state is invalid")) return "invalid-state";
  if (text.includes("not placeable")) return "unplaceable";
  if (text.includes("interactive")) return "interactive";
  if (text.includes("unique")) return "duplicate";
  if (text.includes("actor")) return "no-actor";
  if (text.startsWith("stamp data") || text.includes("coordinates") || text.includes("palette index")) return "data";
  return "other";
}

/**
 * A tile counts as built when the bridge refused next to nothing: a few blocks always resist (a bee nest in a tree, a
 * player's torch), and resending the whole tile would not change that.
 */
export function tileSettled(outcome: StampOutcome, sent: number): boolean {
  return outcome.failed === undefined && outcome.refused <= Math.max(8, Math.round(sent * 0.004));
}
