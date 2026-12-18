import { carpet } from "../../materials.js";
import { hash } from "../../rng.js";
import { FACINGS, FACING_STEP, type Facing, opposite, slab, stair, turnLeft } from "../../prims.js";
import type { Build } from "./build.js";
import type { Part } from "./model.js";
import { ck, isRing } from "./walls.js";

type Cell = [number, number];

/** Which furniture a room of this role gets; the first entries matter most. */
const ROOMS: Record<string, string[]> = {
  house: ["table", "shelf", "bench", "plant", "crafting"], cottage: ["table", "bench", "crafting", "plant"], hut: ["table", "crafting"],
  longhouse: ["table", "bench", "table", "bench", "crafting", "hay"], townhouse: ["table", "shelf", "bench", "plant", "crafting"], rowhouse: ["table", "shelf", "bench", "crafting"],
  villa: ["table", "shelf", "bench", "plant", "shelf", "crafting"], manor: ["table", "shelf", "bench", "shelf", "plant", "crafting"],
  farmhouse: ["table", "bench", "crafting", "hay", "plant"], barn: ["hay", "hay", "crate", "crate"], granary: ["crate", "crate", "hay", "crate"],
  stable: ["hay", "hay", "crate"], windmill: ["crate", "crate", "grind"], watermill: ["crate", "grind", "crate"],
  bakery: ["counter", "crate", "crafting", "cauldron", "plant"], smithy: ["anvil", "grind", "cauldron", "smithing", "crate"],
  shop: ["counter", "shelf", "crate", "shelf", "plant"], market_hall: ["counter", "crate", "crate", "counter"],
  inn: ["table", "bench", "counter", "table", "bench", "shelf"], tavern: ["table", "bench", "counter", "table", "bench", "crate"],
  guildhall: ["table", "bench", "shelf", "cartography", "table"], townhall: ["table", "bench", "shelf", "cartography", "shelf"],
  library: ["shelf", "shelf", "shelf", "table", "bench", "lectern"], school: ["shelf", "table", "bench", "table", "bench"],
  chapel: ["pews"], church: ["pews"], cathedral: ["pews"], abbey: ["shelf", "table", "bench", "shelf"], temple_small: ["altar"], shrine: ["altar"],
  pagoda_house: ["table", "plant", "shelf"], watchtower: ["crate", "table"], tower_house: ["table", "shelf", "bench", "crafting"],
  gatehouse_small: ["table", "bench", "crate"], barracks: ["table", "bench", "crate", "bench", "fletching"], warehouse: ["crate", "crate", "crate", "hay"],
  boathouse: ["crate", "crate", "crafting"], lighthouse_hut: ["table", "crate"], fisher_hut: ["table", "crate", "crafting"],
  tent_pavilion: ["table", "plant"], workshop: ["crafting", "stonecutter", "loom", "crate", "grind"], alchemist_tower: ["cauldron", "shelf", "table", "cauldron", "plant", "shelf"],
  observatory: ["table", "cartography", "shelf", "plant"], bathhouse: ["bench", "plant", "cauldron"], theatre_small: ["bench", "bench", "lectern"],
  mine_entrance: ["crate", "grind", "crate"], ruin: ["crate", "table"]
};

