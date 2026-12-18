import { mixAt, type Mix } from "../materials.js";
import { slab as slabState } from "../prims.js";
import type { KindSpec } from "./types.js";
import { clamp } from "./common.js";
import { ellipseNear, ellipseRing, offsetEllipsePoints, pickIdx } from "./e_helpers.js";
import { column, flag, hangBanner } from "./parts.js";
import { poly } from "./shapes.js";
import type { Site } from "./site.js";

export type AmphiP = {
  seed: number; size: number; ra: number; rb: number; ea: number; eb: number; rows: number; stories: number; vom: number; gates: boolean;
  colonnade: boolean; awning: boolean; finish: number;
};

const wallW = (D: number) => D >= 14 ? 3 : 2;
const rowsMax = (D: number, colonnade: boolean) => Math.max(2, Math.floor((D - 1 - (colonnade ? 4 : 1) - wallW(D)) / 2));

interface Geo { D: number; W: number; hp: number; q0: number; Ep: number; Ew: number; colH: number; attic: number; bw: number; tiers: number[] }

function geo(p: AmphiP): Geo {
  const D = p.ra - p.ea, W = wallW(D), hp = clamp(Math.round(p.rows * 0.2) + 3, 4, 6), colH = 4;
  const Ep = hp + p.rows, Ew = Ep + (p.colonnade ? colH + 2 : 3), attic = Ew >= 12 ? 3 : 2, ytop = Ew - attic;
  const T = p.stories > 0 ? clamp(Math.max(p.stories, Math.ceil(ytop / 10)), 1, Math.max(1, Math.min(4, Math.floor(ytop / 5)))) : 0;
  const th = T > 0 ? Math.floor(ytop / T) : 0, tiers: number[] = [];
  for (let k = 0; k < T; k++) tiers.push(ytop - (T - 1 - k) * th);
  return { D, W, hp, q0: 1 + 2 * p.rows, Ep, Ew, colH, attic, bw: clamp(Math.round(2.6 + D * 0.13), 5, 8), tiers };
}

export const spec: KindSpec<AmphiP> = {
  id: "amphitheater",
  blurb: "elliptical amphitheatre with raked tiers and aisles, an arena floor, arcaded outer wall, gates, vomitoria and a rim colonnade",
  size: { min: 40, def: 100, max: 160 },
  resolve(r, size) {
    const ra = Math.floor(size / 2) - 4;
    const rb = r.int("rb", 8, ra, Math.round(ra * r.num("ratio", 0.68, 0.95, r.rng.range(0.74, 0.92))));
    const arena = size < 70 ? r.rng.range(0.3, 0.4) : r.rng.range(0.38, 0.5);
    const ea0 = r.int("ea", 3, Math.max(3, ra - 6), Math.round(ra * arena));
    const D = Math.min(ra - ea0, rb - 4), ea = ra - D, eb = rb - D;
    const colonnade = r.bool("colonnade", 0.5) && D >= 17;
    const rows = clamp(r.int("rows", 2, 26, rowsMax(D, colonnade)), 2, rowsMax(D, colonnade));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, ra, rb, ea, eb, rows, vom: r.int("vom", 2, 8, r.rng.int(3, 6)), gates: r.bool("gates", 0.9),
      colonnade, awning: r.bool("awning", 0.3), finish: r.int("finish", 0, 2), stories: r.int("stories", 0, 3, rows >= 12 ? r.rng.int(1, 3) : r.rng.int(0, 2))
    };
  },
  outline: p => offsetEllipsePoints(p.ea, p.eb, p.ra - p.ea + 3, 0, 0, 64),
  height: p => geo(p).Ew + (p.awning ? 7 : 2),
  build(s, p) { buildAmphi(s, p); }
};

const SAND: Mix[] = [{ block: "sand", w: 14 }, { block: "coarse_dirt", w: 1 }, { block: "gravel", w: 1 }];

