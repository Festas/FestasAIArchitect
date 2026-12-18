import type { StyleKit } from "../materials.js";
import { hash } from "../rng.js";
import type { VoxelWriter } from "../writer.js";
import { FLOWERS, leafState, logState, nameOf, plant } from "./common.js";
import type { PolyGeo } from "./geometry.js";

const PLANT_NAMES = new Set<string>(["short_grass", "fern", "tall_grass", "large_fern", ...FLOWERS]);

/** Removes grass tufts and flowers above a block that is about to become something else. */
export function clearPlants(w: VoxelWriter, x: number, y: number, z: number) {
  for (let dy = 1; dy <= 2; dy++) {
    const s = w.get(x, y + dy, z);
    if (s !== undefined && PLANT_NAMES.has(nameOf(s))) w.delete(x, y + dy, z);
  }
}

/** Flower species of the drift (about 5x5 blocks) around a column. */
export const flowerOf = (seed: number, x: number, z: number, size = 5) => FLOWERS[Math.floor(hash(seed ^ 0xf10, Math.floor(x / size), Math.floor(z / size)) * FLOWERS.length)]!;

/** Short grass, ferns and drifts of flowers on a grass block at (x,y,z): `grass` and `flower` are densities 0..1. */
export function tuft(w: VoxelWriter, x: number, y: number, z: number, seed: number, grass: number, flower: number, tall = 0) {
  const h = hash(seed ^ 0xf11, x, z);
  if (h < tall) plant(w, x, y + 1, z, hash(seed ^ 0xf12, x, z) < 0.25 ? "large_fern" : "tall_grass");
  else if (h < tall + grass) plant(w, x, y + 1, z, hash(seed ^ 0xf13, x, z) < 0.12 ? "fern" : "short_grass");
  else if (h < tall + grass + flower) plant(w, x, y + 1, z, flowerOf(seed, x, z));
}

/** Leaf species of hedges and vines for a kit: its first tree species. */
export const hedgeLeaves = (kit: StyleKit): string => kit.trees[0] ?? "oak";

/** One column of hedge: leaves on a log post or buried core; `h` rows high. */
export function hedge(w: VoxelWriter, x: number, y: number, z: number, h: number, kit: StyleKit, seed: number, post: boolean) {
  const species = hedgeLeaves(kit);
  if (post) w.set(x, y + 1, z, logState(kit.timber.log, "y"));
  for (let i = post ? 2 : 1; i <= h; i++) {
    if (i === h && h > 1 && hash(seed ^ 0xf14, x, z, i) < 0.28) continue;
    const name = hash(seed ^ 0xf15, x, z, i) < 0.1 && species !== "azalea" ? "azalea" : species;
    w.set(x, y + i, z, leafState(name, post ? 1 : 2));
  }
}

/** Outline walker: cumulative arc length of every polygon edge and the arc position nearest to a point. */
export class Outline {
  readonly cum: number[] = [0];
  constructor(readonly geo: PolyGeo) {
    const p = geo.poly;
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!;
      this.cum.push(this.cum[i]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
  }
  get length() { return this.cum[this.cum.length - 1]!; }
  arcAt(x: number, z: number): number {
    const p = this.geo.poly, px = x + 0.5, pz = z + 0.5;
    let best = Infinity, arc = 0;
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!, b = p[(i + 1) % p.length]!, dx = b[0] - a[0], dz = b[1] - a[1], l2 = dx * dx + dz * dz;
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / l2));
      const d = Math.hypot(px - (a[0] + dx * t), pz - (a[1] + dz * t));
      if (d < best) { best = d; arc = this.cum[i]! + t * Math.sqrt(l2); }
    }
    return arc;
  }
  /** Arc positions of `count` gate gaps spread irregularly around the outline. */
  gates(seed: number, count: number): number[] {
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(((i + 0.2 + hash(seed, 0xf20, i) * 0.6) / count) * this.length);
    return out;
  }
  nearGate(gates: readonly number[], arc: number, half: number) {
    return gates.some(g => Math.min(Math.abs(g - arc), this.length - Math.abs(g - arc)) <= half);
  }
}
