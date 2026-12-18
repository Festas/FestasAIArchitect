import type { KindSpec } from "./types.js";
import { clamp, rectOutline } from "./common.js";
import { archTrim, carveOpening, column, cornice, finial, hangLamp, pyramidRoof, stepBase, windowSlit } from "./parts.js";
import { ellipse, minus, poly, rect, type Shape } from "./shapes.js";
import type { Site } from "./site.js";

export type MausoleumP = {
  seed: number; size: number; style: "dome" | "halicarnassus" | "tholos"; hp: number; steps: number; stepH: number; colH: number; wallH: number; domeR: number;
  minarets: boolean; approach: number; finish: number;
};

export const spec: KindSpec<MausoleumP> = {
  id: "mausoleum",
  blurb: "domed, stepped-pyramid or circular tholos tomb on a stepped platform with a portico and an approach stair",
  size: { min: 24, def: 56, max: 100 },
  resolve(r, size) {
    const hot = /sandstone|mesa|prismarine|marble|royal/.test(r.kit.id);
    const style = r.pick("style", ["dome", "halicarnassus", "tholos"] as const, r.rng.weighted(["dome", "halicarnassus", "tholos"] as const, v => v === "dome" ? (hot ? 4 : 2) : v === "halicarnassus" ? 2 : 2));
    const approach = r.int("approach", 4, 24, clamp(Math.round(size * 0.14), 5, 14));
    const hp = r.int("hp", 8, 44, Math.floor((size - approach) / 2) - 4);
    const steps = r.int("steps", 2, 6, r.rng.int(3, 5));
    const wallH = r.int("wallH", 7, 24, clamp(Math.round(hp * 0.9), 8, 20));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, style, hp, steps, stepH: 1, colH: r.int("colH", 5, 16, clamp(Math.round(hp * 0.7), 6, 12)), wallH,
      domeR: r.int("domeR", 4, 30, Math.max(5, Math.round(hp * 0.62))), minarets: r.bool("minarets", style === "dome" ? 0.6 : 0.1), approach, finish: r.int("finish", 0, 2)
    };
  },
  outline: p => {
    const e = p.hp + 4 + (p.minarets ? 4 : 0);
    return rectOutline(-e, -e, e, e + p.approach + 2);
  },
  height: p => p.steps + Math.max(p.wallH, p.colH + 10) + p.domeR + 12,
  build(s, p) { buildMausoleum(s, p); }
};

function buildMausoleum(s: Site, p: MausoleumP): void {
  const st = s.style, hp = p.hp;
  const S = Math.min(p.steps, Math.max(2, Math.floor(hp / 3))), outer = hp + 2, tp = outer - S, P = S + 1;
  const trim = `minecraft:${st.trim.full}`, stone = (x: number, y: number, z: number) => st.stone(x, y, z);
  const roofBlock = (x: number, y: number, z: number) => p.finish === 1 ? `minecraft:${st.roof.full}` : p.finish === 2 && y % 4 === 0 ? `minecraft:${st.roof.full}` : st.stone(x, y, z);
  const podium = p.style === "tholos" ? ellipse(0, 0, outer) : rect(0, 0, outer, outer);

  stepBase(s, podium, S);
  approachWay(s, p, outer);
  for (const sa of [-1, 1]) for (const sb of [-1, 1]) s.brazier(sa * (tp - 1.5), sb * (tp - 1.5), P);

  if (p.style === "dome") domed(s, p, tp, P, stone, roofBlock, trim);
  else if (p.style === "halicarnassus") stepped(s, p, tp, P, stone, roofBlock, trim);
  else tholos(s, p, tp, P, stone, roofBlock, trim);

  if (p.minarets) for (const sa of [-1, 1]) for (const sb of [-1, 1]) minaret(s, p, sa * (outer + 2.6), sb * (outer + 2.6), S);
}

