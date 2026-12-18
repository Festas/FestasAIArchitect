import type { KindSpec } from "./types.js";
import { clamp, tailedCircle } from "./common.js";
import { archTrim, carveOpening, cornice, crenellate, finial, hangLamp, pyramidRoof, spiral, stepBase, windowSlit } from "./parts.js";
import { box2, ellipse, rect, union } from "./shapes.js";
import { ngonPoints } from "./shapes.js";
import type { Site } from "./site.js";

export type ObservatoryP = {
  seed: number; size: number; r: number; h: number; domeR: number; terrace: number; annex: boolean; aw: number; ad: number; slit: number; finish: number;
};

const SLAB = 2;

export const spec: KindSpec<ObservatoryP> = {
  id: "observatory",
  blurb: "domed observatory tower with a dome slit, a telescope, a railed terrace and a low annex",
  size: { min: 20, def: 36, max: 70 },
  resolve(r, size) {
    const rad = r.int("r", 4, 12, clamp(Math.round(size * 0.22), 6, 11));
    const h = r.int("h", 14, 60, clamp(Math.round(size * 0.6 + 6), 18, 38));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, r: rad, h, domeR: rad + 1, terrace: r.int("terrace", 2, 8, clamp(Math.round(size * 0.1), 3, 6)),
      annex: r.bool("annex", 0.8), aw: r.int("aw", 5, 16, clamp(Math.round(size * 0.22), 6, 12)), ad: r.int("ad", 5, 14, clamp(Math.round(size * 0.18), 5, 9)),
      slit: r.int("slit", 1, 2, 1), finish: r.int("finish", 0, 2)
    };
  },
  outline(p) {
    const e = (p.r + p.terrace + 4) * 1.1;
    if (!p.annex) return ngonPoints(0, 0, e, 16);
    return tailedCircle(e, p.aw / 2 + 4, p.r + p.terrace + p.ad + 6, 32);
  },
  height: p => p.h + p.domeR + 6,
  build(s, p) { buildObservatory(s, p); }
};

