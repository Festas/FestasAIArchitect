import type { Position } from "@festas/shared";
import { validateState } from "./block-states.js";
import { didYouMean } from "./suggest.js";
import { plantTree, type TreeKind } from "./garden.js";
import { Furnisher, furnish, ladderShaft, quads, runner, wallBanners, type RoomKind, type Wood } from "./interior.js";
import { cw, DIRS, finalize, Grid, hash, noise2, pruneFloating, STEP, type Dir, type Props, type VoxelBlock } from "./voxel-kit.js";
import {
  DESIGN_MATERIALS, FLOWER_BLOCKS, ROOF_FAMILIES, STONE_FAMILIES, woodFamily,
  type DesignFeature, type DesignScript, type DesignSide, type DesignVolume, type Family, type WoodFamily, type WoodKey
} from "./design-schema.js";

/**
 * DesignScript compiler: turns the model's architectural composition into voxels. The model only decides *what*
 * (volumes, roofs, openings, features, motifs); every voxel-level craft decision (stair shapes, recessed infill,
 * reveals, overhangs, valleys, trims, support order) is made here, deterministically from the script and its seed.
 */
export type Rotation = 0 | 90 | 180 | 270;
export interface DesignPlan {
  recipe: DesignScript;
  rotation: Rotation;
  width: number; depth: number; height: number;
  blocks: VoxelBlock[];
  phases: { name: string; blocks: VoxelBlock[] }[];
  stances: Position[];
  gate: Position;
  sign: { target: Position; feet: Position };
  variant: string;
  /** `repairs` name the exact correction for each rejected motif block, ready to be told to the next draft. */
  report: { dropped: number; warnings: string[]; repairs: string[] };
  /** Compiler statistics for the digest (not part of the build). */
  stats: DesignStats;
}
export interface DesignStats {
  volumes: { id: string; shape: string; w: number; d: number; floors: number; base: number; top: number; roof: string; ridge: number }[];
  windows: number; doors: number; features: Record<string, number>;
}

export const FOOTPRINTS = { plot: { size: 19, height: 30 }, grand: { size: 59, height: 64 } } as const;
export const PHASE_ORDER = ["structure", "roof", "details", "interior", "landscape"] as const;
const PHASE_MAX = 3800;
const MATERIAL_SET = new Set(DESIGN_MATERIALS.map(m => m.slice("minecraft:".length)));

// ---- block property helpers -----------------------------------------------------------------------------------
const W = { waterlogged: "false" };
export const stairP = (facing: Dir, half: "bottom" | "top" = "bottom"): Props => ({ facing, half, shape: "straight", ...W });
export const slabP = (type: "bottom" | "top" | "double" = "bottom"): Props => ({ type, ...W });
const logP = (axis: "x" | "y" | "z" = "y"): Props => ({ axis });
const doorP = (facing: Dir, half: "lower" | "upper", hinge: "left" | "right" = "left"): Props =>
  ({ facing, half, hinge, open: "false", powered: "false" });
const trapP = (facing: Dir, open: boolean, half: "bottom" | "top" = "bottom"): Props =>
  ({ facing, half, open: String(open), powered: "false", ...W });
const lanternP = (hanging: boolean): Props => ({ hanging: String(hanging), ...W });
const LEAF: Props = { distance: "1", persistent: "true", ...W };
const opp = (d: Dir) => cw(d, 2);
const SIDE_DIR: Record<"n" | "e" | "s" | "w", Dir> = { n: "north", e: "east", s: "south", w: "west" };
const axisOfDir = (d: Dir): "x" | "z" => d === "east" || d === "west" ? "x" : "z";

// ---- palette ---------------------------------------------------------------------------------------------------
interface Pal {
  wall: string; mix: { block: string; weight: number }[]; wallFam?: Family;
  accent: Family; base: Family; roof: Family; trim: Family; frame: WoodFamily; inner: Wood;
  window: string; stained: string; floor: string; path: string; detail: string; banner: "red" | "white"; light: string;
}
const famOfFull = (full: string) => Object.values(STONE_FAMILIES).find(f => f.full === full);
function palette(s: DesignScript): Pal {
  const p = s.palette;
  const wallFam = famOfFull(p.wall);
  const mix = p.mix?.length ? [{ block: p.wall, weight: 10 }, ...p.mix]
    : wallFam?.weather.length ? [{ block: p.wall, weight: 12 }, ...wallFam.weather.map(b => ({ block: b, weight: 2 }))] : [{ block: p.wall, weight: 1 }];
  const frame = woodFamily(p.frame as WoodKey);
  const inner: Wood = p.frame === "spruce" || p.frame === "oak" || p.frame === "dark_oak" ? p.frame
    : p.frame === "birch" || p.frame === "pale_oak" ? "oak" : p.frame === "mangrove" || p.frame === "cherry" ? "dark_oak" : "spruce";
  return {
    wall: p.wall, mix, wallFam, accent: STONE_FAMILIES[p.accent], base: STONE_FAMILIES[p.base], roof: ROOF_FAMILIES[p.roof],
    trim: ROOF_FAMILIES[p.roofTrim], frame, inner, window: p.window, stained: p.stained ?? p.window, floor: p.floor, path: p.path,
    detail: p.detail, banner: p.banner ?? "red", light: p.light ?? "lantern"
  };
}

// ---- volumes -------------------------------------------------------------------------------------------------
type Shape = "rect" | "round" | "octagon";
interface Bounds { x0: number; x1: number; z0: number; z1: number }
export interface Vol {
  id: string; idx: number; spec: DesignVolume; shape: Shape;
  x0: number; x1: number; z0: number; z1: number;
  floors: number; fh: number; base: number; E: number;
  style: NonNullable<DesignVolume["walls"]>["style"]; jetty: number; jettyDirs: Dir[];
  roofType: NonNullable<DesignVolume["roof"]>["type"]; pitch: "low" | "mid" | "steep"; ridgeAxis: "x" | "z"; overhang: number; eaves: boolean;
  thick: number; masonry: boolean; open: boolean;
  /** Highest roof y over this volume (filled in by the roof pass). */
  top: number;
  generated?: string;
}
const inShape = (shape: Shape, b: Bounds, x: number, z: number) => {
  if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) return false;
  if (shape === "rect") return true;
  const w = b.x1 - b.x0 + 1, d = b.z1 - b.z0 + 1;
  if (shape === "octagon") {
    const c = Math.max(1, Math.round(Math.min(w, d) * 0.29));
    const dx = Math.min(x - b.x0, b.x1 - x), dz = Math.min(z - b.z0, b.z1 - z);
    return dx + dz >= c;
  }
  const cx = (b.x0 + b.x1) / 2, cz = (b.z0 + b.z1) / 2, rx = w / 2, rz = d / 2;
  return ((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2 <= 1.02 + 0.6 / Math.min(rx, rz) ** 2;
};
/** Footprint bounds of storey `f` (jetties grow upper floors on the eave sides). */
export function storeyBounds(v: Vol, f: number): Bounds {
  const e = Math.min(2, f * v.jetty);
  const b = { x0: v.x0, x1: v.x1, z0: v.z0, z1: v.z1 };
  for (const d of v.jettyDirs) {
    if (d === "north") b.z0 -= e; else if (d === "south") b.z1 += e; else if (d === "west") b.x0 -= e; else b.x1 += e;
  }
  return b;
}
export const inVol = (v: Vol, f: number, x: number, z: number) => inShape(v.shape, storeyBounds(v, Math.max(0, Math.min(v.floors - 1, f))), x, z);
/** 0 outside, 1 outer wall ring, 2 inner wall ring (thick walls), 3 interior. */
export function ring(v: Vol, f: number, x: number, z: number) {
  if (!inVol(v, f, x, z)) return 0;
  const near = (r: number) => {
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) if (!inVol(v, f, x + dx, z + dz)) return true;
    return false;
  };
  if (near(1)) return 1;
  if (v.thick > 1 && near(2)) return 2;
  return 3;
}
/** Storey index whose wall rows contain y, or -1 (floor layers belong to the storey above). */
export const storeyAt = (v: Vol, y: number) => y < v.base || y >= v.E ? -1 : Math.floor((y - v.base) / v.fh);

// ---- compile context -----------------------------------------------------------------------------------------
interface Run { d: Dir; cells: [number, number][]; posts: number[]; bays: { a: number; b: number }[] }
interface Opening { v: Vol; f: number; d: Dir; cells: [number, number][]; y0: number; y1: number; kind: string }
export class Ctx {
  readonly g = new Grid();
  readonly pal: Pal;
  readonly seed: number;
  readonly W: number; readonly D: number; readonly maxY: number;
  readonly vols: Vol[] = [];
  readonly warnings: string[] = [];
  readonly repairs: string[] = [];
  dropped = 0;
  readonly windows: Opening[] = [];
  readonly doors: { v: Vol; x: number; z: number; d: Dir; y: number; width: number }[] = [];
  readonly features: Record<string, number> = {};
  /** Ground cells (x,z) that must stay walkable: door approaches, paths, sign and stance spots. */
  readonly keep = new Set<string>();
  private readonly rings = new Map<string, Int8Array>();
  private readonly runCache = new Map<string, Run[]>();
  constructor(readonly s: DesignScript) {
    this.pal = palette(s);
    this.seed = s.seed;
    const F = FOOTPRINTS[s.footprint];
    let w = s.site?.[0], d = s.site?.[1];
    if (w === undefined || d === undefined) {
      const ex = Math.max(...s.volumes.map(v => v.x + v.w)) + 3, ez = Math.max(...s.volumes.map(v => v.z + v.d)) + 4;
      w ??= ex; d ??= ez;
    }
    if (s.site && (w > F.size || d > F.size)) this.warn(`site ${w}x${d} clamped to ${F.size}`);
    this.W = Math.max(9, Math.min(F.size, w));
    this.D = Math.max(9, Math.min(F.size, d));
    this.maxY = F.height - 1;
  }
  warn(m: string) { if (this.warnings.length < 40) this.warnings.push(m.slice(0, 120)); }
  repair(m: string) { if (this.repairs.length < 6 && !this.repairs.includes(m)) this.repairs.push(m.slice(0, 160)); }
  rnd(...v: number[]) { return hash(this.seed, ...v); }
  inSite(x: number, z: number) { return x >= 0 && x < this.W && z >= 0 && z < this.D; }
  ok(x: number, y: number, z: number) { return this.inSite(x, z) && y >= 0 && y <= this.maxY; }
  set(x: number, y: number, z: number, name: string, props: Props = {}) {
    if (!this.ok(x, y, z)) { if (name !== "air") this.dropped++; return; }
    this.g.set(x, y, z, name, props);
  }
  fill(x: number, y: number, z: number, name: string, props: Props = {}) {
    if (!this.ok(x, y, z)) { this.dropped++; return; }
    this.g.fill(x, y, z, name, props);
  }
  get(x: number, y: number, z: number) { return this.g.get(x, y, z); }
  empty(x: number, y: number, z: number) { return this.ok(x, y, z) && !this.g.get(x, y, z); }
  count(kind: string, n = 1) { this.features[kind] = (this.features[kind] ?? 0) + n; }
  /** Weighted, noise-clustered wall material (weathering patches rather than salt-and-pepper). */
  wallAt(x: number, y: number, z: number) {
    const mix = this.pal.mix;
    if (mix.length === 1) return mix[0].block;
    const total = mix.reduce((a, m) => a + m.weight, 0);
    const n = (noise2(this.seed + 71 + y * 13, x + z, y * 3 + (x - z), 2.3) * 0.75 + hash(this.seed, x, y, z) * 0.25) * total;
    let acc = 0;
    for (const m of mix) { acc += m.weight; if (n < acc) return m.block; }
    return mix[0].block;
  }
  famMix(f: Family, x: number, y: number, z: number, rate = 0.14) {
    return f.weather.length && hash(this.seed + 5, x, y, z) < rate ? f.weather[Math.floor(hash(this.seed + 6, x, y, z) * f.weather.length)] : f.full;
  }
  ring(v: Vol, f: number, x: number, z: number) {
    if (!this.inSite(x, z)) return ring(v, f, x, z);
    const key = `${v.idx}:${f}`;
    let a = this.rings.get(key);
    if (!a) { a = new Int8Array(this.W * this.D).fill(-1); this.rings.set(key, a); }
    const i = x * this.D + z;
    if (a[i] < 0) a[i] = ring(v, f, x, z);
    return a[i];
  }
  /** Inside the walled body (walls or interior) of any volume at height y, optionally excluding one volume. */
  body(x: number, y: number, z: number, except?: Vol) {
    return this.vols.some(v => v !== except && y >= v.base && y <= v.E && this.ring(v, Math.min(v.floors - 1, Math.max(0, storeyAt(v, y))), x, z) > 0);
  }
  /** Straight facade runs of a storey: posts at corners and bay rhythm, bays between them. */
  runs(v: Vol, f: number): Run[] {
    const key = `${v.idx}:${f}`;
    const hit = this.runCache.get(key);
    if (hit) return hit;
    const b = storeyBounds(v, f);
    const out: Run[] = [];
    for (const d of DIRS) {
      const [dx, dz] = STEP[d];
      const lines = new Map<number, number[]>();
      for (let x = b.x0; x <= b.x1; x++) for (let z = b.z0; z <= b.z1; z++) {
        if (this.ring(v, f, x, z) !== 1 || inVol(v, f, x + dx, z + dz)) continue;
        const [n, t] = axisOfDir(d) === "z" ? [z, x] : [x, z];
        (lines.get(n) ?? lines.set(n, []).get(n)!).push(t);
      }
      let best: [number, number, number] | undefined;
      for (const [n, ts] of lines) {
        ts.sort((p, q) => p - q);
        let a = ts[0];
        for (let i = 1; i <= ts.length; i++) {
          if (i < ts.length && ts[i] === ts[i - 1] + 1) continue;
          const e = ts[i - 1];
          const outer = d === "north" || d === "west" ? -n : n;
          if (!best || e - a > best[2] - best[1] || e - a === best[2] - best[1] && outer > (d === "north" || d === "west" ? -best[0] : best[0])) best = [n, a, e];
          if (i < ts.length) a = ts[i];
        }
      }
      if (!best) continue;
      const [n, a, e] = best;
      const cells: [number, number][] = [];
      for (let t = a; t <= e; t++) cells.push(axisOfDir(d) === "z" ? [t, n] : [n, t]);
      const spec = sideSpec(v, d);
      const rhythm = spec.rhythm ?? 4;
      const len = e - a;
      const nb = Math.max(1, Math.round(len / rhythm));
      const posts = [...new Set(Array.from({ length: nb + 1 }, (_, k) => Math.round(k * len / nb)))];
      const bays = posts.slice(1).map((p, k) => ({ a: posts[k] + 1, b: p - 1 })).filter(q => q.b >= q.a);
      out.push({ d, cells, posts, bays });
    }
    this.runCache.set(key, out);
    return out;
  }
}
export function sideSpec(v: Vol, d: Dir): DesignSide {
  const o = v.spec.openings;
  const k = ({ north: "n", east: "e", south: "s", west: "w" } as const)[d];
  return { ...(o?.all ?? {}), ...(o?.[k] ?? {}) };
}

