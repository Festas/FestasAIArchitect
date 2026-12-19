/**
 * Macro survey of the world and the site search on top of it.
 *
 * A server plugin samples the world in regions of 512x512 blocks, each holding 16x16 cells of 32x32 blocks (row-major
 * index `j*16+i`). Global cell coordinates are cx = rx*16+i, cz = rz*16+j; a block maps to its cell with Math.floor(x/32),
 * so negative coordinates need no special case. The data comes over the wire and is therefore never trusted: bad values
 * are clamped, and cells that cannot be interpreted count as "not reached".
 */
import { hash } from "./rng.js";
import { clamp, smoothstep } from "./noise.js";
import { SEA_LEVEL } from "./terrain.js";
import type { V2 } from "./geo.js";
import { BIOME_FAMILIES, biomeFamily, dominantFamily, normalizeShares, type BiomeFamily, type FamilyShares } from "./biome.js";

export const MACRO_CELL = 32, MACRO_REGION_CELLS = 16;
const REGION_CELLS = MACRO_REGION_CELLS * MACRO_REGION_CELLS;
const REGION_BLOCKS = MACRO_CELL * MACRO_REGION_CELLS;
const MAX_REGION_COORD = 1_000_000;
const MAX_BIOME_KEYS = 4096, MAX_KEY_LENGTH = 96;
/** Upper bound for dense windows (about 20 bytes per cell). */
const MAX_WINDOW_CELLS = 8_000_000;
const UNKNOWN_BIOME = "unknown";
const OTHER = BIOME_FAMILIES.indexOf("other");

/** Per-cell thresholds. Slopes are rise over run between neighbouring cell centres (32 blocks apart). */
const STEEP_SLOPE = 0.35, STEEP_ROUGH = 14;
const FLAT_SLOPE = 0.09, FLAT_ROUGH = 5, FLAT_MAX_WET = 30;
const GENTLE_SLOPE = 0.18, GENTLE_ROUGH = 9;
const WATER_WET = 50, DEEP_WATER = 8, SHORE_WET = 12;

/** Bits of `MacroWindow.flags`. */
export const MACRO_FLAG = { STEEP: 1, FLAT: 2, GENTLE: 4, WATER: 8, SHORE: 16 } as const;
const FLAG_STEEP = MACRO_FLAG.STEEP, FLAG_FLAT = MACRO_FLAG.FLAT, FLAG_GENTLE = MACRO_FLAG.GENTLE, FLAG_WATER = MACRO_FLAG.WATER, FLAG_SHORE = MACRO_FLAG.SHORE;

export interface MacroRegionData {
  rx: number; rz: number; stamp: number; palette: string[];
  /** 0 = chunk not generated, 1 = sampled, 2 = not reached. */
  gen: ArrayLike<number>;
  /** Y of the natural ground. */
  ground: ArrayLike<number>;
  /** Percent of the samples under water. */
  wet: ArrayLike<number>;
  /** Deepest water, in blocks. */
  depth: ArrayLike<number>;
  /** Max minus min ground Y inside the sampled chunk. */
  rough: ArrayLike<number>;
  /** Percent of the samples covered by trees. */
  tree: ArrayLike<number>;
  /** Percent of the samples whose top block is man-made. */
  built: ArrayLike<number>;
  /** Index into `palette`. */
  biome: ArrayLike<number>;
  /** 0 = allowed, 1 = protected, 2 = unknown. */
  claim: ArrayLike<number>;
}

export interface MacroCell { gen: 0 | 1 | 2; ground: number; wet: number; depth: number; rough: number; tree: number; built: number; biome: string; claim: 0 | 1 | 2 }

/** Dense copy of a rectangle of cells (row-major, `w` cells per row) plus derived slopes and cell flags. */
export interface MacroWindow {
  cx0: number; cz0: number; w: number; h: number;
  gen: Uint8Array; ground: Int16Array; wet: Uint8Array; depth: Uint8Array; rough: Uint8Array; tree: Uint8Array; built: Uint8Array; claim: Uint8Array;
  /** Index into `keys`. */
  biome: Uint16Array;
  /** Index into BIOME_FAMILIES. */
  fam: Uint8Array;
  /** Horn gradient of the surface height over the 3x3 neighbourhood, 0 for unsampled cells. */
  slope: Float32Array;
  /** MACRO_FLAG bits: steep, flat, gently rolling, water, dry cell next to water. */
  flags: Uint8Array;
  keys: readonly string[];
}

export interface MacroSummary { regions: number; sampledCells: number; generatedShare: number; land: number; water: number; built: number; families: FamilyShares }

interface Region {
  rx: number; rz: number; stamp: number; sampled: number;
  gen: Uint8Array; ground: Int16Array; wet: Uint8Array; depth: Uint8Array; rough: Uint8Array; tree: Uint8Array; built: Uint8Array; claim: Uint8Array; biome: Uint16Array;
}

const regionKey = (rx: number, rz: number) => `${rx},${rz}`;
const FIELDS = ["gen", "ground", "wet", "depth", "rough", "tree", "built", "biome", "claim"] as const;