/** Stairs between the storeys of every part, with the floor hole above them; ladders where the room is too small. */
function connectStoreys(B: Build, p: Part, used: Set<number>) {
  const buf = B.buf, pal = B.pals[p.i]!;
  for (let k = 0; k + 1 < p.floors; k++) {
    const y0 = p.y0 + k * p.fh, up = y0 + p.fh, fh = p.fh;
    const lower = (x: number, z: number) => p.in(k, x, z) && !isRing(B, y0 + 1, x, z) && !used.has(ck(x, z)) && !B.reserved.has(ck(x, z));
    const upper = (x: number, z: number) => p.in(k + 1, x, z) && !isRing(B, up + 1, x, z) && !used.has(ck(x, z));
    const g = B.grid;
    let best: { score: number; x: number; z: number; f: Facing } | undefined;
    for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
      if (!lower(x, z)) continue;
      for (const f of FACINGS) {
        const [dx, dz] = FACING_STEP[f];
        let ok = true, wall = 0;
        for (let j = 0; j <= fh && ok; j++) {
          const cx = x + dx * j, cz = z + dz * j;
          if (j < fh && !lower(cx, cz)) ok = false;
          if (j >= fh - 2 && j <= fh - 1 && !upper(cx, cz)) ok = false;
          if (j === fh && !upper(cx, cz)) ok = false;
          if (j < fh) for (const s of [-1, 1]) if (B.occ(y0 + 1, cx - dz * s, cz + dx * s) && isRing(B, y0 + 1, cx - dz * s, cz + dx * s)) wall++;
        }
        const landing = x - dx, landingZ = z - dz;
        if (!ok || !lower(landing, landingZ) && !B.occ(y0 + 1, landing, landingZ)) continue;
        const h = hash(pal.noise, x, z, 17);
        const score = -wall * 2 + h * 3 + (B.reserved.has(ck(x - dx * 2, z - dz * 2)) ? 6 : 0);
        if (!best || score < best.score) best = { score, x, z, f };
      }
    }
    if (best) {
      const { x, z, f } = best, [dx, dz] = FACING_STEP[f];
      for (let j = 0; j < fh; j++) {
        const cx = x + dx * j, cz = z + dz * j;
        buf.set(cx, y0 + 1 + j, cz, stair(pal.timber.stairs, f, "bottom"), false, true);
        used.add(ck(cx, cz));
        if (j >= fh - 3) buf.clear(cx, up, cz);
        if (j === fh - 1) buf.set(cx, up, cz, stair(pal.timber.stairs, f, "bottom"), false, true);
      }
      used.add(ck(x - dx, z - dz));
      continue;
    }
    placeLadder(B, p, k, used);
  }
}

function placeLadder(B: Build, p: Part, k: number, used: Set<number>) {
  const buf = B.buf, y0 = p.y0 + k * p.fh, up = y0 + p.fh, g = B.grid;
  let best: { x: number; z: number; f: Facing; score: number } | undefined;
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!p.in(k, x, z) || !p.in(k + 1, x, z) || isRing(B, y0 + 1, x, z) || isRing(B, up + 1, x, z) || used.has(ck(x, z)) || B.reserved.has(ck(x, z))) continue;
    for (const f of FACINGS) {
      const [dx, dz] = FACING_STEP[f], bx = x - dx, bz = z - dz;
      let ok = true;
      for (let y = y0 + 1; y <= up + 1 && ok; y++) if (!buf.solid(bx, y, bz)) ok = false;
      if (!ok) continue;
      const score = hash(B.spec.seed, x, z, 23) + (B.reserved.has(ck(bx, bz)) ? 5 : 0);
      if (!best || score < best.score) best = { x, z, f, score };
    }
  }
  if (!best) return;
  const { x, z, f } = best;
  buf.clear(x, up, z);
  for (let y = y0 + 1; y <= up + 1; y++) buf.set(x, y, z, `minecraft:ladder[facing=${f}]`, false, true);
  used.add(ck(x, z));
}

/** Hanging lanterns under every ceiling, spread so that no room is dark. */
function lights(B: Build, p: Part, used: Set<number>) {
  const buf = B.buf, pal = B.pals[p.i]!, g = B.grid;
  const lamp = pal.lamp === "soul_lantern" ? "soul_lantern" : "lantern";
  for (let k = 0; k < p.floors; k++) {
    const ceil = p.y0 + (k + 1) * p.fh, y0 = p.y0 + k * p.fh;
    const vault = k === p.floors - 1 && p.v.vaulted;
    if (vault) tieBeams(B, p);
    const spots: Cell[] = [];
    for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
      if (!p.in(k, x, z) || isRing(B, y0 + 1, x, z) || used.has(ck(x, z))) continue;
      if (!buf.solid(x, ceil, z)) continue;
      spots.push([x, z]);
    }
    spots.sort((a, b) => hash(pal.noise, a[0], a[1], k + 5) - hash(pal.noise, b[0], b[1], k + 5));
    const chosen: Cell[] = [], spacing = p.fh >= 5 ? 4.2 : 3.6;
    for (const [x, z] of spots) {
      if (chosen.some(c => (c[0] - x) ** 2 + (c[1] - z) ** 2 < spacing * spacing)) continue;
      const deep = [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => !isRing(B, y0 + 1, x + dx!, z + dz!));
      if (!deep && chosen.length > 0 && hash(pal.noise, x, z, 3) < 0.7) continue;
      chosen.push([x, z]);
    }
    for (const [x, z] of chosen) {
      const drop = p.fh >= 6 ? p.fh - 4 : 0;
      for (let d = 0; d < drop; d++) buf.set(x, ceil - 1 - d, z, "minecraft:chain[axis=y]", true, true);
      buf.set(x, ceil - 1 - drop, z, `minecraft:${lamp}[hanging=true]`, true, true);
    }
  }
}

