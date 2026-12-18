import type { V2 } from "../geo.js";
import { FAMILIES, ROOFS, mixAt, type Fam } from "../materials.js";
import { facingOf, log, stair as stairState } from "../prims.js";
import type { KindSpec } from "./types.js";
import { clamp } from "./common.js";
import { finial, hangLamp, pyramidRoof, stepBase, windowSlit } from "./parts.js";
import { ellipse, poly, rect } from "./shapes.js";
import type { Site } from "./site.js";

export type ToriiP = {
  seed: number; size: number; n: number; amp: number; freq: number; w0: number; w1: number; h0: number; h1: number;
  style: "vermilion" | "stone" | "timber" | "black"; lanterns: boolean; steps: boolean; shrine: boolean; finish: number;
  /** Moss and rubble on the verges of the path. */
  moss: boolean;
};

export const toriiHalfW = (p: Pick<ToriiP, "w0" | "w1">, t: number) => (p.w0 + (p.w1 - p.w0) * t) / 2;
/** Local x of the path at parameter t (0 at the front, 1 at the far end). */
export const toriiA = (p: Pick<ToriiP, "amp" | "freq">, t: number) => p.amp * Math.sin(Math.PI * p.freq * t);
export const toriiB = (p: Pick<ToriiP, "size">, t: number) => p.size / 2 - t * p.size;
export const toriiSlope = (p: Pick<ToriiP, "amp" | "freq" | "size">, t: number) => p.amp * Math.PI * p.freq * Math.cos(Math.PI * p.freq * t) / p.size;

const GAP = 5;
const gateH = (p: ToriiP, t: number) => Math.round(p.h0 + (p.h1 - p.h0) * t);
const tOf = (p: ToriiP, b: number) => (p.size / 2 - b) / p.size;
const curveOf = (span: number) => clamp(Math.round(span / 5), 1, 3);

/** Heights, gate positions and shrine geometry shared by `height` and the builder. */
function layout(p: ToriiP) {
  const size = p.size;
  const R = p.steps ? clamp(Math.floor(size / 14), 2, 9) : 0;
  const lev = (t: number) => R === 0 ? 0 : clamp(Math.floor(R * (t - 0.06) / 0.84 + 1e-9), 0, R);
  const bound = (k: number) => size / 2 - size * (0.06 + 0.84 * k / R);
  const sw = clamp(Math.round(p.w1 * 0.5 + 2), 4, 7), hd = clamp(sw, 4, 6), hh = sw >= 6 ? 6 : 5;
  const bc = -size / 2 + hd - 1.5;
  const bStart = size / 2 - 0.06 * size, bEnd = p.shrine ? bc + hd + 2 + 4.2 : -size / 2 + 4;
  const span = bStart - bEnd, cnt = Math.max(1, Math.min(p.n, Math.floor(span / GAP) + 1));
  const gates: number[] = [];
  for (let i = 0; i < cnt; i++) {
    let b = cnt === 1 ? (bStart + bEnd) / 2 : bStart - span * i / (cnt - 1);
    for (let k = 1; k <= R; k++) {
      const d = b - bound(k);
      if (Math.abs(d) < 3.2) b = bound(k) + (d >= 0 ? 3.2 : -3.2);
    }
    const prev = gates.length ? gates[gates.length - 1]! : Infinity;
    if (prev - b >= GAP - 0.6 && b > bEnd - 1) gates.push(b);
    else if (!gates.length) gates.push(b);
  }
  const roofLo = 4 + hh, ridge = roofLo + 0.4 + Math.min(sw + 1.8, hd - 0.2) * 0.75;
  const shrineTop = R + Math.ceil(ridge) + 6;
  let top = p.shrine ? shrineTop : R + 8;
  const gateT = gates.map(b => tOf(p, b));
  for (const t of gateT) {
    const H = gateH(p, t), hw = toriiHalfW(p, t), rp = H < 12 ? 0.85 : H < 20 ? 1.3 : 1.7;
    top = Math.max(top, lev(t) + H + 3 + curveOf(hw + 2 * rp + 2));
  }
  return { R, lev, sw, hd, hh, bc, tc: tOf(p, bc), gateT, roofLo, ridge, top };
}
type Layout = ReturnType<typeof layout>;