/** Paved processional way with lamp posts and a pair of obelisks at its far end. */
function approachWay(s: Site, p: MausoleumP, outer: number): void {
  const st = s.style, trim = `minecraft:${st.trim.full}`, len = p.approach;
  const way = rect(0, outer + 0.5 + len / 2, 3.5, len / 2 + 0.5);
  s.foundation(way);
  s.fill(way, 0, 0, (x, y, z) => st.floor(x, y, z));
  for (let k = 2; k <= len; k += 4) {
    for (const sx of [-1, 1]) {
      const b = outer + k, a = sx * 5;
      s.post(a, b, 0, 3, trim);
      s.lamp(a, b, 4);
    }
  }
  for (const sx of [-1, 1]) {
    const a = sx * 7.5, b = outer + len - 1;
    s.foundation(rect(a, b, 2, 2));
    s.fill(rect(a, b, 2, 2), 0, 1, (x, y, z) => st.stone(x, y, z));
    s.fill(rect(a, b, 1.2, 1.2), 2, 8, trim);
    pyramidRoof(s, a, b, 1.2, 1.2, 9, 1.6, st.trim);
    s.foundation(rect(a, b - 2.6, 1.5, 1.5));
    s.post(a, b - 2.6, 0, 0, trim);
    s.lamp(a, b - 2.6, 1);
  }
}

const octagon = (h: number, c: number): Shape => poly([[-h + c, -h], [h - c, -h], [h, -h + c], [h, h - c], [h - c, h], [-h + c, h], [-h, h - c], [-h, -h + c]]);

function tomb(s: Site, P: number, ceiling: number): void {
  const st = s.style, dais = rect(0, 0, 4.5, 3.5);
  s.fill(dais, P, P, `minecraft:${st.body.full}`);
  s.fill(rect(0, 0, 2.5, 1.2), P + 1, P + 1, `minecraft:${st.trim.full}`);
  s.fill(rect(0, 0, 2.5, 1.2), P + 2, P + 2, st.slab(st.trim, "bottom"));
  for (const [a, b] of [[-3.5, -2.5], [3.5, -2.5], [-3.5, 2.5], [3.5, 2.5]] as const) s.lamp(a, b, P + 1);
  void ceiling;
}

function domed(s: Site, p: MausoleumP, tp: number, P: number, stone: (x: number, y: number, z: number) => string, roofBlock: (x: number, y: number, z: number) => string, trim: string): void {
  const st = s.style, hb = Math.max(5, tp - 4), H = p.wallH;
  const ch = Math.max(1.5, hb * 0.28), oct = octagon(hb, ch);
  const rr = Math.max(4, Math.min(p.domeR, hb - 1)), top = P + H;
  const pane = `minecraft:${st.glass}`;
  s.shell(oct, 2, P, top - 1, stone);
  s.fill(oct, top, top, stone);
  cornice(s, oct, top - 1, st.trim);
  s.clearShape(ellipse(0, 0, rr - 2), top, top);
  // arched iwans: the front one is the door, the others are glazed
  for (const [da, db] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
    const axis = da === 0 ? "b" : "a", ca = da * hb, cb = db * hb, hw = hb >= 9 ? 2.5 : 1.5, ah = Math.min(H - 3, 6 + Math.floor(hb / 4));
    archTrim(s, ca, cb, axis, hw, ah, 1, trim, P);
    if (da === 0 && db === 1) carveOpening(s, ca, cb, axis, hw, ah, 3, P, true);
    else windowSlit(s, ca, cb, axis, hw, P + 2, P + ah - 1, pane);
  }
  for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) s.post(a * (hb - ch / 2), b * (hb - ch / 2), P, top, trim);
  tomb(s, P, top);
  // drum and dome
  const dy = top + 1, cy = dy + 3, f = (a: number, b: number, y: number) => Math.hypot(a, b, y - cy) - rr;
  s.shell(ellipse(0, 0, rr), 2, dy, cy - 1, roofBlock);
  for (const [da, db] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) windowSlit(s, da * (rr - 1), db * (rr - 1), da === 0 ? "b" : "a", 1, dy + 1, dy + 2, pane);
  s.sdf(-rr - 1, -rr - 1, rr + 1, rr + 1, cy, cy + rr + 1, f, roofBlock, 2.4);
  const apex = s.topAt(0, 0, cy + rr + 2);
  if (apex > 0) finial(s, 0, 0, apex + 1, 6);
  hangLamp(s, 0, 0, cy + rr - 3);
  if (hb >= 9) for (const sa of [-1, 1]) for (const sb of [-1, 1]) {
    const ca = sa * (hb - ch / 2 - 1.8), cb = sb * (hb - ch / 2 - 1.8);
    for (const [oa, ob] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]] as const) s.post(ca + oa, cb + ob, top + 1, top + 3, trim);
    s.sdf(ca - 4, cb - 4, ca + 4, cb + 4, top + 4, top + 8, (a, b, y) => Math.hypot(a - ca, b - cb, y - (top + 4)) - 3.2, roofBlock, 2.2);
    s.post(ca, cb, top + 7, top + 8, trim);
  }
}

