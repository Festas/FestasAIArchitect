import type { V2 } from "../geo.js";
import type { KindSpec } from "./types.js";
import { clamp } from "./common.js";
import { archTrim, carveOpening, cornice, finial, hangLamp, pyramidRoof, windowSlit } from "./parts.js";
import { box2 as rawBox, ellipse, intersect, rect, union } from "./shapes.js";
import type { Site } from "./site.js";

export type CathedralP = {
  seed: number; size: number; naveW: number; aisleW: number; bays: number; bayLen: number; cbays: number; tdepth: number; crossW: number;
  armLen: number; vaultH: number; roofRise: number; towerH: number; spire: number; fleche: boolean; roseR: number; apseR: number; Lt: number;
  OW: number; TW: number; towers: number; finish: number;
};

/** Offsets along the axis (local z), measured from the centre of the plan. */
export function cathedralZ(p: Pick<CathedralP, "Lt" | "tdepth" | "bays" | "bayLen" | "crossW" | "cbays" | "apseR">) {
  const front = p.Lt / 2;
  const naveEnd = front - p.tdepth;
  const crossFront = naveEnd - p.bays * p.bayLen;
  const crossBack = crossFront - p.crossW;
  const choirEnd = crossBack - p.cbays * p.bayLen;
  return { front, naveEnd, crossFront, crossBack, choirEnd, cross: (crossFront + crossBack) / 2, apseEnd: choirEnd - p.apseR };
}

export const spec: KindSpec<CathedralP> = {
  id: "cathedral",
  blurb: "cruciform cathedral: ribbed-vault nave with aisles, flying buttresses, transept, apse, twin west towers with spires and a rose window",
  size: { min: 60, def: 110, max: 160 },
  resolve(r, size) {
    const naveW = r.odd("naveW", 7, 17, clamp(Math.round(size * 0.085), 7, 15));
    const aisleW = r.int("aisleW", 3, 6, naveW >= 13 ? 5 : naveW >= 9 ? 4 : 3);
    const OW = naveW + 2 * aisleW + 6;
    const bayLen = r.int("bayLen", 5, 7, size > 120 ? 7 : 6);
    const cbays = r.int("cbays", 1, 4, size > 120 ? 3 : 2);
    const tdepth = Math.round((OW - naveW) / 2) + 2;
    const crossW = naveW + 2;
    const apseR = Math.ceil(OW / 2);
    const bays = r.int("bays", 2, 11, clamp(Math.floor((size - tdepth - crossW - cbays * bayLen - apseR) / bayLen), 2, 11));
    const Lt = tdepth + bays * bayLen + crossW + cbays * bayLen + apseR;
    const armLen = r.int("armLen", 3, 14, Math.max(4, Math.round(OW * r.rng.range(0.3, 0.55))));
    const vaultH = r.int("vaultH", 14, 40, Math.round(naveW * 1.7 + 4));
    const roofRise = Math.round((naveW + 2) * 0.5) + 2;
    const towers = r.int("towers", 1, 2, 2);
    const towerH = r.int("towerH", 20, 90, Math.round(vaultH * r.rng.range(1.7, 2.3)) + 6);
    const spire = r.int("spire", 8, 40, Math.round(towerH * r.rng.range(0.28, 0.42)));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, naveW, aisleW, bays, bayLen, cbays, tdepth, crossW, armLen, vaultH, roofRise, towerH, spire,
      fleche: r.bool("fleche", 0.7), roseR: r.int("roseR", 2, 7, clamp(Math.round(naveW * 0.4), 3, 6)), apseR, Lt, OW, TW: OW + 2 * armLen, towers, finish: r.int("finish", 0, 2)
    };
  },
  outline(p) {
    const z = cathedralZ(p), hw = p.OW / 2 + 6, tw = p.TW / 2 + 4, m = 6;
    const t1 = z.crossFront + m, t0 = z.crossBack - m, ap = z.choirEnd, R = p.apseR + m;
    const pts: V2[] = [[-hw, z.front + 4], [hw, z.front + 4], [hw, t1], [tw, t1], [tw, t0], [hw, t0], [hw, ap]];
    for (let i = 1; i < 8; i++) { const t = i * Math.PI / 8; pts.push([Math.cos(t) * R, ap - Math.sin(t) * R]); }
    pts.push([-hw, ap], [-hw, t0], [-tw, t0], [-tw, t1], [-hw, t1]);
    return pts;
  },
  height: p => Math.max(p.towerH + p.spire + 6, p.vaultH + p.roofRise + Math.round(p.spire * 0.7) + 8),
  build(s, p) { buildCathedral(s, p); }
};

