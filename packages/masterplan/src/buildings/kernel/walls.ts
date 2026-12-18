import { mixAt, type Mix } from "../../materials.js";
import { hash } from "../../rng.js";
import { FACINGS, FACING_STEP, type Facing, door, log, opposite, slab, stair, trapdoor, turnLeft, turnRight } from "../../prims.js";
import type { Build, DoorPlan, PartPal, WinCell } from "./build.js";
import { type EdgeInfo, type Part, facingOfVec } from "./model.js";

export const ck = (x: number, z: number) => (x + 100_000) * 200_003 + (z + 100_000);
const texAt = (pal: PartPal, mix: readonly Mix[], x: number, y: number, z: number) => mixAt(mix, hash(pal.noise, x, y, z));
const along = (f: Facing): "x" | "z" => f === "north" || f === "south" ? "x" : "z";
const tangentStep = (f: Facing): [number, number] => { const [sx, sz] = FACING_STEP[f]; return [-sz, sx]; };

/** Cardinal direction a wall cell looks to: among the free neighbours the one closest to the outward normal. */
export function wallFacing(B: Build, y: number, x: number, z: number, info: EdgeInfo): Facing {
  let best: Facing | undefined, bd = -Infinity;
  for (const f of FACINGS) {
    const [dx, dz] = FACING_STEP[f];
    if (B.occ(y, x + dx, z + dz)) continue;
    const d = dx * info.nx + dz * info.nz;
    if (d > bd + 1e-9) { bd = d; best = f; }
  }
  return best ?? facingOfVec(info.nx, info.nz);
}

export const isRing = (B: Build, y: number, x: number, z: number) => !B.occ(y, x + 1, z) || !B.occ(y, x - 1, z) || !B.occ(y, x, z + 1) || !B.occ(y, x, z - 1);

interface Lat { win: boolean; post: boolean; corner: boolean }

/** Window and post lattice position of a cell along its wall; symmetric about the middle of the facade. */
function lattice(p: Part, info: EdgeInfo, l: [number, number], sp: number): Lat {
  const nmax = Math.max(Math.abs(info.nx), Math.abs(info.nz));
  const band = 0.5 / nmax - 1e-6;
  let u = Math.abs(info.u), margin = info.corner;
  if (p.v.shape.kind === "ell") {
    const s = p.v.shape, ang = Math.atan2(l[1] / (s.d / 2), l[0] / (s.w / 2));
    u = Math.abs(((ang + Math.PI * 2.5) % (Math.PI * 2)) - Math.PI) * (s.w + s.d) / 4;
    margin = 99;
  } else if (nmax > 0.999 && Math.round(info.len) % 2 === 0) u -= 0.5;
  const pc = Math.ceil(sp / 2);
  const m = u - Math.round(u / sp) * sp, m2 = u - pc - Math.round((u - pc) / sp) * sp;
  return { win: Math.abs(m) <= band && margin >= 1.4, post: Math.abs(m2) <= band, corner: margin < 1.05 };
}

/** Rows of a storey a window of this style may occupy, as inclusive offsets above the floor row. */
export function windowRows(style: string, fh: number, plinth: number): [number, number] | undefined {
  const lo = Math.max(2, plinth + 1);
  let hi: number;
  switch (style) {
    case "none": return undefined;
    case "small": case "shutters": case "round": hi = fh >= 5 ? lo + 1 : lo; break;
    case "tall": case "grid": hi = fh <= 4 ? fh - 1 : fh - 2; break;
    case "arched": hi = Math.max(lo, fh - 2); break;
    case "lancet": hi = Math.max(lo, fh - 1); break;
    case "slit": hi = fh >= 5 ? lo + 1 : lo; break;
    case "lattice": hi = Math.max(lo + 1, fh - 2); break;
    default: hi = lo;
  }
  hi = Math.min(hi, fh - 1);
  return hi < lo ? undefined : [lo, hi];
}

