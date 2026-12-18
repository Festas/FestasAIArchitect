import { type StyleKit } from "../materials.js";
import { Rng, hash } from "../rng.js";
import { type BuildingSpec, BuildingSpecSchema, type Shape, type Volume } from "./schema.js";
import { buildingSignature, shapePolygon } from "./geometry.js";
import { type KitStyle, styleOf } from "./kits.js";
import { RUIN_BASES, type RoleDef, roleOf } from "./roles.js";
import type { FeatureName, MassKind, RoofName, VolumeDraft, W, YardName } from "./genome.js";

export interface DesignInput {
  role: string;
  kit: StyleKit;
  seed: number;
  /** Plot the building must fit into (blocks); the design stays inside it. */
  width?: number;
  depth?: number;
  height?: "low" | "mid" | "tall";
  /** 0..1, richer buildings are bigger, taller and carry more features. */
  wealth?: number;
  /** 0..1, more volumes and features. */
  complexity?: number;
  /** Signatures of recent buildings; the designer avoids repeating them. */
  avoid?: readonly string[];
}

type Tag = "main" | "wing" | "tower" | "lean" | "drum" | "upper";
type Lean = "front" | "back" | "left" | "right";
interface Mass {
  id: string;
  tag: Tag;
  shape: Shape;
  at: [number, number];
  yaw?: number;
  floors: number;
  elevation?: number;
  ridge?: "long" | "short";
  lean?: Lean;
  accent?: boolean;
  flat?: boolean;
}
interface Ctx {
  rng: Rng;
  BW: number;
  BD: number;
  F: number;
  fh: number;
  K: KitStyle;
}

const rect = (w: number, d: number): Shape => ({ kind: "rect", w, d });
/** Nearest size of the given parity (all rectangles of a building share parity so their edges sit on one block lattice). */
const par = (n: number, p: number) => Math.round(n) % 2 === p ? Math.round(n) : Math.round(n) - 1 >= 5 ? Math.round(n) - 1 : Math.round(n) + 1;
const pickW = <T,>(rng: Rng, list: W<T>): T => rng.weighted(list, e => e[1])[0];
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const RADIAL = new Set<RoofName>(["cone", "spire", "dome", "onion"]);
const RECT_ONLY = new Set<RoofName>(["gable", "half_hip", "gambrel", "barrel", "shed"]);

function ngon(rng: Rng, r: number, n?: number): Shape { return { kind: "ngon", r: clamp(Math.round(r), 2, 32), n: n ?? rng.pick([6, 8, 8, 8, 10, 12]) }; }

function tower(c: Ctx, id: string, at: [number, number], size: number, floors: number, px: number, pz: number): Mass {
  const asNgon = pickW(c.rng, c.K.towerShapes) === "ngon";
  const up = (n: number, p: number) => n % 2 === p ? n : n + 1;
  const shape = asNgon ? ngon(c.rng, size / 2, c.rng.pick([8, 8, 6, 10])) : rect(up(size, px), up(size, pz));
  return { id, tag: "tower", shape, at, floors };
}

