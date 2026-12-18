import { Rng } from "../rng.js";
import { mixAt, type Mix } from "../materials.js";
import { slab as slabState } from "../prims.js";
import type { KindSpec } from "./types.js";
import { clamp, tailedCircle } from "./common.js";
import { TAU, baseOf, clamp01, drift, flora, rockMix } from "./e_helpers.js";
import { box2, ellipse, rect, union } from "./shapes.js";
import type { Site } from "./site.js";

export type HengeP = {
  seed: number; size: number; R: number; Rb: number; n: number; stoneH: number; stoneW: number; lintels: boolean; tril: number; altar: boolean; inner: boolean;
  Av: number; avW: number; finish: number; bank: number; ruin: number; moss: number; lean: number;
};

export const spec: KindSpec<HengeP> = {
  id: "henge",
  blurb: "stone circle with lintels, a horseshoe of trilithons, an altar stone, an earth bank and a processional avenue",
  size: { min: 30, def: 70, max: 140 },
  resolve(r, size) {
    const id = r.kit.id, arid = /sandstone|mesa/.test(id), lush = /jungle|bamboo|sakura|elven/.test(id);
    const Av = r.int("Av", 4, 40, Math.round(size * r.rng.range(0.16, 0.26)));
    const Rb = Math.floor((size - Av - 6) / 2);
    const R = Math.min(r.int("R", 5, 66, Rb - clamp(Math.round(Rb * 0.28), 4, 9)), Rb - 3);
    const stoneW = r.int("stoneW", 2, 4, R >= 34 ? 4 : R >= 14 ? 3 : 2);
    const stoneH = r.int("stoneH", 4, 14, clamp(Math.round(R * 0.4), 5, 12));
    const n = r.int("n", 5, 48, clamp(Math.round(TAU * R / (stoneW + 2.2)), 8, 44));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, R, Rb, n, stoneH, stoneW, lintels: r.bool("lintels", 0.7),
      tril: r.int("tril", 0, 7, R >= 12 ? r.rng.int(3, 5) : r.rng.int(0, 3)), altar: r.bool("altar", 0.8), inner: r.bool("inner", 0.4),
      Av, avW: r.odd("avW", 5, 13, clamp(Math.round(size * 0.08), 5, 9)), finish: r.int("finish", 0, 2),
      bank: r.int("bank", 0, 3, r.rng.int(1, 2)), ruin: r.num("ruin", 0, 1, r.rng.range(0, 0.7)),
      moss: r.num("moss", 0, 1, arid ? r.rng.range(0, 0.06) : lush ? r.rng.range(0.5, 0.9) : r.rng.range(0.15, 0.55)), lean: r.num("lean", 0, 1, r.rng.range(0.1, 0.6))
    };
  },
  outline: p => tailedCircle((p.Rb + 3) * 1.02, p.avW / 2 + 3, p.Rb + p.Av + 3, 32),
  height: p => Math.round(p.stoneH * 1.5) + 5,
  build(s, p) { buildHenge(s, p); }
};

interface Stone {
  a: number; b: number; hw: number; hd: number; rot: number; h: number; leanU: number; leanV: number; taper: number; slant: number; slantDir: number;
  bias: number; rune: boolean; blue: boolean;
}
interface Slab { a: number; b: number; hl: number; hw: number; rot: number; y0: number; y1: number; bias: number }
interface Plan { stones: Stone[]; slabs: Slab[]; fallen: Slab[]; lamps: [number, number, number][]; braziers: [number, number][]; bw: number; tri: { m: number; Rt: number } }

const bankWidth = (p: HengeP) => p.bank === 0 ? 0 : clamp(p.Rb - p.R - 2, 0, 3);

function stoneAt(rng: Rng, p: HengeP, a: number, b: number, rot: number, h: number, hw: number, hd: number, o: Partial<Stone> = {}): Stone {
  const tilt = p.lean * h * 0.1;
  return {
    a, b, hw, hd, rot, h, leanU: (rng.next() - 0.5) * 2 * tilt, leanV: (rng.next() - 0.5) * 2 * tilt, taper: rng.range(0.05, 0.22),
    slant: p.lintels ? 0 : rng.range(0, Math.min(2.4, h * 0.3)), slantDir: rng.sign(), bias: (rng.next() - 0.5) * 0.3, rune: false, blue: false, ...o
  };
}

