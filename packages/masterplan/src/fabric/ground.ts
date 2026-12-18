import type { CompileCtx } from "../ctx.js";
import { mixAt, type Mix, type StyleKit } from "../materials.js";
import { fbm } from "../noise.js";
import { FACINGS, FACING_STEP, grassBlock, type Facing } from "../prims.js";
import type { SurfaceKind } from "../raster.js";
import { hash } from "../rng.js";
import type { RoadEl } from "../plan.js";
import { FLOWERS, PAVED, ROAD_SURFACES, familyOf, mc, plant, stairState, texU, wear, wet } from "./common.js";
import { centerlineOf, polyGeoOf, type Near } from "./geometry.js";
import { compileDock } from "./dock.js";

const TRAIL: Mix[] = [{ block: "dirt_path", w: 5 }, { block: "coarse_dirt", w: 3 }, { block: "gravel", w: 2 }];
const GREEN_BASE = new Set<SurfaceKind>(["lawn", "park", "garden", "orchard", "pasture", "field"]);
const RIM_SOURCES = new Set<SurfaceKind>(["avenue", "street", "lane", "plaza", "court", "temple", "yard", "path", "pasture", "field"]);
const NEIGHBOUR_1: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const NEIGHBOUR_2: [number, number][] = [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [-1, 2], [1, -2], [-1, -2]];

export const blockState = (name: string) => name === "grass_block" ? grassBlock : mc(name);

export interface RoadInfo { el: RoadEl; near: Near; hw: number; t: number }
/** Lateral position of a road column relative to the centreline of the element that owns it. */
export function roadInfo(ctx: CompileCtx, x: number, z: number): RoadInfo | undefined {
  const el = ctx.plan.elements[ctx.owner(x, z)];
  if (!el || el.type !== "road") return undefined;
  const hw = el.width / 2;
  const near = centerlineOf(el).nearest(x, z, hw + 2.5);
  return near ? { el, near, hw, t: Math.min(1, near.dist / Math.max(hw, 0.75)) } : undefined;
}

/** Width of the planted median of a boulevard, 0 when the road has none. */
export const medianHalf = (el: RoadEl) => (el.kind === "avenue" || el.kind === "processional") && el.width >= 11 ? (el.width >= 15 ? 1.6 : 1.1) : 0;

const isEdgeColumn = (ctx: CompileCtx, x: number, z: number) => {
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (!PAVED.has(ctx.surface(x + dx, z + dz))) return true;
  return false;
};

function differing(candidates: readonly string[], block: string, h: number): string {
  const list = candidates.filter(c => c !== block);
  return list.length ? list[Math.floor(h * list.length)]! : block;
}

/** Block of a road column: patches, courses, a worn middle, dressed edge stones and moss creeping in at the verge. */
export function roadBlock(ctx: CompileCtx, x: number, z: number, kind: SurfaceKind, info: RoadInfo | undefined, y: number): string | undefined {
  const seed = ctx.plan.seed, kit = ctx.kitAt(x, z);
  const edge = isEdgeColumn(ctx, x, z);
  const s = info?.near.s ?? x * 0.7 + z * 0.7, t = info?.t ?? (edge ? 1 : 0.4), wide = (info?.hw ?? 1) >= 2.5;
  const n1 = fbm(seed ^ 0x9a1, x, z, 7, 2), n2 = fbm(seed ^ 0x9a2, x, z, 3.5, 2), h = hash(seed ^ 0x9a3, x, z);
  if (kind === "trail") {
    const raised = ctx.ground(x, z) !== ctx.natural(x, z);
    if (!raised && (edge && h < 0.5 || t > 0.72 && n2 < 0.42 || hash(seed ^ 0x9a4, x, z) < 0.04)) return undefined;
    const u = texU(seed ^ 0x9a5, x, z, 3.5, 0.55);
    return t < 0.45 && n1 > 0.42 && h < 0.7 ? "dirt_path" : mixAt(TRAIL, u);
  }
  if (kind === "lane") {
    let block = mixAt(kit.road.lane, texU(seed ^ 0x9a6, x, z, 4, 0.5));
    if (t < 0.45 && n2 > 0.36 && h < 0.75) block = "dirt_path";
    if (t > 0.55 && n1 > 0.56 && h < 0.8) block = h < 0.35 ? "grass_block" : "coarse_dirt";
    else if (edge && h < 0.3) block = "grass_block";
    return block;
  }
  const mix = kind === "avenue" ? kit.road.avenue : kit.road.street;
  const median = info ? medianHalf(info.el) : 0;
  if (median && info!.near.dist < median) return "grass_block";
  let block = mixAt(mix, texU(seed ^ 0x9a7, x, z, 6, 0.45));
  const course = Math.floor(s / 5.5), within = s - course * 5.5;
  if (within < 1 && hash(seed ^ 0x9a8, course) < 0.65) block = kind === "avenue" ? mixAt(mix, 0.02) : kit.trim.full;
  if (t < 0.32 && wide && n2 > 0.5 && h < 0.4) block = wear(block, h * 2.5);
  if ((edge || wide && t > 0.82) && h < 0.5) block = differing([kit.trim.full, kit.base.full], block, hash(seed ^ 0x9a9, x, z));
  if (t > 0.62 && n1 > 0.64 && h < 0.7) block = kind === "street" && h < 0.3 ? "grass_block" : wear(block, 0);
  else if (n1 > 0.82 && h < 0.35) block = wear(block, 0);
  else if (h > 0.965) block = wear(block, 1);
  return block;
}