function layout(kind: MassKind, c: Ctx): Mass[] {
  const { rng, BW, BD, F, fh } = c;
  const px = BW % 2, pz = BD % 2, sx = rng.sign(), sz = rng.chance(0.5) ? 1 : -1;
  const less = (n: number) => Math.max(1, F - n);
  const main = (w: number, d: number, at: [number, number] = [0, 0], extra: Partial<Mass> = {}): Mass => ({ id: "main", tag: "main", shape: rect(w, d), at, floors: F, ...extra });
  switch (kind) {
    case "ell": case "tee": case "back_wing": {
      const d1 = par(Math.max(5, Math.min(BD - 3, BD * rng.range(0.58, 0.72))), pz), d2 = par(Math.max(4, BD - d1), pz);
      const w2 = kind === "back_wing" ? par(BW - 2 * rng.int(1, 3), px) : par(BW * rng.range(0.34, 0.5), px);
      const back = kind === "back_wing" ? -1 : sz;
      const off = kind === "tee" ? 0 : kind === "back_wing" ? (rng.chance(0.5) ? 0 : sx * (BW - w2) / 2) : sx * (BW - w2) / 2;
      return [main(BW, d1), { id: "wing", tag: "wing", shape: rect(w2, d2), at: [off, back * (d1 + d2) / 2], floors: kind === "back_wing" ? less(1) : rng.chance(0.6) ? F : less(1), accent: rng.chance(0.2) }];
    }
    case "courtyard": {
      const d1 = par(Math.max(5, BD * 0.4), pz), d2 = par(Math.max(4, BD - d1), pz), w2 = par(Math.max(4, BW * 0.3), px);
      return [main(BW, d1), ...[-1, 1].map((s): Mass => ({ id: s < 0 ? "wing" : "wing2", tag: "wing", shape: rect(w2, d2), at: [s * (BW - w2) / 2, -(d1 + d2) / 2], floors: rng.chance(0.5) ? F : less(1) }))];
    }
    case "lean_to": {
      if (rng.chance(0.35)) {
        const d2 = par(3, pz);
        return [main(BW, BD), { id: "lean", tag: "lean", shape: rect(BW, d2), at: [0, -(BD + d2) / 2], floors: 1, lean: "front" }];
      }
      const w2 = par(3, px);
      return [main(BW, BD), { id: "lean", tag: "lean", shape: rect(w2, par(BD - 2 * rng.int(0, 1), pz)), at: [sx * (BW + w2) / 2, 0], floors: 1, lean: sx < 0 ? "right" : "left" }];
    }
    case "tower_side": case "hall_towers": case "tower_center": {
      const ts = rng.int(4, 6), count = kind === "hall_towers" ? 2 : 1, out: Mass[] = [main(BW, BD)];
      for (let i = 0; i < count; i++) {
        const s = count === 2 ? (i === 0 ? -1 : 1) : sx, id = i === 0 ? "tower" : "tower2", fl = F + rng.int(1, kind === "hall_towers" ? 2 : 3);
        if (kind === "tower_center") out.push(tower(c, id, [0, sz * ((BD + par(ts, pz)) / 2 - 1)], ts, fl, px, pz));
        else {
          const t = tower(c, id, [0, 0], ts, fl, px, pz);
          if (t.shape.kind === "rect") t.at = [s * ((BW + t.shape.w) / 2 - 1), sz * (BD - t.shape.d) / 2];
          else t.at = [s * Math.round(BW / 2), sz * Math.round(BD / 2 - 1)];
          out.push(t);
        }
      }
      return out;
    }
    case "skew": {
      const w2 = rng.int(4, 6), d2 = rng.int(5, 7);
      return [main(BW, BD), { id: "wing", tag: "wing", shape: rect(w2, d2), at: [sx * Math.round(BW / 2), -Math.round(BD / 2) + 1], yaw: sx * rng.int(18, 38), floors: less(1) }];
    }
    case "twin": {
      const d1 = par(Math.max(5, BD * 0.5), pz), d2 = par(Math.max(4, BD - d1), pz);
      return [main(BW, d1, [0, 0], { floors: F }), { id: "wing", tag: "wing", shape: rect(BW, d2), at: [0, -(d1 + d2) / 2], floors: F + 1 }];
    }
    case "cluster": {
      const base = layout("ell", c), w = base[1]!, side = Math.sign(w.at[0]) || 1;
      const w2 = par(3, px);
      return [...base, { id: "lean", tag: "lean", shape: rect(w2, par(BD * 0.5, pz)), at: [-side * (BW + w2) / 2, (par(BD * 0.5, pz) - BD) / 2 + 0], floors: 1, lean: side < 0 ? "left" : "right" }];
    }
    case "stepped": {
      const out: Mass[] = [main(BW, BD, [0, 0], { flat: true })];
      let w = BW, d = BD, elev = F * fh, tier = 0;
      while (tier < (BW >= 11 && BD >= 9 ? 2 : 1)) {
        w = par(w - 4, px); d = par(d - 4, pz);
        if (w < 3 || d < 3) break;
        const fl = rng.int(1, 2);
        out.push({ id: tier ? "upper2" : "upper", tag: "upper", shape: rect(w, d), at: [0, 0], floors: fl, elevation: elev, flat: tier > 0 || rng.chance(0.4) });
        elev += fl * fh; tier++;
      }
      return out;
    }
    case "centre_dome": {
      const r = Math.max(2, Math.floor(Math.min(BW, BD) / 2) - 1);
      return [main(BW, BD, [0, 0], { flat: true }), { id: "drum", tag: "drum", shape: ngon(rng, r, rng.pick([8, 8, 10, 12])), at: [0, 0], floors: rng.int(1, 2), elevation: F * fh }];
    }
    case "round": {
      const r = Math.max(3, Math.round(Math.min(BW, BD) / 2) - (rng.chance(0.4) ? 1 : 0)), out: Mass[] = [{ id: "main", tag: "main", shape: ngon(rng, r), at: [0, 0], floors: F }];
      if (BD >= r * 2 + 3 && rng.chance(0.7)) out.push({ id: "wing", tag: "wing", shape: rect(par(rng.int(4, 6), px), par(4, pz)), at: [0, -r - 1], floors: less(1) });
      return out;
    }
    case "nave": {
      const mw = Math.max(5, par(BW * 0.55, px)), ts = par(Math.max(4, mw * 0.7), px), out: Mass[] = [main(mw, BD, [0, 0], { floors: F })];
      out.push(tower(c, "tower", [0, 0], ts, F + rng.int(1, 3), px, pz));
      const t = out[1]!;
      t.at = [0, t.shape.kind === "rect" ? (BD - t.shape.d) / 2 + 1 : Math.round(BD / 2)];
      if (rng.chance(0.6)) out.push({ id: "apse", tag: "wing", shape: ngon(rng, mw / 2, rng.pick([6, 8])), at: [0, -Math.round(BD / 2)], floors: F });
      if (BW > mw + 4 && rng.chance(0.55)) out.push({ id: "wing", tag: "wing", shape: rect(par(BW, px), par(5, pz)), at: [0, -1], floors: F, ridge: "short" });
      return out;
    }
    case "apse": {
      const r = Math.round(BW / 2);
      return [main(BW, BD), { id: "wing", tag: "wing", shape: ngon(rng, r, 8), at: [0, -Math.round(BD / 2)], floors: F }];
    }
    case "pagoda": {
      const s = par(Math.min(BW, BD), BW % 2);
      return [{ id: "main", tag: "main", shape: rect(s, par(s, BD % 2)), at: [0, 0], floors: Math.max(2, F) }];
    }
    case "mill": {
      const r = clamp(Math.round(Math.min(BW, BD) / 2), 3, 5), out: Mass[] = [{ id: "main", tag: "main", shape: ngon(rng, r, 8), at: [0, 0], floors: F }];
      if (BW >= r * 2 + 4 && rng.chance(0.7)) out.push({ id: "lean", tag: "lean", shape: rect(par(4, px), par(5, pz)), at: [sx * (r + 1), 1], floors: 1, lean: sx < 0 ? "right" : "left" });
      return out;
    }
    case "gatehouse": {
      const ts = par(5, px), bw = par(Math.max(3, BW - 2 * (ts - 1)), px), out: Mass[] = [main(bw, BD, [0, 0], { floors: F })];
      for (const s of [-1, 1]) out.push({ id: s < 0 ? "tower" : "tower2", tag: "tower", shape: rect(ts, BD), at: [s * (bw + ts) / 2, 0], floors: F + 1 });
      return out;
    }
    case "tower": {
      const t = tower(c, "main", [0, 0], clamp(Math.min(BW, BD), 4, 8), F, px, pz);
      return [{ ...t, tag: "main" }];
    }
    case "row": {
      const n = rng.int(2, 4), p = rng.int(0, 1), pool = p ? [5, 7] : [4, 6], ws: number[] = [];
      let total = 0;
      for (let i = 0; i < n; i++) { const w = rng.pick(pool); if (total + w > BW && ws.length >= 2) break; ws.push(w); total += w; }
      const d = par(BD, BD % 2);
      let x = -total / 2;
      return ws.map((w, i): Mass => {
        const m: Mass = { id: `r${i + 1}`, tag: i === 0 ? "main" : "wing", shape: rect(w, rng.chance(0.3) ? Math.max(3, d - 2) : d), at: [0, 0], floors: clamp(F + rng.int(-1, 1), 1, 6), ridge: "short", accent: rng.chance(0.25) };
        const dd = (m.shape as { d: number }).d;
        m.at = [x + w / 2 - (p ? 0.5 : 0), (d - dd) / 2];
        x += w;
        return m;
      });
    }
    default: return [main(BW, BD)];
  }
}

