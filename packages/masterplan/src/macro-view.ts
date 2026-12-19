/**
 * Top-down picture of the macro survey, for people and vision models: biome-family colours with hillshade, water in blue by
 * depth, built cells grey, unexplored cells black, exclusions red-hatched and site candidates as numbered dots.
 * North (smaller z) is up, east (larger x) is right.
 */
import { encodePng } from "@festas/verifier";
import { clamp } from "./noise.js";
import { SEA_LEVEL } from "./terrain.js";
import { BIOME_FAMILIES, type BiomeFamily } from "./biome.js";
import { MACRO_CELL, MACRO_FLAG, type Exclusion, type MacroMap, type MacroWindow } from "./macro.js";
import type { V2 } from "./geo.js";

type RGB = readonly [number, number, number];

export interface MacroMarker {
  x: number; z: number;
  /** Number written into the dot (non-negative integer, at most five digits are drawn). */
  label: number;
  /** Site radius in blocks; drawn as a thin ring around the dot when given. */
  radius?: number;
}

export interface MacroViewOptions {
  /** Block position in the middle of the picture. */
  centre: V2;
  /** Half the edge of the shown square, in blocks. */
  halfSize: number;
  /** Edge of the picture in pixels, default 768 (rounded, kept within 64..4096). */
  pixels?: number;
  markers?: readonly MacroMarker[];
  exclusions?: readonly Exclusion[];
}

const FAMILY_COLOUR: Record<BiomeFamily, RGB> = {
  plains: [124, 178, 86], forest: [60, 122, 64], taiga: [72, 112, 94], snow: [236, 242, 248], desert: [226, 205, 140], badlands: [192, 106, 62], jungle: [34, 142, 62],
  savanna: [186, 170, 86], swamp: [86, 102, 72], mountain: [130, 130, 134], coast: [218, 206, 162], cherry: [240, 172, 202], ocean: [44, 84, 150], mushroom: [152, 112, 152], other: [140, 122, 102]
};
const BLACK: RGB = [0, 0, 0], SHALLOW: RGB = [98, 166, 228], DEEP: RGB = [14, 34, 104], BUILT: RGB = [150, 150, 158];
const HATCH: RGB = [224, 36, 36], DOT: RGB = [255, 214, 10], INK: RGB = [12, 12, 12], RING: RGB = [255, 255, 255];

const DEFAULT_PIXELS = 768, MIN_PIXELS = 64, MAX_PIXELS = 4096;
/** Water deeper than this many blocks gets the darkest blue. */
const DEEPEST_BLUE = 40;
/** Slopes between cells are tiny (rise over 32 blocks), so the light sees them stretched. */
const EXAGGERATION = 4;
/** Direction towards the light (x east, y up, z south): from the north-west, high in the sky. */
const LIGHT = ((): RGB => { const l = Math.hypot(-1, 1.4, -1); return [-1 / l, 1.4 / l, -1 / l]; })();

const DIGITS: readonly (readonly string[])[] = [
  ["111", "101", "101", "101", "111"], ["010", "110", "010", "010", "111"], ["111", "001", "111", "100", "111"], ["111", "001", "111", "001", "111"], ["101", "101", "111", "001", "001"],
  ["111", "100", "111", "001", "111"], ["111", "100", "111", "101", "111"], ["111", "001", "010", "010", "010"], ["111", "101", "111", "101", "111"], ["111", "101", "111", "001", "111"]
];

const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scaled = (a: RGB, f: number): RGB => [a[0] * f, a[1] * f, a[2] * f];
const byte = (v: number) => v < 0 ? 0 : v > 255 ? 255 : Math.round(v);

/** Ground height as the picture sees it: the sea floor is flattened to the water surface. */
const surface = (win: MacroWindow, at: number) => win.flags[at]! & MACRO_FLAG.WATER ? Math.max(win.ground[at]!, SEA_LEVEL) : win.ground[at]!;

