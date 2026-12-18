import { gunzipSync, gzipSync } from "node:zlib";
import { formatState, validateState } from "@festas/city-planner";
import { validMaterialState, VoxelBuilder, type Voxel, type VoxelPlan } from "./geometry.js";

/** Minecraft 1.21.4, the protocol every block state in this pipeline is validated against. */
export const SCHEMATIC_DATA_VERSION = 4189;

export interface SchematicLimits {
  maxCompressedBytes: number;
  maxInflatedBytes: number;
  /** Declared width * height * length. */
  maxVolume: number;
  maxPalette: number;
  /** Non-air blocks that survive filtering; a VoxelPlan holds at most 262,144. */
  maxBlocks: number;
}

export const DEFAULT_SCHEMATIC_LIMITS: SchematicLimits = {
  maxCompressedBytes: 256 * 1024,
  maxInflatedBytes: 16 * 1024 * 1024,
  maxVolume: 4_194_304,
  maxPalette: 4_096,
  maxBlocks: 262_144
};

export class SchematicError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchematicError";
  }
}

export type Rotation = 0 | 1 | 2 | 3;

export interface SchematicInfo {
  /** Sponge format version found in the file. */
  version: 1 | 2 | 3;
  dataVersion: number | undefined;
  width: number;
  height: number;
  length: number;
  name: string | undefined;
}

export interface SchematicImport {
  info: SchematicInfo;
  plan: VoxelPlan;
  /** Palette entries that were dropped, by block name, with the number of blocks lost. */
  skipped: Record<string, number>;
  /** Blocks whose state changed on the way in (waterlogging removed, defaults filled, rotation applied). */
  adapted: number;
}

type Nbt = number | bigint | string | Uint8Array | Int32Array | BigInt64Array | Nbt[] | Map<string, Nbt>;

const TAG = { End: 0, Byte: 1, Short: 2, Int: 3, Long: 4, Float: 5, Double: 6, ByteArray: 7, String: 8, List: 9, Compound: 10,
  IntArray: 11, LongArray: 12 } as const;
const MAX_NBT_DEPTH = 32;
/** The smallest encoding of one list element, so a hostile length cannot allocate more than the file can hold. */
const MIN_ELEMENT = [1, 1, 2, 4, 8, 4, 8, 4, 2, 5, 1, 4, 4];

class Reader {
  private position = 0;
  private readonly view: DataView;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private need(count: number) {
    if (count < 0 || this.position + count > this.bytes.length) throw new SchematicError("Truncated NBT data");
  }

  u8() { this.need(1); return this.bytes[this.position++]!; }
  i8() { this.need(1); return this.view.getInt8(this.position++); }
  i16() { this.need(2); const v = this.view.getInt16(this.position); this.position += 2; return v; }
  u16() { this.need(2); const v = this.view.getUint16(this.position); this.position += 2; return v; }
  i32() { this.need(4); const v = this.view.getInt32(this.position); this.position += 4; return v; }
  i64() { this.need(8); const v = this.view.getBigInt64(this.position); this.position += 8; return v; }
  f32() { this.need(4); const v = this.view.getFloat32(this.position); this.position += 4; return v; }
  f64() { this.need(8); const v = this.view.getFloat64(this.position); this.position += 8; return v; }
  take(count: number) { this.need(count); const slice = this.bytes.subarray(this.position, this.position + count); this.position += count; return slice; }
  remaining() { return this.bytes.length - this.position; }

  string() {
    return new TextDecoder("utf-8", { fatal: false }).decode(this.take(this.u16()));
  }

  length(elementSize: number) {
    const count = this.i32();
    if (count < 0 || count * elementSize > this.remaining()) throw new SchematicError("Invalid NBT length");
    return count;
  }

  payload(type: number, depth: number): Nbt {
    if (depth > MAX_NBT_DEPTH) throw new SchematicError("NBT nesting is too deep");
    switch (type) {
      case TAG.Byte: return this.i8();
      case TAG.Short: return this.i16();
      case TAG.Int: return this.i32();
      case TAG.Long: return this.i64();
      case TAG.Float: return this.f32();
      case TAG.Double: return this.f64();
      case TAG.ByteArray: return this.take(this.length(1));
      case TAG.String: return this.string();
      case TAG.IntArray: {
        const count = this.length(4);
        const values = new Int32Array(count);
        for (let n = 0; n < count; n++) values[n] = this.i32();
        return values;
      }
      case TAG.LongArray: {
        const count = this.length(8);
        const values = new BigInt64Array(count);
        for (let n = 0; n < count; n++) values[n] = this.i64();
        return values;
      }
      case TAG.List: {
        const element = this.u8();
        if (element > TAG.LongArray) throw new SchematicError("Unknown NBT list type");
        const count = this.length(MIN_ELEMENT[element] ?? 1);
        if (element === TAG.End && count > 0) throw new SchematicError("Invalid NBT list");
        const items: Nbt[] = [];
        for (let n = 0; n < count; n++) items.push(this.payload(element, depth + 1));
        return items;
      }
      case TAG.Compound: {
        const entries = new Map<string, Nbt>();
        for (;;) {
          const child = this.u8();
          if (child === TAG.End) return entries;
          if (child > TAG.LongArray) throw new SchematicError("Unknown NBT tag");
          const name = this.string();
          entries.set(name, this.payload(child, depth + 1));
        }
      }
      default: throw new SchematicError("Unknown NBT tag");
    }
  }

