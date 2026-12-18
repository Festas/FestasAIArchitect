import { log } from "../prims.js";
import type { KindSpec } from "./types.js";
import { clamp, rectOutline } from "./common.js";
import { archTrim, carveOpening, column, cornice, flag } from "./parts.js";
import { box2, rect } from "./shapes.js";
import type { Site } from "./site.js";

export type TempleP = {
  seed: number; size: number; style: "peristyle" | "hypostyle" | "eastasian"; ca: number; cb: number; pa: number; pb: number; steps: number;
  colH: number; spacing: number; rise: number; ruin: number; finish: number;
};

export const spec: KindSpec<TempleP> = {
  id: "temple_hall",
  blurb: "peristyle, hypostyle or east-asian hall with colonnade, steps, curved or pitched roof and an inner cella",
  size: { min: 24, def: 64, max: 140 },
  resolve(r, size) {
    const id = r.kit.id;
    const east = /sakura|bamboo/.test(id), hot = /sandstone|mesa|prismarine/.test(id);
    const style = r.pick("style", ["peristyle", "hypostyle", "eastasian"] as const,
      r.rng.chance(east ? 0.85 : 0.04) ? "eastasian" : r.rng.chance(hot ? 0.55 : 0.2) ? "hypostyle" : "peristyle");
    const steps = style === "eastasian" ? 2 : 3;
    const pb = Math.floor(size / 2) - 1;
    const pa = Math.max(10, Math.floor(pb * r.num("ratio", 0.5, 0.85, style === "hypostyle" ? r.rng.range(0.62, 0.8) : r.rng.range(0.5, 0.65))));
    const ca = pa - steps - 1, cb = pb - steps - 1;
    const colH = r.int("colH", 5, 16, clamp(Math.round(size * (style === "eastasian" ? 0.09 : 0.13)), style === "eastasian" ? 5 : 6, style === "eastasian" ? 8 : 15));
    const spacing = r.int("spacing", 3, 6, style === "hypostyle" ? 3 : r.rng.int(3, 5));
    const rise = style === "peristyle" ? Math.round(ca * 0.42) + 1 : style === "hypostyle" ? 5 : Math.round(ca * 0.5) + 4;
    return { seed: r.int("seed", 0, 2147483647, 1), size, style, ca, cb, pa, pb, steps, colH, spacing, rise, ruin: r.num("ruin", 0, 1, 0), finish: r.int("finish", 0, 2) };
  },
  outline: p => rectOutline(-(p.pa + 3), -(p.pb + 3), p.pa + 3, p.pb + 3),
  height: p => p.style === "eastasian" ? eastRoofs(p).top : p.style === "hypostyle" ? p.steps + p.colH + 8 : p.steps + p.colH + 5 + p.rise,
  build(s, p) {
    stylobate(s, p);
    if (p.style === "peristyle") peristyle(s, p);
    else if (p.style === "hypostyle") hypostyle(s, p);
    else eastasian(s, p);
    for (const sa of [-1, 1]) s.brazier(sa * (p.pa - 1.5), p.pb - 1.5, p.steps + 3, 2);
  }
};

function ringPoints(ca: number, cb: number, spacing: number): [number, number][] {
  const na = Math.max(2, Math.round(2 * ca / spacing)), nb = Math.max(2, Math.round(2 * cb / spacing));
  const out: [number, number][] = [];
  for (let i = 0; i <= na; i++) { const a = Math.round(-ca + 2 * ca * i / na); out.push([a, -cb], [a, cb]); }
  for (let j = 1; j < nb; j++) { const b = Math.round(-cb + 2 * cb * j / nb); out.push([-ca, b], [ca, b]); }
  return out;
}

function stylobate(s: Site, p: TempleP) {
  const st = s.style, { pa, pb, steps } = p, base = rect(0, 0, pa, pb);
  s.foundation(base);
  s.fill(base, 0, 0, (x, y, z) => st.floor(x, y, z));
  s.cols(base, (x, z, _a, _b, d) => {
    const e = -d, j = Math.min(steps - 1, Math.floor(e)), top = j + 1;
    for (let y = Math.max(1, top - 1); y <= top; y++) {
      s.put(x, y, z, y < top ? st.stone(x, y, z) : e >= steps ? st.floor(x, y, z) : `minecraft:${st.trim.full}`);
    }
  });
}

