import type { KindSpec } from "./types.js";
import { rectOutline } from "./common.js";
import { archTrim, carveOpening, cornice, crenellate, flag, hangLamp, inward, slitAt, spiral, windowSlit } from "./parts.js";
import { ellipse, rect, type Shape } from "./shapes.js";
import type { Site } from "./site.js";

export type KeepP = {
  seed: number; size: number; ha: number; hd: number; floors: number; floorH: number; turret: "round" | "square" | "none"; tr: number;
  roof: "battlement" | "hip" | "flat"; fore: boolean; finish: number; ruin: number;
};
export type KeepCfg = Omit<KeepP, "seed" | "size" | "ruin">;
export const FORE_LEN = 9;

export function keepHeight(p: Pick<KeepP, "floors" | "floorH" | "roof" | "ha" | "hd" | "turret">): number {
  const roof = p.roof === "hip" ? Math.round(Math.min(p.ha, p.hd) * 0.9) + 2 : p.ha >= 9 && p.hd >= 9 ? 7 : 3;
  return p.floors * p.floorH + 1 + roof + (p.turret === "none" ? 0 : 7);
}

export const spec: KindSpec<KeepP> = {
  id: "keep",
  blurb: "square castle keep with corner turrets, machicolations, crenellations, floors and a forebuilding stair",
  size: { min: 20, def: 40, max: 90 },
  resolve(r, size) {
    const turret = r.pick("turret", ["round", "square", "none"] as const, r.rng.weighted(["round", "square", "none"] as const, v => v === "round" ? 5 : v === "square" ? 3 : 1));
    const tr = r.int("tr", 2, 5, size < 32 ? 2 : size < 56 ? 3 : 4);
    const ha = r.int("ha", 5, 40, Math.max(5, Math.floor(size / 2) - tr - 3));
    const hd = r.int("hd", 5, 40, Math.max(5, Math.round(ha * r.rng.range(0.8, 1))));
    const floors = r.int("floors", 2, 7, Math.min(6, Math.max(3, Math.round(ha / 3.2))));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, ha, hd, floors, floorH: r.int("floorH", 4, 8, r.rng.int(5, 7)), turret, tr,
      roof: r.pick("roof", ["battlement", "hip", "flat"] as const, r.rng.chance(0.6) ? "battlement" : "hip"), fore: r.bool("fore", 0.6), finish: r.int("finish", 0, 2),
      ruin: r.num("ruin", 0, 1, 0)
    };
  },
  outline: p => rectOutline(-(p.ha + p.tr + 3), -(p.hd + p.tr + 3), p.ha + p.tr + 3, p.hd + p.tr + 3 + (p.fore ? FORE_LEN : 0)),
  height: p => keepHeight(p),
  build(s, p) { buildKeep(s, p); }
};