function plan(p: HengeP): Plan {
  const rng = new Rng(p.seed ^ 0x7e57), out: Plan = { stones: [], slabs: [], fallen: [], lamps: [], braziers: [], bw: bankWidth(p), tri: { m: 0, Rt: 0 } };
  const entry = p.avW / 2 + 1.1, lt = p.stoneH >= 7 ? 2 : 1;

  // outer ring: the gap in front is the entrance of the avenue
  const ring: (Stone | undefined)[] = [];
  const kept: number[] = [];
  for (let i = 0; i < p.n; i++) {
    const ang = Math.PI / 2 + (i + 0.5) * TAU / p.n + (rng.next() - 0.5) * 0.2 * TAU / p.n, rad = p.R + (rng.next() - 0.5) * 0.9;
    const a = Math.cos(ang) * rad, b = Math.sin(ang) * rad, wide = p.stoneW / 2 * rng.range(0.85, 1.15);
    const hd = clamp(wide * 0.62, 0.9, 1.5);
    if (b > 0 && Math.abs(a) < entry) { ring.push(undefined); continue; }
    const roll = rng.next();
    const h = p.lintels ? p.stoneH : Math.max(3, Math.round(p.stoneH * rng.range(0.72, 1.22)));
    const st = stoneAt(rng, p, a, b, ang + Math.PI / 2, h, wide, hd, { rune: p.finish === 2 && rng.chance(0.4) });
    if (roll < 0.1 * p.ruin) {
      out.fallen.push({ a: a + Math.cos(ang) * (h * 0.45), b: b + Math.sin(ang) * (h * 0.45), hl: h * 0.5, hw: wide * 0.95, rot: ang, y0: 1, y1: Math.max(1, Math.round(hd * 1.5)), bias: st.bias });
      st.h = 1 + Math.round(rng.next() * 1.5); st.slant = 0; st.leanU = st.leanV = 0;
      out.stones.push(st);
      ring.push(undefined);
      continue;
    }
    if (roll < 0.28 * p.ruin) { st.h = Math.max(2, Math.round(h * rng.range(0.3, 0.6))); st.slant = Math.min(2, st.h * 0.4); ring.push(undefined); out.stones.push(st); continue; }
    ring.push(st); out.stones.push(st); kept.push(i);
  }
  if (p.lintels) {
    for (let i = 0; i < p.n; i++) {
      const s0 = ring[i], s1 = ring[(i + 1) % p.n];
      if (!s0 || !s1 || rng.next() < 0.3 * p.ruin) continue;
      const da = s1.a - s0.a, db = s1.b - s0.b, len = Math.hypot(da, db);
      out.slabs.push({ a: (s0.a + s1.a) / 2, b: (s0.b + s1.b) / 2, hl: len / 2 + Math.min(s0.hw, s1.hw) * 0.8, hw: Math.max(s0.hd, s1.hd) + 0.3, rot: Math.atan2(db, da),
        y0: p.stoneH + 1, y1: p.stoneH + lt, bias: (rng.next() - 0.5) * 0.3 });
      if (i % 4 === 1) out.lamps.push([(s0.a + s1.a) / 2, (s0.b + s1.b) / 2, p.stoneH + lt + 1]);
    }
  } else {
    for (const i of kept) if (i % 5 === 2) { const s0 = ring[i]!; out.braziers.push([s0.a * 0.82, s0.b * 0.82]); }
  }

  // inner ring of smaller bluestones
  if (p.inner && p.R >= 12) {
    const Rin = p.R * 0.74, ni = Math.round(TAU * Rin / 3.6);
    for (let i = 0; i < ni; i++) {
      const ang = Math.PI / 2 + (i + 0.5) * TAU / ni + (rng.next() - 0.5) * 0.25 * TAU / ni, rad = Rin + (rng.next() - 0.5) * 0.8;
      const a = Math.cos(ang) * rad, b = Math.sin(ang) * rad;
      if (b > 0 && Math.abs(a) < entry * 0.8) continue;
      out.stones.push(stoneAt(rng, p, a, b, ang + Math.PI / 2, Math.max(3, Math.round(p.stoneH * rng.range(0.38, 0.62))), rng.range(0.55, 1.0), rng.range(0.6, 0.9), { blue: true, slant: rng.range(0, 1.8) }));
    }
  }

  // horseshoe of trilithons opening towards the avenue
  const Rt = Math.max(4.5, p.R * (p.inner && p.R >= 12 ? 0.48 : 0.55)), uw = p.stoneW >= 3 && Rt > 8 ? 3 : 2, gap = uw === 3 ? 3 : 2, W3 = 2 * uw + gap;
  const opening = 0.95, arc = (TAU - opening) * Rt;
  const m = Math.min(p.tril, Math.floor(arc / (W3 + 1.2)));
  out.tri = { m, Rt };
  for (let k = 0; k < m; k++) {
    const ang = Math.PI / 2 + opening / 2 + (k + 0.5) * (TAU - opening) / m, f = (1 + Math.cos(ang - 1.5 * Math.PI)) / 2;
    const th = Math.round(p.stoneH * (1.1 + 0.4 * f)) + (rng.next() < 0.3 ? 1 : 0), tl = th >= 9 ? 2 : 1;
    const ca = Math.cos(ang) * Rt, cb = Math.sin(ang) * Rt, ta = -Math.sin(ang), tb = Math.cos(ang), off = (gap + uw) / 2;
    for (const sd of [-1, 1]) {
      out.stones.push(stoneAt(rng, p, ca + ta * off * sd, cb + tb * off * sd, ang + Math.PI / 2, th, uw / 2 * 0.95, Math.max(0.95, uw / 2 * 0.8), { slant: 0, leanU: 0, leanV: (rng.next() - 0.5) * 0.6, taper: 0.06, rune: p.finish === 2 && k % 2 === 0 }));
    }
    out.slabs.push({ a: ca, b: cb, hl: W3 / 2 + 0.6, hw: Math.max(0.95, uw / 2 * 0.8) + 0.5, rot: ang + Math.PI / 2, y0: th + 1, y1: th + tl, bias: (rng.next() - 0.5) * 0.3 });
    if (k % 2 === 0) out.lamps.push([ca, cb, th + tl + 1]);
  }

  // processional avenue: pairs of stones that dwindle with distance, and a gateway at the far end
  const zEnd = p.Rb + p.Av, ap = p.Av >= 20 ? 6 : 5, edge = p.avW / 2 + 0.9, avH = clamp(p.stoneH * 0.75, 3, 8);
  for (let b = p.Rb - 1; b <= zEnd - 3.5; b += ap) {
    const t = (b - (p.Rb - 1)) / Math.max(1, zEnd - p.Rb);
    for (const sd of [-1, 1]) {
      if (rng.next() < 0.2 * p.ruin) continue;
      const h = Math.max(2, Math.round(avH * (1 - 0.45 * t) * rng.range(0.8, 1.15)));
      out.stones.push(stoneAt(rng, p, sd * (edge + (rng.next() - 0.5) * 0.5), b + (rng.next() - 0.5) * 1.2, Math.PI / 2 + (rng.next() - 0.5) * 0.5, h, rng.range(0.9, 1.25), rng.range(0.9, 1.1), { slant: rng.range(0, 1.6) }));
    }
  }
  if (p.Av >= 9) {
    const gb = zEnd - 1.2, gh = Math.round(avH * 1.25);
    for (const sd of [-1, 1]) {
      out.stones.push(stoneAt(rng, p, sd * edge, gb, Math.PI / 2, gh, 1.1, 1.0, { slant: 0, leanU: 0, leanV: 0, taper: 0.05 }));
      out.braziers.push([sd * (edge + 2.3), gb]);
    }
    out.slabs.push({ a: 0, b: gb, hl: edge + 1.2, hw: 1.5, rot: 0, y0: gh + 1, y1: gh + 1 + (gh >= 8 ? 1 : 0), bias: 0.1 });
    out.lamps.push([0, gb, gh + 2 + (gh >= 8 ? 1 : 0)]);
  }
  return out;
}