/** Ceiling plate with a chequer of trim and stone, so the underside of the roof reads as a coffered ceiling. */
function ceiling(s: Site, shape: ReturnType<typeof rect>, y: number) {
  const st = s.style;
  s.fill(shape, y, y, (x, yy, z) => ((x + z) & 1) === 0 ? `minecraft:${st.trim.full}` : st.stone(x, yy, z));
}

function frieze(s: Site, outer: ReturnType<typeof rect>, y: number, finish: number) {
  const st = s.style;
  s.shell(outer, 1.5, y, y, (x, yy, z, a, b) => {
    const u = Math.floor(outer.along!(a, b) / 2);
    if ((u & 1) === 0) return `minecraft:${st.trim.full}`;
    if (finish === 1) return `minecraft:${st.palette[0]}_terracotta`;
    if (finish === 2) return `minecraft:${st.dark}`;
    return st.stone(x, yy, z);
  });
}

function cella(s: Site, p: TempleP, y0: number, y1: number, ha: number, b0: number, b1: number, doorH: number) {
  const st = s.style, shape = box2(-ha, b0, ha, b1), t = ha >= 7 ? 2 : 1;
  s.shell(shape, t, y0 + 1, y1, (x, y, z, a, b) => {
    if (y === y0 + 1) return `minecraft:${st.base.full}`;
    if (y === y1) return `minecraft:${st.trim.full}`;
    const pil = Math.min(Math.abs(Math.abs(a) - ha), Math.abs(Math.abs(b - (b0 + b1) / 2) - (b1 - b0) / 2)) < 1.2 && (Math.floor(shape.along!(a, b)) % 5 === 0);
    return pil ? `minecraft:${st.trim.full}` : st.stone(x, y, z);
  });
  s.fill(box2(-ha + t, b0 + t, ha - t, b1 - t), y0 + 1, y0 + 1, (x, y, z, a, b) => Math.abs(a) <= 1 ? `minecraft:${st.dark}` : st.floor(x, y, z));
  carveOpening(s, 0, b1, "b", 1, doorH, t + 1, y0 + 2, false);
  // idol on a stepped dais at the rear wall
  const rb = b0 + t + 4;
  s.fill(rect(0, rb, 3, 3), y0 + 2, y0 + 2, (x, y, z) => st.stone(x, y, z));
  s.fill(rect(0, rb, 1.5, 1.5), y0 + 3, y0 + 3, `minecraft:${st.trim.full}`);
  const ih = Math.max(3, Math.min(y1 - y0 - 6, 7));
  s.post(0, rb, y0 + 4, y0 + 3 + ih, (x, y, z) => st.n(x, y, z) > 0.5 ? st.shaft : `minecraft:${st.trim.full}`);
  s.glowAt(0, rb, y0 + 4 + ih);
  for (const sa of [-1, 1]) {
    const a = sa * (ha - t - 1.5);
    s.post(a, b0 + t + 1.5, y0 + 2, y0 + 3, `minecraft:${st.trim.full}`);
    s.glowAt(a, b0 + t + 1.5, y0 + 4);
    s.post(a, b1 - t - 2, y0 + 2, y0 + 3, `minecraft:${st.trim.full}`);
    s.glowAt(a, b1 - t - 2, y0 + 4);
  }
  void p;
}