/** Draw a keep in the frame of `s` (centred on the origin, front towards +b); reused by the castle. */
export function buildKeep(s: Site, k: KeepCfg): void {
  const st = s.style, { ha, hd, floors, floorH, turret, tr, roof, finish } = k;
  const H = floors * floorH, T = ha >= 9 && hd >= 9 ? 2 : 1;
  const body = rect(0, 0, ha, hd), inner = rect(0, 0, ha - T, hd - T);
  const trim = `minecraft:${st.trim.full}`, pane = `minecraft:${st.glass}`;
  const masonry = (x: number, y: number, z: number) => finish === 1 && y > floorH && y < H ? st.wall(x, y, z) : finish === 2 && y % floorH === 0 ? trim : st.stone(x, y, z);

  s.foundation(rect(0, 0, ha + 2, hd + 2));
  // batter at the foot of the walls
  s.cols(rect(0, 0, ha + 1, hd + 1), (x, z, a, b) => {
    if (body.sd(a, b) <= 0) return;
    s.put(x, 0, z, st.stone(x, 0, z));
    const [da, db] = inward(body, a, b);
    s.stairCol(x, 1, z, st.body, da, db);
  });
  s.fill(body, 0, 0, (x, y, z) => st.floor(x, y, z));
  s.shell(body, T, 1, H - 1, masonry);
  // string courses and corner buttresses
  for (let f = 1; f < floors; f++) s.shell(rect(0, 0, ha + 1, hd + 1), 1, f * floorH, f * floorH, (x, y, z) => st.stone(x, y, z));
  for (const sa of [-1, 1]) for (const sb of [-1, 1]) s.post(sa * (ha + 1), sb * (hd + 1), 1, 2, (x, y, z) => st.stone(x, y, z));
  // pilasters rising to the parapet
  if (ha >= 8 && hd >= 8) {
    const ring = rect(0, 0, ha + 1, hd + 1), along = ring.along!;
    s.cols(ring, (x, z, a, b, d) => {
      if (d <= -1 || Math.floor(along(a, b) + 4096) % 6 !== 0) return;
      for (let y = 1; y < H - 1; y++) s.put(x, y, z, st.stone(x, y, z));
      const [da, db] = inward(ring, a, b);
      s.stairCol(x, H - 1, z, st.trim, da, db);
    });
  }
  // floors and a stair
  for (let f = 1; f < floors; f++) s.fill(inner, f * floorH, f * floorH, (x, y, z) => st.floor(x, y, z));
  s.fill(body, H, H, (x, y, z) => st.stone(x, y, z));
  const rs = 2, sa = -(ha - T) + rs, sb = -(hd - T) + rs;
  if (ha >= 6 && hd >= 6) {
    const sp = spiral(s, sa, sb, rs + 0.4, 1, H - 1, st.body, { n: floorH, rNewel: 1.5 });
    const disc = ellipse(sa, sb, rs + 0.4);
    for (let f = 1; f <= floors; f++) s.cols(disc, (x, z, a, b) => { if (sp.hole(a, b, f * floorH)) s.clear(x, f * floorH, z); });
  }

  // windows
  for (const [da, db] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
    const half = da === 0 ? ha : hd, face = da === 0 ? hd : ha, axis = da === 0 ? "b" : "a";
    const step = half >= 14 ? 5 : 4;
    for (let u = -Math.floor((half - 3) / step) * step; u <= half - 3; u += step) {
      if (db === 1 && Math.abs(u) < 3) continue;
      const pa = da === 0 ? u : da * (face - 0.5), pb = da === 0 ? db * (face - 0.5) : u;
      for (let f = 0; f < floors; f++) {
        const y0 = f * floorH + (f === 0 ? 3 : 2), y1 = f === 0 ? y0 : f === floors - 1 ? y0 + 2 : y0 + 1, hw = f === floors - 1 && half >= 8 ? 1.1 : 0.6;
        windowSlit(s, pa, pb, axis, hw, y0, y1, pane);
        windowSlit(s, pa, pb, axis, hw + (f === 0 ? 0 : 1), y1 + 1, y1 + 1, trim);
        if (f > 0) windowSlit(s, pa, pb, axis, hw + 1, y0 - 1, y0 - 1, trim);
      }
    }
  }

  // entrance, with an optional forebuilding in front of it
  const doorH = Math.min(4, floorH - 1);
  carveOpening(s, 0, hd, "b", 1, doorH, T + 1, 1, false);
  archTrim(s, 0, hd, "b", 1, doorH, 1, trim, 1);
  if (k.fore) forebuilding(s, k, hd, floorH);

  // top
  const turretTop = roof === "hip" ? H + 6 : H + 8;
  const crown = roof !== "hip" && ha >= 9 && hd >= 9;
  if (roof === "hip") {
    const Rr = Math.min(ha, hd) + 1.5, cap = Math.round(Math.min(ha, hd) * 0.9) + 1.4;
    cornice(s, rect(0, 0, ha + 1, hd + 1), H, st.trim);
    s.fill(rect(0, 0, ha + 1, hd + 1), H, H, (x, y, z) => st.stone(x, y, z), -1);
    const shape = rect(0, 0, ha + 1.5, hd + 1.5);
    s.skin(shape, H + 1, (a, b) => H + 1.4 + Math.min(cap, 0.9 * (Math.min(ha + 1.5 - Math.abs(a), hd + 1.5 - Math.abs(b)))), st.roof, { thick: 2 });
    void Rr;
  } else {
    const ring = rect(0, 0, ha + 1, hd + 1), along = ring.along!;
    if (roof === "battlement") {
      cornice(s, ring, H - 1, st.trim);
      s.shell(ring, 1, H, H, (x, y, z) => st.stone(x, y, z));
      s.cols(ring, (x, z, a, b, d) => { if (d > -1 && Math.floor(along(a, b) + 4096) % 4 === 3 && (Math.abs(a) <= ha - 2 || Math.abs(b) <= hd - 2)) { s.clear(x, H, z); s.clear(x, H - 1, z); } });
      crenellate(s, ring, H + 1, `minecraft:${st.base.full}`, 1, 1);
    } else {
      s.shell(ring, 1, H, H + 1, (x, y, z) => y === H ? st.stone(x, y, z) : trim);
    }
  }
  const cols: [number, number][] = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
  if (crown) {
    const ca = Math.max(4, Math.round(ha * 0.55)), cb = Math.max(4, Math.round(hd * 0.55)), up = rect(0, 0, ca, cb);
    s.shell(up, 1, H + 1, H + 4, masonry);
    s.fill(up, H + 5, H + 5, (x, y, z) => st.stone(x, y, z));
    s.shell(rect(0, 0, ca + 1, cb + 1), 1, H + 4, H + 4, (x, y, z) => st.stone(x, y, z));
    crenellate(s, rect(0, 0, ca + 1, cb + 1), H + 5, `minecraft:${st.base.full}`, 1, 1);
    for (const [da, db] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
      const pa = da * (ca - 0.5), pb = db * (cb - 0.5), axis = da === 0 ? "b" : "a";
      for (const off of da === 0 ? (ca >= 9 ? [-3, 3] : [0]) : (cb >= 9 ? [-3, 3] : [0])) {
        const qa = da === 0 ? off : pa, qb = da === 0 ? pb : off;
        windowSlit(s, qa, qb, axis, 0.6, H + 2, H + 3, `minecraft:${st.glass}`);
        windowSlit(s, qa, qb, axis, 1.6, H + 4, H + 4, trim);
      }
    }
    flag(s, 0, 0, H + 6, 5, st.palette[0]!, 1, 0);
  }
  if (turret !== "none") {
    for (const [ia, ib] of cols) turretAt(s, k, ia * ha, ib * hd, turretTop, ia, ib);
  }
  const color = st.palette[0]!;
  if (roof !== "hip" && turret === "none" && !crown) flag(s, 0, 0, H + 1, 6, color, 1, 0);
  for (let f = 1; f <= floors; f++) {
    if (!(ha >= 6)) break;
    for (const [la, lb] of [[0, 0], [ha / 2, hd / 2], [-ha / 2, hd / 2], [ha / 2, -hd / 2]] as const) hangLamp(s, Math.round(la), Math.round(lb), f * floorH - 1);
  }
}

