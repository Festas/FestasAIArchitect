import { gzipSync } from "node:zlib";
import { formatState, validateState } from "@festas/city-planner";
import { validMaterialState, VoxelBuilder, type Voxel, type VoxelPlan } from "./geometry.js";
import { readLitematic } from "./litematic.js";
import {
  DEFAULT_SCHEMATIC_LIMITS, inflate, Reader, SCHEMATIC_DATA_VERSION, SchematicError, TAG, Writer,
  type Nbt, type RawSchematic, type SchematicInfo, type SchematicLimits
} from "./nbt.js";

export { DEFAULT_SCHEMATIC_LIMITS, SCHEMATIC_DATA_VERSION, SchematicError, type SchematicInfo, type SchematicLimits };

export type Rotation = 0 | 1 | 2 | 3;

export interface SchematicImport {
  info: SchematicInfo;
  plan: VoxelPlan;
  /** Palette entries that were dropped, by block name, with the number of blocks lost. */
  skipped: Record<string, number>;
  /** Blocks whose state changed on the way in (waterlogging removed, defaults filled, rotation applied). */
  adapted: number;
}

const dimension = (value: Nbt | undefined, label: string) => {
  if (typeof value !== "number") throw new SchematicError(`Missing ${label}`);
  const size = value & 0xffff;
  if (size < 1) throw new SchematicError(`${label} must be positive`);
  return size;
};

function child(map: Map<string, Nbt>, key: string) {
  return map.get(key);
}

/** Reads a Sponge (v1-3) or Litematica schematic. Block entities, biomes and entities are ignored. */
function readRaw(bytes: Uint8Array, limits: SchematicLimits): RawSchematic {
  const root = new Reader(inflate(bytes, limits)).root();
  return root.has("Regions") ? readLitematic(root, limits) : readSponge(root, limits);
}

function readSponge(root: Map<string, Nbt>, limits: SchematicLimits): RawSchematic {
  const wrapped = child(root, "Schematic");
  const schematic = wrapped instanceof Map ? wrapped : root;
  const version = child(schematic, "Version");
  if (version !== 1 && version !== 2 && version !== 3) throw new SchematicError("Unsupported or missing Sponge schematic version");
  const width = dimension(child(schematic, "Width"), "Width");
  const height = dimension(child(schematic, "Height"), "Height");
  const length = dimension(child(schematic, "Length"), "Length");
  if (width * height * length > limits.maxVolume) throw new SchematicError("The schematic volume is too large");
  const holder = version === 3 ? child(schematic, "Blocks") : schematic;
  if (!(holder instanceof Map)) throw new SchematicError("Missing block container");
  const paletteTag = child(holder, "Palette");
  const data = child(holder, version === 3 ? "Data" : "BlockData");
  if (!(paletteTag instanceof Map) || !(data instanceof Uint8Array)) throw new SchematicError("Missing block palette or data");
  if (paletteTag.size > limits.maxPalette) throw new SchematicError("The block palette is too large");
  const palette = new Map<number, string>();
  for (const [state, id] of paletteTag) {
    if (typeof id !== "number" || id < 0 || palette.has(id)) throw new SchematicError("Invalid palette index");
    palette.set(id, state);
  }
  const metadata = child(schematic, "Metadata");
  const name = metadata instanceof Map ? child(metadata, "Name") : undefined;
  const dataVersion = child(schematic, "DataVersion");
  const info: SchematicInfo = { format: "sponge", version, dataVersion: typeof dataVersion === "number" ? dataVersion : undefined, width, height, length,
    name: typeof name === "string" ? name.slice(0, 80) : undefined };
  return { info, palette, cells(visit) {
    const volume = width * height * length;
    let offset = 0;
    for (let index = 0; index < volume; index++) {
      let id = 0;
      let shift = 0;
      for (;;) {
        if (offset >= data.length) throw new SchematicError("The block data ends early");
        const byte = data[offset++]!;
        id += (byte & 0x7f) * 2 ** shift;
        shift += 7;
        if ((byte & 0x80) === 0) break;
        if (shift >= 35) throw new SchematicError("The block data holds an invalid number");
      }
      visit(id, index % width, Math.floor(index / (width * length)), Math.floor(index / width) % length);
    }
    if (offset !== data.length) throw new SchematicError("The block data is longer than the declared size");
  } };
}