function buildAmphi(s: Site, p: AmphiP): void {
  const g = geo(p), st = s.style, { D, W, hp, q0, Ep, Ew, colH } = g;
  const { ea, eb, rows } = p;
  s.foundation(poly(offsetEllipsePoints(ea, eb, D + 3, 0, 0, 64)));

  const ring = ellipseRing(ea, eb, D, 0, 0, 1440), sFront = ring.sOfPhi(Math.PI / 2), L = ring.length;
  const nBays = Math.max(8, 2 * Math.round(L / g.bw / 2)), bayW = L / nBays;
  const nTun = p.vom * 2, tunBay = new Map<number, boolean>();
  for (let k = 0; k < nTun; k++) tunBay.set(Math.round(k * nBays / nTun) % nBays, k === 0 || k === nTun / 2 ? p.gates : false);
  const aEvery = Math.max(2, Math.round(15 / bayW)), gl = clamp(Math.round(rows / 3), 4, 7), qc = q0 + 1.5;
  const isAisle = (i: number) => tunBay.has(i) || i % aEvery === 0;
  const tier0 = g.tiers[0] ?? Ew - g.attic;
  const hvAt = (q: number, gate: boolean) => Math.min(Math.max(3, Math.min(gate ? 6 : 4, tier0 - 2)), hp - 1 + Math.floor(Math.max(0, q - 1) / 2));
  const wallBlock = st.base.wall ?? "cobblestone_wall";

  s.cols(poly(offsetEllipsePoints(ea, eb, D + 3, 0, 0, 64)), (x, z, a, b) => {
    const rn = Math.hypot(a / ea, b / eb), n = st.n(x, 0, z);
    if (rn < 0.55) { arenaFloor(s, p, x, z, rn, -9, n); return; }
    const near = ellipseNear(a, b, ea, eb), q = near.sd;
    const nl = Math.hypot(Math.cos(near.t) / ea, Math.sin(near.t) / eb), na = Math.cos(near.t) / ea / nl, nb = Math.sin(near.t) / eb / nl;
    const sp = (((ring.sOfPhi(near.t) - sFront) % L) + L) % L, bi = Math.round(sp / bayW), idx = bi % nBays, u = sp - bi * bayW;
    const uq = u * (near.rho + q) / (near.rho + D), gate = tunBay.get(idx), onPier = Math.abs(Math.abs(u) - bayW / 2) < 0.55 && u > 0;

    if (q < 0) {
      arenaFloor(s, p, x, z, rn, q, n);
      if (p.finish >= 1 && q > -1 && idx % 2 === 1 && Math.abs(u) < 0.6 && gate === undefined) hangBanner(s, a, b, hp - 1, st.palette[idx % 3]!, -na, -nb);
      return;
    }
    if (q > D + 3) return;
    if (q > D) { apron(s, p, g, x, z, a, b, q, u, uq, bayW, idx, tunBay, n, wallBlock, onPier); return; }

    const tunnel = gate !== undefined && q <= D + 0.5;
    const hw = gate ? 2.5 : 1.5, hv = hvAt(q, !!gate), ys = Math.max(1, hv - hw);
    const rad = (y: number) => y <= ys ? Math.abs(uq) : Math.hypot(uq, y - ys);
    const clear = (y: number) => tunnel && y >= 1 && rad(y) <= hw + (y <= ys ? 0 : 0.3);
    const rim = (y: number) => tunnel && (q <= 1.2 || q >= D - 1) && y >= 1 && rad(y) > hw + 0.3 && rad(y) <= hw + 1.3 && (y > ys || Math.abs(uq) > hw);
    const put = (y: number, state: string | undefined) => { if (state && !clear(y)) s.put(x, y, z, rim(y) ? `minecraft:${st.trim.full}` : state); };
    const stone = (y: number) => `minecraft:${st.stone(x, y, z)}`;

    s.put(x, 0, z, `minecraft:${tunnel || (q >= q0 && q < D - W) ? st.floor(x, 0, z) : st.stone(x, 0, z)}`);

    if (q < 1) {
      for (let y = 1; y <= hp; y++) put(y, y === hp ? `minecraft:${st.trim.full}` : stone(y));
      if (onPier && !tunnel) s.lamp(a, b, hp + 1);
      return;
    }
    if (q < q0) {
      const qi = q - 1, j = Math.min(rows - 1, Math.floor(qi / 2)), inner = qi - 2 * j < 1, hj = hp + j;
      const landing = (j + 1) % gl === 0 && j < rows - 1, aisle = isAisle(idx) && Math.abs(uq) < 1.1;
      const fam = aisle || landing ? st.base : st.trim, wedge = Math.floor(idx / aEvery) % 2;
      for (let y = 1; y <= hj; y++) put(y, y < hj ? stone(y) : `minecraft:${wedge && !aisle && !landing && n < 0.3 ? st.stone(x, y, z) : fam.full}`);
      if (!inner && !landing && !clear(hj + 1)) s.stairCol(x, hj + 1, z, fam, na, nb);
      if (landing && inner && isAisle(idx) && (j + 1) % (gl * 2) === 0 && Math.abs(Math.abs(uq) - 1.9) < 0.5) {
        s.put(x, hj + 1, z, `minecraft:${wallBlock}`);
        s.lamp(a, b, hj + 2);
      }
      return;
    }
    if (q < D - W) {
      for (let y = 1; y < Ep; y++) put(y, stone(y));
      put(Ep, `minecraft:${st.floor(x, Ep, z)}`);
      if (p.colonnade && q >= qc - 0.5) {
        const yr = Ep + colH + 1;
        s.put(x, yr, z, `minecraft:${q < qc + 0.5 || (Math.floor(q) + Math.floor(sp)) % 2 ? st.trim.full : st.base.full}`);
        s.put(x, yr + 1, z, slabState(st.roof.slab, "bottom"));
      }
      return;
    }

    const face = q > D - 1, open = q > D - W + 1;
    for (let y = 1; y <= Ew; y++) {
      if (y < Ew) put(y, facade(s, g, x, y, z, u, face, open, bayW, tunnel));
      else if (face) { if (!clear(y)) s.stairCol(x, y, z, st.trim, -na, -nb, "top"); }
      else put(y, `minecraft:${st.trim.full}`);
    }
    if (!p.colonnade) {
      if (face && Math.floor(sp / 1.5) % 2 === 0) put(Ew + 1, stone(Ew + 1));
    } else if (q < D - 0.5) put(Ew + 1, `minecraft:${st.trim.full}`);
  });

  const hang = (a: number, b: number, y: number) => { if (!s.hasAt(a, b, y) && s.hasAt(a, b, y + 1)) s.lamp(a, b, y, true); };
  for (const [i, gate] of tunBay) {
    const pt = ring.at(sFront + i * bayW);
    for (let q = 3; q < D - 1; q += 4) for (const y of [hvAt(q, gate), hvAt(q, gate) - 1]) hang(pt.a - pt.na * (D - q), pt.b - pt.nb * (D - q), y);
  }
  for (let i = 0; i < nBays; i++) {
    const pier = ring.at(sFront + (i + 0.5) * bayW), mid = ring.at(sFront + i * bayW);
    if (p.colonnade) {
      column(s, pier.a - pier.na * (D - qc), pier.b - pier.nb * (D - qc), Ep + 1, Ep + colH, { fam: st.trim });
      const ma = mid.a - mid.na * (D - qc), mb = mid.b - mid.nb * (D - qc);
      s.at(ma, mb, Ep + colH + 1, `minecraft:${st.trim.full}`);
      hang(ma, mb, Ep + colH);
    }
    if (p.awning && i % 2 === 0) flag(s, pier.a - pier.na * 1.5, pier.b - pier.nb * 1.5, Ew + (p.colonnade ? 2 : 1), 5, st.palette[(i >> 1) % 3]!, -pier.nb, pier.na);
  }
}

