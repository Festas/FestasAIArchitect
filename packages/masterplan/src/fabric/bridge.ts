import type { CompileCtx } from "../ctx.js";
import { mixAt, type Mix, type StyleKit } from "../materials.js";
import { fbm } from "../noise.js";
import type { RoadEl } from "../plan.js";
import { hash } from "../rng.js";
import { PAVED, clipToWindow, lampBlock, logState, mc, texU } from "./common.js";
import type { Centerline, Near } from "./geometry.js";

type Style = "arch" | "beam" | "trestle" | "suspension";
interface Pal { deck: Mix[]; full: string; ring: string; foot: string; wall: string; slab: string; edge: string; wood: boolean }
const STONE: Pal = { deck: [{ block: "stone_bricks", w: 6 }, { block: "polished_andesite", w: 2 }, { block: "cobblestone", w: 1 }], full: "stone_bricks", ring: "polished_andesite", foot: "cobblestone", wall: "stone_brick_wall", slab: "stone_brick_slab", edge: "polished_andesite", wood: false };
const SAND: Pal = { deck: [{ block: "sandstone", w: 7 }, { block: "stone_bricks", w: 1 }], full: "sandstone", ring: "stone_bricks", foot: "cobblestone", wall: "sandstone_wall", slab: "sandstone_slab", edge: "stone_bricks", wood: false };
const TIMBER: Pal = { deck: [{ block: "spruce_planks", w: 4 }, { block: "dark_oak_planks", w: 3 }], full: "dark_oak_planks", ring: "spruce_log", foot: "cobblestone", wall: "spruce_fence", slab: "spruce_slab", edge: "spruce_log", wood: true };

interface Segment { p0: number; p1: number; spring: number; r: number }
interface Span { a: number; b: number; length: number; style: Style; pal: Pal; piers: number[]; segments: Segment[]; deckMax: number; deckMid: number; pylon: number }

const WOODY = ["forest", "taiga", "jungle", "humid", "garden", "calm", "swamp"];

function chooseStyle(kit: StyleKit, length: number, seed: number): { style: Style; pal: Pal } {
  const arid = kit.tags.includes("arid") || kit.base.full.includes("sandstone");
  const woody = kit.tags.some(t => WOODY.includes(t));
  const wooden = hash(seed, 2) < (woody ? 0.62 : arid ? 0.08 : 0.2);
  if (wooden) return { style: length >= 22 && hash(seed, 3) < 0.45 ? "suspension" : "trestle", pal: TIMBER };
  return { style: length < 6 ? "beam" : "arch", pal: arid ? SAND : STONE };
}

function waterTop(ctx: CompileCtx, x: number, z: number) { return ctx.waterY(x, z) ?? ctx.natural(x, z); }

function buildSpan(ctx: CompileCtx, line: Centerline, idx: number, a: number, b: number): Span {
  const length = b - a, mid = line.at(a + length / 2).point;
  const seed = ctx.plan.seed ^ (idx * 0x9e37) ^ (Math.round(a) * 0x1f3);
  const { style, pal } = chooseStyle(ctx.kitAt(Math.floor(mid[0]), Math.floor(mid[1])), length, seed);
  const spacing = style === "arch" ? 8 + hash(seed, 4) * 3 : style === "suspension" ? 12 + hash(seed, 4) * 3 : 5 + hash(seed, 4) * 2;
  const count = style === "beam" ? 1 : Math.max(1, Math.round(length / spacing));
  const piers = Array.from({ length: count + 1 }, (_, i) => length * i / count);
  const groundAt = (u: number) => { const p = line.at(a + u).point; return ctx.ground(Math.floor(p[0]), Math.floor(p[1])); };
  let deckMax = -Infinity;
  for (let u = 0; u <= length; u += 1) deckMax = Math.max(deckMax, groundAt(u));
  const segments: Segment[] = [];
  for (let i = 0; i < count; i++) {
    const p0 = piers[i]!, p1 = piers[i + 1]!, clear = p1 - p0 - 2.4;
    let wl = -Infinity;
    for (let u = p0; u <= p1; u += 1) { const p = line.at(a + u).point; wl = Math.max(wl, waterTop(ctx, Math.floor(p[0]), Math.floor(p[1]))); }
    const crown = groundAt((p0 + p1) / 2) - 3;
    const r = Math.min(Math.floor(clear / 2) + 1, crown - wl - 1);
    segments.push({ p0, p1, r, spring: crown - r });
  }
  return { a, b, length, style, pal, piers, segments, deckMax, deckMid: groundAt(length / 2), pylon: Math.max(6, Math.min(11, Math.round(length * 0.22))) };
}

