import type { CompileCtx } from "../ctx.js";
import type { PlazaEl } from "../plan.js";
import type { V2 } from "../geo.js";
import { FACINGS, type Facing } from "../prims.js";
import { hash } from "../rng.js";
import { clipToWindow, facingToward, indexOfElement, seedFor } from "./common.js";
import { bench, footprintOk, fountain, lamp, monument, obelisk, planter, stall, statue, treeRoomAt, well, type Site } from "./furniture.js";
import { polyGeoOf, type PolyGeo } from "./geometry.js";

interface EdgeItem { x: number; z: number; kind: "lamp" | "bench" | "tree"; seed: number; back: Facing }

const edgeCache = new WeakMap<PlazaEl, EdgeItem[]>();

/** Furniture along the outline: positions depend only on the polygon and the element id, never on the window. */
function edgeItems(el: PlazaEl, geo: PolyGeo, seed: number): EdgeItem[] {
  let items = edgeCache.get(el);
  if (items) return items;
  items = [];
  const kinds: EdgeItem["kind"][] = [];
  if (el.features.includes("lanterns")) kinds.push("lamp", "lamp");
  if (el.features.includes("benches")) kinds.push("bench", "bench");
  if (el.features.includes("trees")) kinds.push("tree");
  edgeCache.set(el, items);
  if (!kinds.length) return items;
  const poly = geo.poly;
  let carry = 2 + hash(seed, 0x31) * 4, k = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!, len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.5) continue;
    let s = carry;
    while (s < len) {
      const t = s / len, px = a[0] + (b[0] - a[0]) * t, pz = a[1] + (b[1] - a[1]) * t;
      const nx = -(b[1] - a[1]) / len, nz = (b[0] - a[0]) / len, sign = geo.sdf(Math.floor(px + nx), Math.floor(pz + nz)) < geo.sdf(Math.floor(px - nx), Math.floor(pz - nz)) ? 1 : -1;
      const kind = kinds[Math.floor(hash(seed, 0x32, k) * kinds.length)]!, inset = kind === "tree" ? 3.2 : kind === "bench" ? 2.2 : 1.7;
      const x = Math.floor(px + nx * sign * inset), z = Math.floor(pz + nz * sign * inset);
      const g = geo.sdf(x, z);
      if (g < -0.8) items.push({ x, z, kind, seed: Math.floor(hash(seed, 0x33, k) * 1e9), back: facingToward(-nx * sign, -nz * sign) });
      s += kind === "tree" ? 8 + hash(seed, 0x34, k) * 4 : kind === "bench" ? 9 + hash(seed, 0x34, k) * 4 : 7 + hash(seed, 0x34, k) * 4;
      k++;
    }
    carry = s - len;
  }
  return items;
}

const CENTRAL = ["fountain", "monument", "obelisk", "statue", "well"] as const;

/** Tries the pole, then nearby spots, for a place where a feature of half-size `half` fits. */
function centreSpot(site: (x: number, z: number) => Site, geo: PolyGeo, half: number): V2 | undefined {
  const [px, pz] = geo.pole;
  const tries: V2[] = [[Math.floor(px), Math.floor(pz)]];
  for (let r = 3; r <= 9; r += 3) for (let k = 0; k < 8; k++) tries.push([Math.floor(px + Math.cos(k * Math.PI / 4 + geo.grain) * r), Math.floor(pz + Math.sin(k * Math.PI / 4 + geo.grain) * r)]);
  return tries.find(([x, z]) => footprintOk(site(x, z), x - half, z - half, x + half, z + half));
}

/**
 * Plaza furniture: a central fountain/monument/obelisk/statue/well, a market of striped stalls, benches, lamps and planted
 * trees around the rim. Everything stands on the plaza's own free columns, so windows may cut it anywhere.
 */