  root(): Map<string, Nbt> {
    if (this.u8() !== TAG.Compound) throw new SchematicError("A schematic must start with a compound tag");
    this.string();
    const value = this.payload(TAG.Compound, 0);
    return value as Map<string, Nbt>;
  }
}

function inflate(input: Uint8Array, limits: SchematicLimits): Uint8Array {
  if (input.length > limits.maxCompressedBytes) throw new SchematicError("The schematic file is too large");
  if (input.length < 2) throw new SchematicError("The schematic file is empty");
  if (input[0] !== 0x1f || input[1] !== 0x8b) return input;
  try {
    return gunzipSync(input, { maxOutputLength: limits.maxInflatedBytes });
  } catch {
    throw new SchematicError("The schematic is not valid gzip data or expands beyond the safety limit");
  }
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

interface RawSchematic {
  info: SchematicInfo;
  palette: Map<number, string>;
  data: Uint8Array;
}

/** Reads Sponge schematic versions 1, 2 and 3. Block entities, biomes and entities are ignored. */
function readRaw(bytes: Uint8Array, limits: SchematicLimits): RawSchematic {
  const root = new Reader(inflate(bytes, limits)).root();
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
  return { info: { version, dataVersion: typeof dataVersion === "number" ? dataVersion : undefined, width, height, length,
    name: typeof name === "string" ? name.slice(0, 80) : undefined }, palette, data };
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
  const { info, palette, data } = readRaw(bytes, limits);
  const quarter = options.rotation ?? 0;
  const { width, height, length } = info;
  const volume = width * height * length;
  const resolved = new Map<number, Resolved>();
  const skipped: Record<string, number> = {};
  const voxels: Array<{ position: [number, number, number]; state: string }> = [];
  let adapted = 0;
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
    let entry = resolved.get(id);
    if (!entry) {
      const state = palette.get(id);
      if (state === undefined) throw new SchematicError("The block data references a missing palette entry");
      entry = resolve(state, quarter);
      resolved.set(id, entry);
    }
    if ("skip" in entry) {
      if (entry.skip) skipped[entry.skip] = (skipped[entry.skip] ?? 0) + 1;
      continue;
    }
    if (voxels.length >= limits.maxBlocks) throw new SchematicError("The schematic holds too many blocks");
    const x = index % width;
    const z = Math.floor(index / width) % length;
    const y = Math.floor(index / (width * length));
    if (entry.adapted) adapted++;
    voxels.push({ position: quarter === 0 ? [x, y, z] : quarter === 1 ? [length - 1 - z, y, x]
      : quarter === 2 ? [width - 1 - x, y, length - 1 - z] : [z, y, width - 1 - x], state: entry.state });
  }
  if (offset !== data.length) throw new SchematicError("The block data is longer than the declared size");
  if (!voxels.length) throw new SchematicError("The schematic has no placeable blocks");
  const min = [Infinity, Infinity, Infinity];
  for (const { position } of voxels) for (let axis = 0; axis < 3; axis++) min[axis] = Math.min(min[axis]!, position[axis]!);
  const id = (options.id ?? "schematic").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 64) || "schematic";
  const builder = new VoxelBuilder(id, options.kind ?? "schematic");
  for (const { position, state } of voxels) builder.set([position[0] - min[0]!, position[1] - min[1]!, position[2] - min[2]!], state);
  return { info, plan: builder.finish(), skipped, adapted };
}

/** Block names that dominate the loss, largest first, for a short human-readable report. */
export function skippedSummary(skipped: Record<string, number>, limit = 8): string[] {
  return Object.entries(skipped).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit)
    .map(([name, count]) => `${name.replace(/^minecraft:/, "")}×${count}`);
}

class Writer {
  private chunks: Uint8Array[] = [];

  private bytes(...values: number[]) { this.chunks.push(Uint8Array.from(values)); }
  private view(size: number, write: (view: DataView) => void) {
    const buffer = new Uint8Array(size);
    write(new DataView(buffer.buffer));
    this.chunks.push(buffer);
  }
  tag(type: number, name: string) { this.bytes(type); this.string(name); }
  string(value: string) {
    const encoded = new TextEncoder().encode(value);
    if (encoded.length > 0xffff) throw new SchematicError("A text value is too long");
    this.view(2, view => view.setUint16(0, encoded.length));
    this.chunks.push(encoded);
  }
  short(name: string, value: number) { this.tag(TAG.Short, name); this.view(2, view => view.setInt16(0, value)); }
  int(name: string, value: number) { this.tag(TAG.Int, name); this.view(4, view => view.setInt32(0, value)); }
  long(name: string, value: bigint) { this.tag(TAG.Long, name); this.view(8, view => view.setBigInt64(0, value)); }
  text(name: string, value: string) { this.tag(TAG.String, name); this.string(value); }
  byteArray(name: string, value: Uint8Array) {
    this.tag(TAG.ByteArray, name);
    this.view(4, view => view.setInt32(0, value.length));
    this.chunks.push(value);
  }
  intArray(name: string, value: number[]) {
    this.tag(TAG.IntArray, name);
    this.view(4 + value.length * 4, view => {
      view.setInt32(0, value.length);
      value.forEach((item, n) => view.setInt32(4 + n * 4, item));
    });
  }
  emptyList(name: string) { this.tag(TAG.List, name); this.bytes(TAG.End, 0, 0, 0, 0); }
  open(name: string) { this.tag(TAG.Compound, name); }
  close() { this.bytes(TAG.End); }
  done() {
    const size = this.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const output = new Uint8Array(size);
    let at = 0;
    for (const chunk of this.chunks) { output.set(chunk, at); at += chunk.length; }
    return output;
  }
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
