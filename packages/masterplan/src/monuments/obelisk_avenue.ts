import type { V2 } from "../geo.js";
import { FAMILIES, ROOFS, mixAt, type Fam } from "../materials.js";
import type { KindSpec } from "./types.js";
import { clamp } from "./common.js";
import { battered, cornice, flag, pyramidRoof, stepBase } from "./parts.js";
import { ellipse, rect } from "./shapes.js";
import type { Site } from "./site.js";

export type AvenueP = {
  seed: number; size: number; aveW: number; pairs: number; guard: "obelisk" | "sphinx" | "ram" | "statue"; guardH: number; mainH: number; pr: number;
  pylon: boolean; lamps: boolean; finish: number;
};

export function avenueLayout(p: Pick<AvenueP, "size" | "pr">) {
  const front = p.size / 2, plazaB = -p.size / 2 + p.pr + 3;
  return { front, plazaB, ave0: plazaB + p.pr, ave1: front - 4 };
}

/** Geometry shared by `height` and the builder. */
function layout(p: AvenueP) {
  const l = avenueLayout(p), k = p.guardH >= 12 ? 2 : 1;
  const half = clamp(Math.floor(p.mainH / 15) + 1, 2, 5);
  const tw = p.guardH < 10 ? 7 : p.guardH < 14 ? 9 : 10, tA = p.aveW / 2 + 0.5, gA = tA + tw / 2;
  const sc = tw / 7, plinth = p.guard === "obelisk" ? 2.4 : p.guard === "statue" ? 3.2 : 1.55 * sc + 1.1;
  const gw = 2.5, pa = (p.aveW / 2 + 4 - gw) / 2;
  const ph = Math.min(clamp(Math.round(p.mainH * 0.45) + 6, 12, 26), p.mainH + 2), gh = clamp(Math.round(ph * 0.6), 7, 12);
  const lo = l.ave0 + plinth + 1, hi = l.ave1 - (p.pylon ? 2.3 : -2) - plinth;
  const n = hi - lo < 0 ? 1 : clamp(Math.floor((hi - lo) / (2 * plinth + 1)) + 1, 1, p.pairs);
  const gb = Array.from({ length: n }, (_, i) => n === 1 ? (hi + lo) / 2 : hi - i * (hi - lo) / (n - 1));
  return { ...l, k, half, tw, tA, gA, sc, plinth, gb, gw, pa, ph, gh };
}
type Layout = ReturnType<typeof layout>;

export const spec: KindSpec<AvenueP> = {
  id: "obelisk_avenue",
  blurb: "processional avenue lined with paired obelisks or guardian statues, a pylon gate at the front and a plaza with a great obelisk at the end",
  size: { min: 40, def: 100, max: 160 },
  resolve(r, size) {
    const aveW = r.odd("aveW", 11, 21, size < 60 ? 11 : r.rng.int(11, 19));
    const pr = r.int("pr", 10, 26, clamp(Math.round(size * 0.16), 11, 22));
    const len = size - pr * 2 - 10;
    const pairs = r.int("pairs", 2, 9, clamp(Math.floor(len / 10), 2, 8));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, aveW, pairs, guard: r.pick("guard", ["obelisk", "sphinx", "ram", "statue"] as const),
      guardH: r.int("guardH", 6, 18, r.rng.int(8, 14)), mainH: r.int("mainH", 20, 70, clamp(Math.round(size * 0.38), 22, 56)), pr,
      pylon: r.bool("pylon", 0.75), lamps: r.bool("lamps", 0.8), finish: r.int("finish", 0, 2)
    };
  },
  outline(p) {
    const l = avenueLayout(p), hw = Math.max(p.aveW / 2 + 9, p.pr + 4), R = p.pr + 4;
    const pts: V2[] = [[-hw, l.front], [hw, l.front], [hw, l.plazaB]];
    for (let i = 1; i < 10; i++) { const t = i * Math.PI / 10; pts.push([Math.cos(t) * R, l.plazaB - Math.sin(t) * R]); }
    pts.push([-hw, l.plazaB]);
    return pts;
  },
  height: p => Math.max(p.mainH + 3, p.guardH + 6, 16),
  build
};

interface Mats {
  stone: (x: number, y: number, z: number) => string;
  floorA: (x: number, y: number, z: number) => string;
  floorB: (x: number, y: number, z: number) => string;
  fam: Fam;
  glyph: string;
  inlay: string;
  gold: string;
  cap: Fam;
}

