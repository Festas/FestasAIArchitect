import type { CompileCtx } from "../ctx.js";
import type { FieldEl } from "../plan.js";
import { mixAt } from "../materials.js";
import { fbm, valueNoise } from "../noise.js";
import { crop, farmland, grassBlock } from "../prims.js";
import { hash } from "../rng.js";
import { carvedPumpkin, clipToWindow, FLOWERS, gateState, hay, indexOfElement, leafState, logState, mc, plant, rngAt, seedFor, slabState, texU, wet } from "./common.js";
import { Outline, clearPlants, hedge, tuft } from "./flora.js";
import { treeRoomAt, type Site } from "./furniture.js";
import { polyGeoOf, type PolyGeo } from "./geometry.js";
import { plantTree } from "./trees.js";

const VEG = ["wheat", "carrots", "potatoes", "beetroots"] as const;
const AGE_MAX: Record<string, number> = { wheat: 7, carrots: 7, potatoes: 7, beetroots: 3 };

/** Local frame of a field: rows run along the (rotated) x axis and bend with noise and with the ground contour. */
interface Frame {
  cx: number; cz: number; ca: number; sa: number;
  /** Sine bend amplitude, frequency and phase; noise bend; contour pull. */
  A: number; kf: number; ph: number; B: number; C: number; g0: number; seed: number;
}

function frameOf(el: FieldEl, geo: PolyGeo, ctx: CompileCtx, seed: number): Frame {
  const ang = el.angle * Math.PI / 180 + (hash(seed, 0x101) - 0.5) * 0.16;
  const [cx, cz] = geo.centroid;
  return {
    cx, cz, ca: Math.cos(ang), sa: Math.sin(ang), seed,
    A: 0.5 + hash(seed, 0x102) * 1.8, kf: 0.05 + hash(seed, 0x103) * 0.09, ph: hash(seed, 0x104) * 6.28,
    B: 1 + hash(seed, 0x105) * 2.5, C: 0.7 + hash(seed, 0x106) * 0.5, g0: ctx.ground(Math.floor(cx), Math.floor(cz))
  };
}

function rowPos(f: Frame, ctx: CompileCtx, x: number, z: number): [number, number] {
  const dx = x + 0.5 - f.cx, dz = z + 0.5 - f.cz, lx = dx * f.ca + dz * f.sa, lz = -dx * f.sa + dz * f.ca;
  return [lx, lz + f.A * Math.sin(lx * f.kf + f.ph) + f.B * (valueNoise(f.seed ^ 0x107, lx, lz, 13) - 0.5) + f.C * (ctx.ground(x, z) - f.g0)];
}

/** Position in world columns of a point given in field coordinates (inverse of the straight frame). */
const toWorld = (f: Frame, lx: number, lz: number): [number, number] => [f.cx + lx * f.ca - lz * f.sa, f.cz + lx * f.sa + lz * f.ca];

const furrowBlock = (seed: number, x: number, z: number) => mixAt([{ block: "coarse_dirt", w: 4 }, { block: "dirt_path", w: 3 }, { block: "dirt", w: 1 }, { block: "rooted_dirt", w: 1 }], texU(seed ^ 0x111, x, z, 3, 0.55));
const trackBlock = (seed: number, x: number, z: number) => mixAt([{ block: "dirt_path", w: 5 }, { block: "coarse_dirt", w: 3 }, { block: "gravel", w: 1 }], texU(seed ^ 0x112, x, z, 3, 0.5));

/**
 * Agricultural land: crop rows following the field's angle (bent per field), orchards in rows, vineyards on trellises,
 * pastures and meadows. No water is ever placed; furrows between the rows stay dry.
 */
