import { FAMILIES, ROOFS, mixAt } from "../materials.js";
import type { KindSpec } from "./types.js";
import { clamp, tailedCircle } from "./common.js";
import { archTrim, carveOpening, cornice, finial, hangLamp, spiral, type Spiral } from "./parts.js";
import { ellipse, ngonPoints, rect, union } from "./shapes.js";
import type { Site } from "./site.js";
import { anchorInterior, corbelRing, polar, ring, slit, tapered, towerPlan } from "./f_helpers.js";

export type LighthouseP = {
  seed: number; size: number; r: number; h: number; top: number; bands: number; house: boolean; hw: number; hd: number; round: boolean; finish: number;
  /** Painted bands as horizontal rings or as a spiral. */
  stripe: "ring" | "spiral";
  /** Low sea wall with lamps round the rocky deck. */
  sea: boolean;
};

const LH = 4, WALL_H = 4;

/** Vertical layout shared by `height` and the builder. */
function layout(p: LighthouseP) {
  const Dk = 3, thick = p.r >= 8 ? 2 : 1;
  const nf = clamp(Math.round((p.h - Dk) / 7), 3, 12), n = Math.max(5, Math.round((p.h - Dk) / nf)), YT = Dk + n * nf;
  const rT = p.top + 0.5, R0 = p.r + 0.5;
  // whole-block steps at the storey joints give clean stair rings instead of scattered stairs
  const steps = Math.max(1, Math.round(R0 - rT)), rBase = rT + steps;
  const rad = (y: number) => rBase - Math.round(clamp(Math.floor((y - Dk - 1) / n), 0, nf - 1) * steps / Math.max(1, nf - 1)) + (y - Dk <= 2 ? 1 : 0);
  const plate = YT + LH + 1, domeH = Math.max(3, Math.round(rT) + 1), top = plate + domeH + 4;
  const hw = p.hw, hd = p.hd, bh0 = p.r - 0.5, bh1 = bh0 + 2 * hd, bm = bh0 + hd;
  const lo = Dk + WALL_H + 1, slope = Math.min(0.8, 5 / (hw + 1));
  const roofAt = (a: number) => lo + 0.6 + (hw + 1 - Math.abs(a)) * slope;
  return { Dk, thick, nf, n, YT, rT, R0, rad, plate, domeH, top, hw, hd, bh0, bh1, bm, lo, roofAt, slope };
}
type Layout = ReturnType<typeof layout>;

export const spec: KindSpec<LighthouseP> = {
  id: "lighthouse",
  blurb: "tapered banded lighthouse tower with a gallery, glowing lamp room, domed cap and a keeper's house at its foot",
  size: { min: 24, def: 50, max: 100 },
  resolve(r, size) {
    const rad = r.int("r", 5, 11, clamp(Math.round(size * 0.13), 5, 9));
    const h = r.int("h", 26, 90, clamp(Math.round(size * 0.9 + 6), 28, 70));
    const top = Math.max(3, Math.round(rad * r.num("topRatio", 0.5, 0.72, r.rng.range(0.55, 0.7))));
    const house = r.bool("house", 0.85);
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, r: rad, h, top, bands: r.int("bands", 0, 6, r.rng.int(0, 5)), house,
      hw: r.int("hw", 4, 14, clamp(Math.round(rad * 0.8), 4, 8)), hd: r.int("hd", 4, 12, clamp(Math.round(rad * 0.75), 4, 7)), round: r.bool("round", 0.8), finish: r.int("finish", 0, 2),
      stripe: r.pick("stripe", ["ring", "spiral"] as const), sea: r.bool("sea", 0.7)
    };
  },
  outline(p) {
    const e = (p.r + 6) * 1.09;
    if (!p.house) return ngonPoints(0, 0, e, 16);
    return tailedCircle(e, p.hw + 3, p.r + 2 * p.hd + 3, 32);
  },
  height: p => layout(p).top,
  build
};