const FLAT_ROOFS = new Set<RoofName>(["flat", "crenellated"]);

function roofFor(c: Ctx, def: RoleDef, m: Mass, civic: boolean): RoofName {
  const { rng, K } = c, rect_ = m.shape.kind === "rect";
  let r: RoofName;
  if (m.flat) r = rng.chance(0.3) && K.civicRoofs.some(e => e[0] === "crenellated") ? "crenellated" : "flat";
  else if (m.tag === "lean") r = "shed";
  else if (m.tag === "drum") r = pickW(rng, [["dome", 3], ["onion", 1.5], ["cone", 1]] as W<RoofName>);
  else if (m.tag === "tower") r = pickW(rng, K.towerRoofs);
  else r = pickW(rng, def.roofs ?? (civic ? K.civicRoofs : K.roofs));
  if (!rect_ && RECT_ONLY.has(r)) r = pickW(rng, K.towerRoofs.filter(e => !RECT_ONLY.has(e[0])).length ? K.towerRoofs.filter(e => !RECT_ONLY.has(e[0])) : [["cone", 1]] as W<RoofName>);
  if (r === "pagoda" && m.tag === "lean") r = "shed";
  return r;
}

function makeVolumes(c: Ctx, def: RoleDef, masses: Mass[], pagoda: boolean): VolumeDraft[] {
  const { rng, K } = c, civic = !!def.civic;
  const walls = pickW(rng, def.walls ?? (civic ? K.civicWalls : K.walls));
  const windows = pickW(rng, def.windows ?? (civic ? K.civicWindows : K.windows));
  const doorStyle = pickW(rng, def.doors ?? K.doors);
  const plinth = rng.int(K.plinth[0], K.plinth[1]);
  const mainRoof = roofFor(c, def, masses[0]!, civic);
  const front = masses.reduce((b, m) => (m.tag === "main" || m.tag === "wing" || m.tag === "tower") && frontEdge(m) > frontEdge(b) + 0.01 ? m : b, masses[0]!);
  const ridgeShort = rng.chance(K.gableFront);
  return masses.map((m, i): VolumeDraft => {
    let type = i === 0 || (m.tag === "wing" && rng.chance(0.75)) ? mainRoof : roofFor(c, def, m, civic);
    if (m.shape.kind !== "rect" && RECT_ONLY.has(type)) type = roofFor(c, def, m, civic);
    if (pagoda) type = "pagoda";
    if (m.flat) type = type === "crenellated" ? "crenellated" : "flat";
    const flat = FLAT_ROOFS.has(type);
    const pitch = flat ? "flat" : RADIAL.has(type) || type === "pagoda" ? pickW(rng, [["mid", 3], ["steep", 2]] as W<"mid" | "steep">) : pickW(rng, K.pitch.filter(e => e[0] !== "flat").length ? K.pitch.filter(e => e[0] !== "flat") : [["low", 1]] as typeof K.pitch);
    const ov = pagoda ? 2 : flat ? 0 : pickW(rng, K.overhang);
    const hasDoor = m === front;
    const w = m.tag === "tower" || m.tag === "drum" || m.tag === "upper" || m.tag === "lean" ? (m.tag === "lean" ? walls : pickW(rng, K.walls)) : rng.chance(0.78) || i === 0 ? walls : pickW(rng, def.walls ?? K.walls);
    return {
      id: m.id, shape: m.shape, at: m.at, yaw: m.yaw ?? 0, floors: clamp(m.floors, 1, 8), floorHeight: c.fh, plinth, elevation: m.elevation ?? 0,
      roof: { type, pitch, overhang: ov, ridge: i === 0 && ridgeShort || m.ridge === "short" ? "short" : "long", trim: true, ...(m.lean ? { lean: m.lean } : {}) },
      walls: m.accent ? "plain" : w, windows: m.tag === "lean" ? "none" : windows, rhythm: pickW(rng, [[3, 1], [4, 3], [5, 2]] as W<number>),
      ...(hasDoor ? { door: { side: "front", style: m.tag === "wing" || m.tag === "main" || m.tag === "tower" ? doorStyle : "single" } } : {}),
      jetty: !m.elevation && m.tag !== "lean" && m.floors >= 2 && w === "timber_frame" && rng.chance(K.jetty), accent: !!m.accent, vaulted: !!def.vaulted && (i === 0 || m.tag === "wing")
    } as VolumeDraft;
  });
}

