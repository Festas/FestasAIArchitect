import { gzipSync } from "node:zlib";
import { formatState, validateState } from "@festas/city-planner";
import type { Voxel } from "./geometry.js";
import { SCHEMATIC_DATA_VERSION, SchematicError, TAG, Writer, type Nbt, type RawSchematic, type SchematicInfo, type SchematicLimits } from "./nbt.js";

/** Litematica 0.10+ writes 6; 7 changed only how block entities are stored, and block entities are ignored here. */
const FIRST_FLAT_VERSION = 5;
const LAST_KNOWN_VERSION = 7;
const MAX_REGIONS = 64;
/** Palette ids wider than this cannot occur: the palette limit is far below 2^24. */
const MAX_BITS = 24;

type Vec = [number, number, number];

function whole(value: Nbt | undefined, label: string) {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new SchematicError(`Missing ${label}`);
  return value;
}

function vector(value: Nbt | undefined, label: string): Vec {
  if (!(value instanceof Map)) throw new SchematicError(`Missing ${label}`);
  return [whole(value.get("x"), `${label}.x`), whole(value.get("y"), `${label}.y`), whole(value.get("z"), `${label}.z`)];
}

const bitLength = (value: number) => value <= 0 ? 0 : 32 - Math.clz32(value);
/** Litematica packs every id into the fewest bits that hold the palette, but never fewer than two. */
export const litematicBits = (paletteSize: number) => Math.max(2, bitLength(paletteSize - 1));

function stateText(entry: Nbt): string {
  if (!(entry instanceof Map)) throw new SchematicError("Invalid block state palette entry");
  const name = entry.get("Name");
  if (typeof name !== "string" || !name) throw new SchematicError("Invalid block state palette entry");
  const properties = entry.get("Properties");
  if (!(properties instanceof Map) || !properties.size) return name;
  const pairs: string[] = [];
  for (const [key, value] of properties) {
    if (typeof value !== "string") throw new SchematicError("Invalid block state property");
    pairs.push(`${key}=${value}`);
  }
  return `${name}[${pairs.join(",")}]`;
}

interface Region {
  /** Minimum corner in schematic coordinates, whatever the signs of the stored size. */
  min: Vec;
  size: Vec;
  /** Each cell's palette id, already mapped onto the shared palette. */
  ids: Uint32Array;
}

function readRegion(name: string, tag: Nbt, shared: Map<string, number>, limits: SchematicLimits): Region {
  if (!(tag instanceof Map)) throw new SchematicError(`Region ${name} is not a compound`);
  const position = vector(tag.get("Position"), "Position");
  const stored = vector(tag.get("Size"), "Size");
  if (stored.some(value => value === 0 || Math.abs(value) > limits.maxVolume)) throw new SchematicError("A region has an invalid size");
  const size = stored.map(Math.abs) as Vec;
  const volume = size[0] * size[1] * size[2];
  if (volume > limits.maxVolume) throw new SchematicError("The schematic volume is too large");
  // A negative size grows the region backwards from its position.
  const min = position.map((value, axis) => value + (stored[axis]! < 0 ? stored[axis]! + 1 : 0)) as Vec;
  const paletteTag = tag.get("BlockStatePalette");
  const packed = tag.get("BlockStates");
  if (!Array.isArray(paletteTag) || !(packed instanceof BigInt64Array)) throw new SchematicError("Missing block palette or data");
  if (!paletteTag.length) throw new SchematicError("The block palette is empty");
  if (paletteTag.length > limits.maxPalette) throw new SchematicError("The block palette is too large");
  const local = paletteTag.map(entry => {
    const text = stateText(entry);
    let id = shared.get(text);
    if (id === undefined) {
      if (shared.size >= limits.maxPalette) throw new SchematicError("The block palette is too large");
      id = shared.size;
      shared.set(text, id);
    }
    return id;
  });
  const bits = litematicBits(paletteTag.length);
  if (bits > MAX_BITS) throw new SchematicError("The block palette is too large");
  if (packed.length * 64 < volume * bits) throw new SchematicError("The block data ends early");
  // The packed stream is little-endian bit order; reading it as 32-bit words lets a value straddle two words but never three.
  const words = new Uint32Array(packed.length * 2);
  for (let n = 0; n < packed.length; n++) {
    const value = BigInt.asUintN(64, packed[n]!);
    words[2 * n] = Number(value & 0xffffffffn);
    words[2 * n + 1] = Number(value >> 32n);
  }
  const mask = 2 ** bits - 1;
  const ids = new Uint32Array(volume);
  for (let index = 0; index < volume; index++) {
    const bit = index * bits;
    const word = bit >>> 5;
    const shift = bit & 31;
    let value = words[word]! >>> shift;
    if (shift + bits > 32) value |= words[word + 1]! << (32 - shift);
    const id = (value >>> 0) & mask;
    if (id >= local.length) throw new SchematicError("The block data references a missing palette entry");
    ids[index] = local[id]!;
  }
  return { min, size, ids };
}

/**
 * Reads a Litematica file (`.litematic`, versions 5 to 7). All regions are laid into one box at their stored offsets,
 * so a multi-region build keeps its shape. Entities, block entities and ticks are ignored.
 */