type Pattern = "rings" | "checker" | "stripes" | "rosette" | "diamond" | "mottled";
const PATTERNS: Pattern[] = ["rings", "checker", "stripes", "rosette", "diamond", "mottled"];

/** Paving of plaza, court and temple floors with an inlay pattern that differs from plaza to plaza. */
export function plazaBlock(ctx: CompileCtx, x: number, z: number, kind: SurfaceKind, kit: StyleKit): string {
  const seed = ctx.plan.seed, idx = ctx.owner(x, z), el = ctx.plan.elements[idx];
  const mix = kind === "court" ? kit.road.court : kind === "temple" ? kit.road.temple : kit.road.plaza;
  const u = texU(seed ^ 0xb01, x, z, 5, 0.4), h = hash(seed ^ 0xb02, x, z);
  let a = 0;
  let block: string;
  if (el && (el.type === "plaza" || el.type === "park")) {
    const geo = polyGeoOf(el), [cx, cz] = geo.pole;
    const style = kind === "court" ? "stripes" : PATTERNS[Math.floor(hash(seed, idx, 0x77) * (kind === "temple" ? 5 : 6))]!;
    const c = Math.cos(geo.grain), sn = Math.sin(geo.grain);
    const dx = x + 0.5 - cx, dz = z + 0.5 - cz, lx = dx * c + dz * sn, lz = -dx * sn + dz * c;
    const period = 3 + Math.floor(hash(seed, idx, 0x78) * 3);
    switch (style) {
      case "rings": a = Math.floor(Math.hypot(dx, dz) / period) & 1; break;
      case "checker": a = (Math.floor(lx / period) + Math.floor(lz / period)) & 1; break;
      case "stripes": a = Math.floor(lz / Math.max(2, period - 1)) % 3 === 0 ? 1 : 0; break;
      case "rosette": a = Math.hypot(dx, dz) < 4.5 ? 1 : (Math.floor(Math.atan2(dz, dx) / (Math.PI / 6)) + Math.floor(Math.hypot(dx, dz) / 7)) & 1; break;
      case "diamond": a = (Math.floor((Math.abs(lx) + Math.abs(lz)) / period)) & 1; break;
      default: a = 0;
    }
    block = mixAt(mix, a ? 0.5 + u * 0.5 : u * 0.5);
    const d = geo.sdf(x, z);
    if (d > -1.3 && h < 0.6) block = differing([kit.trim.full, kit.base.full], block, h * 1.6);
    else if (d > -3.3 && d < -2.3 && style !== "mottled" && h < 0.7) block = differing([kit.trim.full, kit.base.full], block, 0.5);
  } else block = mixAt(mix, u);
  if (fbm(seed ^ 0xb03, x, z, 6, 2) > 0.7 && h < 0.5) block = wear(block, h * 2);
  return block;
}

function greenery(ctx: CompileCtx, x: number, y: number, z: number, grass: number, flower: number) {
  const h = hash(ctx.plan.seed ^ 0xc01, x, z);
  if (h < grass) plant(ctx.w, x, y + 1, z, h < grass * 0.12 ? "fern" : "short_grass");
  else if (h < grass + flower) plant(ctx.w, x, y + 1, z, FLOWERS[Math.floor(hash(ctx.plan.seed ^ 0xc02, Math.floor(x / 5), Math.floor(z / 5)) * FLOWERS.length)]!);
}

const GREEN_DENSITY: Partial<Record<SurfaceKind, [number, number]>> = {
  lawn: [0.1, 0.012], park: [0.12, 0.02], garden: [0.07, 0.06], orchard: [0.12, 0.015], pasture: [0.14, 0.012], field: [0.06, 0.004], yard: [0.05, 0.007]
};

