import type { V2 } from "../geo.js";
import { mixAt } from "../materials.js";
import { slab as slabState } from "../prims.js";
import type { KindSpec } from "./types.js";
import { clamp } from "./common.js";
import { flora, pickIdx } from "./e_helpers.js";
import { column, hangBanner } from "./parts.js";
import { poly } from "./shapes.js";
import type { Site } from "./site.js";

export type ColonnadeP = {
  seed: number; size: number; bend: number; width: number; colH: number; spacing: number; rows: number; roof: "pitched" | "flat" | "shed";
  backWall: boolean; steps: boolean; statues: boolean; finish: number;
};

/** Centre line of the colonnade: radius of curvature (0 when straight) and the half sweep angle in radians. */
export function colonnadeArc(p: Pick<ColonnadeP, "size" | "bend">) {
  const sweep = p.bend * Math.PI / 180;
  return sweep < 0.02 ? { R: 0, half: 0 } : { R: p.size / sweep, half: sweep / 2 };
}

/** Local point on the centre line (offset 0) or shifted towards +z (positive offset is in front, towards the concave side). */
export function colonnadePoint(p: Pick<ColonnadeP, "size" | "bend">, t: number, off: number): V2 {
  const { R, half } = colonnadeArc(p);
  if (R === 0) return [t * p.size, off];
  const ph = t * 2 * half, rr = R - off;
  return [Math.sin(ph) * rr, R - Math.cos(ph) * rr];
}

export const spec: KindSpec<ColonnadeP> = {
  id: "colonnade",
  blurb: "long stoa or portico: a straight or curved roofed colonnade with a back wall, steps and a pitched or flat roof",
  size: { min: 24, def: 70, max: 160 },
  resolve(r, size) {
    const width = r.odd("width", 7, 17, size < 40 ? 9 : r.rng.int(9, 15));
    const maxBend = Math.floor((size / (width / 2 + 7)) * 180 / Math.PI);
    const bend = r.int("bend", 0, 170, r.rng.chance(0.5) ? 0 : r.rng.int(30, 150));
    const colH = r.int("colH", 6, 14, clamp(Math.round(7 + size / 25), 7, 12));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, bend: Math.min(bend, Math.min(170, Math.max(0, maxBend))), width, colH, spacing: r.int("spacing", 3, 5, r.rng.int(3, 4) + (colH >= 9 ? 1 : 0)),
      rows: r.int("rows", 1, 2, width >= 13 ? 2 : 1), roof: r.pick("roof", ["pitched", "flat", "shed"] as const), backWall: r.bool("backWall", 0.7),
      steps: r.bool("steps", 0.85), statues: r.bool("statues", 0.4), finish: r.int("finish", 0, 2)
    };
  },
  outline(p) {
    const e = p.width / 2 + 5, n = 22, pts: V2[] = [];
    if (colonnadeArc(p).R === 0) return [[-p.size / 2 - 4, -e], [p.size / 2 + 4, -e], [p.size / 2 + 4, e], [-p.size / 2 - 4, e]];
    const ext = 4 / p.size;
    for (let i = 0; i <= n; i++) pts.push(colonnadePoint(p, -0.5 - ext + (1 + 2 * ext) * i / n, -e));
    for (let i = n; i >= 0; i--) pts.push(colonnadePoint(p, -0.5 - ext + (1 + 2 * ext) * i / n, e));
    return pts;
  },
  height: p => 2 + p.colH + 3 + (p.roof === "pitched" ? Math.round(p.width * 0.35) + 1 : p.roof === "shed" ? 3 : 1),
  build(s, p) { buildColonnade(s, p); }
};

/** Coordinates along the colonnade: s = arc length along the centre line, v = distance towards the front (concave side). */
function frame(p: ColonnadeP) {
  const { R } = colonnadeArc(p);
  return {
    toUV(a: number, b: number): { s: number; v: number; ph: number } {
      if (R === 0) return { s: a, v: b, ph: 0 };
      const ph = Math.atan2(a, R - b);
      return { s: ph * R, v: R - Math.hypot(a, R - b), ph };
    },
    at(sv: number, v: number): V2 {
      if (R === 0) return [sv, v];
      const ph = sv / R;
      return [Math.sin(ph) * (R - v), R - Math.cos(ph) * (R - v)];
    },
    /** Local directions of +s and +v at an angle. */
    dirs(ph: number): { ds: V2; dv: V2 } { return { ds: [Math.cos(ph), Math.sin(ph)], dv: [-Math.sin(ph), Math.cos(ph)] }; }
  };
}