export function compileField(el: FieldEl, ctx: CompileCtx): void {
  const idx = indexOfElement(ctx, el);
  if (idx < 0) return;
  const geo = polyGeoOf(el), clip = clipToWindow(ctx.w, geo.bounds, 6);
  if (!clip) return;
  const seed = seedFor(ctx.plan.seed, el.id), w = ctx.w, outline = new Outline(geo);
  const f = frameOf(el, geo, ctx, seed);
  const gates = outline.gates(seed, outline.length > 70 ? 2 : 1);
  const vegetable = (VEG as readonly string[]).includes(el.crop);
  const pitch = el.crop === "vineyard" ? 4 : el.crop === "pumpkin" || el.crop === "melon" ? 3 : [2, 3, 3, 4][Math.floor(hash(seed, 0x121) * 4)]!;
  const trackEvery = 5 + Math.floor(hash(seed, 0x122) * 5), trackPhase = Math.floor(hash(seed, 0x123) * trackEvery);
  const baseAge = hash(seed, 0x124);
  const site = (x: number, z: number): Site => ({ ctx, idx, kit: ctx.kitAt(x, z), bounds: geo.bounds });

  for (let x = clip.x0; x <= clip.x1; x++) for (let z = clip.z0; z <= clip.z1; z++) {
    if (ctx.owner(x, z) !== idx || wet(ctx, x, z)) continue;
    const sd = geo.sdf(x, z);
    if (sd > 0) continue;
    const y = ctx.ground(x, z), kit = ctx.kitAt(x, z);
    clearPlants(w, x, y, z);
    const h = hash(seed ^ 0x131, x, z);

    if (sd > -1.15 && (el.fence || el.hedge)) {
      const arc = outline.arcAt(x, z), gate = outline.nearGate(gates, arc, 1.2);
      w.set(x, y, z, grassBlock);
      if (gate) {
        if (outline.nearGate(gates, arc, 0.55)) {
          const ex = geo.sdf(x + 1, z) - geo.sdf(x - 1, z), ez = geo.sdf(x, z + 1) - geo.sdf(x, z - 1);
          w.set(x, y, z, mc("dirt_path"));
          w.set(x, y + 1, z, gateState(kit.timber.gate, Math.abs(ex) > Math.abs(ez) ? "east" : "north", false));
        } else {
          w.set(x, y + 1, z, logState(kit.timber.log, "y"));
          w.set(x, y + 2, z, mc(kit.timber.fence));
        }
      } else if (el.hedge) hedge(w, x, y, z, 2 + (h < 0.3 ? 1 : 0), kit, seed, Math.floor(arc) % 4 === 0);
      else {
        w.set(x, y + 1, z, mc(kit.timber.fence));
        if (Math.floor(arc) % 5 === 0) w.set(x, y + 2, z, mc(kit.timber.fence));
      }
      continue;
    }

    const headland = sd > -(2.1 + fbm(seed ^ 0x132, x, z, 5, 2) * 1.8);
    const [lx, lz] = rowPos(f, ctx, x, z);
    const n = Math.floor(lz / pitch), q = Math.floor(lz - n * pitch);
    const track = vegetable || el.crop === "hay" || el.crop === "pumpkin" || el.crop === "melon" ? ((n - trackPhase) % trackEvery + trackEvery) % trackEvery === 0 : false;

    switch (el.crop) {
      case "wheat": case "carrots": case "potatoes": case "beetroots": {
        if (headland) { w.set(x, y, z, mc(h < 0.55 ? trackBlock(seed, x, z) : "grass_block")); if (h > 0.55) tuft(w, x, y, z, seed, 0.3, 0.12); break; }
        if (track) { w.set(x, y, z, mc(trackBlock(seed, x, z))); break; }
        if (q === pitch - 1) {
          w.set(x, y, z, mc(furrowBlock(seed, x, z)));
          if (h < 0.1) plant(w, x, y + 1, z, h < 0.03 ? FLOWERS[Math.floor(h * 400) % FLOWERS.length]! : "short_grass");
          break;
        }
        const name = hash(seed, 0x133, n) < 0.14 ? VEG[(VEG.indexOf(el.crop as typeof VEG[number]) + 1 + Math.floor(hash(seed, 0x134, n) * 3)) % 4]! : el.crop;
        const max = AGE_MAX[name]!, grown = baseAge * max + (fbm(seed ^ 0x135, x, z, 12, 2) - 0.5) * 6 + (h - 0.5) * 1.6;
        w.set(x, y, z, farmland(7));
        if (hash(seed ^ 0x136, x, z) > 0.035) w.set(x, y + 1, z, crop(name, Math.max(0, Math.min(max, Math.round(grown)))));
        break;
      }
      case "hay": {
        if (headland || track) { w.set(x, y, z, mc(trackBlock(seed, x, z))); break; }
        w.set(x, y, z, q === 0 ? mc("coarse_dirt") : grassBlock);
        if (q !== 0) tuft(w, x, y, z, seed, 0.28, 0.015);
        break;
      }
      case "pumpkin": case "melon": {
        if (headland || track) { w.set(x, y, z, mc(trackBlock(seed, x, z))); break; }
        if (q === 0) {
          w.set(x, y, z, mc(h < 0.5 ? "coarse_dirt" : "rooted_dirt"));
          if (Math.floor(lx) % 2 === 0 && fbm(seed ^ 0x137, x, z, 7, 2) > 0.3 && hash(seed ^ 0x138, x, z) < 0.8) {
            const melon = hash(seed, 0x139, n) < 0.15 ? el.crop !== "melon" : el.crop === "melon";
            w.set(x, y + 1, z, melon ? mc("melon") : hash(seed ^ 0x13a, x, z) < 0.12 ? carvedPumpkin(["north", "east", "south", "west"][Math.floor(h * 4) % 4] as "north") : mc("pumpkin"));
          }
        } else { w.set(x, y, z, grassBlock); tuft(w, x, y, z, seed, q === 1 ? 0.5 : 0.25, 0.02); }
        break;
      }
      case "vineyard": {
        if (headland) { w.set(x, y, z, mc(h < 0.5 ? trackBlock(seed, x, z) : "grass_block")); break; }
        if (q === 1) {
          w.set(x, y, z, mc("coarse_dirt"));
          const post = ((Math.floor(lx) % 4) + 4) % 4 === 0;
          w.set(x, y + 1, z, post ? logState(kit.timber.log, "y") : leafState(h < 0.15 ? "flowering_azalea" : h < 0.4 ? "azalea" : "oak", 1));
          if (post) w.set(x, y + 2, z, mc(kit.timber.fence));
          else if (h > 0.2) w.set(x, y + 2, z, leafState(h < 0.5 ? "azalea" : "oak", 2));
        } else { w.set(x, y, z, q === 0 || q === 2 ? grassBlock : mc("coarse_dirt")); if (q !== 3) tuft(w, x, y, z, seed, 0.2, 0.03); }
        break;
      }
      case "orchard": case "pasture": case "meadow": {
        const trampled = fbm(seed ^ 0x13b, x, z, 10, 2) > 0.76 && h < 0.6;
        w.set(x, y, z, trampled ? mc(h < 0.4 ? "dirt_path" : "coarse_dirt") : grassBlock);
        if (trampled) break;
        const d = fbm(seed ^ 0x13c, x, z, 8, 2);
        if (el.crop === "meadow") tuft(w, x, y, z, seed, 0.2, d > 0.5 ? 0.42 : 0.1, 0.06);
        else if (el.crop === "orchard") tuft(w, x, y, z, seed, 0.2, 0.025, 0.02);
        else tuft(w, x, y, z, seed, 0.24, 0.012, 0.03);
        break;
      }
    }
  }

  if (el.crop === "orchard") orchard(ctx, idx, geo, f, seed, site, clip);
  if (el.crop === "hay" || el.crop === "pasture") bales(el, ctx, idx, geo, f, seed, clip);
  if (vegetable || el.crop === "pumpkin" || el.crop === "melon") scarecrows(ctx, geo, seed, site, clip);
}

