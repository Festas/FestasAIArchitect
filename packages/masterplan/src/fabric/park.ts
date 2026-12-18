import type { CompileCtx } from "../ctx.js";
import type { ParkEl } from "../plan.js";
import type { V2 } from "../geo.js";
import { mixAt } from "../materials.js";
import { fbm } from "../noise.js";
import { FACINGS, grassBlock, lantern, opposite, type Facing } from "../prims.js";
import { hash } from "../rng.js";
import { clipToWindow, FLOWERS, facingToward, indexOfElement, mc, plant, rngAt, seedFor, slabState, stairState, texU, wet } from "./common.js";
import { Outline, clearPlants, flowerOf, hedge, tuft } from "./flora.js";
import { bench, footprintOk, lamp, statue, treeRoomAt, wallOf, type Site } from "./furniture.js";
import { Centerline, polyGeoOf, type PolyGeo } from "./geometry.js";
import { plantTree } from "./trees.js";

interface Zone { x: number; z: number; r: number }

interface Model {
  geo: PolyGeo; seed: number; R: number; pole: V2; ca: number; sa: number;
  paths: Centerline[]; hw: number; zones: Zone[];
}

const rayToEdge = (geo: PolyGeo, x: number, z: number, dx: number, dz: number): V2 => {
  let px = x, pz = z;
  for (let i = 0; i < 400; i++) {
    if (geo.sdf(Math.floor(px + dx), Math.floor(pz + dz)) > -0.5) break;
    px += dx; pz += dz;
  }
  return [px, pz];
};

const line = (a: V2, b: V2, step = 1.5): V2[] => {
  const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)), out: V2[] = [];
  for (let i = 0; i <= n; i++) out.push([a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n]);
  return out;
};

function modelOf(el: ParkEl, geo: PolyGeo, seed: number): Model {
  const [px, pz] = geo.pole, R = Math.max(1, -geo.sdf(Math.floor(px), Math.floor(pz)));
  const ca = Math.cos(geo.grain), sa = Math.sin(geo.grain);
  const wantPaths = el.features.includes("paths") || el.style === "formal" || el.style === "cemetery";
  const paths: Centerline[] = [];
  const zones: Zone[] = [];
  const features = new Set<string>(el.features);

  if (wantPaths && R >= 3) {
    const dirs: V2[] = [[ca, sa], [-sa, ca]];
    if (el.style === "formal" || el.style === "cemetery") {
      for (const d of dirs) {
        const a = rayToEdge(geo, px, pz, d[0], d[1]), b = rayToEdge(geo, px, pz, -d[0], -d[1]);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 5) paths.push(new Centerline(line(a, b), false));
      }
      if (R >= 9 && el.style === "formal") {
        const r0 = Math.min(11, Math.max(4.5, R * 0.5)), pts: V2[] = [];
        for (let i = 0; i < 36; i++) pts.push([px + Math.cos(i / 36 * 6.2832) * r0, pz + Math.sin(i / 36 * 6.2832) * r0]);
        paths.push(new Centerline(pts, true));
        zones.push({ x: px, z: pz, r: r0 - 1.5 });
      }
    } else {
      const a = rayToEdge(geo, px, pz, ca, sa), b = rayToEdge(geo, px, pz, -ca, -sa);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]), amp = Math.min(R * 0.4, 6) * (0.4 + hash(seed, 0x301) * 0.8), k = 1 + Math.floor(hash(seed, 0x302) * 2), ph = hash(seed, 0x303) * 6.28;
      const pts: V2[] = [];
      for (let i = 0; i <= Math.ceil(len / 1.5); i++) {
        const t = i / Math.ceil(len / 1.5), off = amp * Math.sin(t * Math.PI * (k + 0.5) + ph) * Math.sin(t * Math.PI);
        pts.push([a[0] + (b[0] - a[0]) * t - sa * off, a[1] + (b[1] - a[1]) * t + ca * off]);
      }
      if (len > 6) paths.push(new Centerline(pts, false));
      if (R >= 11 && hash(seed, 0x304) < 0.7) {
        const c = rayToEdge(geo, px, pz, -sa, ca), mid = pts[Math.floor(pts.length / 2)]!;
        if (Math.hypot(c[0] - mid[0], c[1] - mid[1]) > 6) paths.push(new Centerline(line(mid, c), false));
      }
    }
  }

  // set pieces, each claimed by a zone so trees and benches keep clear
  const at = (f: number, g: number): V2 => [px + ca * f * R - sa * g * R, pz + sa * f * R + ca * g * R];
  if (features.has("gazebo") && R >= 6) { const p = el.style === "formal" || el.style === "garden" ? [px, pz] as V2 : at(0.35, 0.1); zones.push({ x: p[0], z: p[1], r: 5.5 }); }
  if (features.has("statue") && R >= 4) {
    const p = features.has("gazebo") || el.style === "cemetery" ? at(-0.4, 0) : [px, pz] as V2;
    zones.push({ x: p[0], z: p[1], r: 3.5 });
  }
  if (features.has("pond_bed") && R >= 6) {
    const p = at(-0.3, features.has("gazebo") ? 0.4 : 0.15), r = Math.min(R * 0.45, 8);
    zones.push({ x: p[0], z: p[1], r: r + 2.5 });
  }
  return { geo, seed, R, pole: [px, pz], ca, sa, paths, hw: el.style === "formal" ? 1.5 : el.style === "garden" ? 1.2 : 1, zones };
}

