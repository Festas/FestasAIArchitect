import { mixAt } from "../materials.js";
import type { KindSpec } from "./types.js";
import { clamp } from "./common.js";
import { archTrim, carveOpening, cornice, crenellate, finial, flag, hangLamp, spiral, stepBase, type Spiral } from "./parts.js";
import { ellipse, minus, ngonPoints, type Shape } from "./shapes.js";
import type { Site } from "./site.js";
import { anchorInterior, corbelRing, grain, polar, ring, slit, tapered, towerPlan } from "./f_helpers.js";

export type TowerP = {
  seed: number; size: number; r: number; h: number; variant: "battlement" | "conical" | "wizard"; taper: number; floors: number; stairs: boolean; finish: number;
  /** Round drum or eight-sided. */
  plan: "round" | "octagon";
  /** 0 plain, 1 dark belt per storey, 2 painted belts, 3 corner ribs. */
  bands: number;
  /** Attached stair turret (battlement variant). */
  turret: boolean;
  /** Low curtain wall with a gate round the foot. */
  ring: boolean;
};

const FLARE = 4, ROOM = 5;

/** Vertical layout and radii shared by `height` and the builder. */
function layout(p: TowerP) {
  const D = p.r >= 7 ? 2 : 1, thick = p.r >= 11 ? 3 : p.r >= 7 ? 2 : 1;
  const n = Math.max(4, Math.round((p.h - D) / p.floors)), W = D + n * p.floors;
  const R0 = p.r + 0.5, drop = Math.min(p.taper * R0 * 1.1, Math.max(0, R0 - thick - 3.4));
  const rad = (y: number) => R0 + 1.3 * Math.max(0, 1 - (y - D) / 6) ** 2 - drop * clamp((y - D) / (W - D), 0, 1);
  const rT = rad(W), R2 = rT + 3, y2 = W + FLARE + ROOM, hy = y2 + 2;
  const hatH = Math.round((R2 + 0.8) * 2.4) + 2, coneH = Math.round((rT + 1.5) * 2.4) + 2;
  const turret = p.turret && p.variant === "battlement", rt = p.r >= 8 ? 3 : 2.2, turretH = Math.round(rt * 2.6);
  const top = p.variant === "conical" ? W + 8 + coneH : p.variant === "wizard" ? hy + hatH + 3 : Math.max(W + 10, turret ? W + 6 + turretH : 0);
  const turretTh = [Math.PI, 0, Math.PI * 1.25, Math.PI * 1.75][Math.floor(grain(p.seed, 5, 5, 5) * 4) % 4]!;
  return { D, thick, n, W, rad, rT, R2, y2, hy, hatH, coneH, top, turret, rt, turretH, turretTh };
}
type Layout = ReturnType<typeof layout>;

export const spec: KindSpec<TowerP> = {
  id: "round_tower",
  blurb: "tall round tower with a spiral stair, floors, windows and a battlement, conical cap or a wizard's flared top",
  size: { min: 16, def: 28, max: 60 },
  resolve(r, size) {
    const rad = r.int("r", 4, 14, clamp(Math.round(size * 0.17), 4, 10));
    const variant = r.pick("variant", ["battlement", "conical", "wizard"] as const);
    const h = r.int("h", 18, 120, Math.round(rad * r.rng.range(5, 8)) + (variant === "wizard" ? 6 : 0));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, r: rad, h, variant, taper: r.num("taper", 0, 0.35, r.rng.range(0, 0.25)),
      floors: r.int("floors", 3, 14, Math.max(3, Math.round(h / 7))), stairs: r.bool("stairs", 1), finish: r.int("finish", 0, 2),
      plan: r.pick("plan", ["round", "octagon"] as const), bands: r.int("bands", 0, 3), turret: r.bool("turret", 0.45), ring: r.bool("ring", 0.45)
    };
  },
  outline: p => ngonPoints(0, 0, (p.r + (p.variant === "wizard" ? 7 : 5)) * 1.09, 16),
  height: p => layout(p).top,
  build
};