/** Rounded and clamped, NaN when the value is not a finite number. */
function num(v: unknown, lo: number, hi: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? (n < lo ? lo : n > hi ? hi : n) : NaN;
}

export class MacroMap {
  private readonly regions = new Map<string, Region>();
  private readonly keys: string[] = [UNKNOWN_BIOME];
  private readonly keyIds = new Map<string, number>([[UNKNOWN_BIOME, 0]]);
  private readonly keyFamily: number[] = [OTHER];
  private sampledCells = 0;
  private minRx = Infinity; private minRz = Infinity; private maxRx = -Infinity; private maxRz = -Infinity;

  /** Add or replace a region. Throws on coordinates or arrays that cannot be a region; odd cell values are repaired or dropped. */
  addRegion(r: MacroRegionData): void {
    if (!r || typeof r !== "object") throw new TypeError("macro region: object expected");
    const { rx, rz } = r;
    if (!Number.isInteger(rx) || !Number.isInteger(rz) || Math.abs(rx) > MAX_REGION_COORD || Math.abs(rz) > MAX_REGION_COORD) throw new RangeError(`macro region: bad coordinates ${String(rx)},${String(rz)}`);
    for (const f of FIELDS) {
      const a = r[f] as ArrayLike<number> | undefined;
      if (!a || typeof a !== "object" || !(a.length >= REGION_CELLS)) throw new RangeError(`macro region ${rx},${rz}: '${f}' needs ${REGION_CELLS} values`);
    }
    const palette: unknown[] = Array.isArray(r.palette) ? r.palette : [];
    const ids = new Map<number, number>();
    const reg: Region = {
      rx, rz, stamp: Number.isFinite(r.stamp) ? r.stamp : 0, sampled: 0,
      gen: new Uint8Array(REGION_CELLS), ground: new Int16Array(REGION_CELLS), wet: new Uint8Array(REGION_CELLS), depth: new Uint8Array(REGION_CELLS),
      rough: new Uint8Array(REGION_CELLS), tree: new Uint8Array(REGION_CELLS), built: new Uint8Array(REGION_CELLS), claim: new Uint8Array(REGION_CELLS), biome: new Uint16Array(REGION_CELLS)
    };
    for (let k = 0; k < REGION_CELLS; k++) {
      const g = Number(r.gen[k]), y = num(r.ground[k], -256, 1024), w = num(r.wet[k], 0, 100), d = num(r.depth[k], 0, 255);
      const ro = num(r.rough[k], 0, 255), t = num(r.tree[k], 0, 100), b = num(r.built[k], 0, 100), c = Number(r.claim[k]);
      let gen = g === 0 ? 0 : g === 1 ? 1 : 2;
      if (gen === 1 && (Number.isNaN(y) || Number.isNaN(w) || Number.isNaN(d) || Number.isNaN(ro) || Number.isNaN(t) || Number.isNaN(b))) gen = 2;
      reg.gen[k] = gen;
      if (gen === 1) reg.sampled++;
      reg.ground[k] = Number.isNaN(y) ? 0 : y;
      reg.wet[k] = Number.isNaN(w) ? 0 : w;
      reg.depth[k] = Number.isNaN(d) ? 0 : d;
      reg.rough[k] = Number.isNaN(ro) ? 0 : ro;
      reg.tree[k] = Number.isNaN(t) ? 0 : t;
      reg.built[k] = Number.isNaN(b) ? 0 : b;
      reg.claim[k] = c === 0 ? 0 : c === 1 ? 1 : 2;
      const p = Number(r.biome[k]);
      if (Number.isInteger(p) && p >= 0 && p < palette.length) {
        let id = ids.get(p);
        if (id === undefined) { id = this.intern(palette[p]); ids.set(p, id); }
        reg.biome[k] = id;
      }
    }
    const old = this.regions.get(regionKey(rx, rz));
    if (old) this.sampledCells -= old.sampled;
    this.sampledCells += reg.sampled;
    this.regions.set(regionKey(rx, rz), reg);
    this.minRx = Math.min(this.minRx, rx); this.maxRx = Math.max(this.maxRx, rx);
    this.minRz = Math.min(this.minRz, rz); this.maxRz = Math.max(this.maxRz, rz);
  }

  private intern(key: unknown): number {
    const k = typeof key === "string" ? key.trim().slice(0, MAX_KEY_LENGTH) : "";
    if (!k) return 0;
    let id = this.keyIds.get(k);
    if (id === undefined) {
      if (this.keys.length >= MAX_BIOME_KEYS) return 0;
      id = this.keys.length;
      this.keys.push(k);
      this.keyIds.set(k, id);
      this.keyFamily.push(BIOME_FAMILIES.indexOf(biomeFamily(k)));
    }
    return id;
  }

  hasRegion(rx: number, rz: number): boolean { return this.regions.has(regionKey(rx, rz)); }
  get regionCount(): number { return this.regions.size; }
  /** The stamp the plugin reported for the region, to decide what is stale. */
  stampOf(rx: number, rz: number): number | undefined { return this.regions.get(regionKey(rx, rz))?.stamp; }
  /** Number of cells that were actually sampled (gen === 1). */
  sampled(): number { return this.sampledCells; }