function mats(s: Site, p: AvenueP): Mats {
  const st = s.style, f = p.finish;
  const fam = f === 1 ? FAMILIES.cut_sandstone! : f === 2 ? FAMILIES.cut_red_sandstone! : st.trim;
  const glyph = f === 1 ? "chiseled_sandstone" : f === 2 ? "chiseled_red_sandstone" : "chiseled_stone_bricks";
  const smooth = f === 2 ? "smooth_red_sandstone" : "smooth_sandstone", raw = f === 2 ? "red_sandstone" : "sandstone";
  const stone = (x: number, y: number, z: number) => mixAt([{ block: fam.full, w: 7 }, { block: f === 0 ? st.body.full : smooth, w: 2 }, { block: f === 0 ? st.stone(x, y, z) : raw, w: 1 }], st.n(x, y, z));
  const floorA = (x: number, y: number, z: number) => f === 0 ? st.floor(x, y, z) : mixAt([{ block: smooth, w: 6 }, { block: fam.full, w: 2 }], st.n(x, y, z));
  const floorB = (x: number, y: number, z: number) => f === 0 ? st.stone(x, y, z) : mixAt([{ block: raw, w: 5 }, { block: fam.full, w: 3 }], st.n(x + 9, y, z));
  return { stone, floorA, floorB, fam, glyph, inlay: f === 0 ? `${st.palette[1]}_terracotta` : "blue_terracotta", gold: f === 0 ? fam.full : "yellow_terracotta", cap: ROOFS.copper! };
}

function build(s: Site, p: AvenueP) {
  const L = layout(p), m = mats(s, p);
  paving(s, p, L, m);
  if (p.pylon) pylon(s, p, L, m);
  guards(s, p, L, m);
  plaza(s, p, L, m);
  greatObelisk(s, p, L, m);
  if (p.lamps) lamps(s, p, L);
}

/** Avenue floor in one of three patterns with a coloured runner, flanked by raised terraces with a stair kerb. */
function paving(s: Site, p: AvenueP, L: Layout, m: Mats) {
  const st = s.style, w = p.aveW / 2, hw = Math.max(w + 9, p.pr + 4);
  const pave = (x: number, y: number, z: number, a: number, b: number) => {
    const u = Math.abs(a), ib = Math.floor(b + 400), ia = Math.floor(a + 40);
    if (u < 0.8) return m.inlay;
    if (u < 1.8) return ib % 6 === 0 ? m.glyph : st.trim.full;
    if (u > w - 1.1) return u > w - 0.1 ? st.trim.full : m.glyph;
    const base = m.floorA(x, y, z), alt = m.floorB(x, y, z);
    if (p.finish === 0) return (Math.floor(ib / 2) + (Math.floor(ib / 2) % 2) * 2 + Math.floor((ia + 40) / 3)) % 2 === 0 ? base : alt;
    if (p.finish === 1) return ((ia >> 1) + (ib >> 1)) % 2 === 0 ? base : alt;
    return (Math.abs(ib % 8 - 4) + Math.abs(ia % 8 - 4)) % 4 < 2 ? alt : base;
  };
  s.foundation(rect(0, (L.front + L.ave0) / 2, hw, (L.front - L.ave0) / 2));
  s.fill(rect(0, (L.front - 0.5 + L.ave0) / 2, w + L.tw + 0.5, (L.front - 0.5 - L.ave0) / 2), 0, 0, (x, y, z, a, b) => Math.abs(a) < w + 0.5 ? pave(x, y, z, a, b) : st.base.full);
  const mid = (L.ave1 + L.ave0) / 2, hb = (L.ave1 - L.ave0) / 2;
  for (const sg of [-1, 1]) {
    s.fill(rect(sg * (w + 0.5 + L.tw / 2), mid, L.tw / 2, hb), 1, 1, (x, y, z, a) => {
      if (Math.abs(Math.abs(a) - (w + 1)) < 0.5) return undefined;
      return mixAt([{ block: st.base.full, w: 5 }, { block: st.rubble(x, y, z), w: 2 }, { block: "gravel", w: 1 }], st.n(x, y, z));
    });
    s.cols(rect(sg * (w + 1), mid, 0.5, hb), (x, z) => { s.stairCol(x, 1, z, st.trim, sg, 0); });
  }
}