const spanCache = new WeakMap<object, WeakMap<object, Span[]>>();
function spansOf(ctx: CompileCtx, el: RoadEl, line: Centerline, idx: number): Span[] {
  let perRoad = spanCache.get(ctx.raster);
  if (!perRoad) { perRoad = new WeakMap(); spanCache.set(ctx.raster, perRoad); }
  const known = perRoad.get(el);
  if (known) return known;
  const spans: Span[] = [];
  let start = -1, last = -10;
  const close = () => { if (start >= 0 && last - start >= 1.5) spans.push(buildSpan(ctx, line, idx, start - 0.5, last + 0.5)); start = -1; };
  for (let s = 0; s <= line.length; s += 0.5) {
    const p = line.at(s).point;
    if (ctx.surface(Math.floor(p[0]), Math.floor(p[1])) === "bridge") { if (start < 0) start = s; last = s; }
    else if (start >= 0 && s - last > 2) close();
  }
  close();
  perRoad.set(el, spans);
  return spans;
}

const mod = (n: number, m: number) => ((n % m) + m) % m;
const alongAxis = (near: Near) => Math.abs(near.tangent[0]) >= Math.abs(near.tangent[1]) ? "x" as const : "z" as const;
const acrossAxis = (near: Near) => alongAxis(near) === "x" ? "z" as const : "x" as const;

function deckBlock(ctx: CompileCtx, span: Span, x: number, z: number, near: Near, edge: boolean): string {
  const seed = ctx.plan.seed, pal = span.pal, h = hash(seed ^ 0x3b1, x, z);
  if (pal.wood) {
    const band = Math.floor(near.s / 2.5), base = hash(seed ^ 0x3b2, band) < 0.5 ? "spruce_planks" : "dark_oak_planks";
    return mc(h < 0.22 ? (base === "spruce_planks" ? "dark_oak_planks" : "spruce_planks") : base);
  }
  let block = mixAt(pal.deck, texU(seed ^ 0x3b3, x, z, 5, 0.5));
  if (mod(Math.floor(near.s), 5) === 0 && hash(seed ^ 0x3b4, Math.floor(near.s / 5)) < 0.7) block = pal.ring;
  if (edge && h < 0.6) block = pal.edge;
  else if (near.dist < 0.7 && fbm(seed ^ 0x3b5, x, z, 4, 2) > 0.55 && h < 0.4) block = pal.foot;
  return mc(block);
}

const solidColumn = (ctx: CompileCtx, x: number, z: number, from: number, to: number, pal: Pal, footing: boolean, ringAt?: number) => {
  for (let py = from; py <= to; py++) {
    const h = hash(ctx.plan.seed ^ 0x3c1, x, py, z);
    ctx.w.set(x, py, z, mc(footing && py <= from + 1 ? pal.foot : py === ringAt || h < 0.08 ? pal.ring : pal.full));
  }
};