const MOSSY = (name: string) => /sandstone|terracotta|blackstone|deepslate/.test(name) ? name : /brick/.test(name) ? "mossy_stone_bricks" : "mossy_cobblestone";

function rockAt(s: Site, rock: Mix[], x: number, y: number, z: number, bias: number, moss: number, low: number): string {
  const st = s.style, n = clamp01(st.n(x, y, z) * 0.85 + 0.08 + bias);
  let block = mixAt(rock, n);
  const m = drift(s, x + y * 0.7, z - y * 0.4, 2.6, 33);
  if (moss > 0 && (y <= low && m < moss * 1.2 || m < moss * 0.28)) block = MOSSY(block);
  return `minecraft:${block}`;
}

function monolith(s: Site, p: HengeP, m: Stone, rock: Mix[]): void {
  const c = Math.cos(m.rot), sn = Math.sin(m.rot), st = s.style, reach = Math.max(m.hw, m.hd) * 1.3 + Math.hypot(m.leanU, m.leanV) + 1.2;
  const blue: Mix[] = [{ block: "tuff", w: 3 }, { block: "cobbled_deepslate", w: 3 }, { block: "andesite", w: 1 }, { block: "polished_tuff", w: 1 }];
  const mat = m.blue ? blue : rock, low = 1 + Math.floor(p.moss * 3);
  s.cols(rect(m.a, m.b, reach, reach), (x, z, a, b) => {
    const da = a - m.a, db = b - m.b, u = da * c + db * sn, v = -da * sn + db * c;
    let last = 0;
    for (let y = 1; y <= m.h; y++) {
      const f = y / m.h, du = u - m.leanU * f, dv = v - m.leanV * f;
      const hu = m.hw * (1 - m.taper * f), hv = m.hd * (1 - m.taper * f * 0.6);
      const q = (Math.abs(du) / hu) ** 3 + (Math.abs(dv) / hv) ** 3 + (st.n(x, y, z) - 0.5) * 0.4;
      if (q > 1) continue;
      const top = m.h - m.slant * (u / Math.max(0.5, m.hw) * m.slantDir * 0.5 + 0.5) + (st.n(x, 0, z) - 0.5) * 0.8;
      if (y <= top + 0.2) last = y;
    }
    if (last === 0) return;
    for (let y = 1; y <= last; y++) s.put(x, y, z, rockAt(s, mat, x, y, z, m.bias, p.moss, low));
    if (m.rune && Math.abs(u) < 0.6 && v > m.hd * (1 - m.taper) - 1 && last >= m.h * 0.7) {
      const ry = Math.round(m.h * 0.6);
      s.put(x, ry, z, `minecraft:${st.glow}`);
    }
  });
}

