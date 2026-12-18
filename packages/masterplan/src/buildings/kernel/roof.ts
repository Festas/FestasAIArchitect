import { signedDistance } from "../../geo.js";
import { hash } from "../../rng.js";
import { FACINGS, FACING_STEP, type Facing, slab, stair } from "../../prims.js";
import type { Roof } from "../schema.js";
import { type Build, NO_ROOF } from "./build.js";
import type { Part } from "./model.js";

const SLOPE: Record<Roof["pitch"], number> = { flat: 0, low: 0.5, mid: 1, steep: 2 };
const ONION: [number, number][] = [[1.2, 0.1], [1.1, 0.18], [0.95, 0.3], [0.8, 0.42], [0.6, 0.55], [0.4, 0.68], [0.25, 0.8], [0.15, 0.9], [0.07, 0.96], [0, 1]];

function lerpTable(t: [number, number][], x: number): number {
  if (x >= t[0]![0]) return t[0]![1];
  for (let i = 1; i < t.length; i++) if (x >= t[i]![0]) {
    const [x0, y0] = t[i - 1]!, [x1, y1] = t[i]!;
    return y1 + (y0 - y1) * (x - x1) / (x0 - x1);
  }
  return 1;
}

export const isFlatRoof = (p: Part) => p.v.roof.type === "flat" || p.v.roof.type === "crenellated";

interface Geo { hx: number; hz: number; inr: number }

/** Half extents and inradius of the part's base outline in its own frame. */
function geoOf(p: Part): Geo {
  const poly = p.polys[0]!;
  let hx = 0, hz = 0;
  for (const q of poly) { hx = Math.max(hx, Math.abs(q[0])); hz = Math.max(hz, Math.abs(q[1])); }
  let inr = Math.min(hx, hz);
  if (p.v.shape.kind === "ngon") inr = p.v.shape.r * Math.cos(Math.PI / p.v.shape.n);
  else if (p.v.shape.kind === "poly") {
    inr = 0;
    for (let x = -hx; x <= hx; x += 1) for (let z = -hz; z <= hz; z += 1) inr = Math.max(inr, -signedDistance([x, z], poly));
  }
  return { hx, hz, inr: Math.max(1, inr) };
}