function build(s: Site, p: TowerP) {
  const st = s.style, L = layout(p), { D, n, W, rad, thick } = L, round = p.plan === "round";
  const planAt = (y: number) => towerPlan(round, rad(y));
  const floorYs = Array.from({ length: p.floors }, (_, k) => D + (k + 1) * n);
  const isFloor = new Set(floorYs);
  const paint = st.palette[p.finish % st.palette.length]!;

  const rock = (x: number, y: number, z: number) => {
    const u = st.n(x, y, z);
    return u < 0.6 ? st.body.full : u < 0.82 ? ((y - D) % 3 === 0 ? st.trim.full : st.base.full) : u < 0.94 ? st.trim.full : st.rubble(x, y, z);
  };
  const wall = (x: number, y: number, z: number, a: number, b: number): string => {
    const j = y - D, u = st.n(x, y, z), k = j % n;
    if (j <= 2) return mixAt([{ block: st.base.full, w: 5 }, { block: st.body.full, w: 3 }, { block: st.rubble(x, y, z), w: 2 }], u);
    if (isFloor.has(y) || y === W) return st.trim.full;
    if (p.bands === 1 && k === Math.floor(n / 2)) return st.dark;
    if (p.bands === 2 && k >= 1 && k <= Math.ceil(n / 3)) return `${paint}_terracotta`;
    if (p.bands === 3) {
      const f = Math.atan2(b, a) / (Math.PI / 4), rib = Math.abs(f - Math.round(f)) < 0.09 * 8 / Math.max(4, p.r);
      if (rib) return st.trim.full;
    }
    return rock(x, y, z);
  };

  // ground: plinth, optional curtain wall
  const plinthR = p.r + 3.2, ringR = p.r + 4.3;
  s.foundation(ellipse(0, 0, p.ring ? ringR + 1.5 : plinthR + 1));
  stepBase(s, towerPlan(round, plinthR), D, { fam: st.body });
  if (p.ring) ringWall(s, p, ringR, plinthR);

  if (L.turret) turretOf(s, p, L, wall);

  // shaft with string courses, floors and the stair
  tapered(s, { y0: D + 1, y1: W, rad, plan: rho => towerPlan(round, rho), thick, block: wall, fam: st.body });
  if (n >= 5) for (let k = 1; k < p.floors; k++) cornice(s, towerPlan(round, rad(D + k * n) + 1), D + k * n, st.trim);
  for (const y of floorYs) {
    const shape = planAt(y);
    s.fill(shape, y, y, (x, yy, z, a, b) => shape.sd(a, b) > -1 ? st.trim.full : st.floor(x, yy, z));
  }
  const rIn = rad(W) - thick - 0.3;
  let sp: Spiral | undefined;
  if (p.stairs && rIn >= 2.4) {
    sp = spiral(s, 0, 0, rIn, D + 1, W, st.base, { n, rNewel: 1.05, start: Math.PI / 2 + 0.06 });
    const hole = sp.hole;
    for (const y of floorYs) s.cols(ellipse(0, 0, rIn), (x, z, a, b) => { if (hole(a, b, y)) s.clear(x, y, z); });
  }

  windows(s, p, L, planAt, sp);
  entry(s, p, L);
  if (p.variant === "battlement") battlementTop(s, p, L, paint);
  else if (p.variant === "conical") conicalTop(s, p, L, planAt, paint);
  else wizardTop(s, p, L, wall, paint);
  if (sp) anchorInterior(s, ellipse(0, 0, rIn + 0.1), D + 1, W, st.base.full);
}

/** Low curtain wall round the foot with a gate in the front and lamps on the merlons. */
function ringWall(s: Site, p: TowerP, ringR: number, plinthR: number) {
  const st = s.style, shape = ellipse(0, 0, ringR), t = 2, H = 4;
  s.fill(shape, 0, 0, (x, y, z) => st.floor(x, y, z), 0);
  s.cols(ellipse(0, 0, plinthR - 0.2), (x, z) => { if (s.stateAt(x, 0, z) === undefined) s.put(x, 0, z, st.floor(x, 0, z)); });
  s.shell(shape, t, 1, H, (x, y, z) => y === 1 ? st.base.full : y === H ? st.trim.full : st.stone(x, y, z));
  crenellate(s, shape, H + 1, (x, y, z) => st.stone(x, y, z), 1, 1);
  for (let k = 0; k < 8; k++) {
    const [a, b] = polar(ringR - 0.5, k * Math.PI / 4 + Math.PI / 8);
    if (s.hasAt(a, b, H + 1)) s.lamp(a, b, H + 2);
  }
  // gate in the front with a flat lintel, flanked by lamps
  carveOpening(s, 0, ringR - t / 2, "b", 1, 3, t / 2 + 0.7, 1, false);
  for (const sa of [-1, 1]) {
    const a = sa * 2.6, b = ringR - t / 2 - 0.2;
    for (let y = 5; y <= 5; y++) if (s.hasAt(a, b, 4) && !s.hasAt(a, b, y)) s.lamp(a, b, y);
  }
  void plinthR;
}

