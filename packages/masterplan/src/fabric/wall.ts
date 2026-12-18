import type { CompileCtx } from "../ctx.js";
import type { WallEl } from "../plan.js";
import { mixAt, type StyleKit } from "../materials.js";
import type { V2 } from "../geo.js";
import { FACINGS, FACING_STEP, opposite } from "../prims.js";
import { grassBlock } from "../prims.js";
import { hash } from "../rng.js";
import { Centerline, splineOf, type Near } from "./geometry.js";
import { TREE_SPECIES } from "./trees.js";
import { buildTower, inTower, type Tower } from "./tower.js";
import { clipToWindow, facingToward, indexOfElement, isWaterSafe, ladderState, lampBlock, leafState, logState, mc, slabState, stairState, texU, waterSafe, wear } from "./common.js";

interface Gate { s: number; half: number; gc: number; open: number; spring: number }
interface Model {
  line: Centerline;
  n: number;
  ds: number;
  /** Smoothed ground along the centreline, one sample per `ds` of arc length. */
  level: number[];
  /** +1/-1: the `Near.side` that lies outside. */
  outer: 1 | -1;
  hw: number;
  reach: number;
  gates: Gate[];
  towers: Tower[];
  /** Side (relative to outward, +1/-1) where the terrain is lower, per sample. */
  low: number[];
  seed: number;
  leaf: string;
}

const models = new WeakMap<object, WeakMap<object, Model>>();

const normalOut = (m: Model, tangent: V2): V2 => [-tangent[1] * m.outer, tangent[0] * m.outer];
const arcGap = (m: Model, a: number, b: number) => {
  const d = Math.abs(a - b), L = m.line.length;
  return m.line.closed ? Math.min(d, L - d) : d;
};
const signedGap = (m: Model, a: number, b: number) => {
  let d = a - b;
  const L = m.line.length;
  if (m.line.closed) { if (d > L / 2) d -= L; else if (d < -L / 2) d += L; }
  return d;
};
const sampleOf = (m: Model, s: number) => {
  const i = Math.round(s / m.ds);
  return m.line.closed ? ((i % m.n) + m.n) % m.n : Math.max(0, Math.min(m.n, i));
};