/** Height field of one volume's roof; NaN outside its domain. Heights are the continuous top surface at the cell centre. */
function fieldOf(B: Build, p: Part, grid: { x0: number; z0: number; w: number; d: number }): Float32Array {
  const roof = p.v.roof, out = new Float32Array(grid.w * grid.d).fill(NaN);
  const ov = roof.overhang, { hx, hz, inr } = geoOf(p), top = p.top, h0 = top + 1.5;
  const poly = p.polys[p.floors - 1]!, rect = p.rect;
  let s = SLOPE[roof.pitch];
  const type = roof.type;
  const radial = type === "cone" || type === "spire" || type === "dome" || type === "onion";
  const gableLike = (type === "gable" || type === "half_hip" || type === "gambrel" || type === "barrel" || type === "shed") && rect;
  const ridgeX = roof.ridge === "long" ? hx >= hz : hx < hz;
  const H = gableLike ? (type === "shed" ? 0 : (ridgeX ? hz : hx)) : 0, A = ridgeX ? hx : hz;
  if (type === "gable" || type === "half_hip" || type === "hip") {
    const span = rect ? (type === "hip" ? Math.min(hx, hz) : (ridgeX ? hz : hx)) : inr;
    while (s > 0.5 && s * span > 10) s /= 2;
    if (s === 0) s = 0.5;
  }
  const b = p.polys[0]!.reduce((m, q) => Math.max(m, Math.hypot(q[0], q[1])), 0);
  const reach = Math.ceil(b + ov + 2);
  const cx = Math.floor(p.cx), cz = Math.floor(p.cz);
  for (let z = Math.max(grid.z0, cz - reach); z <= Math.min(grid.z0 + grid.d - 1, cz + reach); z++) {
    for (let x = Math.max(grid.x0, cx - reach); x <= Math.min(grid.x0 + grid.w - 1, cx + reach); x++) {
      const l = p.toLocal(x + 0.5, z + 0.5), lx = l[0], lz = l[1];
      let d: number, inDomain: boolean;
      if (rect) {
        d = Math.min(hx - Math.abs(lx), hz - Math.abs(lz));
        inDomain = lx >= -hx - ov - 1e-7 && lx < hx + ov - 1e-7 && lz >= -hz - ov - 1e-7 && lz < hz + ov - 1e-7;
      } else {
        const sd = signedDistance(l, poly);
        d = -sd;
        inDomain = sd < ov + (radial && type !== "cone" ? 0.5 : 0);
      }
      if (!inDomain) continue;
      let g: number;
      switch (type) {
        case "gable": { const c = ridgeX ? lz : lx; g = rect ? h0 + s * (H - Math.abs(c) - 0.5) : h0 + s * (d - 0.5); break; }
        case "half_hip": {
          const c = ridgeX ? lz : lx, a = ridgeX ? lx : lz;
          g = Math.min(h0 + s * (H - Math.abs(c) - 0.5), h0 + s * (A - Math.abs(a) - 0.5) + 2.5 * s);
          break;
        }
        case "gambrel": {
          const c = ridgeX ? lz : lx, dd = H - Math.abs(c), k = Math.max(1.5, H * 0.5);
          g = h0 + 2 * (Math.min(dd, k) - 0.5) + 0.5 * Math.max(0, dd - k);
          break;
        }
        case "barrel": {
          const c = ridgeX ? lz : lx, r = Math.min(1, Math.abs(c) / H);
          g = h0 - 0.5 + Math.min(H * 0.8, 6) * Math.sqrt(Math.max(0, 1 - r * r));
          break;
        }
        case "shed": {
          const lean = roof.lean ?? "back";
          const dl = lean === "back" ? hz - lz : lean === "front" ? hz + lz : lean === "left" ? hx + lx : hx - lx;
          g = h0 - 0.5 + (s > 1 ? 1 : 0.5) * (dl - 0.5) * (roof.pitch === "flat" ? 0.5 : 1);
          break;
        }
        case "mansard": { const k = Math.min(3, Math.max(1.5, inr * 0.5)); g = h0 + 2 * (Math.min(Math.max(d, -1), k) - 0.5); break; }
        case "stepped": g = top + 2 + Math.floor(Math.max(0, d - 0.5) / 2); break;
        case "cone": case "spire": case "dome": case "onion": {
          const rho = rect ? Math.hypot(lx / hx, lz / hz) : 1 - d / inr;
          const rr = Math.max(0, rho);
          if (type === "cone") g = top + 1 + inr * (roof.pitch === "steep" ? 2.6 : roof.pitch === "low" ? 1 : 1.7) * (1 - rr);
          else if (type === "spire") g = top + 1 + inr * (roof.pitch === "steep" ? 6.5 : roof.pitch === "low" ? 3 : 4.6) * Math.pow(Math.max(0, 1 - rr), 1.35);
          else if (type === "dome") g = top + 1 + inr * (roof.pitch === "flat" ? 0.5 : roof.pitch === "low" ? 0.75 : 1) * Math.sqrt(Math.max(0, 1 - Math.min(1, rr) ** 2));
          else g = top + 1 + inr * 1.7 * lerpTable(ONION, rr);
          break;
        }
        default: g = h0 + s * (d - 0.5);
      }
      if (type !== "dome" && type !== "onion") g = Math.max(g, top + (s >= 1.5 || type === "spire" || type === "cone" ? 0.5 : 0));
      else g = Math.max(g, top + 0.5);
      out[(z - grid.z0) * grid.w + (x - grid.x0)] = g;
    }
  }
  return out;
}

/** Pagoda tiers: a skirt of low eaves with upturned corners round every storey, closed by a small hip on top. */
function pagodaField(B: Build, p: Part, grid: { x0: number; z0: number; w: number; d: number }): Float32Array {
  const out = new Float32Array(grid.w * grid.d).fill(NaN);
  const ov = Math.max(2, p.v.roof.overhang), poly0 = p.polys;
  const b = poly0[0]!.reduce((m, q) => Math.max(m, Math.hypot(q[0], q[1])), 0), reach = Math.ceil(b + ov + 2);
  for (let k = 0; k < p.floors; k++) {
    const yk = p.y0 + (k + 1) * p.fh, last = k === p.floors - 1;
    const poly = poly0[k]!;
    for (let z = Math.max(grid.z0, Math.floor(p.cz) - reach); z <= Math.min(grid.z0 + grid.d - 1, Math.floor(p.cz) + reach); z++) {
      for (let x = Math.max(grid.x0, Math.floor(p.cx) - reach); x <= Math.min(grid.x0 + grid.w - 1, Math.floor(p.cx) + reach); x++) {
        const l = p.toLocal(x + 0.5, z + 0.5), sd = signedDistance(l, poly);
        const rectK = p.rect;
        let q: number;
        if (rectK) {
          const hx = Math.max(...poly.map(v => Math.abs(v[0]))), hz = Math.max(...poly.map(v => Math.abs(v[1])));
          q = -Math.min(hx - Math.abs(l[0]), hz - Math.abs(l[1]));
        } else q = sd;
        if (q >= ov) continue;
        const idx = (z - grid.z0) * grid.w + (x - grid.x0);
        let g: number;
        if (last) g = yk + 1.5 + (-q - 0.5) * 1;
        else {
          if (p.in(k + 1, x, z)) continue;
          g = yk + 1.5 - Math.max(0, q + 0.5) * 0.5;
          if (q > 0 && q > ov - 1.2) g += 0.5;
          if (rectK) {
            const hx = Math.max(...poly.map(v => Math.abs(v[0]))), hz = Math.max(...poly.map(v => Math.abs(v[1])));
            if (Math.abs(l[0]) > hx && Math.abs(l[1]) > hz) g += 0.5;
          }
        }
        if (!(g <= out[idx]!)) out[idx] = g;
      }
    }
  }
  return out;
}