function build(s: Site, p: LighthouseP) {
  const st = s.style, L = layout(p), { Dk, thick, n, nf, YT, rad, hw } = L, round = p.round;
  const planAt = (y: number) => towerPlan(round, rad(y));
  const floorYs = Array.from({ length: nf }, (_, k) => Dk + (k + 1) * n);
  const isFloor = new Set(floorYs);
  const paint = p.finish === 0 ? "red_concrete" : p.finish === 1 ? "black_concrete" : st.trim.full;
  const fam = p.finish === 2 ? st.body : FAMILIES.smooth_quartz!;
  const rock = (x: number, y: number, z: number) => {
    const u = st.n(x, y, z);
    return u < 0.6 ? st.body.full : u < 0.82 ? ((y - Dk) % 3 === 0 ? st.trim.full : st.base.full) : u < 0.94 ? st.trim.full : st.rubble(x, y, z);
  };
  const plaster = (x: number, y: number, z: number) => p.finish === 2 ? rock(x, y, z) : mixAt([{ block: "white_concrete", w: 7 }, { block: "smooth_quartz", w: 2 }, { block: "quartz_block", w: 1 }], st.n(x, y, z));
  const sh = Math.max(2, (YT - Dk) / (2 * Math.max(1, p.bands)));
  const banded = (y: number, a: number, b: number) => {
    if (p.bands === 0) return false;
    const v = (y - Dk) / sh + (p.stripe === "spiral" ? Math.atan2(b, a) / Math.PI : 0);
    return ((Math.floor(v) % 2) + 2) % 2 === 1;
  };
  const wall = (x: number, y: number, z: number, a: number, b: number): string => {
    const j = y - Dk;
    if (j <= 3) return mixAt([{ block: st.base.full, w: 5 }, { block: st.body.full, w: 3 }, { block: st.rubble(x, y, z), w: 2 }], st.n(x, y, z));
    if (isFloor.has(y)) return st.trim.full;
    return banded(y, a, b) ? paint : plaster(x, y, z);
  };

  rockyBase(s, p, L, rock);
  if (p.house) keepersHouse(s, p, L, rock);
  s.clearShape(planAt(Dk + 1), Dk + 1, YT);

  tapered(s, { y0: Dk + 1, y1: YT, rad, plan: rho => towerPlan(round, rho), thick, block: wall, fam: st.trim });
  for (const y of floorYs) {
    const shape = planAt(y);
    s.fill(shape, y, y, (x, yy, z, a, b) => shape.sd(a, b) > -1 ? st.trim.full : st.floor(x, yy, z));
  }
  const rIn = rad(YT) - thick - 0.3;
  let sp: Spiral | undefined;
  if (rIn >= 2.1) {
    sp = spiral(s, 0, 0, rIn, Dk + 1, YT, st.base, { n, rNewel: 1.05, start: Math.PI / 2 + 0.06 });
    const hole = sp.hole;
    for (const y of floorYs) s.cols(ellipse(0, 0, rIn), (x, z, a, b) => { if (hole(a, b, y)) s.clear(x, y, z); });
  }
  windows(s, p, L, planAt, sp);
  entry(s, p, L);
  gallery(s, p, L);
  lanternRoom(s, p, L);
  if (sp) anchorInterior(s, ellipse(0, 0, rIn + 0.1), Dk + 1, YT, st.base.full);
  if (p.house) anchorInterior(s, rect(0, L.bm, L.hw + 3, L.hd + 3), Dk + 1, Math.ceil(L.roofAt(0)) + 4, null);
  void hw;
}

/** Rocky outcrop: flat deck for the tower (and house), irregular sloping skirt of stone down to the ground. */
function rockyBase(s: Site, p: LighthouseP, L: Layout, rock: (x: number, y: number, z: number) => string) {
  const st = s.style, { Dk, hw, hd, bm } = L;
  const house = rect(0, bm, hw + 1, hd + 1), disc = ellipse(0, 0, p.r + 2.4);
  const deck = p.house ? union(disc, house) : disc;
  const reach = p.house ? union(ellipse(0, 0, p.r + 4.8), rect(0, bm, hw + 3, hd + 3)) : ellipse(0, 0, p.r + 4.8);
  const wob = (a: number, b: number) => 0.45 * Math.sin(a * 0.8 + p.seed) * Math.cos(b * 0.7 + p.seed * 0.3);
  s.foundation(reach);
  s.skin(reach, 0, (a, b) => {
    const d = deck.sd(a, b);
    return d <= 0 ? Dk + 1.2 : Dk + 1.2 - 1.6 * d + wob(a, b);
  }, st.base, {
    thick: Dk + 3, steep: 0.5,
    full: (x, y, z) => y === Dk ? st.floor(x, y, z) : rock(x, y, z)
  });
  if (!p.sea) return;
  // sea wall: coping slabs round the deck with lamp posts
  const edge = deck;
  const gate = (a: number, b: number) => p.house ? Math.abs(a) < 1.8 && b > L.bh1 - 1 : Math.abs(a) < 1.8 && b > 0;
  s.fill(edge, Dk + 1, Dk + 1, (x, y, z, a, b) => {
    if (gate(a, b) || (p.house && Math.abs(a) < hw + 0.2 && b > L.bh0 + 0.5 && b < L.bh1 + 0.5)) return undefined;
    return st.slab(st.trim, "bottom");
  }, -1);
  const k = Math.max(6, Math.round(2 * Math.PI * (p.r + 2.4) / 6));
  for (let i = 0; i < k; i++) {
    const [a, b] = polar(p.r + 1.9, i * 2 * Math.PI / k + 0.3);
    if (gate(a, b) || (p.house && house.sd(a, b) < 1)) continue;
    if (s.hasAt(a, b, Dk) && !s.hasAt(a, b, Dk + 1)) { s.post(a, b, Dk + 1, Dk + 1, st.trim.full); s.lamp(a, b, Dk + 2); }
  }
}