  /** Cell by global cell coordinates (integers); undefined when its region is not part of the map. */
  cell(cx: number, cz: number): MacroCell | undefined {
    if (!Number.isInteger(cx) || !Number.isInteger(cz)) return undefined;
    const rx = Math.floor(cx / MACRO_REGION_CELLS), rz = Math.floor(cz / MACRO_REGION_CELLS), reg = this.regions.get(regionKey(rx, rz));
    if (!reg) return undefined;
    const k = (cz - rz * MACRO_REGION_CELLS) * MACRO_REGION_CELLS + (cx - rx * MACRO_REGION_CELLS);
    return {
      gen: reg.gen[k] as 0 | 1 | 2, ground: reg.ground[k]!, wet: reg.wet[k]!, depth: reg.depth[k]!, rough: reg.rough[k]!, tree: reg.tree[k]!, built: reg.built[k]!,
      biome: this.keys[reg.biome[k]!] ?? UNKNOWN_BIOME, claim: reg.claim[k] as 0 | 1 | 2
    };
  }

  /** Cell containing the block (x, z). */
  cellAt(x: number, z: number): MacroCell | undefined {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return undefined;
    return this.cell(Math.floor(x / MACRO_CELL), Math.floor(z / MACRO_CELL));
  }

  /** Block rectangle covered by all regions, undefined for an empty map. */
  bounds(): { minX: number; minZ: number; maxX: number; maxZ: number } | undefined {
    if (!this.regions.size) return undefined;
    return { minX: this.minRx * REGION_BLOCKS, minZ: this.minRz * REGION_BLOCKS, maxX: (this.maxRx + 1) * REGION_BLOCKS - 1, maxZ: (this.maxRz + 1) * REGION_BLOCKS - 1 };
  }

  /** Totals over all sampled cells, for describeMacro. */
  summary(): MacroSummary {
    let wet = 0, built = 0;
    const weights: FamilyShares = {};
    const counts = new Float64Array(BIOME_FAMILIES.length);
    for (const reg of this.regions.values()) {
      for (let k = 0; k < REGION_CELLS; k++) {
        if (reg.gen[k] !== 1) continue;
        wet += reg.wet[k]!; built += reg.built[k]!;
        counts[this.keyFamily[reg.biome[k]!] ?? OTHER]!++;
      }
    }
    BIOME_FAMILIES.forEach((f, i) => { if (counts[i]! > 0) weights[f] = counts[i]!; });
    const n = this.sampledCells;
    return {
      regions: this.regions.size, sampledCells: n, generatedShare: this.regions.size ? n / (this.regions.size * REGION_CELLS) : 0,
      land: n ? 1 - wet / (100 * n) : 0, water: n ? wet / (100 * n) : 0, built: n ? built / (100 * n) : 0, families: normalizeShares(weights)
    };
  }

  /** Dense copy of the cells cx0..cx1 x cz0..cz1 (inclusive). Cells outside the map read as not generated. */
  snapshot(cx0: number, cz0: number, cx1: number, cz1: number): MacroWindow {
    if (![cx0, cz0, cx1, cz1].every(Number.isInteger) || cx1 < cx0 || cz1 < cz0) throw new RangeError("macro window: integer cell range expected");
    const w = cx1 - cx0 + 1, h = cz1 - cz0 + 1, size = w * h;
    if (size > MAX_WINDOW_CELLS) throw new RangeError(`macro window of ${size} cells exceeds ${MAX_WINDOW_CELLS}`);
    const win: MacroWindow = {
      cx0, cz0, w, h, gen: new Uint8Array(size), ground: new Int16Array(size), wet: new Uint8Array(size), depth: new Uint8Array(size), rough: new Uint8Array(size),
      tree: new Uint8Array(size), built: new Uint8Array(size), claim: new Uint8Array(size), biome: new Uint16Array(size), fam: new Uint8Array(size).fill(OTHER),
      slope: new Float32Array(size), flags: new Uint8Array(size), keys: this.keys.slice()
    };
    const R = MACRO_REGION_CELLS;
    for (let rz = Math.floor(cz0 / R); rz <= Math.floor(cz1 / R); rz++) {
      for (let rx = Math.floor(cx0 / R); rx <= Math.floor(cx1 / R); rx++) {
        const reg = this.regions.get(regionKey(rx, rz));
        if (!reg) continue;
        for (let j = 0; j < R; j++) {
          const cz = rz * R + j;
          if (cz < cz0 || cz > cz1) continue;
          for (let i = 0; i < R; i++) {
            const cx = rx * R + i;
            if (cx < cx0 || cx > cx1) continue;
            const k = j * R + i, at = (cz - cz0) * w + (cx - cx0);
            win.gen[at] = reg.gen[k]!; win.ground[at] = reg.ground[k]!; win.wet[at] = reg.wet[k]!; win.depth[at] = reg.depth[k]!; win.rough[at] = reg.rough[k]!;
            win.tree[at] = reg.tree[k]!; win.built[at] = reg.built[k]!; win.claim[at] = reg.claim[k]!; win.biome[at] = reg.biome[k]!;
            win.fam[at] = this.keyFamily[reg.biome[k]!] ?? OTHER;
          }
        }
      }
    }
    deriveTerrain(win);
    return win;
  }
}