// ---- normalisation -------------------------------------------------------------------------------------------
const TIMBER = new Set(["timber_frame", "half_timber", "open"]);
const clampN = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export function addVolume(c: Ctx, spec: DesignVolume, generated?: string): Vol | undefined {
  let id = spec.id;
  if (c.vols.some(v => v.id === id)) { id = `${id}_${c.vols.length}`; c.warn(`duplicate volume id ${spec.id}`); }
  const x = clampN(spec.x, 0, c.W - 3), z = clampN(spec.z, 0, c.D - 3);
  const w = clampN(spec.w, 3, c.W - x), d = clampN(spec.d, 3, c.D - z);
  if (x !== spec.x || z !== spec.z || w !== spec.w || d !== spec.d) c.warn(`volume ${id} trimmed to the ${c.W}x${c.D} site`);
  const parent = spec.on ? c.vols.find(v => v.id === spec.on) : undefined;
  if (spec.on && !parent) c.warn(`volume ${id}: unknown "on" ${spec.on}, placed on the ground`);
  const base = parent ? parent.E : spec.elevation ?? 0;
  const style = spec.walls?.style ?? "plain";
  const shape: Shape = spec.shape ?? "rect";
  let roofType = spec.roof?.type ?? (shape === "rect" ? "gable" : "cone");
  if (shape !== "rect" && ["gable", "half_hip", "gambrel", "lean_to"].includes(roofType)) {
    c.warn(`volume ${id}: ${roofType} roof on a ${shape} plan becomes a cone`);
    roofType = "cone";
  }
  let fh = spec.floorHeight ?? 4, floors = spec.floors;
  while (base + floors * fh > c.maxY - 3 && floors > 1) floors--;
  while (base + floors * fh > c.maxY - 3 && fh > 3) fh--;
  if (floors !== spec.floors || fh !== (spec.floorHeight ?? 4)) c.warn(`volume ${id} lowered to ${floors} floors of ${fh}`);
  if (base + floors * fh > c.maxY - 2) { c.warn(`volume ${id} dropped: too high`); return undefined; }
  const ridgeAxis = spec.roof?.ridge ?? (w >= d ? "x" : "z");
  let jetty = spec.walls?.jetty ?? 0;
  if (jetty && (shape !== "rect" || !TIMBER.has(style) || floors < 2)) { jetty = 0; c.warn(`volume ${id}: jetty needs a timber rect volume with 2+ floors`); }
  const reach = Math.min(2, (floors - 1) * jetty);
  const jettyDirs = (ridgeAxis === "x" ? ["north", "south"] : ["east", "west"] as Dir[]).filter(dir =>
    dir === "north" ? z - reach >= 0 : dir === "south" ? z + d - 1 + reach < c.D : dir === "west" ? x - reach >= 0 : x + w - 1 + reach < c.W) as Dir[];
  const min = Math.min(w, d);
  const v: Vol = {
    id, idx: c.vols.length, spec, shape, x0: x, x1: x + w - 1, z0: z, z1: z + d - 1, floors, fh, base, E: base + floors * fh,
    style, jetty, jettyDirs, roofType, pitch: spec.roof?.pitch ?? "mid", ridgeAxis, overhang: spec.roof?.overhang ?? 1,
    eaves: spec.roof?.eaves ?? true, thick: style === "open" ? 1 : min >= (shape === "round" ? 9 : 7) ? 2 : 1,
    masonry: !TIMBER.has(style), open: style === "open", top: base + floors * fh, generated
  };
  c.vols.push(v);
  return v;
}

const timberStorey = (v: Vol, f: number) => v.style === "timber_frame" || v.style === "open" || v.style === "half_timber" && f > 0;
const tangentNeg = (d: Dir): Dir => axisOfDir(d) === "z" ? "west" : "north";
const tangentPos = (d: Dir): Dir => axisOfDir(d) === "z" ? "east" : "south";
interface CellInfo { d: Dir; i: number; post: boolean; run: Run }
function runIndex(c: Ctx, v: Vol, f: number) {
  const m = new Map<string, CellInfo>();
  for (const run of c.runs(v, f)) run.cells.forEach(([x, z], i) => {
    const prev = m.get(`${x},${z}`);
    const post = run.posts.includes(i) || Boolean(prev?.post);
    if (!prev || post) m.set(`${x},${z}`, { d: run.d, i, post, run });
  });
  return m;
}
const outsideCount = (v: Vol, f: number, x: number, z: number) => DIRS.filter(d => !inVol(v, f, x + STEP[d][0], z + STEP[d][1])).length;

/** Floors, walls and plate of one volume; later volumes overwrite earlier ones where they overlap. */
export function buildShell(c: Ctx, v: Vol) {
  c.g.group = "structure";
  const P = c.pal, F = P.frame;
  const stoneFam = famOfFull(P.wall) ?? (P.base.full === P.accent.full ? P.base : P.accent);
  const b0 = storeyBounds(v, 0);
  if (v.base > 0 && !v.spec.on) {
    for (let x = b0.x0; x <= b0.x1; x++) for (let z = b0.z0; z <= b0.z1; z++) {
      const r = c.ring(v, 0, x, z);
      if (!r) continue;
      for (let y = 0; y < v.base; y++) if (r === 1 || y === 0) c.set(x, y, z, c.famMix(P.base, x, y, z, 0.2));
    }
  }
  const beamAxis = (info?: CellInfo): "x" | "y" | "z" => !info ? "y" : axisOfDir(info.d) === "z" ? "x" : "z";
  const plate = (f: number, y: number, top: boolean) => {
    const b = storeyBounds(v, f), idx = runIndex(c, v, f);
    for (let x = b.x0; x <= b.x1; x++) for (let z = b.z0; z <= b.z1; z++) {
      const r = c.ring(v, f, x, z);
      if (!r) continue;
      const info = idx.get(`${x},${z}`);
      const corner = r === 1 && outsideCount(v, f, x, z) >= 2;
      if (r === 1) {
        if (y === v.base) c.set(x, y, z, v.open || v.style === "arcade" ? P.base.full : c.famMix(P.base, x, y, z));
        else if (timberStorey(v, top ? f : f) || v.open) c.set(x, y, z, `stripped_${F.key}_log`, logP(corner ? "y" : beamAxis(info)));
        else c.set(x, y, z, v.style === "banded" || top ? P.accent.full : c.wallAt(x, y, z));
      } else c.set(x, y, z, y === v.base && (v.open || v.style === "arcade") ? P.path : y === v.base && r === 2 ? P.base.full : P.floor);
      if (r === 1 && f > 0 && !top && !inVol(v, f - 1, x, z)) {
        const into = DIRS.find(d => inVol(v, f - 1, x + STEP[d][0], z + STEP[d][1]));
        if (into) c.set(x, y - 1, z, F.stairs, stairP(into, "top"));
      }
    }
  };
  for (let f = 0; f < v.floors; f++) {
    const yb = v.base + f * v.fh;
    plate(f, yb, false);
    const b = storeyBounds(v, f), idx = runIndex(c, v, f), timber = timberStorey(v, f);
    const stoneFloor = v.style === "half_timber" && f === 0;
    for (let x = b.x0; x <= b.x1; x++) for (let z = b.z0; z <= b.z1; z++) {
      const r = c.ring(v, f, x, z);
      if (!r) continue;
      const info = idx.get(`${x},${z}`);
      const corner = r === 1 && outsideCount(v, f, x, z) >= 2;
      const post = corner || Boolean(info?.post);
      for (let k = 1; k < v.fh; k++) {
        const y = yb + k, top = k === v.fh - 1;
        if (r === 3 || r === 2 && (v.open || v.style === "arcade" && f === 0)) { c.set(x, y, z, "air"); continue; }
        if (r === 2) { c.set(x, y, z, stoneFloor ? c.famMix(stoneFam, x, y, z, 0.25) : c.wallAt(x, y, z)); continue; }
        if (v.open) {
          if (post) c.set(x, y, z, F.log, logP());
          else if (f > 0 && k === 1) c.set(x, y, z, F.fence);
          else c.set(x, y, z, "air");
          continue;
        }
        if (v.style === "arcade" && f === 0) {
          if (post) { c.set(x, y, z, c.famMix(P.accent, x, y, z), {}); continue; }
          if (!top) { c.set(x, y, z, "air"); continue; }
          const neg = info && info.run.posts.includes(info.i - 1), pos = info && info.run.posts.includes(info.i + 1);
          if (info && (neg || pos) && !(neg && pos)) c.set(x, y, z, P.accent.stairs, stairP(neg ? tangentNeg(info.d) : tangentPos(info.d), "top"));
          else c.set(x, y, z, P.accent.slab, slabP("top"));
          continue;
        }
        if (timber) {
          if (post) { c.set(x, y, z, F.log, logP()); continue; }
          if (!info || v.thick === 1) { c.set(x, y, z, c.wallAt(x, y, z)); continue; }
          const bay = info.run.bays.find(q => info.i >= q.a && info.i <= q.b);
          const wide = bay && bay.b - bay.a >= 2;
          if (top && wide && (info.i === bay.a || info.i === bay.b)) {
            c.set(x, y, z, F.stairs, stairP(info.i === bay.a ? tangentNeg(info.d) : tangentPos(info.d), "top"));
          } else c.set(x, y, z, "air");
          continue;
        }
        if (f === 0 && k === 1 && v.base === 0) { c.set(x, y, z, c.famMix(P.base, x, y, z)); continue; }
        if (corner) { c.set(x, y, z, v.style === "rusticated" || k % 2 ? P.accent.full : c.famMix(P.accent, x, y, z, 0.3)); continue; }
        if (v.style === "rusticated" && f === 0) { c.set(x, y, z, k % 2 ? P.base.full : P.accent.full); continue; }
        c.set(x, y, z, stoneFloor ? c.famMix(stoneFam, x, y, z, 0.25) : c.wallAt(x, y, z));
      }
    }
  }
  plate(v.floors - 1, v.E, true);
}

// ---- openings ------------------------------------------------------------------------------------------------
const later = (c: Ctx, v: Vol, x: number, y: number, z: number) =>
  c.vols.some(u => u.idx > v.idx && y >= u.base && y <= u.E && c.ring(u, clampN(storeyAt(u, y), 0, u.floors - 1), x, z) > 0);
/** The wall cell still belongs to v and looks onto open air (not into another volume). */
function exposed(c: Ctx, v: Vol, x: number, y: number, z: number, d: Dir) {
  const [dx, dz] = STEP[d];
  return !later(c, v, x, y, z) && !c.body(x + dx, y, z + dz, v) && c.inSite(x + dx, z + dz);
}
const cellAt = (run: Run, i: number) => run.cells[clampN(i, 0, run.cells.length - 1)];

function placeDoor(c: Ctx, v: Vol, run: Run, kind: NonNullable<DesignSide["door"]>) {
  const d = run.d, [dx, dz] = STEP[d], P = c.pal, F = P.frame, y0 = v.base + 1;
  const mid = (run.cells.length - 1) / 2;
  const need = { single: 1, double: 2, arched: 1, portal: 2, none: 0 } as const;
  const bays = [...run.bays].sort((p, q) => Math.abs((p.a + p.b) / 2 - mid) - Math.abs((q.a + q.b) / 2 - mid));
  let type: string = kind;
  if (type === "portal" && (v.fh < 5 || v.thick < 2)) type = "double";
  if (type === "arched" && v.thick < 2) type = "single";
  const bay = bays.find(q => q.b - q.a + 1 >= need[type as keyof typeof need] && run.cells.slice(q.a, q.b + 1).every(([x, z]) => exposed(c, v, x, y0, z, d)))
    ?? bays.find(q => run.cells.slice(q.a, q.b + 1).some(([x, z]) => exposed(c, v, x, y0, z, d)));
  if (!bay) return undefined;
  const L = bay.b - bay.a + 1;
  if (type !== "single" && L < 2) type = "single";
  const w = type === "double" || type === "portal" ? 2 : 1;
  const s = bay.a + Math.floor((L - w) / 2);
  const open = type === "portal" ? Math.min(L, w + 2) : type === "arched" ? Math.min(L, 3) : w;
  const os = bay.a + Math.floor((L - open) / 2);
  const rows = type === "portal" ? Math.min(4, v.fh - 1) : type === "arched" ? Math.min(3, v.fh - 1) : 2;
  const inward = opp(d), [ix, iz] = STEP[inward];
  const doorPlane = (x: number, z: number): [number, number] => v.thick > 1 ? [x + ix, z + iz] : [x, z];
  c.g.group = "structure";
  for (let i = os; i < os + open; i++) {
    const [x, z] = cellAt(run, i);
    for (let k = 1; k <= rows; k++) {
      const haunch = rows >= 3 && k === rows && open >= 3 && (i === os || i === os + open - 1);
      if (v.thick > 1) c.set(x, v.base + k, z, haunch ? P.accent.stairs : "air", haunch ? stairP(i === os ? tangentNeg(d) : tangentPos(d), "top") : {});
    }
  }
  for (let i = s; i < s + w; i++) {
    const [x, z] = doorPlane(...cellAt(run, i));
    const hinge = w === 2 ? (i === s ? "left" : "right") : "left";
    c.set(x, y0, z, F.door, doorP(d, "lower", hinge));
    c.set(x, y0 + 1, z, F.door, doorP(d, "upper", hinge));
    if (v.thick > 1 && rows > 2) for (let k = 3; k <= rows; k++) c.set(x, v.base + k, z, k === 3 && type === "portal" ? P.stained : c.wallAt(x, v.base + k, z));
  }
  const lintelY = v.base + rows + 1;
  if (lintelY < v.base + v.fh) for (let i = os - 1; i <= os + open; i++) {
    const [x, z] = cellAt(run, i);
    if (!exposed(c, v, x, lintelY, z, d)) continue;
    const key = (i === os + Math.floor(open / 2) && open % 2 === 1 && open >= 3);
    c.set(x, lintelY, z, key ? P.detail : timberStorey(v, 0) ? `stripped_${F.key}_log` : P.accent.full,
      key || !timberStorey(v, 0) ? {} : logP(axisOfDir(d) === "z" ? "x" : "z"));
  }
  if (v.base > 0) {
    for (let k = 1; k <= v.base; k++) for (let i = os - (open < 3 ? 1 : 0); i < os + open + (open < 3 ? 1 : 0); i++) {
      const [x, z] = cellAt(run, i);
      const sx = x + dx * k, sz = z + dz * k, sy = v.base - k + 1;
      c.set(sx, sy, sz, P.base.stairs, stairP(inward));
      for (let y = 1; y < sy; y++) c.set(sx, y, sz, P.base.full);
    }
  }
  const [mx, mz] = cellAt(run, s);
  const ox = mx + dx * (v.base + 1), oz = mz + dz * (v.base + 1);
  for (let i = os - 1; i <= os + open; i++) for (let k = 1; k <= v.base + 2; k++) {
    const [x, z] = cellAt(run, i);
    c.keep.add(`${x + dx * k},${z + dz * k}`);
  }
  c.doors.push({ v, x: ox, z: oz, d, y: v.base + 1, width: open });
  return { a: os, b: os + open - 1 };
}

