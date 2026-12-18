import type { KindSpec } from "./types.js";
import { clamp, rectOutline } from "./common.js";
import { archTrim, battered, batterInset, carveOpening, cornice, crenellate, finial, flag, hangBanner, hangLamp, pyramidRoof, slitAt, spiral } from "./parts.js";
import { box2, ellipse, rect } from "./shapes.js";
import type { Site } from "./site.js";

export type GateP = {
  seed: number; size: number; style: "towers" | "pylon" | "arch"; span: number; tw: number; depth: number; towerH: number; wallH: number; roofKind: "cone" | "hip" | "battlement";
  portcullis: boolean; finish: number;
};
/** What the builder reads; `half` is the half length of the whole gate including its wall stubs (0 for none). */
export type GateCfg = Omit<GateP, "seed" | "size"> & { half: number };

export interface GateLay {
  o: number; hd: number; hw: number; cT: number; outer: number; ext: number; H: number; D: number; archH: number; floorH: number; rise: number; top: number;
}

const roofRise = (kind: GateCfg["roofKind"], ra: number, rb: number) => kind === "cone" ? Math.ceil(Math.min(ra, rb) * 1.7) + 1 : Math.ceil(Math.min(ra, rb) * 0.9) + 1;

/** All the measures of a gate: passage half width o, half depth hd, tower half width hw and centre cT, heights. */
export function gateLayout(g: GateCfg): GateLay {
  const o = (g.span - 1) / 2, hd = (g.depth - 1) / 2;
  const hw = g.style === "pylon" ? g.tw + 2 : g.tw;
  const cT = o + 1 + hw, outer = o + 1 + 2 * hw, ext = Math.max(outer, g.half);
  const H = g.towerH, floorH = 6;
  let D: number, archH: number, rise = 0, top: number;
  if (g.style === "pylon") {
    D = Math.round(H * 0.55);
    archH = clamp(Math.round(H * 0.4), 6, D - 4);
    top = H + 12;
  } else if (g.style === "arch") {
    archH = clamp(Math.round(g.span * 1.3) + 2, g.span, H - 10);
    D = archH + 6;
    top = D + 5 + 9;
  } else {
    D = clamp(Math.round(H * 0.72), 8, H - 4);
    archH = clamp(Math.round(g.span * 1.4), g.span, D - 3);
    rise = g.roofKind === "battlement" ? 0 : roofRise(g.roofKind, hw + 1, hd + 1);
    top = g.roofKind === "battlement" ? H + 7 : H + 1 + rise + (g.roofKind === "cone" ? 5 : 2);
  }
  return { o, hd, hw, cT, outer, ext, H, D, archH, floorH, rise, top };
}

export const spec: KindSpec<GateP> = {
  id: "gatehouse",
  blurb: "ceremonial gate: twin towers with a high arch, machicolated bridge and curtain wall stubs, or an Egyptian pylon / triumphal arch",
  size: { min: 24, def: 56, max: 100 },
  resolve(r, size) {
    const east = /sandstone|mesa/.test(r.kit.id);
    const style = r.pick("style", ["towers", "pylon", "arch"] as const, r.rng.chance(east ? 0.5 : 0.1) ? "pylon" : r.rng.chance(0.2) ? "arch" : "towers");
    const span = r.odd("span", 5, 13, style === "pylon" ? 7 : r.rng.int(2, 4) * 2 + 1);
    const o = (span - 1) / 2, wide = style === "pylon" ? 2 : 0;
    const twMax = Math.max(3, Math.floor((size / 2 - o - 1) / 2) - wide);
    const tw = Math.min(r.int("tw", 3, 10, clamp(Math.round(size * 0.1) + 2, 4, 8)), twMax);
    const depth = r.odd("depth", 9, 21, clamp(Math.round(size * 0.2), 9, 15));
    const towerH = r.int("towerH", 16, 56, clamp(Math.round(size * 0.45) + 6, 16, 40));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, style, span, tw, depth, towerH, wallH: r.int("wallH", 6, 14, r.rng.int(7, 11)),
      roofKind: r.pick("roofKind", ["cone", "hip", "battlement"] as const), portcullis: r.bool("portcullis", 0.7), finish: r.int("finish", 0, 2)
    };
  },
  outline(p) {
    const L = gateLayout({ ...p, half: Math.floor(p.size / 2) });
    return rectOutline(-(L.ext + 3), -(L.hd + 4), L.ext + 3, L.hd + 4);
  },
  height: p => gateLayout({ ...p, half: Math.floor(p.size / 2) }).top,
  build(s, p) { buildGate(s, { ...p, half: Math.floor(p.size / 2) }); }
};