function peristyle(s: Site, p: TempleP) {
  const st = s.style, { ca, cb, spacing, colH, rise, steps, finish } = p, deck = steps, cy = deck + colH + 1;
  const rad = colRadius(colH), sp = Math.max(spacing, Math.ceil(2 * rad + 2.5));
  for (const [a, b] of ringPoints(ca, cb, sp)) column(s, a, b, deck + 1, deck + colH, { radius: rad });
  const outer = rect(0, 0, ca + 1.5, cb + 1.5);
  ceiling(s, outer, cy);
  s.shell(outer, 3, cy, cy, `minecraft:${st.trim.full}`);
  frieze(s, outer, cy + 1, finish);
  cornice(s, outer, cy + 2, st.trim);
  const ha = Math.max(4, ca - sp), b0 = -(cb - sp), b1 = Math.max(b0 + 8, cb - 2 * sp);
  cella(s, p, deck, cy - 1, ha, b0, b1, Math.min(colH - 1, 7));

  const lo = cy + 3, ra = ca + 2, rb = cb + 2;
  const hgt = (a: number) => lo + 0.7 + rise * (1 - Math.abs(a) / ra);
  s.skin(rect(0, 0, ra, rb), lo, a => hgt(a), st.roof, { thick: 2 });
  // pediments close the gable ends; the roof rakes over them
  s.cols(rect(0, 0, ca + 1.5, cb + 1.5), (x, z, a, b) => {
    if (Math.abs(b) < cb + 0.5) return;
    const top = Math.floor(hgt(a) - 0.3);
    for (let y = cy + 2; y <= top; y++) {
      const edge = y >= top - 0 || Math.abs(Math.abs(b) - (cb + 1)) < 0.2 && y === cy + 2;
      s.put(x, y, z, edge ? `minecraft:${st.trim.full}` : y === top - 1 && finish === 1 ? `minecraft:${st.palette[1]}_terracotta` : st.stone(x, y, z));
    }
  });
  s.glowAt(0, cb + 1.5, cy + 3);
  for (const [a, b] of ringPoints(ca - 1, cb - 1, sp * 2)) s.lamp(a, b, cy - 1, true);
}

const colRadius = (colH: number) => colH >= 12 ? 1.3 : colH >= 8 ? 1 : 0;

