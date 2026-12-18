import { deflateSync, inflateSync } from "node:zlib";
import { clamp, fbm, ridged, smoothstep, valueNoise } from "./noise.js";
import type { Bounds, V2 } from "./geo.js";

export const NO_WATER = -32768;
export const SEA_LEVEL = 63;

/**
 * Macro terrain model: for every block column of a rectangle the height of the natural ground (trees and plants
 * excluded), the water surface, the biome and an estimate of canopy height. The scout fills it from loaded chunks;
 * everything in the planner reads it, never the live world.
 */
export class Heightfield {
  readonly ground: Int16Array;
  readonly water: Int16Array;
  readonly biome: Uint8Array;
  readonly canopy: Uint8Array;
  /** 1 where the column was actually measured. */
  readonly known: Uint8Array;
  readonly biomes: string[] = [];

  constructor(readonly minX: number, readonly minZ: number, readonly width: number, readonly depth: number) {
    if (!(width > 0 && depth > 0 && width * depth <= 4_200_000)) throw new RangeError("Heightfield size is invalid");
    const n = width * depth;
    this.ground = new Int16Array(n);
    this.water = new Int16Array(n).fill(NO_WATER);
    this.biome = new Uint8Array(n);
    this.canopy = new Uint8Array(n);
    this.known = new Uint8Array(n);
  }

  get maxX() { return this.minX + this.width - 1; }
  get maxZ() { return this.minZ + this.depth - 1; }
  get bounds(): Bounds { return { minX: this.minX, minZ: this.minZ, maxX: this.maxX, maxZ: this.maxZ }; }
  inside(x: number, z: number) { return x >= this.minX && x <= this.maxX && z >= this.minZ && z <= this.maxZ; }
  index(x: number, z: number) {
    const i = Math.min(this.width - 1, Math.max(0, Math.floor(x) - this.minX));
    const k = Math.min(this.depth - 1, Math.max(0, Math.floor(z) - this.minZ));
    return k * this.width + i;
  }
  groundAt(x: number, z: number) { return this.ground[this.index(x, z)]!; }
  waterAt(x: number, z: number): number | undefined { const w = this.water[this.index(x, z)]!; return w === NO_WATER ? undefined : w; }
  /** Water depth above the ground, 0 on dry land. */
  depthAt(x: number, z: number) { const w = this.waterAt(x, z); return w === undefined ? 0 : Math.max(0, w - this.groundAt(x, z) + 1); }
  wetAt(x: number, z: number) { return this.depthAt(x, z) > 0; }
  biomeAt(x: number, z: number) { return this.biomes[this.biome[this.index(x, z)]!] ?? "minecraft:plains"; }
  canopyAt(x: number, z: number) { return this.canopy[this.index(x, z)]!; }
  isKnown(x: number, z: number) { return this.inside(x, z) && this.known[this.index(x, z)] === 1; }

  biomeId(name: string) {
    let i = this.biomes.indexOf(name);
    if (i < 0) {
      if (this.biomes.length >= 255) return 0;
      i = this.biomes.push(name) - 1;
    }
    return i;
  }
  set(x: number, z: number, ground: number, water: number | undefined, biome: string, canopy = 0) {
    if (!this.inside(x, z)) return;
    const i = this.index(x, z);
    this.ground[i] = ground;
    this.water[i] = water === undefined ? NO_WATER : water;
    this.biome[i] = this.biomeId(biome);
    this.canopy[i] = clamp(Math.round(canopy), 0, 255);
    this.known[i] = 1;
  }