function buildModel(ctx: CompileCtx, el: WallEl): Model {
  const line = new Centerline(splineOf(el.path, 0.15, el.closed), el.closed);
  const L = line.length, n = Math.max(3, Math.ceil(L)), ds = L / n;
  const count = el.closed ? n : n + 1;
  const raw: number[] = [];
  for (let i = 0; i < count; i++) {
    const p = line.at(i * ds).point, x = Math.floor(p[0]), z = Math.floor(p[1]);
    const wy = ctx.waterY(x, z);
    raw.push(wy !== undefined ? Math.max(ctx.ground(x, z), wy) : ctx.ground(x, z));
  }
  const at = (i: number) => el.closed ? raw[((i % count) + count) % count]! : raw[Math.max(0, Math.min(count - 1, i))]!;
  const level = raw.map((_, i) => Math.round((at(i - 2) + at(i - 1) + at(i) + at(i + 1) + at(i + 2)) / 5));
  // A walkable top: neighbouring samples differ by at most one block.
  const wrap = el.closed ? 2 : 1;
  for (let pass = 0; pass < wrap; pass++) {
    for (let i = 1; i < count + (el.closed ? 1 : 0); i++) { const a = level[(i - 1) % count]!, j = i % count; level[j] = Math.max(a - 1, Math.min(a + 1, level[j]!)); }
    for (let i = count - 2; i >= (el.closed ? -1 : 0); i--) { const a = level[(i + 1) % count]!, j = (i + count) % count; level[j] = Math.max(a - 1, Math.min(a + 1, level[j]!)); }
  }

  let area = 0;
  const pts = line.pts;
  for (let i = 0; i < pts.length; i++) { const a = pts[i]!, b = pts[(i + 1) % pts.length]!; area += a[0] * b[1] - b[0] * a[1]; }
  const outer: 1 | -1 = el.closed ? (area > 0 ? -1 : 1) : -1;
  const hw = Math.max(el.thickness / 2, 0.75);
  const seed = (ctx.plan.seed ^ indexOfElement(ctx, el) * 0x2545f491) >>> 0;
  const kit = ctx.kitAt(Math.floor(pts[0]![0]), Math.floor(pts[0]![1]));
  const leaves = kit.trees.filter(s => (TREE_SPECIES as readonly string[]).includes(s));
  const m: Model = {
    line, n, ds, level, outer, hw, reach: hw, gates: [], towers: [], low: [], seed,
    leaf: leaves.length ? leaves[Math.floor(hash(seed, 3) * leaves.length)]! : "oak"
  };
  m.reach = el.kind === "rampart" ? hw + 5.5 : el.kind === "retaining" ? hw + 1.5 : hw;

  for (let i = 0; i < count; i++) {
    const { point, tangent } = line.at(i * ds), nrm = normalOut(m, tangent);
    const a = ctx.natural(Math.floor(point[0] + nrm[0] * (hw + 3)), Math.floor(point[1] + nrm[1] * (hw + 3)));
    const b = ctx.natural(Math.floor(point[0] - nrm[0] * (hw + 3)), Math.floor(point[1] - nrm[1] * (hw + 3)));
    m.low.push(a <= b ? 1 : -1);
  }

  const H = el.height;
  const bend = (s: number, span: number) => { const a = line.at(s - span).tangent, b = line.at(s + span).tangent; return 1 - (a[0] * b[0] + a[1] * b[1]); };
  for (const [gi, g] of el.gates.entries()) {
    const half = g.width / 2;
    let best = g.at * L, score = Infinity;
    for (let o = -(g.width + 4); o <= g.width + 4; o++) {
      let s = g.at * L + o;
      if (el.closed) s = ((s % L) + L) % L;
      else if (s < half + 1.5 || s > L - half - 1.5) continue;
      const sc = bend(s, half + 1.5) * 24 + Math.abs(o) * 0.05 + hash(seed, gi, 11) * 0.01;
      if (sc < score) { score = sc; best = s; }
    }
    const gc = level[sampleOf(m, best)]!;
    const open = Math.max(3, Math.min(H - 2, Math.round(g.width * 0.7) + 1));
    m.gates.push({ s: best, half, gc, open, spring: Math.max(3, open - Math.min(3, Math.round(g.width / 4))) });
  }

  const timber = el.kind === "palisade";
  const stonish = el.kind === "stone" || el.kind === "rampart" || timber;
  if (stonish) {
    const list: { s: number; gate: boolean; R: number }[] = [];
    const baseR = el.towers?.radius ?? 3;
    const toR = (r: number) => timber ? Math.max(2, Math.min(3, r)) : Math.max(r, Math.ceil(hw) + 1);
    for (const g of m.gates) {
      const r = toR(Math.max(3, Math.min(5, baseR)));
      list.push({ s: g.s - g.half - r - 0.5, gate: true, R: r }, { s: g.s + g.half + r + 0.5, gate: true, R: r });
    }
    if (el.towers) {
      const S = el.towers.spacing, R = toR(baseR);
      const cnt = Math.max(1, Math.round(L / S));
      const phase = hash(seed, 0x51) * L / cnt;
      for (let i = el.closed ? 0 : 0; i <= (el.closed ? cnt - 1 : cnt); i++) {
        const s = el.closed ? phase + i * L / cnt : i * L / cnt;
        list.push({ s: s + (hash(seed, 0x52, i) - 0.5) * S * 0.2, gate: false, R });
      }
      for (let i = 0; i < line.path.cum.length - (el.closed ? 1 : 0); i++) {
        const s = line.path.cum[i]!;
        if (!el.closed && (i === 0 || i === line.path.cum.length - 1)) continue;
        if (bend(s, 2) > 0.28) list.push({ s, gate: false, R });
      }
    }
    for (const c of list) {
      let s = c.s;
      if (el.closed) s = ((s % L) + L) % L; else s = Math.max(0, Math.min(L, s));
      const centre = line.at(s).point;
      const cx = Math.floor(centre[0]) + 0.5, cz = Math.floor(centre[1]) + 0.5;
      if (!c.gate && m.gates.some(g => arcGap(m, s, g.s) < g.half + c.R + 1.2)) continue;
      if (m.towers.some(t => Math.hypot(t.cx - cx, t.cz - cz) < t.R + c.R + 1.5)) continue;
      const id = m.towers.length, h = hash(seed, 0x60, id);
      const tangent = line.at(s).tangent, nrm = normalOut(m, tangent);
      const base = level[sampleOf(m, s)]!;
      const towerH = Math.max(el.towers?.height ?? H + 2, H + 2) + (c.gate ? 2 : 0);
      const roof: "cone" | "crenel" = timber ? "crenel" : el.crenellated && h > 0.35 ? "crenel" : "cone";
      const deck = base + towerH;
      m.towers.push({
        id, cx, cz, R: c.R, timber, base, deck, top: roof === "cone" && !timber ? deck + 3 : deck, roof,
        shape: timber ? "square" : h < 0.5 ? "round" : h < 0.82 ? "oct" : "square", out: facingToward(nrm[0], nrm[1]), banner: c.gate && !timber
      });
    }
  }
  return m;
}