/** Slope and flags of every sampled cell. Water cells count with the water surface, so a shore is not a cliff into the sea floor. */
function deriveTerrain(win: MacroWindow): void {
  const { w, h, gen, ground, wet, rough, slope, flags } = win;
  const surface = new Float32Array(w * h).fill(NaN);
  for (let i = 0; i < surface.length; i++) if (gen[i] === 1) surface[i] = wet[i]! >= WATER_WET ? Math.max(ground[i]!, SEA_LEVEL) : ground[i]!;
  const nb = new Float64Array(8);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const at = j * w + i;
      if (gen[at] !== 1) continue;
      const c = surface[at]!;
      let q = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (!di && !dj) continue;
          const ii = i + di, jj = j + dj, v = ii < 0 || jj < 0 || ii >= w || jj >= h ? NaN : surface[jj * w + ii]!;
          nb[q++] = Number.isNaN(v) ? c : v;
        }
      }
      // neighbours in reading order: a b c / d . f / g h i
      const gx = ((nb[2]! + 2 * nb[4]! + nb[7]!) - (nb[0]! + 2 * nb[3]! + nb[5]!)) / (8 * MACRO_CELL);
      const gz = ((nb[5]! + 2 * nb[6]! + nb[7]!) - (nb[0]! + 2 * nb[1]! + nb[2]!)) / (8 * MACRO_CELL);
      const s = Math.hypot(gx, gz), wt = wet[at]!, ro = rough[at]!;
      slope[at] = s;
      let f = 0;
      if (wt >= WATER_WET) f |= FLAG_WATER;
      if (s > STEEP_SLOPE || ro > STEEP_ROUGH) f |= FLAG_STEEP;
      if (wt < FLAT_MAX_WET) {
        if (s <= FLAT_SLOPE && ro <= FLAT_ROUGH) f |= FLAG_FLAT;
        else if (s <= GENTLE_SLOPE && ro <= GENTLE_ROUGH) f |= FLAG_GENTLE;
      }
      flags[at] = f;
    }
  }
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const at = j * w + i;
      if (gen[at] !== 1 || (flags[at]! & FLAG_WATER)) continue;
      let near = wet[at]! >= SHORE_WET;
      for (let dj = -1; dj <= 1 && !near; dj++) {
        for (let di = -1; di <= 1 && !near; di++) {
          const ii = i + di, jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= w || jj >= h) continue;
          const o = jj * w + ii;
          if (gen[o] === 1 && wet[o]! >= WATER_WET) near = true;
        }
      }
      if (near) flags[at] = flags[at]! | FLAG_SHORE;
    }
  }
}

/** Rectangle in blocks that must not be built on or next to. */
export interface Exclusion { minX: number; minZ: number; maxX: number; maxZ: number; reason: string }

export interface MacroRankOptions {
  home: V2;
  /** Site radius in blocks. */
  radius: number;
  minDistance: number;
  maxDistance: number;
  exclusions: readonly Exclusion[];
  /** Extra clearance around the exclusions, default 90. */
  margin?: number;
  /** Centres of earlier failed attempts; new sites keep at least 1.5 radii away from them. */
  rejected?: readonly V2[];
  seed: number;
  count: number;
  /** Candidate grid stride in cells, default 3. */
  strideCells?: number;
  /** Share of the disc's cells that must be sampled, default 0.92. */
  minKnown?: number;
  /** Families that lose 0.25 of their score. */
  avoidFamilies?: readonly BiomeFamily[];
}

export interface MacroCandidate {
  x: number; z: number; radius: number;
  /** 0..1 */
  score: number;
  metrics: { known: number; wet: number; deep: number; steep: number; flat: number; tree: number; built: number; claimed: number; relief: number; coast: number; diversity: number; distance: number; meanGround: number };
  shares: FamilyShares;
  family: BiomeFamily;
  /** Most frequent biome key of the dominant family. */
  biome: string;
  /** At most four short German phrases. */
  notes: string[];
}

const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const finiteOr = (v: number | undefined, fallback: number) => typeof v === "number" && Number.isFinite(v) ? v : fallback;

interface Rect { x0: number; z0: number; x1: number; z1: number }

/** Exclusions grown by the margin; coordinates are inclusive blocks, so the far edge sits one block further. */
function grownRects(exclusions: readonly Exclusion[] | undefined, margin: number): Rect[] {
  return (exclusions ?? []).map(e => {
    if (![e.minX, e.minZ, e.maxX, e.maxZ].every(Number.isFinite)) throw new RangeError("exclusion needs finite coordinates");
    return { x0: Math.min(e.minX, e.maxX) - margin, z0: Math.min(e.minZ, e.maxZ) - margin, x1: Math.max(e.minX, e.maxX) + 1 + margin, z1: Math.max(e.minZ, e.maxZ) + 1 + margin };
  });
}
const rectDistance = (r: Rect, x: number, z: number) => Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.z0 - z, 0, z - r.z1));