  /** Bilinear height at fractional coordinates (block centres sit at +0.5). */
  sample(x: number, z: number): number {
    const fx = x - 0.5, fz = z - 0.5;
    const x0 = Math.floor(fx), z0 = Math.floor(fz), u = fx - x0, v = fz - z0;
    const a = this.groundAt(x0, z0), b = this.groundAt(x0 + 1, z0), c = this.groundAt(x0, z0 + 1), d = this.groundAt(x0 + 1, z0 + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  /** Rise per block, central differences over `r` blocks. */
  gradient(x: number, z: number, r = 2): V2 {
    return [(this.groundAt(x + r, z) - this.groundAt(x - r, z)) / (2 * r), (this.groundAt(x, z + r) - this.groundAt(x, z - r)) / (2 * r)];
  }
  slope(x: number, z: number, r = 2) { const g = this.gradient(x, z, r); return Math.hypot(g[0], g[1]); }

  /** Aggregate statistics of an area, used by site scoring and by the critique. */
  stats(b: Bounds, step = 2) {
    let n = 0, sum = 0, sum2 = 0, min = Infinity, max = -Infinity, wet = 0, slopeSum = 0, steep = 0, trees = 0, unknown = 0;
    const biomes = new Map<string, number>();
    for (let x = Math.max(this.minX, Math.floor(b.minX)); x <= Math.min(this.maxX, Math.ceil(b.maxX)); x += step) {
      for (let z = Math.max(this.minZ, Math.floor(b.minZ)); z <= Math.min(this.maxZ, Math.ceil(b.maxZ)); z += step) {
        if (!this.isKnown(x, z)) { unknown++; continue; }
        const h = this.groundAt(x, z), s = this.slope(x, z);
        n++; sum += h; sum2 += h * h; min = Math.min(min, h); max = Math.max(max, h);
        if (this.wetAt(x, z)) wet++;
        slopeSum += s;
        if (s > 0.9) steep++;
        if (this.canopyAt(x, z) > 2) trees++;
        const name = this.biomeAt(x, z);
        biomes.set(name, (biomes.get(name) ?? 0) + 1);
      }
    }
    const mean = n ? sum / n : 0;
    return {
      samples: n, unknown, min: n ? min : 0, max: n ? max : 0, mean, deviation: n ? Math.sqrt(Math.max(0, sum2 / n - mean * mean)) : 0,
      wet: n ? wet / n : 0, slope: n ? slopeSum / n : 0, steep: n ? steep / n : 0, forest: n ? trees / n : 0,
      biomes: [...biomes].sort((p, q) => q[1] - p[1]).map(([name, count]) => ({ name, share: count / Math.max(1, n) }))
    };
  }

  clone(): Heightfield {
    const c = new Heightfield(this.minX, this.minZ, this.width, this.depth);
    c.ground.set(this.ground); c.water.set(this.water); c.biome.set(this.biome); c.canopy.set(this.canopy); c.known.set(this.known);
    c.biomes.push(...this.biomes);
    return c;
  }

  /**
   * Give every unmeasured column the values of its nearest measured neighbour (breadth-first), so planners see no
   * holes. `known` stays 0 for those columns, so they can still be told apart. Returns how many were filled.
   */
  fillUnknown(maxPasses = 600): number {
    const n = this.width * this.depth;
    const has = new Uint8Array(this.known);
    let missing = 0;
    for (let i = 0; i < n; i++) if (!has[i]) missing++;
    if (missing === n) return 0;
    let filled = 0;
    for (let pass = 0; pass < maxPasses && missing > 0; pass++) {
      const snapshot = has.slice();
      for (let z = 0; z < this.depth; z++) for (let x = 0; x < this.width; x++) {
        const i = z * this.width + x;
        if (snapshot[i]) continue;
        let source = -1;
        for (let dz = -1; dz <= 1 && source < 0; dz++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, zz = z + dz;
          if (xx < 0 || zz < 0 || xx >= this.width || zz >= this.depth) continue;
          const j = zz * this.width + xx;
          if (snapshot[j]) { source = j; break; }
        }
        if (source < 0) continue;
        this.ground[i] = this.ground[source]!; this.water[i] = this.water[source]!;
        this.biome[i] = this.biome[source]!; this.canopy[i] = this.canopy[source]!;
        has[i] = 1; missing--; filled++;
      }
    }
    return filled;
  }

  /** Compact, deflated binary form for SQLite. */
  serialize(): string {
    const header = Buffer.from(JSON.stringify({ v: 1, minX: this.minX, minZ: this.minZ, w: this.width, d: this.depth, biomes: this.biomes }));
    const len = Buffer.alloc(4);
    len.writeUInt32LE(header.length);
    const body = Buffer.concat([
      len, header,
      Buffer.from(this.ground.buffer, this.ground.byteOffset, this.ground.byteLength),
      Buffer.from(this.water.buffer, this.water.byteOffset, this.water.byteLength),
      this.biome, this.canopy, this.known
    ]);
    return deflateSync(body, { level: 6 }).toString("base64");
  }
  static deserialize(text: string): Heightfield {
    const raw = inflateSync(Buffer.from(text, "base64"));
    const headerLength = raw.readUInt32LE(0);
    const header = JSON.parse(raw.subarray(4, 4 + headerLength).toString("utf8")) as { v: number; minX: number; minZ: number; w: number; d: number; biomes: string[] };
    if (header.v !== 1) throw new Error("Unknown heightfield version");
    const hf = new Heightfield(header.minX, header.minZ, header.w, header.d);
    const n = header.w * header.d;
    let at = 4 + headerLength;
    const take = (bytes: number) => { const part = raw.subarray(at, at + bytes); if (part.length !== bytes) throw new Error("Truncated heightfield"); at += bytes; return part; };
    const i16 = (bytes: Buffer) => new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length));
    hf.ground.set(i16(take(n * 2)));
    hf.water.set(i16(take(n * 2)));
    hf.biome.set(take(n));
    hf.canopy.set(take(n));
    hf.known.set(take(n));
    hf.biomes.push(...header.biomes);
    return hf;
  }

