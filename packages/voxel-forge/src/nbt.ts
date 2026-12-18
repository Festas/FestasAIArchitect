import { gunzipSync } from "node:zlib";

/** Minecraft 1.21.4, the protocol every block state in this pipeline is validated against. */
export const SCHEMATIC_DATA_VERSION = 4189;

export interface SchematicInfo {
  /** Which family the file belongs to. */
  format: "sponge" | "litematic";
  /** Format version found in the file (Sponge 1-3, Litematica 5-7). */
  version: number;
  dataVersion: number | undefined;
  width: number;
  height: number;
  length: number;
  name: string | undefined;
}

/** A schematic in the shape every format shares: a palette of block states and a stream of cells that name one of them. */
export interface RawSchematic {
  info: SchematicInfo;
  palette: Map<number, string>;
  /** Calls `visit` once per stored cell, with coordinates relative to the box's minimum corner. */
  cells(visit: (id: number, x: number, y: number, z: number) => void): void;
}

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


export type Nbt = number | bigint | string | Uint8Array | Int32Array | BigInt64Array | Nbt[] | Map<string, Nbt>;

export const TAG = { End: 0, Byte: 1, Short: 2, Int: 3, Long: 4, Float: 5, Double: 6, ByteArray: 7, String: 8, List: 9, Compound: 10,
  IntArray: 11, LongArray: 12 } as const;
const MAX_NBT_DEPTH = 32;
/** The smallest encoding of one list element, so a hostile length cannot allocate more than the file can hold. */
const MIN_ELEMENT = [1, 1, 2, 4, 8, 4, 8, 4, 2, 5, 1, 4, 4];

export class Reader {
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

export function inflate(input: Uint8Array, limits: SchematicLimits): Uint8Array {
  if (input.length > limits.maxCompressedBytes) throw new SchematicError("The schematic file is too large");
  if (input.length < 2) throw new SchematicError("The schematic file is empty");
  if (input[0] !== 0x1f || input[1] !== 0x8b) return input;
  try {
    return gunzipSync(input, { maxOutputLength: limits.maxInflatedBytes });
  } catch {
    throw new SchematicError("The schematic is not valid gzip data or expands beyond the safety limit");
  }
}


export class Writer {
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
  /** Starts a list whose `count` items follow as bare payloads of `element`. */
  list(name: string, element: number, count: number) {
    this.tag(TAG.List, name);
    this.bytes(element);
    this.view(4, view => view.setInt32(0, count));
  }
  longArray(name: string, value: BigInt64Array) {
    this.tag(TAG.LongArray, name);
    this.view(4 + value.length * 8, view => {
      view.setInt32(0, value.length);
      value.forEach((item, n) => view.setBigInt64(4 + n * 8, item));
    });
  }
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