/** Draw a gate in the frame of `s`: centred on the origin, passage along b, outer face towards +b. */
export function buildGate(s: Site, g: GateCfg): void {
  const L = gateLayout(g);
  if (g.style === "pylon") pylon(s, g, L);
  else if (g.style === "arch") triumphal(s, g, L);
  else twinTowers(s, g, L);
}

/** Does the opening cut by `carveOpening` (round arch of half width o and height h from y = 1) include the cell (a, y)? */
const inArch = (a: number, y: number, o: number, h: number) => {
  const dy = y - (1 + (h - o) - 0.5);
  return dy <= 0 ? Math.abs(a) <= o + 0.5 : Math.hypot(a, dy) <= o + 0.45;
};

function wallStubs(s: Site, g: GateCfg, L: GateLay, masonry: (x: number, y: number, z: number) => string) {
  const st = s.style;
  if (L.ext <= L.outer) return;
  for (const sd of [-1, 1]) {
    const stub = sd > 0 ? box2(L.outer, -1, L.ext, 1) : box2(-L.ext, -1, -L.outer, 1);
    s.fill(stub, 1, g.wallH - 1, masonry);
    s.fill(stub, g.wallH, g.wallH, (x, y, z) => st.floor(x, y, z));
    crenellate(s, stub, g.wallH + 1, masonry, 1, 1);
    for (let k = 4; k < L.ext - L.outer - 1; k += 8) s.lamp(sd * (L.outer + 1 + k), 0, g.wallH + 1);
  }
}

function passage(s: Site, g: GateCfg, L: GateLay) {
  const { o, hd, archH } = L, st = s.style;
  carveOpening(s, 0, 0, "b", o, archH, hd + 2, 1, true);
  for (const sb of [-1, 1]) archTrim(s, 0, sb * hd, "b", o, archH, 0.5, (x, y, z) => st.stone(x, y, z));
  if (g.portcullis) {
    for (let y = archH; y >= archH - 3; y--) {
      for (let a = -o; a <= o; a++) if (inArch(a, y, o, archH) && s.hasAt(a, hd - 2, y + 1)) s.at(a, hd - 2, y, "minecraft:iron_bars");
    }
  }
  for (const b of [-hd + 2, 0, hd - 2]) hangLamp(s, 0, b, archH - 1 + (s.hasAt(0, b, archH) ? 0 : 1));
}