const pathDist = (m: Model, x: number, z: number, max: number) => {
  let best = Infinity;
  for (const p of m.paths) {
    if (x < p.bounds.minX - max || x > p.bounds.maxX + max || z < p.bounds.minZ - max || z > p.bounds.maxZ + max) continue;
    const n = p.nearest(x, z, max);
    if (n && n.dist < best) best = n.dist;
  }
  return best;
};
const inZone = (m: Model, x: number, z: number, pad = 0) => m.zones.some(q => Math.hypot(x + 0.5 - q.x, z + 0.5 - q.z) < q.r + pad);

const GRAVEL = [{ block: "gravel", w: 6 }, { block: "dirt_path", w: 2 }, { block: "coarse_dirt", w: 1 }];

/**
 * Parks and gardens: formal parterres with hedges and paths, wild parks with meandering trails, cemeteries, orchards
 * and groves; features add gravel paths, benches, lamps, flowerbeds, a gazebo, a statue and a dry pond bed.
 */
export function compilePark(el: ParkEl, ctx: CompileCtx): void {
  const idx = indexOfElement(ctx, el);
  if (idx < 0) return;
  const geo = polyGeoOf(el), clip = clipToWindow(ctx.w, geo.bounds, 6);
  if (!clip) return;
  const seed = seedFor(ctx.plan.seed, el.id), w = ctx.w, outline = new Outline(geo), features = new Set<string>(el.features);
  const m = modelOf(el, geo, seed), site = (x: number, z: number): Site => ({ ctx, idx, kit: ctx.kitAt(x, z), bounds: geo.bounds });
  const gates = outline.gates(seed, outline.length > 60 ? 2 : 1);
  const formal = el.style === "formal" || el.style === "garden", edgeStyle = formal ? "hedge" : el.style === "cemetery" ? "bars" : "none";
  const bedC = zoneCentres(el, m);

  for (let x = clip.x0; x <= clip.x1; x++) for (let z = clip.z0; z <= clip.z1; z++) {
    if (ctx.owner(x, z) !== idx || wet(ctx, x, z)) continue;
    const sd = geo.sdf(x, z);
    if (sd > 0) continue;
    const y = ctx.ground(x, z), kit = ctx.kitAt(x, z), h = hash(seed ^ 0x311, x, z);
    clearPlants(w, x, y, z);

    if (sd > -1.15 && edgeStyle !== "none") {
      const arc = outline.arcAt(x, z), gate = outline.nearGate(gates, arc, 1.3);
      w.set(x, y, z, grassBlock);
      if (gate) {
        if (outline.nearGate(gates, arc, 0.7)) w.set(x, y, z, mc("gravel"));
        else { for (let i = 1; i <= 3; i++) w.set(x, y + i, z, mc(i === 3 ? kit.trim.full : wallOf(kit))); w.set(x, y + 4, z, lantern(kit.lamp)); }
      } else if (edgeStyle === "hedge") hedge(w, x, y, z, 2, kit, seed, Math.floor(arc) % 5 === 0);
      else {
        w.set(x, y + 1, z, Math.floor(arc) % 4 === 0 ? mc(wallOf(kit)) : "minecraft:iron_bars");
        w.set(x, y + 2, z, Math.floor(arc) % 4 === 0 ? mc(wallOf(kit)) : "minecraft:iron_bars");
        if (Math.floor(arc) % 4 === 0) w.set(x, y + 3, z, lantern(kit.lamp));
      }
      continue;
    }

    const pd = pathDist(m, x, z, m.hw + 2.5);
    const hw = m.hw + (fbm(seed ^ 0x312, x, z, 4, 2) - 0.5) * (formal ? 0.2 : 0.9);
    if (pd < hw && !inZone(m, x, z, -1)) {
      w.set(x, y, z, mc(mixAt(GRAVEL, texU(seed ^ 0x313, x, z, 3, 0.5))));
      continue;
    }
    if (pd < hw + 1 && !formal && h < 0.3) { w.set(x, y, z, mc("coarse_dirt")); continue; }
    let block = grassBlock;
    if (el.style === "cemetery" && fbm(seed ^ 0x314, x, z, 9, 2) > 0.72 && h < 0.5) block = mc("coarse_dirt");
    else if (el.style === "wild" && fbm(seed ^ 0x315, x, z, 11, 2) > 0.75 && h < 0.4) block = mc("podzol");
    w.set(x, y, z, block);
    if (block !== grassBlock) continue;
    const bed = bedAt(bedC, x, z, seed);
    if (bed !== undefined) { plantBed(ctx, x, y, z, bed, seed); continue; }
    switch (el.style) {
      case "formal": tuft(w, x, y, z, seed, 0.03, 0.004); break;
      case "garden": tuft(w, x, y, z, seed, 0.05, 0.02); break;
      case "wild": tuft(w, x, y, z, seed, 0.28, fbm(seed ^ 0x316, x, z, 8, 2) > 0.55 ? 0.3 : 0.05, 0.06); break;
      case "cemetery": tuft(w, x, y, z, seed, 0.12, 0.012, 0.01); break;
      default: tuft(w, x, y, z, seed, 0.16, 0.03, 0.03);
    }
  }

  if (el.style === "cemetery") graves(ctx, idx, geo, m, seed, clip);
  if (features.has("pond_bed")) pond(ctx, idx, el, m, seed, clip);
  if (features.has("gazebo")) gazebo(el, ctx, site, m, seed);
  if (features.has("statue")) {
    const q = m.zones.find(z => z.r === 3.5);
    if (q) { const x = Math.floor(q.x), z = Math.floor(q.z); statue(site(x, z), x, z, FACINGS[Math.floor(hash(seed, 0x321) * 4)]!, Math.floor(hash(seed, 0x322) * 1e9)); }
  }
  scatterTrees(el, ctx, idx, geo, m, seed, clip, site);
  pathFurniture(el, ctx, m, seed, clip, site);
}