function turretAt(s: Site, k: KeepCfg, ta: number, tb: number, top: number, ia: number, ib: number) {
  const st = s.style, { ha, hd, tr, turret, roof, floorH, floors } = k;
  const round = turret === "round", body = rect(0, 0, ha, hd);
  const plan = (r: number): Shape => round ? ellipse(ta, tb, r) : rect(ta, tb, r, r);
  const trim = `minecraft:${st.trim.full}`;
  s.foundation(plan(tr + 1));
  const outside = (a: number, b: number) => body.sd(a, b) > 0;
  s.shell(plan(tr), 1, 0, top - 1, (x, y, z, a, b) => outside(a, b) ? (y === 0 ? st.floor(x, y, z) : st.stone(x, y, z)) : undefined);
  for (let f = 0; f <= floors; f++) {
    const y = f * floorH;
    if (y <= top && y > 0) s.fill(plan(tr), y, y, (x, yy, z, a, b) => outside(a, b) ? st.floor(x, yy, z) : undefined);
  }
  s.fill(plan(tr), top, top, (x, y, z, a, b) => outside(a, b) ? st.stone(x, y, z) : undefined);
  const dx = ia * (tr - 0.5) * (round ? 0.72 : 1), dz = ib * (tr - 0.5) * (round ? 0.72 : 1);
  for (let f = 0; f < floors + 0; f++) slitAt(s, ta + dx * 1, tb + dz * 0 + (round ? dz : 0) * 1, f * floorH + (f === 0 ? 3 : 3), `minecraft:${st.glass}`);
  if (roof === "hip") {
    const R = tr + 1.5, capH = Math.min(7, Math.round(1.5 * (tr + 1)));
    s.fill(plan(tr + 1), top, top, (x, y, z, a, b) => outside(a, b) || true ? st.stone(x, y, z) : undefined, -1);
    cornice(s, plan(tr + 1), top, st.trim);
    s.skin(plan(R), top + 1, (a, b) => top + 1.4 + Math.min(capH, capH / (tr + 1) * (R - (round ? Math.hypot(a - ta, b - tb) : Math.max(Math.abs(a - ta), Math.abs(b - tb))))), st.roof, { thick: 2 });
    s.brazier(ta, tb, top + capH + 3, 1);
  } else {
    const ring = plan(tr + 1);
    cornice(s, ring, top - 1, st.trim);
    s.shell(ring, 1, top, top, (x, y, z) => st.stone(x, y, z));
    s.fill(ring, top, top, (x, y, z) => st.stone(x, y, z));
    crenellate(s, ring, top + 1, `minecraft:${st.base.full}`, 1, 1);
    flag(s, ta, tb, top + 1, 4, st.palette[0]!, -ia, 0);
  }
  void trim;
}