function stepped(s: Site, p: MausoleumP, tp: number, P: number, stone: (x: number, y: number, z: number) => string, roofBlock: (x: number, y: number, z: number) => string, trim: string): void {
  const st = s.style, hc = Math.max(6, tp - 2), ch = Math.max(3, hc - 4), colH = p.colH, yc = P + colH;
  const n = Math.max(3, Math.round(hc * 2 / 3.2)), step = hc * 2 / n;
  s.shell(rect(0, 0, ch, ch), 2, P, yc + 1, stone);
  for (let i = 0; i <= n; i++) {
    const u = -hc + i * step;
    column(s, u, -hc, P, yc, { fam: st.trim });
    column(s, u, hc, P, yc, { fam: st.trim });
    if (i > 0 && i < n) { column(s, -hc, u, P, yc, { fam: st.trim }); column(s, hc, u, P, yc, { fam: st.trim }); }
  }
  const band = rect(0, 0, hc + 2, hc + 2);
  s.shell(band, 3, yc + 1, yc + 1, trim);
  s.fill(band, yc + 2, yc + 2, (x, y, z) => st.n(x, y, z) < 0.18 ? st.dark : stone(x, y, z));
  s.fill(rect(0, 0, hc + 1.5, hc + 1.5), yc + 3, yc + 3, roofBlock);
  cornice(s, rect(0, 0, hc + 2, hc + 2), yc + 3, st.trim);
  const lo = yc + 6, ha = hc - 1.5;
  s.fill(rect(0, 0, ha, ha), yc + 4, lo, roofBlock);
  pyramidRoof(s, 0, 0, ha, ha, lo, clamp(p.domeR / ha, 0.5, 1.6), st.base);
  const apex = s.topAt(0, 0, lo + p.domeR + 6);
  if (apex > 0) { s.fill(rect(0, 0, 1.6, 1.6), apex + 1, apex + 2, trim); finial(s, 0, 0, apex + 3, 5); }
  // door, glazed slits and the tomb
  carveOpening(s, 0, ch, "b", 2, Math.min(colH - 1, 6), 3, P, false);
  archTrim(s, 0, ch, "b", 2, Math.min(colH - 1, 6), 1, trim, P);
  for (const [da, db] of [[0, -1], [1, 0], [-1, 0]] as const) windowSlit(s, da * ch, db * ch, da === 0 ? "b" : "a", 1, P + 2, P + 3, `minecraft:${st.glass}`);
  tomb(s, P, yc);
  hangLamp(s, 0, 0, yc);
  for (const [a, b] of [[-ch + 3, -ch + 3], [ch - 3, -ch + 3], [-ch + 3, ch - 3], [ch - 3, ch - 3]] as const) hangLamp(s, a, b, yc + 1);
}