/** Flowerbed locations: lattice cells (in world space) that hold a bed when the park lists flowerbeds. */
function zoneCentres(el: ParkEl, m: Model) {
  if (!el.features.includes("flowerbeds") && el.style !== "formal" && el.style !== "garden") return undefined;
  const pitch = el.style === "formal" ? 11 : 14;
  return { pitch, formal: el.style === "formal", m };
}

/** Flower species at a bed column (undefined outside beds): rings of one or two species with a dirt rim. */
function bedAt(b: ReturnType<typeof zoneCentres>, x: number, z: number, seed: number): { species: string; ring: number } | undefined {
  if (!b) return undefined;
  const { pitch, m } = b, gx = Math.floor(x / pitch), gz = Math.floor(z / pitch);
  for (let ix = gx - 1; ix <= gx + 1; ix++) for (let iz = gz - 1; iz <= gz + 1; iz++) {
    if (hash(seed, 0x331, ix, iz) > 0.62) continue;
    const cx = (ix + 0.25 + hash(seed, 0x332, ix, iz) * 0.5) * pitch, cz = (iz + 0.25 + hash(seed, 0x333, ix, iz) * 0.5) * pitch;
    if (m.geo.sdf(Math.floor(cx), Math.floor(cz)) > -4.5 || inZone(m, Math.floor(cx), Math.floor(cz), 4) || pathDist(m, Math.floor(cx), Math.floor(cz), 5) < 3.8) continue;
    const r = 2.1 + hash(seed, 0x334, ix, iz) * 1.9, dx = x + 0.5 - cx, dz = z + 0.5 - cz;
    const stretch = 0.75 + hash(seed, 0x335, ix, iz) * 0.5, d = Math.hypot(dx * stretch, dz / stretch) * (1 + (fbm(seed ^ 0x336, x, z, 4, 2) - 0.5) * 0.35);
    if (d > r || pathDist(m, x, z, 3) < m.hw + 1.2) continue;
    const a = FLOWERS[Math.floor(hash(seed, 0x337, ix, iz) * FLOWERS.length)]!, c = FLOWERS[Math.floor(hash(seed, 0x338, ix, iz) * FLOWERS.length)]!;
    return { species: d < r * 0.45 ? a : d < r * 0.8 ? c : "", ring: d / r };
  }
  return undefined;
}

