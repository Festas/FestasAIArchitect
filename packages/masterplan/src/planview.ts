import { encodePng } from "@festas/verifier";
import { type Bounds, type V2, Path, boundsOf, expandBounds, len, polygonArea, polygonCentroid, sub } from "./geo.js";
import { clamp } from "./noise.js";
import type { BuildingEl, MasterPlan } from "./plan.js";
import type { Heightfield } from "./terrain.js";
import { doorPoint } from "./archetypes/roadnet.js";

type RGB = [number, number, number];

export type PlanLayer = "terrain" | "districts" | "fields" | "groves" | "parks" | "plazas" | "terraces" | "roads" | "walls" | "buildings" | "monuments" | "gates" | "grid";
const ALL_LAYERS: PlanLayer[] = ["terrain", "districts", "fields", "groves", "parks", "plazas", "terraces", "roads", "walls", "buildings", "monuments", "gates"];

export interface PlanViewOptions {
  /** Pixels per block (default 2). */
  scale?: number;
  layers?: readonly PlanLayer[];
  /** Extra margin around the plan radius in blocks (default 6). */
  margin?: number;
  /** Crop to a window instead of the whole plan. */
  window?: Bounds;
}

const ROAD_COLOR: Record<string, RGB> = {
  avenue: [214, 200, 170], processional: [236, 214, 150], ring: [200, 186, 160], street: [190, 174, 146], causeway: [206, 190, 160], lane: [168, 150, 120], trail: [150, 128, 96]
};
const CROP_COLOR: Record<string, RGB> = {
  wheat: [214, 192, 84], carrots: [214, 134, 56], potatoes: [150, 160, 76], beetroots: [150, 66, 86], hay: [196, 178, 108], orchard: [84, 148, 70],
  vineyard: [118, 70, 120], pasture: [118, 172, 84], meadow: [138, 184, 106], pumpkin: [224, 150, 40], melon: [120, 188, 110]
};
const DISTRICT_TINT: Record<string, RGB> = {
  core: [255, 215, 90], market: [255, 150, 70], residential: [120, 170, 255], craft: [190, 120, 220], farm: [150, 220, 100], sacred: [255, 255, 255],
  military: [235, 80, 80], harbor: [60, 200, 220], outskirts: [190, 190, 150], ruin: [150, 110, 90], garden: [100, 230, 150], civic: [240, 200, 255]
};
const MONUMENT_GOLD: RGB = [236, 188, 40];

class Canvas {
  readonly px: Uint8Array;
  constructor(readonly w: number, readonly h: number, bg: RGB) {
    this.px = new Uint8Array(w * h * 3);
    for (let i = 0; i < w * h; i++) { this.px[i * 3] = bg[0]; this.px[i * 3 + 1] = bg[1]; this.px[i * 3 + 2] = bg[2]; }
  }
  blend(x: number, y: number, c: RGB, a: number) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    this.px[i] = this.px[i]! + (c[0] - this.px[i]!) * a;
    this.px[i + 1] = this.px[i + 1]! + (c[1] - this.px[i + 1]!) * a;
    this.px[i + 2] = this.px[i + 2]! + (c[2] - this.px[i + 2]!) * a;
  }
  /** Even-odd scanline fill; `shade` may modulate the colour per pixel (x, y in pixels). */
  fill(poly: readonly V2[], c: RGB, a = 1, shade?: (x: number, y: number) => number) {
    if (poly.length < 3) return;
    let lo = Infinity, hi = -Infinity;
    for (const p of poly) { lo = Math.min(lo, p[1]); hi = Math.max(hi, p[1]); }
    const y0 = Math.max(0, Math.floor(lo)), y1 = Math.min(this.h - 1, Math.ceil(hi));
    const xs: number[] = [];
    for (let y = y0; y <= y1; y++) {
      const yy = y + 0.5;
      xs.length = 0;
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
        if ((p[1] <= yy && q[1] > yy) || (q[1] <= yy && p[1] > yy)) xs.push(p[0] + (yy - p[1]) / (q[1] - p[1]) * (q[0] - p[0]));
      }
      xs.sort((m, n) => m - n);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let x = Math.max(0, Math.round(xs[k]!)); x < Math.min(this.w, Math.round(xs[k + 1]!)); x++) {
          const f = shade ? shade(x, y) : 1;
          this.blend(x, y, f === 1 ? c : [clamp(c[0] * f, 0, 255), clamp(c[1] * f, 0, 255), clamp(c[2] * f, 0, 255)], a);
        }
      }
    }
  }
  disc(cx: number, cy: number, r: number, c: RGB, a = 1) {
    const r2 = r * r;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= r2) this.blend(x, y, c, a);
    }
  }
  stroke(pts: readonly V2[], width: number, c: RGB, a = 1, closed = false) {
    const n = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < n; i++) {
      const p = pts[i]!, q = pts[(i + 1) % pts.length]!;
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]), steps = Math.max(1, Math.ceil(l / Math.max(0.5, width * 0.4)));
      for (let s = 0; s <= steps; s++) this.disc(p[0] + (q[0] - p[0]) * s / steps, p[1] + (q[1] - p[1]) * s / steps, Math.max(0.5, width / 2), c, a);
    }
  }
}