const R = Math.round;
/** Box over an inclusive range of cells: its edges sit between cells, so walls keep their thickness at any yaw. */
const box2 = (a0: number, b0: number, a1: number, b1: number) => rawBox(a0 - 0.5, b0 - 0.5, a1 + 0.5, b1 + 0.5);

/** Pointed-arch test: is height y inside an opening of half width hwO whose arch springs at `spring` and peaks at `top`? */
function ogive(u: number, y: number, hwO: number, spring: number, top: number): boolean {
  if (y <= spring) return Math.abs(u) <= hwO;
  if (y > top) return false;
  const t = (y - spring) / (top - spring + 0.5);
  return Math.abs(u) <= hwO * Math.sqrt(1 - t * t * 0.95) + 0.2;
}

function buildCathedral(s: Site, p: CathedralP) {
  const st = s.style, z = cathedralZ(p);
  const hn = (p.naveW - 1) / 2, hw = (p.OW - 1) / 2, hT = hw + p.armLen, { vaultH, bayLen } = p;
  const F = R(z.front) - 1, N = R(z.naveEnd), X1 = R(z.crossFront), Xb = R(z.crossBack), Zc = R(z.choirEnd);
  const cm = (Xb + X1 - 1) / 2, apc = Zc - 0.5, aisleH = Math.max(7, Math.round(vaultH * 0.45)), arcH = aisleH - 1;
  const hc = (p.crossW - 1) / 2 + 0.5, slope = p.roofRise / (hn + 2.4), lo = vaultH + 1;
  const full = (f: { full: string }) => `minecraft:${f.full}`;
  const stone = (x: number, y: number, z2: number) => st.stone(x, y, z2);
  const hApse = hn + 1.5;
  const win = (k: number) => p.finish === 0 ? `minecraft:${st.glass}` : `minecraft:${st.paneOf(st.palette[((k % 3) + 3) % 3]!)}`;

  const nave = box2(-hw, X1, hw, N - 1), choir = box2(-hw, Zc, hw, Xb - 1), cross = box2(-hT, Xb, hT, X1 - 1);
  const fac = box2(-hw, N, hw, F);
  const lowerApse = intersect(ellipse(0, apc, hw + 0.5), box2(-hw - 1, apc - hw - 2, hw + 1, Zc - 1));
  const upperApse = intersect(ellipse(0, apc, hApse), box2(-hw - 1, apc - hw - 2, hw + 1, Zc - 1));
  const plan = union(nave, choir, cross, fac, lowerApse);
  const inCross = (b: number) => b >= Xb - 0.5 && b <= X1 - 0.5;
  const bayT = (b: number) => b >= X1 ? (((b - X1) % bayLen) + bayLen) % bayLen : (((Xb - 1 - b) % bayLen) + bayLen) % bayLen;
  const dropMax = Math.max(3, Math.round(hn * 0.75));
  const prof = (u: number, half: number) => vaultH - 1 - Math.round(Math.pow(Math.min(1, u / half), 1.7) * dropMax);

  s.foundation(union(plan, box2(-hw, N, hw, F)));
  s.fill(plan, 0, 0, (x, y, z2, a, b) => Math.abs(a) <= 0.5 && b < N && b > apc - hn ? full(st.base) : st.floor(x, y, z2));

  // outer walls: aisles low, transept and apse high
  s.cols(plan, (x, z2, a, b, d) => {
    if (d <= -2) return;
    const ac = Math.abs(a), top = inCross(b) ? vaultH : b < Zc ? aisleH : ac >= hw - 1.5 ? aisleH : 0;
    let du = 99, wh = arcH - 3, k = 0;
    if (b < Zc) { const ang = Math.atan2(b - apc, a), q = Math.round(ang / (Math.PI / 12)); du = Math.abs(ang - q * Math.PI / 12) * Math.hypot(a, b - apc); k = q; }
    else if (inCross(b)) { if (ac > hw + 0.5 && ac < hT - 2) { du = ((ac - hw - 2) % 5 + 5) % 5 - 2; wh = vaultH - 7; k = Math.floor((ac - hw) / 5); } }
    else if (b < N) { du = bayT(b) - (bayLen - 1) / 2; k = Math.floor((b - X1) / bayLen); }
    for (let y = 1; y <= top; y++) {
      if (y >= 3 && y <= top - 1 && du !== 99 && ogive(du, y - 3, 1.1, wh - 3, wh) ) { s.put(x, y, z2, win(k)); continue; }
      s.put(x, y, z2, y === top || y === 1 ? full(st.base) : stone(x, y, z2));
    }
  });
  // arcade walls of the nave and choir (two blocks thick so that the arches stay solid at any yaw)
  const arcade = (b0: number, b1: number) => {
    const pierRows = box2(hn + 1, b0, hn + 2, b1);
    for (const sa of [-1, 1]) {
      const sh = sa < 0 ? box2(-hn - 2, b0, -hn - 1, b1) : pierRows;
      s.cols(sh, (x, z2, a, b) => {
        const t = bayT(b), pier = t === 0;
        const yMax = vaultH;
        for (let y = 1; y <= yMax; y++) {
          const open = !pier && ogive(t - bayLen / 2, y, Math.floor((bayLen - 2) / 2) + 0.5, arcH - 2, arcH);
          if (open && y > 0) continue;
          const sill = aisleH + 4, win2 = !pier && y >= sill && y <= vaultH - 2 && ogive(t - bayLen / 2, y - sill, 1.2, (vaultH - 2 - sill) - 2, vaultH - 2 - sill);
          if (win2) { s.put(x, y, z2, win(Math.floor((b - X1) / bayLen))); continue; }
          const rib = pier ? full(st.trim) : y === arcH + 1 || y === aisleH + 3 ? full(st.trim) : stone(x, y, z2);
          s.put(x, y, z2, rib);
        }
      });
    }
  };
  arcade(X1, N - 1);
  arcade(Zc, Xb - 1);
  // clustered shafts rising from the piers to the springing of the vault
  for (const sa of [-1, 1]) {
    for (const [b0, b1] of [[X1, N - 1], [Zc, Xb - 1]] as const) {
      for (let b = b0; b <= b1; b++) {
        if (bayT(b) !== 0) continue;
        s.fill(box2(sa * hn, b, sa * hn, b), 1, prof(hn + 0.5, hn + 0.5), (x, y, z2) => y === 1 ? full(st.base) : st.shaft);
      }
    }
  }
  // the upper apse closes the high choir
  s.shell(upperApse, 1.9, 1, vaultH, (x, y, z2, a, b) => {
    const k = Math.round(Math.atan2(b - apc, a) / (Math.PI / 8));
    if (y > aisleH + 3 && y <= vaultH - 2 && ((k % 2) + 2) % 2 === 0 && Math.abs(Math.atan2(b - apc, a) - k * Math.PI / 8) * hApse < 1.1 && y >= aisleH + 5) return win(k);
    return y === arcH + 1 || y === aisleH + 3 ? full(st.trim) : stone(x, y, z2);
  });

  // vault: pointed section, ribs lowered by one block, groins in the crossing and a half dome over the apse
  let rib = false;
  const under = (a: number, b: number): number | undefined => {
    const ua = Math.abs(a);
    if (b < Zc) {
      const r = Math.hypot(a, b - apc);
      if (r > hApse) return undefined;
      const ang = Math.atan2(b - apc, a), q = Math.abs(ang / (Math.PI / 8) - Math.round(ang / (Math.PI / 8))) * r;
      rib = q < 0.7 || r < 1.2;
      return prof(r, hApse) - (rib ? 1 : 0);
    }
    const ub = Math.abs(b - cm);
    if (inCross(b)) {
      const y1 = ua <= hn + 0.5 ? prof(ua, hn + 0.5) : vaultH, y2 = prof(ub, hc);
      rib = Math.abs(ua - ub) < 0.8 || ua < 0.6 || ub < 0.6;
      return Math.min(y1, y2) - (rib ? 1 : 0);
    }
    if (ua > hn + 0.5) return undefined;
    const t = bayT(b), tb = Math.min(t, bayLen - t) / (bayLen / 2);
    rib = t === 0 || ua < 0.6 || Math.abs(ua - hn * (1 - tb)) < 0.7;
    return prof(ua, hn + 0.5) - (rib ? 1 : 0);
  };
  const lowerOf = (a: number, b: number) => { const v = under(a, b); return v === undefined ? undefined : Math.max(1, v); };
  const nb = [[s.c, -s.s], [-s.c, s.s], [s.s, s.c], [-s.s, -s.c]];
  const vaultShape = union(box2(-hn, Zc, hn, N - 1), box2(-hT + 1, Xb, hT - 1, X1 - 1), intersect(ellipse(0, apc, hApse), box2(-hw, apc - hw - 2, hw, Zc - 1)));
  s.cols(vaultShape, (x, z2, a, b) => {
    const y = lowerOf(a, b);
    if (y === undefined) return;
    const isRib = rib;
    let top = y;
    for (const [da, db] of nb) { const o = lowerOf(a + da, b + db); if (o !== undefined && o > top) top = o; }
    for (let yy = y; yy <= Math.min(top, vaultH); yy++) s.put(x, yy, z2, isRib && yy === y ? full(st.trim) : stone(x, yy, z2));
  });
  // ceilings of the aisles and ambulatory
  s.fill(plan, aisleH, aisleH, (x, y, z2, a, b) => inCross(b) || b >= N || (b >= Zc && Math.abs(a) <= hn + 2.4) || (b < Zc && Math.hypot(a, b - apc) <= hApse + 0.5) ? undefined : stone(x, y, z2));

  // roofs
  const longRoof = (a: number, b: number) => Math.abs(a) <= hn + 1.5 && b >= Zc - 1 && b <= F - 2 ? lo + 0.4 + (hn + 2.4 - Math.abs(a)) * slope : -1;
  const transRoof = (a: number, b: number) => Math.abs(b - cm) <= hc + 1.5 && Math.abs(a) <= hT + 1 ? lo + 0.4 + (hc + 0.9 - Math.abs(b - cm)) * slope : -1;
  const apseRoof = (a: number, b: number) => b < Zc - 1 ? lo + 0.4 + (hn + 2.4 - Math.hypot(a, b - apc)) * slope : -1;
  const roofShape = union(box2(-hn - 2, Zc - hw, hn + 2, F - 2), box2(-hT - 1, Xb - 1, hT + 1, X1));
  s.skin(roofShape, lo, (a, b) => Math.max(longRoof(a, b), transRoof(a, b), apseRoof(a, b)), st.roof, { thick: 2, steep: 0.5 });
  const aisleSlope = 0.45, aLo = aisleH + 1;
  const strips = [box2(hn + 2, X1, hw + 1, N - 1), box2(-hw - 1, X1, -hn - 2, N - 1), box2(hn + 2, Zc, hw + 1, Xb - 1), box2(-hw - 1, Zc, -hn - 2, Xb - 1)];
  const ring = intersect(ellipse(0, apc, hw + 1.5), box2(-hw - 2, apc - hw - 3, hw + 2, Zc - 1));
  s.skin(union(...strips, ring), aLo, (a, b) => {
    if (b < Zc) { const r = Math.hypot(a, b - apc); return r > hn + 2.2 ? aLo + 0.4 + (hw + 1.4 - r) * aisleSlope : -1; }
    return Math.abs(a) > hn + 2.2 ? aLo + 0.4 + (hw + 1.4 - Math.abs(a)) * aisleSlope : -1;
  }, st.roof, { thick: 2, steep: 0.5 });
  // west front: portal, rose window, gable and the towers
  const roseWin = (box: ReturnType<typeof box2>, uOf: (a: number, b: number) => number, rc: number, r: number) => {
    s.cols(box, (x, z2, a, b) => {
      const u = uOf(a, b);
      for (let y = Math.ceil(rc - r - 1); y <= Math.floor(rc + r + 1); y++) {
        const dy = y - rc, rr = Math.hypot(u, dy);
        if (rr > r + 1.1) continue;
        const ang = Math.atan2(dy, u), sector = Math.round(ang / (Math.PI / 4)), sp = Math.abs(ang - sector * Math.PI / 4) * rr;
        if (rr > r || rr > r - 0.9 || sp < 0.55) s.put(x, y, z2, full(st.trim));
        else s.put(x, y, z2, win(Math.floor((ang + Math.PI) / (Math.PI / 4))));
      }
    });
  };
  const pw = p.naveW >= 11 ? 3 : 2, ph = Math.min(aisleH, pw * 2 + 3), roseW = Math.min(p.roseR, Math.floor((vaultH - ph - 5) / 2));
  s.fill(box2(-hw, F - 1, hw, F), 1, aisleH, (x, y, z2) => y === aisleH ? full(st.base) : stone(x, y, z2));
  s.fill(box2(-hw, N, hw, F - 2), aisleH, aisleH, (x, y, z2, a) => Math.abs(a) <= hn + 2.4 ? undefined : stone(x, y, z2));
  if (p.towers === 2) {
    s.cols(box2(-hn, F - 1, hn, F), (x, z2, a) => {
      const top = Math.floor(lo + 0.4 + (hn + 1.4 - Math.abs(a)) * slope - 0.3);
      for (let y = 1; y <= top; y++) s.put(x, y, z2, y === top || y === vaultH || y === aisleH ? full(st.trim) : stone(x, y, z2));
    });
    carveOpening(s, 0, F - 0.5, "b", pw, ph, 3, 1, true);
    archTrim(s, 0, F + 0.5, "b", pw, ph, 0.9, full(st.trim), 1);
    if (roseW >= 2) roseWin(box2(-roseW - 1, F - 1, roseW + 1, F), a => a, Math.max(ph + roseW + 3, vaultH - roseW - 1), roseW);
  }
  const towers = p.towers === 2 ? [box2(-hw, N, -hn - 1, F), box2(hn + 1, N, hw, F)] : [box2(-hn - 2, N, hn + 2, F)];
  for (const tb of towers) {
    const ac = (tb.a0 + tb.a1) / 2, bc = (tb.b0 + tb.b1) / 2, ha = (tb.a1 - tb.a0) / 2, hb = (tb.b1 - tb.b0) / 2, th = p.towerH;
    s.shell(tb, 2, 1, th, (x, y, z2, a, b) => {
      if (y === 1 || y === aisleH + 1 || y === vaultH + 1 || y === th - 10 || y >= th - 1) return full(y === 1 ? st.base : st.trim);
      const m = ((Math.floor(tb.along!(a, b)) % 4) + 4) % 4;
      if (y >= th - 9 && y <= th - 3 && m >= 1 && m <= 2 && (y <= th - 5 || m === 1)) return win(m + y);
      if (y >= aisleH + 5 && y <= aisleH + 8 && m === 1) return win(y);
      return stone(x, y, z2);
    });
    s.fill(tb, th - 10, th - 10, (x, y, z2) => stone(x, y, z2));
    s.fill(tb, th, th, full(st.trim));
    pyramidRoof(s, ac, bc, ha, hb, th + 1, p.spire / Math.max(1, Math.min(ha, hb)), st.roof, { thick: 3 });
    for (const [pa, pb] of [[tb.a0 + 0.5, tb.b0 + 0.5], [tb.a1 - 0.5, tb.b0 + 0.5], [tb.a0 + 0.5, tb.b1 - 0.5], [tb.a1 - 0.5, tb.b1 - 0.5]] as const) {
      s.cols(box2(pa, pb, pa, pb), (x, z2, a, b) => { if (tb.sd(a, b) <= 0) for (let y = th + 1; y <= th + 4; y++) s.put(x, y, z2, y === th + 4 ? slabAbove(st) : full(st.trim)); });
    }
    const top = s.topAt(ac, bc, th + p.spire + 8);
    if (top >= 0) finial(s, ac, bc, top + 1, 5);
    s.on("detail", () => { for (const sb of [-1, 1]) { hangLamp(s, ac, bc + sb * (hb - 2.4), th - 11 + 0); } });
  }

  // transept gables with their rose windows
  const rT = Math.max(2, Math.min(p.roseR + 1, Math.floor((vaultH - 7) / 2))), rcT = vaultH - 2 - rT;
  for (const sa of [-1, 1]) {
    const eb = box2(sa < 0 ? -hT : hT - 1, Xb, sa < 0 ? -hT + 1 : hT, X1 - 1);
    s.cols(eb, (x, z2, a, b) => {
      const top = Math.floor(lo + 0.4 + (hc + 0.9 - Math.abs(b - cm)) * slope - 0.3);
      for (let y = vaultH + 1; y <= top; y++) s.put(x, y, z2, y === top ? full(st.trim) : stone(x, y, z2));
    });
    roseWin(eb, (a, b) => b - cm, rcT, rT);
  }

  // buttresses and flying buttresses along the nave and choir
  const piers: number[] = [];
  for (let k = 1; k < p.bays; k++) piers.push(X1 + k * bayLen);
  for (let k = 1; k < p.cbays; k++) piers.push(Xb - 1 - k * bayLen);
  const yOut = aisleH + 5, yIn = Math.max(vaultH - 3, yOut + 2), aIn = hn + 3, aOut = hw + 2;
  const flyY = (ai: number) => Math.round(yOut + (yIn - yOut) * Math.pow((aOut - ai) / (aOut - aIn), 1.5));
  for (const b of piers) {
    for (const sa of [-1, 1]) {
      const px = box2(sa < 0 ? -aOut : hw + 1, b - 1, sa < 0 ? -hw - 1 : aOut, b + 1);
      s.fill(px, 1, yOut, (x, y, z2) => y === 1 ? full(st.base) : stone(x, y, z2));
      s.fill(box2(sa * aOut, b, sa * aOut, b), yOut + 1, yOut + 3, full(st.trim));
      for (let ai = aOut; ai >= aIn; ai--) {
        const y1 = flyY(ai), y2 = ai > aIn ? flyY(ai - 1) : y1;
        s.fill(box2(sa * ai, b - 1, sa * ai, b + 1), y1 - 1, Math.max(y1, y2), (x, y, z2) => y === y1 - 1 ? full(st.trim) : stone(x, y, z2));
      }
    }
  }

  // crossing spire
  if (p.fleche) {
    const top = s.topAt(0, cm, vaultH + p.roofRise + 6);
    if (top >= 0) {
      const base = top + 1;
      s.cols(rect(0, cm, 2, 2), (x, z2, a, b) => {
        const t = s.topAt(a, b, top);
        for (let y = Math.max(t + 1, 1); y <= base + 4; y++) s.put(x, y, z2, y === base + 4 || y === base ? full(st.trim) : Math.abs(a) > 1.5 && Math.abs(b - cm) > 1.5 ? full(st.trim) : stone(x, y, z2));
      });
      pyramidRoof(s, 0, cm, 2, 2, base + 5, Math.max(1.2, p.spire * 0.9 / 2), st.roof, { thick: 3 });
      const t2 = s.topAt(0, cm, base + 5 + p.spire + 4);
      if (t2 >= 0) finial(s, 0, cm, t2 + 1, 5);
    }
  }

  // altar, carpet and lights
  s.fill(rect(0, Zc + 1, 3, 2), 1, 1, (x, y, z2) => stone(x, y, z2));
  s.fill(rect(0, Zc + 1, 1, 1), 2, 2, full(st.trim));
  s.glowAt(0, Zc + 1, 3);
  s.lamp(-2, Zc + 2, 2);
  s.lamp(2, Zc + 2, 2);
  s.fill(box2(-1, Zc + 4, 1, F - 2), 1, 1, (x, y, z2, a, b) => b <= Xb + 1 || b >= X1 - 1 ? `minecraft:${st.palette[0]}_carpet` : undefined);
  for (let b = X1 + Math.floor(bayLen / 2); b < N; b += bayLen) {
    hangLamp(s, 0, b, vaultH - 3);
    for (const sa of [-1, 1]) hangLamp(s, sa * (hn + 3 + Math.floor((p.aisleW - 1) / 2)), b, aisleH - 1);
  }
  for (let b = Xb - 1 - Math.floor(bayLen / 2); b >= Zc; b -= bayLen) hangLamp(s, 0, b, vaultH - 3);
  hangLamp(s, 0, cm, vaultH - 3);
  void windowSlit; void cornice; void ellipse;
}
const slabAbove = (st: Site["style"]) => st.slab(st.trim, "bottom");