/** A rise of one block along the road is climbed by a stair on the lower column; a half-step needs no jumping. */
function rampStair(ctx: CompileCtx, x: number, z: number, y: number, kind: SurfaceKind, info: RoadInfo | undefined, top: string, force: boolean) {
  let best: Facing | undefined, bestScore = 0.55;
  for (const f of FACINGS) {
    const [dx, dz] = FACING_STEP[f];
    const sk = ctx.surface(x + dx, z + dz);
    if (!(ROAD_SURFACES.has(sk) || sk === "stairs" || sk === "plaza" || sk === "court") || ctx.ground(x + dx, z + dz) !== y + 1) continue;
    const align = info ? Math.abs(info.near.tangent[0] * dx + info.near.tangent[1] * dz) : 1;
    if (align > bestScore || force && !best) { best = f; bestScore = align; }
  }
  if (!best) return;
  const kit = ctx.kitAt(x, z);
  const fam = kind === "trail" ? { stairs: kit.timber.stairs } : kind === "lane" ? kit.base : familyOf(top, kit);
  ctx.w.set(x, y + 1, z, stairState(fam.stairs, best), true);
}

function paintColumn(ctx: CompileCtx, x: number, z: number, kind: SurfaceKind) {
  const w = ctx.w, kit = ctx.kitAt(x, z), y = ctx.ground(x, z);
  if (kind === "building" || kind === "bridge") return;
  if (kind === "dock") return compileDock(ctx, x, z);
  if (wet(ctx, x, z)) return;
  const seed = ctx.plan.seed;
  let block: string | undefined;
  if (ROAD_SURFACES.has(kind)) {
    const info = roadInfo(ctx, x, z);
    block = roadBlock(ctx, x, z, kind, info, y);
    if (block) {
      w.set(x, y, z, blockState(block));
      if (block === "grass_block") greenery(ctx, x, y, z, 0.05, 0.01);
      else rampStair(ctx, x, z, y, kind, info, block, false);
    }
    return;
  }
  switch (kind) {
    case "plaza": case "court": case "temple": block = plazaBlock(ctx, x, z, kind, kit); break;
    case "stairs": {
      const info = roadInfo(ctx, x, z);
      block = info ? roadBlock(ctx, x, z, info.el.kind === "avenue" ? "avenue" : "street", info, y) : kit.base.full;
      w.set(x, y, z, blockState(block ?? kit.base.full));
      rampStair(ctx, x, z, y, "street", info, block ?? kit.base.full, true);
      return;
    }
    case "wall": block = mixAt(kit.road.court, texU(seed ^ 0xd01, x, z, 4, 0.5)); break;
    case "path": block = mixAt([{ block: "gravel", w: 5 }, { block: "dirt_path", w: 2 }, { block: "coarse_dirt", w: 1 }], texU(seed ^ 0xd02, x, z, 3, 0.5)); break;
    case "yard": block = mixAt(kit.yard, texU(seed ^ 0xd03, x, z, 5, 0.3)); break;
    default:
      if (!GREEN_BASE.has(kind)) return;
      block = fbm(seed ^ 0xd04, x, z, 9, 2) > 0.8 && hash(seed ^ 0xd05, x, z) < 0.5 && kind !== "park" ? "coarse_dirt" : "grass_block";
  }
  w.set(x, y, z, blockState(block));
  if (block === "grass_block") {
    const d = GREEN_DENSITY[kind];
    if (d) greenery(ctx, x, y, z, d[0], d[1]);
  }
}

const RIM_BLOCKS = (kit: StyleKit) => [...kit.yard.map(m => m.block).filter(b => b !== "grass_block"), "coarse_dirt", "coarse_dirt"];

/** Worn one-to-two block edge where the plan meets untouched ground, so the border looks trodden rather than cut. */
function rim(ctx: CompileCtx, x: number, z: number) {
  let near = 0, ng = 0;
  for (const [dx, dz] of NEIGHBOUR_1) if (RIM_SOURCES.has(ctx.surface(x + dx, z + dz))) { near = 1; ng = ctx.ground(x + dx, z + dz); break; }
  if (!near) for (const [dx, dz] of NEIGHBOUR_2) if (RIM_SOURCES.has(ctx.surface(x + dx, z + dz))) { near = 2; ng = ctx.ground(x + dx, z + dz); break; }
  if (!near || wet(ctx, x, z)) return;
  const y = ctx.natural(x, z);
  if (Math.abs(y - ng) > 1) return;
  const seed = ctx.plan.seed, p = (near === 1 ? 0.6 : 0.22) * (0.45 + fbm(seed ^ 0xe01, x, z, 4, 2));
  if (hash(seed ^ 0xe02, x, z) > p) return;
  const pool = RIM_BLOCKS(ctx.kitAt(x, z));
  ctx.w.set(x, y, z, mc(pool[Math.floor(hash(seed ^ 0xe03, x, z) * pool.length)]!));
}

/**
 * The surface layer of every graded column of the window: roads, plazas, yards, lawns and the worn rim around them.
 * Fields, parks and bridges overwrite their own columns afterwards with richer detail.
 */
export function compileGround(ctx: CompileCtx): void {
  const { minX, maxX, minZ, maxZ } = ctx.w.window;
  for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
    const kind = ctx.surface(x, z);
    if (kind === "natural") rim(ctx, x, z);
    else paintColumn(ctx, x, z, kind);
  }
}