/** Open rafters: tie beams across a vaulted hall, so lanterns have something to hang from. */
function tieBeams(B: Build, p: Part) {
  const buf = B.buf, pal = B.pals[p.i]!, g = B.grid, top = p.top, s = p.v.shape;
  const ridgeX = s.kind === "rect" ? (p.v.roof.ridge === "long" ? s.w >= s.d : s.w < s.d) : true;
  const band = Math.abs(p.cs) + Math.abs(p.sn);
  const across = p.dirToWorld(ridgeX ? [0, 1] : [1, 0]);
  const axis = Math.abs(across[0]) > Math.abs(across[1]) ? "x" : "z";
  for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
    if (!p.in(p.floors - 1, x, z) || isRing(B, top, x, z)) continue;
    const l = p.toLocal(x + 0.5, z + 0.5), rem = (((ridgeX ? l[0] : l[1]) % 4) + 4) % 4;
    if (rem >= 2 - band / 2 - 1e-9 && rem < 2 + band / 2 - 1e-9) buf.set(x, top, z, `minecraft:${pal.timber.log}[axis=${axis}]`, true, true);
  }
}

const wallDir = (B: Build, y: number, x: number, z: number): Facing | undefined => {
  for (const f of FACINGS) {
    const nx = x + FACING_STEP[f][0], nz = z + FACING_STEP[f][1];
    if (B.occ(y, nx, nz) && isRing(B, y, nx, nz)) return f;
  }
  return undefined;
};

/** Block-only furniture along the walls and a runner rug from the door. */
function furnish(B: Build, p: Part, used: Set<number>) {
  const buf = B.buf, pal = B.pals[p.i]!, g = B.grid, rng = B.rng(`room${p.i}`);
  const kinds: string[] = (ROOMS[B.spec.role] ?? ROOMS.house!).filter(kd => kd !== "pews");
  if (kinds.length === 0) kinds.push("bench", "plant");
  for (let k = 0; k < p.floors; k++) {
    const y = p.y0 + k * p.fh + 1;
    const cells: { x: number; z: number; wall: Facing }[] = [];
    for (let z = g.z0; z < g.z0 + g.d; z++) for (let x = g.x0; x < g.x0 + g.w; x++) {
      if (!p.in(k, x, z) || isRing(B, y, x, z) || used.has(ck(x, z)) || B.reserved.has(ck(x, z)) || !buf.solid(x, y - 1, z) || buf.has(x, y, z)) continue;
      const wall = wallDir(B, y, x, z);
      if (!wall) continue;
      const nearDoor = FACINGS.some(f => B.reserved.has(ck(x + FACING_STEP[f][0], z + FACING_STEP[f][1])));
      if (nearDoor) continue;
      cells.push({ x, z, wall });
    }
    cells.sort((a, b) => hash(pal.noise, a.x, a.z, 40 + k) - hash(pal.noise, b.x, b.z, 40 + k));
    const list = k === 0 ? kinds : ["table", "shelf", "plant", "bench", "crate"].slice(0, 4);
    const taken: Cell[] = [];
    const free = (x: number, z: number) => !taken.some(t => Math.abs(t[0] - x) + Math.abs(t[1] - z) <= 1) && !used.has(ck(x, z));
    let n = 0;
    const budget = Math.min(cells.length, 3 + Math.floor(cells.length / 4));
    for (const c of cells) {
      if (n >= budget) break;
      if (!free(c.x, c.z)) continue;
      const kind = list[n % list.length]!;
      if (placeFurniture(B, p, kind, c.x, y, c.z, c.wall, rng.next())) { taken.push([c.x, c.z]); n++; }
    }
    if (k === 0 && B.doors.length > 0 && B.spec.role !== "barn" && B.spec.role !== "warehouse" && B.pals[p.i]) runner(B, p, y, taken);
  }
}