const hash01 = (n: number) => { let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; return (x >>> 0) / 4294967296; };
const strHash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/** Top-down vector preview of a plan (PNG bytes). Terrain is shaded underneath when a heightfield is given. */
export function renderPlanPng(plan: MasterPlan, hf?: Heightfield, options: PlanViewOptions = {}): Uint8Array {
  const scale = Math.max(1, Math.round(options.scale ?? 2)), layers = new Set<PlanLayer>(options.layers ?? ALL_LAYERS);
  const win = options.window ?? expandBounds({ minX: plan.center[0] - plan.radius, minZ: plan.center[1] - plan.radius, maxX: plan.center[0] + plan.radius, maxZ: plan.center[1] + plan.radius }, options.margin ?? 6);
  const W = Math.ceil((win.maxX - win.minX) * scale), H = Math.ceil((win.maxZ - win.minZ) * scale);
  const cv = new Canvas(W, H, [74, 96, 70]);
  const toPx = (p: V2): V2 => [(p[0] - win.minX) * scale, (p[1] - win.minZ) * scale];
  const px = (pts: readonly V2[]) => pts.map(toPx);

  if (hf && layers.has("terrain")) {
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const wx = win.minX + (x + 0.5) / scale, wz = win.minZ + (y + 0.5) / scale;
      if (!hf.inside(wx, wz)) { cv.blend(x, y, [30, 30, 34], 1); continue; }
      const g = hf.groundAt(wx, wz), nw = hf.groundAt(wx - 2, wz - 2);
      const water = hf.waterAt(wx, wz);
      const f = clamp(1 + (g - nw) * 0.09, 0.55, 1.45);
      let c: RGB;
      if (water !== undefined && water >= g) {
        const dep = clamp((water - g + 1) / 8, 0, 1);
        c = [52 - 20 * dep, 104 - 30 * dep, 176 - 36 * dep];
      } else {
        const hh = clamp((g - 63) / 70, 0, 1);
        c = hf.canopyAt(wx, wz) > 2 ? [58, 112, 62] : [92 + 80 * hh, 142 + 30 * hh - 40 * hh * hh, 78 + 90 * hh];
        c = [c[0] * f, c[1] * f, c[2] * f];
      }
      cv.blend(x, y, [clamp(c[0], 0, 255), clamp(c[1], 0, 255), clamp(c[2], 0, 255)], 1);
    }
  }
  if (layers.has("grid")) {
    for (let g = Math.ceil(win.minX / 50) * 50; g < win.maxX; g += 50) cv.stroke([toPx([g, win.minZ]), toPx([g, win.maxZ])], 1, [0, 0, 0], 0.18);
    for (let g = Math.ceil(win.minZ / 50) * 50; g < win.maxZ; g += 50) cv.stroke([toPx([win.minX, g]), toPx([win.maxX, g])], 1, [0, 0, 0], 0.18);
  }
  if (layers.has("districts")) {
    for (const d of plan.districts) cv.fill(px(d.poly as V2[]), DISTRICT_TINT[d.role] ?? [200, 200, 200], hf ? 0.14 : 0.3);
    for (const d of plan.districts) cv.stroke(px(d.poly as V2[]), 1, DISTRICT_TINT[d.role] ?? [200, 200, 200], 0.5, true);
  }
  const bearing = (poly: readonly V2[]) => { let best = 0, ang = 0; for (let i = 0; i < poly.length; i++) { const d = sub(poly[(i + 1) % poly.length]!, poly[i]!), l = len(d); if (l > best) { best = l; ang = Math.atan2(d[1], d[0]); } } return ang; };

  for (const el of plan.elements) {
    if (el.type === "grove" && layers.has("groves")) {
      const poly = px(el.poly as V2[]);
      cv.fill(poly, [38, 92, 46], 0.4);
      const box = boundsOf(el.poly as V2[]);
      const step = Math.max(2.4, 5.5 - el.density * 4.5);
      let k = 0;
      for (let x = box.minX; x < box.maxX; x += step) for (let z = box.minZ; z < box.maxZ; z += step) {
        const jx = x + (hash01(k * 3 + 1) - 0.5) * step, jz = z + (hash01(k * 3 + 2) - 0.5) * step;
        k++;
        if (!pointIn([jx, jz], el.poly as V2[])) continue;
        const [a, b] = toPx([jx, jz]);
        cv.disc(a, b, Math.max(1.1, scale * 1.4), [28 + hash01(k) * 20, 82 + hash01(k + 5) * 30, 40], 0.9);
      }
    }
  }
  for (const el of plan.elements) {
    if (el.type === "field" && layers.has("fields")) {
      const c = CROP_COLOR[el.crop] ?? [200, 200, 100], a = (el.angle * Math.PI) / 180, nx = -Math.sin(a), nz = Math.cos(a);
      const poly = px(el.poly as V2[]);
      cv.fill(poly, c, 0.92, (x, y) => (Math.floor(((x / scale) * nx + (y / scale) * nz) / (el.crop === "orchard" ? 5 : 2.4)) & 1) ? 0.84 : 1.04);
      cv.stroke(poly, el.hedge ? 1.6 : 0.8, el.hedge ? [40, 90, 40] : [90, 80, 50], el.fence || el.hedge ? 0.9 : 0.4, true);
      void bearing;
    } else if (el.type === "park" && layers.has("parks")) {
      const col: RGB = el.style === "formal" ? [128, 196, 120] : el.style === "orchard" ? [96, 156, 84] : el.style === "cemetery" ? [134, 150, 130] : el.style === "garden" ? [168, 206, 120] : [74, 140, 76];
      cv.fill(px(el.poly as V2[]), col, 0.95);
      cv.stroke(px(el.poly as V2[]), 1, [50, 100, 50], 0.7, true);
    } else if (el.type === "terrace" && layers.has("terraces")) {
      cv.fill(px(el.poly as V2[]), [186, 168, 140], 0.55);
      cv.stroke(px(el.poly as V2[]), 1, [110, 96, 76], 0.8, true);
    } else if (el.type === "plaza" && layers.has("plazas")) {
      const dock = el.surface === "dock";
      cv.fill(px(el.poly as V2[]), dock ? [150, 112, 70] : [222, 214, 196], 1);
      cv.stroke(px(el.poly as V2[]), 1, dock ? [90, 62, 36] : [150, 142, 124], 0.9, true);
    }
  }
  if (layers.has("roads")) {
    const roads = plan.elements.flatMap(e => e.type === "road" ? [e] : []).sort((a, b) => a.width - b.width);
    for (const r of roads) cv.stroke(px(r.path as V2[]), r.width * scale + 2, [70, 60, 50], 0.55, r.closed);
    for (const r of roads) cv.stroke(px(r.path as V2[]), r.width * scale, ROAD_COLOR[r.kind] ?? [180, 170, 150], 1, r.closed);
  }
  if (layers.has("walls")) {
    for (const el of plan.elements) {
      if (el.type !== "wall") continue;
      const col: RGB = el.kind === "stone" ? [92, 92, 100] : el.kind === "palisade" ? [112, 76, 44] : el.kind === "hedge" ? [38, 96, 44] : el.kind === "rampart" ? [120, 100, 70] : [120, 110, 100];
      const path = new Path(el.path as V2[], el.closed);
      cv.stroke(px(el.path as V2[]), Math.max(1.4, el.thickness * scale), col, 1, el.closed);
      if (el.towers) {
        for (let s = el.towers.spacing / 2; s < path.length; s += el.towers.spacing) { const [a, b] = toPx(path.at(s).point); cv.disc(a, b, el.towers.radius * scale, [70, 70, 80], 1); }
      }
      for (const g of el.gates) {
        const at = path.at(g.at * path.length), [a, b] = toPx(at.point);
        cv.disc(a, b, Math.max(2, g.width * scale * 0.55), [226, 210, 150], 1);
      }
    }
  }
  if (layers.has("buildings")) {
    for (const el of plan.elements) {
      if (el.type !== "building") continue;
      const b = el as BuildingEl, poly = px(b.poly as V2[]);
      const h = hash01(strHash(b.id) + plan.seed);
      const roof: RGB = b.spec.role === "ruin" ? [130, 124, 112] : [150 + h * 70, 80 + h * 40, 60 + h * 30];
      cv.fill(poly, [48, 42, 40], 1);
      cv.fill(inset(poly, Math.min(1, scale * 0.5)), roof, 1);
      const c = polygonCentroid(poly), ang = bearing(poly), ext = Math.sqrt(Math.max(1, polygonArea(poly))) * 0.42;
      cv.stroke([[c[0] - Math.cos(ang) * ext, c[1] - Math.sin(ang) * ext], [c[0] + Math.cos(ang) * ext, c[1] + Math.sin(ang) * ext]], 1, [roof[0] * 0.6, roof[1] * 0.6, roof[2] * 0.6], 0.95);
      const door = toPx(doorPoint(b.at as V2, b.yaw, b.poly as V2[]));
      cv.disc(door[0], door[1], Math.max(0.8, scale * 0.55), [250, 244, 220], 1);
    }
  }
  if (layers.has("monuments")) {
    for (const el of plan.elements) {
      if (el.type !== "monument") continue;
      const poly = px(el.poly as V2[]);
      cv.fill(poly, [60, 44, 10], 1);
      cv.fill(inset(poly, scale * 0.8), MONUMENT_GOLD, 1);
      cv.stroke(poly, 1.2, [255, 240, 150], 1, true);
    }
  }
  if (layers.has("gates")) {
    for (const g of plan.gates) {
      const [a, b] = toPx(g.at), r = Math.max(3, scale * 2.2), th = (g.bearing - 90) * Math.PI / 180;
      cv.disc(a, b, r, [210, 40, 40], 1);
      cv.stroke([[a, b], [a + Math.cos(th) * r * 3, b + Math.sin(th) * r * 3]], 1.5, [210, 40, 40], 1);
    }
    cv.stroke(circle(toPx(plan.center), plan.radius * scale), 1, [255, 255, 255], 0.5, true);
  }
  return encodePng(W, H, cv.px);
}