/** Build the ring of walls, floor rows and plates of every part. */
export function buildBody(B: Build) {
  for (const p of B.parts) {
    const pal = B.pals[p.i]!, v = p.v, buf = B.buf;
    for (let y = p.y0; y <= p.top; y++) {
      const k = p.storeyAt(y), mask = p.masks[k]!, g = B.grid;
      const ry = y - (p.y0 + k * p.fh), plate = y === p.top, floorRow = !plate && ry === 0;
      const beamRow = plate || floorRow;
      const wmix = k === 0 ? pal.wall : pal.upper;
      for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
        if (mask[(z - g.z0) * g.w + (x - g.x0)] !== 1) continue;
        const ring = isRing(B, y, x, z);
        if (!ring) {
          if (beamRow && !(plate && v.vaulted)) buf.set(x, y, z, floorBlock(pal, x, y, z), true);
          continue;
        }
        const info = p.edge(k, x, z);
        const f = wallFacing(B, y, x, z, info);
        const l = p.toLocal(x + 0.5, z + 0.5);
        const lat = lattice(p, info, l, v.rhythm);
        const reserved = B.reserved.has(ck(x, z));
        const state = beamRow
          ? beamState(B, p, pal, k, y, x, z, f, lat, floorRow && k === 0, plate, wmix)
          : bodyState(B, p, pal, k, y, ry, x, z, f, lat, reserved, wmix);
        if (state === null) { buf.clear(x, y, z); continue; }
        buf.set(x, y, z, state, true);
      }
    }
  }
}

function floorBlock(pal: PartPal, x: number, y: number, z: number) {
  return (x + z) % 7 === 0 && hash(pal.noise, x, y, z) < 0.5 ? pal.timber.planks : pal.floor;
}

function beamState(B: Build, p: Part, pal: PartPal, k: number, y: number, x: number, z: number, f: Facing, lat: Lat, foundation: boolean, plate: boolean, wmix: Mix[]): string | null {
  const style = p.v.walls;
  if (foundation) return `minecraft:${pal.base.full}`;
  switch (style) {
    case "timber_frame": case "log": case "vertical": case "open": case "stucco": return log(style === "stucco" ? pal.timber.stripped : pal.timber.log, along(f));
    case "banded": case "arcade": case "buttressed": return `minecraft:${pal.trim.full}`;
    case "rusticated": return plate ? `minecraft:${pal.trim.full}` : texAt(pal, wmix, x, y, z);
    default: return `minecraft:${texAt(pal, wmix, x, y, z)}`;
  }
}

function bodyState(B: Build, p: Part, pal: PartPal, k: number, y: number, ry: number, x: number, z: number, f: Facing, lat: Lat, reserved: boolean, wmix: Mix[]): string | null {
  const v = p.v, style = v.walls, fh = p.fh;
  const plinthRow = k === 0 && ry <= v.plinth && v.plinth > 0;
  if (style === "open") {
    if (lat.corner || lat.post) return log(pal.timber.log, "y");
    return ry === 1 && !reserved ? `minecraft:${pal.timber.fence}` : null;
  }
  if (plinthRow && style !== "log") return `minecraft:${texAt(pal, [{ block: pal.base.full, w: 1 }], x, y, z)}`;
  const wr = windowRows(v.windows, fh, k === 0 ? v.plinth : 0);
  if (style === "arcade" && k === 0 && ry < fh) {
    if (lat.win && ry <= fh - 2 && !reserved && !lat.corner) return null;
    return ry === fh - 1 ? `minecraft:${pal.trim.full}` : lat.corner || lat.post || ry % 2 === 0 ? `minecraft:${pal.trim.full}` : `minecraft:${texAt(pal, wmix, x, y, z)}`;
  }
  if (lat.corner) {
    switch (style) {
      case "timber_frame": case "vertical": return log(pal.timber.log, "y");
      case "log": return log(pal.timber.stripped, "y");
      case "adobe": return `minecraft:${texAt(pal, wmix, x, y, z)}`;
      default: if (pal.quoins) return (y + (k * 3)) % 2 === 0 ? `minecraft:${pal.trim.full}` : `minecraft:${texAt(pal, wmix, x, y, z)}`;
    }
  }
  if (wr && !reserved && lat.win && ry >= wr[0] && ry <= wr[1] && v.windows !== "none") {
    B.windows.push({ x, y, z, f, p, style: v.windows, lo: wr[0], hi: wr[1] });
    return paneState(pal, v.windows);
  }
  switch (style) {
    case "timber_frame":
      if (lat.post) return log(pal.timber.log, "y");
      return `minecraft:${texAt(pal, wmix, x, y, z)}`;
    case "log": return log(pal.timber.log, along(f));
    case "vertical": return lat.post ? log(pal.timber.stripped, "y") : `minecraft:${pal.timber.planks}`;
    case "banded": return ry === fh - 1 ? `minecraft:${pal.trim.full}` : `minecraft:${texAt(pal, wmix, x, y, z)}`;
    case "rusticated": return k === 0 ? `minecraft:${texAt(pal, [{ block: pal.base.full, w: 5 }, { block: wmix[0]!.block, w: 2 }], x, y, z)}` : `minecraft:${texAt(pal, wmix, x, y, z)}`;
    case "stucco": return `minecraft:${wmix[0]!.block}`;
    case "buttressed": return `minecraft:${texAt(pal, wmix, x, y, z)}`;
    case "adobe": return `minecraft:${texAt(pal, wmix, x, y, z)}`;
    default: return `minecraft:${texAt(pal, wmix, x, y, z)}`;
  }
}