function buildColonnade(s: Site, p: ColonnadeP): void {
  const st = s.style, fr = frame(p), arc = colonnadeArc(p);
  const w = p.width, hw = w / 2, half = p.size / 2, yc = 1 + p.colH;
  const vf = hw - 1.5, vBack = p.backWall ? -hw + 2.5 : -vf, vMid = (vf + vBack) / 2;
  const rowsV = p.backWall ? [vf, ...(p.rows === 2 ? [vMid] : [])] : [vf, -vf, ...(p.rows === 2 ? [0] : [])];
  const sCol = half - 1.0, spcS = arc.R ? p.spacing * arc.R / (arc.R - vf) : p.spacing;
  const nCol = Math.max(2, Math.round(2 * sCol / spcS) + 1), spc = 2 * sCol / (nCol - 1);
  const rad = p.colH >= 8 && p.spacing >= 4 ? (p.spacing >= 5 ? 1.3 : 1.0) : 0;
  const slope = w <= 9 ? 1 : 0.5;
  const pw = p.roof === "pitched" && slope === 0.5 ? Math.min(Math.round(1.5 * spc), Math.round(w * 0.35) + 1) : p.roof === "flat" && w >= 11 ? Math.min(Math.round(1.5 * spc), 6) : 0;
  const nearCol = (sv: number) => Math.abs(sv - (-sCol + clamp(Math.round((sv + sCol) / spc), 0, nCol - 1) * spc));
  const bayOf = (sv: number) => clamp(Math.floor((sv + sCol) / spc), 0, nCol - 2);
  const midDist = (sv: number) => Math.abs(sv - (-sCol + (bayOf(sv) + 0.5) * spc));
  const trimFull = `minecraft:${st.trim.full}`, baseFull = `minecraft:${st.base.full}`, roofFull = `minecraft:${st.roof.full}`;
  const shaft = st.shaft.startsWith("minecraft:") ? st.shaft : `minecraft:${st.shaft}`;
  const wallPost = `minecraft:${st.base.wall ?? "cobblestone_wall"}`;
  const limit = spec.height(p) - 1;
  const outline = poly(spec.outline(p));
  const runner = p.finish >= 2 ? `minecraft:${st.palette[0]}_carpet` : undefined;

  /** Height of the roof surface above the floor at a cross position. */
  const surface = (v: number): number => {
    if (p.roof === "flat") return yc + 3;
    if (p.roof === "shed") return yc + 4 + Math.floor((3 * (hw - v) / (2 * hw)) * 2) / 2;
    const q = slope * (hw - Math.abs(v));
    return yc + 4 + (slope === 1 ? Math.floor(q) : Math.floor(q * 2) / 2);
  };

  s.foundation(outline);
  s.cols(outline, (x, z, a, b) => {
    const { s: sv, v, ph } = fr.toUV(a, b);
    const n = st.n(x, 0, z), d = fr.dirs(ph);
    const ds = Math.abs(sv) - (half + 0.5), dv = Math.abs(v) - hw, sd = Math.max(ds, dv);
    if (sd > 0) {
      const front = v > 0 && dv >= ds, onAxis = front && Math.abs(sv) < 1.5;
      const walk = sd < 2.6 || onAxis;
      s.put(x, 0, z, `minecraft:${walk ? (onAxis && sd > 2.6 ? st.trim.full : mixAt(st.kit.road.plaza, n)) : mixAt(st.kit.yard, n)}`);
      if (sd <= 1) {
        const sg = ds > dv ? Math.sign(sv) : Math.sign(v), t = ds > dv ? d.ds : d.dv;
        s.stairCol(x, yc + 2, z, st.trim, -sg * t[0], -sg * t[1], "top");
        if (p.steps && (front || ds > dv || !p.backWall)) s.stairCol(x, 1, z, st.trim, -sg * t[0], -sg * t[1]);
      } else if (!walk) flora(s, x, 1, z, 0.12);
      return;
    }
    // stylobate and paving
    const line = rowsV.some(r => Math.abs(v - r) < 0.7) || ds > -1 || dv > -1;
    const checker = ((Math.floor(sv / 1.5) + Math.floor(v / 1.5)) & 1) === 0;
    s.put(x, 0, z, `minecraft:${st.stone(x, 0, z)}`);
    s.put(x, 1, z, `minecraft:${line ? st.trim.full : checker ? st.floor(x, 1, z) : mixAt(st.kit.road.plaza, n)}`);
    if (runner && Math.abs(v - vMid) < 0.6 && Math.abs(sv) < sCol && !p.backWall) s.put(x, 2, z, runner);

    const edge = Math.abs(v) > hw - 1.5 || Math.abs(sv) > half - 1.0, wall = p.backWall && v < vBack;
    const beam = rowsV.some(r => Math.abs(v - r) < 0.9) || nearCol(sv) < 0.6;
    if (wall) {
      const face = v > vBack - 1, outer = v < -hw + 1, k = bayOf(sv), niche = pickIdx(p.seed, 4, k) % 2 === 0 && p.statues, win = !niche && p.colH >= 8, bm = midDist(sv);
      for (let y = 2; y <= yc; y++) {
        let blk = `minecraft:${st.stone(x, y, z)}`;
        if (y === 2 || y === yc) blk = trimFull;
        else if ((face || outer) && nearCol(sv) < 0.6) blk = shaft;
        else if (face && niche && bm < 0.9 && y >= 3 && y <= yc - 2) blk = `minecraft:${st.dark}`;
        else if ((face || outer) && win && bm < 0.6 && y >= 4 && y <= yc - 3) blk = `minecraft:${st.dark}`;
        else if ((face || outer) && win && bm < 1.1 && (y === 3 || y === yc - 2)) blk = trimFull;
        s.put(x, y, z, blk);
      }
    }
    // coffered ceiling, entablature and roof
    s.put(x, yc + 1, z, wall || edge || beam ? trimFull : slabState(st.base.slab, "top"));
    const gable = Math.abs(sv) > half - 1.0, rim = Math.abs(v) > hw - 1.2;
    const inPav = pw > 0 && Math.abs(sv) <= pw + 0.5;
    let S = surface(v), crossGable = false;
    if (inPav && p.roof === "pitched") {
      const sp = yc + 4 + Math.floor(pw + 0.5 - Math.abs(sv));
      if (sp > S) { S = sp; crossGable = true; }
    } else if (inPav) S = yc + 5;
    const top = Math.floor(S + 1e-6);
    const frieze = (y: number) => nearCol(sv) < 0.8 ? trimFull : `minecraft:${st.stone(x, y, z)}`;
    for (let y = yc + 2; y < top; y++) {
      const surf = y === top - 1;
      let blk = edge && y === yc + 2 ? frieze(y) : surf ? roofFull : `minecraft:${st.stone(x, y, z)}`;
      if (surf && p.roof === "flat") blk = (Math.floor((v + hw) / 2.5) & 1) === 0 ? roofFull : `minecraft:${st.roofAlt.full}`;
      if (surf && inPav && p.roof === "flat" && (rim || Math.abs(sv) > pw - 0.5)) blk = trimFull;
      s.put(x, y, z, blk);
    }
    if (p.roof === "flat") {
      const parapet = inPav ? rim || Math.abs(sv) > pw - 0.5 : edge;
      if (!parapet) return;
      const post = nearCol(sv) < 0.6 && (inPav ? Math.abs(sv) < pw + 0.5 : true) && Math.abs(v) > hw - 2.5;
      s.put(x, top, z, post ? trimFull : slabState(st.trim.slab, "bottom"));
      if (post && Math.round((sv + sCol) / spc) % 2 === 0 && top + 1 <= limit) s.lamp(a, b, top + 1);
      return;
    }
    if (crossGable) {
      const fam = rim ? st.trim : st.roof, up = -Math.sign(sv);
      if (Math.abs(sv) < 0.6) s.put(x, top - 1, z, trimFull);
      else s.stairCol(x, top - 1, z, fam, up * d.ds[0], up * d.ds[1]);
      return;
    }
    const fam = gable ? st.trim : st.roof, up = p.roof === "pitched" ? -Math.sign(v) : -1;
    if (p.roof === "pitched" && Math.abs(v) < 0.6) {
      if (slope === 1) s.put(x, top - 1, z, trimFull);
      else s.put(x, top, z, trimFull);
    } else if (slope === 1 && p.roof === "pitched") {
      s.stairCol(x, top - 1, z, fam, up * d.dv[0], up * d.dv[1]);
    } else {
      if (gable) s.put(x, top - 1, z, trimFull);
      if (S - top >= 0.5) s.put(x, top, z, slabState(fam.slab, "bottom"));
    }
  });

  const dir = (sv: number) => fr.dirs(sv / (arc.R || 1e9)).dv;
  for (let k = 0; k < nCol; k++) {
    const sk = -sCol + k * spc;
    for (const v of rowsV) {
      const [a, b] = fr.at(sk, v);
      column(s, a, b, 2, yc, { fam: st.trim, radius: rad, flare: true, shaft });
    }
    if (p.rows === 1) { const [a, b] = fr.at(sk, vMid); s.lamp(a, b, yc, true); }
    if (k === nCol - 1) break;
    const sm = sk + spc / 2;
    for (const v of p.rows === 2 ? [vf, vMid] : [vf]) { const [a, b] = fr.at(sm, v); if (s.hasAt(a, b, yc + 1)) s.lamp(a, b, yc, true); }
    if (!p.backWall) continue;
    const kind = pickIdx(p.seed, 4, k), dv = dir(sm);
    if (kind % 2 === 0 && p.statues) statue(s, ...fr.at(sm, vBack + 0.5), p.colH);
    else if (kind % 2 === 1 && p.finish >= 1) hangBanner(s, ...fr.at(sm, vBack + 0.5), yc - 2, st.palette[(k >> 1) % 3]!, dv[0], dv[1]);
  }

  const pf = (e: number, v: number, f: (a: number, b: number) => void) => { const [a, b] = fr.at(e, v); f(a, b); };
  for (const e of [-1, 1]) for (const v of [-hw - 2.5, hw + 2.5]) {
    pf(e * (half + 2.0), v, (a, b) => { s.post(a, b, 1, 3, wallPost); s.lamp(a, b, 4); });
  }
  const stride = Math.max(6, Math.round(spc * 2)), cnt = Math.floor(2 * (half - 3) / stride);
  for (let k = 0; k <= cnt; k++) {
    const sk = -((cnt * stride) / 2) + k * stride;
    pf(sk, hw + 3.5, (a, b) => planter(s, a, b, k % 2 === 0));
    if (p.backWall) pf(sk, -hw - 3.0, (a, b) => planter(s, a, b, k % 2 === 1));
  }
  if (p.roof === "pitched") for (const e of [-1, 1]) pf(e * (half - 0.5), 0, (a, b) => { const y = Math.floor(surface(0) + 1e-6) + (slope === 1 ? 0 : 1); if (y <= limit && s.hasAt(a, b, y - 1)) s.lamp(a, b, y); });
}

function planter(s: Site, a: number, b: number, flowering: boolean): void {
  const [x, z] = s.col(a, b);
  s.put(x, 1, z, "minecraft:moss_block");
  s.on("detail", () => { s.put(x, 2, z, flowering ? "minecraft:flowering_azalea" : "minecraft:azalea"); });
}

/** Statue on a plinth: trim base, wall-block body, head and a glowing crown block for tall halls. */
function statue(s: Site, a: number, b: number, colH: number): void {
  const st = s.style, [x, z] = s.col(a, b), h = Math.min(colH - 3, 5);
  s.put(x, 2, z, `minecraft:${st.base.full}`);
  s.put(x, 3, z, `minecraft:${st.trim.full}`);
  for (let y = 4; y < 2 + h; y++) s.put(x, y, z, `minecraft:${st.base.wall ?? st.trim.full}`);
  s.put(x, 2 + h, z, `minecraft:${st.trim.full}`);
}