/** Round stair turret hugging the shaft and rising above the parapet under its own small cone. */
function turretOf(s: Site, p: TowerP, L: Layout, wall: (x: number, y: number, z: number, a: number, b: number) => string) {
  const st = s.style, round = p.plan === "round", { rt, W } = L, top = W + 3;
  const [ca, cb] = polar(L.rad(L.D + 3) + rt * 0.3, L.turretTh);
  const disc = ellipse(ca, cb, rt);
  for (let y = L.D + 1; y <= top; y++) {
    const shape = minus(disc, towerPlan(round, L.rad(Math.min(y, W)) - L.thick + 0.3));
    s.fill(shape, y, y, (x, yy, z, a, b) => yy === top ? st.trim.full : wall(x, yy, z, a, b));
  }
  corbelRing(s, ellipse(ca, cb, rt + 0.9), top, 1.4, st.trim.full);
  const h = L.turretH, y0 = top + 1;
  tapered(s, {
    y0, y1: y0 + h - 1, rad: y => Math.max(0.75, (rt + 0.2) * (1 - (y - y0) / h) ** 1.1), plan: (rho) => ellipse(ca, cb, rho), thick: 2, fam: st.roof,
    block: (x, y, z) => mixAt([{ block: st.roof.full, w: 4 }, { block: st.roofAlt.full, w: 1 }], st.n(x, y, z))
  });
  s.post(ca, cb, y0 + h, y0 + h, st.trim.full);
  s.glowAt(ca, cb, y0 + h + 1);
}

/** Arrow slits and a few proper windows, staggered from floor to floor; the front door lies at angle pi / 2. */
function windows(s: Site, p: TowerP, L: Layout, planAt: (y: number) => Shape, sp: Spiral | undefined) {
  const st = s.style, { D, n, thick } = L, count = clamp(Math.round(2 * Math.PI * (p.r + 0.5) / 7), 3, 9);
  const off = Math.min(3, Math.floor(n / 2));
  for (let k = 0; k < p.floors; k++) {
    const y = D + k * n + off, h = Math.min(k > 0 && k % 2 === 1 && p.r >= 5 ? 3 : 2, n - off - 1), win = h >= 3;
    for (let i = 0; i < count; i++) {
      const th = ((i + (k % 2) * 0.5) / count) * 2 * Math.PI + Math.PI / 2 + 0.2;
      const d = ((th - Math.PI / 2) % (2 * Math.PI) + 2 * Math.PI + Math.PI) % (2 * Math.PI) - Math.PI;
      if (k === 0 && Math.abs(d) < 0.7) continue;
      slit(s, th, planAt, thick, y, h, thick > 1, win || k === p.floors - 1 ? `minecraft:${st.glass}` : undefined);
    }
  }
  if (!sp) return;
  for (let k = 1; k < p.floors; k++) {
    const y = D + k * n - 1, rIn = L.rad(y) - thick - 0.7;
    for (const th of [0.5 + k, 3.0 + k]) {
      const [a, b] = polar(rIn, th);
      if (!sp.hole(a, b, y + 1) && !s.hasAt(a, b, y)) hangLamp(s, a, b, y);
    }
  }
}

/** Arched portal with a frame, flanking lamp posts; the spiral begins beside it. */
function entry(s: Site, p: TowerP, L: Layout) {
  const st = s.style, y0 = L.D + 1, wr = L.rad(y0), wide = p.r >= 7, hw = wide ? 1.2 : 0.6, h = wide ? 4 : 3;
  const cb = wr - L.thick / 2 + 0.45, depth = L.thick / 2 + 0.55;
  carveOpening(s, 0, cb, "b", hw, h, depth, y0, true);
  archTrim(s, 0, cb, "b", hw, h, depth, (x, y, z, a, b) => s.hasAt(a, b, y) || s.hasAt(a, b, y - 1) ? (y === y0 + h ? st.trim.full : st.stone(x, y, z)) : undefined, y0);
  for (const sa of [-1, 1]) {
    const a = sa * (hw + 2.3), b = Math.sqrt(Math.max(1, wr * wr - a * a)) + 0.9;
    s.foundation(ellipse(a, b, 0.6));
    if (y0 > 0) s.post(a, b, 0, y0 - 1, st.base.full);
    s.post(a, b, y0, y0 + 1, st.trim.full);
    if (s.hasAt(a, b, y0 + 1)) s.lamp(a, b, y0 + 2);
  }
}

function battlementTop(s: Site, p: TowerP, L: Layout, paint: string) {
  const st = s.style, { W, rT } = L, round = p.plan === "round", R1 = rT + 1.9;
  const deck = towerPlan(round, R1);
  corbelRing(s, towerPlan(round, rT + 1), W - 2, 1.2, st.trim.full);
  corbelRing(s, deck, W - 1, 2.1, st.trim.full);
  s.fill(deck, W, W, (x, y, z) => st.floor(x, y, z), -2.6);
  ring(s, deck, W + 1, (x, y, z) => st.stone(x, y, z), 1);
  crenellate(s, deck, W + 2, (x, y, z) => st.stone(x, y, z), 1, 1);
  for (let k = 0; k < 8; k++) {
    const [a, b] = polar(R1 - 0.5, k * Math.PI / 4 + 0.39);
    if (s.hasAt(a, b, W + 2) && !s.hasAt(a, b, W + 3)) s.lamp(a, b, W + 3);
  }
  s.glowAt(0, 0, W + 1);
  flag(s, 0, 0, W + 2, 6, paint === "white" ? "red" : paint, 1, 0);
}