export const spec: KindSpec<ToriiP> = {
  id: "torii_avenue",
  blurb: "a winding processional path of successive torii gates that taper towards a small shrine, lined with stone lanterns",
  size: { min: 30, def: 90, max: 160 },
  resolve(r, size) {
    const n = r.int("n", 4, 16, clamp(Math.round(size / 9), 4, 14));
    const freq = r.num("freq", 0.5, 2.5, r.rng.range(0.6, 1.8));
    const w0 = r.odd("w0", 7, 17, clamp(Math.round(size * 0.1) + 5, 9, 15));
    const amp0 = r.num("amp", 0, 0.45 * size, r.rng.chance(0.25) ? 0 : r.rng.range(0.05, 0.16) * size);
    const amp = Math.min(amp0, 0.55 * size / (Math.PI * freq));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, n, amp: Math.round(amp * 10) / 10, freq: Math.round(freq * 100) / 100, w0, w1: r.odd("w1", 5, 13, Math.max(5, w0 - 6)),
      h0: r.int("h0", 8, 30, clamp(Math.round(w0 * 1.2) + 2, 10, 20)), h1: r.int("h1", 6, 22, 8),
      style: r.pick("style", ["vermilion", "stone", "timber", "black"] as const, /sakura|bamboo|desert|mesa/.test(r.kit.id) ? "vermilion" : undefined),
      lanterns: r.bool("lanterns", 0.8), steps: r.bool("steps", 0.6), shrine: r.bool("shrine", 0.8), finish: r.int("finish", 0, 2),
      moss: r.bool("moss", 0.5)
    };
  },
  outline(p) {
    const left: V2[] = [], right: V2[] = [], k = 24;
    for (let i = 0; i <= k; i++) {
      const t = i / k, a = toriiA(p, t), b = toriiB(p, t) + (i === 0 ? 4 : i === k ? -6 : 0), sl = toriiSlope(p, t);
      const m = (toriiHalfW(p, t) + 6) * Math.sqrt(1 + sl * sl) * 1.08 + (i === k ? 4 : 0);
      left.push([a - m, b]); right.push([a + m, b]);
    }
    return [...left, ...right.reverse()];
  },
  height: p => layout(p).top,
  build
};

interface Mats {
  post: (x: number, y: number, z: number) => string;
  beam: (x: number, y: number, z: number, axis: "x" | "z") => string;
  collar: string;
  cap: Fam;
  capFull: string;
  roof: Fam;
}

function mats(s: Site, p: ToriiP): Mats {
  const st = s.style, red = (x: number, y: number, z: number) => mixAt(
    [{ block: "red_concrete", w: p.finish === 1 ? 5 : 9 }, { block: "red_terracotta", w: p.finish === 1 ? 4 : 2 }, { block: "orange_terracotta", w: p.finish === 1 ? 1 : 0 }], st.n(x, y, z));
  const kasagi: Fam = p.finish === 2 ? ROOFS.copper_oxidized! : FAMILIES.polished_blackstone!;
  const roof = p.finish === 0 ? ROOFS.deepslate_tile! : p.finish === 1 ? st.roof : ROOFS.copper_oxidized!;
  switch (p.style) {
    case "stone": {
      const masonry = (x: number, y: number, z: number) => mixAt([{ block: st.trim.full, w: 6 }, { block: st.base.full, w: 3 }, { block: st.stone(x, y, z), w: 2 }], st.n(x, y, z));
      return { post: masonry, beam: masonry, collar: st.base.full, cap: p.finish === 2 ? kasagi : st.base, capFull: p.finish === 2 ? kasagi.full : st.base.full, roof };
    }
    case "timber": {
      const tm = st.kit.timber;
      return { post: () => log(tm.log), beam: (_x, _y, _z, axis) => log(tm.stripped, axis), collar: st.base.full, cap: { full: tm.planks, stairs: tm.stairs, slab: tm.slab }, capFull: tm.planks, roof };
    }
    case "black":
      return {
        post: (x, y, z) => mixAt([{ block: "black_concrete", w: 7 }, { block: "polished_blackstone", w: 2 }], st.n(x, y, z)),
        beam: (x, y, z) => red(x, y, z), collar: "blackstone", cap: FAMILIES.blackstone!, capFull: "blackstone", roof
      };
    default:
      return { post: red, beam: red, collar: "black_concrete", cap: kasagi, capFull: kasagi.full, roof };
  }
}

