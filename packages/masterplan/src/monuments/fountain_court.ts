import type { V2 } from "../geo.js";
import { mixAt } from "../materials.js";
import { leaves, slab as slabState } from "../prims.js";
import type { KindSpec } from "./types.js";
import { clamp } from "./common.js";
import { TAU, WATER_BED } from "./e_helpers.js";
import { column, hangBanner } from "./parts.js";
import { box2, ngonPoints, poly, rectPoints } from "./shapes.js";
import type { Site } from "./site.js";

export type CourtP = {
  seed: number; size: number; shape: "square" | "octagon"; hw: number; basins: number; arcade: boolean; arcadeD: number; arcadeH: number; pillars: boolean;
  statues: number; mosaic: boolean; finish: number; spacing: number;
};

export const spec: KindSpec<CourtP> = {
  id: "fountain_court",
  blurb: "grand paved court with stepped dry basins, central column, corner pillars, statues and an arcaded cloister",
  size: { min: 24, def: 56, max: 120 },
  resolve(r, size) {
    const arcade = r.bool("arcade", 0.7);
    const arcadeD = r.int("arcadeD", 4, 8, size < 40 ? 4 : 5);
    const hw = Math.floor(size / 2) - 2;
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, shape: r.pick("shape", ["square", "octagon"] as const), hw, basins: r.int("basins", 2, 4, size > 70 ? 3 : 2),
      arcade, arcadeD: Math.min(arcadeD, Math.max(4, hw - 5)), arcadeH: r.int("arcadeH", 5, 9, clamp(Math.round(size * 0.1), 5, 8)), pillars: r.bool("pillars", 0.7),
      statues: r.int("statues", 0, 8, r.rng.int(0, 4) * 2), mosaic: r.bool("mosaic", 0.8), finish: r.int("finish", 0, 2),
      spacing: r.int("spacing", 3, 6, size < 40 ? 3 : 4)
    };
  },
  outline: p => p.shape === "octagon" ? ngonPoints(0, 0, (p.hw + 2) / Math.cos(Math.PI / 8) * 1.01, 8, Math.PI / 8) : rectPoints(-p.hw - 2, -p.hw - 2, p.hw + 2, p.hw + 2) as V2[],
  height: p => 3 + p.arcadeH + 6 + (p.statues > 0 ? 6 : 2),
  build(s, p) { buildCourt(s, p); }
};