/** Two battered towers with cornices and relief bands, joined by a lintel over a gateway. */
function pylon(s: Site, p: AvenueP, L: Layout, m: Mats) {
  const st = s.style, ca = L.gw + L.pa, cb = L.front - 3, hb = 2.3, { ph, gh, pa } = L;
  for (const sg of [-1, 1]) {
    const aC = sg * ca;
    battered(s, aC, cb, pa, hb, 1, ph, 0.1, (x, y, z, a) => {
      const u = Math.abs(a - aC);
      if (y === ph || y % 6 === 0) return m.fam.full;
      if (y === ph - 2) return m.inlay;
      if (y > ph * 0.3 && y < ph - 3 && y % 6 !== 5 && u < 0.8) return m.glyph;
      if (y > ph * 0.3 && y < ph - 3 && y % 6 !== 5 && u > pa - 2 && u < pa - 1) return y % 2 === 0 ? m.glyph : m.inlay;
      return m.stone(x, y, z);
    }, m.fam, 1);
    const top = rect(aC, cb, pa + 0.3, hb + 0.3);
    s.fill(top, ph + 1, ph + 1, (x, y, z) => m.stone(x, y, z));
    cornice(s, top, ph, m.fam);
    for (const [da, db] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) s.brazier(aC + da * (pa - 0.3), cb + db * (hb - 0.2), ph + 2, 1);
    flag(s, aC, cb, ph + 2, 7, st.color, sg, 0);
  }
  s.clearShape(rect(0, cb, L.gw, hb + 0.6), 1, gh - 1);
  s.fill(rect(0, cb, L.gw + 1.2, hb - 0.2), gh, ph - 3, (x, y, z) => y === gh || y === ph - 3 ? m.fam.full : y === gh + 2 ? m.inlay : y === gh + 1 ? m.glyph : m.stone(x, y, z));
  for (const sg of [-1, 1]) s.brazier(sg * (L.gw - 0.6), cb + hb + 0.9, 3, 1);
}

const turn = (da: number, db: number) => Math.atan2(-da, db);

/** A glowing block on whatever ended up topmost in a column. */
function glowTop(s: Site, a: number, b: number, ymax: number) {
  s.on("detail", () => { const t = s.topAt(a, b, ymax); if (t >= 0) s.at(a, b, t + 1, `minecraft:${s.style.glow}`); });
}

function guards(s: Site, p: AvenueP, L: Layout, m: Mats) {
  for (const b of L.gb) {
    for (const sg of [-1, 1]) {
      const f = s.sub(sg * L.gA, b, { dy: 1, rot: p.guard === "obelisk" ? 0 : turn(-sg, 0) });
      if (p.guard === "obelisk") small(f, p, m);
      else if (p.guard === "statue") statue(f, p, m);
      else sphinx(f, L, m, p.guard === "ram");
    }
  }
}

/** A tapering obelisk on a stepped plinth with a copper pyramidion. */
function small(f: Site, p: AvenueP, m: Mats) {
  const H = p.guardH, big = H >= 12, half = big ? 1.8 : 1.2;
  f.fill(rect(0, 0, half + 1.2, half + 1.2), 1, 1, () => m.fam.full);
  f.fill(rect(0, 0, half + 0.6, half + 0.6), 2, 2, (x, y, z) => m.stone(x, y, z));
  battered(f, 0, 0, half, half, 3, H - 2, big ? 0.07 : 0, (x, y, z, a, b) => y === 3 || y === H - 3 ? m.inlay : y % 5 === 0 ? m.fam.full : (Math.abs(a) < 0.6 || Math.abs(b) < 0.6) && y > 4 && y % 3 !== 0 ? m.glyph : m.stone(x, y, z), m.fam, big ? 1 : 0);
  const top = big ? half - 1 : half;
  pyramidRoof(f, 0, 0, top, top, H - 1, 1.2, m.cap);
  glowTop(f, 0, 0, H + 6);
}