function build(s: Site, p: ToriiP) {
  const L = layout(p), m = mats(s, p);
  ground(s, p, L);
  for (const t of L.gateT) gate(s, p, L, m, t);
  if (p.lanterns) lining(s, p, L);
  if (p.shrine) shrine(s, p, L, m); else hokora(s, p, L);
}

/** Corridor polygon of the path with a verge on each side, from before the front to behind the far end. */
function ribbon(p: ToriiP) {
  const left: V2[] = [], right: V2[] = [], k = 48, pad = 3 / p.size;
  for (let i = 0; i <= k; i++) {
    const t = -pad + (1 + 2 * pad) * i / k, tc = clamp(t, 0, 1), sl = toriiSlope(p, t);
    const w = (toriiHalfW(p, tc) + 3) * Math.sqrt(1 + sl * sl), a = toriiA(p, t), b = toriiB(p, t);
    left.push([a - w, b]); right.push([a + w, b]);
  }
  return poly([...left, ...right.reverse()]);
}

/** Gravel path with stepping stones, stone curbs, mossy verges and, on a hillside, flights of stairs between landings. */
function ground(s: Site, p: ToriiP, L: Layout) {
  const st = s.style, rib = ribbon(p), size = p.size;
  s.foundation(rib);
  s.cols(rib, (x, z, a, b) => {
    const t = (size / 2 - b) / size, tc = clamp(t, 0, 1), sl = toriiSlope(p, t);
    const dp = Math.abs(a - toriiA(p, t)) / Math.sqrt(1 + sl * sl), hw = toriiHalfW(p, tc), lv = L.lev(t);
    for (let y = 0; y < lv; y++) s.put(x, y, z, y >= lv - 2 ? st.stone(x, y, z) : st.rubble(x, y, z));
    const n = st.n(x, lv, z);
    let top: string;
    if (dp < hw + 1) {
      const step = dp < 1.3 && Math.floor(b + 0.5) % 3 !== 0;
      top = p.finish === 1 || step ? st.floor(x, lv, z) : p.finish === 2 && dp > hw - 0.4 ? st.stone(x, lv, z) : mixAt([{ block: "gravel", w: 7 }, { block: st.rubble(x, lv, z), w: 1 }], n);
    } else if (dp < hw + 2) top = st.stone(x, lv, z);
    else top = p.moss && n > 0.4 ? "moss_block" : st.rubble(x, lv, z);
    if (lv > 0 && dp < hw + 2 && L.lev(t - 1 / size) < lv) { s.stairCol(x, lv, z, st.base, 0, -1); return; }
    s.put(x, lv, z, top);
  });
}