/** Gabled stone cottage in front of the tower: gable ends, windows, chimney, front door and lamps. */
function keepersHouse(s: Site, p: LighthouseP, L: Layout, rock: (x: number, y: number, z: number) => string) {
  const st = s.style, { Dk, hw, hd, bm, bh0, bh1, lo, roofAt } = L;
  const hall = rect(0, bm, hw, hd), cornerTrim = (a: number, b: number) => Math.abs(a) > hw - 1.3 && Math.abs(b - bm) > hd - 1.3;
  s.shell(hall, 1, Dk + 1, Dk + WALL_H, (x, y, z, a, b) => cornerTrim(a, b) ? st.trim.full : y === Dk + 1 ? st.base.full : rock(x, y, z));
  for (const e of [bh0 + 0.5, bh1 - 0.5]) {
    s.fill(rect(0, e, hw, 0.6), lo, lo + 7, (x, y, z, a) => y < roofAt(a) - 1.1 ? rock(x, y, z) : undefined);
  }
  const roofFam = p.finish === 0 ? ROOFS.brick! : p.finish === 1 ? ROOFS.deepslate_tile! : st.roof;
  s.skin(rect(0, bm, hw + 1, hd + 1), lo, (a) => roofAt(a), roofFam, { thick: 2, steep: 0.3 });
  const ridge = roofAt(0);
  s.cols(rect(0, bm, 0.6, hd + 1), (x, z, a, b, d) => {
    if (d <= -0.5) return;
    const top = s.topAt(a, b, Math.ceil(ridge) + 2);
    if (top >= Math.ceil(ridge) - 1) s.put(x, top + 1, z, st.slab(roofFam, "bottom"));
  });
  // windows on the long sides and in the gables
  for (let k = 0; k < 3; k++) {
    const b = bm - hd + 2.2 + k * ((2 * hd - 4.4) / 2);
    if (k === 1 && hd < 6) continue;
    for (const sa of [-1, 1]) {
      for (let y = Dk + 2; y <= Dk + 3; y++) for (let t = -1; t <= 1; t++) {
        if (t !== 0) continue;
        const [x, z] = s.col(sa * (hw - 0.5), b);
        if (s.stateAt(x, y, z)) s.put(x, y, z, `minecraft:${st.glass}`);
      }
    }
  }
  const [gx, gz] = s.col(0, bh1 - 0.5);
  for (let y = lo + 1; y <= lo + 2; y++) if (s.stateAt(gx, y, gz)) s.put(gx, y, gz, `minecraft:${st.glass}`);
  // chimney
  const cb = bm - hd * 0.35, ca = hw - 1.3;
  s.fill(rect(ca, cb, 1, 1), Dk + 1, Math.ceil(roofAt(ca)) + 2, (x, y, z) => y === Math.ceil(roofAt(ca)) + 2 ? st.slab(st.trim, "bottom") : rock(x, y, z));
  // door, step lamps
  carveOpening(s, 0, bh1 - 0.5, "b", 1, 3, 1.5, Dk + 1, false);
  archTrim(s, 0, bh1 - 0.3, "b", 1, 3, 0.9, (x, y, z) => y === Dk + 4 ? st.dark : st.trim.full, Dk + 1);
  for (const sa of [-1, 1]) {
    const a = sa * 3, b = bh1 + 0.8;
    s.post(a, b, Dk + 1, Dk + 2, st.trim.full);
    s.lamp(a, b, Dk + 3);
  }
}

