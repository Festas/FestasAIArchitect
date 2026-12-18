import { type V2, add, dist, fromAngle, lerp2, mul, norm, perp, sub } from "../geo.js";
import { clamp } from "../noise.js";
import type { Rng } from "../rng.js";
import type { GroveEl } from "../plan.js";
import { kitOf } from "../materials.js";
import type { ArchetypeInput, Knobs } from "./index.js";
import { Builder, OCC, TAU, routePath, sanitizeText, type MonumentSpecIn } from "./toolkit.js";
import { chronicleLines } from "./names.js";

export interface KnobDef { name: string; min: number; max: number; default: number; about: string }

/** Read the clamped knob values; missing or invalid entries fall back to their defaults. */
export function knobValues(knobs: Knobs | undefined, defs: readonly KnobDef[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of defs) {
    const raw = knobs?.[d.name];
    const v = typeof raw === "number" ? raw : typeof raw === "boolean" ? (raw ? 1 : 0) : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
    out[d.name] = Number.isFinite(v) ? clamp(v, d.min, d.max) : d.default;
  }
  return out;
}

const SPECIES = new Set(["oak", "birch", "spruce", "dark_oak", "cherry", "acacia", "jungle", "mangrove", "pale_oak", "azalea"]);
export function speciesOf(kitId: string): GroveEl["species"] {
  const list = kitOf(kitId).trees.filter(t => SPECIES.has(t)).slice(0, 4);
  return (list.length ? list : ["oak", "birch"]) as GroveEl["species"];
}

/** Kits that mix well with a main kit, for districts of a different character. */
const COMPANION: Record<string, string[]> = {
  timber_town: ["gothic_stone", "harbor_brick", "nordic"],
  gothic_stone: ["timber_town", "royal_marble", "harbor_brick"],
  nordic: ["timber_town", "gothic_stone"],
  sunlit_sandstone: ["terracotta_mesa", "royal_marble"],
  terracotta_mesa: ["sunlit_sandstone"],
  sakura_shrine: ["bamboo_grove", "pale_elven"],
  jungle_ruin: ["bamboo_grove", "terracotta_mesa"],
  deep_dwarven: ["dark_fortress", "gothic_stone"],
  harbor_brick: ["timber_town", "gothic_stone"],
  steam_copper: ["harbor_brick", "gothic_stone"],
  pale_elven: ["sakura_shrine", "royal_marble"],
  dark_fortress: ["gothic_stone", "deep_dwarven"],
  bamboo_grove: ["sakura_shrine", "jungle_ruin"],
  prismarine_deep: ["harbor_brick", "royal_marble"],
  royal_marble: ["gothic_stone", "sunlit_sandstone"]
};
export function companionKit(main: string, rng: Rng): string {
  const list = COMPANION[main] ?? [main];
  return rng.chance(0.3) ? main : rng.pick(list);
}

/** Pleasant, level, dry spot near `around` for the heart of a settlement. */
export function findHeart(b: Builder, around: V2, maxShift: number, flat = 14): V2 {
  let best = around, bestScore = -Infinity;
  for (let x = -maxShift; x <= maxShift; x += 4) for (let z = -maxShift; z <= maxShift; z += 4) {
    const p: V2 = [around[0] + x, around[1] + z];
    const d = Math.hypot(x, z);
    if (d > maxShift) continue;
    const score = -b.T.wetShare(p, flat) * 8 - b.T.rough(p, flat) * 4.5 - d / Math.max(1, maxShift) * 0.35 - (b.inside(p, flat + 4) ? 0 : 2);
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best;
}

/** Pull a point towards `toward` until it is on dry ground. */
export function dryPoint(b: Builder, p: V2, toward: V2): V2 {
  let q = p;
  for (let i = 0; i < 40 && (b.T.wet(q[0], q[1]) || b.T.slope(q[0], q[1]) > 1.2); i++) q = lerp2(q, toward, 0.05);
  return q;
}

export interface TraceOpts {
  kind: "avenue" | "street" | "lane" | "trail" | "ring" | "processional" | "causeway";
  width: number;
  wander?: number;
  slope?: number;
  wet?: number;
  district?: string;
  priority?: number;
  lamps?: "none" | "sparse" | "regular";
  curb?: boolean;
  avoidBuildings?: boolean;
  step?: number;
  /** Straight spline through the given points instead of searching a route. */
  direct?: boolean;
}

/** Route a road between two points over the terrain (around water and steep ground) and add it to the plan. */
export function trace(b: Builder, a: V2, c: V2, o: TraceOpts, via: V2[] = []): number {
  const stops = [a, ...via, c];
  let pts: V2[] = [];
  for (let i = 0; i + 1 < stops.length; i++) {
    const seg = o.direct ? [stops[i]!, stops[i + 1]!] : routePath(b.T, stops[i]!, stops[i + 1]!, {
      step: o.step ?? (dist(stops[i]!, stops[i + 1]!) > 120 ? 6 : 4), wander: o.wander ?? 0.5, slope: o.slope ?? 4, wet: o.wet ?? 40, seed: b.input.seed + i * 17,
      avoid: o.avoidBuildings === false ? undefined : (x, z) => (b.occ.at(x, z) & (OCC.BUILDING | OCC.SOLID)) ? 40 : 0
    });
    pts = i === 0 ? seg : [...pts, ...seg.slice(1)];
  }
  return b.road({ kind: o.kind, pts, width: o.width, district: o.district, priority: o.priority, lamps: o.lamps, curb: o.curb, spline: o.direct ?? false, spacing: 5 });
}

/** Points along a gentle arc from a to c bulging sideways (a street that is not ruler-straight). */
export function arcPoints(a: V2, c: V2, bulge: number, n = 7): V2[] {
  const d = sub(c, a), nrm = perp(norm(d));
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    return add(lerp2(a, c, t), mul(nrm, Math.sin(Math.PI * t) * bulge));
  });
}