function gate(s: Site, p: ToriiP, L: Layout, m: Mats, t: number) {
  const st = s.style, H = gateH(p, t), hw = toriiHalfW(p, t), rot = Math.atan(toriiSlope(p, t)), lv = L.lev(t);
  const g = s.sub(toriiA(p, t), toriiB(p, t), { dy: lv, rot });
  const rp = H < 12 ? 0.85 : H < 20 ? 1.3 : 1.7, postC = hw + rp - 0.2, outer = postC + rp, ovh = H >= 16 ? 2 : 1;
  const span = outer + ovh, cur = curveOf(span);
  const yN = H - 1 - clamp(Math.round(H * 0.22), 3, 6), lean = H >= 14 ? 1 : 0, ys = 1 + Math.floor(H / 2);
  const axis = g.axis(1, 0);

  for (const sg of [-1, 1]) {
    // each post stands on the ground at its own spot, which may sit on a different landing
    const pb = toriiB(p, t) + sg * postC * Math.sin(rot), base = L.lev(tOf(p, pb)) - lv;
    for (let y = Math.min(1, base + 1); y <= H; y++) {
      const c = sg * (postC - (y >= ys ? lean : 0)), shape = y === ys && lean ? ellipse(sg * postC, 0, rp) : ellipse(c, 0, rp);
      g.fill(shape, y, y, m.post);
      if (y === ys && lean) g.fill(ellipse(c, 0, rp), y, y, m.post);
    }
    g.fill(ellipse(sg * postC, 0, rp + 0.6), base + 1, base + 2, m.collar);
    g.fill(ellipse(sg * postC, 0, rp + 1.2), base, base, (x, y, z) => p.style === "timber" || p.style === "stone" ? st.stone(x, y, z) : "polished_blackstone");
  }
  const dN = H >= 16 ? 1.2 : 0.95;
  for (let y = yN; y <= yN + (H >= 14 ? 1 : 0); y++) g.fill(rect(0, 0, outer + 0.7, dN), y, y, (x, yy, z) => m.beam(x, yy, z, axis));
  const gw = H >= 18 ? 1.3 : 0.7;
  for (let y = yN + 1; y < H; y++) g.fill(rect(0, 0, gw, 0.8), y, y, (x, yy, z) => p.style === "timber" ? `minecraft:${st.timberPlanks}` : m.beam(x, yy, z, axis));
  g.fill(rect(0, 0, span - 0.6, 1.2), H, H, (x, y, z) => m.beam(x, y, z, axis));
  g.fill(rect(0, 0, span, 1.75), H + 1, H + 1, (x, y, z, a) => {
    const k = Math.round(cur * (Math.abs(a) / span) ** 3);
    for (let j = 1; j <= k; j++) g.put(x, H + 1 + j, z, m.capFull);
    g.put(x, H + 2 + k, z, st.slab(m.cap, "bottom"));
    return m.capFull;
  });
  if (p.lanterns) for (const a of H >= 14 ? [-hw * 0.5, 0, hw * 0.5] : [0]) hangLamp(g, a, 0, yN - 1);
}

/** Stone lantern: stepped base, shaft of wall blocks, a lit box and a hipped hat. */
function toro(s: Site, a: number, b: number, y: number, tall: number) {
  const st = s.style, [x, z] = s.col(a, b);
  s.foundation(rect(a, b, 0.9, 0.9));
  for (let k = 0; k < y; k++) s.put(x, k, z, `minecraft:${st.base.full}`);
  s.put(x, y, z, `minecraft:${st.base.full}`);
  for (let k = 1; k <= tall; k++) s.put(x, y + k, z, "minecraft:stone_brick_wall");
  s.on("detail", () => { s.put(x, y + tall + 1, z, `minecraft:${st.lamp}[hanging=false,waterlogged=false]`); });
  s.put(x, y + tall + 2, z, `minecraft:${st.trim.full}`);
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) s.put(x + dx, y + tall + 2, z + dz, stairState(st.trim.stairs, facingOf([-dx, -dz]), "bottom"));
  s.put(x, y + tall + 3, z, st.slab(st.trim, "bottom"));
}

/** Pairs of stone lanterns between the gates. */
function lining(s: Site, p: ToriiP, L: Layout) {
  const tall = p.size >= 100 ? 3 : 2, bs = [p.size / 2 - 2.5, ...L.gateT.map(t => toriiB(p, t))];
  for (let i = 0; i < bs.length; i++) {
    const b0 = bs[i]!, b1 = i + 1 < bs.length ? bs[i + 1]! : b0 - GAP;
    const t = tOf(p, (b0 + b1) / 2), rot = Math.atan(toriiSlope(p, t)), off = toriiHalfW(p, clamp(t, 0, 1)) + 1.6;
    for (const sg of [-1, 1]) {
      const a = toriiA(p, t) + sg * off * Math.cos(rot), b = toriiB(p, t) + sg * off * Math.sin(rot);
      if (L.lev(tOf(p, b - 1.6)) !== L.lev(tOf(p, b + 1.6)) || b < -p.size / 2 + 4) continue;
      toro(s, a, b, L.lev(tOf(p, b)) + 1, tall);
    }
  }
}