export function compilePlaza(el: PlazaEl, ctx: CompileCtx): void {
  const idx = indexOfElement(ctx, el);
  if (idx < 0 || el.surface === "dock") return;
  const geo = polyGeoOf(el), clip = clipToWindow(ctx.w, geo.bounds, 6);
  if (!clip) return;
  const seed = seedFor(ctx.plan.seed, el.id);
  const site = (x: number, z: number): Site => ({ ctx, idx, kit: ctx.kitAt(x, z), bounds: geo.bounds });
  const [pxf, pzf] = geo.pole, R = -geo.sdf(Math.floor(pxf), Math.floor(pzf));
  const features = new Set<string>(el.features);
  const central = CENTRAL.find(f => features.has(f));
  let centre: V2 | undefined, cRadius = 0;

  if (central === "fountain") {
    for (let r = Math.min(6, Math.max(3, Math.floor(R * 0.55))); r >= 3 && !centre; r--) {
      const spot = centreSpot(site, geo, r + 1);
      if (spot) { centre = spot; cRadius = r; }
    }
    if (centre) fountain(site(centre[0], centre[1]), centre[0] + 0.5, centre[1] + 0.5, cRadius, hash(seed, 0x41) * 1e9 | 0);
  } else if (central) {
    const half = central === "monument" ? 3 : central === "well" ? 1 : central === "statue" ? 1 : 2;
    centre = centreSpot(site, geo, half);
    cRadius = half + 1;
    if (centre) {
      const [cx, cz] = centre, s = site(cx, cz), sd = Math.floor(hash(seed, 0x42) * 1e9);
      if (central === "monument") monument(s, cx, cz, sd);
      else if (central === "obelisk") obelisk(s, cx, cz, sd);
      else if (central === "statue") statue(s, cx, cz, FACINGS[Math.floor(hash(seed, 0x43) * 4)]!, sd);
      else well(s, cx, cz, sd);
    }
  }

  // second features beside the centre: statue and well when the centre is something else
  const extras = ["statue", "well", "obelisk"].filter(f => features.has(f) && f !== central);
  extras.forEach((f, i) => {
    const ang = geo.grain + Math.PI * (0.5 + i * 0.9), dist = Math.max(4, R * 0.62);
    const x = Math.floor(pxf + Math.cos(ang) * dist), z = Math.floor(pzf + Math.sin(ang) * dist), s = site(x, z), sd = Math.floor(hash(seed, 0x44, i) * 1e9);
    if (f === "statue") statue(s, x, z, centre ? facingToward(centre[0] - x, centre[1] - z) : "south", sd);
    else if (f === "well") well(s, x, z, sd);
    else obelisk(s, x, z, sd);
  });

  if (features.has("market")) {
    const pitch = 6, ox = Math.floor(hash(seed, 0x51) * pitch), oz = Math.floor(hash(seed, 0x52) * pitch), aim = centre ?? [Math.floor(pxf), Math.floor(pzf)] as V2;
    for (let gx = Math.floor((clip.x0 - ox) / pitch) - 1; gx <= Math.ceil((clip.x1 - ox) / pitch); gx++) {
      for (let gz = Math.floor((clip.z0 - oz) / pitch) - 1; gz <= Math.ceil((clip.z1 - oz) / pitch); gz++) {
        const x = gx * pitch + ox, z = gz * pitch + oz;
        if (hash(seed, 0x53, gx, gz) > 0.72 || geo.sdf(x + 1, z + 1) > -4.5) continue;
        const dx = aim[0] - (x + 1), dz = aim[1] - (z + 1);
        if (centre && Math.hypot(dx, dz) < cRadius + 4) continue;
        stall(site(x, z), x, z, facingToward(dx, dz), Math.floor(hash(seed, 0x54, gx, gz) * 1e9));
      }
    }
  }

  for (const it of edgeItems(el, geo, seed)) {
    if (it.x < clip.x0 - 4 || it.x > clip.x1 + 4 || it.z < clip.z0 - 4 || it.z > clip.z1 + 4) continue;
    const s = site(it.x, it.z);
    if (it.kind === "lamp") lamp(s, it.x, it.z, 3 + (it.seed & 1));
    else if (it.kind === "bench") bench(s, it.x, it.z, it.back, it.seed);
    else {
      const kit = s.kit, species = kit.trees[it.seed % kit.trees.length]!, size = Math.min(0.42, treeRoomAt(geo.bounds, it.x, it.z, species));
      if (size >= 0) planter(s, it.x, it.z, species, Math.min(0.42, 0.22 + hash(it.seed, 0x55) * 0.2, size), it.seed);
    }
  }
}