function modelOf(ctx: CompileCtx, el: WallEl): Model {
  let byRaster = models.get(el);
  if (!byRaster) { byRaster = new WeakMap(); models.set(el, byRaster); }
  let m = byRaster.get(ctx.raster);
  if (!m) { m = buildModel(ctx, el); byRaster.set(ctx.raster, m); }
  return m;
}

const inAnyTower = (m: Model, x: number, z: number) => {
  for (const t of m.towers) if (Math.abs(x + 0.5 - t.cx) <= t.R + 1 && Math.abs(z + 0.5 - t.cz) <= t.R + 1 && inTower(t, x, z)) return true;
  return false;
};

interface Col { near: Near; lat: number; i: number; top: number; g: number; nat: number; kit: StyleKit; gate?: Gate; u: number }

function column(ctx: CompileCtx, m: Model, el: WallEl, x: number, z: number, reach: number): Col | undefined {
  const near = m.line.nearest(x, z, reach + 0.5);
  if (!near || near.dist >= reach) return undefined;
  const i = sampleOf(m, near.s);
  let gate: Gate | undefined, u = 0;
  for (const g of m.gates) {
    const d = signedGap(m, near.s, g.s);
    if (Math.abs(d) < g.half + 1) { gate = g; u = d; break; }
  }
  return { near, lat: near.side === m.outer ? near.dist : -near.dist, i, top: m.level[i]! + el.height, g: ctx.ground(x, z), nat: ctx.natural(x, z), kit: ctx.kitAt(x, z), gate, u };
}

const wallBlockOf = (kit: StyleKit) => kit.base.wall ?? kit.timber.fence;
const logFor = (ctx: CompileCtx, x: number, y: number, z: number, kit: StyleKit) => {
  const wy = ctx.waterY(x, z);
  return wy !== undefined && y <= wy + 1 && !isWaterSafe(kit.timber.log) ? "spruce_log" : kit.timber.log;
};
const fenceFor = (ctx: CompileCtx, x: number, y: number, z: number, kit: StyleKit) => {
  const wy = ctx.waterY(x, z);
  return wy !== undefined && y <= wy + 1 && !isWaterSafe(kit.timber.fence) ? "spruce_fence" : kit.timber.fence;
};

/** Masonry of a wall face: base stone with trim courses, moss near the foot and the odd cracked block. */
function masonry(ctx: CompileCtx, c: Col, seed: number, x: number, y: number, z: number, face: boolean): string {
  const h = hash(seed ^ 0x31, x, y, z), kit = c.kit;
  let b: string;
  if (!face) b = kit.base.full;
  else if ((c.top - y) % 6 === 4) b = kit.trim.full;
  else b = mixAt([{ block: kit.base.full, w: 5 }, { block: kit.trim.full, w: 2 }], texU(seed ^ 0x32, x + y * 3, z, 3, 0.65));
  if (y - c.g < 3 && h < 0.22) b = wear(b, h * 4);
  else if (h > 0.965) b = wear(b, 0.9);
  return waterSafe(ctx, x, y, z, b);
}