function plantBed(ctx: CompileCtx, x: number, y: number, z: number, bed: { species: string; ring: number }, seed: number) {
  const h = hash(seed ^ 0x341, x, z);
  if (bed.ring > 0.8) {
    ctx.w.set(x, y, z, mc(h < 0.5 ? "podzol" : "coarse_dirt"));
    if (h < 0.2) plant(ctx.w, x, y + 1, z, flowerOf(seed, x, z, 3));
  } else {
    ctx.w.set(x, y, z, mc("podzol"));
    if (h < 0.9) plant(ctx.w, x, y + 1, z, bed.species);
  }
}

/** Rows of headstones, crosses and low tombs on mounded earth with a lane grid. */
function graves(ctx: CompileCtx, idx: number, geo: PolyGeo, m: Model, seed: number, clip: NonNullable<ReturnType<typeof clipToWindow>>) {
  const px = 3, pz = 4, w = ctx.w;
  for (let gx = Math.floor(clip.x0 / px) - 1; gx <= Math.ceil(clip.x1 / px); gx++) for (let gz = Math.floor(clip.z0 / pz) - 1; gz <= Math.ceil(clip.z1 / pz); gz++) {
    if (gx % 5 === 0 || gz % 4 === 0 || hash(seed, 0x351, gx, gz) > 0.82) continue;
    const x = gx * px + 1, z = gz * pz + 1;
    const cells: [number, number][] = [[x, z], [x, z + 1], [x, z + 2]];
    if (!cells.every(([cx, cz]) => ctx.owner(cx, cz) === idx && !wet(ctx, cx, cz) && geo.sdf(cx, cz) < -2 && pathDist(m, cx, cz, 3) > m.hw + 0.6 && !inZone(m, cx, cz, 1))) continue;
    const y = ctx.ground(x, z);
    if (cells.some(([cx, cz]) => ctx.ground(cx, cz) !== y)) continue;
    const kit = ctx.kitAt(x, z), v = Math.floor(hash(seed, 0x352, gx, gz) * 5);
    for (const [cx, cz] of cells) clearPlants(w, cx, y, cz);
    w.set(x, y, z + 1, mc("coarse_dirt")); w.set(x, y, z + 2, mc("coarse_dirt"));
    if (v === 0) { w.set(x, y + 1, z, mc(wallOf(kit))); w.set(x, y + 2, z, slabState(kit.base.slab, "bottom")); }
    else if (v === 1) { w.set(x, y + 1, z, mc(kit.timber.fence)); w.set(x, y + 2, z, mc(kit.timber.fence)); w.set(x - 1, y + 2, z, mc(kit.timber.fence)); w.set(x + 1, y + 2, z, mc(kit.timber.fence)); }
    else if (v === 2) { w.set(x, y + 1, z, stairState(kit.base.stairs, "north")); w.set(x, y + 1, z + 1, slabState(kit.base.slab, "bottom")); w.set(x, y + 1, z + 2, slabState(kit.base.slab, "bottom")); }
    else if (v === 3) { w.set(x, y + 1, z, mc(kit.trim.full)); w.set(x, y + 2, z, slabState(kit.trim.slab, "bottom")); }
    else { w.set(x, y + 1, z, slabState(kit.base.slab, "bottom")); plant(w, x, y + 1, z + 1, flowerOf(seed, gx, gz, 1)); }
  }
}

