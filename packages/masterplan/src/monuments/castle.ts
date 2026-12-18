import type { V2 } from "../geo.js";
import { hash } from "../rng.js";
import type { KindSpec } from "./types.js";
import { clamp } from "./common.js";
import { buildBailey } from "./bailey.js";
import { buildGate } from "./gatehouse.js";
import { buildKeep, keepHeight, type KeepCfg } from "./keep.js";
import { crenellate, cornice, finial, flag } from "./parts.js";
import { ellipse, grow, poly, rect } from "./shapes.js";
import type { Site } from "./site.js";

export type CastleP = {
  seed: number; size: number; sides: number; R: number; sx: number; irr: number; ditchW: number; ditchD: number; curtainH: number; thick: number;
  towers: "round" | "square" | "mixed"; towerR: number; towerH: number; mid: boolean; keepH: number; keepW: number; keepFloors: number; keepTurret: boolean;
  outb: number; well: boolean; stables: boolean; gateW: number; finish: number; ruin: number;
};

const sym = (v: number) => Math.sign(v) * Math.round(Math.abs(v));

/** Curtain wall corner points in the local frame: an irregular polygon whose front edge (the gate side) is perpendicular to +z. */
export function castlePolygon(p: Pick<CastleP, "seed" | "sides" | "R" | "sx" | "irr">): V2[] {
  const n = p.sides, out: V2[] = [];
  for (let i = 0; i < n; i++) {
    const t = Math.PI / 2 - Math.PI / n + i * 2 * Math.PI / n;
    const gateSide = i < 2;
    const j = gateSide ? 0 : (hash(p.seed, 7001, i) - 0.5) * 2 * p.irr;
    const rad = p.R * (1 + j * 0.28);
    const stretch = 1 + (hash(p.seed, 7002, i) - 0.5) * p.irr * 0.3;
    out.push([sym(Math.cos(t) * rad * p.sx), sym(Math.sin(t) * rad * stretch)]);
  }
  return out;
}

export const spec: KindSpec<CastleP> = {
  id: "castle",
  blurb: "full castle: polygonal curtain wall, corner and mid towers, gatehouse, keep, bailey outbuildings, well and a dry moat ditch",
  size: { min: 50, def: 96, max: 140 },
  resolve(r, size) {
    const ditchW = r.int("ditchW", 3, 8, size < 70 ? 3 : r.rng.int(4, 7));
    const towerR = r.int("towerR", 3, 6, size < 70 ? 3 : r.rng.int(3, 5));
    const R = r.int("R", 14, 66, Math.floor(size / 2) - ditchW - towerR - 4);
    const sides = r.int("sides", 4, 8, r.rng.int(5, 8));
    const keepW = r.odd("keepW", 11, 33, Math.max(11, Math.round(R * 0.4)));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, sides, R,
      sx: r.num("sx", 0.8, 1.3, r.rng.range(0.9, 1.2)), irr: r.num("irr", 0, 1, r.rng.range(0.15, 0.7)),
      ditchW, ditchD: r.int("ditchD", 2, 4, r.rng.int(2, 4)), curtainH: r.int("curtainH", 7, 14, r.rng.int(8, 11)), thick: r.int("thick", 3, 4, 3),
      towers: r.pick("towers", ["round", "square", "mixed"] as const), towerR, towerH: r.int("towerH", 3, 10, r.rng.int(4, 7)), mid: r.bool("mid", 0.7),
      keepH: r.int("keepH", 14, 40, Math.round(R * 0.55 + 12)), keepW, keepFloors: r.int("keepFloors", 2, 6, 4),
      keepTurret: r.bool("keepTurret", 0.7), outb: r.int("outb", 0, 6, r.rng.int(3, 5)), well: r.bool("well", 0.9), stables: r.bool("stables", 0.7),
      gateW: r.odd("gateW", 3, 7, 5), finish: r.int("finish", 0, 2), ruin: r.num("ruin", 0, 1, 0)
    };
  },
  outline(p) {
    const poly = castlePolygon(p), m = p.towerR + p.ditchW + 5;
    const k = 1 / Math.cos(Math.PI / p.sides);
    return poly.map(([a, b]) => {
      const d = Math.hypot(a, b) || 1, f = (d + m * k * 1.15) / d;
      return [a * f, b * f] as V2;
    });
  },
  height: p => Math.max(p.keepH + 10, p.curtainH + p.towerH + 6),
  build(s, p) { buildCastle(s, p); }
};