function placeWindow(c: Ctx, v: Vol, f: number, run: Run, bay: { a: number; b: number }, spec: DesignSide, balcony: boolean) {
  const d = run.d, [dx, dz] = STEP[d], P = c.pal, F = P.frame, yb = v.base + f * v.fh, fh = v.fh;
  let kind: string = spec.window ?? (v.masonry ? (f === 0 && v.style !== "arcade" ? "tall" : "tall") : "double");
  if (kind === "none") return;
  const L = bay.b - bay.a + 1;
  const wb = fh >= 4 ? 2 : 1;
  let wt = fh >= 5 ? fh - 2 : fh - 1;
  let w = 1;
  if (kind === "round" && (L < 3 || fh < 5)) kind = "small";
  if (kind === "arched" && L < 3) kind = "tall";
  if (kind === "lancet" && L < 2) kind = "tall";
  if (kind === "small") wt = Math.min(wt, wb + 1);
  if (kind === "tall") w = L % 2 === 0 ? Math.min(2, L) : 1;
  if (kind === "double") w = L >= 3 && L % 2 === 1 ? 3 : Math.min(2, L);
  if (kind === "arched" || kind === "round") w = 3;
  if (kind === "lancet") { w = 2; if (fh >= 5) wt = fh - 1; }
  if (kind === "round") wt = wb + 2;
  if (L >= 3 && w > L - 2) {
    w = Math.max(1, L - 2);
    if (w < 3 && (kind === "arched" || kind === "round")) kind = w === 2 ? "lancet" : "tall";
  }
  if (balcony) { kind = "door"; w = Math.min(w, 2); }
  const s = bay.a + Math.floor((L - w) / 2);
  const cols = Array.from({ length: w }, (_, j) => cellAt(run, s + j));
  const y0 = balcony ? yb + 1 : yb + wb, y1 = balcony ? Math.max(yb + 2, yb + wt) : yb + wt;
  for (const [x, z] of cols) for (let y = y0; y <= y1; y++) if (!exposed(c, v, x, y, z, d)) return;
  const inward = opp(d), [ix, iz] = STEP[inward];
  const thick = v.thick > 1;
  const glassAt = (x: number, z: number): [number, number] => thick ? [x + ix, z + iz] : [x, z];
  c.g.group = "structure";
  cols.forEach(([x, z], j) => {
    const edge = j === 0 ? tangentNeg(d) : tangentPos(d);
    const isEdge = j === 0 || j === w - 1;
    for (let y = y0; y <= y1; y++) {
      const [gx, gz] = glassAt(x, z);
      let deco: [string, Props] | undefined;
      if (kind === "arched" && isEdge && y === y1) deco = [P.accent.stairs, stairP(edge, "top")];
      if (kind === "lancet" && y === y1) deco = [P.accent.stairs, stairP(edge, "top")];
      if (kind === "round" && isEdge && (y === y1 || y === y0)) deco = [P.accent.stairs, stairP(edge, y === y1 ? "top" : "bottom")];
      if (kind === "double" && w === 3 && j === 1) deco = timberStorey(v, f) ? [F.log, logP()] : [P.accent.wall, {}];
      if (kind === "door") {
        const hinge = w === 2 ? (j === 0 ? "left" : "right") : "left";
        if (y <= yb + 2) { c.set(gx, y, gz, F.door, doorP(d, y === yb + 1 ? "lower" : "upper", hinge)); if (thick) c.set(x, y, z, "air"); continue; }
      }
      if (thick) { c.set(gx, y, gz, P.window); c.set(x, y, z, deco ? deco[0] : "air", deco?.[1] ?? {}); }
      else c.set(x, y, z, deco ? deco[0] : P.window, deco?.[1] ?? {});
    }
  });
  const outside = (i: number, y: number) => { const [x, z] = cellAt(run, i); return [x + dx, y, z + dz] as const; };
  const lintelRow = y1 + 1;
  const masonry = !timberStorey(v, f);
  if ((spec.lintel ?? masonry) && lintelRow < yb + fh && kind !== "lancet" && kind !== "round") {
    for (let i = s - (kind === "arched" ? 0 : 1); i <= s + w - (kind === "arched" ? 1 : 0); i++) {
      const [x, z] = cellAt(run, i);
      if (!exposed(c, v, x, lintelRow, z, d)) continue;
      const keystone = w % 2 === 1 && i === s + (w >> 1) && (kind === "arched" || w === 3);
      if (keystone) c.set(x, lintelRow, z, P.detail);
      else if (masonry) c.set(x, lintelRow, z, P.accent.full);
      else c.set(x, lintelRow, z, `stripped_${F.key}_log`, logP(axisOfDir(d) === "z" ? "x" : "z"));
    }
  }
  if (balcony) {
    for (let i = s - 1; i <= s + w; i++) {
      const [x, y, z] = outside(i, yb);
      if (!c.empty(x, y, z) || c.body(x, y, z)) continue;
      c.set(x, y, z, F.slab, slabP("top"));
      c.set(x, y + 1, z, F.fence);
      if (i === s - 1 || i === s + w) c.fill(x, y - 1, z, F.stairs, stairP(inward, "top"));
    }
    c.count("balcony");
  } else {
    if (spec.sills ?? true) for (let i = s; i < s + w; i++) {
      const [wx, wz] = cellAt(run, i);
      const recessed = thick && c.empty(wx, y0 - 1, wz);
      const [x, y, z] = recessed ? [wx, y0 - 1, wz] : outside(i, y0 - 1);
      if (c.empty(x, y, z) && (recessed || !c.body(x, y, z)) && y > 0) c.set(x, y, z, masonry ? P.accent.stairs : F.stairs, stairP(inward, "top"));
    }
    const room = L - w >= (thick && !masonry ? 4 : 2);
    if ((spec.shutters ?? !masonry) && room && w <= 2 && kind !== "arched" && kind !== "lancet") for (const i of [s - 1, s + w]) {
      for (let y = y0; y <= y1; y++) {
        const [x, , z] = outside(i, y);
        const [wx, wz] = cellAt(run, i);
        if (c.empty(x, y, z) && !c.body(x, y, z) && c.get(wx, y, wz)) c.set(x, y, z, F.trapdoor, trapP(d, true, y === y0 ? "bottom" : "top"));
      }
    }
  }
  c.windows.push({ v, f, d, cells: cols, y0, y1, kind });
}

export function carveOpenings(c: Ctx, v: Vol) {
  if (v.open) return;
  for (let f = 0; f < v.floors; f++) {
    if (v.style === "arcade" && f === 0) continue;
    for (const run of c.runs(v, f)) {
      const spec = sideSpec(v, run.d);
      let doorBay: { a: number; b: number } | undefined;
      if (f === 0 && spec.door && spec.door !== "none") doorBay = placeDoor(c, v, run, spec.door);
      const free = run.bays.filter(q => !doorBay || q.b < doorBay.a - 1 || q.a > doorBay.b + 1);
      const mid = (run.cells.length - 1) / 2;
      const byCentre = [...free].sort((p, q) => Math.abs((p.a + p.b) / 2 - mid) - Math.abs((q.a + q.b) / 2 - mid));
      const balconies = new Set(f > 0 ? byCentre.slice(0, spec.balconies ?? 0) : []);
      for (const bay of free) placeWindow(c, v, f, run, bay, spec, balconies.has(bay));
    }
  }
}

/** Doorways through walls shared by touching volumes on the same level. */
export function connectVolumes(c: Ctx) {
  for (const v of c.vols) for (const u of c.vols) {
    if (u.idx >= v.idx || u.base !== v.base || u.open || v.open) continue;
    const y = v.base + 1;
    let done = false;
    for (const run of c.runs(v, 0)) {
      if (done) break;
      const [dx, dz] = STEP[run.d], [ix, iz] = STEP[opp(run.d)];
      const mid = (run.cells.length - 1) / 2;
      const order = run.cells.map((_, i) => i).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
      for (const i of order) {
        if (run.posts.includes(i)) continue;
        const [x, z] = run.cells[i];
        let k = 1;
        while (k <= 3 && c.ring(u, 0, x + dx * k, z + dz * k) > 0 && c.ring(u, 0, x + dx * k, z + dz * k) < 3 && c.ring(v, 0, x + dx * k, z + dz * k) !== 3) k++;
        if (k > 3 || c.ring(u, 0, x + dx * k, z + dz * k) !== 3) continue;
        let back = 0;
        while (back < 2 && c.ring(v, 0, x + ix * (back + 1), z + iz * (back + 1)) < 3) back++;
        if (back >= 2) continue;
        for (let j = -back; j < k; j++) for (let yy = y; yy <= y + 1; yy++) c.set(x + dx * j, yy, z + dz * j, "air");
        done = true;
        break;
      }
    }
  }
}

// ---- roofs ---------------------------------------------------------------------------------------------------
const PITCHED = new Set(["gable", "hip", "half_hip", "gambrel", "mansard", "cone", "spire", "dome", "lean_to"]);
const SLOPE: Record<string, [number, number, number]> = {
  gable: [0.5, 1, 2], hip: [0.5, 1, 2], half_hip: [0.5, 1, 2], lean_to: [0.5, 0.5, 1], gambrel: [0.5, 1, 2], mansard: [0.5, 1, 2],
  cone: [1, 1.5, 2.5], spire: [2.5, 3.5, 4.5], dome: [0.7, 1, 1.4]
};
interface RoofField { v: Vol; H: Map<string, number>; over: Set<string>; edge: Set<string>; slopes: Dir[]; dormers: Dormer[] }
interface Dormer { d: Dir; cells: { x: number; z: number; u: number; j: number }[] }
const K = (x: number, z: number) => `${x},${z}`;
const unK = (k: string) => k.split(",").map(Number) as [number, number];

function leanHigh(c: Ctx, v: Vol): Dir {
  const b = storeyBounds(v, v.floors - 1);
  const touches = (d: Dir) => {
    for (let x = b.x0; x <= b.x1; x++) for (let z = b.z0; z <= b.z1; z++) {
      if (!inVol(v, v.floors - 1, x, z)) continue;
      const [dx, dz] = STEP[d];
      if (!inVol(v, v.floors - 1, x + dx, z + dz) && c.body(x + dx, v.E + 1, z + dz, v)) return true;
    }
    return false;
  };
  return DIRS.find(touches) ?? "north";
}

function roofField(c: Ctx, v: Vol): RoofField {
  const b = storeyBounds(v, v.floors - 1);
  const type = v.roofType;
  const o = ["cone", "spire", "dome"].includes(type) ? Math.min(1, v.overhang) : v.overhang;
  const fb = { x0: b.x0 - o, x1: b.x1 + o, z0: b.z0 - o, z1: b.z1 + o };
  const s = SLOPE[type][["low", "mid", "steep"].indexOf(v.pitch)];
  const high = type === "lean_to" ? leanHigh(c, v) : "north";
  const slopes: Dir[] = type === "gable" || type === "gambrel" ? (v.ridgeAxis === "x" ? ["north", "south"] : ["east", "west"])
    : type === "lean_to" ? [opp(high)] : [...DIRS];
  const inField = (x: number, z: number) => v.shape === "rect" ? x >= fb.x0 && x <= fb.x1 && z >= fb.z0 && z <= fb.z1 : inShape(v.shape, fb, x, z);
  const cx = (fb.x0 + fb.x1) / 2, cz = (fb.z0 + fb.z1) / 2, rx = (fb.x1 - fb.x0 + 1) / 2, rz = (fb.z1 - fb.z0 + 1) / 2;
  const span = v.ridgeAxis === "x" ? rz : rx;
  const H = new Map<string, number>(), over = new Set<string>(), edge = new Set<string>();
  // Chebyshev distance to the field border (hip-like roofs on any plan shape).
  const dist = new Map<string, number>();
  const queue: [number, number][] = [];
  const N8 = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  for (let x = fb.x0; x <= fb.x1; x++) for (let z = fb.z0; z <= fb.z1; z++) {
    if (inField(x, z) && N8.some(([dx, dz]) => !inField(x + dx, z + dz))) { dist.set(K(x, z), 0); queue.push([x, z]); }
  }
  for (let qi = 0; qi < queue.length; qi++) {
    const [x, z] = queue[qi], k = dist.get(K(x, z))!;
    for (const [dx, dz] of N8) {
      const nk = K(x + dx, z + dz);
      if (!dist.has(nk) && inField(x + dx, z + dz)) { dist.set(nk, k + 1); queue.push([x + dx, z + dz]); }
    }
  }
  for (const [key, hk] of dist) {
    const [x, z] = unK(key);
    const gk = v.ridgeAxis === "x" ? Math.min(z - fb.z0, fb.z1 - z) : Math.min(x - fb.x0, fb.x1 - x);
    let k: number;
    if (type === "gable" || type === "gambrel") k = gk;
    else if (type === "lean_to") k = high === "north" ? fb.z1 - z : high === "south" ? z - fb.z0 : high === "west" ? fb.x1 - x : x - fb.x0;
    else if (v.shape === "round" || type === "cone" && v.shape !== "rect" || type === "dome" || type === "spire") {
      const e = Math.sqrt(((x - cx) / rx) ** 2 + ((z - cz) / rz) ** 2);
      k = Math.max(0, (1 - e) * Math.min(rx, rz) - 0.5 + 0.5);
      k = Math.min(k, hk + 0.99);
    } else k = hk;
    let rise: number;
    if (k < o) { rise = -(o - k) * Math.min(s, 1); over.add(key); }
    else if (type === "gambrel" || type === "mansard") {
      const k1 = Math.max(1, Math.round((span - o) * 0.35));
      const t = k - o;
      rise = t <= k1 ? 2 * t : 2 * k1 + 0.5 * (t - k1) * (v.pitch === "steep" ? 2 : 1);
    } else if (type === "dome") {
      const R = Math.max(1, Math.min(rx, rz) - o);
      const t = Math.min(1, (k - o) / R);
      rise = R * s * Math.sqrt(1 - (1 - t) ** 2);
    } else if (type === "half_hip") {
      const g = s * (gk - o), hp = s * (hk - o);
      rise = Math.min(g, hp + 0.55 * s * (span - o));
    } else rise = s * (k - o);
    H.set(key, Math.min(2 * c.maxY, 2 * (v.E + 2) + Math.round(2 * rise)));
    if (DIRS.some(d => !inField(x + STEP[d][0], z + STEP[d][1]))) edge.add(key);
  }
  return { v, H, over, edge, slopes, dormers: [] };
}