function conicalTop(s: Site, p: TowerP, L: Layout, planAt: (y: number) => Shape, paint: string) {
  const st = s.style, { W, rT, coneH: h } = L, round = p.plan === "round", R = rT + 1.6, y0 = W + 4;
  tapered(s, { y0: W + 1, y1: W + 3, rad: () => rT, plan: rho => towerPlan(round, rho), thick: L.thick, block: (x, y, z) => y === W + 3 ? st.trim.full : st.stone(x, y, z), fam: st.body });
  for (let i = 0; i < 4; i++) slit(s, i * Math.PI / 2 + Math.PI / 4, () => planAt(W), L.thick, W + 1, 2, L.thick > 1, `minecraft:${st.glass}`);
  corbelRing(s, towerPlan(round, R), W + 3, R - rT + 0.3, st.trim.full);
  const tile = (x: number, y: number, z: number) => p.finish === 0 ? mixAt([{ block: st.roof.full, w: 5 }, { block: st.roofAlt.full, w: 1 }], st.n(x, y, z)) : mixAt([{ block: `${paint}_terracotta`, w: 5 }, { block: st.roof.full, w: 1 }], st.n(x, y, z));
  tapered(s, { y0, y1: y0 + h - 1, rad: y => Math.max(0.75, (R - 0.3) * (1 - (y - y0) / h) ** 1.12 + 0.15), plan: rho => towerPlan(round, rho), thick: 2, fam: st.roof, block: tile });
  finial(s, 0, 0, y0 + h, 5);
}

function wizardTop(s: Site, p: TowerP, L: Layout, wall: (x: number, y: number, z: number, a: number, b: number) => string, paint: string) {
  const st = s.style, { W, rT, R2, y2, hy, hatH } = L, round = p.plan === "round";
  const bulb = (y: number) => y <= W + FLARE ? rT + (R2 - rT) * ((y - W) / FLARE) ** 0.8 : R2;
  tapered(s, { y0: W + 1, y1: y2, rad: bulb, plan: rho => towerPlan(round, rho), thick: 1.6, fam: st.body, block: (x, y, z, a, b) => y === y2 ? st.trim.full : wall(x, y, z, a, b) });
  const ceiling = towerPlan(round, R2);
  s.fill(ceiling, y2, y2, (x, y, z) => st.floor(x, y, z));
  for (let k = 0; k < 8; k++) slit(s, k * Math.PI / 4 + Math.PI / 8, y => towerPlan(round, bulb(y)), 1.6, y2 - 3, 2, false, `minecraft:${st.glass}`);
  // brim
  corbelRing(s, towerPlan(round, R2 + 1.2), y2, 1.6, st.trim.full);
  const inner = towerPlan(round, R2 + 0.5);
  s.fill(towerPlan(round, R2 + 2.3), y2 + 1, y2 + 1, (x, y, z, a, b) => inner.sd(a, b) <= 0 ? st.trim.full : st.slab(st.trim, "bottom"));
  // leaning hat
  const lean = 0.5 * R2, shift = (y: number) => -lean * clamp((y - hy) / hatH, 0, 1) ** 2;
  const tile = (x: number, y: number, z: number) => y < hy + 2 ? st.dark : p.finish === 0 ? mixAt([{ block: st.roof.full, w: 5 }, { block: st.roofAlt.full, w: 1 }], st.n(x, y, z)) : mixAt([{ block: `${paint}_terracotta`, w: 5 }, { block: st.roof.full, w: 1 }], st.n(x, y, z));
  tapered(s, {
    y0: hy, y1: hy + hatH - 1, rad: y => Math.max(0.75, (R2 + 0.6) * (1 - (y - hy) / hatH) ** 1.35 + 0.1), plan: (rho, y) => towerPlan(round, rho, 0, shift(y)), thick: 2, fam: st.roof, block: tile
  });
  const tb = shift(hy + hatH);
  let best = { a: 0, b: tb, top: -1 };
  for (let da = -1; da <= 1; da += 0.5) for (let db = -1; db <= 1; db += 0.5) {
    const top = s.topAt(da, tb + db, hy + hatH + 2);
    if (top > best.top) best = { a: da, b: tb + db, top };
  }
  if (best.top >= 0) {
    s.post(best.a, best.b, best.top + 1, best.top + 2, st.trim.full);
    s.glowAt(best.a, best.b, best.top + 3);
  }
}