/** Barrel vault between two piers: open below the elliptical curve, solid above it up to the deck. */
function archColumn(ctx: CompileCtx, span: Span, x: number, z: number, y: number, bed: number, u: number, rib: boolean) {
  const { pal, segments } = span;
  let seg = segments[segments.length - 1]!;
  for (const sg of segments) if (u <= sg.p1) { seg = sg; break; }
  const ends = u < 1.3 || u > span.length - 1.3;
  const pier = span.piers.some(p => Math.abs(u - p) < 1.0) || ends;
  if (!rib && !ends) return void solidColumn(ctx, x, z, Math.max(bed, y - 2), y - 1, pal, false);
  if (pier) return void solidColumn(ctx, x, z, bed, y - 1, pal, true);
  if (seg.r < 2) return void solidColumn(ctx, x, z, Math.max(bed, y - 2), y - 1, pal, false);
  const a = (u - (seg.p0 + seg.p1) / 2) / ((seg.p1 - seg.p0 - 2) / 2);
  const open = Math.min(y - 3, seg.spring + Math.floor(seg.r * Math.sqrt(Math.max(0, 1 - a * a))));
  solidColumn(ctx, x, z, Math.max(bed, open + 1), y - 1, pal, false, open + 1);
}

function trestleColumn(ctx: CompileCtx, span: Span, x: number, z: number, y: number, bed: number, u: number, v: number, near: Near, hw: number) {
  const w = ctx.w, pal = span.pal;
  const ends = u < 0.9 || u > span.length - 0.9;
  if (ends) { for (let py = bed; py <= y - 1; py++) w.set(x, py, z, mc(py <= bed + 1 ? pal.foot : hash(ctx.plan.seed ^ 0x3d1, x, py, z) < 0.35 ? "spruce_planks" : "dark_oak_planks")); return; }
  const along = alongAxis(near), across = acrossAxis(near);
  if (Math.abs(v) >= hw - 1.1) w.set(x, y - 1, z, logState("spruce_log", along));
  const bent = span.piers.find(p => Math.abs(u - p) < 0.55);
  if (bent === undefined) return;
  w.set(x, y - 1, z, logState("spruce_log", across));
  const leg = Math.abs(Math.abs(v) - (hw - 0.5)) < 0.6 || hw >= 4 && Math.abs(v) < 0.55;
  if (leg) for (let py = bed; py <= y - 2; py++) w.set(x, py, z, py <= bed ? mc(pal.foot) : logState("spruce_log", "y"));
  else for (let py = y - 4; py > bed + 1; py -= 3) w.set(x, py, z, logState("spruce_log", across));
}

function parapet(ctx: CompileCtx, span: Span, x: number, z: number, y: number) {
  ctx.w.set(x, y + 1, z, mc(span.pal.wall));
}

function post(ctx: CompileCtx, span: Span, x: number, z: number, y: number, tall: boolean, lit: boolean) {
  const w = ctx.w, pal = span.pal, h = tall ? 3 : 2;
  for (let i = 1; i <= h; i++) w.set(x, y + i, z, pal.wood ? logState("spruce_log") : mc(pal.full));
  if (lit) w.set(x, y + h + 1, z, lampBlock(ctx.kitAt(x, z)));
  else w.set(x, y + h + 1, z, mc(pal.slab));
}

const offsetPoint = (line: Centerline, s: number, side: 1 | -1, offset: number): [number, number] => {
  const { point, tangent } = line.at(s);
  return [Math.floor(point[0] - tangent[1] * offset * side), Math.floor(point[1] + tangent[0] * offset * side)];
};

function posts(ctx: CompileCtx, el: RoadEl, line: Centerline, idx: number, span: Span) {
  const w = ctx.w, hw = el.width / 2, seed = ctx.plan.seed ^ (idx * 0x9e37) ^ Math.round(span.a);
  const steps: number[] = [0.4, span.length - 0.4];
  for (let u = 4.5 + hash(seed, 7) * 1.5; u < span.length - 2; u += 4.5 + hash(seed, 8, Math.round(u)) * 1.5) steps.push(u);
  for (const side of [1, -1] as const) for (const u of steps) {
    const [cx, cz] = offsetPoint(line, span.a + u, side, hw - 0.5);
    if (!w.inWindow(cx, cz) || ctx.surface(cx, cz) !== "bridge" || ctx.owner(cx, cz) !== idx) continue;
    const end = u < 1 || u > span.length - 1;
    post(ctx, span, cx, cz, ctx.ground(cx, cz), end, end || hash(seed, 9, Math.round(u), side) < 0.5);
  }
}