/** Dormers: small gables standing out of an eave slope; merged into the field so they intersect like valleys. */
function addDormer(c: Ctx, fld: RoofField, d: Dir, t: number) {
  const v = fld.v, [dx, dz] = STEP[d], [ix, iz] = STEP[opp(d)];
  const run = c.runs(v, v.floors - 1).find(r => r.d === d);
  if (!run || !fld.slopes.includes(d)) return false;
  const [wx, wz] = run.cells[clampN(t, 2, run.cells.length - 3)];
  const ridgeH = 2 * (v.E + 4);
  const dm: Dormer = { d, cells: [] };
  for (let j = -1; j <= 7; j++) {
    let any = false;
    for (let u = -2; u <= 2; u++) {
      const tx = axisOfDir(d) === "z" ? u : 0, tz = axisOfDir(d) === "z" ? 0 : u;
      const x = wx + tx + ix * j, z = wz + tz + iz * j;
      const key = K(x, z), cur = fld.H.get(key);
      if (cur === undefined) continue;
      const h = ridgeH - 2 * Math.abs(u) - (j < 0 ? 0 : 0);
      if (h > cur) { fld.H.set(key, h); fld.over.delete(key); dm.cells.push({ x, z, u, j }); any = true; }
    }
    if (!any && j >= 0) break;
  }
  void dx; void dz;
  fld.dormers.push(dm);
  return dm.cells.length > 0;
}

export function buildRoofs(c: Ctx, roofY: Map<string, number>) {
  const P = c.pal;
  const fields = c.vols.filter(v => PITCHED.has(v.roofType)).map(v => roofField(c, v));
  for (const f of c.s.features ?? []) if (f.type === "dormer") {
    const fld = fields.find(q => q.v.id === (f.volume ?? c.vols[0]?.id));
    const d = SIDE_DIR[f.side ?? "s"];
    const run = fld && c.runs(fld.v, fld.v.floors - 1).find(r => r.d === d);
    if (!fld || !run) { c.warn("dormer needs a gable/hip volume side with an eave"); continue; }
    const n = f.count ?? 1, len = run.cells.length;
    for (let i = 0; i < n; i++) {
      const t = Math.round((i + 1) * len / (n + 1)) - 1 + (f.offset ?? 0);
      if (addDormer(c, fld, d, t)) c.count("dormer");
    }
  }
  // Clusters: touching roofs at similar heights merge (max), which yields valleys and clean intersections.
  const top = (f: RoofField) => Math.max(...f.H.values()) / 2;
  const touch = (a: RoofField, b: RoofField) => {
    for (const k of a.H.keys()) {
      const [x, z] = unK(k);
      if (b.H.has(k) || DIRS.some(d => b.H.has(K(x + STEP[d][0], z + STEP[d][1])))) return true;
    }
    return false;
  };
  const group = fields.map((_, i) => i);
  const find = (i: number): number => group[i] === i ? i : (group[i] = find(group[i]));
  for (let i = 0; i < fields.length; i++) for (let j = 0; j < i; j++) {
    const a = fields[i], b = fields[j];
    if (a.v.E <= top(b) && b.v.E <= top(a) && Math.abs(a.v.E - b.v.E) <= 4 && touch(a, b)) group[find(i)] = find(j);
  }
  // Gable ridges run on into the roof they meet, so the junction becomes a valley instead of a blunt gable end.
  for (const a of fields) if (a.v.roofType === "gable" || a.v.roofType === "gambrel") {
    for (const b of fields) if (b !== a && find(fields.indexOf(a)) === find(fields.indexOf(b))) {
      const along: Dir[] = a.v.ridgeAxis === "x" ? ["east", "west"] : ["north", "south"];
      for (const d of along) {
        const [dx, dz] = STEP[d];
        const add = new Map<string, number>();
        for (const [k, h] of a.H) {
          const [x, z] = unK(k);
          if (a.H.has(K(x + dx, z + dz))) continue;
          for (let step = 1; step < 30; step++) {
            const nk = K(x + dx * step, z + dz * step), bh = b.H.get(nk);
            if (bh === undefined || bh >= h) break;
            add.set(nk, h);
          }
        }
        for (const [k, h] of add) a.H.set(k, h);
      }
    }
  }
  const clusters = new Map<number, RoofField[]>();
  fields.forEach((f, i) => (clusters.get(find(i)) ?? clusters.set(find(i), []).get(find(i))!).push(f));
  c.g.group = "roof";
  for (const members of clusters.values()) {
    const M = new Map<string, number>(), own = new Map<string, RoofField>();
    for (const f of members) for (const [k, h] of f.H) if (!M.has(k) || h > M.get(k)!) { M.set(k, h); own.set(k, f); }
    const ys = new Map<string, number>();
    const yOf = (h: number) => h % 2 === 0 ? h / 2 - 1 : (h - 1) / 2;
    for (const [k, h] of M) ys.set(k, yOf(h));
    for (const [k, h] of M) {
      const [x, z] = unK(k);
      const fld = own.get(k)!, v = fld.v;
      if (!c.inSite(x, z)) continue;
      const y = ys.get(k)!;
      if (c.body(x, y, z)) continue;
      const lowers = DIRS.filter(d => {
        const n = M.get(K(x + STEP[d][0], z + STEP[d][1]));
        return n === undefined ? fld.slopes.includes(d) : n < h;
      });
      const alt = P.roof.weather.length && STONE_FAMILIES[c.s.palette.roof] && P.roof.alt &&
        hash(c.seed + 97, x, z) < 0.05 + 0.1 * Math.max(0, noise2(c.seed + 98, x, z, 4)) ? ROOF_FAMILIES[P.roof.alt] : undefined;
      const fam = v.eaves && fld.edge.has(k) && !fld.dormers.some(dm => dm.cells.some(q => q.x === x && q.z === z && q.j >= 0)) ? P.trim : alt ?? P.roof;
      const opposite = lowers.length >= 3 || lowers.length === 2 && opp(lowers[0]) === lowers[1];
      if (opposite || lowers.length === 0) {
        c.fill(x, y, z, fam.full);
        if (opposite && y + 1 <= c.maxY) {
          const finial = lowers.length === 4 && (v.roofType === "spire" || v.roofType === "cone" || v.roofType === "hip");
          if (finial) { c.fill(x, y + 1, z, P.accent.wall); if (v.roofType === "spire" && y + 2 <= c.maxY) c.fill(x, y + 2, z, P.accent.wall); }
          else c.fill(x, y + 1, z, P.trim.slab, slabP());
        }
      } else if (h % 2 === 0) c.fill(x, y, z, fam.stairs, stairP(opp(lowers[0])));
      else c.fill(x, y, z, fam.slab, slabP());
      roofY.set(k, Math.max(roofY.get(k) ?? 0, y + (opposite ? 1 : 0)));
      if (fld.over.has(k)) continue;
      let low = y;
      for (const d of DIRS) {
        const n = ys.get(K(x + STEP[d][0], z + STEP[d][1]));
        low = Math.min(low, n === undefined ? y - 1 : n);
      }
      for (let yy = Math.max(y - low >= 2 ? low : low + 1, v.E + 1); yy < y; yy++) if (!c.body(x, yy, z)) c.fill(x, yy, z, (alt ?? P.roof).full);
    }
    for (const fld of members) {
      const v = fld.v, f = v.floors - 1;
      v.top = Math.max(v.top, ...[...fld.H.keys()].map(k => ys.get(k) ?? 0));
      const idx = runIndex(c, v, f);
      const b = storeyBounds(v, f);
      c.g.group = "roof";
      for (let x = b.x0; x <= b.x1; x++) for (let z = b.z0; z <= b.z1; z++) {
        if (c.ring(v, f, x, z) !== 1) continue;
        const ry = ys.get(K(x, z));
        if (ry === undefined) continue;
        const info = idx.get(K(x, z));
        for (let y = v.E + 1; y < ry; y++) {
          if (c.body(x, y, z, v)) continue;
          const post = timberStorey(v, f) && (info?.post || info && info.i === (info.run.cells.length - 1) >> 1);
          c.fill(x, y, z, post ? P.frame.log : c.wallAt(x, y, z), post ? logP() : {});
        }
      }
      for (const run of c.runs(v, f)) {
        if (fld.slopes.includes(run.d) || v.shape !== "rect") continue;
        const i = (run.cells.length - 1) >> 1;
        for (const j of run.cells.length % 2 ? [i] : [i, i + 1]) {
          const [x, z] = run.cells[j];
          const ry = ys.get(K(x, z)) ?? 0;
          if (ry - (v.E + 1) < 4 || !exposed(c, v, x, v.E + 2, z, run.d)) continue;
          for (let y = v.E + 2; y <= Math.min(v.E + 3, ry - 2); y++) c.set(x, y, z, P.window);
          c.count("attic_window");
        }
      }
      for (const dm of fld.dormers) {
        const [ix, iz] = STEP[opp(dm.d)];
        for (const q of dm.cells) {
          const ry = ys.get(K(q.x, q.z));
          if (ry === undefined || q.j < 0) continue;
          const mainY = v.E + 1 + Math.max(0, q.j) * 1;
          if (q.u === 0) {
            for (let y = v.E + 1; y < ry; y++) {
              if (q.j === 0 && y <= v.E + 2) c.set(q.x, y, q.z, P.window);
              else if (q.j === 0) c.set(q.x, y, q.z, c.wallAt(q.x, y, q.z));
              else c.set(q.x, y, q.z, "air");
            }
          } else if (Math.abs(q.u) === 1) {
            for (let y = Math.min(mainY, v.E + 1); y < ry; y++) c.set(q.x, y, q.z, q.j === 0 ? P.frame.log : c.wallAt(q.x, y, q.z), q.j === 0 ? logP() : {});
          }
          void ix; void iz;
        }
        c.windows.push({ v, f, d: dm.d, cells: [], y0: v.E + 1, y1: v.E + 2, kind: "dormer" });
      }
    }
  }
}

/** Roof cells that only touch the rest diagonally get a hidden support column (attic side) down to the structure. */
export function supportRoofs(c: Ctx) {
  const FACES6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const reached = new Set<string>();
  const spread = (start: string[]) => {
    const queue = [...start];
    for (const k of start) reached.add(k);
    while (queue.length) {
      const [x, y, z] = queue.pop()!.split(",").map(Number);
      for (const [dx, dy, dz] of FACES6) {
        const k = `${x + dx},${y + dy},${z + dz}`;
        if (!reached.has(k) && c.g.cells.has(k)) { reached.add(k); queue.push(k); }
      }
    }
  };
  spread([...c.g.cells.values()].filter(q => q.y === 0).map(q => `${q.x},${q.y},${q.z}`));
  const loose = [...c.g.cells.values()].filter(q => q.group === "roof" && !reached.has(`${q.x},${q.y},${q.z}`)).sort((a, b) => a.y - b.y);
  c.g.group = "roof";
  for (const q of loose) {
    const k = `${q.x},${q.y},${q.z}`;
    if (reached.has(k) || !c.g.cells.has(k)) continue;
    const col: number[] = [];
    let y = q.y - 1;
    for (; y > 0 && col.length < 4 && !c.g.cells.has(`${q.x},${y},${q.z}`); y--) {
      col.push(y);
      if (FACES6.some(([dx, dy, dz]) => dy === 0 && reached.has(`${q.x + dx},${y},${q.z + dz}`))) break;
    }
    const anchored = c.g.cells.has(`${q.x},${y},${q.z}`) && reached.has(`${q.x},${y},${q.z}`) ||
      col.length && FACES6.some(([dx, dy, dz]) => dy === 0 && reached.has(`${q.x + dx},${col[col.length - 1]},${q.z + dz}`));
    if (!anchored) continue;
    for (const yy of col) c.g.set(q.x, yy, q.z, c.pal.roof.full);
    spread([...col.map(yy => `${q.x},${yy},${q.z}`), k]);
  }
}

/** Flat roofs: a deck with a cornice and parapet, or a projecting crenellated wall walk on corbels. */
export function buildFlatRoof(c: Ctx, v: Vol, roofY: Map<string, number>) {
  const P = c.pal, f = v.floors - 1, b = storeyBounds(v, f), E = v.E;
  c.g.group = "roof";
  const deck = STONE_FAMILIES[c.s.palette.roof] ? P.roof.full : P.accent.full;
  const crenel = v.roofType === "crenellated";
  for (let x = b.x0 - 1; x <= b.x1 + 1; x++) for (let z = b.z0 - 1; z <= b.z1 + 1; z++) {
    const r = c.ring(v, f, x, z);
    if (r > 1) { c.set(x, E, z, deck); continue; }
    if (r === 1) {
      if (!crenel) {
        c.set(x, E + 1, z, c.wallAt(x, E + 1, z));
        c.set(x, E + 2, z, P.accent.slab, slabP());
        roofY.set(K(x, z), E + 2);
      } else roofY.set(K(x, z), E);
      continue;
    }
    const near = DIRS.find(d => inVol(v, f, x + STEP[d][0], z + STEP[d][1]));
    const diag = !near && [[1, 1], [1, -1], [-1, 1], [-1, -1]].some(([dx, dz]) => inVol(v, f, x + dx, z + dz));
    if (!near && !diag) continue;
    if (c.body(x, E, z, v) || c.body(x, E + 1, z, v)) continue;
    if (near) c.fill(x, E, z, P.accent.stairs, stairP(near, "top"));
    if (crenel) {
      if (diag) c.fill(x, E, z, P.accent.full);
      c.fill(x, E + 1, z, c.famMix(P.accent, x, E + 1, z));
      if (diag || (x + z) % 2 === 0) c.fill(x, E + 2, z, P.accent.full);
      roofY.set(K(x, z), E + 2);
    }
  }
  v.top = E + 2;
}