function slabBlock(s: Site, p: HengeP, sl: Slab, rock: Mix[], y: number, ends: boolean): void {
  const shape = rect(sl.a, sl.b, sl.hl, sl.hw, sl.rot);
  const kept = (x: number, z: number): boolean => {
    const dx = x + 0.5 - s.ox, dz = z + 0.5 - s.oz, a = dx * s.c + dz * s.s, b = -dx * s.s + dz * s.c;
    if (a < shape.a0 || a > shape.a1 || b < shape.b0 || b > shape.b1) return false;
    const d = shape.sd(a, b);
    return d <= 0 && !(ends && d > -0.6 && s.style.n(x, y, z) < 0.35);
  };
  // weathered edges must not leave a cell that touches the slab only diagonally
  s.cols(shape, (x, z) => {
    if (!kept(x, z) || !(kept(x + 1, z) || kept(x - 1, z) || kept(x, z + 1) || kept(x, z - 1))) return;
    s.put(x, y, z, rockAt(s, rock, x, y, z, sl.bias, p.moss * 0.7, 0));
  });
}

function earthBase(s: Site, x: number, z: number): string {
  const n = s.style.n(x, 0, z);
  return n < 0.12 ? "minecraft:rooted_dirt" : n < 0.35 ? "minecraft:coarse_dirt" : "minecraft:dirt";
}

