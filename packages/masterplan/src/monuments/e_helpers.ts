import type { V2 } from "../geo.js";
import { mixAt, type Mix, type StyleKit } from "../materials.js";
import { hash } from "../rng.js";
import { valueNoise } from "../noise.js";
import type { Site } from "./site.js";

export const TAU = Math.PI * 2;
export const baseOf = (state: string) => state.slice(state.indexOf(":") + 1).replace(/\[.*$/, "");
const mix = (...items: [string, number][]): Mix[] => items.map(([block, w]) => ({ block, w }));
export const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v;

/** Smooth low-frequency noise in [0,1) that does not depend on the tile. */
export const drift = (s: Site, x: number, z: number, scale: number, salt = 0) => valueNoise(s.seed + salt, x, z, scale);

/** Rough natural stone of a kit for standing stones, boulders and ruins. */
export function rockMix(kit: StyleKit): Mix[] {
  const id = kit.id;
  if (/sandstone/.test(id)) return mix(["sandstone", 4], ["smooth_sandstone", 2], ["andesite", 1], ["tuff", 1]);
  if (/mesa/.test(id)) return mix(["red_sandstone", 3], ["terracotta", 2], ["sandstone", 2], ["brown_terracotta", 1], ["andesite", 1]);
  if (/dark|dwarven/.test(id)) return mix(["blackstone", 3], ["cobbled_deepslate", 3], ["tuff", 1], ["andesite", 1]);
  if (/jungle|bamboo/.test(id)) return mix(["mossy_cobblestone", 4], ["cobblestone", 2], ["stone", 2], ["andesite", 1], ["mossy_stone_bricks", 1]);
  if (/marble|elven|quartz/.test(id)) return mix(["diorite", 3], ["calcite", 2], ["andesite", 2], ["stone", 2], ["tuff", 1]);
  if (/prismarine/.test(id)) return mix(["stone", 3], ["andesite", 2], ["cobblestone", 2], ["dark_prismarine", 1]);
  return mix(["stone", 4], ["andesite", 3], ["cobblestone", 2], ["mossy_cobblestone", 1], ["tuff", 1]);
}

const PLANTABLE = new Set(["grass_block", "dirt", "coarse_dirt", "podzol", "moss_block", "rooted_dirt"]);
const FLORA = mix(["short_grass", 12], ["fern", 3], ["dandelion", 0.5], ["poppy", 0.5], ["azure_bluet", 0.5], ["oxeye_daisy", 0.5], ["cornflower", 0.4], ["allium", 0.3], ["lily_of_the_valley", 0.5]);

/** Grass or a flower on top of a soft ground block (y is the height of the plant). Skipped on anything else. */
export function flora(s: Site, x: number, y: number, z: number, density: number): void {
  const below = s.stateAt(x, y - 1, z);
  if (below === undefined || !PLANTABLE.has(baseOf(below)) || s.stateAt(x, y, z) !== undefined) return;
  if (hash(s.seed, x, z, 771) >= density) return;
  const kind = mixAt(FLORA, hash(s.seed, x, z, 772));
  s.on("detail", () => { s.put(x, y, z, `minecraft:${kind}`); });
}

/**
 * Signed distance from a point to an ellipse with semi-axes (ea, eb) about the origin (negative inside): Newton
 * iterations on the nearest point's angle, so rows of seats keep a constant width round a flat ellipse.
 */
export const ellipseSd = (a: number, b: number, ea: number, eb: number): number => ellipseNear(a, b, ea, eb).sd;

/** Nearest point of an ellipse: signed distance, its parametric angle `t` (point = (ea cos t, eb sin t)) and the local radius of curvature. */
export function ellipseNear(a: number, b: number, ea: number, eb: number): { sd: number; t: number; rho: number } {
  const x = Math.abs(a), y = Math.abs(b);
  const inside = (x / ea) ** 2 + (y / eb) ** 2 < 1;
  const full = (t0: number) => Math.atan2(b < 0 ? -Math.sin(t0) : Math.sin(t0), a < 0 ? -Math.cos(t0) : Math.cos(t0));
  if (Math.abs(ea - eb) < 1e-6) return { sd: Math.hypot(a, b) - ea, t: Math.atan2(b, a), rho: ea };
  let t = Math.atan2(y * ea, x * eb);
  const k = ea * ea - eb * eb;
  for (let i = 0; i < 7; i++) {
    const c = Math.cos(t), sn = Math.sin(t);
    const f = k * c * sn - x * ea * sn + y * eb * c;
    const df = k * (c * c - sn * sn) - x * ea * c - y * eb * sn;
    if (Math.abs(df) < 1e-9) break;
    t = Math.min(Math.PI / 2, Math.max(0, t - f / df));
  }
  const d = Math.hypot(x - ea * Math.cos(t), y - eb * Math.sin(t));
  const w = Math.hypot(ea * Math.sin(t), eb * Math.cos(t));
  return { sd: inside ? -d : d, t: full(t), rho: w * w * w / (ea * eb) };
}

export interface RingPoint { a: number; b: number; /** Outward unit normal. */ na: number; nb: number; /** Parametric angle on the base ellipse. */ phi: number; /** Arc length from the first sample. */ s: number }

/** Dense samples of the curve at distance `off` outside an ellipse about (ca, cb), with arc length: place things evenly with `at`. */
export function ellipseRing(ea: number, eb: number, off: number, ca = 0, cb = 0, n = 720) {
  const pts: RingPoint[] = [];
  let acc = 0;
  for (let i = 0; i <= n; i++) {
    const phi = i * TAU / n;
    const nx = Math.cos(phi) / ea, nz = Math.sin(phi) / eb, nl = Math.hypot(nx, nz), na = nx / nl, nb = nz / nl;
    const a = ca + Math.cos(phi) * ea + na * off, b = cb + Math.sin(phi) * eb + nb * off;
    if (i > 0) acc += Math.hypot(a - pts[i - 1]!.a, b - pts[i - 1]!.b);
    pts.push({ a, b, na, nb, phi, s: acc });
  }
  const length = acc;
  return {
    length, points: pts,
    /** Sample at arc length `s` (wrapping). */
    at(s: number): RingPoint {
      const t = ((s % length) + length) % length;
      let lo = 0, hi = n;
      while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m]!.s <= t) lo = m; else hi = m; }
      const p = pts[lo]!, q = pts[hi]!, f = (t - p.s) / Math.max(1e-9, q.s - p.s);
      const na = p.na + (q.na - p.na) * f, nb = p.nb + (q.nb - p.nb) * f, nl = Math.hypot(na, nb) || 1;
      return { a: p.a + (q.a - p.a) * f, b: p.b + (q.b - p.b) * f, na: na / nl, nb: nb / nl, phi: p.phi + (q.phi - p.phi) * f, s: t };
    },
    /** Arc length of the sample whose parametric angle is closest to `phi`. */
    sOfPhi(phi: number): number {
      const f = (((phi % TAU) + TAU) % TAU) / TAU * n, i = Math.min(n - 1, Math.floor(f));
      return pts[i]!.s + (pts[i + 1]!.s - pts[i]!.s) * (f - i);
    }
  };
}

/** Polygon of the curve at `off` outside an ellipse (a footprint that hugs rows of seats). */
export function offsetEllipsePoints(ea: number, eb: number, off: number, ca = 0, cb = 0, n = 48): V2[] {
  return Array.from({ length: n }, (_, i) => {
    const phi = i * TAU / n, nx = Math.cos(phi) / ea, nz = Math.sin(phi) / eb, nl = Math.hypot(nx, nz);
    return [ca + Math.cos(phi) * ea + nx / nl * off, cb + Math.sin(phi) * eb + nz / nl * off] as V2;
  });
}

/** Tile-independent pick of one of `n` things for a column. */
export const pickIdx = (seed: number, n: number, ...v: number[]) => Math.min(n - 1, Math.floor(hash(seed, ...v) * n));

/** Block near the water look of a fountain: deep blue-green stone under a glass sheet. */
export const WATER_BED: Mix[] = mix(["light_blue_concrete", 3], ["cyan_concrete", 2], ["light_blue_terracotta", 1]);

/** Angle difference wrapped to [-PI, PI]. */
export const wrapAngle = (d: number) => { const t = ((d + Math.PI) % TAU + TAU) % TAU - Math.PI; return t; };