const frontEdge = (m: Mass) => m.at[1] + (m.shape.kind === "rect" ? m.shape.d / 2 : m.shape.kind === "ngon" ? m.shape.r : 0) - (m.elevation ? 99 : 0);

const SIDE_FRONT = new Set<FeatureName>(["porch", "awning", "colonnade", "sign", "banner", "arch", "torii", "balcony", "flower_boxes", "lantern_post"]);
const ROOF_CHIMNEY = new Set<RoofName>(["gable", "hip", "half_hip", "gambrel", "shed", "flat", "mansard", "crenellated", "stepped"]);
const ROOF_DORMER = new Set<RoofName>(["gable", "hip", "half_hip", "gambrel", "mansard"]);
const MAX_PER: Partial<Record<FeatureName, number>> = { chimney: 3, dormer: 2, crates: 2, hay: 2, flower_boxes: 1, weathervane: 1, porch: 1, awning: 1, balcony: 2, sign: 1, banner: 2, well: 1, cart: 1, cupola: 1 };

function makeFeatures(c: Ctx, def: RoleDef, vols: Volume[], complexity: number): BuildingSpec["features"] {
  const { rng, K } = c, pool = new Map<FeatureName, number>();
  for (const [f, w] of def.features) pool.set(f, (pool.get(f) ?? 0) + w * 1.5);
  for (const [f, w] of K.features) pool.set(f, (pool.get(f) ?? 0) + w * 0.7);
  const entries = [...pool.entries()], n = clamp(Math.round(rng.range(def.fcount[0], def.fcount[1] + 0.99) * (0.6 + 0.8 * complexity)), 0, 8);
  const body = vols.filter(v => v.elevation === 0 || v.id === "main"), doorVol = vols.find(v => v.door) ?? vols[0]!;
  const tallest = [...vols].sort((a, b) => b.elevation + b.floors * b.floorHeight - a.elevation - a.floors * a.floorHeight)[0]!;
  const towerVol = vols.find(v => v.id.startsWith("tower")) ?? tallest;
  const counts = new Map<FeatureName, number>(), seen = new Set<string>(), out: BuildingSpec["features"] = [];
  for (let i = 0; i < n * 3 && out.length < n; i++) {
    const [type] = rng.weighted(entries, e => e[1]);
    if ((counts.get(type) ?? 0) >= (MAX_PER[type] ?? 1)) continue;
    let vol: Volume = doorVol, side: "front" | "back" | "left" | "right" | undefined;
    let count: number | undefined;
    if (type === "chimney") { const ok = body.filter(v => ROOF_CHIMNEY.has(v.roof.type) && v.shape.kind === "rect"); if (!ok.length) continue; vol = rng.pick(ok); }
    else if (type === "dormer") { const ok = body.filter(v => ROOF_DORMER.has(v.roof.type) && v.shape.kind === "rect" && v.floors >= 1 && (v.shape.w >= 6)); if (!ok.length) continue; vol = rng.pick(ok); side = rng.pick(["front", "back"]); count = clamp(Math.floor(vol.shape.kind === "rect" ? vol.shape.w / 4 : 1), 1, 3); }
    else if (type === "balcony") { const ok = body.filter(v => v.floors >= 2 && v.shape.kind === "rect"); if (!ok.length) continue; vol = rng.pick(ok); side = rng.pick(["front", "left", "right"]); }
    else if (type === "weathervane" || type === "stack") vol = tallest;
    else if (type === "tower_cap" || type === "cupola" || type === "bell" || type === "gargoyles") vol = towerVol;
    else if (type === "buttresses") { vol = body[0]!; side = rng.pick(["left", "right"]); }
    else if (type === "wheel") side = rng.pick(["left", "right"]);
    else if (SIDE_FRONT.has(type)) side = "front";
    else side = rng.pick(["left", "right", "back"]);
    const key = `${type}/${vol.id}/${side ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key); counts.set(type, (counts.get(type) ?? 0) + 1);
    out.push({ type, volume: vol.id, ...(side ? { side } : {}), ...(count ? { count } : {}) });
  }
  return out;
}

function yardFor(c: Ctx, def: RoleDef, tight: boolean): YardName {
  if (tight) return "none";
  const { rng, K } = c, list = def.yards ?? K.yards;
  return rng.weighted(list, e => e[1] * (def.yards ? ((K.yards.find(k => k[0] === e[0])?.[1] ?? 0.4) + 0.4) : 1))[0];
}

function bbox(vols: VolumeDraft[]) {
  let a = Infinity, b = Infinity, x = -Infinity, z = -Infinity;
  for (const v of vols) {
    const t = ((v.yaw ?? 0) * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
    for (const p of shapePolygon(v.shape as Shape)) {
      const px = v.at[0] + cs * p[0] - sn * p[1], pz = v.at[1] + sn * p[0] + cs * p[1];
      a = Math.min(a, px); x = Math.max(x, px); b = Math.min(b, pz); z = Math.max(z, pz);
    }
  }
  return { minX: a, maxX: x, minZ: b, maxZ: z, w: x - a, d: z - b };
}

function sanitize(role: string): string {
  const s = role.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").slice(0, 24);
  return s || "house";
}

function once(input: DesignInput, seed: number, shrink: number, base: string): BuildingSpec | undefined {
  const K = styleOf(input.kit.id), { def: roleDef } = roleOf(base);
  const def: RoleDef = { ...roleDef, ...(roleDef.byKit?.[input.kit.id] ?? {}) } as RoleDef;
  const rng = new Rng(seed), wealth = clamp(input.wealth ?? 0.5, 0, 1), complexity = clamp(input.complexity ?? 0.5, 0, 1);
  const pw = Math.max(3, Math.floor(input.width ?? 64)), pd = Math.max(3, Math.floor(input.depth ?? 64));
  const scale = 0.85 + 0.3 * wealth;
  let BW = Math.round(rng.range(def.w[0], def.w[1] + 0.99) * scale) - shrink, BD = Math.round(rng.range(def.d[0], def.d[1] + 0.99) * scale) - shrink;
  BW = clamp(BW, Math.min(def.min ?? 4, pw), Math.min(pw, 60)); BD = clamp(BD, Math.min(def.min ?? 4, pd), Math.min(pd, 60));
  BW = Math.max(3, BW); BD = Math.max(3, BD);
  if (def.wide && BW < BD) [BW, BD] = [BD, BW];
  let F = rng.int(def.floors[0], def.floors[1]) + K.floors + (wealth > 0.75 && rng.chance(0.4) ? 1 : 0) + (input.height === "tall" ? 1 : input.height === "low" ? -1 : 0);
  if (def.floors[1] === 1) F = Math.min(F, 1 + (input.height === "tall" ? 1 : 0));
  F = clamp(F, 1, 7);
  const fhr = def.fh ?? K.fh, fh = clamp(rng.int(fhr[0], fhr[1]), 3, 8);
  const c: Ctx = { rng, BW, BD, F, fh, K };
  const weights = def.masses.map(([k, w]) => [k, w * (K.masses[k] ?? 1) * (complexity < 0.3 && k !== "single" ? 0.5 : 1)] as const);
  const small = Math.min(BW, BD) < 8;
  const kinds = weights.map(([k, w]) => [k, small && k !== "single" && k !== "lean_to" && k !== "round" && k !== "tower" && k !== "pagoda" && k !== "mill" ? w * 0.4 : w] as const);
  const kind = rng.weighted(kinds, e => e[1])[0];
  const masses = layout(kind, c);
  const volumes = makeVolumes(c, def, masses, kind === "pagoda");
  const bb = bbox(volumes);
  if (bb.w > pw + 1e-6 || bb.d > pd + 1e-6) return undefined;
  const dx = -Math.round((bb.minX + bb.maxX) / 2), dz = -Math.round((bb.minZ + bb.maxZ) / 2);
  for (const v of volumes) v.at = [v.at[0] + dx, v.at[1] + dz];
  const parsedVolumes = volumes.map(v => ({ ...v, at: [Math.round(v.at[0]), Math.round(v.at[1])] as [number, number] }));
  const palette = rng.chance(0.85) ? { wall: rng.int(0, 15), roof: rng.int(0, 15), ...(rng.chance(0.5) ? { upper: rng.int(0, 15) } : {}), ...(rng.chance(0.4) ? { timber: rng.pick(K.timbers) } : {}) } : undefined;
  const spec = BuildingSpecSchema.safeParse({
    version: 1, role: sanitize(input.role), kit: input.kit.id, seed, volumes: parsedVolumes, features: [], yard: "none", ...(palette ? { palette } : {})
  });
  if (!spec.success) return undefined;
  const s = spec.data;
  s.features = makeFeatures(c, def, s.volumes, complexity);
  s.yard = yardFor(c, def, pw < bb.w + 4 || pd < bb.d + 4);
  return s;
}

/**
 * Invent a building for a role in a style kit: a genome of masses (wings, towers, annexes, round volumes), storeys, roofs, walls, windows,
 * features and yard, derived from the seed so the same input always gives the same building. The result fits the plot and avoids `avoid`.
 */
export function designBuilding(input: DesignInput): BuildingSpec {
  const seed0 = Math.abs(Math.trunc(Number.isFinite(input.seed) ? input.seed : 0)) % 2_147_483_647;
  const avoid = new Set(input.avoid ?? []);
  let base = roleOf(input.role).name, ruin = 0;
  const kitStyle = styleOf(input.kit.id);
  const asRuin = base === "ruin";
  if (asRuin) base = RUIN_BASES[Math.floor(hash(seed0, 5) * RUIN_BASES.length)]!;
  if (asRuin) ruin = 0.5 + hash(seed0, 6) * 0.4;
  else if (kitStyle.ruin > 0 && hash(seed0, 7) < kitStyle.ruin) ruin = 0.25 + hash(seed0, 8) * 0.35;
  let fallback: BuildingSpec | undefined;
  for (let attempt = 0; attempt < 14; attempt++) {
    const seed = (seed0 + attempt * 7919) % 2_147_483_647;
    const spec = once(input, seed, Math.floor(attempt / 3), base);
    if (!spec) continue;
    spec.ruin = ruin;
    spec.seed = seed0;
    if (input.role !== spec.role) spec.role = sanitize(input.role);
    fallback ??= spec;
    if (!avoid.has(buildingSignature(spec)) || attempt >= 10) return spec;
  }
  return fallback ?? simple(input, seed0, ruin);
}

function simple(input: DesignInput, seed: number, ruin: number): BuildingSpec {
  const w = clamp(Math.min(input.width ?? 7, 7), 3, 64), d = clamp(Math.min(input.depth ?? 7, 7), 3, 64);
  return BuildingSpecSchema.parse({
    version: 1, role: sanitize(input.role), kit: input.kit.id, seed, ruin,
    volumes: [{ id: "main", shape: { kind: "rect", w, d }, at: [0, 0], floors: 1, roof: { type: "gable", pitch: "mid", overhang: 1 }, walls: "plain", windows: "small", door: { side: "front", style: "single" } }],
    features: [], yard: "none"
  });
}