/** Open height of the arch at lateral offset `u` from the gate centre, relative to ground. */
const archTop = (g: Gate, au: number) => g.gc + g.spring + Math.round((g.open - g.spring) * Math.sqrt(Math.max(0, 1 - (au / g.half) ** 2)));

function stoneColumn(ctx: CompileCtx, m: Model, el: WallEl, x: number, z: number, c: Col) {
  const w = ctx.w, { kit, lat, near } = c, hw = m.hw, t = el.thickness;
  const outerCol = t < 2 || lat > hw - 1;
  const phase = Math.floor(near.s) % 3;
  const inPass = c.gate !== undefined && Math.abs(c.u) < c.gate.half;
  const clearTop = inPass ? Math.max(c.g + 3, archTop(c.gate!, Math.abs(c.u))) : -1;
  const yFoot = Math.min(c.g, c.nat) - 1;
  const jamb = c.gate !== undefined && !inPass && Math.abs(c.u) < c.gate.half + 1;
  for (let y = yFoot; y <= c.top; y++) {
    if (inPass) {
      if (y === c.g) continue;
      if (y > c.g && y <= clearTop) {
        if (Math.abs(lat) < 0.8 && y >= clearTop - 1 && clearTop - c.g >= 4) w.set(x, y, z, mc("iron_bars"));
        else if (y === clearTop && Math.abs(c.u) < 0.8 && lat < -hw + 1.6) w.set(x, y, z, lampBlock(kit, true));
        continue;
      }
      if (y === clearTop + 1) { w.set(x, y, z, mc(waterSafe(ctx, x, y, z, kit.trim.full))); continue; }
    }
    let b: string;
    if (y === c.top) b = outerCol || t < 2 ? kit.trim.full : mixAt(kit.road.court, texU(m.seed ^ 0x33, x, z, 4, 0.5));
    else if (jamb && y <= c.gate!.gc + c.gate!.open + 2) b = hash(m.seed ^ 0x34, x, y, z) < 0.75 ? kit.trim.full : kit.base.full;
    else b = masonry(ctx, c, m.seed, x, y, z, outerCol || lat < -hw + 1);
    w.set(x, y, z, mc(waterSafe(ctx, x, y, z, b)));
  }
  if (outerCol) {
    if (el.crenellated) {
      if (phase === 2) w.set(x, c.top + 1, z, mc(wallBlockOf(kit)));
      else {
        w.set(x, c.top + 1, z, mc(kit.base.full));
        w.set(x, c.top + 2, z, slabState(kit.trim.slab));
      }
    } else w.set(x, c.top + 1, z, mc(wallBlockOf(kit)));
  }
}

