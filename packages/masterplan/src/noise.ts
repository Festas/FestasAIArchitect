import { hash } from "./rng.js";

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Smooth value noise in [0,1); `scale` is the feature size in blocks. */
export function valueNoise(seed: number, x: number, z: number, scale: number): number {
  const fx = x / scale, fz = z / scale;
  const x0 = Math.floor(fx), z0 = Math.floor(fz);
  const u = smooth(fx - x0), v = smooth(fz - z0);
  const a = hash(seed, x0, z0), b = hash(seed, x0 + 1, z0), c = hash(seed, x0, z0 + 1), d = hash(seed, x0 + 1, z0 + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Fractal sum of value noise, normalised to [0,1). */
export function fbm(seed: number, x: number, z: number, scale: number, octaves = 4, gain = 0.5): number {
  let amplitude = 1, total = 0, norm = 0, s = scale;
  for (let o = 0; o < octaves; o++) {
    total += amplitude * valueNoise(seed + o * 101, x, z, s);
    norm += amplitude;
    amplitude *= gain;
    s /= 2;
    if (s < 1) break;
  }
  return total / norm;
}

/** Ridged variant: sharp crests, good for mountain ranges and cliff lines. */
export function ridged(seed: number, x: number, z: number, scale: number, octaves = 4): number {
  let amplitude = 1, total = 0, norm = 0, s = scale;
  for (let o = 0; o < octaves; o++) {
    total += amplitude * (1 - Math.abs(valueNoise(seed + o * 211, x, z, s) * 2 - 1));
    norm += amplitude;
    amplitude *= 0.5;
    s /= 2;
    if (s < 1) break;
  }
  return total / norm;
}

/** Domain-warped point: the displacement makes straight lines wander like grown ones. */
export function warp(seed: number, x: number, z: number, amount: number, scale: number): [number, number] {
  return [
    x + (valueNoise(seed ^ 0x51, x, z, scale) - 0.5) * 2 * amount,
    z + (valueNoise(seed ^ 0xa3, x + 71.3, z - 19.7, scale) - 0.5) * 2 * amount
  ];
}

export const smoothstep = (edge0: number, edge1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0 || 1)));
  return t * t * (3 - 2 * t);
};
export const clamp = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v;
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