export function readLitematic(root: Map<string, Nbt>, limits: SchematicLimits): RawSchematic {
  const version = root.get("Version");
  if (typeof version !== "number" || version < FIRST_FLAT_VERSION || version > LAST_KNOWN_VERSION) {
    throw new SchematicError("Unsupported or missing Litematica version");
  }
  const regionsTag = root.get("Regions");
  if (!(regionsTag instanceof Map) || !regionsTag.size) throw new SchematicError("The litematic holds no regions");
  if (regionsTag.size > MAX_REGIONS) throw new SchematicError("The litematic holds too many regions");
  const shared = new Map<string, number>();
  const regions = [...regionsTag].map(([name, tag]) => readRegion(name, tag, shared, limits));
  const low = [0, 1, 2].map(axis => Math.min(...regions.map(region => region.min[axis]!))) as Vec;
  const high = [0, 1, 2].map(axis => Math.max(...regions.map(region => region.min[axis]! + region.size[axis]! - 1))) as Vec;
  const [width, height, length] = [0, 1, 2].map(axis => high[axis]! - low[axis]! + 1) as Vec;
  if (width * height * length > limits.maxVolume) throw new SchematicError("The schematic volume is too large");
  const metadata = root.get("Metadata");
  const name = metadata instanceof Map ? metadata.get("Name") : undefined;
  const dataVersion = root.get("MinecraftDataVersion");
  const info: SchematicInfo = { format: "litematic", version, dataVersion: typeof dataVersion === "number" ? dataVersion : undefined,
    width, height, length, name: typeof name === "string" && name ? name.slice(0, 80) : undefined };
  const palette = new Map<number, string>([...shared].map(([state, id]) => [id, state]));
  return { info, palette, cells(visit) {
    for (const { min, size, ids } of regions) {
      const [dx, dy, dz] = [min[0] - low[0], min[1] - low[1], min[2] - low[2]];
      for (let y = 0, index = 0; y < size[1]; y++) for (let z = 0; z < size[2]; z++) for (let x = 0; x < size[0]; x++, index++) {
        visit(ids[index]!, dx + x, dy + y, dz + z);
      }
    }
  } };
}

/** Writes a gzipped single-region Litematica v6 file, readable by Litematica, Syncmatica and the common converters. */
export function exportLitematic(blocks: readonly Voxel[], meta: { name: string; author?: string; description?: string }): Uint8Array {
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
  const [width, height, length] = [0, 1, 2].map(axis => max[axis]! - min[axis]! + 1) as Vec;
  const volume = width * height * length;
  if (volume > 0x3fffffff || Math.max(width, height, length) > 0xffff) throw new SchematicError("Too large for the Litematica format");
  const palette = new Map<string, { name: string; properties: Record<string, string> }>([["minecraft:air", { name: "minecraft:air", properties: {} }]]);
  const order = new Map<string, number>([["minecraft:air", 0]]);
  const indices = new Uint32Array(volume);
  for (const { position, state } of solid) {
    const checked = validateState(state);
    const canonical = formatState(checked);
    if (!order.has(canonical)) {
      order.set(canonical, order.size);
      palette.set(canonical, { name: checked.name, properties: { ...checked.properties } });
    }
    indices[((position[1] - min[1]!) * length + (position[2] - min[2]!)) * width + (position[0] - min[0]!)] = order.get(canonical)!;
  }
  const bits = litematicBits(order.size);
  const words = new Uint32Array(Math.ceil(volume * bits / 64) * 2);
  for (let index = 0; index < volume; index++) {
    const value = indices[index]!;
    if (!value) continue;
    const bit = index * bits;
    const word = bit >>> 5;
    const shift = bit & 31;
    words[word] |= value << shift;
    if (shift + bits > 32) words[word + 1] |= value >>> (32 - shift);
  }
  const longs = new BigInt64Array(words.length / 2);
  for (let n = 0; n < longs.length; n++) longs[n] = (BigInt(words[2 * n + 1]!) << 32n) | BigInt(words[2 * n]!);
  const now = BigInt(Date.now());
  const vec = (writer: Writer, label: string, [x, y, z]: Vec) => {
    writer.open(label);
    writer.int("x", x);
    writer.int("y", y);
    writer.int("z", z);
    writer.close();
  };
  const writer = new Writer();
  writer.open("");
  writer.open("Metadata");
  writer.text("Author", (meta.author ?? "Festas AI Architect").slice(0, 80));
  writer.text("Description", (meta.description ?? "").slice(0, 200));
  vec(writer, "EnclosingSize", [width, height, length]);
  writer.text("Name", meta.name.slice(0, 80));
  writer.int("RegionCount", 1);
  writer.long("TimeCreated", now);
  writer.long("TimeModified", now);
  writer.int("TotalBlocks", solid.length);
  writer.int("TotalVolume", volume);
  writer.close();
  writer.open("Regions");
  writer.open(meta.name.slice(0, 80) || "Main");
  writer.list("BlockStatePalette", TAG.Compound, palette.size);
  for (const { name, properties } of palette.values()) {
    writer.text("Name", name);
    const keys = Object.keys(properties).sort();
    if (keys.length) {
      writer.open("Properties");
      for (const key of keys) writer.text(key, properties[key]!);
      writer.close();
    }
    writer.close();
  }
  writer.longArray("BlockStates", longs);
  writer.emptyList("Entities");
  writer.emptyList("PendingBlockTicks");
  writer.emptyList("PendingFluidTicks");
  vec(writer, "Position", [0, 0, 0]);
  vec(writer, "Size", [width, height, length]);
  writer.emptyList("TileEntities");
  writer.close();
  writer.close();
  writer.int("MinecraftDataVersion", SCHEMATIC_DATA_VERSION);
  writer.int("SubVersion", 1);
  writer.int("Version", 6);
  writer.close();
  return gzipSync(writer.done(), { level: 9 });
}