function checkPoint(p: V2, what: string): void {
  if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) throw new RangeError(`${what} needs finite coordinates`);
}

/** Offsets (in cells) of all cells whose centre lies inside a disc of this radius around a cell centre. */
function discOffsets(radius: number): { di: number[]; dj: number[] } {
  const rc = Math.ceil(radius / MACRO_CELL), di: number[] = [], dj: number[] = [];
  for (let j = -rc; j <= rc; j++) {
    for (let i = -rc; i <= rc; i++) {
      if ((i * MACRO_CELL) ** 2 + (j * MACRO_CELL) ** 2 <= radius * radius) { di.push(i); dj.push(j); }
    }
  }
  return { di, dj };
}

/** Rises from 0 at 5 blocks of relief to 1 at 14, falls back to 0 between 38 and 64: gently to moderately hilly land is interesting. */
const hillInterest = (relief: number) => smoothstep(5, 14, relief) * (1 - smoothstep(38, 64, relief));

interface Probe {
  cx: number; cz: number; x: number; z: number; score: number; raw: number;
  metrics: MacroCandidate["metrics"]; shares: FamilyShares; family: BiomeFamily; river: number; gentle: number;
}

/**
 * Candidate sites for a master-planned settlement, best first, at most `count`, centres at least 1.4 radii apart.
 *
 * Candidates sit on a global lattice of cell centres (every `strideCells` cells) inside the annulus
 * [minDistance, maxDistance] around home. Hard rejections: too few sampled cells, an exclusion (grown by `margin`) within
 * the radius, a claimed cell, more than 6 % built, more than 55 % water, a rejected centre closer than 1.5 radii.
 * Score = clamp01(
 *   0.12 + 0.40*min(1,(flat+0.6*gentle)/0.55) + 0.12*(1-min(1,steep/0.25)) + 0.10*(1-tree) + 0.12*interest + 0.06*diversity
 *   - water - 0.5*deep - 0.9*steep - 0.5*forest - 0.5*peak - 0.4*shore - 1.5*built - 0.6*unsure - dist - avoid + jitter ),
 * interest = max(coast, river, hills); water = 0.6 per share up to 35 % (after 4 %), 1.4 per share beyond; forest = tree past 60 %,
 * peak = mean ground past 190, shore = dry cells next to water past 60 %; unsure = unsampled cells and their unknown claims;
 * dist = 0.03*min(1,d/1500) + 0.12*log2(max(1,d/1500)); avoid = 0.25 for avoidFamilies; jitter = hash(seed, cell) within +-0.02.
 * Sites whose score clamps to 0 are still returned (least bad first); callers decide on `score` what is worth a try.
 */
