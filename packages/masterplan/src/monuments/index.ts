import type { CompileCtx } from "../ctx.js";
import type { MonumentEl } from "../plan.js";
import type { StyleKit } from "../materials.js";
import type { V2 } from "../geo.js";
import { Rng, seedOf } from "../rng.js";
import { Reader, type KindSpec, type RawParams, type Scalar } from "./types.js";
import { Site } from "./site.js";
import { compileIsolated } from "./ruin.js";
import { makeStyle } from "./style.js";
import { spec as ziggurat } from "./ziggurat.js";
import { spec as stepPyramid } from "./step_pyramid.js";
import { spec as templeHall } from "./temple_hall.js";
import { spec as pagoda } from "./pagoda.js";
import { spec as keep } from "./keep.js";
import { spec as castle } from "./castle.js";
import { spec as cathedral } from "./cathedral.js";
import { spec as amphitheater } from "./amphitheater.js";
import { spec as obeliskAvenue } from "./obelisk_avenue.js";
import { spec as colonnade } from "./colonnade.js";
import { spec as gatehouse } from "./gatehouse.js";
import { spec as roundTower } from "./round_tower.js";
import { spec as lighthouse } from "./lighthouse.js";
import { spec as henge } from "./henge.js";
import { spec as toriiAvenue } from "./torii_avenue.js";
import { spec as mausoleum } from "./mausoleum.js";
import { spec as observatory } from "./observatory.js";
import { spec as colossus } from "./colossus.js";
import { spec as fountainCourt } from "./fountain_court.js";

/**
 * Monuments are drawn in a local frame: x runs across the monument, z runs in depth, and yaw 0 puts the front (entrance,
 * gate, west facade, avenue start) towards +z (south). A positive yaw turns the whole monument clockwise seen from
 * above (local +x towards +z). The frame origin is the column containing `at`; the floor of the monument is at `el.pad`.
 */
export interface MonumentInput {
  at: V2;
  yaw: number;
  kit: StyleKit;
  seed: number;
  /** Footprint budget in blocks; the monument scales its design to fit. */
  size?: number;
  params?: Record<string, number | string | boolean>;
}
export type MonumentDesign = Pick<MonumentEl, "kind" | "at" | "yaw" | "poly" | "params" | "height">;

type AnySpec = KindSpec<any>;
const SPECS: readonly AnySpec[] = [
  ziggurat, stepPyramid, templeHall, pagoda, keep, castle, cathedral, amphitheater, obeliskAvenue, colonnade, gatehouse, roundTower, lighthouse, henge,
  toriiAvenue, mausoleum, observatory, colossus, fountainCourt
];
/** Kinds whose `ruin` parameter weathers the finished build. */
const WEATHERED = new Set(["castle", "keep", "temple_hall"]);
/** Kinds compiled into a private buffer whose unsupported blocks are dropped before they reach the world. */
const SETTLED = new Set(["ziggurat", "step_pyramid", "temple_hall", "pagoda", "keep", "castle", "cathedral", "gatehouse", "mausoleum", "observatory", "colossus"]);
const BY_KIND = new Map<string, AnySpec>(SPECS.map(s => [s.id, s]));

/** Kinds `designMonument` understands. */
export const MONUMENT_KINDS: readonly string[] = SPECS.map(s => s.id);

const MIN_SIZE = 16, MAX_SIZE = 160;
const clampSize = (spec: AnySpec, size: number | undefined) => {
  const v = typeof size === "number" && Number.isFinite(size) ? size : spec.size.def;
  return Math.round(Math.min(Math.min(MAX_SIZE, spec.size.max), Math.max(Math.max(MIN_SIZE, spec.size.min), v)));
};
const normYaw = (yaw: number) => {
  const y = Number.isFinite(yaw) ? ((yaw + 180) % 360 + 360) % 360 - 180 : 0;
  return Math.round(y * 1000) / 1000;
};
const flat = (p: object): Record<string, Scalar> => {
  const out: Record<string, Scalar> = {};
  for (const [k, v] of Object.entries(p)) if (typeof v === "number" ? Number.isFinite(v) : typeof v === "string" || typeof v === "boolean") out[k] = v as Scalar;
  return out;
};

function resolve(spec: AnySpec, raw: RawParams, kit: StyleKit): { p: Record<string, Scalar>; size: number } {
  const size = clampSize(spec, typeof raw.size === "number" ? raw.size : undefined);
  const rng = new Rng((Number(raw.seed) | 0) ^ seedOf(spec.id));
  return { p: spec.resolve(new Reader(raw, rng, kit), size), size };
}

/** Invent a monument of `kind`: footprint polygon (world coordinates), height and the parameters needed to rebuild it. */
export function designMonument(kind: string, input: MonumentInput): MonumentDesign {
  const spec = BY_KIND.get(kind);
  if (!spec) throw new RangeError(`Unknown monument kind "${kind}"; expected one of ${MONUMENT_KINDS.join(", ")}`);
  const seed = Math.abs(Math.trunc(input.seed || 0)) % 2_147_483_647;
  const raw: RawParams = { ...(input.params ?? {}), seed, size: clampSize(spec, input.size) };
  const { p } = resolve(spec, raw, input.kit);
  const yaw = normYaw(input.yaw), rad = yaw * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
  const poly = (spec.outline(p) as V2[]).map(([a, b]) => [
    Math.round((input.at[0] + a * c - b * s) * 100) / 100,
    Math.round((input.at[1] + a * s + b * c) * 100) / 100
  ] as V2);
  return {
    kind, at: [input.at[0], input.at[1]], yaw, poly, params: { ...flat(input.params ?? {}), ...flat(p) },
    height: Math.max(1, Math.min(160, Math.round(spec.height(p))))
  };
}

/** Write the monument's blocks (layer "structure", details on "detail"). Floor of the monument is at el.pad. */
export function compileMonument(el: MonumentEl, ctx: CompileCtx): void {
  const spec = BY_KIND.get(el.kind);
  if (!spec) return;
  const win = ctx.w.window;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of el.poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  if (maxX + 4 < win.minX || minX - 4 > win.maxX || maxZ + 4 < win.minZ || minZ - 4 > win.maxZ) return;
  const kit = ctx.kitAt(el.at[0], el.at[1]);
  const { p } = resolve(spec, el.params as RawParams, kit);
  const seed = typeof p.seed === "number" ? p.seed : 1;
  const build = (c: CompileCtx) => {
    const site = new Site(c, el, makeStyle(kit, seed), seed);
    spec.build(site, p);
    site.skirt();
  };
  const ruin = typeof p.ruin === "number" ? p.ruin : 0;
  const weathered = WEATHERED.has(spec.id) && ruin >= 0.02;
  if (weathered || SETTLED.has(spec.id)) compileIsolated(ctx, el, weathered ? ruin : 0, seed, build);
  else build(ctx);
}

/** One line per kind for prompts: "ziggurat: stepped pyramid with a temple on top (size 40-140)". */
export function describeMonuments(): string[] {
  return SPECS.map(s => `${s.id}: ${s.blurb} (size ${s.size.min}-${s.size.max}, default ${s.size.def}; front faces +z at yaw 0)`);
}