interface Src { g: Float32Array; p: Part }

/** Roofs of every volume merged into one shell of stairs, slabs and blocks; also lifts gable ends and fills flat-roof parapets. */
export function buildRoofs(B: Build) {
  const grid = B.grid, n = grid.w * grid.d, buf = B.buf;
  const fields: Src[] = [];
  for (const p of B.parts) {
    if (isFlatRoof(p)) continue;
    fields.push({ g: p.v.roof.type === "pagoda" ? pagodaField(B, p, grid) : fieldOf(B, p, grid), p });
  }
  const G = new Float32Array(n).fill(NaN), owner = new Int8Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const x = grid.x0 + (i % grid.w), z = grid.z0 + Math.floor(i / grid.w);
    for (const f of fields) {
      const g = f.g[i]!;
      if (Number.isNaN(g)) continue;
      let blocked = false;
      for (const q of B.parts) {
        if (q === f.p) continue;
        const y = Math.floor(g);
        if (q.spans(y) && q.in(q.storeyAt(y), x, z) && (isFlatRoof(q) || y <= q.top || !f.p.in(0, x, z) && !f.p.in(f.p.floors - 1, x, z))) { blocked = true; break; }
        if (!f.p.in(0, x, z) && !f.p.in(f.p.floors - 1, x, z) && q.in(0, x, z)) { blocked = true; break; }
      }
      if (blocked) continue;
      if (Number.isNaN(G[i]!) || g > G[i]!) { G[i] = g; owner[i] = f.p.i; }
    }
  }
  const T = new Int16Array(n).fill(NO_ROOF), kind = new Uint8Array(n), face = new Uint8Array(n), ridge = new Uint8Array(n);
  const at = (i: number, dx: number, dz: number) => {
    const x = (i % grid.w) + dx, z = Math.floor(i / grid.w) + dz;
    return x < 0 || z < 0 || x >= grid.w || z >= grid.d ? NaN : G[z * grid.w + x]!;
  };
  for (let i = 0; i < n; i++) {
    const g = G[i]!;
    if (Number.isNaN(g)) continue;
    const e = at(i, 1, 0), w = at(i, -1, 0), s = at(i, 0, 1), nn = at(i, 0, -1);
    const diff = (a: number, b: number) => Number.isNaN(a) && Number.isNaN(b) ? 0 : Number.isNaN(a) ? g - b : Number.isNaN(b) ? a - g : (a - b) / 2;
    const gx = diff(e, w), gz = diff(s, nn), sl = Math.hypot(gx, gz);
    if (sl < 0.75) {
      const L = Math.round(g * 2) / 2;
      if (Number.isInteger(L)) { T[i] = L - 1; kind[i] = 1; } else { T[i] = Math.floor(L); kind[i] = 2; }
      const local = [e, w, s, nn].every(v => Number.isNaN(v) || v <= g + 1e-6);
      ridge[i] = local && sl < 0.3 ? 1 : 0;
    } else {
      T[i] = Math.floor(g + 1e-6);
      kind[i] = 3;
      face[i] = Math.abs(gx) >= Math.abs(gz) ? (gx > 0 ? 1 : 3) : (gz > 0 ? 2 : 0);
    }
  }
  const roofTop = B.roofTop;
  const edgeOfDomain = (i: number) => [at(i, 1, 0), at(i, -1, 0), at(i, 0, 1), at(i, 0, -1)].some(Number.isNaN);
  for (let i = 0; i < n; i++) {
    if (T[i] === NO_ROOF) continue;
    const x = grid.x0 + (i % grid.w), z = grid.z0 + Math.floor(i / grid.w);
    const p = B.parts[owner[i]!]!, pal = B.pals[p.i]!, roof = p.v.roof;
    let low = T[i]!;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const j = i + dz * grid.w + dx;
      const jx = (i % grid.w) + dx, jz = Math.floor(i / grid.w) + dz;
      if (jx < 0 || jz < 0 || jx >= grid.w || jz >= grid.d) continue;
      if (T[j] !== NO_ROOF && T[j]! < low) low = T[j]!;
    }
    const trimmed = roof.trim && edgeOfDomain(i) && !ridge[i];
    const fam = trimmed ? pal.eave : pal.roof;
    for (let y = low; y < T[i]!; y++) buf.set(x, y, z, `minecraft:${pal.roof.full}`, true);
    const top = T[i]!;
    if (kind[i] === 1) buf.set(x, top, z, `minecraft:${trimmed ? pal.eave.full : pal.roof.full}`, true);
    else if (kind[i] === 2) buf.set(x, top, z, slab(ridge[i] && roof.trim ? pal.eave.slab : fam.slab, "bottom"), true);
    else buf.set(x, top, z, stair(fam.stairs, FACINGS[face[i]!]!, "bottom"), true);
    roofTop[i] = top;
  }
  liftGables(B, T, owner);
  for (const p of B.parts) if (isFlatRoof(p)) flatRoof(B, p);
}