function placeFurniture(B: Build, p: Part, kind: string, x: number, y: number, z: number, wall: Facing, r: number): boolean {
  const buf = B.buf, pal = B.pals[p.i]!, into = opposite(wall), put = (yy: number, s: string) => buf.set(x, yy, z, s, true, true);
  const tint = pal.tint;
  switch (kind) {
    case "table": put(y, slab(pal.timber.slab, "bottom")); if (r < 0.6) put(y + 1, "minecraft:candle[candles=1,lit=true]"); return true;
    case "counter": put(y, `minecraft:${pal.timber.planks}`); if (r < 0.5) put(y + 1, slab(pal.timber.slab, "bottom")); return true;
    case "bench": put(y, stair(pal.timber.stairs, wall, "bottom")); return true;
    case "shelf": put(y, "minecraft:bookshelf"); if (r < 0.7) put(y + 1, "minecraft:bookshelf"); return true;
    case "crate": put(y, `minecraft:${pal.timber.planks}`); if (r < 0.5) put(y + 1, r < 0.25 ? "minecraft:hay_block[axis=y]" : "minecraft:pumpkin"); return true;
    case "hay": put(y, "minecraft:hay_block[axis=y]"); if (r < 0.4) put(y + 1, "minecraft:hay_block[axis=y]"); return true;
    case "plant": put(y, `minecraft:${["potted_azure_bluet", "potted_cornflower", "potted_fern", "potted_oxeye_daisy", "potted_red_tulip"][Math.floor(r * 5)]}`); return true;
    case "crafting": put(y, "minecraft:crafting_table"); return true;
    case "anvil": put(y, `minecraft:anvil[facing=${turnLeft(into)}]`); return true;
    case "grind": put(y, `minecraft:grindstone[face=floor,facing=${into}]`); return true;
    case "cauldron": put(y, "minecraft:cauldron"); return true;
    case "stonecutter": put(y, `minecraft:stonecutter[facing=${into}]`); return true;
    case "loom": put(y, `minecraft:loom[facing=${into}]`); return true;
    case "smithing": put(y, "minecraft:smithing_table"); return true;
    case "fletching": put(y, "minecraft:fletching_table"); return true;
    case "cartography": put(y, "minecraft:cartography_table"); return true;
    case "lectern": put(y, stair(pal.timber.stairs, wall, "top")); return true;
    case "altar": put(y, `minecraft:${pal.trim.full}`); put(y + 1, "minecraft:candle[candles=3,lit=true]"); return true;
    default: put(y, `minecraft:${carpet(tint)}`); return true;
  }
}

/** A rug from each door into the room. */
function runner(B: Build, p: Part, y: number, taken: Cell[]) {
  const buf = B.buf, pal = B.pals[p.i]!;
  for (const d of B.doors) {
    if (d.p !== p) continue;
    const [dx, dz] = FACING_STEP[opposite(d.f)];
    for (const [cx, cz] of d.cells) {
      for (let j = 1; j <= 4; j++) {
        const x = cx + dx * j, z = cz + dz * j;
        if (!p.in(0, x, z) || isRing(B, y, x, z) || buf.has(x, y, z) || taken.some(t => t[0] === x && t[1] === z) || !buf.solid(x, y - 1, z)) break;
        buf.set(x, y, z, `minecraft:${carpet(pal.tint)}`, true, true);
      }
    }
  }
}

export function buildInterior(B: Build) {
  const used = new Set<number>();
  for (const p of B.parts) if (p.v.elevation === 0 || p.floors > 1) connectStoreys(B, p, used);
  for (const p of B.parts) lights(B, p, used);
  for (const p of B.parts) furnish(B, p, used);
}