function circle(c: V2, r: number): V2[] { return Array.from({ length: 96 }, (_, i) => [c[0] + Math.cos(i * Math.PI / 48) * r, c[1] + Math.sin(i * Math.PI / 48) * r] as V2); }
function pointIn(p: V2, poly: readonly V2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!, b = poly[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
function inset(poly: readonly V2[], d: number): V2[] {
  const c = polygonCentroid(poly);
  return poly.map(p => { const v = sub(p, c), l = len(v); return l < 1e-6 ? p : [p[0] - v[0] / l * Math.min(d, l * 0.4), p[1] - v[1] / l * Math.min(d, l * 0.4)] as V2; });
}

const pathLength = (pts: readonly V2[], closed: boolean) => new Path(pts, closed).length;

/** Compact text description of a plan for prompts (<= 1500 chars). */
export function summarizePlan(plan: MasterPlan): string {
  const counts: Record<string, number> = {}, roles = new Map<string, number>(), crops = new Map<string, number>(), monuments: string[] = [];
  const road: Record<string, number> = {};
  let walls = 0;
  for (const e of plan.elements) {
    counts[e.type] = (counts[e.type] ?? 0) + 1;
    if (e.type === "building") roles.set(e.spec.role, (roles.get(e.spec.role) ?? 0) + 1);
    else if (e.type === "field") crops.set(e.crop, (crops.get(e.crop) ?? 0) + 1);
    else if (e.type === "monument") monuments.push(`${e.kind}@${Math.round(e.at[0] - plan.center[0])},${Math.round(e.at[1] - plan.center[1])}`);
    else if (e.type === "road") road[e.kind] = (road[e.kind] ?? 0) + pathLength(e.path as V2[], e.closed);
    else if (e.type === "wall") walls += pathLength(e.path as V2[], e.closed);
  }
  const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} ${v}`).join(", ");
  const lines = [
    `${plan.name} [${plan.archetype}, kit ${plan.kit}, r=${plan.radius}, rev ${plan.revision}]`,
    plan.concept.length > 330 ? `${plan.concept.slice(0, 327)}...` : plan.concept,
    `Elements: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}.`,
    `Buildings: ${top(roles, 8)}.`,
    monuments.length ? `Monuments (offset from centre): ${monuments.slice(0, 8).join("; ")}.` : "No monuments.",
    `Roads (blocks): ${Object.entries(road).map(([k, v]) => `${k} ${Math.round(v)}`).join(", ") || "none"}. Walls ${Math.round(walls)} blocks.`,
    crops.size ? `Fields: ${top(crops, 5)}.` : "",
    `Districts: ${plan.districts.map(d => `${d.name} (${d.role}, ${d.kit})`).slice(0, 10).join("; ")}.`,
    plan.gates.length ? `Gates: ${plan.gates.slice(0, 8).map(g => `${g.kind} ${Math.round(g.bearing)}°`).join(", ")}.` : ""
  ].filter(Boolean);
  let text = lines.join("\n");
  if (text.length > 1500) text = `${text.slice(0, 1497)}...`;
  return text;
}