type Clip = NonNullable<ReturnType<typeof clipToWindow>>;

/** Fruit trees on a slightly irregular lattice that follows the same bent rows as crops would. */
function orchard(ctx: CompileCtx, idx: number, geo: PolyGeo, f: Frame, seed: number, site: (x: number, z: number) => Site, clip: Clip) {
  const sx = 6 + Math.floor(hash(seed, 0x141) * 3), sz = 6 + Math.floor(hash(seed, 0x142) * 3);
  const corners = geo.poly.map(p => { const dx = p[0] - f.cx, dz = p[1] - f.cz; return [dx * f.ca + dz * f.sa, -dx * f.sa + dz * f.ca] as const; });
  const m = 8 + f.A + f.B;
  const x0 = Math.min(...corners.map(c => c[0])) - m, x1 = Math.max(...corners.map(c => c[0])) + m;
  const z0 = Math.min(...corners.map(c => c[1])) - m - 3 * 2, z1 = Math.max(...corners.map(c => c[1])) + m + 6;
  for (let i = Math.floor(x0 / sx); i <= Math.ceil(x1 / sx); i++) for (let j = Math.floor(z0 / sz); j <= Math.ceil(z1 / sz); j++) {
    if (hash(seed, 0x143, i, j) < 0.07) continue;
    const lx = i * sx + (hash(seed, 0x144, i, j) - 0.5) * 1.6, lz0 = j * sz + (hash(seed, 0x145, i, j) - 0.5) * 1.6;
    const bend = f.A * Math.sin(lx * f.kf + f.ph) + f.B * (valueNoise(f.seed ^ 0x107, lx, lz0, 13) - 0.5);
    const [wx, wz] = toWorld(f, lx, lz0 + bend), x = Math.floor(wx), z = Math.floor(wz);
    if (x < clip.x0 - 8 || x > clip.x1 + 8 || z < clip.z0 - 8 || z > clip.z1 + 8) continue;
    if (geo.sdf(x, z) > -2.6 || ctx.owner(x, z) !== idx || wet(ctx, x, z)) continue;
    const s = site(x, z), pool = s.kit.trees, species = hash(seed, 0x146) < 0.7 ? pool[Math.floor(hash(seed, 0x147) * pool.length)]! : pool[Math.floor(hash(seed, 0x148, i, j) * pool.length)]!;
    const room = treeRoomAt(geo.bounds, x, z, species);
    if (room < 0) continue;
    const size = Math.min(room, 0.3 + hash(seed, 0x149, i, j) * 0.25);
    const y = ctx.ground(x, z);
    ctx.w.set(x, y, z, grassBlock);
    plantTree(ctx.w, species, x, y, z, rngAt(seed, 0x14a, i, j), size);
  }
}