function buildCastle(s: Site, p: CastleP): void {
  const st = s.style, pts = castlePolygon(p), n = pts.length, W = poly(pts), T = p.thick, H = p.curtainH;
  const stone = (x: number, y: number, z: number) => st.stone(x, y, z), floor = (x: number, y: number, z: number) => st.floor(x, y, z);
  const inner = p.towerR + 1, outer = inner + p.ditchW;
  const [p0, p1] = [pts[0]!, pts[1]!], mx = (p0[0] + p1[0]) / 2, mz = (p0[1] + p1[1]) / 2;
  const theta = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]), tx = Math.cos(theta), tz = Math.sin(theta);
  const gateSpan = p.gateW + 2, causeway = (gateSpan - 1) / 2 + 3;

  s.foundation(grow(W, p.towerR + 1));
  s.fill(grow(W, 0), 0, 0, floor);
  // dry moat: a ditch ring around the towers, interrupted by the causeway in front of the gate
  s.cols(grow(W, outer), (x, z, a, b, d) => {
    const sd = d + outer;
    if (sd < inner || s.hf.wetAt(x, z)) return;
    if (Math.abs((a - mx) * tx + (b - mz) * tz) < causeway && sd < outer + 1 && (a - mx) * -tz + (b - mz) * tx < 0) return;
    const depth = Math.min(p.ditchD, 1 + Math.floor(Math.min(sd - inner, outer - sd)));
    const bottom = s.y0 - depth, top = Math.max(s.ctx.natural(x, z), s.y0);
    for (let ay = bottom + 1; ay <= top; ay++) s.w.carve(x, ay, z);
    s.putAbs(x, bottom, z, st.rubble(x, bottom, z));
    for (let ay = Math.max(s.ctx.natural(x, z) + 1, bottom - 40); ay < bottom; ay++) s.putAbs(x, ay, z, st.rubble(x, ay, z));
  });
  // curtain wall with wall walk and crenellations
  const along = W.along!;
  s.cols(grow(W, T / 2), (x, z, a, b, d) => {
    const sd = d + T / 2;
    if (sd < -T / 2) return;
    for (let y = 1; y < H; y++) s.put(x, y, z, stone(x, y, z));
    s.put(x, H, z, floor(x, H, z));
    if (sd > T / 2 - 1 && Math.floor(along(a, b) + 4096) % 2 === 0 && !(Math.abs((a - mx) * tx + (b - mz) * tz) < causeway && Math.hypot(a - mx, b - mz) < causeway + 6)) s.put(x, H + 1, z, st.stone(x, H + 1, z));
  });
  // towers
  for (let i = 0; i < n; i++) {
    const [ca, cb] = pts[i]!, round = p.towers === "round" || p.towers === "mixed" && i % 2 === 0;
    tower(s, p, ca, cb, p.towerR, H + p.towerH, round, i, Math.atan2(cb, ca));
    const q = pts[(i + 1) % n]!;
    if (p.mid && i > 0 && Math.hypot(q[0] - ca, q[1] - cb) > 24) tower(s, p, (ca + q[0]) / 2, (cb + q[1]) / 2, Math.max(2, p.towerR - 1), H + 3, true, i + 50, 0);
  }
  // gatehouse across the front edge, outer face turned outwards
  buildGate(s.sub(mx, mz, { rot: theta + Math.PI }), {
    style: "towers", span: gateSpan, tw: 3, depth: 9, towerH: H + p.towerH + 2, wallH: H, roofKind: "cone",
    portcullis: true, finish: p.finish, half: 0
  });
  // keep in the bailey
  const ha = (p.keepW - 1) / 2, cfg: KeepCfg = { ha, hd: ha, floors: p.keepFloors, floorH: 5, turret: "none", tr: 2, roof: "battlement", fore: false, finish: p.finish };
  while (cfg.floors > 2 && keepHeight(cfg) > p.keepH + 8) cfg.floors--;
  const kb = -p.R * 0.12;
  buildKeep(s.sub(0, kb), cfg);
  const gl = Math.hypot(mx, mz) || 1;
  buildBailey(s, {
    seed: p.seed, pts, area: W, thick: T, count: p.outb, well: p.well, stables: p.stables,
    gate: [mx - (mx / gl) * 6, mz - (mz / gl) * 6], door: [0, kb + ha + 1.5], keep: [0, kb], keepHa: ha
  });
}

function tower(s: Site, p: CastleP, ca: number, cb: number, R: number, Ht: number, round: boolean, idx: number, rot: number) {
  const st = s.style, color = st.palette[idx % 3]!;
  const shape = round ? ellipse(ca, cb, R + 0.5) : rect(ca, cb, R, R, rot), cap = round ? ellipse(ca, cb, R + 1.5) : rect(ca, cb, R + 1, R + 1, rot);
  const stone = (x: number, y: number, z: number) => st.stone(x, y, z);
  s.shell(shape, 1.2, 1, Ht - 1, stone);
  s.fill(grow(shape, -1), 0, 0, (x, y, z) => st.floor(x, y, z));
  s.fill(shape, p.curtainH, p.curtainH, (x, y, z) => st.floor(x, y, z));
  s.fill(cap, Ht, Ht, stone);
  cornice(s, cap, Ht - 1, st.trim, true);
  if (idx % 3 === 1) {
    const rc = round ? R + 1.5 : R + 1, cs = Math.cos(rot), sn = Math.sin(rot);
    const rise = (a: number, b: number) => {
      const da = a - ca, db = b - cb;
      return round ? rc - Math.hypot(da, db) : Math.min(rc - Math.abs(da * cs + db * sn), rc - Math.abs(-da * sn + db * cs));
    };
    s.skin(cap, Ht + 1, (a, b) => Ht + 1.4 + rise(a, b) * 1.6, st.roof, { thick: 2 });
    finial(s, ca, cb, Ht + Math.floor(1.4 + rc * 1.6) - 1, 5);
  } else {
    crenellate(s, cap, Ht + 1, stone, 1, 1);
    s.lamp(ca, cb, Ht + 1);
  }
}