function forebuilding(s: Site, k: KeepCfg, hd: number, floorH: number) {
  const st = s.style, fw = 3, depth = 6, h = floorH + 2;
  const box = rect(0, hd + (depth + 1) / 2, fw, depth / 2);
  const trim = `minecraft:${st.trim.full}`;
  s.foundation(rect(0, hd + (depth + 1) / 2, fw + 1, depth / 2 + 1));
  s.fill(box, 0, 0, (x, y, z) => st.floor(x, y, z));
  s.shell(box, 1, 1, h - 1, (x, y, z) => st.stone(x, y, z));
  s.fill(box, h, h, (x, y, z) => st.stone(x, y, z));
  carveOpening(s, 0, hd + depth, "b", 1, Math.min(4, floorH - 1), 2, 1, false);
  archTrim(s, 0, hd + depth, "b", 1, Math.min(4, floorH - 1), 1, trim, 1);
  carveOpening(s, 0, hd, "b", 1, Math.min(4, floorH - 1), 2, 1, false);
  for (const sa of [-1, 1]) {
    s.post(sa * (fw + 0.5 - 0.5), hd + depth, 1, h - 1, trim);
    windowSlit(s, sa * fw, hd + 3.5, "a", 0.6, 3, 4, `minecraft:${st.glass}`);
  }
  crenellate(s, rect(0, hd + (depth + 1) / 2, fw, depth / 2), h + 1, `minecraft:${st.base.full}`, 1, 1);
  hangLamp(s, 0, hd + depth - 1, Math.min(4, floorH - 1) + 1);
  hangLamp(s, 0, hd + 2, Math.min(4, floorH - 1) + 1);
  void k;
}
