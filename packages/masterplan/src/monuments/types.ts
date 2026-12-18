import type { V2 } from "../geo.js";
import type { StyleKit } from "../materials.js";
import { Rng } from "../rng.js";
import type { Site } from "./site.js";

export type Scalar = number | string | boolean;
export type RawParams = Record<string, Scalar>;

/**
 * Reads monument parameters. A key present in the raw parameters is clamped into its range; a missing key takes the
 * seeded draw (or the explicit `gen` value). The draw is always consumed, so the random stream does not depend on which
 * keys were supplied and stored parameters resolve to the same design again.
 */
export class Reader {
  constructor(readonly raw: RawParams, readonly rng: Rng, readonly kit: StyleKit) {}
  num(key: string, lo: number, hi: number, gen?: number): number {
    const v = this.raw[key];
    const g = gen ?? this.rng.range(lo, hi);
    const x = typeof v === "number" && Number.isFinite(v) ? v : g;
    return Math.min(hi, Math.max(lo, x));
  }
  int(key: string, lo: number, hi: number, gen?: number): number { return Math.round(this.num(key, lo, hi, gen === undefined ? this.rng.int(lo, hi) : gen)); }
  /** Odd integer in range, handy for widths that need a centre column. */
  odd(key: string, lo: number, hi: number, gen?: number): number {
    const v = this.int(key, lo, hi, gen);
    return v % 2 === 0 ? (v + 1 <= hi ? v + 1 : v - 1) : v;
  }
  pick<T extends string>(key: string, options: readonly T[], gen?: T): T {
    const v = this.raw[key], g = gen ?? this.rng.pick(options);
    return typeof v === "string" && (options as readonly string[]).includes(v) ? v as T : g;
  }
  bool(key: string, chance: number): boolean {
    const v = this.raw[key], g = this.rng.chance(chance);
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return v !== 0;
    return g;
  }
}

/** Static description and behaviour of one monument kind. `P` must be a flat record so it can live in `el.params`. */
export interface KindSpec<P extends Record<string, Scalar> = Record<string, Scalar>> {
  id: string;
  blurb: string;
  size: { min: number; def: number; max: number };
  /** Complete, clamped parameters from partial input (draws from the reader for missing keys). */
  resolve(r: Reader, size: number): P;
  /** Footprint polygon around the local origin (x = across, z = depth, front towards +z), covering everything built. */
  outline(p: P): V2[];
  /** Highest block above the floor, at least 1. */
  height(p: P): number;
  build(s: Site, p: P): void;
}