// ---- features ------------------------------------------------------------------------------------------------
const hostOf = (c: Ctx, f: DesignFeature) => c.vols.find(v => v.id === f.volume) ?? c.vols[0];
/** Volume-like features become real volumes (towers, porches, loggias) before the shells are built. */
export function featureVolumes(c: Ctx) {
  const grand = c.s.footprint === "grand";
  for (const f of c.s.features ?? []) {
    if (!["tower", "porch", "loggia"].includes(f.type)) continue;
    const host = hostOf(c, f);
    if (!host) continue;
    const d = SIDE_DIR[f.side ?? "s"];
    const hw = host.x1 - host.x0 + 1, hd = host.z1 - host.z0 + 1;
    const cxh = Math.floor((host.x0 + host.x1) / 2), czh = Math.floor((host.z0 + host.z1) / 2);
    let spec: DesignVolume;
    if (f.type === "tower") {
      const size = clampN(f.size ?? (grand ? 7 : 5), 3, 11);
      const floors = f.floors ?? (f.height ? Math.max(1, Math.round(f.height / host.fh)) : host.floors + 1);
      let x: number, z: number;
      if (f.at) [x, z] = f.at;
      else if (f.corner) {
        x = (f.corner.includes("w") ? host.x0 : host.x1) - (size >> 1);
        z = (f.corner.includes("n") ? host.z0 : host.z1) - (size >> 1);
      } else {
        const off = f.offset ?? 0;
        x = d === "east" ? host.x1 - (size >> 1) : d === "west" ? host.x0 - (size >> 1) : cxh + off - (size >> 1);
        z = d === "south" ? host.z1 - (size >> 1) : d === "north" ? host.z0 - (size >> 1) : czh + off - (size >> 1);
      }
      const shape = f.shape ?? "round";
      spec = {
        id: f.name ?? `tower${c.vols.length}`, x: clampN(x, 0, 58), z: clampN(z, 0, 58), w: size, d: size, shape, floors: clampN(floors, 1, 6),
        floorHeight: host.fh, walls: { style: host.masonry && host.style !== "rusticated" ? (host.style === "banded" ? "banded" : "plain") : "plain" },
        roof: { type: f.roof ?? (shape === "rect" ? "hip" : "cone"), pitch: "steep", overhang: 1 },
        openings: { all: { window: "small", rhythm: 3, sills: false, shutters: false } }
      };
      if (host.base && !host.spec.on) spec.elevation = host.base;
      c.count("tower");
    } else if (f.type === "porch") {
      const w = clampN(f.size ?? (grand ? 5 : 3), 3, 9), dep = grand ? 3 : 3;
      const off = f.offset ?? 0;
      const along = axisOfDir(d) === "z";
      const x = along ? cxh + off - (w >> 1) : d === "east" ? host.x1 + 1 : host.x0 - dep;
      const z = along ? (d === "south" ? host.z1 + 1 : host.z0 - dep) : czh + off - (w >> 1);
      spec = {
        id: f.name ?? `porch${c.vols.length}`, x: clampN(x, 0, 58), z: clampN(z, 0, 58), w: along ? w : dep, d: along ? dep : w, floors: 1,
        floorHeight: Math.min(4, host.fh), walls: { style: "open" }, roof: { type: f.roof ?? "gable", pitch: "steep", ridge: along ? "z" : "x", overhang: 0 }
      };
      if (host.base) spec.elevation = host.base;
      const k = ({ north: "n", east: "e", south: "s", west: "w" } as const)[d];
      const o = host.spec.openings ?? {};
      if (!o[k]?.door || o[k]?.door === "none") host.spec = { ...host.spec, openings: { ...o, [k]: { ...(o[k] ?? {}), door: "single" } } };
      c.count("porch");
    } else {
      const along = axisOfDir(d) === "z";
      const len = clampN(f.size ?? (along ? hw : hd), 3, 59), dep = 3;
      const x = along ? cxh - (len >> 1) + (f.offset ?? 0) : d === "east" ? host.x1 + 1 : host.x0 - dep;
      const z = along ? (d === "south" ? host.z1 + 1 : host.z0 - dep) : czh - (len >> 1) + (f.offset ?? 0);
      spec = {
        id: f.name ?? `loggia${c.vols.length}`, x: clampN(x, 0, 58), z: clampN(z, 0, 58), w: along ? len : dep, d: along ? dep : len, floors: 1,
        floorHeight: Math.min(5, host.fh), walls: { style: "arcade" }, roof: { type: "lean_to", pitch: "low", overhang: 1 },
        openings: { all: { rhythm: 3 } }
      };
      c.count("loggia");
    }
    addVolume(c, spec, f.type);
  }
}

interface Anchor { v?: Vol; d: Dir; x: number; z: number; t: number; run?: Run; f: number }
/** Resolve a feature position: absolute `at`, or a volume side (centre + offset) one block outside the wall. */
function anchor(c: Ctx, f: DesignFeature, defaultSide: "n" | "e" | "s" | "w" = "s"): Anchor | undefined {
  const d = SIDE_DIR[f.side ?? defaultSide];
  if (f.at && !f.volume) return { d, x: f.at[0], z: f.at[1], t: 0, f: 0 };
  const v = hostOf(c, f);
  if (!v) return undefined;
  const fl = clampN(f.floor ?? 0, 0, v.floors - 1);
  const run = c.runs(v, fl).find(r => r.d === d);
  if (!run) return undefined;
  const t = clampN(((run.cells.length - 1) >> 1) + (f.offset ?? 0), 0, run.cells.length - 1);
  const [wx, wz] = run.cells[t];
  return { v, d, x: wx + STEP[d][0], z: wz + STEP[d][1], t, run, f: fl };
}
const along = (a: Anchor, i: number, out = 0): [number, number] => {
  const r = STEP[cw(a.d, 3)], o = STEP[a.d];
  return [a.x + r[0] * i + o[0] * out, a.z + r[1] * i + o[1] * out];
};

/** Motif blocks: "$token" palette references or explicit ids, validated; invalid ones are dropped and reported. */
export function motifBlock(c: Ctx, spec: string, turns: number): [string, Props] | undefined {
  const tokens = motifTokens(c);
  return motifBlockWith(tokens, spec, turns);
}

function motifTokens(c: Ctx): Record<string, string> {
  const P = c.pal, F = P.frame;
  return {
    wall: P.wall, accent: P.accent.full, accent_stairs: P.accent.stairs, accent_slab: P.accent.slab, accent_wall: P.accent.wall,
    base: P.base.full, base_stairs: P.base.stairs, base_slab: P.base.slab, base_wall: P.base.wall, frame: F.log, log: F.log,
    stripped: F.stripped, planks: F.planks, frame_stairs: F.stairs, frame_slab: F.slab, fence: F.fence, gate: F.gate,
    trapdoor: F.trapdoor, roof: P.roof.full, roof_stairs: P.roof.stairs, roof_slab: P.roof.slab, trim: P.trim.full,
    trim_stairs: P.trim.stairs, trim_slab: P.trim.slab, window: P.window, stained: P.stained, detail: P.detail, path: P.path,
    floor: P.floor, light: P.light, banner: `${P.banner}_wall_banner`, flag: `${P.banner}_banner`
  };
}

const MOTIF_SPEC = /^(\$?[a-z0-9_:]+)(?:\[([a-z0-9_=,]*)\])?$/;
const stateText = (name: string, props: Props) =>
  `minecraft:${name}${Object.keys(props).length ? `[${Object.entries(props).map(([k, v]) => `${k}=${v}`).join(",")}]` : ""}`;

/** Says why a rejected motif block was refused and what to write instead. */
export function motifRepair(c: Ctx, motif: string, spec: string): string {
  const head = `motif ${motif}: "${spec.slice(0, 48)}"`;
  const m = MOTIF_SPEC.exec(spec);
  if (!m) return `${head} is not name[prop=value] syntax`;
  const raw = m[1].replace(/^minecraft:/, "");
  if (raw.startsWith("$")) {
    const tokens = Object.keys(motifTokens(c));
    const near = didYouMean(raw.slice(1), tokens)[0];
    return near ? `${head} has no such palette token; use "$${near}"` : `${head} has no such palette token; valid: ${tokens.slice(0, 12).join(", ")}`;
  }
  if (!MATERIAL_SET.has(raw)) {
    const near = didYouMean(raw, MATERIAL_SET, 2);
    return near.length ? `${head} is not an allowed block; did you mean ${near.map(n => `"${n}"`).join(" or ")}?` : `${head} is not an allowed block`;
  }
  const props: Props = {};
  for (const pair of (m[2] ?? "").split(",").filter(Boolean)) { const [k, v] = pair.split("="); if (!k || v === undefined) return `${head} has a property without a value`; props[k] = v; }
  try { validateState(stateText(raw, props)); }
  catch (error) { return `${head} has invalid properties: ${(error instanceof Error ? error.message : "rejected").slice(0, 80)}`; }
  return `${head} was rejected`;
}

function motifBlockWith(tokens: Record<string, string>, spec: string, turns: number): [string, Props] | undefined {
  const m = MOTIF_SPEC.exec(spec);
  if (!m) return undefined;
  let name = m[1].replace(/^minecraft:/, "");
  if (name.startsWith("$")) { const t = tokens[name.slice(1)]; if (!t) return undefined; name = t; }
  if (!MATERIAL_SET.has(name)) return undefined;
  const props: Props = {};
  for (const pair of (m[2] ?? "").split(",").filter(Boolean)) {
    const [k, val] = pair.split("=");
    if (!k || val === undefined) return undefined;
    props[k] = val;
  }
  if (props.facing && (DIRS as readonly string[]).includes(props.facing)) props.facing = cw(props.facing as Dir, turns);
  if (props.axis && props.axis !== "y" && turns % 2) props.axis = props.axis === "x" ? "z" : "x";
  if (props.rotation && /^\d+$/.test(props.rotation)) props.rotation = String((Number(props.rotation) + 4 * turns) % 16);
  if (name.endsWith("_leaves")) Object.assign(props, LEAF);
  if (/(_stairs|_slab|_fence|_wall|_pane|_trapdoor|lantern|chain|ladder)$/.test(name) && !("waterlogged" in props)) props.waterlogged = "false";
  if (/(_fence|_wall|_pane|iron_bars)$/.test(name)) for (const d of DIRS) delete props[d];
  if (/_wall$/.test(name)) delete props.up;
  if (name.endsWith("_fence") || name.endsWith("_pane") || name === "iron_bars") delete props.waterlogged;
  try { validateState(stateText(name, props)); }
  catch { return undefined; }
  return [name, props];
}

function placeMotif(c: Ctx, f: DesignFeature) {
  const motif = c.s.motifs?.find(m => m.name === f.name);
  if (!motif) { c.warn(`motif ${f.name ?? "?"} is not defined`); return; }
  const a = anchor(c, f);
  if (!a) return;
  const turns = (DIRS.indexOf(a.d) - DIRS.indexOf("south") + 4) % 4;
  const y0 = a.v && !f.at ? a.v.base + a.f * a.v.fh : 0;
  const [sx] = motif.size;
  const n = f.count ?? 1, spacing = f.spacing ?? sx + 1;
  const parsed = motif.blocks.map(([dx, dy, dz, s]) => ({ dx, dy, dz, b: motifBlock(c, s, turns) }));
  const rejected = motif.blocks.filter((_, i) => !parsed[i]!.b);
  const bad = rejected.length;
  if (bad) {
    c.dropped += bad * n;
    c.warn(`motif ${motif.name}: ${bad} invalid block(s) dropped`);
    for (const [, , , spec] of rejected) c.repair(motifRepair(c, motif.name, spec));
  }
  c.g.group = "details";
  for (let i = 0; i < n; i++) {
    const shift = Math.round((i - (n - 1) / 2) * spacing) - (sx >> 1);
    for (const p of parsed) {
      if (!p.b || p.dx >= motif.size[0] || p.dy >= motif.size[1] || p.dz >= motif.size[2]) continue;
      const [x, z] = along(a, shift + p.dx, p.dz);
      const y = y0 + p.dy;
      if (!c.ok(x, y, z)) { c.dropped++; continue; }
      if (c.body(x, y, z)) continue;
      c.fill(x, y, z, p.b[0], p.b[1]);
    }
  }
  c.count("motif");
}

const free = (c: Ctx, x: number, y: number, z: number) => c.empty(x, y, z) && !c.body(x, y, z);
function buttresses(c: Ctx, v: Vol, sides: Dir[]) {
  const P = c.pal, grand = c.s.footprint === "grand";
  const ground = v.base === 0 || !v.spec.on ? 0 : v.base;
  for (const run of c.runs(v, 0)) {
    if (!sides.includes(run.d)) continue;
    const [dx, dz] = STEP[run.d];
    const depth = grand && v.E - ground >= 9 ? 2 : 1;
    for (const i of run.posts) {
      if (i === 0 || i === run.cells.length - 1) continue;
      const [wx, wz] = run.cells[i];
      if (c.keep.has(K(wx + dx, wz + dz))) continue;
      for (let j = 1; j <= depth; j++) {
        const x = wx + dx * j, z = wz + dz * j;
        const top = v.E - 1 - Math.round((j - 1) * (v.E - ground) / (depth + 1));
        if (![...Array(top - ground).keys()].every(k => free(c, x, ground + 1 + k, z))) break;
        for (let y = ground + 1; y <= top; y++) c.set(x, y, z, y === ground + 1 ? P.base.full : c.famMix(P.accent, x, y, z, 0.2));
        c.set(x, top + 1, z, P.accent.stairs, stairP(opp(run.d)));
      }
      c.count("buttress");
    }
  }
}