export function rankMacroSites(map: MacroMap, o: MacroRankOptions): MacroCandidate[] {
  const R = o.radius;
  if (!(R > 0) || !Number.isFinite(R)) throw new RangeError("rankMacroSites: radius must be positive");
  checkPoint(o.home, "home");
  const count = Math.floor(o.count);
  if (!(count >= 1) || !(o.maxDistance >= o.minDistance) || !(o.maxDistance >= 0)) return [];
  const bounds = map.bounds();
  if (!bounds || map.sampled() === 0) return [];
  const [hx, hz] = o.home;
  const margin = Math.max(0, finiteOr(o.margin, 90)), minKnown = clamp01(finiteOr(o.minKnown, 0.92));
  const stride = clamp(Math.floor(finiteOr(o.strideCells, 3)), 1, 32);
  const rects = grownRects(o.exclusions, margin);
  const rejected = (o.rejected ?? []).filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  const avoid = new Set<BiomeFamily>(o.avoidFamilies ?? []);
  const minD = Math.max(0, o.minDistance), maxD = o.maxDistance;

  const { di, dj } = discOffsets(R), cells = di.length, rc = Math.ceil(R / MACRO_CELL);
  const maxUnknown = Math.floor((1 - minKnown) * cells + 1e-9);
  // Lattice range: cell centres inside the annulus box, and no further out than a disc can still reach the data.
  const cxLo = Math.max(Math.ceil((hx - maxD - MACRO_CELL / 2) / MACRO_CELL), Math.floor(bounds.minX / MACRO_CELL) - rc);
  const cxHi = Math.min(Math.floor((hx + maxD - MACRO_CELL / 2) / MACRO_CELL), Math.floor(bounds.maxX / MACRO_CELL) + rc);
  const czLo = Math.max(Math.ceil((hz - maxD - MACRO_CELL / 2) / MACRO_CELL), Math.floor(bounds.minZ / MACRO_CELL) - rc);
  const czHi = Math.min(Math.floor((hz + maxD - MACRO_CELL / 2) / MACRO_CELL), Math.floor(bounds.maxZ / MACRO_CELL) + rc);
  const firstX = Math.ceil(cxLo / stride) * stride, firstZ = Math.ceil(czLo / stride) * stride;
  if (firstX > cxHi || firstZ > czHi) return [];
  const win = map.snapshot(firstX - rc, firstZ - rc, Math.floor(cxHi / stride) * stride + rc, Math.floor(czHi / stride) * stride + rc);
  const { gen, wet, depth, tree, built, claim, ground, fam, flags, w: W } = win;
  const rel = new Int32Array(cells);
  for (let k = 0; k < cells; k++) rel[k] = dj[k]! * W + di[k]!;
  const famCount = new Int32Array(BIOME_FAMILIES.length), dry = new Int16Array(cells), all = new Int16Array(cells);

  const probe = (cx: number, cz: number): Probe | undefined => {
    const x = cx * MACRO_CELL + MACRO_CELL / 2, z = cz * MACRO_CELL + MACRO_CELL / 2, d = Math.hypot(x - hx, z - hz);
    if (d < minD || d > maxD) return undefined;
    for (const p of rejected) if (Math.hypot(x - p[0], z - p[1]) < 1.5 * R) return undefined;
    for (const r of rects) if (rectDistance(r, x, z) <= R) return undefined;
    const c = (cz - win.cz0) * W + (cx - win.cx0);
    famCount.fill(0);
    let n = 0, unknown = 0, unsure = 0, sumWet = 0, sumBuilt = 0, sumTree = 0, sumLand = 0, steep = 0, flat = 0, gentle = 0, deep = 0, partial = 0, nd = 0, shore = 0, sumDry = 0;
    for (let k = 0; k < cells; k++) {
      const at = c + rel[k]!;
      if (gen[at] !== 1) {
        if (claim[at] === 1 || ++unknown > maxUnknown) return undefined;
        if (claim[at] === 2) unsure++;
        continue;
      }
      if (claim[at] !== 0) return undefined;
      const wt = wet[at]!, f = flags[at]!;
      all[n++] = ground[at]!;
      sumWet += wt; sumBuilt += built[at]!; sumTree += tree[at]!; sumLand += 100 - wt;
      famCount[fam[at]!]!++;
      if (f & FLAG_STEEP) steep++;
      if (f & FLAG_FLAT) flat++; else if (f & FLAG_GENTLE) gentle++;
      if (f & FLAG_WATER) { if (depth[at]! >= DEEP_WATER) deep++; } else {
        dry[nd++] = ground[at]!; sumDry += ground[at]!;
        if (f & FLAG_SHORE) shore++;
      }
      if (wt >= SHORE_WET && wt < WATER_WET) partial++;
    }
    if (n === 0) return undefined;
    const wetShare = sumWet / (100 * n), builtShare = sumBuilt / (100 * n);
    if (builtShare > 0.06 || wetShare > 0.55) return undefined;

    const sorted = (nd > 0 ? dry.subarray(0, nd) : all.subarray(0, n)).sort(), m = sorted.length;
    const relief = sorted[Math.floor(0.9 * (m - 1) + 0.5)]! - sorted[Math.floor(0.1 * (m - 1) + 0.5)]!;
    const meanGround = nd > 0 ? sumDry / nd : sorted.reduce((s, v) => s + v, 0) / m;
    const known = n / cells, treeShare = sumLand > 0 ? clamp01(sumTree / sumLand) : 0;
    const steepShare = steep / n, flatShare = flat / n, gentleShare = gentle / n, deepShare = deep / n;
    const coast = nd > 0 && wetShare >= 0.08 && wetShare <= 0.35 ? 1 : 0;
    const river = 0.75 * clamp01(partial / n / 0.06);
    const hills = hillInterest(relief) * (steepShare < 0.25 ? 1 : 0.4);
    const weights: FamilyShares = {};
    BIOME_FAMILIES.forEach((fm, i) => { if (famCount[i]! > 0) weights[fm] = famCount[i]!; });
    const shares = normalizeShares(weights), family = dominantFamily(shares);
    const diversity = Math.min(4, BIOME_FAMILIES.filter(fm => fm !== "other" && (shares[fm] ?? 0) >= 0.1).length) / 4;
    const claimed = unsure / cells;
    const shoreShare = nd > 0 ? shore / nd : 1;

    const ratio = d / 1500, distance = 0.03 * Math.min(1, ratio) + 0.12 * Math.log2(Math.max(1, ratio));
    const gain = 0.12 + 0.40 * Math.min(1, (flatShare + 0.6 * gentleShare) / 0.55) + 0.12 * (1 - Math.min(1, steepShare / 0.25)) + 0.10 * (1 - treeShare)
      + 0.12 * Math.max(coast, river, hills) + 0.06 * diversity;
    const loss = 0.6 * Math.max(0, Math.min(wetShare, 0.35) - 0.04) + 1.4 * Math.max(0, wetShare - 0.35) + 0.5 * deepShare + 0.9 * steepShare
      + 0.5 * clamp01((treeShare - 0.6) / 0.4) + 0.5 * clamp01((meanGround - 190) / 40) + 0.4 * clamp01((shoreShare - 0.6) / 0.3)
      + 1.5 * builtShare + 0.6 * (1 - known) + 0.6 * claimed + distance + (avoid.has(family) ? 0.25 : 0);
    const jitter = (hash(o.seed, cx, cz) - 0.5) * 0.04, raw = gain - loss + jitter;
    return {
      cx, cz, x, z, score: round3(clamp01(raw)), raw, shares, family, river, gentle: gentleShare,
      metrics: {
        known: round3(known), wet: round3(wetShare), deep: round3(deepShare), steep: round3(steepShare), flat: round3(flatShare), tree: round3(treeShare), built: round3(builtShare),
        claimed: round3(claimed), relief: Math.round(relief), coast, diversity, distance: Math.round(d), meanGround: Math.round(meanGround)
      }
    };
  };

  const probes: Probe[] = [];
  for (let cz = firstZ; cz <= czHi; cz += stride) {
    for (let cx = firstX; cx <= cxHi; cx += stride) {
      const p = probe(cx, cz);
      if (p) probes.push(p);
    }
  }
  // Sites that clamp to a score of 0 still rank by how far below zero they are, so the least bad one comes first.
  probes.sort((a, b) => b.raw - a.raw || a.x - b.x || a.z - b.z);
  const picked: Probe[] = [];
  for (const p of probes) {
    if (picked.length >= count) break;
    if (picked.every(q => Math.hypot(p.x - q.x, p.z - q.z) >= 1.4 * R - 1e-9)) picked.push(p);
  }
  return picked.map(p => ({
    x: p.x, z: p.z, radius: R, score: p.score, metrics: p.metrics, shares: p.shares, family: p.family,
    biome: dominantBiome(win, p.cx, p.cz, di, dj, p.family), notes: describeSite(p)
  }));
}