/** The size and format of a schematic, without decoding any block. */
export function inspectSchematic(bytes: Uint8Array, limits: SchematicLimits = DEFAULT_SCHEMATIC_LIMITS): SchematicInfo {
  return readRaw(bytes, limits).info;
}

const CLOCKWISE = ["north", "east", "south", "west"];
const turn = (value: string, quarter: number) => {
  const index = CLOCKWISE.indexOf(value);
  return index < 0 ? value : CLOCKWISE[(index + quarter) % 4]!;
};

function rotateProperties(name: string, properties: Record<string, string>, quarter: number) {
  const next: Record<string, string> = { ...properties };
  if (properties.facing !== undefined) next.facing = turn(properties.facing, quarter);
  if (quarter % 2 === 1 && (properties.axis === "x" || properties.axis === "z")) next.axis = properties.axis === "x" ? "z" : "x";
  if (properties.rotation !== undefined) next.rotation = String((Number(properties.rotation) + 4 * quarter) % 16);
  const sides = CLOCKWISE.filter(side => properties[side] !== undefined);
  for (const side of sides) delete next[side];
  for (const side of sides) next[turn(side, quarter)] = properties[side]!;
  if (name.endsWith("rail") && properties.shape !== undefined) {
    const words = properties.shape.split("_");
    if (words[0] === "ascending") next.shape = `ascending_${turn(words[1]!, quarter)}`;
    else if (words.length === 2) {
      const rotated = words.map(word => turn(word, quarter));
      const northSouth = rotated.find(word => word === "north" || word === "south");
      const eastWest = rotated.find(word => word === "east" || word === "west");
      next.shape = northSouth && eastWest ? `${northSouth}_${eastWest}`
        : quarter % 2 ? (properties.shape === "north_south" ? "east_west" : "north_south") : properties.shape;
    }
  }
  return next;
}

type Resolved = { state: string; adapted: boolean } | { skip: string };

function resolve(raw: string, quarter: number): Resolved {
  const base = raw.split("[", 1)[0]!;
  if (/^minecraft:(?:cave_|void_)?air$/.test(base) || base === "minecraft:structure_void") return { skip: "" };
  try {
    const original = validateState(raw.replace("waterlogged=true", "waterlogged=false"));
    const rotated = quarter ? rotateProperties(original.name, original.properties, quarter) : original.properties;
    const canonical = validateState(formatState({ name: original.name, properties: rotated }));
    const state = formatState(canonical);
    if (!validMaterialState(state)) return { skip: base };
    return { state, adapted: state !== raw || quarter !== 0 };
  } catch {
    return { skip: base };
  }
}

/**
 * Turns a Sponge schematic into a voxel plan whose minimum corner is the origin. Only blocks the pipeline may
 * place survive: air, containers, redstone and unknown blocks are dropped and reported, never guessed.
 */