function palisadeColumn(ctx: CompileCtx, m: Model, el: WallEl, x: number, z: number, c: Col) {
  const w = ctx.w, { kit, lat } = c, hw = m.hw, t = el.thickness;
  const inPass = c.gate !== undefined && Math.abs(c.u) < c.gate.half;
  const yFoot = Math.min(c.g, c.nat) - 1;
  const deckY = c.top - 2;
  const walkway = t >= 3 && lat < hw - 1.6;
  const post = Math.floor(c.near.s) % 4 === 0 && lat < -hw + 1.2;
  const tangentAxis = Math.abs(c.near.tangent[0]) >= Math.abs(c.near.tangent[1]) ? "x" : "z";
  if (inPass) {
    const g = c.gate!, clear = Math.max(c.g + 3, g.gc + g.open);
    if (Math.abs(c.u) > g.half - 1 && Math.abs(lat) < 0.8) for (let y = yFoot; y <= clear + 2; y++) w.set(x, y, z, logState(logFor(ctx, x, y, z, kit), "y"));
    if (Math.abs(lat) < hw - 0.3) w.set(x, clear + 1, z, logState(kit.timber.log, tangentAxis === "x" ? "z" : "x"));
    return;
  }
  const jit = Math.floor(hash(m.seed ^ 0x41, x, z) * 3) - 1;
  if (walkway) {
    for (let y = yFoot; y < deckY - 1; y++) if (post) w.set(x, y, z, logState(logFor(ctx, x, y, z, kit), "y"));
    if (post) w.set(x, deckY - 1, z, logState(kit.timber.log, "y"));
    w.set(x, deckY, z, mc(waterSafe(ctx, x, deckY, z, kit.timber.planks)));
    if (lat < -hw + 1.2 && !post) w.set(x, deckY + 1, z, mc(kit.timber.fence));
    if (post) for (let y = deckY + 1; y <= deckY + 2; y++) w.set(x, y, z, logState(kit.timber.log, "y"));
    return;
  }
  const top = c.top + jit + (lat > hw - 1.2 ? 0 : -1);
  for (let y = yFoot; y < top; y++) w.set(x, y, z, logState(logFor(ctx, x, y, z, kit), "y"));
  w.set(x, top, z, mc(fenceFor(ctx, x, top, z, kit)));
  if (t >= 2 && lat < 0.5) {
    const rail = c.top - 3;
    if (rail > yFoot) w.set(x, rail, z, logState(kit.timber.stripped, tangentAxis));
  }
}

function hedgeColumn(ctx: CompileCtx, m: Model, el: WallEl, x: number, z: number, c: Col) {
  const w = ctx.w, hw = m.hw, kit = c.kit;
  if (ctx.waterY(x, z) !== undefined) return;
  const spine = Math.abs(c.lat) < 0.75;
  const inPass = c.gate !== undefined && Math.abs(c.u) < c.gate.half;
  const clear = inPass ? Math.max(c.g + 3, c.gate!.gc + c.gate!.open) : -1;
  const yFoot = Math.min(c.g, c.nat) - 1;
  for (let y = yFoot; y < c.g; y++) w.set(x, y, z, mc("dirt"));
  w.set(x, c.g, z, grassBlock);
  const topC = c.top - (Math.abs(c.lat) > hw - 0.7 && hw > 1 ? 1 : 0) - (hash(m.seed ^ 0x43, x, z) < 0.15 ? 1 : 0);
  const hd = Math.max(0, Math.ceil(Math.abs(c.lat) - 0.75));
  const beamAxis = Math.abs(c.near.tangent[0]) >= Math.abs(c.near.tangent[1]) ? "x" : "z";
  for (let y = c.g + 1; y <= topC; y++) {
    if (inPass && y <= clear) continue;
    if (inPass && y === clear + 1 && spine) { w.set(x, y, z, logState(kit.timber.log, beamAxis)); continue; }
    if (spine && y < topC) { w.set(x, y, z, logState(kit.timber.log, "y")); continue; }
    const d = 1 + hd + (inPass && y > clear + 1 ? y - clear - 1 : 0);
    w.set(x, y, z, leafState(m.leaf, Math.min(d, 6)));
  }
}

function retainingColumn(ctx: CompileCtx, m: Model, el: WallEl, x: number, z: number, c: Col) {
  const w = ctx.w, hw = m.hw, kit = c.kit, near = c.near;
  const low = m.low[c.i]!;
  const inPass = c.gate !== undefined && Math.abs(c.u) < c.gate.half;
  const jamb = c.gate !== undefined && !inPass && Math.abs(c.u) < c.gate.half + 1;
  const yFoot = Math.min(c.g, c.nat) - 1;
  const phase = near.s - 7 * Math.floor(near.s / 7);
  if (near.dist < hw) {
    for (let y = yFoot; y <= c.top; y++) {
      if (inPass && y > c.g) break;
      if (inPass && y === c.g) continue;
      let b: string;
      if (y === c.top) b = kit.trim.full;
      else if (y === c.g + 1 && c.lat * low > hw - 1.2 && Math.floor(near.s) % 5 === 2 && !jamb) { w.set(x, y, z, mc("iron_bars")); continue; }
      else b = masonry(ctx, c, m.seed, x, y, z, Math.abs(c.lat) > hw - 1);
      w.set(x, y, z, mc(waterSafe(ctx, x, y, z, b)));
    }
    return;
  }
  if (!inPass && !jamb && c.lat * low > hw && c.lat * low <= hw + 1.4 && phase >= 3 && phase < 4.4) {
    for (let y = yFoot; y < c.top - 1; y++) w.set(x, y, z, mc(waterSafe(ctx, x, y, z, kit.base.full)));
    w.set(x, c.top - 1, z, stairState(kit.base.stairs, facingToward(near.point[0] - (x + 0.5), near.point[1] - (z + 0.5))));
  }
  void el;
}