function ground(s: Site, p: HengeP, bw: number): void {
  const st = s.style, kit = st.kit, zEnd = p.Rb + p.Av + 1, half = p.avW / 2;
  const area = union(ellipse(0, 0, p.Rb + 1), box2(-half - 2.5, 0, half + 2.5, zEnd));
  const path: Mix[] = [{ block: "gravel", w: 3 }, { block: "dirt_path", w: 3 }, { block: "cobblestone", w: 2 }, { block: "mossy_cobblestone", w: p.moss > 0.2 ? 1 : 0 }, { block: "coarse_dirt", w: 1 }];
  const rim = p.Rb - bw;
  s.cols(area, (x, z, a, b) => {
    for (let ay = s.ctx.natural(x, z) + 1; ay < s.y0; ay++) s.putAbs(x, ay, z, ay < s.y0 - 1 ? earthBase(s, x, z) : "minecraft:dirt");
    const r = Math.hypot(a, b), n = st.n(x, 0, z), turf = `minecraft:${mixAt(kit.yard, n)}`;
    const aven = Math.abs(a) <= half && b > p.R - 2, track = Math.abs(a) <= 1.1 && b > 0 && b <= p.R;
    let floor = turf;
    if (aven) floor = Math.abs(a) > half - 1 && n < 0.6 ? `minecraft:${n < 0.3 ? "coarse_dirt" : "dirt_path"}` : `minecraft:${mixAt(path, n)}`;
    else if (track) floor = `minecraft:${mixAt(path, n)}`;
    else if (r < p.R + 1) floor = n < 0.1 ? "minecraft:gravel" : n < 0.2 ? "minecraft:coarse_dirt" : turf;
    s.put(x, 0, z, floor);
    let top = 0;
    if (bw > 0 && r <= p.Rb + 0.4 && r >= rim && !(Math.abs(a) < half + 1.2 && b > 0)) {
      const e = p.Rb - (r + (drift(s, x, z, 5, 7) - 0.5) * 1.6);
      top = e < 0.9 ? 1 : e < bw - 0.5 ? Math.min(p.bank, 3) : 1;
      for (let y = 1; y < top; y++) s.put(x, y, z, earthBase(s, x, z));
      s.put(x, top, z, turf);
    }
    flora(s, x, top + 1, z, p.finish === 1 ? 0.3 : 0.15);
  });
}

function altar(s: Site, p: HengeP, rock: Mix[]): void {
  const st = s.style;
  s.fill(ellipse(0, 0, 3.6), 1, 1, (x, y, z) => rockAt(s, rock, x, y, z, 0.1, p.moss * 0.5, 0));
  s.fill(ellipse(0, 0, 2.5), 2, 2, (x, y, z) => st.stone(x, y, z));
  s.fill(rect(0, 0, 1.4, 2.4), 3, 3, `minecraft:${st.trim.full}`);
  s.fill(rect(0, 0, 1.4, 2.4), 4, 4, slabState(st.trim.slab, "bottom"));
  for (const [a, b] of [[-2.6, -1.8], [2.6, -1.8], [-2.6, 1.8], [2.6, 1.8]] as const) {
    s.post(a, b, 1, 3, "minecraft:cobblestone_wall");
    s.lamp(a, b, 4);
  }
}

function buildHenge(s: Site, p: HengeP): void {
  const pl = plan(p), rock = rockMix(s.style.kit);
  ground(s, p, pl.bw);
  for (const m of pl.stones) monolith(s, p, m, rock);
  for (const f of pl.fallen) s.fill(rect(f.a, f.b, f.hl, f.hw, f.rot), f.y0, f.y1, (x, y, z) => rockAt(s, rock, x, y, z, f.bias, p.moss, 1));
  for (const sl of pl.slabs) for (let y = sl.y0; y <= sl.y1; y++) slabBlock(s, p, sl, rock, y, true);
  if (p.altar) altar(s, p, rock);
  for (const [a, b, y] of pl.lamps) s.lamp(a, b, y);
  for (const [a, b] of pl.braziers) {
    const [x, z] = s.col(a, b);
    if (baseOf(s.stateAt(x, 0, z) ?? "") === "") continue;
    s.post(a, b, 1, 2, "minecraft:cobblestone_wall");
    s.glowAt(a, b, 3);
  }
}