function hypostyle(s: Site, p: TempleP) {
  const st = s.style, { ca, cb, colH, steps, finish } = p, deck = steps, cy = deck + colH + 1;
  const rad = colRadius(colH), sp = Math.max(p.spacing, Math.ceil(2 * rad + 2.5)), nav = sp;
  const hall = rect(0, 0, ca + 1.5, cb + 1.5), wallTop = cy + 1;
  ceiling(s, hall, cy);
  s.clearShape(box2(-nav - 0.5, -cb - 1.5, nav + 0.5, cb + 1.5), cy, cy);
  s.fill(box2(-nav - 0.5, -cb + 0.5, nav + 0.5, cb - 0.5), cy + 3, cy + 3, (x, y, z) => ((x + z) & 1) === 0 ? `minecraft:${st.trim.full}` : st.stone(x, y, z));
  s.shell(hall, 2, deck + 1, wallTop, (x, y, z, a, b) => {
    if (y === deck + 1) return `minecraft:${st.base.full}`;
    if (y >= wallTop - 1) return `minecraft:${st.trim.full}`;
    return Math.floor(hall.along!(a, b)) % sp === 0 ? `minecraft:${st.trim.full}` : st.stone(x, y, z);
  });
  const bRef = cb - 2 - sp, rows: number[] = [];
  for (let b = bRef; b > -cb + 9; b -= sp) rows.push(b);
  for (const b of rows) {
    for (let a = sp; a <= ca - 2 - rad; a += sp) {
      for (const sa of [-1, 1]) column(s, sa * a, b, deck + 1, deck + colH, { radius: rad });
    }
  }
  // clerestory above the nave colonnades, with window slits between the columns
  for (const sa of [-1, 1]) {
    s.fill(box2(sa * nav - 0.5, -cb + 0.5, sa * nav + 0.5, cb - 0.5), cy, cy + 2, (x, y, z, a, b) => {
      if (y === cy + 1 && (((Math.round(b - bRef) % sp) + sp) % sp !== 0) && b < cb - 2) return `minecraft:${st.glass}`;
      return y === cy + 2 ? `minecraft:${st.trim.full}` : st.stone(x, y, z);
    });
  }
  const eaves = rect(0, 0, ca + 1.5, cb + 1.5);
  cornice(s, eaves, cy, st.trim);
  s.shell(eaves, 1, cy + 1, cy + 1, (x, y, z) => ((x + z) & 3) === 0 ? undefined : `minecraft:${st.trim.full}`);

  // pylon: two battered towers either side of a gate in the front wall
  const gw = 3, wA = ca + 1.5, tH = colH + 8, fb = cb + 0.5;
  for (const sa of [-1, 1]) {
    const ac = sa * (gw + 1.5 + wA) / 2, hw = (wA - gw - 1.5) / 2;
    s.sdf(ac - hw - 1, fb - 4, ac + hw + 1, fb + 4, deck + 1, deck + tH,
      (a, b, y) => Math.max(Math.abs(a - ac) - (hw - 0.06 * (y - deck)), Math.abs(b - fb) - (2.5 - 0.05 * (y - deck))),
      (x, y, z, a) => {
        const h = y - deck;
        if (h === 1) return `minecraft:${st.base.full}`;
        if (h >= tH - 1) return `minecraft:${st.trim.full}`;
        if (h % 7 === 0) return `minecraft:${st.trim.full}`;
        if (h > 7 && h % 7 >= 2 && h % 7 <= 5 && Math.abs(Math.abs(a - ac) % 5 - 2.5) < 1.3 && finish > 0) return `minecraft:${finish === 1 ? st.palette[0] : st.palette[2]}_terracotta`;
        return st.stone(x, y, z);
      });
    const cap = rect(ac, fb, hw - 0.06 * tH + 0.1, 2.3);
    s.fill(cap, deck + tH + 1, deck + tH + 1, `minecraft:${st.trim.full}`);
    cornice(s, cap, deck + tH + 1, st.trim);
    const ta = ac + sa * (hw - 0.06 * tH - 1.5);
    const t = s.topAt(ta, fb, tH + 4);
    if (t >= 0) flag(s, ta, fb, t + 1, 6, st.palette[(sa + 1) / 2 % st.palette.length]!, -sa, 0);
    s.brazier(ac, fb - 1.5, tH + 4, 1);
  }
  carveOpening(s, 0, fb, "b", gw, colH - 1, 4, deck + 1, false);
  archTrim(s, 0, fb + 1, "b", gw, colH - 1, 0.8, `minecraft:${st.trim.full}`, deck + 1);
  s.glowAt(0, fb - 0.5, deck + colH);

  // processional way and a sanctuary at the rear
  s.fill(box2(-1.5, -cb - 1, 1.5, cb + 1), deck, deck, `minecraft:${st.dark}`);
  const rb = -cb + 4;
  s.fill(rect(0, rb, 4, 2.5), deck + 1, deck + 1, st.trim.full);
  s.fill(rect(0, rb, 2.5, 1.5), deck + 2, deck + 2, `minecraft:${st.base.full}`);
  s.post(0, rb, deck + 3, deck + colH - 2, (x, y, z) => st.n(x, y, z) > 0.45 ? st.shaft : `minecraft:${st.trim.full}`);
  s.glowAt(1.5, rb + 0.6, deck + 3);
  s.glowAt(-1.5, rb + 0.6, deck + 3);
  for (const b of rows) for (const sa of [-1, 1]) s.lamp(sa * (nav + 2.5), b + sp / 2, cy - 1, true);
}
const ROOF_K = 0.9;
/** Proportions of the two stacked hip roofs of the east-asian hall (shared by `height` and the builder). */
function eastRoofs(p: TempleP) {
  const Ra = p.ca + 3, Rb = p.cb + 3;
  const capH = Math.max(2, Math.min(p.rise * 0.75, ROOF_K * (Math.min(Ra, Rb) - 4.5)));
  const ua = Math.max(2, Math.round(Ra - capH / ROOF_K) - 1), ub = Math.max(2, Math.round(Rb - capH / ROOF_K) - 1);
  const cap2 = Math.max(2, Math.min(p.rise * 0.8, ROOF_K * (Math.min(ua, ub) + 2)));
  return { capH, ua, ub, uh: 4, cap2, top: p.steps + p.colH + 3 + Math.floor(capH) + 4 + Math.ceil(cap2) + 6 };
}