function buildObservatory(s: Site, p: ObservatoryP): void {
  const st = s.style, { r, domeR } = p, P = SLAB + 1, ri = r - 2;
  const trim = `minecraft:${st.trim.full}`, pane = `minecraft:${st.glass}`;
  const stone = (x: number, y: number, z: number) => st.stone(x, y, z);
  const roofBlock = (x: number, y: number, z: number) => p.finish === 1 ? `minecraft:${st.roof.full}` : p.finish === 2 && y % 3 === 0 ? `minecraft:${st.roof.full}` : `minecraft:${st.roofAlt.full}`;
  const hw = p.aw / 2, b0 = Math.max(0, Math.sqrt(Math.max(0, r * r - Math.min(hw, r) ** 2)) - 1), bb = r + p.terrace + p.ad - 1;
  const yt = Math.max(P + 7, p.h - 3), floorH = clamp(Math.round((yt - P) / Math.max(2, Math.round((yt - P) / 7))), 5, 9);

  // terrace
  const disc = ellipse(0, 0, r + p.terrace + 2);
  stepBase(s, p.annex ? union(disc, box2(-hw - 2, 0, hw + 2, bb + 3)) : disc, SLAB);
  for (let k = 0; k < 4; k++) {
    const t = Math.PI / 4 + k * Math.PI / 2, rr = r + p.terrace - 0.5;
    s.brazier(Math.cos(t) * rr, Math.sin(t) * rr, P);
  }

  // annex first: the tower then clears its own interior
  if (p.annex) {
    const body = box2(-hw, b0, hw, bb);
    s.shell(body, 2, P, P + 5, stone);
    s.fill(body, P + 6, P + 6, stone);
    pyramidRoof(s, 0, (b0 + bb) / 2, hw + 0.5, (bb - b0) / 2 + 0.5, P + 7, 0.8, st.roof);
    s.fill(rect(0, (b0 + bb) / 2, hw + 0.5, (bb - b0) / 2 + 0.5), P + 7, P + 7, roofBlock, 0.5);
    cornice(s, rect(0, (b0 + bb) / 2, hw + 0.5, (bb - b0) / 2 + 0.5), P + 6, st.trim);
    carveOpening(s, 0, bb, "b", 1.5, 4, 3, P, true);
    archTrim(s, 0, bb, "b", 1.5, 4, 1, trim, P);
    for (const sx of [-1, 1]) {
      windowSlit(s, sx * hw, (b0 + bb) / 2, "a", 1, P + 2, P + 3, pane);
      for (const u of [0.35, 0.7]) windowSlit(s, sx * hw, b0 + (bb - b0) * u, "a", 0.7, P + 2, P + 3, pane);
    }
  }

  // tower
  const wall = ellipse(0, 0, r + 0.5);
  s.shell(wall, 2.2, P, yt - 1, (x, y, z) => (y - P) % floorH === 0 && y > P ? trim : stone(x, y, z));
  s.clearShape(ellipse(0, 0, ri + 0.2), P, yt);
  for (let y = P + floorH - 1; y < yt - 1; y += floorH) s.shell(ellipse(0, 0, r + 1.2), 2.4, y, y, trim);
  const rNewel = clamp(ri * 0.4, 1.05, 2.2), sp = spiral(s, 0, 0, ri + 0.5, P, yt, st.body, { n: floorH, rNewel });
  for (let y = P + floorH; y <= yt; y += floorH) {
    s.fill(ellipse(0, 0, ri + 0.5), y, y, (x, yy, z) => st.floor(x, yy, z));
    s.cols(ellipse(0, 0, ri + 0.5), (x, z, a, b) => { if (sp.hole(a, b, y)) s.clear(x, y, z); });
  }
  carveOpening(s, 0, r, "b", 1.5, 4, 3, P, true);
  archTrim(s, 0, r, "b", 1.5, 4, 1, trim, P);
  for (let y = P + 3; y < yt - 2; y += floorH) {
    for (const [da, db] of [[0, -1], [1, 0], [-1, 0], [0, 1]] as const) {
      if (db === 1 && y < P + 4) continue;
      windowSlit(s, da * (r - 0.5), db * (r - 0.5), da === 0 ? "b" : "a", 0.6, y, y + 1, pane);
      windowSlit(s, da * (r - 0.5), db * (r - 0.5), da === 0 ? "b" : "a", 1.6, y + 2, y + 2, trim);
    }
  }

  // instrument deck with a rail and lamp posts
  s.fill(ellipse(0, 0, r + 3), yt, yt, trim);
  s.fill(ellipse(0, 0, r + 2), yt - 1, yt - 1, trim);
  s.cols(ellipse(0, 0, ri + 0.5), (x, z, a, b) => { if (sp.hole(a, b, yt)) s.clear(x, yt, z); });
  cornice(s, ellipse(0, 0, r + 3), yt - 1, st.trim);
  crenellate(s, ellipse(0, 0, r + 3), yt + 1, trim, 2, 1);
  for (let k = 0; k < 4; k++) {
    const t = Math.PI / 4 + k * Math.PI / 2, a = Math.cos(t) * (r + 2), b = Math.sin(t) * (r + 2);
    s.post(a, b, yt + 1, yt + 2, trim);
    s.lamp(a, b, yt + 3);
  }

  // drum, dome and its slit
  const dy = yt + 1, cy = dy + 2, rd = domeR, sw = 0.5 + p.slit;
  const f = (a: number, b: number, y: number) => Math.hypot(a, b, y - cy) - rd;
  const domeBlock = (x: number, y: number, z: number, a: number, b: number) => {
    const rib = Math.atan2(b, a) * 8 / Math.PI, onRib = Math.abs(rib - Math.round(rib)) < 0.06 * (1 + p.finish);
    return onRib ? trim : p.finish === 1 ? `minecraft:${st.roofAlt.full}` : `minecraft:${st.roof.full}`;
  };
  s.shell(ellipse(0, 0, rd), 2, dy, cy - 1, domeBlock);
  s.sdf(-rd - 1, -rd - 1, rd + 1, rd + 1, cy, cy + rd + 1, f, domeBlock, 2.3);
  s.sdfClear(-sw, -1, sw, rd + 2, cy, cy + rd + 1, (a, b, y) => Math.abs(a) <= sw && b >= -1 ? -1 : 1);
  for (const sx of [-1, 1]) windowSlit(s, sx * (rd - 1), 0, "a", 0.6, dy, dy + 1, pane);
  windowSlit(s, 0, -(rd - 1), "b", 0.6, dy, dy + 1, pane);
  // telescope on a pier, aimed up through the slit
  s.post(0, 0, yt + 1, dy + 1, trim);
  const ux = 0.74, uy = 0.67, len = rd + 1, y0t = dy + 3.5;
  s.sdf(-2, -1, 2, rd + 2, dy + 2, cy + rd + 2, (a, b, y) => {
    const k = clamp(b * ux + (y - y0t) * uy, 0, len);
    return Math.hypot(a, b - ux * k, y - y0t - uy * k) - (1.45 - 0.35 * k / len);
  }, `minecraft:${st.dark}`);
  const back = s.topAt(0, -2.5, cy + rd + 2);
  if (back > 0) finial(s, 0, -2.5, back + 1, 4);
  hangLamp(s, 0, -2, cy + rd - 3);
  for (let k = 0; k < 4; k++) {
    const t = Math.PI / 4 + k * Math.PI / 2, a = Math.cos(t) * (r - 1.6), b = Math.sin(t) * (r - 1.6);
    if (!sp.hole(a, b, yt) && !sp.hole(a * 0.8, b * 0.8, yt)) s.lamp(a, b, yt + 1);
  }
}