/** Recumbent sphinx (human head with a striped nemes) or ram-headed sphinx, looking along local +b. */
function sphinx(f: Site, L: Layout, m: Mats, ram: boolean) {
  const sc = L.sc, hw = 1.55 * sc, B = L.tw / 2 - 0.1, top = 2 + Math.ceil(5 * sc);
  f.fill(rect(0, 0, hw + 1.1, B), 1, 1, (x, y, z, a) => Math.abs(a) > hw + 0.1 ? m.fam.full : m.stone(x, y, z));
  f.fill(rect(0, 0, hw * 1.5 + 0.6, B - 0.2), 2, top, (x, y, z, a, b) => {
    const u = b / sc, v = Math.abs(a) / sc, h = (y - 1.5) / sc, gold = m.gold;
    const stripe = (Math.floor(b + 50) + y) % 2 === 0 ? m.inlay : gold;
    const w1 = v <= 1.55;
    if (w1 && u >= -3.2 && u <= 0.9 && h <= 1.6) return u <= -3.0 && h > 1.0 ? m.fam.full : m.stone(x, y, z);
    if (w1 && u >= -3.2 && u <= -1.8 && h <= 2.6) return m.stone(x, y, z);
    if (a > 0 && v > 1.55 && v <= 2.1 && u >= -3.2 && u <= -2.2 && h <= 1.1) return m.stone(x, y, z);
    if (v >= 0.6 && w1 && u > 0.9 && u <= 3.3 && h <= 0.7) return u > 3.0 ? m.fam.full : m.stone(x, y, z);
    if (ram) {
      if (u >= 0.2 && u <= 1.7 && v <= 1.0 && h > 1.6 && h <= 2.8) return u >= 1.5 && h > 2.0 ? m.fam.full : m.stone(x, y, z);
      if (u >= -0.6 && u <= 0.9 && v <= 1.3 && h > 1.6 && h <= 3.6) return h > 3.0 ? stripe : m.stone(x, y, z);
      if (v > 1.3 && v <= 2.5 && u >= -0.9 && u <= 0.5 && h > 2.0 && h <= 2.8) return m.fam.full;
      if (v > 2.0 && v <= 2.5 && u >= -0.9 && u <= 0.5 && h > 1.0 && h <= 2.0) return m.fam.full;
      if (v <= 1.0 && u >= -0.5 && u <= 0.5 && h > 3.6 && h <= 4.6) return m.cap.full;
      return undefined;
    }
    if (w1 && u >= -0.6 && u <= 1.5 && h > 1.6 && h <= 3.6) {
      if (u >= 1.0 && v >= 0.5 && v <= 1.2 && h > 2.8 && h <= 3.4) return m.inlay;
      if (u >= 1.0 && v <= 0.5 && h <= 2.6) return m.inlay;
      return h > 3.0 ? stripe : m.stone(x, y, z);
    }
    if (v > 1.55 && v <= 2.3 && u >= -1.4 && u <= 0.6 && h > 0.4 && h <= 3.6) return h > 2.0 ? stripe : m.stone(x, y, z);
    if (v <= 0.6 && u >= -0.3 && u <= 1.0 && h > 3.6 && h <= 4.6) return m.cap.full;
    return undefined;
  });
}

/** Standing colossus on a plinth, facing local +b. */
function statue(f: Site, p: AvenueP, m: Mats) {
  const H = p.guardH + 1;
  f.fill(rect(0, 0, 3, 3), 1, 1, () => m.fam.full);
  f.fill(rect(0, 0, 2.4, 2.4), 2, 3, (x, y, z) => m.stone(x, y, z));
  const legT = 3 + Math.round(H * 0.28), torsoT = 3 + Math.round(H * 0.6), headT = torsoT + Math.max(2, Math.round(H * 0.14));
  for (const sg of [-1, 1]) f.fill(rect(sg * 1.1, 0, 0.85, 0.9), 4, legT, (x, y, z) => m.stone(x, y, z));
  f.fill(rect(0, 0, 1.9, 1.0), legT + 1, torsoT - 1, (x, y, z, a, b) => y === legT + 1 ? m.inlay : b > 0.5 && y === legT + 3 ? m.glyph : m.stone(x, y, z));
  f.fill(rect(0, 0, 2.7, 1.1), torsoT, torsoT, () => m.fam.full);
  for (const sg of [-1, 1]) f.fill(rect(sg * 2.6, 0.2, 0.8, 0.9), legT + 1, torsoT - 1, (x, y, z) => m.stone(x, y, z));
  f.fill(rect(0, 0, 1.15, 1.15), torsoT + 1, headT, (x, y, z) => m.stone(x, y, z));
  f.fill(rect(0, 0, 1.6, 1.4), headT - 1, headT, (x, y, z, a, b) => b > 0.6 ? undefined : y % 2 === 0 ? m.inlay : m.fam.full);
  f.fill(rect(0, 0, 1.0, 1.0), headT + 1, headT + 2, (x, y, z) => y % 2 === 0 ? m.inlay : m.fam.full);
  f.fill(rect(0, 0, 0.9, 0.9), headT + 3, headT + 3, () => m.cap.full);
  glowTop(f, 0, 0, headT + 6);
  f.fill(rect(0, -1.3, 1.6, 0.8), 4, torsoT, (x, y, z) => m.stone(x, y, z));
}

