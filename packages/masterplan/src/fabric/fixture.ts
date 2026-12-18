import { Path, boundsOverlap, expandBounds, rasterPolygon, rasterPath, type Bounds, type V2 } from "../geo.js";
import { makeCtx } from "../ctx.js";
import { MasterPlanSchema, type Element, type FieldEl, type MasterPlan, type ParkEl, type RoadEl } from "../plan.js";
import { PlanRaster, SURFACES, type SurfaceKind } from "../raster.js";
import { Heightfield, SEA_LEVEL } from "../terrain.js";
import { VoxelWriter } from "../writer.js";
import { Centerline, centerlineOf, polyGeoOf, splineOf } from "./geometry.js";
import { compileField, compileGround, compileGrove, compilePark, compilePlaza, compileRoad, compileWall } from "./index.js";

export interface SceneSpec {
  seed?: number;
  kit?: string;
  preset?: "plains" | "hills" | "valley" | "coast" | "mountain" | "river" | "forest" | "flat";
  window: Bounds;
  elements: object[];
  districts?: object[];
  /** Carve a river with sloping banks through the terrain (a hand-made bed, independent of the preset). */
  river?: { path: V2[]; width: number; depth: number };
}
export interface Scene { plan: MasterPlan; raster: PlanRaster; hf: Heightfield; window: Bounds }

function carveRiver(hf: Heightfield, river: NonNullable<SceneSpec["river"]>) {
  const line = new Centerline(splineOf(river.path, 0.8, false), false);
  const level = SEA_LEVEL - 1, half = river.width / 2, bank = 6;
  for (let x = hf.minX; x < hf.minX + hf.width; x++) for (let z = hf.minZ; z < hf.minZ + hf.depth; z++) {
    const near = line.nearest(x + 0.5, z + 0.5, half + bank);
    if (!near) continue;
    const t = Math.min(1, Math.max(0, (near.dist - half) / bank));
    const natural = hf.groundAt(x, z);
    const bankTop = Math.max(level + 2, Math.min(natural, level + 2 + Math.round(t * 5)));
    const bed = level - river.depth + 1 + Math.round(Math.max(0, near.dist - half * 0.5) / Math.max(1, half * 0.5) * 0.6);
    const ground = near.dist <= half ? Math.min(bed, level) : bankTop;
    hf.set(x, z, ground, ground <= level ? level : undefined, ground <= level ? "minecraft:river" : "minecraft:plains", 0);
  }
}

const ROAD_SURFACE: Record<RoadEl["kind"], SurfaceKind> = { avenue: "avenue", street: "street", lane: "lane", trail: "trail", ring: "street", processional: "avenue", causeway: "street" };
const CROP_SURFACE: Record<FieldEl["crop"], SurfaceKind> = { wheat: "field", carrots: "field", potatoes: "field", beetroots: "field", hay: "field", orchard: "orchard", vineyard: "field", pasture: "pasture", meadow: "lawn", pumpkin: "field", melon: "field" };
const PARK_SURFACE: Record<ParkEl["style"], SurfaceKind> = { formal: "garden", garden: "garden", wild: "park", orchard: "orchard", cemetery: "park", grove: "park" };

/** Smooth a profile and cap its slope so neighbouring samples differ by at most one block. */
function gradeProfile(raw: number[], pinned: boolean[]): number[] {
  const out = raw.map((v, i) => {
    if (pinned[i]) return v;
    let sum = 0, n = 0;
    for (let k = -5; k <= 5; k++) { const j = Math.min(raw.length - 1, Math.max(0, i + k)); if (!pinned[j]) { sum += raw[j]!; n++; } }
    return n ? sum / n : v;
  });
  const step = 0.55;
  for (let i = 1; i < out.length; i++) out[i] = Math.min(out[i - 1]! + step, Math.max(out[i - 1]! - step, out[i]!));
  for (let i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i + 1]! + step, Math.max(out[i + 1]! - step, out[i]!));
  return out.map(Math.round);
}

/** A hand-made stand-in for the fitter: enough graded raster for the rasterizers, independent of fit.ts. */
function fitRoad(el: RoadEl, index: number, raster: PlanRaster, hf: Heightfield) {
  const line = centerlineOf(el);
  const n = Math.ceil(line.length) + 1;
  const raw: number[] = [], pinned: boolean[] = [], wetRun: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const p = line.at(Math.min(i, line.length)).point;
    const x = Math.floor(p[0]), z = Math.floor(p[1]);
    wetRun.push(hf.wetAt(x, z));
    raw.push(hf.groundAt(x, z));
    pinned.push(false);
  }
  for (let i = 0; i < n; i++) {
    if (!wetRun[i]) continue;
    let a = i, b = i;
    while (a > 0 && wetRun[a]) a--;
    while (b < n - 1 && wetRun[b]) b++;
    const p = line.at(Math.min(i, line.length)).point;
    const water = hf.waterAt(Math.floor(p[0]), Math.floor(p[1])) ?? 62;
    const t = (i - a) / Math.max(1, b - a);
    raw[i] = Math.max(water + 2, Math.round(raw[a]! + (raw[b]! - raw[a]!) * t));
    pinned[i] = true;
  }
  const target = gradeProfile(raw, pinned);
  rasterPath(line.path, el.width / 2, (x, z, s) => {
    if (!raster.inside(x, z)) return;
    const wet = hf.wetAt(x, z);
    raster.setSurface(x, z, wet ? "bridge" : ROAD_SURFACE[el.kind], index);
    raster.target[raster.index(x, z)] = target[Math.min(n - 1, Math.round(s))]!;
  });
}