/** Lambert shading from the north-west relative to level ground: 1 on flat cells, above 1 on lit slopes, below 1 on shaded ones. */
function hillshade(win: MacroWindow, i: number, j: number): number {
  const at = j * win.w + i, centre = surface(win, at);
  const height = (ii: number, jj: number) => {
    const k = clamp(jj, 0, win.h - 1) * win.w + clamp(ii, 0, win.w - 1);
    return win.gen[k] === 1 ? surface(win, k) : centre;
  };
  const gx = (height(i + 1, j) - height(i - 1, j)) / (2 * MACRO_CELL) * EXAGGERATION;
  const gz = (height(i, j + 1) - height(i, j - 1)) / (2 * MACRO_CELL) * EXAGGERATION;
  return (-gx * LIGHT[0] + LIGHT[1] - gz * LIGHT[2]) / Math.hypot(gx, 1, gz) / LIGHT[1];
}

function cellColour(win: MacroWindow, i: number, j: number): RGB {
  const at = j * win.w + i;
  if (win.gen[at] !== 1) return BLACK;
  const water = mix(SHALLOW, DEEP, clamp(win.depth[at]! / DEEPEST_BLUE, 0, 1));
  if (win.flags[at]! & MACRO_FLAG.WATER) return water;
  let c = scaled(FAMILY_COLOUR[BIOME_FAMILIES[win.fam[at]!] ?? "other"], 1 - 0.22 * win.tree[at]! / 100);
  c = scaled(c, clamp(0.45 + 0.55 * hillshade(win, i, j), 0.35, 1.3));
  const wet = win.wet[at]!;
  if (wet >= 12) c = mix(c, water, 0.65 * Math.min(1, (wet - 12) / 38));
  const built = win.built[at]!;
  return built > 0 ? mix(c, BUILT, 0.9 * Math.min(1, built / 30)) : c;
}

class Canvas {
  readonly rgb: Uint8Array;
  constructor(readonly n: number) { this.rgb = new Uint8Array(n * n * 3); }
  blend(x: number, y: number, c: RGB, a: number): void {
    if (x < 0 || y < 0 || x >= this.n || y >= this.n) return;
    const o = (y * this.n + x) * 3;
    for (let k = 0; k < 3; k++) this.rgb[o + k] = Math.round(this.rgb[o + k]! + (c[k]! - this.rgb[o + k]!) * a);
  }
  ring(cx: number, cy: number, r: number, c: RGB, a: number): void {
    const steps = Math.max(32, Math.ceil(2 * Math.PI * r));
    for (let s = 0; s < steps; s++) {
      const t = (2 * Math.PI * s) / steps;
      this.blend(Math.floor(cx + r * Math.cos(t)), Math.floor(cy + r * Math.sin(t)), c, a);
    }
  }
  disc(cx: number, cy: number, r: number, fill: RGB, edge: RGB, edgeWidth: number): void {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d <= r) this.blend(x, y, d > r - edgeWidth ? edge : fill, 1);
      }
    }
  }
  text(label: string, cx: number, cy: number, unit: number, c: RGB): void {
    const x0 = Math.round(cx - (label.length * 4 - 1) * unit / 2), y0 = Math.round(cy - 5 * unit / 2);
    [...label].forEach((ch, d) => {
      DIGITS[Number(ch)]!.forEach((row, r) => {
        for (let col = 0; col < 3; col++) {
          if (row[col] !== "1") continue;
          for (let dy = 0; dy < unit; dy++) for (let dx = 0; dx < unit; dx++) this.blend(x0 + (d * 4 + col) * unit + dx, y0 + r * unit + dy, c, 1);
        }
      });
    });
  }
}

/**
 * Renders the square of 2*halfSize blocks around `centre` as an RGB PNG of `pixels` x `pixels`. Every cell is one flat colour:
 * unexplored cells (not generated, not reached, outside the map) are black, water is blue and darker the deeper it is,
 * land has the colour of its biome family under hillshading, built cells turn grey. Exclusions are drawn as red hatched
 * rectangles, markers as yellow dots with their label (and a ring of `radius` blocks when given) on top.
 * Throws a RangeError for a non-finite centre or half size, and when the shown area spans too many cells.
 */