/** Slits at each storey, staggered; the door side stays closed on the ground floor. */
function windows(s: Site, p: LighthouseP, L: Layout, planAt: (y: number) => ReturnType<typeof towerPlan>, sp: Spiral | undefined) {
  const st = s.style, { Dk, n, thick, nf } = L, count = clamp(Math.round(2 * Math.PI * (p.r + 0.5) / 8), 3, 7), off = Math.min(3, Math.floor(n / 2));
  for (let k = 0; k < nf; k++) {
    const y = Dk + k * n + off, h = Math.min(k % 2 === 1 ? 3 : 2, n - off - 1);
    for (let i = 0; i < count; i++) {
      const th = ((i + (k % 2) * 0.5) / count) * 2 * Math.PI + Math.PI / 2 + 0.2;
      const d = ((th - Math.PI / 2) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
      if (k === 0 && Math.abs(d) < 0.8) continue;
      if (p.house && k === 0 && Math.sin(th) > 0.2) continue;
      slit(s, th, planAt, thick, y, h, thick > 1, `minecraft:${st.glass}`);
    }
  }
  if (!sp) return;
  for (let k = 1; k < nf; k++) {
    const y = Dk + k * n - 1, rIn = L.rad(y) - thick - 0.7;
    for (const th of [0.5 + k, 3.0 + k]) {
      const [a, b] = polar(rIn, th);
      if (!sp.hole(a, b, y + 1) && !s.hasAt(a, b, y)) hangLamp(s, a, b, y);
    }
  }
}

function entry(s: Site, p: LighthouseP, L: Layout) {
  const st = s.style, y0 = L.Dk + 1, wr = L.rad(y0), wide = p.r >= 7, hw = wide ? 1.2 : 0.6, h = wide ? 4 : 3;
  const cb = wr - L.thick / 2 + 0.45, depth = L.thick / 2 + 0.55;
  carveOpening(s, 0, cb, "b", hw, h, depth, y0, true);
  archTrim(s, 0, cb, "b", hw, h, depth, (x, y, z, a, b) => s.hasAt(a, b, y) || s.hasAt(a, b, y - 1) ? (y === y0 + h ? st.dark : st.trim.full) : undefined, y0);
  if (p.house) return;
  for (const sa of [-1, 1]) {
    const a = sa * (hw + 2.3), b = Math.sqrt(Math.max(1, wr * wr - a * a)) + 0.9;
    s.post(a, b, y0, y0 + 1, st.trim.full);
    s.lamp(a, b, y0 + 2);
  }
}

/** Corbelled balcony with a bar railing and lamp posts. */
function gallery(s: Site, p: LighthouseP, L: Layout) {
  const st = s.style, { YT, rT } = L, round = p.round, rG = rT + 1.9, deck = towerPlan(round, rG);
  corbelRing(s, towerPlan(round, rT + 1), YT - 2, 1.2, st.trim.full);
  corbelRing(s, deck, YT - 1, 2.1, st.trim.full);
  s.fill(deck, YT, YT, (x, y, z) => st.floor(x, y, z), -2.6);
  ring(s, deck, YT + 1, "minecraft:iron_bars", 1);
  const k = round ? 8 : 8;
  for (let i = 0; i < k; i++) {
    const [a, b] = polar(rG - 0.5, i * 2 * Math.PI / k + Math.PI / 8);
    s.post(a, b, YT + 1, YT + 2, st.trim.full);
    if (s.hasAt(a, b, YT + 2)) s.lamp(a, b, YT + 3);
  }
  cornice(s, towerPlan(round, rT + 0.5), YT - 3, st.trim);
}

/** Glass lantern room with a glowing lens and a copper dome. */
function lanternRoom(s: Site, p: LighthouseP, L: Layout) {
  const st = s.style, { YT, rT, plate, domeH } = L, round = p.round, rL = rT - 0.3, shape = towerPlan(round, rL);
  const posts = 8;
  s.fill(shape, YT + 1, YT + LH, (x, y, z, a, b) => {
    const f = Math.atan2(b, a) / (2 * Math.PI) * posts, post = Math.abs(f - Math.round(f)) < 0.12 * 3 / Math.max(2, rL / 1.5);
    return post || y === YT + LH ? st.trim.full : `minecraft:${st.glass}`;
  }, -1);
  const roofPlan = towerPlan(round, rL + 0.9);
  s.fill(roofPlan, plate, plate, (x, y, z) => st.trim.full, -2.2);
  corbelRing(s, towerPlan(round, rL + 1.4), plate - 1 + 0, 1.9, st.trim.full);
  // lens
  s.post(0, 0, YT + 1, YT + 1, st.trim.full);
  for (let y = YT + 2; y <= YT + 3; y++) {
    s.post(0, 0, y, y, `minecraft:${st.glow}`);
    if (rL > 2.6) s.fill(ellipse(0, 0, 1.45), y, y, `minecraft:${st.glow}`);
  }
  s.post(0, 0, YT + LH, YT + LH, `minecraft:${st.glow}`);
  const y0 = plate + 1, R = rL + 0.9, y1 = y0 + domeH - 1;
  tapered(s, {
    y0, y1, rad: y => Math.max(0.8, R * Math.sqrt(Math.max(0, 1 - ((y - y0 + 0.5) / domeH) ** 2)) + 0.1), plan: rho => ellipse(0, 0, rho), thick: y => y === y1 ? Infinity : 2, fam: ROOFS.copper_oxidized!,
    block: (x, y, z) => mixAt([{ block: ROOFS.copper_oxidized!.full, w: 4 }, { block: ROOFS.copper_weathered!.full, w: 1 }], st.n(x, y, z))
  });
  finial(s, 0, 0, y1 + 1, 4);
}