/** Most frequent biome key of the dominant family inside the disc (ties go to the smaller key). */
function dominantBiome(win: MacroWindow, cx: number, cz: number, di: readonly number[], dj: readonly number[], family: BiomeFamily): string {
  const tally = new Map<number, number>(), anyFamily = new Map<number, number>(), want = BIOME_FAMILIES.indexOf(family);
  for (let k = 0; k < di.length; k++) {
    const at = (cz + dj[k]! - win.cz0) * win.w + (cx + di[k]! - win.cx0);
    if (win.gen[at] !== 1) continue;
    const id = win.biome[at]!;
    anyFamily.set(id, (anyFamily.get(id) ?? 0) + 1);
    if (win.fam[at] === want) tally.set(id, (tally.get(id) ?? 0) + 1);
  }
  const pool = tally.size ? tally : anyFamily;
  let best = -1, bestCount = 0;
  for (const [id, n] of pool) {
    if (n > bestCount || (n === bestCount && best >= 0 && win.keys[id]! < win.keys[best]!)) { best = id; bestCount = n; }
  }
  return best >= 0 ? win.keys[best]! : UNKNOWN_BIOME;
}

const FLAT_PHRASE: Record<BiomeFamily, string> = {
  plains: "ebenes Grasland", forest: "ebener Wald", taiga: "ebene Taiga", snow: "ebenes Schneeland", desert: "ebene Wüste", badlands: "ebene Badlands", jungle: "ebener Dschungel",
  savanna: "ebene Savanne", swamp: "flaches Sumpfland", mountain: "Hochebene", coast: "ebenes Küstenland", cherry: "ebener Kirschhain", ocean: "flaches Wasser", mushroom: "ebenes Pilzland", other: "ebenes Gelände"
};

/** At most four short German phrases, the most telling first. */
function describeSite(p: Probe): string[] {
  const m = p.metrics, out: string[] = [], open = m.flat + p.gentle;
  if (m.steep >= 0.25) out.push(m.meanGround > 190 ? "Hochgebirge" : "steile Hänge");
  else if (m.relief >= 38 || m.steep >= 0.12) out.push("bergiges Hügelland");
  else if (m.flat >= 0.6) out.push(FLAT_PHRASE[p.family]);
  else if (m.relief >= 14) out.push("sanftes Hügelland");
  else if (open >= 0.5) out.push(FLAT_PHRASE[p.family]);
  if (m.coast) out.push(open >= 0.25 ? "Küste mit Hafenpotenzial" : "felsige Küste");
  else if (p.river >= 0.4) out.push("Flusslauf in der Nähe");
  if (m.tree >= 0.6) out.push("dichter Wald"); else if (m.tree >= 0.3) out.push("stellenweise bewaldet");
  if (m.wet > 0.35) out.push("viel Wasser");
  if (m.diversity >= 0.75) out.push("abwechslungsreiche Biome");
  if (m.known < 0.97) out.push("teils unerkundet");
  return out.filter((s, i) => out.indexOf(s) === i).slice(0, 4);
}