function detailFeature(c: Ctx, f: DesignFeature, roofY: Map<string, number>) {
  const P = c.pal, F = P.frame, grand = c.s.footprint === "grand";
  c.g.group = "details";
  const a = anchor(c, f);
  switch (f.type) {
    case "buttresses": {
      const v = hostOf(c, f);
      if (v) buttresses(c, v, f.side ? [SIDE_DIR[f.side]] : [...DIRS]);
      return;
    }
    case "chimney": {
      const v = hostOf(c, f);
      if (!v || !a) return;
      const run = a.run!, [dx, dz] = STEP[a.d];
      const [wx, wz] = run.cells[clampN(a.t, 1, run.cells.length - 2)];
      const x = wx + (f.at ? 0 : dx), z = wz + (f.at ? 0 : dz);
      let top = 0;
      for (let ex = -2; ex <= 2; ex++) for (let ez = -2; ez <= 2; ez++) top = Math.max(top, roofY.get(K(x + ex, z + ez)) ?? v.E);
      top = Math.min(c.maxY - 1, top + 2);
      for (let y = v.base + 1; y <= top; y++) {
        if (c.body(x, y, z, v) && y <= v.E) continue;
        c.set(x, y, z, y >= top - 1 ? P.accent.full : c.famMix(P.base, x, y, z, 0.2));
      }
      c.set(x, top + 1, z, P.accent.slab, slabP());
      c.count("chimney");
      return;
    }
    case "oriel": {
      if (!a?.v || !a.run) return;
      const v = a.v, fl = Math.max(a.f, f.floor === undefined && v.floors > 1 ? 1 : a.f), yb = v.base + fl * v.fh;
      const run = c.runs(v, fl).find(r => r.d === a.d) ?? a.run;
      const t = clampN(a.t, 1, run.cells.length - 2);
      const [ix, iz] = STEP[opp(a.d)], [dx, dz] = STEP[a.d];
      const cells = [-1, 0, 1].map(u => run.cells[t + u]);
      if (!cells.every(([x, z]) => [...Array(v.fh + 1).keys()].every(k => free(c, x + dx, yb + k, z + dz)))) return;
      cells.forEach(([x, z], u) => {
        const ox = x + dx, oz = z + dz;
        if (yb > 0) c.set(ox, yb - 1, oz, F.stairs, stairP(opp(a.d), "top"));
        c.set(ox, yb, oz, fl === 0 ? P.base.full : F.planks);
        for (let k = 1; k < v.fh; k++) c.set(ox, yb + k, oz, u === 1 ? (k === 1 ? F.planks : P.window) : F.log, u === 1 ? {} : logP());
        c.set(ox, yb + v.fh, oz, P.roof.stairs, stairP(opp(a.d)));
        if (u === 1) for (let k = 2; k < v.fh - 1; k++) { c.set(x, yb + k, z, "air"); if (v.thick > 1) c.set(x + ix, yb + k, z + iz, "air"); }
      });
      c.count("oriel");
      return;
    }
    case "stair": {
      if (!a?.v || !a.run) return;
      const v = a.v, fl = clampN(f.floor ?? 1, 1, v.floors - 1);
      if (v.floors < 2) return;
      const yb = v.base + fl * v.fh, run = c.runs(v, 0).find(r => r.d === a.d)!;
      const [dx, dz] = STEP[a.d];
      for (const dir of [1, -1]) {
        const start = clampN(a.t, 1, run.cells.length - 2);
        const cells: [number, number][] = [];
        for (let i = 0; i <= yb; i++) cells.push(run.cells[start - dir * i] ?? [NaN, NaN]);
        if (cells.some(([x, z]) => Number.isNaN(x) || c.keep.has(K(x + dx, z + dz)))) continue;
        if (!cells.every(([x, z], i) => [...Array(yb + 3).keys()].every(k => k === 0 || free(c, x + dx, k, z + dz) || i === 0 && k > yb))) continue;
        const up = dir === 1 ? tangentNeg(a.d) : tangentPos(a.d);
        cells.forEach(([x, z], i) => {
          const ox = x + dx, oz = z + dz, y = yb - i;
          if (y < 1) return;
          for (let k = 1; k < y; k++) c.set(ox, k, oz, c.famMix(P.base, ox, k, oz));
          c.set(ox, y, oz, i === 0 ? P.base.full : P.base.stairs, i === 0 ? {} : stairP(up));
        });
        const [wx, wz] = cells[0], [ix, iz] = STEP[opp(a.d)];
        c.g.group = "details";
        const plane: [number, number] = v.thick > 1 ? [wx + ix, wz + iz] : [wx, wz];
        if (v.thick > 1) { c.set(wx, yb + 1, wz, "air"); c.set(wx, yb + 2, wz, "air"); }
        c.set(plane[0], yb + 1, plane[1], F.door, doorP(a.d, "lower"));
        c.set(plane[0], yb + 2, plane[1], F.door, doorP(a.d, "upper"));
        c.count("stair");
        return;
      }
      return;
    }
    case "balcony": {
      if (!a?.v || !a.run) return;
      const v = a.v, fl = clampN(f.floor ?? 1, 1, Math.max(1, v.floors - 1));
      if (v.floors < 2) return;
      const run = c.runs(v, fl).find(r => r.d === a.d);
      if (!run) return;
      const t = clampN(a.t, 1, run.cells.length - 2);
      placeWindow(c, v, fl, run, { a: t - 1, b: t + 1 }, { window: "tall", shutters: false }, true);
      return;
    }
    case "bridge": {
      const u = hostOf(c, f), v = c.vols.find(q => q.id === f.target);
      if (!u || !v || u === v) { c.warn("bridge needs volume and target"); return; }
      const fl = clampN(f.floor ?? 1, 0, 5);
      const y = Math.min(u.base + Math.min(fl, u.floors - 1) * u.fh, v.base + Math.min(fl, v.floors - 1) * v.fh);
      const ox0 = Math.max(u.x0, v.x0) + 1, ox1 = Math.min(u.x1, v.x1) - 1, oz0 = Math.max(u.z0, v.z0) + 1, oz1 = Math.min(u.z1, v.z1) - 1;
      let line: [number, number][] = [], side: Dir = "east";
      if (ox0 <= ox1) {
        const x = (ox0 + ox1) >> 1, [n, s] = u.z1 < v.z0 ? [u, v] : [v, u];
        for (let z = n.z1 - 1; z <= s.z0 + 1; z++) line.push([x, z]);
        side = "east";
      } else if (oz0 <= oz1) {
        const z = (oz0 + oz1) >> 1, [w, e] = u.x1 < v.x0 ? [u, v] : [v, u];
        for (let x = w.x1 - 1; x <= e.x0 + 1; x++) line.push([x, z]);
        side = "south";
      }
      if (line.length < 4) { c.warn("bridge volumes do not face each other"); return; }
      const [sx, sz] = STEP[side];
      for (const [x, z] of line) {
        const inside = c.body(x, y + 1, z);
        if (inside) {
          for (const yy of [y + 1, y + 2]) if (c.ring(u, 0, x, z) < 3 && c.ring(v, 0, x, z) < 3) c.set(x, yy, z, "air");
          continue;
        }
        c.set(x, y, z, P.accent.full);
        for (const s of [1, -1]) {
          c.set(x + sx * s, y, z + sz * s, P.accent.slab, slabP("top"));
          c.set(x + sx * s, y + 1, z + sz * s, P.accent.wall);
        }
        c.fill(x, y - 1, z, P.accent.stairs, stairP(side, "top"));
      }
      c.count("bridge");
      return;
    }
    case "wall": {
      if (!f.at || !f.to) { c.warn("wall needs at and to"); return; }
      const h = clampN(f.height ?? (grand ? 4 : 3), 2, 8);
      const cells: [number, number][] = [];
      let [x, z] = f.at;
      const [tx, tz] = f.to;
      cells.push([x, z]);
      while (x !== tx) { x += Math.sign(tx - x); cells.push([x, z]); }
      while (z !== tz) { z += Math.sign(tz - z); cells.push([x, z]); }
      let gate = cells.findIndex(([px, pz]) => c.keep.has(K(px, pz)));
      if (gate < 0) gate = cells.length >> 1;
      cells.forEach(([px, pz], i) => {
        if (!c.inSite(px, pz)) return;
        const inGate = Math.abs(i - gate) <= (grand ? 1 : 0);
        for (let y = 1; y <= h; y++) {
          if (!free(c, px, y, pz)) continue;
          if (inGate && y < h) continue;
          c.set(px, y, pz, y === h ? (inGate || i % 2 === 0 ? P.accent.full : P.accent.slab) : c.famMix(P.base, px, y, pz, 0.25), y === h && !inGate && i % 2 ? slabP() : {});
        }
      });
      c.count("wall");
      return;
    }
    case "colonnade": {
      const pts = colLine(c, f, a);
      const h = clampN(f.height ?? 4, 3, 8), sp = clampN(f.spacing ?? 3, 2, 6);
      pts.forEach(([x, z], i) => {
        if (!c.inSite(x, z) || c.keep.has(K(x, z)) && i % sp === 0) return;
        if (i % sp === 0) {
          if (![...Array(h + 1).keys()].every(k => k === 0 || free(c, x, k, z))) return;
          c.set(x, 1, z, P.base.full);
          for (let y = 2; y < h; y++) c.set(x, y, z, P.accent.wall);
          c.set(x, h, z, P.accent.full);
        } else if (free(c, x, h, z)) c.set(x, h, z, P.accent.slab, slabP("top"));
      });
      c.count("colonnade");
      return;
    }
    case "statue": case "fountain": case "well": case "market_stall": case "pergola": case "benches": case "flowerbed": case "terrace": case "steps": {
      if (!a) return;
      const [x, z] = f.at && !f.volume ? [a.x, a.z] : along(a, 0, f.type === "benches" ? 1 : 2 + ((f.size ?? 3) >> 1));
      smallThing(c, f, x, z, a.d);
      return;
    }
    case "banners": {
      if (!a?.v || !a.run) return;
      const v = a.v, fl = f.floor ?? v.floors - 1, run = c.runs(v, clampN(fl, 0, v.floors - 1)).find(r => r.d === a.d);
      if (!run) return;
      const y = v.base + clampN(fl, 0, v.floors - 1) * v.fh + v.fh - 2;
      const [dx, dz] = STEP[a.d];
      const n = f.count ?? 2;
      const posts = run.posts.filter(i => i > 0 && i < run.cells.length - 1);
      const picks = (posts.length ? posts : [run.cells.length >> 1]).slice(0, n);
      for (const i of picks) {
        const [x, z] = run.cells[i];
        if (free(c, x + dx, y, z + dz) && free(c, x + dx, y - 1, z + dz) && c.get(x, y, z)) {
          c.set(x + dx, y, z + dz, `${P.banner}_wall_banner`, { facing: a.d });
          c.count("banner");
        }
      }
      return;
    }
    case "clock": {
      if (!a?.v || !a.run) return;
      const v = a.v, run = c.runs(v, v.floors - 1).find(r => r.d === a.d);
      if (!run || run.cells.length < 5) return;
      const t = clampN((run.cells.length >> 1) + (f.offset ?? 0), 1, run.cells.length - 2);
      const yc = v.E - 2;
      for (let u = -1; u <= 1; u++) for (let k = -1; k <= 1; k++) {
        const [x, z] = run.cells[t + u];
        if (!exposed(c, v, x, yc + k, z, a.d)) return;
      }
      for (let u = -1; u <= 1; u++) for (let k = -1; k <= 1; k++) {
        const [x, z] = run.cells[t + u];
        const corner = u !== 0 && k !== 0;
        const hand = u === 0 && k >= 0;
        if (corner) c.set(x, yc + k, z, P.accent.stairs, stairP(u < 0 ? tangentNeg(a.d) : tangentPos(a.d), k > 0 ? "top" : "bottom"));
        else c.set(x, yc + k, z, hand ? "polished_deepslate" : "calcite");
      }
      c.count("clock");
      return;
    }
    case "motif": placeMotif(c, f); return;
    default: return;
  }
}

function colLine(c: Ctx, f: DesignFeature, a?: Anchor): [number, number][] {
  if (f.at && f.to) {
    const out: [number, number][] = [];
    let [x, z] = f.at;
    out.push([x, z]);
    while (x !== f.to[0] || z !== f.to[1]) {
      if (x !== f.to[0]) x += Math.sign(f.to[0] - x); else z += Math.sign(f.to[1] - z);
      out.push([x, z]);
    }
    return out;
  }
  if (!a?.run) return [];
  const n = a.run.cells.length;
  return Array.from({ length: n }, (_, i) => along(a, i - (n >> 1), 2));
}

function smallThing(c: Ctx, f: DesignFeature, x: number, z: number, d: Dir) {
  const P = c.pal, F = P.frame;
  c.g.group = f.type === "benches" || f.type === "flowerbed" || f.type === "terrace" ? "landscape" : "details";
  const n = clampN(f.size ?? 3, 1, 11), r = n >> 1;
  const area = (x0: number, z0: number, x1: number, z1: number, h: number) => {
    for (let px = x0; px <= x1; px++) for (let pz = z0; pz <= z1; pz++) for (let y = 1; y <= h; y++) if (!free(c, px, y, pz)) return false;
    return true;
  };
  const mark = (x0: number, z0: number, x1: number, z1: number) => { for (let px = x0; px <= x1; px++) for (let pz = z0; pz <= z1; pz++) c.keep.add(K(px, pz)); };
  switch (f.type) {
    case "statue": {
      if (!area(x - 1, z - 1, x + 1, z + 1, 5)) return;
      for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const facing: Dir = dz ? (dz < 0 ? "south" : "north") : dx < 0 ? "east" : "west";
        c.set(x + dx, 1, z + dz, P.base.stairs, stairP(facing));
      }
      c.set(x, 1, z, P.base.full); c.set(x, 2, z, P.accent.full); c.set(x, 3, z, P.detail); c.set(x, 4, z, P.detail);
      const side = axisOfDir(d) === "z" ? ["east", "west"] as Dir[] : ["north", "south"] as Dir[];
      for (const s of side) c.set(x + STEP[s][0], 4, z + STEP[s][1], P.accent.stairs, stairP(opp(s), "top"));
      c.set(x, 5, z, P.accent.wall);
      c.count("statue");
      return;
    }
    case "fountain": {
      const R = Math.max(2, r);
      if (!area(x - R, z - R, x + R, z + R, 3)) return;
      for (let dx = -R; dx <= R; dx++) for (let dz = -R; dz <= R; dz++) {
        const rim = Math.max(Math.abs(dx), Math.abs(dz)) === R;
        if (rim) c.set(x + dx, 1, z + dz, P.base.full);
        else { c.set(x + dx, 0, z + dz, "moss_block"); if ((dx || dz) && hash(c.seed, x + dx, z + dz) < 0.6) c.set(x + dx, 1, z + dz, FLOWER_BLOCKS[Math.floor(hash(c.seed + 3, dx, dz) * 4)]); }
      }
      c.set(x, 1, z, P.accent.full); c.set(x, 2, z, P.accent.wall); c.set(x, 3, z, P.accent.slab, slabP());
      for (const q of DIRS) c.set(x + STEP[q][0], 2, z + STEP[q][1], P.accent.stairs, stairP(opp(q), "top"));
      c.count("fountain");
      return;
    }
    case "well": {
      if (!area(x - 1, z - 1, x + 1, z + 1, 4)) return;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (dx || dz) c.set(x + dx, 1, z + dz, c.famMix(P.base, x + dx, 1, z + dz, 0.3));
      c.set(x, 0, z, "cobblestone"); c.set(x, 1, z, "cauldron");
      const ax = axisOfDir(d) === "z";
      for (const s of [-1, 1]) for (let y = 2; y <= 3; y++) c.set(x + (ax ? s : 0), y, z + (ax ? 0 : s), F.fence);
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) {
        const px = x + (ax ? u : v), pz = z + (ax ? v : u);
        if (v === 0) c.set(px, 4, pz, P.roof.full);
        else c.set(px, 4, pz, P.roof.stairs, stairP(ax ? (v < 0 ? "south" : "north") : (v < 0 ? "east" : "west")));
      }
      c.set(x, 3, z, "chain", { axis: "y", ...W });
      c.count("well");
      return;
    }
    case "market_stall": {
      const ax = axisOfDir(d) === "z";
      const [x0, z0, x1, z1] = ax ? [x - 1, z - 1, x + 1, z] : [x - 1, z - 1, x, z + 1];
      if (!area(x0, z0, x1, z1, 4)) return;
      for (const [px, pz] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) for (let y = 1; y <= 2; y++) c.set(px, y, pz, F.fence);
      for (let px = x0; px <= x1; px++) for (let pz = z0; pz <= z1; pz++) {
        c.set(px, 3, pz, (ax ? px : pz) % 2 ? "red_wool" : "white_wool");
        const front = ax ? pz === z1 : px === x1;
        if (front && c.empty(px, 1, pz)) c.set(px, 1, pz, F.slab, slabP("top"));
      }
      c.set(ax ? x : x0, 2, ax ? z1 : z, "hay_block", { axis: "y" });
      c.count("market_stall");
      return;
    }
    case "pergola": {
      const x0 = x - r, x1 = x + r, z0 = z - 1, z1 = z + 1 + (n > 4 ? 1 : 0);
      if (!area(x0, z0, x1, z1, 4)) return;
      for (const [px, pz] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) for (let y = 1; y <= 3; y++) c.set(px, y, pz, F.log, logP());
      for (let px = x0; px <= x1; px++) for (let pz = z0; pz <= z1; pz++) {
        if (px === x0 || px === x1 || (pz - z0) % 2 === 0) c.set(px, 4, pz, F.slab, slabP("bottom"));
        if (hash(c.seed, px, pz, 9) < 0.35 && c.empty(px, 5, pz) && c.get(px, 4, pz)) c.set(px, 5, pz, "azalea_leaves", LEAF);
      }
      c.count("pergola");
      return;
    }
    case "benches": {
      const k = Math.min(3, f.count ?? 1);
      const tang = cw(d, 3), [tx, tz] = STEP[tang];
      for (let i = 0; i < k; i++) {
        const bx = x + tx * (i * 4 - 2 * (k - 1)), bz = z + tz * (i * 4 - 2 * (k - 1));
        if (!area(bx - Math.abs(tx), bz - Math.abs(tz), bx + Math.abs(tx), bz + Math.abs(tz), 2)) continue;
        c.set(bx, 1, bz, F.stairs, stairP(opp(d)));
        c.set(bx + tx, 1, bz + tz, F.trapdoor, trapP(cw(tang, 2), true));
        c.set(bx - tx, 1, bz - tz, F.trapdoor, trapP(tang, true));
        c.count("bench");
      }
      return;
    }
    case "flowerbed": {
      const ax = axisOfDir(d) === "z";
      const [x0, z0, x1, z1] = ax ? [x - r, z, x + r, z] : [x, z - r, x, z + r];
      if (!area(x0, z0, x1, z1, 1)) return;
      for (let px = x0; px <= x1; px++) for (let pz = z0; pz <= z1; pz++) {
        c.set(px, 0, pz, "grass_block", { snowy: "false" });
        c.set(px, 1, pz, FLOWER_BLOCKS[Math.floor(noise2(c.seed + 11, px, pz, 2) * FLOWER_BLOCKS.length)]);
      }
      c.count("flowerbed");
      return;
    }
    case "terrace": {
      const h = clampN(f.height ?? 1, 1, 3);
      const x0 = x - r, x1 = x + r, z0 = z - r, z1 = z + r;
      if (!area(x0, z0, x1, z1, h)) return;
      for (let px = x0; px <= x1; px++) for (let pz = z0; pz <= z1; pz++) {
        const rim = px === x0 || px === x1 || pz === z0 || pz === z1;
        for (let y = 1; y < h; y++) c.set(px, y, pz, rim ? c.famMix(P.base, px, y, pz, 0.3) : "dirt");
        c.set(px, h, pz, rim ? P.accent.full : "grass_block", rim ? {} : { snowy: "false" });
        if (!rim && hash(c.seed, px, pz, 4) < 0.3) c.set(px, h + 1, pz, FLOWER_BLOCKS[Math.floor(hash(c.seed, px, pz, 5) * 6)]);
      }
      mark(x0, z0, x1, z1);
      c.count("terrace");
      return;
    }
    case "steps": {
      const h = clampN(f.height ?? 2, 1, 6), [dx, dz] = STEP[d];
      for (let i = 0; i < h; i++) {
        const px = x - dx * i, pz = z - dz * i;
        for (let y = 1; y <= i; y++) c.set(px, y, pz, P.base.full);
        c.set(px, i + 1, pz, P.base.stairs, stairP(opp(d)));
      }
      c.count("steps");
      return;
    }
  }
}