/** Walls under a rising roof (gable ends, shed high sides) continue up to the roof surface. */
function liftGables(B: Build, T: Int16Array, owner: Int8Array) {
  const grid = B.grid, buf = B.buf;
  for (const p of B.parts) {
    if (isFlatRoof(p) || p.v.roof.type === "pagoda") continue;
    const k = p.floors - 1, pal = B.pals[p.i]!, mask = p.masks[k]!;
    for (let z = grid.z0; z < grid.z0 + grid.d; z++) for (let x = grid.x0; x < grid.x0 + grid.w; x++) {
      const i = (z - grid.z0) * grid.w + (x - grid.x0);
      if (mask[i] !== 1 || owner[i] !== p.i || T[i] === NO_ROOF || !p.edgeCell(k, x, z)) continue;
      const ring = !B.occ(p.top + 1, x + 1, z) || !B.occ(p.top + 1, x - 1, z) || !B.occ(p.top + 1, x, z + 1) || !B.occ(p.top + 1, x, z - 1);
      if (!ring) continue;
      const wall = pal.upper[0]!.block;
      for (let y = p.top + 1; y < T[i]!; y++) {
        buf.set(x, y, z, `minecraft:${hash(pal.noise, x, y, z) < 0.18 ? (pal.upper[1]?.block ?? wall) : wall}`, true);
      }
    }
  }
}

/** Flat and crenellated roofs: parapet ring, merlons and a cornice slab. */
function flatRoof(B: Build, p: Part) {
  const buf = B.buf, pal = B.pals[p.i]!, k = p.floors - 1, g = B.grid, top = p.top, crenel = p.v.roof.type === "crenellated";
  const ring: [number, number][] = [];
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!p.in(k, x, z) || !p.edgeCell(k, x, z) || !(!B.occ(top, x + 1, z) || !B.occ(top, x - 1, z) || !B.occ(top, x, z + 1) || !B.occ(top, x, z - 1))) continue;
    ring.push([x, z]);
  }
  ring.sort((a, b) => Math.atan2(a[1] - p.cz, a[0] - p.cx) - Math.atan2(b[1] - p.cz, b[0] - p.cx));
  const wall = (x: number, y: number, z: number) => `minecraft:${hash(pal.noise, x, y, z) < 0.15 ? pal.upper[1]?.block ?? pal.upper[0]!.block : pal.upper[0]!.block}`;
  ring.forEach(([x, z], i) => {
    if (B.occ(top + 1, x, z)) return;
    buf.set(x, top + 1, z, p.v.roof.type === "flat" && p.v.roof.pitch !== "flat" && i % 2 === 1 ? slab(pal.trim.slab, "bottom") : wall(x, top + 1, z), true);
    if (crenel && i % 2 === 0) buf.set(x, top + 2, z, wall(x, top + 2, z), true);
    B.roofTop[(z - g.z0) * g.w + (x - g.x0)] = top + (crenel && i % 2 === 0 ? 2 : 1);
  });
  for (const [x, z] of ring) {
    for (const f of FACINGS) {
      const [dx, dz] = FACING_STEP[f], ox = x + dx, oz = z + dz;
      if (!B.occ(top, ox, oz) && !buf.has(ox, top, oz) && p.v.roof.overhang > 0 && !B.footprint(ox, oz)) buf.set(ox, top, oz, slab(pal.trim.slab, "top"), true);
    }
  }
}
export type { Facing };