/** Pylons on both abutments and a fence cable sagging between them, with hangers down to the rail. */
function suspension(ctx: CompileCtx, el: RoadEl, line: Centerline, idx: number, span: Span) {
  const w = ctx.w, hw = el.width / 2, top = span.deckMid + span.pylon, low = span.deckMax + 2, L = span.length;
  const mid = L / 2, half = Math.max(1, mid - 1.5);
  const cableY = (u: number) => low + Math.round((top - low) * Math.min(1, ((u - mid) / half) ** 2));
  for (const side of [1, -1] as const) {
    for (let u = 0.2; u <= L - 0.2; u += 0.5) {
      const [cx, cz] = offsetPoint(line, span.a + u, side, hw - 0.5);
      if (!w.inWindow(cx, cz) || ctx.surface(cx, cz) !== "bridge" || ctx.owner(cx, cz) !== idx) continue;
      const y = ctx.ground(cx, cz), pylon = u < 2.2 || u > L - 2.2;
      if (pylon) {
        for (let py = y + 1; py <= top; py++) w.set(cx, py, cz, mc(py === top ? span.pal.slab : "stone_bricks"));
        w.set(cx, top + 1, cz, lampBlock(ctx.kitAt(cx, cz)));
        continue;
      }
      const lo = Math.min(cableY(u - 0.5), cableY(u + 0.5)), hi = Math.max(cableY(u - 0.5), cableY(u + 0.5));
      for (let py = lo; py <= hi; py++) w.set(cx, py, cz, mc("spruce_fence"));
      if (mod(Math.round(u), 3) === 0) for (let py = y + 1; py < lo; py++) w.set(cx, py, cz, mc("spruce_fence"));
    }
  }
}

function spanColumns(ctx: CompileCtx, el: RoadEl, line: Centerline, idx: number, span: Span) {
  const w = ctx.w, hw = el.width / 2;
  const box = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  for (let u = 0; u <= span.length; u += 1) {
    const p = line.at(span.a + u).point;
    box.minX = Math.min(box.minX, p[0]); box.maxX = Math.max(box.maxX, p[0]); box.minZ = Math.min(box.minZ, p[1]); box.maxZ = Math.max(box.maxZ, p[1]);
  }
  const area = clipToWindow(w, box, hw + 3);
  if (!area) return;
  const ribs = el.width > 9;
  for (let x = area.x0; x <= area.x1; x++) for (let z = area.z0; z <= area.z1; z++) {
    if (ctx.surface(x, z) !== "bridge" || ctx.owner(x, z) !== idx) continue;
    const near = line.nearest(x, z, hw + 2.5);
    if (!near || near.s < span.a - 1.5 || near.s > span.b + 1.5) continue;
    const u = near.s - span.a, v = near.dist * near.side, y = ctx.ground(x, z), bed = Math.min(ctx.natural(x, z), y - 2);
    const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => ctx.surface(x + dx!, z + dz!) !== "bridge" && !PAVED.has(ctx.surface(x + dx!, z + dz!)));
    w.set(x, y, z, deckBlock(ctx, span, x, z, near, edge));
    if (span.style === "arch") {
      const rib = !ribs || Math.abs(v) < 1.7 || Math.abs(v) > hw - 1.7;
      archColumn(ctx, span, x, z, y, bed, u, rib);
    } else if (span.style === "beam") {
      const ends = u < 1.3 || u > span.length - 1.3;
      solidColumn(ctx, x, z, ends ? bed : y - 2, y - 1, span.pal, ends);
    } else trestleColumn(ctx, span, x, z, y, bed, u, v, near, hw);
    if (edge && u > 0.8 && u < span.length - 0.8) parapet(ctx, span, x, z, y);
  }
}

/** Real structures for every run of `bridge` columns along the road: deck, supports to the bed, parapets, lamps. */
export function compileBridges(ctx: CompileCtx, el: RoadEl, line: Centerline, idx: number): void {
  for (const span of spansOf(ctx, el, line, idx)) {
    spanColumns(ctx, el, line, idx, span);
    posts(ctx, el, line, idx, span);
    if (span.style === "suspension") suspension(ctx, el, line, idx, span);
  }
}

