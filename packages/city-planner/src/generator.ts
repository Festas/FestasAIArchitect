import { z } from "zod";
import {
  blueprintPackageSchema, blueprintProtocolVersion, voxelIndex, type BlueprintPackage, type Position,
} from "@festas/shared";
import { airState, normalizeModel, validateState } from "./block-states.js";

const optionsSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  kind: z.enum(["house", "tower", "bridge", "fountain", "garden", "lantern", "fence", "road", "bench"]),
  style: z.enum(["warm-stone", "timber-and-stone", "light-plaster", "red-brick", "cool-stone"]),
  width: z.int().min(5).max(16),
  depth: z.int().min(5).max(16),
  height: z.int().min(4).max(12),
});

export type GeneratorOptions = z.input<typeof optionsSchema>;
export type TemplateKind = GeneratorOptions["kind"];
export type GeneratedTemplate = {
  options: GeneratorOptions;
  metadata: {
    id: string;
    footprint: [number, number];
    tags: string[];
    style: GeneratorOptions["style"];
    license: "NOASSERTION";
  };
  blueprint: BlueprintPackage;
};

const styles = {
  "warm-stone": { wall: "minecraft:sandstone", accent: "minecraft:cut_sandstone", floor: "minecraft:cobblestone", fence: "minecraft:oak_fence" },
  "timber-and-stone": { wall: "minecraft:oak_planks", accent: "minecraft:oak_log", floor: "minecraft:cobblestone", fence: "minecraft:oak_fence" },
  "light-plaster": { wall: "minecraft:calcite", accent: "minecraft:smooth_quartz", floor: "minecraft:stone", fence: "minecraft:birch_fence" },
  "red-brick": { wall: "minecraft:bricks", accent: "minecraft:stone_bricks", floor: "minecraft:stone", fence: "minecraft:spruce_fence" },
  "cool-stone": { wall: "minecraft:stone_bricks", accent: "minecraft:cobblestone", floor: "minecraft:stone", fence: "minecraft:spruce_fence" },
} as const;

/** Creates an offline blueprint; registration and verification do not authorize any world action. */
export function generateTemplate(input: GeneratorOptions): GeneratedTemplate {
  const options = optionsSchema.parse(input);
  const { id, kind, style, width: w, depth: d, height: h } = options;
  const palette = styles[style];
  const size: Position = [w, h, d];
  const states = Array(w * h * d).fill(validateState(airState)) as ReturnType<typeof validateState>[];
  const cache = new Map<string, ReturnType<typeof validateState>>();
  function set(x: number, y: number, z: number, state: string) {
    if (!cache.has(state)) cache.set(state, validateState(state));
    states[voxelIndex(size, [x, y, z])] = cache.get(state)!;
  }
  const midX = Math.floor(w / 2), midZ = Math.floor(d / 2);
  const connectors: BlueprintPackage["blueprint"]["connectors"] = [];

  if (kind === "house" || kind === "tower") {
    for (let x = 0; x < w; x++) for (let z = 1; z < d; z++) {
      for (let y = 0; y < h; y++) {
        const edge = x === 0 || x === w - 1 || z === 1 || z === d - 1;
        if (y === 0 || y === h - 1 || edge) {
          set(x, y, z, y === 0 ? palette.floor : kind === "tower" && (x === 0 || x === w - 1) && (z === 1 || z === d - 1) ? palette.accent : palette.wall);
        }
      }
    }
    set(midX, 0, 1, "minecraft:oak_door[facing=north,half=lower]");
    set(midX, 1, 1, "minecraft:oak_door[facing=north,half=upper]");
    connectors.push({ type: "entrance", position: [midX, 0, 0], facing: "north", groundOffsetY: 0 });
  } else if (kind === "bridge") {
    for (let x = 0; x < w; x++) for (let z = midZ - 1; z <= midZ + 1; z++) {
      set(x, 0, z, palette.floor);
      if (z !== midZ) set(x, 1, z, palette.fence);
    }
  } else if (kind === "fountain") {
    for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
      if (x === 0 || x === w - 1 || z === 0 || z === d - 1) set(x, 0, z, palette.floor);
    }
    for (let y = 0; y < Math.min(h, 3); y++) set(midX, y, midZ, palette.accent);
  } else if (kind === "garden") {
    for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
      set(x, 0, z, x === midX || z === midZ ? palette.floor : "minecraft:grass_block");
      if (x % 2 === 0 && z % 2 === 0 && x !== midX && z !== midZ) set(x, 1, z, "minecraft:oak_leaves");
    }
  } else if (kind === "lantern") {
    for (let y = 0; y < h - 1; y++) set(midX, y, midZ, palette.accent);
    set(midX, h - 1, midZ, "minecraft:lantern[hanging=false]");
  } else if (kind === "fence") {
    for (let x = 0; x < w; x++) {
      set(x, 0, midZ, palette.floor);
      set(x, 1, midZ, palette.fence);
    }
  } else if (kind === "road") {
    for (let x = 0; x < w; x++) for (let z = 0; z < d; z++) {
      set(x, 0, z, z === 0 || z === d - 1 ? palette.accent : palette.floor);
    }
  } else {
    for (let x = 1; x < w - 1; x++) {
      set(x, 0, midZ, palette.floor);
      set(x, 1, midZ, palette.wall);
      set(x, 0, midZ + 1, palette.floor);
      set(x, 1, midZ + 1, palette.accent);
    }
  }

  const normalized = normalizeModel(size, states);
  const blueprint = blueprintPackageSchema.parse({
    blueprint: { schemaVersion: 1, id, protocolVersion: blueprintProtocolVersion, connectors, functionalAnchors: [], billOfMaterials: normalized.billOfMaterials },
    model: normalized.model,
  });
  return { options, metadata: { id, footprint: [w, d], tags: [kind], style, license: "NOASSERTION" }, blueprint };
}