function twinTowers(s: Site, g: GateCfg, L: GateLay) {
  const st = s.style, { o, hd, hw, cT, H, D, floorH } = L;
  const trim = `minecraft:${st.trim.full}`, pane = `minecraft:${st.glass}`, floor = (x: number, y: number, z: number) => st.floor(x, y, z);
  const masonry = (x: number, y: number, z: number) => g.finish === 1 && y > 8 && y < H ? st.wall(x, y, z) : g.finish === 2 && y % floorH === 0 ? trim : st.stone(x, y, z);
  s.foundation(rect(0, 0, L.ext + 1, hd + 1));
  s.fill(rect(0, 0, L.ext, hd), 0, 0, floor);
  wallStubs(s, g, L, masonry);

  const floors = Math.max(1, Math.floor((H - 2) / floorH)), color = st.palette[0]!;
  for (const sd of [-1, 1]) {
    const ca = sd * cT, body = rect(ca, 0, hw, hd), inner = rect(ca, 0, hw - 1, hd - 1);
    s.cols(rect(ca, 0, hw + 1, hd + 1), (x, z, a, b, d) => {
      if (body.sd(a, b) <= 0) return;
      s.put(x, 0, z, st.stone(x, 0, z));
      const [da, db] = [-(a - ca) * (Math.abs(a - ca) > hw ? 1 : 0), -b * (Math.abs(b) > hd ? 1 : 0)];
      s.stairCol(x, 1, z, st.body, da, db);
    });
    s.shell(body, 1, 1, H - 1, masonry);
    for (let f = 1; f <= floors; f++) s.fill(inner, f * floorH, f * floorH, floor);
    for (const sa of [-1, 1]) for (const sb of [-1, 1]) s.post(ca + sa * hw, sb * hd, 1, H - 1, trim);
    if (hw >= 3) {
      const rs = 2.4, sp = spiral(s, ca, 0, rs, 1, H - 1, st.body, { n: floorH, rNewel: 1.5 });
      const disc = ellipse(ca, 0, rs);
      for (let f = 1; f <= floors; f++) s.cols(disc, (x, z, a, b) => { if (sp.hole(a, b, f * floorH)) s.clear(x, f * floorH, z); });
    }
    for (let f = 0; f < floors; f++) {
      const y = f * floorH + 3;
      slitAt(s, ca, hd, y, pane, 2); slitAt(s, ca, -hd, y, pane, 2); slitAt(s, ca + sd * hw, 0, y, pane, 2);
    }
    for (let y = floorH + 2; y < H - 3; y += floorH) { hangBanner(s, ca, hd + 1, y, color, 0, 1); hangBanner(s, ca, -hd - 1, y, color, 0, -1); }
    // roof
    s.fill(rect(ca, 0, hw + 1, hd + 1), H, H, (x, y, z) => st.stone(x, y, z));
    cornice(s, rect(ca, 0, hw + 1, hd + 1), H - 1, st.trim, true);
    if (g.roofKind === "battlement") {
      crenellate(s, rect(ca, 0, hw + 1, hd + 1), H + 1, masonry, 1, 1);
      flag(s, ca, 0, H + 1, 5, color, sd, 0);
      for (const sa of [-1, 1]) for (const sb of [-1, 1]) s.lamp(ca + sa * (hw - 1), sb * (hd - 1), H + 1);
    } else {
      pyramidRoof(s, ca, 0, hw + 1, hd + 1, H + 1, g.roofKind === "cone" ? 1.7 : 0.9, st.roof);
      if (g.roofKind === "cone") finial(s, ca, 0, H + Math.floor(0.4 + Math.min(hw + 1, hd + 1) * 1.7), 4);
    }
    // doorway to the stair from the passage
    s.clearAt(sd * (o + 1), 0, 1); s.clearAt(sd * (o + 1), 0, 2);
  }

  // bridge between the towers with machicolated galleries
  const bridge = box2(-o - 1, -hd, o + 1, hd);
  s.fill(bridge, 1, D - 1, masonry);
  s.fill(bridge, D, D, floor);
  crenellate(s, bridge, D + 1, masonry, 1, 1);
  for (const sb of [-1, 1]) for (let a = -o + 1; a <= o - 1; a += 3) s.lamp(a, sb * (hd - 1), D + 1);
  passage(s, g, L);
  // heraldry above the arch
  for (const sb of [-1, 1]) for (let k = -1; k <= 1; k += 2) hangBanner(s, k * Math.min(o, 3), sb * (hd + 1), L.archH + 3, st.palette[1]!, 0, sb);
}

function pylon(s: Site, g: GateCfg, L: GateLay) {
  const st = s.style, { o, hd, hw, cT, H, D, archH } = L;
  const trim = `minecraft:${st.trim.full}`, floor = (x: number, y: number, z: number) => st.floor(x, y, z);
  const masonry = (x: number, y: number, z: number) => g.finish === 2 && y % 6 === 0 ? trim : st.stone(x, y, z);
  s.foundation(rect(0, 0, L.ext + 1, hd + 1));
  s.fill(rect(0, 0, L.ext, hd), 0, 0, floor);
  wallStubs(s, g, L, masonry);
  const rate = 0.1, top = H - 2;
  for (const sd of [-1, 1]) {
    const ca = sd * cT;
    battered(s, ca, 0, hw, hd, 1, top, rate, masonry, st.body, 3);
    const inset = batterInset(top, 1, rate, 3), ha = hw - inset, hb = hd - inset;
    s.fill(rect(ca, 0, ha, hb), top + 1, top + 1, masonry);
    cornice(s, rect(ca, 0, ha + 1, hb + 1), top + 1, st.trim, true);
    s.fill(rect(ca, 0, ha + 1, hb + 1), top + 2, top + 2, trim);
    s.fill(rect(ca, 0, ha - 1, hb - 1), top + 3, top + 3, trim);
    for (const sa of [-1, 1]) for (const sb of [-1, 1]) flag(s, ca + sa * (ha - 1), sb * (hb - 1), top + 3, 8, st.palette[(sa + sb + 2) % 3]!, sd, 0);
    for (let y = 8; y < top - 4; y += 7) {
      const e = batterInset(y, 1, rate, 3);
      for (const sb of [-1, 1]) for (const dx of [-1, 1]) hangBanner(s, ca + dx * Math.round(hw / 2.4), sb * (hd - e + 1), y, st.palette[1]!, 0, sb);
    }
  }
  // lintel block over the doorway
  const bridge = box2(-o - 1, -hd + 1, o + 1, hd - 1);
  s.fill(bridge, 1, D - 1, masonry);
  cornice(s, box2(-o - 1, -hd, o + 1, hd), D, st.trim, true);
  s.fill(box2(-o - 1, -hd + 1, o + 1, hd - 1), D, D, trim);
  carveOpening(s, 0, 0, "b", o, archH, hd + 2, 1, false);
  for (const sb of [-1, 1]) {
    s.fill(box2(-o - 1, sb * hd, o + 1, sb * hd), archH + 1, archH + 1, trim);
    for (const sa of [-1, 1]) s.post(sa * (o + 1), sb * hd, 1, archH, trim);
  }
  for (const b of [-hd + 2, 0, hd - 2]) hangLamp(s, 0, b, archH);
}