// ---- interior ------------------------------------------------------------------------------------------------
const PROGRAMS: Record<string, RoomKind[]> = {
  kitchen: ["kitchen", "dining", "kitchen", "storage"], dining: ["dining", "dining", "living", "kitchen"],
  bedroom: ["bedroom", "bedroom", "living", "library"], library: ["library", "library", "living", "library"],
  living: ["living", "dining", "library", "living"], workshop: ["workshop", "storage", "workshop", "living"],
  storage: ["storage", "storage", "workshop", "storage"], tavern: ["tavern", "bar", "tavern", "dining"],
  bar: ["bar", "tavern", "dining", "living"], armory: ["armory", "armory", "storage", "living"],
  hall: ["tavern", "tavern", "dining", "dining"], shop: ["workshop", "storage", "bar", "living"]
};
function defaultRoom(c: Ctx, v: Vol, f: number): string {
  const p = `${c.s.purpose ?? ""} ${c.s.name}`.toLowerCase();
  if (v.generated === "tower") return f === 0 ? "storage" : f % 2 ? "library" : "armory";
  if (/inn|tavern|gasthaus|wirtshaus|schenke/.test(p)) return f === 0 ? "tavern" : "bedroom";
  if (/guild|gilde|hall|halle|rathaus|council/.test(p)) return f === 0 ? "hall" : "library";
  if (/chapel|church|kapelle|kirche|temple|tempel|shrine/.test(p)) return f === 0 ? "chapel" : "library";
  if (/smith|schmied|forge|workshop|werkstatt|mill|mühle/.test(p)) return f === 0 ? "workshop" : "storage";
  if (/market|markt|shop|laden|store|händler|trader/.test(p)) return f === 0 ? "shop" : "bedroom";
  if (/library|bibliothek|archive|archiv|school|schule/.test(p)) return "library";
  if (/barn|scheune|storage|lager|granary/.test(p)) return "storage";
  return f === 0 ? (v.idx === 0 ? "living" : "kitchen") : f === 1 ? "bedroom" : "library";
}
function roomOf(c: Ctx, v: Vol, f: number) {
  const b = storeyBounds(v, f), yb = v.base + f * v.fh;
  const good = (x: number, z: number) => c.ring(v, f, x, z) === 3 && !later(c, v, x, yb + 1, z);
  let x0 = b.x1, x1 = b.x0, z0 = b.z1, z1 = b.z0;
  for (let x = b.x0; x <= b.x1; x++) for (let z = b.z0; z <= b.z1; z++) if (good(x, z)) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  const ok = () => { for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) if (!good(x, z)) return false; return true; };
  while (x1 - x0 >= 2 && z1 - z0 >= 2 && !ok()) { x0++; x1--; z0++; z1--; }
  if (x1 - x0 < 2 || z1 - z0 < 2 || !ok()) return undefined;
  return { x0, x1, z0, z1, floor: yb, ceiling: f < v.floors - 1 ? yb + v.fh : v.E };
}
export function furnishInterior(c: Ctx) {
  const P = c.pal;
  c.g.group = "interior";
  const asked = new Map((c.s.interior ?? []).map(i => [`${i.volume}:${i.floor}`, i.room]));
  for (const v of c.vols) {
    if (v.open) continue;
    const floors = [...Array(v.floors).keys()].filter(f => !(v.style === "arcade" && f === 0));
    const rooms = floors.map(f => roomOf(c, v, f));
    if (rooms.some(r => !r)) { if (rooms.every(r => !r)) continue; }
    const valid = floors.map((f, i) => ({ f, room: rooms[i]! })).filter(q => q.room);
    const furnishers = valid.map(q => new Furnisher(c.g, q.room, c.seed + 101 * q.f + 7 * v.idx, P.inner));
    for (const fu of furnishers) {
      const { x0, x1, z0, z1, floor } = fu.room;
      const cx = (x0 + x1) >> 1;
      for (let z = z0; z <= z1; z++) fu.reserve(cx, z);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
        if (x !== x0 && x !== x1 && z !== z0 && z !== z1) continue;
        for (const d of DIRS) {
          const nx = x + STEP[d][0], nz = z + STEP[d][1];
          if (fu.inside(nx, nz)) continue;
          const n = c.get(nx, floor + 1, nz);
          if (!n || n.name.endsWith("_door")) {
            fu.reserve(x, z, true);
            fu.reserve(x - STEP[d][0], z - STEP[d][1], true);
          }
        }
      }
    }
    if (valid.length >= 2 && valid.every((q, i) => i === 0 || q.f === valid[i - 1].f + 1)) {
      const rs = valid.map(q => q.room);
      const x0 = Math.max(...rs.map(r => r.x0)), x1 = Math.min(...rs.map(r => r.x1));
      const z0 = Math.max(...rs.map(r => r.z0)), z1 = Math.min(...rs.map(r => r.z1));
      const zs = [...Array(Math.max(0, z1 - z0 + 1)).keys()].map(i => z0 + i);
      const ok = x1 - x0 >= 2 && (ladderShaft(c.g, rs, x0, "west", zs, furnishers) || ladderShaft(c.g, rs, x1, "east", zs, furnishers)
        || ladderShaft(c.g, rs, x0, "west", [...zs].reverse(), furnishers));
      if (!ok) c.warn(`volume ${v.id}: no room for a ladder between floors`);
    }
    furnishers.forEach((fu, i) => {
      const f = valid[i].f;
      const kind = asked.get(`${v.id}:${f}`) ?? defaultRoom(c, v, f);
      const cx = (fu.room.x0 + fu.room.x1) >> 1;
      const parts = quads(fu.room, cx);
      if (kind === "chapel") {
        for (let z = fu.room.z0 + 3; z <= fu.room.z1 - 1; z += 2) for (let x = fu.room.x0; x <= fu.room.x1; x++) if (x !== cx) fu.one(x, fu.y, z, `${P.inner}_stairs`, stairP("south"));
        fu.one(cx, fu.y, fu.room.z0 + 1, "smooth_stone");
        fu.one(cx, fu.y + 1, fu.room.z0 + 1, "candle", { candles: "3", lit: "false", ...W });
        runner(fu, cx, "red_carpet");
      } else if (kind !== "empty" && PROGRAMS[kind]) {
        furnish(fu, parts.map((q, j) => [q, PROGRAMS[kind][j % 4]]), c.seed + 7 * f + v.idx);
        if (kind === "hall" || kind === "tavern") runner(fu, cx, "red_carpet");
        if (kind === "hall") wallBanners(fu, fu.room.x0, "east", P.banner);
      }
      const W2 = fu.room.x1 - fu.room.x0, D2 = fu.room.z1 - fu.room.z0;
      const nx = Math.max(1, Math.round(W2 / 5)), nz = Math.max(1, Math.round(D2 / 5));
      for (let i2 = 0; i2 < nx; i2++) for (let j = 0; j < nz; j++) {
        const lx = fu.room.x0 + Math.round((i2 + 0.5) * (W2 + 1) / nx - 0.5), lz = fu.room.z0 + Math.round((j + 0.5) * (D2 + 1) / nz - 0.5);
        fu.hangingLight(lx, lz);
      }
    });
  }
}