function tholos(s: Site, p: MausoleumP, tp: number, P: number, stone: (x: number, y: number, z: number) => string, roofBlock: (x: number, y: number, z: number) => string, trim: string): void {
  const st = s.style, rc = Math.max(6, tp - 2), cr = Math.max(3, rc - 3.5), colH = p.colH, yc = P + colH;
  const n = Math.max(8, Math.round(2 * Math.PI * rc / 3.3)), dr = clamp(Math.round(cr * 0.35), 3, 9), yd = yc + 7 + dr;
  s.shell(ellipse(0, 0, cr), 2, P, yd, stone);
  for (let i = 0; i < n; i++) {
    const t = Math.PI / 2 + (i + 0.5) * 2 * Math.PI / n;
    column(s, Math.cos(t) * rc, Math.sin(t) * rc, P, yc, { fam: st.trim });
  }
  const disc = ellipse(0, 0, rc + 1.7);
  s.fill(minus(disc, ellipse(0, 0, rc - 1.5)), yc + 1, yc + 1, trim);
  s.fill(ellipse(0, 0, rc + 2.4), yc + 2, yc + 2, (x, y, z) => st.n(x, y, z) < 0.18 ? st.dark : stone(x, y, z));
  cornice(s, ellipse(0, 0, rc + 2.2), yc + 3, st.trim);
  s.fill(ellipse(0, 0, rc + 1.7), yc + 3, yc + 3, roofBlock);
  const R = rc + 1.5, ring = minus(ellipse(0, 0, R), ellipse(0, 0, cr + 0.8));
  s.skin(ring, yc + 4, (a, b) => yc + 4 + (R - Math.hypot(a, b)) * 0.6, st.roof, { thick: 2 });
  s.fill(ellipse(0, 0, cr + 1.4), yd - 2, yd - 2, trim, -3.4);
  cornice(s, ellipse(0, 0, cr + 1.2), yd - 1, st.trim);
  s.fill(ellipse(0, 0, cr + 0.8), yd, yd, trim);
  const lo = yd + 1, rd = cr + 1, dh = Math.max(5, Math.round(Math.min(p.domeR, rd * 0.85)));
  s.skin(ellipse(0, 0, rd), lo, (a, b) => lo + dh * Math.sqrt(Math.max(0, 1 - (a * a + b * b) / (rd * rd))), st.roof, { thick: 2 });
  const apex = s.topAt(0, 0, lo + dh + 2);
  if (apex > 0) finial(s, 0, 0, apex + 1, 6);
  carveOpening(s, 0, cr, "b", 2, Math.min(colH - 1, 6), 3, P, true);
  archTrim(s, 0, cr, "b", 2, Math.min(colH - 1, 6), 1, trim, P);
  for (const t of [0, Math.PI, -Math.PI / 2]) windowSlit(s, Math.cos(t) * (cr - 1), Math.sin(t) * (cr - 1), Math.abs(Math.cos(t)) > 0.5 ? "a" : "b", 1, P + 2, P + 3, `minecraft:${st.glass}`);
  for (let k = 0; k < 8; k++) {
    const t = Math.PI / 8 + k * Math.PI / 4, ca = Math.cos(t) * (cr - 0.5), cb = Math.sin(t) * (cr - 0.5);
    windowSlit(s, ca, cb, Math.abs(ca) > Math.abs(cb) ? "a" : "b", 0.7, yc + 6, yd - 2, `minecraft:${st.glass}`);
  }
  tomb(s, P, yc);
  hangLamp(s, 0, 0, yd - 1);
}

/** Slender ground-standing minaret with two balconies and a domed cap. */
function minaret(s: Site, p: MausoleumP, ca: number, cb: number, S: number): void {
  const st = s.style, trim = `minecraft:${st.trim.full}`, mh = S + 1 + Math.round(p.wallH * 1.05) + Math.round(p.domeR * 0.8);
  s.foundation(ellipse(ca, cb, 3.4));
  s.fill(ellipse(ca, cb, 3.4), 0, 2, (x, y, z) => st.stone(x, y, z));
  for (let y = 3; y <= mh; y++) {
    const r = 2.4 - 0.7 * y / mh;
    s.fill(ellipse(ca, cb, r), y, y, y % 6 === 0 ? trim : (x, yy, z) => st.stone(x, yy, z));
  }
  for (const f of [0.55, 0.85]) {
    const y = Math.round(mh * f);
    s.fill(ellipse(ca, cb, 3.7), y, y, trim);
    s.fill(minus(ellipse(ca, cb, 3.7), ellipse(ca, cb, 2.6)), y + 1, y + 1, s.slabOf(st.trim, "bottom"));
  }
  const cy = mh + 1;
  s.sdf(ca - 3.5, cb - 3.5, ca + 3.5, cb + 3.5, cy, cy + 3, (a, b, y) => Math.hypot(a - ca, b - cb, y - cy) - 2.6, trim);
  s.post(ca, cb, cy + 3, cy + 4, trim);
  s.glowAt(ca, cb, cy + 5);
}