/** Circular plaza with concentric inlays and spokes, and a ring of braziers. */
function plaza(s: Site, p: AvenueP, L: Layout, m: Mats) {
  const st = s.style, pb = L.plazaB, R = p.pr;
  s.foundation(ellipse(0, pb, R + 3.5));
  s.fill(ellipse(0, pb, R + 0.5), 0, 0, (x, y, z, a, b) => {
    const d = Math.hypot(a, b - pb), th = Math.atan2(b - pb, a);
    if (d > R - 0.6) return st.trim.full;
    if (d > R - 1.6) return m.glyph;
    if (d > L.half + 4.5 && d < R - 2.6 && Math.abs(((th / (Math.PI / 4)) % 1 + 1) % 1 - 0.5) < 0.9 / d) return m.glyph;
    if (d > R - 2.6 && d < R - 1.6) return m.inlay;
    const ring = Math.floor(d / 2);
    return ring % 3 === 0 ? m.floorB(x, y, z) : ring % 3 === 1 ? m.floorA(x, y, z) : st.base.full;
  });
  s.fill(ellipse(0, pb, R + 3.2), 0, 0, (x, y, z, a, b) => Math.hypot(a, b - pb) > R + 0.5 ? st.rubble(x, y, z) : undefined);
  for (let i = 0; i < 8; i++) {
    const th = i * Math.PI / 4 + Math.PI / 8;
    s.brazier(Math.cos(th) * (R - 1.1), pb + Math.sin(th) * (R - 1.1), 1, 2);
  }
}

/** The great obelisk: stepped dais, tall battered shaft with glyph strips and a copper pyramidion crowned with light. */
function greatObelisk(s: Site, p: AvenueP, L: Layout, m: Mats) {
  const st = s.style, pb = L.plazaB, ha = L.half + 0.4, mx = Math.max(1, Math.floor(ha - 1.0)), topHalf = ha - mx;
  const pyrH = Math.ceil(0.4 + topHalf * 1.4) + 1, y1 = p.mainH - pyrH - 1;
  stepBase(s, rect(0, pb, ha + 3.2, ha + 3.2), 3, { fam: m.fam, top: (x, y, z) => st.stone(x, y, z) });
  battered(s, 0, pb, ha, ha, 4, y1, mx / Math.max(1, y1 - 3), (x, y, z, a, b) => {
    if (y === 6 || y === y1 - 2) return m.inlay;
    if (y < 8 || y > y1 - 3) return y % 4 === 0 ? m.fam.full : m.stone(x, y, z);
    if (Math.abs(a) < 0.7 || Math.abs(b - pb) < 0.7) return y % 3 === 0 ? m.stone(x, y, z) : y % 3 === 1 ? m.inlay : m.glyph;
    return m.stone(x, y, z);
  }, m.fam, mx);
  s.fill(rect(0, pb, ha + 0.6, ha + 0.6), 4, 4, () => m.fam.full);
  pyramidRoof(s, 0, pb, topHalf, topHalf, y1 + 1, 1.4, m.cap);
  glowTop(s, 0, pb, p.mainH + 4);
}

/** Lamp posts along the inner kerb, centred between the guardians. */
function lamps(s: Site, p: AvenueP, L: Layout) {
  const st = s.style, w = p.aveW / 2, a = w + 1.5;
  const bs: number[] = [];
  if (L.gb.length === 1) bs.push(L.gb[0]! + L.plinth + 1.2, L.gb[0]! - L.plinth - 1.2);
  else for (let i = 0; i < L.gb.length - 1; i++) bs.push((L.gb[i]! + L.gb[i + 1]!) / 2);
  for (const b of bs) for (const sg of [-1, 1]) {
    if (b > L.ave1 - 1 || b < L.ave0 + 1) continue;
    s.post(sg * a, b, 2, 4, st.trim.full);
    s.lamp(sg * a, b, 5);
  }
}