function eastasian(s: Site, p: TempleP) {
  const st = s.style, { ca, cb, spacing, colH, steps } = p, deck = steps, cy = deck + colH + 1;
  const timber = log(st.kit.timber.stripped), dark = log(st.kit.timber.log, "y");
  for (const [a, b] of ringPoints(ca, cb, spacing)) {
    s.post(a, b, deck + 1, deck + colH, timber);
    s.post(a, b, deck + 1, deck + 1, `minecraft:${st.base.full}`);
  }
  const ia = ca - 2, ib = cb - 2;
  const core = rect(0, 0, ia, ib);
  s.shell(core, 1, deck + 1, cy - 1, (x, y, z, a, b) => {
    if (y === deck + 1) return `minecraft:${st.base.full}`;
    const corner = Math.abs(a) >= ia - 0.5 && Math.abs(b) >= ib - 0.5;
    if (corner || y === cy - 1) return dark;
    if (y >= deck + 3 && y <= cy - 3 && Math.floor(core.along!(a, b)) % 3 !== 0) return `minecraft:${st.glass}`;
    return st.wall(x, y, z);
  });
  carveOpening(s, 0, ib, "b", 1, Math.min(colH - 2, 4), 2, deck + 2, false);
  s.fill(core, deck + 1, deck + 1, (x, y, z) => st.floor(x, y, z));
  // exposed beams and a ceiling
  const outer = rect(0, 0, ca + 1.5, cb + 1.5);
  const Ra = ca + 3, Rb = cb + 3, lo1 = cy + 1;
  s.fill(rect(0, 0, Ra - 0.5, Rb - 0.5), cy, cy, (x, y, z) => st.timberPlanks && ((x + z) & 1) === 0 ? `minecraft:${st.timberPlanks}` : `minecraft:${st.kit.timber.stripped}`);
  s.shell(outer, 1.2, cy, cy, dark);
  s.post(0, -ib + 3, deck + 2, deck + 4, `minecraft:${st.trim.full}`);
  s.glowAt(0, -ib + 3, deck + 5);
  for (const [a, b] of ringPoints(ca - 1, cb - 1, spacing * 2)) s.lamp(a, b, cy - 1, true);

  // lower hip roof with curled eaves, then an upper storey with its own roof
  const { capH, ua, ub, uh, cap2 } = eastRoofs(p);
  const roofH = (a: number, b: number, ra: number, rb: number, lo: number, cap: number, lift: number) => {
    const ta = ra - Math.abs(a), tb = rb - Math.abs(b);
    const t = Math.min(ta, tb);
    const corner = Math.pow(Math.abs(a) / ra, 4) * Math.pow(Math.abs(b) / rb, 4);
    return lo + 0.4 + Math.min(cap, ROOF_K * t) + lift * Math.max(0, 1 - t / 4) * corner;
  };
  s.skin(rect(0, 0, Ra, Rb), lo1, (a, b) => roofH(a, b, Ra, Rb, lo1, capH, 3), st.roof, { thick: 2 });
  const roofTop = lo1 + 0.4 + capH, plateau = Math.floor(roofTop + 1e-9) + (roofTop - Math.floor(roofTop + 1e-9) >= 0.5 ? 1 : 0) - 1;
  const up = rect(0, 0, ua, ub);
  s.shell(up, 1, plateau + 1, plateau + uh, (x, y, z, a, b) => {
    const corner = Math.abs(a) >= ua - 0.5 && Math.abs(b) >= ub - 0.5;
    if (corner || y === plateau + uh) return dark;
    if (y >= plateau + 2 && y <= plateau + 3 && Math.floor(up.along!(a, b)) % 2 === 0) return `minecraft:${st.glass}`;
    return st.wall(x, y, z);
  });
  s.fill(up, plateau + 1, plateau + 1, (x, y, z) => st.floor(x, y, z));
  s.glowAt(0, 0, plateau + 2);
  const lo2 = plateau + uh + 1, Ua = ua + 3, Ub = ub + 3;
  s.fill(rect(0, 0, Ua - 0.5, Ub - 0.5), plateau + uh, plateau + uh, dark);
  s.skin(rect(0, 0, Ua, Ub), lo2, (a, b) => roofH(a, b, Ua, Ub, lo2, cap2, 2.5), st.roofAlt === st.roof ? st.roof : st.roof, { thick: 2 });
  s.brazier(0, 0, Math.ceil(lo2 + cap2) + 2, 3);
}