/** Hay bales in singles, pairs and stacks scattered over harvested fields and pastures. */
function bales(el: FieldEl, ctx: CompileCtx, idx: number, geo: PolyGeo, f: Frame, seed: number, clip: Clip) {
  const px = el.crop === "hay" ? 9 : 14, pz = el.crop === "hay" ? 7 : 12;
  for (let gx = Math.floor((clip.x0 - 6) / px); gx <= Math.ceil((clip.x1 + 6) / px); gx++) for (let gz = Math.floor((clip.z0 - 6) / pz); gz <= Math.ceil((clip.z1 + 6) / pz); gz++) {
    if (hash(seed, 0x151, gx, gz) > (el.crop === "hay" ? 0.62 : 0.3)) continue;
    const x = Math.floor((gx + hash(seed, 0x152, gx, gz)) * px), z = Math.floor((gz + hash(seed, 0x153, gx, gz)) * pz);
    if (geo.sdf(x, z) > -3.2) continue;
    const axisX = Math.abs(f.ca) > Math.abs(f.sa), axis = axisX ? "x" : "z", [ax, az] = axisX ? [1, 0] : [0, 1];
    const layout = Math.floor(hash(seed, 0x154, gx, gz) * 4);
    const cells: [number, number, number][] = layout === 0 ? [[0, 0, 0]] : layout === 1 ? [[0, 0, 0], [az, ax, 0]] : layout === 2 ? [[0, 0, 0], [az, ax, 0], [0, 0, 1]] : [[0, 0, 0], [ax, az, 0], [-ax, -az, 0], [0, 0, 1], [ax, az, 1]];
    for (const [dx, dz, dy] of cells) {
      const bx = x + dx, bz = z + dz;
      if (ctx.owner(bx, bz) !== idx || wet(ctx, bx, bz) || !["field", "pasture"].includes(ctx.surface(bx, bz))) continue;
      const g = ctx.ground(bx, bz);
      if (dy === 0) clearPlants(ctx.w, bx, g, bz);
      ctx.w.set(bx, g + 1 + dy, bz, hay(axis));
    }
  }
}

/** A few scarecrows: fence post, crossbar, pumpkin head, a slab hat. */
function scarecrows(ctx: CompileCtx, geo: PolyGeo, seed: number, site: (x: number, z: number) => Site, clip: Clip) {
  const pitch = 15;
  for (let gx = Math.floor((clip.x0 - 3) / pitch); gx <= Math.ceil((clip.x1 + 3) / pitch); gx++) for (let gz = Math.floor((clip.z0 - 3) / pitch); gz <= Math.ceil((clip.z1 + 3) / pitch); gz++) {
    if (hash(seed, 0x161, gx, gz) > 0.4) continue;
    const x = Math.floor((gx + hash(seed, 0x162, gx, gz)) * pitch), z = Math.floor((gz + hash(seed, 0x163, gx, gz)) * pitch);
    const s = site(x, z);
    if (geo.sdf(x, z) > -5 || ctx.owner(x, z) !== s.idx || wet(ctx, x, z)) continue;
    const kit = s.kit, y = ctx.ground(x, z), across = hash(seed, 0x164, gx, gz) < 0.5, [ax, az] = across ? [1, 0] : [0, 1];
    ctx.w.set(x, y, z, mc("coarse_dirt"));
    clearPlants(ctx.w, x, y, z);
    for (let i = 1; i <= 2; i++) ctx.w.set(x, y + i, z, mc(i === 1 ? kit.timber.log : kit.timber.fence));
    for (const k of [-1, 1]) { clearPlants(ctx.w, x + ax * k, ctx.ground(x + ax * k, z + az * k), z + az * k); ctx.w.set(x + ax * k, y + 2, z + az * k, mc(kit.timber.fence)); }
    ctx.w.set(x, y + 3, z, hash(seed, 0x165, gx, gz) < 0.6 ? carvedPumpkin(across ? "south" : "east") : mc("hay_block"));
    ctx.w.set(x, y + 4, z, slabState(kit.timber.slab, "bottom"));
  }
}