/** Dry pond bed: dark mud in the middle, gravel shore, rim stones and reeds. No water is placed. */
function pond(ctx: CompileCtx, idx: number, el: ParkEl, m: Model, seed: number, clip: NonNullable<ReturnType<typeof clipToWindow>>) {
  const q = m.zones.find(z => z.r > 5.5 && z.r !== 5.5 && z.r !== 3.5 && !(el.style === "formal" && Math.abs(z.x - m.pole[0]) < 0.01 && Math.abs(z.z - m.pole[1]) < 0.01));
  if (!q) return;
  const r = q.r - 2.5, w = ctx.w, sq = 0.8 + hash(seed, 0x361) * 0.5, rot = hash(seed, 0x362) * 3.14;
  const ca = Math.cos(rot), sa = Math.sin(rot);
  for (let x = Math.max(clip.x0, Math.floor(q.x - r - 3)); x <= Math.min(clip.x1, Math.ceil(q.x + r + 3)); x++) for (let z = Math.max(clip.z0, Math.floor(q.z - r - 3)); z <= Math.min(clip.z1, Math.ceil(q.z + r + 3)); z++) {
    if (ctx.owner(x, z) !== idx || wet(ctx, x, z)) continue;
    const dx = x + 0.5 - q.x, dz = z + 0.5 - q.z, lx = dx * ca + dz * sa, lz = (-dx * sa + dz * ca) / sq;
    const t = Math.hypot(lx, lz) / r * (1 + (fbm(seed ^ 0x363, x, z, 6, 2) - 0.5) * 0.45);
    if (t > 1.3) continue;
    const y = ctx.ground(x, z), h = hash(seed ^ 0x364, x, z);
    clearPlants(w, x, y, z);
    if (t < 0.55) w.set(x, y, z, mc(h < 0.8 ? "packed_mud" : "coarse_dirt"));
    else if (t < 0.85) w.set(x, y, z, mc(h < 0.5 ? "coarse_dirt" : "gravel"));
    else if (t < 1.02) {
      w.set(x, y, z, mc(h < 0.5 ? "gravel" : "dirt_path"));
      if (h < 0.35) w.set(x, y + 1, z, slabState(h < 0.15 ? "mossy_cobblestone_slab" : "cobblestone_slab", "bottom"));
    } else {
      w.set(x, y, z, grassBlock);
      if (h < 0.4) plant(w, x, y + 1, z, h < 0.12 ? "large_fern" : h < 0.28 ? "tall_grass" : "fern");
    }
  }
}