function paneState(pal: PartPal, style: string) {
  if (style === "slit" && pal.dark) return "minecraft:iron_bars";
  return `minecraft:${pal.glass}`;
}

const rowOf = (w: WinCell) => w.y - (w.p.y0 + w.p.storeyAt(w.y) * w.p.fh);

/** Frames, lintels, sills and shutters around the panes placed by the body pass. */
export function decorateWindows(B: Build) {
  const buf = B.buf;
  for (const w of B.windows) {
    const pal = B.pals[w.p.i]!, [sx, sz] = FACING_STEP[w.f], [tx, tz] = tangentStep(w.f);
    const wallAt = (x: number, y: number, z: number) => buf.solid(x, y, z);
    const flank = (s: 1 | -1): [number, number] => [w.x + tx * s, w.z + tz * s];
    switch (w.style) {
      case "arched": case "lancet": {
        if (rowOf(w) !== w.hi) break;
        for (const s of [1, -1] as const) {
          const [fx, fz] = flank(s);
          if (wallAt(fx, w.y, fz)) buf.set(fx, w.y, fz, stair(pal.trim.stairs, s === 1 ? turnRight(w.f) : turnLeft(w.f), "top"));
        }
        break;
      }
      case "shutters": {
        for (const s of [1, -1] as const) {
          const [fx, fz] = flank(s), ox = fx + sx, oz = fz + sz;
          if (wallAt(fx, w.y, fz) && !buf.has(ox, w.y, oz) && !B.occ(w.y, ox, oz)) buf.set(ox, w.y, oz, trapdoor(pal.timber.trapdoor, w.f, true), false, true);
        }
        break;
      }
      case "round": {
        for (const [dx, dz] of [[tx, tz], [-tx, -tz]]) if (wallAt(w.x + dx, w.y, w.z + dz)) buf.set(w.x + dx, w.y, w.z + dz, `minecraft:${pal.trim.full}`);
        for (const dy of [1, -1]) if (w.y + dy !== w.p.y0 && wallAt(w.x, w.y + dy, w.z)) buf.set(w.x, w.y + dy, w.z, `minecraft:${pal.trim.full}`);
        break;
      }
      default: break;
    }
    if ((w.style === "small" || w.style === "tall" || w.style === "grid" || w.style === "arched") && rowOf(w) === w.lo) {
      const ox = w.x + sx, oz = w.z + sz;
      if (!buf.has(ox, w.y - 1, oz) && !B.occ(w.y - 1, ox, oz) && wallAt(w.x, w.y - 1, w.z) && hash(pal.noise, w.x, w.z, 5) < 0.7 && !pal.dark) {
        buf.set(ox, w.y - 1, oz, slab(pal.trim.slab, "top"));
      }
    }
  }
}