function buildCourt(s: Site, p: CourtP): void {
  const st = s.style, n = p.shape === "octagon" ? 8 : 4, step = TAU / n, hw = p.hw, D = p.arcade ? p.arcadeD : 2, hi = hw - D, yc = 1 + p.arcadeH;
  const limit = spec.height(p) - 1;
  const stepRow = p.arcade && D >= 5, wallT = D >= 6 ? 2 : 1, rc = hi + (stepRow ? 1.5 : 0.5);
  const Hs = rc * Math.tan(step / 2), bays = Math.max(3, 2 * Math.round((2 * Hs / p.spacing - 1) / 2) + 1), bw = 2 * Hs / bays;
  const gHalf = Math.min(2.2, bw / 2), wallTop = p.arcade ? Math.min(yc + 4 + Math.floor(D / 2), limit - 2) : 4;
  const trimFull = `minecraft:${st.trim.full}`, baseFull = `minecraft:${st.base.full}`, roofFull = `minecraft:${st.roof.full}`, dark = `minecraft:${st.dark}`;
  const shaft = st.shaft.startsWith("minecraft:") ? st.shaft : `minecraft:${st.shaft}`, post = st.trim.wall ? `minecraft:${st.trim.wall}` : `minecraft:${st.trim.full}`;
  const R1 = clamp(Math.round(hi * 0.5), 3, 15), H = p.basins >= 4 ? 3 : 4;
  const tiers: { r: number; yb: number }[] = [];
  for (let k = 0; k < p.basins; k++) { const r = R1 * 0.64 ** k; if (k > 0 && r < 1.6) break; tiers.push({ r, yb: k * H }); }
  const top = tiers.length - 1, spireLen = clamp(limit - tiers[top]!.yb - 3, 1, 5);
  const stemR = (j: number) => Math.max(0.9, tiers[j]!.r * 0.3);

  const side = (a: number, b: number) => {
    const k = ((Math.round(Math.atan2(b, a) / step) % n) + n) % n, phi = k * step, c = Math.cos(phi), sn = Math.sin(phi);
    return { k, c, sn, r: a * c + b * sn, u: -a * sn + b * c };
  };
  const uc = (u: number) => Math.abs(u - (-Hs + clamp(Math.round((u + Hs) / bw), 0, bays) * bw));
  const um = (u: number) => Math.abs(u - (-Hs + (clamp(Math.floor((u + Hs) / bw), 0, bays - 1) + 0.5) * bw));
  const surface = (r: number) => yc + 3 + Math.floor(Math.max(0, r - hi) + 1e-6) / 2;
  const gateTop = (u: number) => yc - 3 + Math.floor(Math.sqrt(Math.max(0, gHalf * gHalf - u * u)) * 0.8);

  const fountain = (x: number, z: number, a: number, b: number, rho: number): void => {
    const ang = Math.atan2(b, a), near = (m: number) => Math.abs(ang - Math.round(ang / (TAU / m)) * (TAU / m)) * rho < 0.6;
    for (let j = 0; j <= top; j++) {
      const { r, yb } = tiers[j]!;
      if (rho > r) break;
      const ped = j > 0 && rho <= stemR(j), nextPed = j < top && rho <= stemR(j + 1), n0 = st.n(x, yb, z);
      if (ped) s.put(x, yb, z, shaft);
      else s.put(x, yb, z, `minecraft:${n0 < 0.1 ? "sea_lantern" : mixAt(WATER_BED, n0)}`);
      if (j > 0 && !ped && rho > r - 1.5) {
        if (near(8) && rho < r - 0.3) for (let y = tiers[j - 1]!.yb + 2; y < yb; y++) s.put(x, y, z, "minecraft:light_blue_stained_glass");
        else if (rho > r - 1.4) s.stairCol(x, yb - 1, z, st.trim, -a / rho, -b / rho, "top");
      }
      if (rho > r - 1) { s.put(x, yb + 1, z, trimFull); s.put(x, yb + 2, z, slabState(st.trim.slab, "bottom")); continue; }
      if (nextPed) { for (let y = yb + 1; y < tiers[j + 1]!.yb; y++) s.put(x, y, z, shaft); continue; }
      s.put(x, yb + 1, z, "minecraft:light_blue_stained_glass");
      if (j === top && rho <= 0.8) {
        s.put(x, yb + 1, z, trimFull);
        for (let y = yb + 2; y < yb + 2 + spireLen; y++) s.put(x, y, z, "minecraft:end_rod[facing=up]");
        s.put(x, yb + 2 + spireLen, z, "minecraft:white_stained_glass");
      } else if (rho > (j < top ? stemR(j + 1) : 0) + 1.2 && Math.abs(rho - (r - 1 + (j < top ? stemR(j + 1) : 0)) / 2) < 0.7 && near(j === 0 ? 8 : 4)) {
        s.put(x, yb + 2, z, "minecraft:end_rod[facing=up]");
        s.put(x, yb + 3, z, "minecraft:end_rod[facing=up]");
        s.put(x, yb + 4, z, "minecraft:white_stained_glass");
      }
    }
  };

  const outline = poly(spec.outline(p));
  s.foundation(outline);
  s.cols(outline, (x, z, a, b) => {
    const { k, c, sn, r, u } = side(a, b), nz = st.n(x, 0, z), rho = Math.hypot(a, b), card = k % (n / 4) === 0, gate = card && Math.abs(u) < gHalf;
    if (r > hw) {
      s.put(x, 0, z, `minecraft:${card && Math.abs(u) < 1.5 ? st.trim.full : mixAt(st.kit.road.plaza, nz)}`);
      if (p.arcade && gate && r <= hw + 1) s.stairCol(x, 1, z, st.trim, -c, -sn);
      return;
    }
    const floorBlock = (y: number) => `minecraft:${st.floor(x, y, z)}`;
    if (r > hi) {
      const t = hw - r, row = r - hi, wallCell = t < wallT, fl = p.arcade ? 1 : 0;
      s.put(x, 0, z, `minecraft:${st.stone(x, 0, z)}`);
      if (!p.arcade) {
        if (gate) { s.put(x, 0, z, trimFull); return; }
        if (wallCell) {
          s.put(x, 0, z, trimFull);
          const pil = uc(u) < 0.6;
          for (let y = 1; y <= (pil ? 4 : 3); y++) s.put(x, y, z, y === 3 && !pil ? trimFull : pil ? shaft : `minecraft:${st.stone(x, y, z)}`);
          if (pil) s.lamp(a, b, 5);
          else s.put(x, 4, z, slabState(st.trim.slab, "bottom"));
        } else {
          s.put(x, 0, z, "minecraft:moss_block");
          s.put(x, 1, z, nz < 0.25 ? leaves("flowering_azalea") : leaves("azalea"));
        }
        return;
      }
      if (stepRow && row <= 1) s.stairCol(x, 1, z, st.trim, c, sn);
      else s.put(x, fl, z, (card && Math.abs(u) < 1) || (uc(u) < 0.5 && row > 2) ? trimFull : ((Math.floor((u + Hs) / bw) + Math.floor(row / 1.5)) & 1) === 0 ? floorBlock(1) : `minecraft:${mixAt(st.kit.road.plaza, nz)}`);
      if (wallCell) {
        const gz = card && Math.abs(u) < gHalf + 1.4, wtop = gz ? Math.min(wallTop + 2, limit - 1) : wallTop, bm = um(u);
        for (let y = 2; y <= wtop; y++) {
          if (gate && y <= gateTop(u)) continue;
          let blk = `minecraft:${st.stone(x, y, z)}`;
          if (y === 2 || y === yc || y === wtop) blk = trimFull;
          else if (gate && y === gateTop(u) + 1) blk = trimFull;
          else if (gz && !gate && y < yc) blk = shaft;
          else if (uc(u) < 0.6 && y < yc) blk = shaft;
          else if (!gz && p.arcadeH >= 6 && bm < 0.55 && y >= 4 && y <= yc - 3) blk = dark;
          else if (!gz && p.arcadeH >= 6 && bm < 1.1 && (y === 3 || y === yc - 2)) blk = trimFull;
          s.put(x, y, z, blk);
        }
        if (!gz && wtop + 1 <= limit && (Math.floor(u + 100) & 1) === 0) s.put(x, wtop + 1, z, baseFull);
        return;
      }
      const edge = r <= hi + (stepRow ? 2 : 1), beam = edge || uc(u) < 0.6;
      s.put(x, yc + 1, z, beam ? trimFull : slabState(st.base.slab, "top"));
      const S = surface(r), tp = Math.floor(S + 1e-6);
      for (let y = yc + 2; y < tp; y++) s.put(x, y, z, edge && y === yc + 2 ? (uc(u) < 0.8 ? trimFull : `minecraft:${st.stone(x, y, z)}`) : y === tp - 1 ? roofFull : `minecraft:${st.stone(x, y, z)}`);
      if (S - tp >= 0.5) s.put(x, tp, z, slabState(st.roof.slab, "bottom"));
      return;
    }
    // court floor
    const border = r > hi - 1.2, axis = Math.min(Math.abs(a), Math.abs(b)) < 0.7, diag = p.mosaic && Math.abs(Math.abs(a) - Math.abs(b)) < 0.7;
    const band = (Math.floor((hi - r) / 3) & 1) === 0;
    let blk = `minecraft:${mixAt(st.kit.road.plaza, nz)}`;
    if (border || (axis && rho > R1 + 1)) blk = trimFull;
    else if (rho > R1 + 1 && rho < R1 + 2 || diag) blk = baseFull;
    else if (p.mosaic) blk = band ? floorBlock(0) : blk;
    else if (nz < 0.4) blk = floorBlock(0);
    s.put(x, 0, z, blk);
    if (p.arcade && r > hi - 1) s.stairCol(x, yc + 2, z, st.trim, c, sn, "top");
    if (rho <= tiers[0]!.r) fountain(x, z, a, b, rho);
  });

  const dirs: V2[] = [[0, 1], [0, -1], [1, 0], [-1, 0]];
  if (p.arcade) {
    for (let k = 0; k < n; k++) {
      const phi = k * step, c = Math.cos(phi), sn = Math.sin(phi), at = (r: number, u: number): V2 => [r * c - u * sn, r * sn + u * c];
      for (let j = 0; j < bays; j++) {
        const u0 = -Hs + j * bw, [a, b] = at(rc, u0);
        const [cx, cz] = s.col(a, b);
        s.put(cx, 1, cz, trimFull);
        column(s, a, b, 2, yc, { fam: st.trim, flare: true, shaft });
        const [la, lb] = at(rc, u0 + bw / 2);
        if (s.hasAt(la, lb, yc + 1) && !s.hasAt(la, lb, yc)) s.lamp(la, lb, yc, true);
        const [wa, wb] = at((rc + hw - wallT) / 2 + 0.5, u0);
        if (s.hasAt(wa, wb, yc + 1) && !s.hasAt(wa, wb, yc)) s.lamp(wa, wb, yc, true);
        if (p.finish >= 1 && !(k % (n / 4) === 0 && Math.abs(u0 + bw / 2) < gHalf + 1)) {
          const [ba, bb] = at(hw - wallT - 0.5, u0 + bw / 2);
          hangBanner(s, ba, bb, yc - 2, st.palette[(j + k) % 3]!, -c, -sn);
        }
      }
      if (k % (n / 4) === 0) for (const e of [-1, 1]) { const [a, b] = at(hw + 1.6, e * (gHalf + 1.6)); s.post(a, b, 1, 3, post); s.lamp(a, b, 4); }
    }
  }

  const planter = (ca: number, cb: number, pe: number, tree: boolean) => {
    s.cols(box2(ca - pe, cb - pe, ca + pe, cb + pe), (x, z, a, b, d) => {
      const nz = st.n(x, 1, z);
      if (d > -1) { s.put(x, 0, z, trimFull); s.put(x, 1, z, slabState(st.trim.slab, "bottom")); return; }
      s.put(x, 0, z, "minecraft:moss_block");
      s.put(x, 1, z, nz < 0.25 ? leaves("flowering_azalea") : leaves("azalea"));
      if (tree && Math.hypot(a - ca, b - cb) < 0.75) for (let y = 1; y <= 2; y++) s.put(x, y, z, post);
    });
    if (tree) s.sdf(ca - 2.6, cb - 2.6, ca + 2.6, cb + 2.6, 3, 7, (a, b, y) => Math.hypot(a - ca, b - cb, y - 4.8) - 1.9, leaves("azalea"));
  };
  const pe = clamp(Math.floor(hi / 8), 1, 3) + 1, dc = (p.shape === "square" ? 0.55 : 0.5) * hi;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const ca = sx * dc, cb = sz * dc;
    if (Math.hypot(Math.max(Math.abs(ca) - pe, 0), Math.max(Math.abs(cb) - pe, 0)) < R1 + 1.5 || side(ca + sx * pe, cb + sz * pe).r > hi - 2) continue;
    planter(ca, cb, pe, p.finish >= 1 && pe >= 3);
  }

  if (p.pillars && hi >= 12) {
    for (let k = 0; k < n; k++) {
      const th = (k + 0.5) * step, rv = (hi - 2.2) / Math.cos(step / 2), a = Math.cos(th) * rv, b = Math.sin(th) * rv, h = Math.min(p.arcadeH + 3, limit - 2);
      s.cols(box2(a - 1.5, b - 1.5, a + 1.5, b + 1.5), (x, z) => { s.put(x, 1, z, `minecraft:${st.stone(x, 1, z)}`); });
      column(s, a, b, 2, h, { fam: st.trim, flare: true, shaft });
      s.lamp(a, b, h + 1);
    }
  }
  const lampR = R1 + 2.4;
  for (let i = 0; i < 8; i++) {
    const th = (i + 0.5) * TAU / 8, a = Math.cos(th) * lampR, b = Math.sin(th) * lampR;
    if (lampR > hi - 3) break;
    s.post(a, b, 1, 3, post);
    s.lamp(a, b, 4);
  }
  for (let i = 0; i < p.statues; i++) {
    const d = dirs[i >> 1]!, lat = i % 2 === 0 ? 2.4 : -2.4, rs = hi - 2.6;
    if (rs < R1 + 3) break;
    const a = d[0] * rs - d[1] * lat, b = d[1] * rs + d[0] * lat, [x, z] = s.col(a, b);
    s.put(x, 1, z, baseFull);
    s.put(x, 2, z, trimFull);
    for (let y = 3; y <= 4; y++) s.put(x, y, z, post);
    s.put(x, 5, z, trimFull);
  }
}