/** Round open pavilion: stone floor, eight posts, stepped stair roof, a bench ring and a hanging lantern. */
function gazebo(el: ParkEl, ctx: CompileCtx, site: (x: number, z: number) => Site, m: Model, seed: number) {
  const q = m.zones.find(z => z.r === 5.5);
  if (!q) return;
  const cx = Math.floor(q.x), cz = Math.floor(q.z), s = site(cx, cz), kit = s.kit, w = ctx.w;
  if (!footprintOk(s, cx - 4, cz - 4, cx + 4, cz + 4, 1) || el.style === "cemetery") return;
  const y = ctx.ground(cx, cz), roof = kit.roofs[Math.floor(hash(seed, 0x371) * kit.roofs.length)] ?? kit.roofs[0]!;
  for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) {
    const d = Math.hypot(dx, dz), x = cx + dx, z = cz + dz;
    if (d <= 3.4) { clearPlants(w, x, ctx.ground(x, z), z); w.set(x, ctx.ground(x, z), z, mc(d < 1.6 ? kit.trim.full : kit.base.full)); }
  }
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * 6.2832 + 0.3927, px = cx + Math.round(Math.cos(a) * 3), pz = cz + Math.round(Math.sin(a) * 3);
    for (let i = 1; i <= 3; i++) w.set(px, y + i, pz, mc(i === 1 ? kit.timber.log : kit.timber.fence));
    w.set(px, y + 4, pz, mc(kit.timber.log));
    if (k % 2 === 0) { const rx = cx + Math.round(Math.cos(a) * 2), rz = cz + Math.round(Math.sin(a) * 2); w.set(rx, y + 1, rz, stairState(kit.timber.stairs, facingToward(cx - rx, cz - rz) === "north" ? "south" : opposite(facingToward(cx - rx, cz - rz)))); }
  }
  for (let layer = 0; layer < 4; layer++) {
    const r = 4.4 - layer * 1.15, yy = y + 4 + layer;
    for (let dx = -5; dx <= 5; dx++) for (let dz = -5; dz <= 5; dz++) {
      const d = Math.hypot(dx, dz);
      if (d > r) continue;
      const x = cx + dx, z = cz + dz;
      if (d > r - 1.05) w.set(x, yy, z, stairState(roof.stairs, facingToward(-dx, -dz)));
      else if (layer < 3) w.set(x, yy, z, mc(roof.full)); else w.set(x, yy, z, slabState(roof.slab, "bottom"));
    }
  }
  w.set(cx, y + 3, cz, lantern(kit.lamp, true));
  w.set(cx, y + 8, cz, mc(kit.timber.fence));
  w.set(cx, y + 9, cz, lantern(kit.lamp));
}

type Clip = NonNullable<ReturnType<typeof clipToWindow>>;