function rampartColumn(ctx: CompileCtx, m: Model, el: WallEl, x: number, z: number, c: Col) {
  const w = ctx.w, hw = m.hw, kit = c.kit, lat = c.lat, H = el.height;
  const inPass = c.gate !== undefined && Math.abs(c.u) < c.gate.half;
  const jamb = c.gate !== undefined && !inPass && Math.abs(c.u) < c.gate.half + 1;
  const yFoot = Math.min(c.g, c.nat) - 1;
  if (lat > hw) return;
  const phase = Math.floor(c.near.s) % 3;
  if (jamb) {
    for (let y = yFoot; y <= c.top + 1; y++) w.set(x, y, z, mc(waterSafe(ctx, x, y, z, y === c.top + 1 ? kit.trim.full : masonry(ctx, c, m.seed, x, y, z, true))));
    return;
  }
  if (inPass) return;
  const face = el.thickness < 2 || lat > hw - 1.1;
  if (face) {
    for (let y = yFoot; y <= c.top; y++) w.set(x, y, z, mc(waterSafe(ctx, x, y, z, y === c.top ? kit.trim.full : masonry(ctx, c, m.seed, x, y, z, true))));
    if (el.crenellated && phase === 2) w.set(x, c.top + 1, z, mc(wallBlockOf(kit)));
    else if (el.crenellated) w.set(x, c.top + 1, z, mc(kit.base.full));
    return;
  }
  const lin = -lat - hw;
  const drop = H <= 5 ? 1 : Math.ceil(H / 5);
  const ts = lin <= 0 ? c.top : c.top - drop * Math.ceil(lin);
  if (ts <= c.g) return;
  for (let y = yFoot; y < ts; y++) w.set(x, y, z, mc(waterSafe(ctx, x, y, z, y > ts - 3 ? "dirt" : "coarse_dirt")));
  const pathy = lin <= 0 && el.thickness >= 3 && lat > -hw + 1 && lat < hw - 2;
  w.set(x, ts, z, pathy ? mc("dirt_path") : hash(m.seed ^ 0x44, x, z) < 0.1 ? mc("coarse_dirt") : grassBlock);
  if (ts > c.g + 1 && lin > 0 && hash(m.seed ^ 0x45, x, z) < 0.12) w.set(x, ts + 1, z, mc("short_grass"), true);
}

/** Surface of the wall-walk of a column, if it has one (towers open doorways onto it). */
function walkTop(ctx: CompileCtx, m: Model, el: WallEl, x: number, z: number): number | undefined {
  if (el.kind !== "stone" && el.kind !== "rampart" && el.kind !== "palisade") return undefined;
  if (el.kind !== "rampart" && el.thickness < (el.kind === "stone" ? 2 : 3)) return undefined;
  const c = column(ctx, m, el, x, z, m.hw);
  if (!c || inAnyTower(m, x, z) || c.lat > m.hw - 1) return undefined;
  return el.kind === "palisade" ? c.top - 2 : c.top;
}