export function importSchematic(bytes: Uint8Array, options: { id?: string; kind?: string; rotation?: Rotation;
  limits?: Partial<SchematicLimits> } = {}): SchematicImport {
  const limits = { ...DEFAULT_SCHEMATIC_LIMITS, ...options.limits };
  const { info, palette, cells } = readRaw(bytes, limits);
  const quarter = options.rotation ?? 0;
  const { width, length } = info;
  const resolved = new Map<number, Resolved>();
  const skipped: Record<string, number> = {};
  const voxels = new Map<string, { position: [number, number, number]; state: string }>();
  let adapted = 0;
  cells((id, x, y, z) => {
    let entry = resolved.get(id);
    if (!entry) {
      const state = palette.get(id);
      if (state === undefined) throw new SchematicError("The block data references a missing palette entry");
      entry = resolve(state, quarter);
      resolved.set(id, entry);
    }
    if ("skip" in entry) {
      if (entry.skip) skipped[entry.skip] = (skipped[entry.skip] ?? 0) + 1;
      return;
    }
    const position: [number, number, number] = quarter === 0 ? [x, y, z] : quarter === 1 ? [length - 1 - z, y, x]
      : quarter === 2 ? [width - 1 - x, y, length - 1 - z] : [z, y, width - 1 - x];
    const at = position.join(",");
    if (!voxels.has(at)) {
      if (voxels.size >= limits.maxBlocks) throw new SchematicError("The schematic holds too many blocks");
      if (entry.adapted) adapted++;
    }
    voxels.set(at, { position, state: entry.state });
  });
  if (!voxels.size) throw new SchematicError("The schematic has no placeable blocks");
  const min = [Infinity, Infinity, Infinity];
  for (const { position } of voxels.values()) for (let axis = 0; axis < 3; axis++) min[axis] = Math.min(min[axis]!, position[axis]!);
  const id = (options.id ?? "schematic").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 64) || "schematic";
  const builder = new VoxelBuilder(id, options.kind ?? "schematic");
  for (const { position, state } of voxels.values()) builder.set([position[0] - min[0]!, position[1] - min[1]!, position[2] - min[2]!], state);
  return { info, plan: builder.finish(), skipped, adapted };
}

/** Block names that dominate the loss, largest first, for a short human-readable report. */
export function skippedSummary(skipped: Record<string, number>, limit = 8): string[] {
  return Object.entries(skipped).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit)
    .map(([name, count]) => `${name.replace(/^minecraft:/, "")}×${count}`);
}

function varint(value: number, into: number[]) {
  let rest = value;
  while (rest >= 0x80) { into.push((rest & 0x7f) | 0x80); rest = Math.floor(rest / 128); }
  into.push(rest);
}

/** Writes a gzipped Sponge v3 schematic that WorldEdit, FAWE and Litematica's converters read. */
export function exportSchematic(blocks: readonly Voxel[], meta: { name: string; author?: string; offset?: readonly [number, number, number] }): Uint8Array {
  const solid = blocks.filter(block => block.state !== "minecraft:air");
  if (!solid.length) throw new SchematicError("Nothing to export");
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const { position } of solid) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis]!, position[axis]!);
      max[axis] = Math.max(max[axis]!, position[axis]!);
    }
  }
  const [width, height, length] = [0, 1, 2].map(axis => max[axis]! - min[axis]! + 1) as [number, number, number];
  if (width > 0xffff || height > 0xffff || length > 0xffff) throw new SchematicError("Too large for the Sponge format");
  const palette = new Map<string, number>([["minecraft:air", 0]]);
  const indices = new Uint32Array(width * height * length);
  for (const { position, state } of solid) {
    const canonical = formatState(validateState(state));
    if (!palette.has(canonical)) palette.set(canonical, palette.size);
    indices[(position[1] - min[1]!) * width * length + (position[2] - min[2]!) * width + (position[0] - min[0]!)] = palette.get(canonical)!;
  }
  const encoded: number[] = [];
  for (const id of indices) varint(id, encoded);
  const writer = new Writer();
  writer.open("");
  writer.open("Schematic");
  writer.int("Version", 3);
  writer.int("DataVersion", SCHEMATIC_DATA_VERSION);
  writer.open("Metadata");
  writer.text("Name", meta.name.slice(0, 80));
  writer.text("Author", (meta.author ?? "Festas AI Architect").slice(0, 80));
  writer.long("Date", BigInt(Date.now()));
  writer.close();
  writer.short("Width", width);
  writer.short("Height", height);
  writer.short("Length", length);
  writer.intArray("Offset", [...(meta.offset ?? [0, 0, 0])]);
  writer.open("Blocks");
  writer.open("Palette");
  for (const [state, id] of palette) writer.int(state, id);
  writer.close();
  writer.byteArray("Data", Uint8Array.from(encoded));
  writer.emptyList("BlockEntities");
  writer.close();
  writer.close();
  writer.close();
  return gzipSync(writer.done(), { level: 9 });
}