/** Choose where each volume's door goes and keep windows away from it. */
export function planDoors(B: Build) {
  const g = B.grid;
  for (const p of B.parts) {
    const d = p.v.door;
    if (!d || d.style === "none" || p.v.elevation > 0 && p.i > 0) continue;
    const y = p.y0 + 1, width = d.style === "double" || d.style === "portal" ? 2 : 1;
    const fits = (x: number, z: number, f: Facing) => {
      if (!p.in(0, x, z) || !isRing(B, y, x, z)) return false;
      const [sx, sz] = FACING_STEP[f];
      return !B.occ(y, x + sx, z + sz) && B.occ(y, x - sx, z - sz) && !isRing(B, y, x - sx, z - sz) && wallFacing(B, y, x, z, p.edge(0, x, z)) === f;
    };
    let best: { score: number; x: number; z: number; f: Facing } | undefined;
    for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
      if (!p.in(0, x, z) || !isRing(B, y, x, z)) continue;
      const info = p.edge(0, x, z);
      if (info.side !== d.side) continue;
      const f = wallFacing(B, y, x, z, info);
      if (!fits(x, z, f)) continue;
      const [tx, tz] = tangentStep(f);
      let score = Math.abs(info.u) + (info.corner < 1.6 + width ? 20 : 0);
      if (width === 2 && !fits(x + tx, z + tz, f) && !fits(x - tx, z - tz, f)) score += 30;
      if (!best || score < best.score - 1e-9) best = { score, x, z, f };
    }
    if (!best) continue;
    const { x, z, f } = best, [tx, tz] = tangentStep(f);
    const cells: [number, number][] = [[x, z]];
    let style = d.style as DoorPlan["style"];
    if (width === 2) {
      if (fits(x + tx, z + tz, f)) cells.push([x + tx, z + tz]);
      else if (fits(x - tx, z - tz, f)) cells.unshift([x - tx, z - tz]);
      else style = "single";
    }
    B.doors.push({ p, cells, f, style });
    for (const [cx, cz] of cells) for (const s of [-1, 0, 1]) B.reserved.add(ck(cx + tx * s, cz + tz * s));
  }
}

/** Doors, lintels, door arches, frames and the steps down to the ground. */
export function placeDoors(B: Build) {
  const buf = B.buf;
  for (const dp of B.doors) {
    const pal = B.pals[dp.p.i]!, y0 = dp.p.y0, f = dp.f;
    const [sx, sz] = FACING_STEP[f], [lx, lz] = FACING_STEP[turnRight(f)];
    const ordered = [...dp.cells].sort((a, b) => (b[0] * lx + b[1] * lz) - (a[0] * lx + a[1] * lz));
    const stone = dp.style === "portal" || dp.style === "arched";
    ordered.forEach(([x, z], i) => {
      const [lo, up] = door(pal.timber.door, f, i === 0 ? "left" : "right", false);
      buf.set(x, y0 + 1, z, lo);
      buf.set(x, y0 + 2, z, up);
      buf.set(x, y0 + 3, z, stone ? `minecraft:${pal.trim.full}` : log(pal.timber.stripped, along(f)));
    });
    const first = ordered[0]!, last = ordered[ordered.length - 1]!;
    for (const [[x, z], dir] of [[first, 1], [last, -1]] as const) {
      const fx = x + lx * dir, fz = z + lz * dir;
      if (!buf.solid(fx, y0 + 2, fz)) continue;
      if (dp.style === "arched") buf.set(fx, y0 + 2, fz, stair(pal.trim.stairs, dir === 1 ? turnRight(f) : turnLeft(f), "top"));
      if (dp.style === "portal") for (let y = y0 + 1; y <= y0 + 3; y++) if (buf.solid(fx, y, fz)) buf.set(fx, y, fz, `minecraft:${y === y0 + 3 ? pal.trim.full : pal.trim.full}`);
    }
    placeSteps(B, dp, sx, sz);
  }
}

function placeSteps(B: Build, dp: DoorPlan, sx: number, sz: number) {
  const buf = B.buf, pal = B.pals[dp.p.i]!, pad = dp.p.y0;
  for (const [cx, cz] of dp.cells) {
    for (let k = 1; k <= 6; k++) {
      const x = cx + sx * k, z = cz + sz * k;
      if (B.footprint(x, z) || !B.inGrid(x, z)) break;
      const g = B.ground(x, z), yk = pad - k + 1;
      if (g >= pad) {
        if (k === 1) for (let y = pad + 1; y <= Math.min(g, pad + 3); y++) buf.clear(x, y, z);
        break;
      }
      if (yk <= g) break;
      for (let y = g + 1; y < yk; y++) buf.set(x, y, z, `minecraft:${pal.base.full}`);
      buf.set(x, yk, z, stair(pal.base.stairs, opposite(dp.f)));
    }
  }
}