/** Trees by park style: clipped topiary lattice (formal), scattered (wild), rows (orchard), dense (grove), sparse yews (cemetery). */
function scatterTrees(el: ParkEl, ctx: CompileCtx, idx: number, geo: PolyGeo, m: Model, seed: number, clip: Clip, site: (x: number, z: number) => Site) {
  const style = el.style;
  const pitch = style === "grove" ? 6.2 : style === "orchard" ? 6.6 : style === "wild" ? 8 : style === "cemetery" ? 12 : style === "garden" ? 11 : 10;
  const accept = style === "grove" ? 0.9 : style === "orchard" ? 0.93 : style === "wild" ? 0.7 : style === "cemetery" ? 0.55 : 0.5;
  const margin = 17, ca = m.ca, sa = m.sa, ordered = style === "orchard" || style === "formal";
  const range = Math.ceil((geo.bounds.maxX - geo.bounds.minX + geo.bounds.maxZ - geo.bounds.minZ + 40) / pitch);
  for (let i = -range; i <= range; i++) for (let j = -range; j <= range; j++) {
    const jit = ordered ? 0.5 : pitch * 0.8, lx = i * pitch + (hash(seed, 0x381, i, j) - 0.5) * jit, lz = j * (style === "grove" ? pitch * 0.87 : pitch) + ((i & 1) && style !== "orchard" && style !== "formal" ? pitch * 0.5 : 0) + (hash(seed, 0x382, i, j) - 0.5) * jit;
    const x = Math.floor(m.pole[0] + lx * ca - lz * sa), z = Math.floor(m.pole[1] + lx * sa + lz * ca);
    if (x < clip.x0 - margin || x > clip.x1 + margin || z < clip.z0 - margin || z > clip.z1 + margin) continue;
    if (hash(seed, 0x383, i, j) > accept || ctx.owner(x, z) !== idx || wet(ctx, x, z) || geo.sdf(x, z) > -2.4) continue;
    if (pathDist(m, x, z, m.hw + 3) < m.hw + 2.2 || inZone(m, x, z, 2.5)) continue;
    const s = site(x, z), pool = s.kit.trees;
    const species = style === "cemetery" ? (hash(seed, 0x384, i, j) < 0.6 ? "dark_oak" : pool[0]!) : style === "formal" ? pool[Math.floor(hash(seed, 0x385) * pool.length)]! : pool[Math.floor(hash(seed, 0x386, i, j) * pool.length)]!;
    const room = treeRoomAt(geo.bounds, x, z, species);
    if (room < 0) continue;
    const size = Math.min(room, style === "formal" || style === "garden" ? 0.22 + hash(seed, 0x387, i, j) * 0.18 : style === "orchard" ? 0.3 + hash(seed, 0x388, i, j) * 0.22 : 0.35 + hash(seed, 0x389, i, j) * 0.5);
    const y = ctx.ground(x, z);
    ctx.w.set(x, y, z, grassBlock);
    clearPlants(ctx.w, x, y, z);
    plantTree(ctx.w, species, x, y, z, rngAt(seed, 0x38a, i, j), size);
  }
}

/** Benches and lamp posts along the paths on alternating sides. */
function pathFurniture(el: ParkEl, ctx: CompileCtx, m: Model, seed: number, clip: Clip, site: (x: number, z: number) => Site) {
  const wantBench = el.features.includes("benches"), wantLamp = el.features.includes("lanterns");
  if (!wantBench && !wantLamp) return;
  m.paths.forEach((p, pi) => {
    if (p.bounds.maxX < clip.x0 - 6 || p.bounds.minX > clip.x1 + 6 || p.bounds.maxZ < clip.z0 - 6 || p.bounds.minZ > clip.z1 + 6) return;
    let s = 3 + hash(seed, 0x391, pi) * 4, k = 0;
    while (s < p.length - 2) {
      const at = p.at(s), side = (k + pi) % 2 === 0 ? 1 : -1, nx = -at.tangent[1] * side, nz = at.tangent[0] * side;
      const kind = wantBench && (!wantLamp || k % 2 === 0) ? "bench" : "lamp";
      const off = m.hw + (kind === "bench" ? 1.6 : 1.1);
      const x = Math.floor(at.point[0] + nx * off), z = Math.floor(at.point[1] + nz * off);
      if (!inZone(m, x, z, 1) && ctx.owner(x, z) === site(x, z).idx && m.geo.sdf(x, z) < -1.5) {
        if (kind === "bench") bench(site(x, z), x, z, facingToward(nx, nz) as Facing, Math.floor(hash(seed, 0x392, pi, k) * 1e9));
        else lamp(site(x, z), x, z, 3);
      }
      s += (kind === "bench" ? 11 : 8) + hash(seed, 0x393, pi, k) * 5;
      k++;
    }
  });
}