/** The haiden at the end of the path: stepped platform, red pillars, plastered walls, a hipped tile roof with hanging lanterns. */
function shrine(s: Site, p: ToriiP, L: Layout, m: Mats) {
  const st = s.style, { sw, hd, hh, roofLo } = L;
  const e = s.sub(toriiA(p, L.tc), L.bc, { dy: L.R, rot: Math.atan(toriiSlope(p, L.tc)) });
  stepBase(e, rect(0, 0, sw + 2, hd + 2), 2, { fam: st.base });
  const hallA = sw - 0.5, hallB = hd - 2, hallC = -1, front = hallC + hallB;
  e.shell(rect(0, hallC, hallA - 1, hallB - 1), 1, 3, 2 + hh, (x, y, z) => y === 3 ? st.base.full : st.wall(x, y, z));
  for (let y = 3; y <= 2 + hh; y++) e.cols(rect(0, hallC, hallA, hallB), (x, z, a, b, d) => {
    if (d > -0.9 && (Math.abs(Math.abs(a) - hallA) < 0.9 || Math.abs(Math.abs(b - hallC) - hallB) < 0.9) && (Math.round(a * 2) % 5 === 0 || Math.abs(a) > hallA - 0.9 && Math.round(b) % 3 === 0)) e.put(x, y, z, m.post(x, y, z));
  });
  for (const sa of [-1, 1]) for (const sb of [-1, 1]) e.post(sa * hallA, hallC + sb * hallB, 3, 2 + hh, m.post);
  e.fill(rect(0, hallC, hallA, hallB), 3 + hh, 3 + hh, (x, y, z) => m.post(x, y, z), -1.5);
  e.clearShape(rect(0, front - 1, 1.6, 1.1), 3, 4);
  e.fill(rect(0, front - 1, 2.1, 1.6), 5, 5, (x, y, z) => m.post(x, y, z));
  for (const sa of [-1, 1]) windowSlit(e, sa * (hallA - 1), hallC, "a", 1.4, 4, 5, `minecraft:${st.glass}`);
  e.post(0, hallC - hallB + 2.5, 3, 3, `minecraft:${st.base.full}`);
  e.lamp(0, hallC - hallB + 2.5, 4);

  const ha = sw + 1.8, hb = hd - 0.2;
  e.skin(rect(0, hallC, ha, hb), roofLo, (a, b) => {
    const k = Math.min(ha - Math.abs(a), hb - Math.abs(b - hallC));
    return roofLo + 0.4 + k * 0.75 + (k < 1 ? 0.6 * (1 - k) : 0);
  }, m.roof, { thick: 2, steep: 0.6 });
  finial(e, 0, hallC, Math.max(e.topAt(0, hallC, roofLo + 12), roofLo - 1) + 1, 4);
  for (const sa of [-1, 1]) for (const sb of [-1, 1]) hangLamp(e, sa * (hallA + 0.7), hallC + sb * (hallB + 0.7), roofLo - 1);
  for (const sa of [-1, 1]) toro(e, sa * (sw - 1.2), hd + 3, 1, 2);
}

/** Without a shrine the path ends at a small stone hokora flanked by lanterns. */
function hokora(s: Site, p: ToriiP, L: Layout) {
  const st = s.style, e = s.sub(toriiA(p, L.tc), L.bc + 1, { dy: L.R, rot: Math.atan(toriiSlope(p, L.tc)) });
  stepBase(e, rect(0, 0, 3.6, 3.6), 2, { fam: st.base });
  e.shell(rect(0, 0, 1.6, 1.6), 1, 3, 5, (x, y, z) => st.wall(x, y, z));
  e.clearShape(rect(0, 1.4, 0.6, 0.8), 3, 4);
  e.post(0, -0.4, 3, 3, `minecraft:${st.base.full}`);
  e.lamp(0, -0.4, 4);
  pyramidRoof(e, 0, 0, 2.6, 2.6, 6, 0.8, p.finish === 0 ? ROOFS.deepslate_tile! : p.finish === 1 ? st.roof : ROOFS.copper_oxidized!);
  for (const sa of [-1, 1]) toro(e, sa * 3, 5.2, 1, 2);
}