  /** A believable test landscape; deterministic per seed. Used by tests, previews and the offline planner. */
  static synthetic(opts: { seed: number; minX: number; minZ: number; width: number; depth: number;
    preset?: "plains" | "hills" | "valley" | "coast" | "mountain" | "river" | "forest" | "flat"; sea?: number }): Heightfield {
    const { seed, minX, minZ, width, depth } = opts, preset = opts.preset ?? "hills", sea = opts.sea ?? SEA_LEVEL;
    const hf = new Heightfield(minX, minZ, width, depth);
    const cx = minX + width / 2, cz = minZ + depth / 2;
    for (let x = minX; x < minX + width; x++) for (let z = minZ; z < minZ + depth; z++) {
      let h: number;
      switch (preset) {
        case "flat": h = sea + 6; break;
        case "plains": h = sea + 4 + fbm(seed, x, z, 90, 4) * 8; break;
        case "forest": h = sea + 5 + fbm(seed, x, z, 70, 4) * 14; break;
        case "mountain": h = sea + 6 + ridged(seed, x, z, 160, 5) * 70 * smoothstep(0, 1, fbm(seed + 9, x, z, 260, 2)); break;
        case "coast": {
          const shore = (x - cx) / (width / 2);
          h = sea + 2 + (shore + 0.5 + (fbm(seed, x, z, 80, 3) - 0.5) * 0.6) * 20 + fbm(seed + 5, x, z, 40, 3) * 5;
          break;
        }
        case "valley": {
          const across = Math.abs((z - cz) / (depth / 2));
          h = sea + 3 + across * across * 38 + fbm(seed, x, z, 60, 4) * 12;
          break;
        }
        case "river": {
          const meander = cz + Math.sin((x - minX) / 70 + seed % 7) * 34 + (valueNoise(seed, x, 0, 50) - 0.5) * 40;
          const d = Math.abs(z - meander);
          h = sea + 6 + fbm(seed, x, z, 80, 4) * 14 - Math.max(0, 1 - d / 16) * 12;
          break;
        }
        default: h = sea + 6 + fbm(seed, x, z, 80, 5) * 34 + ridged(seed + 3, x, z, 40, 3) * 6;
      }
      const ground = Math.round(h);
      const wet = ground < sea;
      const trees = (preset === "forest" ? 0.55 : preset === "plains" ? 0.04 : 0.2) > valueNoise(seed + 77, x, z, 38) * 0.9 + 0.05 ? 5 + Math.floor(valueNoise(seed + 78, x, z, 3) * 6) : 0;
      const biome = wet ? "minecraft:river" : ground > sea + 58 ? "minecraft:stony_peaks" : trees ? "minecraft:forest" : "minecraft:plains";
      hf.set(x, z, ground, wet ? sea - 1 : undefined, biome, wet ? 0 : trees);
    }
    return hf;
  }
}