function arenaFloor(s: Site, p: AmphiP, x: number, z: number, rn: number, q: number, n: number): void {
  const st = s.style;
  let block = mixAt(SAND, n);
  if (q > -1) block = st.floor(x, 0, z);
  else if (p.finish >= 1 && (rn > 0.6 && rn < 0.64 || rn > 0.16 && rn < 0.2)) block = st.trim.full;
  else if (p.finish >= 1 && rn < 0.08) block = st.accent;
  s.put(x, 0, z, `minecraft:${block}`);
}

function apron(s: Site, p: AmphiP, g: Geo, x: number, z: number, a: number, b: number, q: number, u: number, uq: number, bayW: number, idx: number, tunBay: Map<number, boolean>, n: number, wallBlock: string, onPier: boolean): void {
  const st = s.style, d = q - g.D, tun = tunBay.get(idx);
  const lane = tun !== undefined && Math.abs(uq) < (tun ? 3.5 : 2.5);
  s.put(x, 0, z, `minecraft:${lane || n < 0.4 ? st.floor(x, 0, z) : mixAt(st.kit.road.plaza, n)}`);
  if (d > 1 && d < 2.2 && onPier && idx % 2 === 0) {
    for (let y = 1; y <= 3; y++) s.put(x, y, z, `minecraft:${wallBlock}`);
    s.lamp(a, b, 4);
  } else if (d > 1 && d < 2.2 && Math.abs(u) < 0.7 && tun === undefined && pickIdx(p.seed, 3, idx) !== 0) {
    s.put(x, 1, z, "minecraft:moss_block");
    s.put(x, 2, z, pickIdx(p.seed, 2, idx, 1) ? "minecraft:flowering_azalea" : "minecraft:azalea");
  }
  void bayW;
}