export function renderMacroPng(map: MacroMap, o: MacroViewOptions): Uint8Array {
  const [cx, cz] = o.centre ?? [Number.NaN, Number.NaN], half = o.halfSize;
  if (!Number.isFinite(cx) || !Number.isFinite(cz) || !(half > 0) || !Number.isFinite(half)) throw new RangeError("renderMacroPng: finite centre and a positive halfSize needed");
  const n = Number.isFinite(o.pixels) ? clamp(Math.round(o.pixels!), MIN_PIXELS, MAX_PIXELS) : DEFAULT_PIXELS;
  const x0 = cx - half, z0 = cz - half, scale = (2 * half) / n;

  const win = map.snapshot(Math.floor(x0 / MACRO_CELL) - 1, Math.floor(z0 / MACRO_CELL) - 1, Math.floor((cx + half) / MACRO_CELL) + 1, Math.floor((cz + half) / MACRO_CELL) + 1);
  const colours = new Uint8Array(win.w * win.h * 3);
  for (let j = 0; j < win.h; j++) {
    for (let i = 0; i < win.w; i++) {
      const c = cellColour(win, i, j), k = (j * win.w + i) * 3;
      colours[k] = byte(c[0]); colours[k + 1] = byte(c[1]); colours[k + 2] = byte(c[2]);
    }
  }

  const canvas = new Canvas(n), { rgb } = canvas;
  for (let py = 0; py < n; py++) {
    const row = Math.floor((z0 + (py + 0.5) * scale) / MACRO_CELL) - win.cz0;
    for (let px = 0; px < n; px++) {
      const k = (row * win.w + Math.floor((x0 + (px + 0.5) * scale) / MACRO_CELL) - win.cx0) * 3, out = (py * n + px) * 3;
      rgb[out] = colours[k]!; rgb[out + 1] = colours[k + 1]!; rgb[out + 2] = colours[k + 2]!;
    }
  }

  for (const e of o.exclusions ?? []) {
    if (![e.minX, e.minZ, e.maxX, e.maxZ].every(Number.isFinite)) continue;
    const ax = (Math.min(e.minX, e.maxX) - x0) / scale, bx = (Math.max(e.minX, e.maxX) + 1 - x0) / scale;
    const az = (Math.min(e.minZ, e.maxZ) - z0) / scale, bz = (Math.max(e.minZ, e.maxZ) + 1 - z0) / scale;
    for (let y = Math.max(0, Math.floor(az)); y <= Math.min(n - 1, Math.ceil(bz) - 1); y++) {
      for (let x = Math.max(0, Math.floor(ax)); x <= Math.min(n - 1, Math.ceil(bx) - 1); x++) {
        const edge = x < ax + 2 || x >= bx - 2 || y < az + 2 || y >= bz - 2;
        canvas.blend(x, y, HATCH, edge ? 0.9 : (x + y) % 9 < 3 ? 0.75 : 0.2);
      }
    }
  }

  const dots = (o.markers ?? []).filter(m => Number.isFinite(m.x) && Number.isFinite(m.z) && Number.isFinite(m.label));
  for (const m of dots) {
    const r = (m.radius ?? 0) / scale;
    if (r >= 3) { canvas.ring((m.x - x0) / scale, (m.z - z0) / scale, r + 1, INK, 0.55); canvas.ring((m.x - x0) / scale, (m.z - z0) / scale, r, RING, 0.95); }
  }
  const base = Math.max(7, Math.round(n / 64)), unit = Math.max(1, Math.floor(base / 3.2));
  for (const m of dots) {
    const label = String(Math.min(99999, Math.trunc(Math.abs(m.label))));
    const w = (label.length * 4 - 1) * unit, h = 5 * unit, r = Math.max(base, Math.ceil(Math.hypot(w / 2, h / 2)) + 2);
    const mx = (m.x - x0) / scale, my = (m.z - z0) / scale;
    if (mx < -r || my < -r || mx > n + r || my > n + r) continue;
    canvas.disc(mx, my, r, DOT, INK, 2);
    canvas.text(label, mx, my, unit, INK);
  }
  return encodePng(n, n, rgb);
}