export function makeScene(spec: SceneSpec): Scene {
  const seed = spec.seed ?? 7;
  const win = spec.window;
  const hf = Heightfield.synthetic({ seed, minX: win.minX - 24, minZ: win.minZ - 24, width: win.maxX - win.minX + 49, depth: win.maxZ - win.minZ + 49, preset: spec.preset ?? "hills" });
  if (spec.river) carveRiver(hf, spec.river);
  const plan = MasterPlanSchema.parse({
    version: 1, id: "fabric-test", name: "Fabric test", archetype: "test", concept: "Fixture", seed, center: [(win.minX + win.maxX) / 2, (win.minZ + win.maxZ) / 2],
    radius: 100, kit: spec.kit ?? "timber_town", districts: spec.districts ?? [],
    elements: spec.elements.map((e, i) => ({ id: `el${i}`, ...e }))
  });
  const raster = new PlanRaster(expandBounds(win, 24));
  plan.elements.forEach((el, index) => fitElement(el, index, raster, hf));
  return { plan, raster, hf, window: win };
}

function fitElement(el: Element, index: number, raster: PlanRaster, hf: Heightfield) {
  if (el.type === "road") return fitRoad(el, index, raster, hf);
  if (el.type === "wall") {
    rasterPath(new Path(splineOf(el.path, 0.15, el.closed), el.closed), el.thickness / 2 + 0.5, (x, z) => {
      if (raster.inside(x, z)) raster.setSurface(x, z, "wall", index);
    });
    return;
  }
  if (el.type === "plaza" || el.type === "field" || el.type === "park") {
    const geo = polyGeoOf(el);
    const level = Math.round(hf.sample(geo.centroid[0], geo.centroid[1]));
    const kind: SurfaceKind = el.type === "plaza" ? (SURFACES.includes(el.surface as SurfaceKind) ? el.surface as SurfaceKind : "plaza")
      : el.type === "field" ? (CROP_SURFACE[el.crop] ?? "field") : PARK_SURFACE[el.style];
    const dock = kind === "dock";
    let deck = level;
    if (dock) rasterPolygon(el.poly as V2[], (x, z) => { if (hf.wetAt(x, z)) deck = Math.max(deck, hf.waterAt(x, z)! + 1); });
    rasterPolygon(el.poly as V2[], (x, z) => {
      if (!raster.inside(x, z) || (hf.wetAt(x, z) && !dock)) return;
      raster.setSurface(x, z, kind, index);
      raster.target[raster.index(x, z)] = dock ? deck : el.type === "plaza" ? level : hf.groundAt(x, z);
    });
    return;
  }
  if (el.type === "grove") {
    rasterPolygon(el.poly as V2[], (x, z) => { if (raster.inside(x, z)) raster.setSurface(x, z, "natural", index); });
  }
}

/** The fabric half of `compileWindow`: ground, then every fabric element by priority. */
export function compileFabric(scene: Scene, window: Bounds = scene.window): VoxelWriter {
  const w = new VoxelWriter(window);
  const ctx = makeCtx(scene.plan, scene.raster, scene.hf, w);
  w.layer = "fabric";
  compileGround(ctx);
  const order = scene.plan.elements.map((el, index) => ({ el, index })).sort((a, b) => a.el.priority - b.el.priority || a.index - b.index);
  for (const { el } of order) {
    const box = el.type === "road" ? expandBounds(centerlineOf(el).bounds, el.width / 2 + 6)
      : el.type === "wall" ? expandBounds(centerlineOf({ path: el.path, closed: el.closed }).bounds, el.thickness + (el.towers?.radius ?? 0) + 6)
        : "poly" in el ? expandBounds(polyGeoOf(el).bounds, 6) : undefined;
    if (!box || !boundsOverlap(box, window)) continue;
    w.layer = "fabric";
    switch (el.type) {
      case "road": compileRoad(el, ctx); break;
      case "wall": w.layer = "structure"; compileWall(el, ctx); break;
      case "plaza": compilePlaza(el, ctx); break;
      case "field": compileField(el, ctx); break;
      case "grove": w.layer = "detail"; compileGrove(el, ctx); break;
      case "park": compilePark(el, ctx); break;
      default: break;
    }
  }
  w.connect();
  return w;
}