export function circlePoly(c: V2, r: number, n = 24, phase = 0): V2[] {
  return Array.from({ length: n }, (_, i) => add(c, fromAngle(phase + i * TAU / n, r)));
}

/** Concept text: our own composed sentences plus the caller's brief when it carries information. */
export function composeConcept(b: Builder, generated: string): string {
  const brief = (b.input.concept ?? "").trim();
  if (brief.length < 16) return sanitizeText(generated, 600, b.name);
  const own = generated.split(/(?<=[.!?])\s+/).slice(0, 2).join(" ");
  return sanitizeText(`${brief.length > 330 ? brief.slice(0, 330) : brief} ${own}`, 600, b.name);
}

export function addChronicle(b: Builder, extras: Record<string, string> = {}, extraLines: string[] = []) {
  const lines = chronicleLines(b.archetype, b.namer, b.rng.fork("lore"), b.name, extras);
  for (const l of [...lines, ...extraLines]) b.note(l);
}

/** Place a monument when the designer offers the kind and the footprint is free; returns its element index or -1. */
export function tryMonument(b: Builder, spec: MonumentSpecIn): number {
  if (!b.canMonument(spec.kind) || !b.room()) return -1;
  try { return b.monument(spec); } catch { return -1; }
}

/** Length of a polyline. */
export const polyLen = (pts: readonly V2[]) => { let s = 0; for (let i = 1; i < pts.length; i++) s += dist(pts[i - 1]!, pts[i]!); return s; };

/** Evenly pick `n` stations along a polyline (fractions with jitter). */
export function stations(pts: readonly V2[], n: number, rng: Rng, jitter = 0.35): { p: V2; t: V2; s: number }[] {
  const total = polyLen(pts), out: { p: V2; t: V2; s: number }[] = [];
  for (let k = 0; k < n; k++) {
    const target = total * (k + 0.5 + rng.range(-jitter, jitter)) / n;
    let acc = 0;
    for (let i = 1; i < pts.length; i++) {
      const l = dist(pts[i - 1]!, pts[i]!);
      if (acc + l >= target) {
        const u = (target - acc) / Math.max(l, 1e-6);
        out.push({ p: lerp2(pts[i - 1]!, pts[i]!, u), t: norm(sub(pts[i]!, pts[i - 1]!)), s: target });
        break;
      }
      acc += l;
    }
  }
  return out;
}

export const saltOf = (input: ArchetypeInput): number => {
  const s = input.knobs?._salt;
  return typeof s === "number" && Number.isFinite(s) ? Math.floor(s) : 0;
};

export interface TerrainSense {
  /** Share of dry, gentle columns (slope < 0.25). */
  flat: number;
  wet: number;
  steep: number;
  slope: number;
  /** Height range over the disc divided by its radius. */
  relief: number;
  /** Height of the centre above the mean of the rim, in blocks. */
  crest: number;
  /** Share of known columns. */
  known: number;
  /** Number of wet/dry transitions along the rim (shorelines, rivers). */
  rimSwitches: number;
  canopy: number;
  min: number;
  max: number;
}

/** Quick read of a disc of terrain, shared by the archetypes' suitability functions and the site scorer. */
export function terrainSense(hf: import("../terrain.js").Heightfield, center: V2, radius: number): TerrainSense {
  const step = Math.max(4, Math.round(radius / 20));
  let n = 0, flat = 0, wet = 0, steep = 0, slope = 0, lo = Infinity, hi = -Infinity, known = 0, total = 0, canopy = 0;
  for (let x = -radius; x <= radius; x += step) for (let z = -radius; z <= radius; z += step) {
    if (x * x + z * z > radius * radius) continue;
    total++;
    const px = center[0] + x, pz = center[1] + z;
    if (!hf.isKnown(px, pz)) continue;
    known++; n++;
    const w = hf.wetAt(px, pz), s = hf.slope(px, pz), g = hf.groundAt(px, pz);
    if (w) wet++; else if (s < 0.25) flat++;
    if (s > 0.8) steep++;
    if (hf.canopyAt(px, pz) > 2) canopy++;
    slope += s; lo = Math.min(lo, g); hi = Math.max(hi, g);
  }
  const rim: number[] = [], wetRim: boolean[] = [];
  for (let i = 0; i < 48; i++) {
    const a = i * TAU / 48, px = center[0] + Math.cos(a) * radius * 0.92, pz = center[1] + Math.sin(a) * radius * 0.92;
    rim.push(hf.groundAt(px, pz)); wetRim.push(hf.wetAt(px, pz));
  }
  let switches = 0;
  for (let i = 0; i < 48; i++) if (wetRim[i] !== wetRim[(i + 1) % 48]) switches++;
  const rimMean = rim.reduce((s, v) => s + v, 0) / rim.length;
  const m = Math.max(1, n);
  return {
    flat: flat / m, wet: wet / m, steep: steep / m, slope: slope / m, relief: n ? (hi - lo) / radius : 0, crest: hf.groundAt(center[0], center[1]) - rimMean,
    known: known / Math.max(1, total), rimSwitches: switches, canopy: canopy / m, min: n ? lo : 0, max: n ? hi : 0
  };
}