function triumphal(s: Site, g: GateCfg, L: GateLay) {
  const st = s.style, { o, hd, hw, cT, outer, D, archH } = L;
  const trim = `minecraft:${st.trim.full}`, floor = (x: number, y: number, z: number) => st.floor(x, y, z);
  const masonry = (x: number, y: number, z: number) => g.finish === 2 && y % 5 === 0 ? trim : st.stone(x, y, z);
  s.foundation(rect(0, 0, L.ext + 1, hd + 1));
  s.fill(rect(0, 0, L.ext, hd), 0, 0, floor);
  wallStubs(s, g, L, masonry);
  const body = box2(-outer, -hd, outer, hd);
  s.fill(body, 1, D - 1, masonry);
  // cornice, attic and crown
  cornice(s, rect(0, 0, outer + 1, hd + 1), D - 1, st.trim, true);
  s.fill(rect(0, 0, outer + 1, hd + 1), D, D, trim);
  const attic = rect(0, 0, outer - 1, hd - 1);
  s.fill(attic, D + 1, D + 4, masonry);
  for (const sb of [-1, 1]) for (let a = -outer + 3; a <= outer - 3; a++) if (Math.abs(a) > 1) s.at(a, sb * (hd - 1), D + 3, st.stone(a, D + 3, sb)) ;
  cornice(s, rect(0, 0, outer, hd), D + 5, st.trim, true);
  s.fill(rect(0, 0, outer, hd), D + 5, D + 5, trim);
  // statue group: pedestal with a column topped by a glowing finial, flanked by two lower ones
  for (const k of [-1, 0, 1]) {
    const a = k * Math.max(4, Math.round(outer / 2.2)), h = k === 0 ? 8 : 5;
    s.fill(box2(a - 1, -1, a + 1, 1), D + 6, D + 6, trim);
    s.post(a, 0, D + 7, D + 5 + h, st.shaft);
    s.post(a, 0, D + 6 + h, D + 6 + h, trim);
    s.glowAt(a, 0, D + 7 + h);
  }
  // engaged columns on both faces and openings
  const mid = clamp(D - 3, 6, D - 3);
  for (const sb of [-1, 1]) for (const a of [-(o + 1), o + 1, -outer, outer]) {
    s.post(a, sb * (hd + 1), 1, mid, (x, y, z) => y === 1 || y === mid ? trim : st.shaft);
    s.stairAt(a, sb * (hd + 1), mid + 1, st.trim, 0, -sb, "top");
  }
  carveOpening(s, 0, 0, "b", o, archH, hd + 2, 1, true);
  for (const sb of [-1, 1]) archTrim(s, 0, sb * hd, "b", o, archH, 0.5, trim);
  if (hw >= 3) for (const sd of [-1, 1]) {
    const h = Math.max(4, archH - 4), ca = sd * cT;
    carveOpening(s, ca, 0, "b", 1, h, hd + 2, 1, true);
    for (const sb of [-1, 1]) archTrim(s, ca, sb * hd, "b", 1, h, 0.5, trim);
  }
  for (const b of [-hd + 2, hd - 2]) hangLamp(s, 0, b, archH - 1 + (s.hasAt(0, b, archH) ? 0 : 1));
  for (const sb of [-1, 1]) for (const k of [-1, 1]) hangBanner(s, k * (o + 3), sb * (hd + 1), mid - 3, st.palette[0]!, 0, sb);
}