function furniture(ctx: CompileCtx, m: Model, el: WallEl) {
  const w = ctx.w, L = m.line.length, hw = m.hw;
  if (el.kind !== "stone" && el.kind !== "palisade") return;
  const spacing = 34, lampSpacing = 13;
  const place = (s: number, kind: "ladder" | "lamp") => {
    if (m.gates.some(g => arcGap(m, s, g.s) < g.half + 3)) return;
    const { point, tangent } = m.line.at(s), nrm = normalOut(m, tangent);
    const off = kind === "ladder" ? -(hw + 0.8) : -(hw - 1.3);
    const x = Math.floor(point[0] + nrm[0] * off), z = Math.floor(point[1] + nrm[1] * off);
    if (!clipToWindow(w, { minX: x, maxX: x, minZ: z, maxZ: z })) return;
    if (inAnyTower(m, x, z) || ctx.waterY(x, z) !== undefined) return;
    const kit = ctx.kitAt(x, z);
    if (kind === "lamp") {
      if (el.kind !== "stone" || el.thickness < 3) return;
      const c = column(ctx, m, el, x, z, hw);
      if (!c || c.lat > hw - 1.2) return;
      w.set(x, c.top + 1, z, mc(kit.timber.fence));
      w.set(x, c.top + 2, z, lampBlock(kit));
      return;
    }
    if (el.thickness < 2 || column(ctx, m, el, x, z, hw)) return;
    for (const f of FACINGS) {
      const [dx, dz] = FACING_STEP[f];
      const c = column(ctx, m, el, x + dx, z + dz, hw);
      if (!c || inAnyTower(m, x + dx, z + dz) || c.gate && Math.abs(c.u) < c.gate.half) continue;
      if (el.kind === "palisade" && !(c.lat < -hw + 1.2 && Math.floor(c.near.s) % 4 === 0 && el.thickness >= 3)) continue;
      const g = ctx.ground(x, z), topY = el.kind === "palisade" ? c.top - 1 : c.top + 1;
      for (let y = g + 1; y <= topY; y++) w.set(x, y, z, ladderState(opposite(f)));
      return;
    }
  };
  const hl = hash(m.seed, 0x70);
  for (let k = 0, s = hl * spacing; s < L; k++, s = hl * spacing + k * spacing + (hash(m.seed, 0x71, k) - 0.5) * 8) place(s, "ladder");
  for (let k = 0, s = hash(m.seed, 0x72) * lampSpacing; s < L; k++, s = k * lampSpacing + hash(m.seed, 0x72) * lampSpacing + (hash(m.seed, 0x73, k) - 0.5) * 4) place(s, "lamp");
}

export function compileWall(el: WallEl, ctx: CompileCtx): void {
  const m = modelOf(ctx, el);
  const reach = m.reach;
  const box = clipToWindow(ctx.w, m.line.bounds, reach + Math.max(...m.towers.map(t => t.R + 3), 0) + 1);
  if (!box) return;
  const win = ctx.w.window;
  const kind = el.kind;
  for (let x = Math.max(box.x0, win.minX); x <= Math.min(box.x1, win.maxX); x++) for (let z = Math.max(box.z0, win.minZ); z <= Math.min(box.z1, win.maxZ); z++) {
    if (m.towers.length && inAnyTower(m, x, z)) continue;
    const c = column(ctx, m, el, x, z, reach);
    if (!c) continue;
    if (kind === "stone") { if (c.near.dist < m.hw) stoneColumn(ctx, m, el, x, z, c); }
    else if (kind === "palisade") { if (c.near.dist < m.hw) palisadeColumn(ctx, m, el, x, z, c); }
    else if (kind === "hedge") { if (c.near.dist < m.hw) hedgeColumn(ctx, m, el, x, z, c); }
    else if (kind === "retaining") retainingColumn(ctx, m, el, x, z, c);
    else rampartColumn(ctx, m, el, x, z, c);
  }
  for (const t of m.towers) buildTower(ctx, t, (x, z) => walkTop(ctx, m, el, x, z), kind === "palisade" ? (el.thickness >= 3 ? t.base + el.height - 2 : undefined) : el.thickness >= 2 || kind === "rampart" ? t.base + el.height : undefined);
  furniture(ctx, m, el);
}