function facade(s: Site, g: Geo, x: number, y: number, z: number, u: number, face: boolean, open: boolean, bayW: number, tunnel: boolean): string | undefined {
  const st = s.style, { Ew } = g, T = g.tiers.length, ytop = Ew - g.attic;
  const stone = `minecraft:${mixAt([{ block: st.trim.full, w: 7 }, { block: st.base.full, w: 1 }], st.n(x, y, z))}`, trim = `minecraft:${st.base.full}`, dark = `minecraft:${st.dark}`, shaft = st.shaft.startsWith("minecraft:") ? st.shaft : `minecraft:${st.shaft}`;
  const strip = Math.abs(Math.abs(u) - bayW / 2) < 0.55;
  if (y > ytop) {
    if (y === ytop + 1) return face ? trim : stone;
    return Math.abs(u) < 0.8 && face && y < Ew ? dark : stone;
  }
  if (T === 0) {
    if (y === 1 || y === ytop) return face ? trim : stone;
    if (strip && face) return shaft;
    return Math.abs(u) < 0.6 && face && y > 2 && (y - 3) % 6 < 3 ? dark : stone;
  }
  let k = 0;
  while (k < T - 1 && y > g.tiers[k]!) k++;
  const y0 = k === 0 ? 1 : g.tiers[k - 1]! + 1, y1 = g.tiers[k]!;
  if (y === y1) return face ? trim : stone;
  if (k === 0 && tunnel) return stone;
  const ya = k === 0 ? 1 : y0 + 1, top = y1 - 2, aw = Math.min(1.7, (bayW - 2.2) / 2), spring = Math.max(ya, top - aw);
  const rr = y <= spring ? Math.abs(u) : Math.hypot(u, y - spring);
  if (y >= ya && y <= top + 1) {
    if (rr <= aw && y <= top) return open ? undefined : dark;
    if (rr > aw && rr <= aw + 1.1 && face && (y > spring || Math.abs(u) > aw)) return trim;
  }
  return strip && face ? shaft : stone;
}