export interface FrontierOptions { home: V2; radius: number; exclusions: readonly Exclusion[]; margin?: number; count: number; maxDistance: number; seed: number }
export interface FrontierSpot { x: number; z: number; radius: number; why: string }

/** How far (in cells) a frontier cell looks for ungenerated neighbours, and how many it needs. */
const FRONTIER_REACH = 3, FRONTIER_MIN_UNEXPLORED = 4, FRONTIER_SPACING = 600;

/**
 * Where to let the server pre-generate terrain next: sampled, dry, flat enough, unbuilt and unclaimed land cells outside the
 * exclusions that have at least four ungenerated (or unmapped) cells within three cells. Spots keep 600 blocks between each
 * other and are ranked by local flatness, nearness to home and the amount of unexplored land next to them.
 */
export function frontierSpots(map: MacroMap, o: FrontierOptions): FrontierSpot[] {
  if (!(o.radius > 0) || !Number.isFinite(o.radius)) throw new RangeError("frontierSpots: radius must be positive");
  checkPoint(o.home, "home");
  const count = Math.floor(o.count), bounds = map.bounds();
  if (!(count >= 1) || !(o.maxDistance >= 0) || !bounds) return [];
  const [hx, hz] = o.home, maxD = o.maxDistance, rects = grownRects(o.exclusions, Math.max(0, finiteOr(o.margin, 90)));
  const cxLo = Math.max(Math.floor(bounds.minX / MACRO_CELL), Math.floor((hx - maxD) / MACRO_CELL)), cxHi = Math.min(Math.floor(bounds.maxX / MACRO_CELL), Math.floor((hx + maxD) / MACRO_CELL));
  const czLo = Math.max(Math.floor(bounds.minZ / MACRO_CELL), Math.floor((hz - maxD) / MACRO_CELL)), czHi = Math.min(Math.floor(bounds.maxZ / MACRO_CELL), Math.floor((hz + maxD) / MACRO_CELL));
  if (cxLo > cxHi || czLo > czHi) return [];
  const pad = FRONTIER_REACH + 1;
  const win = map.snapshot(cxLo - pad, czLo - pad, cxHi + pad, czHi + pad);
  const { gen, wet, built, claim, flags, fam, w: W } = win;
  const open = (at: number) => gen[at] === 1 ? (flags[at]! & FLAG_FLAT ? 1 : flags[at]! & FLAG_GENTLE ? 0.6 : 0) : 0;
  const ranked: { cx: number; cz: number; rank: number; unexplored: number; flatness: number; family: BiomeFamily }[] = [];
  for (let cz = czLo; cz <= czHi; cz++) {
    for (let cx = cxLo; cx <= cxHi; cx++) {
      const at = (cz - win.cz0) * W + (cx - win.cx0), f = flags[at]!;
      if (gen[at] !== 1 || claim[at] !== 0 || (f & (FLAG_STEEP | FLAG_WATER)) || wet[at]! >= FLAT_MAX_WET || built[at]! > 5) continue;
      const x = cx * MACRO_CELL + MACRO_CELL / 2, z = cz * MACRO_CELL + MACRO_CELL / 2, d = Math.hypot(x - hx, z - hz);
      if (d > maxD || rects.some(r => rectDistance(r, x, z) <= 0)) continue;
      let unexplored = 0;
      for (let dj = -FRONTIER_REACH; dj <= FRONTIER_REACH; dj++) {
        for (let di = -FRONTIER_REACH; di <= FRONTIER_REACH; di++) {
          if ((di || dj) && gen[at + dj * W + di] === 0) unexplored++;
        }
      }
      if (unexplored < FRONTIER_MIN_UNEXPLORED) continue;
      let flatness = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) flatness += open(at + dj * W + di);
      flatness /= 9;
      const rank = 0.55 * flatness + 0.30 / (1 + d / 1500) + 0.15 * Math.min(1, unexplored / 16) + (hash(o.seed ^ 0x4f7e, cx, cz) - 0.5) * 0.04;
      ranked.push({ cx, cz, rank, unexplored, flatness, family: BIOME_FAMILIES[fam[at]!] ?? "other" });
    }
  }
  ranked.sort((a, b) => b.rank - a.rank || a.cx - b.cx || a.cz - b.cz);
  const spots: FrontierSpot[] = [];
  for (const c of ranked) {
    if (spots.length >= count) break;
    const x = c.cx * MACRO_CELL + MACRO_CELL / 2, z = c.cz * MACRO_CELL + MACRO_CELL / 2;
    if (spots.some(s => Math.hypot(x - s.x, z - s.z) < FRONTIER_SPACING)) continue;
    spots.push({ x, z, radius: o.radius, why: `Rand des erkundeten Gebiets: ${c.flatness >= 0.5 ? FLAT_PHRASE[c.family] : "welliges Land"}, ${c.unexplored} unerkundete Zellen in Reichweite` });
  }
  return spots;
}

/** Overview of the survey: region and cell counts, how much of the regions was sampled, land/water/built shares of the sampled cells, biome families. */
export function describeMacro(map: MacroMap): MacroSummary {
  return map.summary();
}