// ---- landscape -----------------------------------------------------------------------------------------------
const TREE_KINDS: TreeKind[] = ["oak", "birch", "cherry", "spruce", "dark_oak", "azalea"];
function pathMat(c: Ctx, x: number, z: number) {
  const p = c.pal.path, n = hash(c.seed + 41, x, z);
  const alt: Record<string, string[]> = {
    dirt_path: ["coarse_dirt", "gravel"], gravel: ["coarse_dirt", "andesite"], cobblestone: ["mossy_cobblestone", "gravel"],
    stone_bricks: ["mossy_stone_bricks", "cracked_stone_bricks"], coarse_dirt: ["dirt_path", "gravel"], packed_mud: ["mud_bricks", "coarse_dirt"],
    mossy_cobblestone: ["cobblestone", "moss_block"], cobbled_deepslate: ["deepslate_tiles", "gravel"], andesite: ["gravel", "polished_andesite"]
  };
  const list = alt[p];
  return list && n < 0.2 ? list[Math.floor(n * 10) % list.length] : p;
}
function treeKind(c: Ctx, i: number, f?: DesignFeature): TreeKind {
  if (f?.kind && (TREE_KINDS as string[]).includes(f.kind)) return f.kind as TreeKind;
  const fr = c.s.palette.frame;
  const pool: TreeKind[] = fr === "spruce" || fr === "dark_oak" ? ["spruce", "oak", "dark_oak"] : fr === "cherry" ? ["cherry", "birch", "azalea"]
    : fr === "birch" || fr === "pale_oak" ? ["birch", "oak", "azalea"] : ["oak", "birch", "azalea"];
  return pool[Math.floor(c.rnd(31, i) * pool.length)];
}
function line(a: [number, number], b: [number, number]) {
  const out: [number, number][] = [];
  let [x, z] = a;
  out.push([x, z]);
  while (x !== b[0] || z !== b[1]) {
    if (Math.abs(b[0] - x) > Math.abs(b[1] - z)) x += Math.sign(b[0] - x); else z += Math.sign(b[1] - z);
    out.push([x, z]);
  }
  return out;
}
interface Ground { gateX: number; sign: { target: [number, number]; feet: [number, number] }; stances: [number, number][] }
export function landscape(c: Ctx): Ground {
  const P = c.pal, G = c.s.grounds ?? {}, grand = c.s.footprint === "grand";
  const surface = G.surface ?? (grand ? "garden" : "natural");
  c.g.group = "landscape";
  const groundFree = (x: number, z: number) => c.inSite(x, z) && !c.body(x, 0, z) && !c.get(x, 1, z) && !c.get(x, 2, z);
  // Main approach: from the main door to the south edge with a gentle seeded meander.
  const main = c.doors.find(d => d.v.idx === 0 && d.d === "south") ?? c.doors.find(d => d.d === "south") ?? c.doors[0];
  const path: [number, number][] = [];
  const half = grand ? 1 : 0;
  let gateX = Math.floor(c.W / 2);
  if (main) {
    let x = main.x, z = main.z;
    const [dx, dz] = STEP[main.d];
    for (let i = 0; i < 2 && main.d !== "south"; i++) { path.push([x, z]); x += dx; z += dz; }
    gateX = clampN(Math.round(x + (c.rnd(51) - 0.5) * 4), 1 + half, c.W - 2 - half);
    while (c.inSite(x, z) && z < c.D) {
      path.push([x, z]);
      if (z >= main.z + 1 && x !== gateX && noise2(c.seed + 52, x, z, 3) > 0.45) x += Math.sign(gateX - x);
      else z++;
    }
    if (path.length) gateX = clampN(path[path.length - 1][0], 1, c.W - 2);
  }
  const pathSet = new Set<string>();
  for (const [x, z] of path) for (let o = -half; o <= half; o++) for (const [px, pz] of [[x + o, z], [x, z + o]]) pathSet.add(K(px, pz));
  for (const d of c.doors) if (d !== main && main) {
    const target = path.reduce((best, p) => Math.abs(p[0] - d.x) + Math.abs(p[1] - d.z) < Math.abs(best[0] - d.x) + Math.abs(best[1] - d.z) ? p : best, path[0]);
    const cells = line([d.x, d.z], target);
    if (cells.every(([x, z]) => !c.inSite(x, z) || groundFree(x, z) || pathSet.has(K(x, z)))) for (const [x, z] of cells) pathSet.add(K(x, z));
  }
  for (const f of c.s.features ?? []) if (f.type === "path" && f.at && f.to) {
    for (const [x, z] of line(f.at, f.to)) {
      const w = noise2(c.seed + 53, x, z, 4) > 0.5 ? 1 : 0;
      pathSet.add(K(x, z));
      if (w) pathSet.add(K(x + 1, z));
    }
    c.count("path");
  }
  for (const k of pathSet) {
    const [x, z] = unK(k);
    if (c.inSite(x, z) && !c.body(x, 0, z) && (!c.get(x, 1, z) || c.keep.has(k))) { c.set(x, 0, z, pathMat(c, x, z)); c.keep.add(k); }
  }
  // Sign next to the approach, stances spread around the building.
  let sign: Ground["sign"] = { target: [clampN(gateX + 2, 0, c.W - 1), c.D - 2], feet: [clampN(gateX + 2, 0, c.W - 1), c.D - 3] };
  for (const off of [2, -2, 3, -3, 4, -4]) {
    const tx = gateX + off, tz = c.D - 2;
    if (groundFree(tx, tz) && groundFree(tx, tz - 1) && !pathSet.has(K(tx, tz))) { sign = { target: [tx, tz], feet: [tx, tz - 1] }; break; }
  }
  c.keep.add(K(...sign.target)); c.keep.add(K(...sign.feet));
  const stances: [number, number][] = [];
  const step = grand ? 6 : 4;
  for (let x = 1; x < c.W - 1; x += step) for (let z = 1; z < c.D - 1; z += step) {
    for (const [px, pz] of [[x, z], [x + 1, z], [x, z + 1], [x + 1, z + 1]]) {
      if (groundFree(px, pz) && !c.keep.has(K(px, pz))) { stances.push([px, pz]); c.keep.add(K(px, pz)); break; }
    }
  }
  // Ground surface.
  for (let x = 0; x < c.W; x++) for (let z = 0; z < c.D; z++) {
    if (c.get(x, 0, z)) continue;
    const n = noise2(c.seed + 61, x, z, 4), r = hash(c.seed + 62, x, z);
    let m: string;
    if (surface === "paved") m = r < 0.1 ? "gravel" : r < 0.25 ? P.base.full : P.path === "dirt_path" ? "gravel" : P.path;
    else if (surface === "gravel") m = r < 0.2 ? "coarse_dirt" : "gravel";
    else if (surface === "sand") m = r < 0.15 ? "gravel" : "sand";
    else if (surface === "natural") m = n > 0.78 ? "coarse_dirt" : n < 0.16 ? "moss_block" : r < 0.05 ? "podzol" : "grass_block";
    else m = r < 0.04 ? "coarse_dirt" : "grass_block";
    c.set(x, 0, z, m, m === "grass_block" || m === "podzol" ? { snowy: "false" } : {});
  }
  // Border with a gated opening on the approach.
  const border = G.border ?? "none";
  if (border !== "none") {
    for (let x = 0; x < c.W; x++) for (let z = 0; z < c.D; z++) {
      if (x !== 0 && x !== c.W - 1 && z !== 0 && z !== c.D - 1) continue;
      if (z === c.D - 1 && Math.abs(x - gateX) <= 1 + half) {
        if (Math.abs(x - gateX) === 1 + half && free(c, x, 1, z)) {
          c.set(x, 1, z, P.base.full); c.set(x, 2, z, P.accent.wall); c.set(x, 3, z, P.light, lanternP(false));
        }
        continue;
      }
      if (!free(c, x, 1, z) || c.keep.has(K(x, z))) continue;
      const corner = (x === 0 || x === c.W - 1) && (z === 0 || z === c.D - 1);
      if (border === "fence") c.set(x, 1, z, corner || (x + z) % 6 === 0 ? P.frame.log : P.frame.fence, corner || (x + z) % 6 === 0 ? logP() : {});
      else if (border === "hedge") { c.set(x, 1, z, c.seed % 2 ? "azalea_leaves" : "oak_leaves", LEAF); if (corner) c.set(x, 2, z, "oak_leaves", LEAF); }
      else { c.set(x, 1, z, corner || (x + z) % 5 === 0 ? P.base.full : P.base.wall); if (corner || (x + z) % 5 === 0) c.set(x, 2, z, P.accent.slab, slabP()); }
    }
  }
  // Hedges, lantern posts, trees.
  for (const f of c.s.features ?? []) if (f.type === "hedge" && f.at && f.to) {
    const h = clampN(f.height ?? 1, 1, 3);
    for (const [x, z] of line(f.at, f.to)) for (let y = 1; y <= h; y++) if (free(c, x, y, z) && !c.keep.has(K(x, z))) c.set(x, y, z, "oak_leaves", LEAF);
    c.count("hedge");
  }
  for (const f of c.s.features ?? []) if (f.type === "lanterns") {
    const n = clampN(f.count ?? 2, 1, 12);
    const spots: [number, number][] = [];
    if (f.at) spots.push(f.at);
    else for (let i = 0; i < n && path.length; i++) {
      const [x, z] = path[Math.min(path.length - 1, 2 + Math.floor((i + 0.5) * (path.length - 2) / n))];
      spots.push([x + (i % 2 ? 1 : -1) * (half + 1), z]);
    }
    for (const [x, z] of spots) {
      if (![1, 2, 3, 4].every(y => free(c, x, y, z)) || c.keep.has(K(x, z))) continue;
      c.set(x, 1, z, P.accent.wall); c.set(x, 2, z, P.frame.fence); c.set(x, 3, z, P.frame.fence); c.set(x, 4, z, P.light, lanternP(false));
      c.keep.add(K(x, z));
      c.count("lantern");
    }
  }
  const treeReq: { f?: DesignFeature; i: number }[] = [];
  let ti = 0;
  for (let i = 0; i < (G.trees ?? (grand ? 4 : 1)); i++) treeReq.push({ i: ti++ });
  for (const f of c.s.features ?? []) if (f.type === "trees") for (let i = 0; i < (f.count ?? 1); i++) treeReq.push({ f, i: ti++ });
  const planted: [number, number][] = [];
  const clear = (x: number, z: number, r: number) => {
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      const px = x + dx, pz = z + dz;
      if (!c.inSite(px, pz)) continue;
      if (c.body(px, 1, pz) || c.keep.has(K(px, pz)) && Math.abs(dx) <= 1 && Math.abs(dz) <= 1) return false;
      for (let y = 1; y <= 7; y++) { const b = c.get(px, y, pz); if (b && b.group !== "landscape") return false; }
    }
    return true;
  };
  const cand: [number, number][] = [];
  for (let x = 2; x < c.W - 2; x++) for (let z = 2; z < c.D - 2; z++) cand.push([x, z]);
  cand.sort((p, q) => hash(c.seed + 71, ...p) - hash(c.seed + 71, ...q));
  for (const req of treeReq) {
    const at = req.f?.at;
    const spot = at && clear(at[0], at[1], 1) ? at : cand.find(([x, z]) => clear(x, z, 2) && planted.every(([px, pz]) => Math.abs(px - x) + Math.abs(pz - z) >= 6));
    if (!spot) continue;
    planted.push(spot);
    const [x, z] = spot;
    if (!c.get(x, 0, z)) c.set(x, 0, z, "grass_block", { snowy: "false" });
    plantTree(c.g, treeKind(c, req.i, req.f), x, 0, z, c.seed + req.i, grand ? 2 : 1, (px, pz) => c.inSite(px, pz));
    c.count("tree");
  }
  // Flowers and grass tufts, denser along plinths.
  const level = G.flowers ?? 1;
  for (let x = 0; x < c.W; x++) for (let z = 0; z < c.D; z++) {
    const g0 = c.get(x, 0, z);
    if (!g0 || !["grass_block", "podzol", "moss_block"].includes(g0.name) || c.get(x, 1, z) || c.keep.has(K(x, z))) continue;
    const nearWall = DIRS.some(d => c.body(x + STEP[d][0], 1, z + STEP[d][1]) || c.body(x + 2 * STEP[d][0], 1, z + 2 * STEP[d][1]));
    const r = hash(c.seed + 81, x, z), n = noise2(c.seed + 82, x, z, 3);
    const p = level * (nearWall ? 0.14 : 0.02 + 0.05 * Math.max(0, n - 0.6) * 4);
    if (r < p) c.set(x, 1, z, FLOWER_BLOCKS[Math.floor(noise2(c.seed + 83, x, z, 2.5) * FLOWER_BLOCKS.length * 0.999)]);
    else if (surface !== "paved" && r < p + (surface === "natural" ? 0.12 : 0.05)) c.set(x, 1, z, hash(c.seed + 84, x, z) < 0.75 ? "short_grass" : "fern");
  }
  return { gateX, sign, stances };
}

// ---- assembly ------------------------------------------------------------------------------------------------
const FACES: [number, number, number][] = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
/**
 * Phases in fixed order; inside a phase blocks are support-ordered, and anything that cannot attach yet waits for a
 * later phase (e.g. a wall block resting on a roof corbel), so every placed block touches the ground or an earlier one.
 */
export function orderedPhases(fin: ReturnType<typeof finalize>) {
  const placed = new Set<string>();
  const out: { name: string; blocks: VoxelBlock[] }[] = [];
  let carry: VoxelBlock[] = [];
  const parts = fin.phases(PHASE_ORDER, Number.MAX_SAFE_INTEGER);
  PHASE_ORDER.forEach((name, i) => {
    let pending = [...carry, ...parts.filter(p => p.name === name).flatMap(p => p.blocks)];
    const ordered: VoxelBlock[] = [];
    while (pending.length) {
      const next: VoxelBlock[] = [];
      for (const b of pending) {
        const [x, y, z] = b.position;
        if (y === 0 || FACES.some(([dx, dy, dz]) => placed.has(`${x + dx},${y + dy},${z + dz}`))) { ordered.push(b); placed.add(String(b.position)); }
        else next.push(b);
      }
      if (next.length === pending.length) break;
      pending = next;
    }
    carry = pending.length === 0 ? [] : pending.filter(b => !placed.has(String(b.position)));
    if (i === PHASE_ORDER.length - 1 && carry.length) { ordered.push(...carry); carry = []; }
    for (let k = 0; k < ordered.length; k += PHASE_MAX) out.push({ name, blocks: ordered.slice(k, k + PHASE_MAX) });
  });
  return out;
}

const DETAIL_TYPES = new Set(["buttresses", "chimney", "oriel", "stair", "balcony", "bridge", "wall", "colonnade", "statue", "fountain",
  "well", "market_stall", "pergola", "benches", "flowerbed", "terrace", "steps", "banners", "clock", "motif"]);

export function compileDesign(script: DesignScript, rotation: Rotation = 0): DesignPlan {
  const c = new Ctx(script);
  for (const spec of script.volumes) addVolume(c, structuredClone(spec));
  if (!c.vols.length) addVolume(c, { id: "core", x: 2, z: 2, w: Math.min(7, c.W - 4), d: Math.min(7, c.D - 4), floors: 1 });
  featureVolumes(c);
  const v0 = c.vols[0], o = v0.spec.openings;
  const hasDoor = c.vols.some(v => v.open || v.style === "arcade" ||
    (["n", "e", "s", "w"] as const).some(k => (v.spec.openings?.[k]?.door ?? v.spec.openings?.all?.door ?? "none") !== "none"));
  if (!hasDoor) {
    v0.spec = { ...v0.spec, openings: { ...(o ?? {}), s: { ...(o?.s ?? {}), door: "single" } } };
    c.warn(`volume ${v0.id}: no entrance given, added a south door`);
  }
  for (const v of c.vols) buildShell(c, v);
  for (const v of c.vols) carveOpenings(c, v);
  if (!c.doors.length && !c.vols.some(v => v.open || v.style === "arcade")) c.warn("no door could be placed on an exposed wall");
  connectVolumes(c);
  for (const v of c.vols) if (v.style === "buttressed") buttresses(c, v, [...DIRS]);
  const roofY = new Map<string, number>();
  buildRoofs(c, roofY);
  for (const v of c.vols) if (v.roofType === "flat_parapet" || v.roofType === "crenellated") buildFlatRoof(c, v, roofY);
  supportRoofs(c);
  // Windows that ended up looking into a neighbouring roof are bricked up again.
  for (const w of c.windows) {
    if (!w.cells.length) continue;
    const [dx, dz] = STEP[w.d], [ix, iz] = STEP[opp(w.d)];
    const blocked = w.cells.some(([x, z]) => { for (let y = w.y0; y <= w.y1; y++) if (c.get(x + dx, y, z + dz)?.group === "roof") return true; return false; });
    if (!blocked) continue;
    c.g.group = "structure";
    for (const [x, z] of w.cells) for (let y = w.y0; y <= w.y1; y++) {
      c.set(x, y, z, c.wallAt(x, y, z));
      if (w.v.thick > 1) c.set(x + ix, y, z + iz, c.wallAt(x + ix, y, z + iz));
    }
    w.kind = "none";
  }
  for (const f of script.features ?? []) if (DETAIL_TYPES.has(f.type)) detailFeature(c, f, roofY);
  furnishInterior(c);
  const ground = landscape(c);
  const before = c.g.cells.size;
  pruneFloating(c.g);
  if (c.g.cells.size < before) { c.dropped += before - c.g.cells.size; c.warn(`${before - c.g.cells.size} unsupported block(s) removed`); }
  const fin = finalize(c.g, rotation, c.W, c.D);
  const phases = orderedPhases(fin);
  const rot = (x: number, z: number) => fin.rot(x, z);
  const stances = ground.stances.map(([x, z]) => rot(x, z)).filter(([x, z]) => !fin.at(x, 1, z) && !fin.at(x, 2, z))
    .map(([x, z]) => [x, 0, z] as Position);
  const [gx, gz] = rot(ground.gateX, c.D - 1), [tx, tz] = rot(...ground.sign.target), [fx, fz] = rot(...ground.sign.feet);
  const windows = c.windows.filter(w => w.kind !== "none");
  const variant = [script.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24), `${c.vols.length}v`,
    [...new Set(c.vols.map(v => v.roofType))].join("+"), [...new Set(c.vols.map(v => v.style))].join("+"), script.palette.wall,
    script.palette.roof].join("-");
  return {
    recipe: script, rotation, width: fin.width, depth: fin.depth, height: fin.height, blocks: fin.blocks, phases, stances,
    gate: [gx, 0, gz], sign: { target: [tx, 1, tz], feet: [fx, 1, fz] }, variant,
    report: { dropped: c.dropped, warnings: c.warnings, repairs: c.repairs },
    stats: {
      volumes: c.vols.map(v => ({ id: v.id, shape: v.shape, w: v.x1 - v.x0 + 1, d: v.z1 - v.z0 + 1, floors: v.floors, base: v.base, top: v.top,
        roof: v.roofType, ridge: v.E })),
      windows: windows.filter(w => w.kind !== "door").length, doors: c.doors.length + windows.filter(w => w.kind === "door").length,
      features: c.features
    }
  };
}
