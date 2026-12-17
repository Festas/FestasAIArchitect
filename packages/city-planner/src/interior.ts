import { cw, DIRS, Grid, hash, STEP, type Dir, type Props } from "./voxel-kit.js";

/**
 * Deterministic interior furnishing shared by the house and castle generators. Furniture is "hand-built" from
 * plain blocks only: no beds, chests, barrels, signs, furnaces or other containers / block entities (wall banners
 * excepted, the castle already uses them). Every piece rests on the floor, on a piece below it, hangs from a ceiling
 * or chain, or is attached to a wall, and nothing is placed in front of a window, in a walkway or a ladder shaft.
 */
export type Wood = "dark_oak" | "spruce" | "oak";
export const WOODS: readonly Wood[] = ["dark_oak", "spruce", "oak"];
const CARPETS = ["red_carpet", "brown_carpet", "green_carpet", "white_carpet"] as const;
const POTS = ["potted_fern", "potted_red_tulip", "potted_cornflower", "potted_azure_bluet", "potted_oxeye_daisy"] as const;
const STATIONS = ["crafting_table", "smithing_table", "anvil", "grindstone", "stonecutter", "loom", "fletching_table",
  "cartography_table"] as const;
const BANNERS = ["red_wall_banner", "white_wall_banner"] as const;

/** Every base material (namespaced) the interior furnisher may emit; the bridge allowlist must contain them all. */
export const INTERIOR_MATERIALS: string[] = [...new Set([
  ...WOODS.flatMap(w => [`${w}_stairs`, `${w}_slab`, `${w}_fence`, `${w}_trapdoor`, `stripped_${w}_log`]),
  ...CARPETS, ...POTS, ...STATIONS, ...BANNERS,
  "bookshelf", "white_wool", "red_wool", "hay_block", "lantern", "chain", "ladder", "flower_pot", "candle", "cauldron",
  "smooth_stone", "iron_bars"
])].map(n => `minecraft:${n}`).sort();

/** Support rule for furnishings: hanging fixtures need a block above, wall-mounted ones the wall behind, all else a block below. */
export function supported(b: { position: readonly number[]; state: string }, planned: { has(key: string): boolean }) {
  const [x, y, z] = b.position;
  const has = (dx: number, dy: number, dz: number) => planned.has(String([x + dx, y + dy, z + dz]));
  const facing = /facing=(north|east|south|west)/.exec(b.state)?.[1] as Dir | undefined;
  if (/minecraft:chain\[|hanging=true/.test(b.state)) return has(0, 1, 0);
  if (facing && (/ladder|_wall_banner/.test(b.state) || /_trapdoor\[.*open=true/.test(b.state))) {
    const [dx, dz] = STEP[facing];
    return has(-dx, 0, -dz);
  }
  return has(0, -1, 0);
}

export interface Room {
  /** Inclusive interior bounds (inside the walls). */
  x0: number; x1: number; z0: number; z1: number;
  /** y of the solid floor; furniture starts at floor + 1. */
  floor: number;
  /** y of the solid ceiling (undefined: open to the roof). */
  ceiling?: number;
}
type Cell = [number, number, number, string, Props?];
const opposite = (d: Dir) => cw(d, 2);
const stairs = (facing: Dir, half: "bottom" | "top" = "bottom"): Props =>
  ({ facing, half, shape: "straight", waterlogged: "false" });
const slabTop: Props = { type: "top", waterlogged: "false" };
/** Open trapdoor; its panel lies on the side opposite `facing`. */
const trapdoor = (facing: Dir, half: "bottom" | "top"): Props =>
  ({ facing, half, open: "true", powered: "false", waterlogged: "false" });
const lantern = (hanging: boolean): Props => ({ hanging: String(hanging), waterlogged: "false" });
const candle = (n: number): Props => ({ candles: String(n), lit: "false", waterlogged: "false" });

/** Placement guard for one room: bounds, occupied cells, walkways, ladder shafts and windows. */
export class Furnisher {
  private readonly hard = new Set<string>();
  private readonly soft = new Set<string>();
  readonly y: number;
  readonly top: number;
  constructor(readonly g: Grid, readonly room: Room, readonly seed: number, readonly wood: Wood) {
    this.y = room.floor + 1;
    this.top = (room.ceiling ?? room.floor + 5) - 1;
  }
  rnd(salt: number, ...values: number[]) { return hash(this.seed + salt, this.room.floor, ...values); }
  pick<T>(list: readonly T[], salt: number, ...values: number[]): T { return list[Math.floor(this.rnd(salt, ...values) * list.length)]; }
  /** Keep a column clear: `hard` forbids everything, otherwise only carpets may lie there. */
  reserve(x: number, z: number, hard = false) { (hard ? this.hard : this.soft).add(`${x},${z}`); }
  inside(x: number, z: number) { return x >= this.room.x0 && x <= this.room.x1 && z >= this.room.z0 && z <= this.room.z1; }
  windowAt(x: number, y: number, z: number) {
    return DIRS.some(d => /glass_pane$/.test(this.g.get(x + STEP[d][0], y, z + STEP[d][1])?.name ?? ""));
  }
  free(x: number, y: number, z: number, name = "") {
    const key = `${x},${z}`;
    return this.inside(x, z) && y >= this.y && y <= this.top && !this.g.get(x, y, z) && !this.hard.has(key) &&
      (!this.soft.has(key) || name.endsWith("_carpet")) && (name.endsWith("_carpet") || !this.windowAt(x, y, z));
  }
  /** Place all cells or none. */
  place(cells: Cell[]) {
    const seen = new Set<string>();
    for (const [x, y, z, name] of cells) {
      const key = `${x},${y},${z}`;
      if (seen.has(key) || !this.free(x, y, z, name)) return false;
      seen.add(key);
    }
    for (const [x, y, z, name, props] of cells) this.g.set(x, y, z, name, props ?? {});
    return true;
  }
  one(x: number, y: number, z: number, name: string, props: Props = {}) { return this.place([[x, y, z, name, props]]); }
  /** Something small on a table or counter top (candle, pot, standing lantern). */
  ornament(x: number, z: number, salt: number) {
    const below = this.g.get(x, this.y, z);
    if (!below || !(below.props.type === "top" || below.props.half === "top")) return false;
    const r = this.rnd(salt, x, z);
    if (r < 0.45) return this.one(x, this.y + 1, z, "candle", candle(1 + Math.floor(this.rnd(salt + 1, x, z) * 3)));
    if (r < 0.75) return this.one(x, this.y + 1, z, this.pick(POTS, salt + 2, x, z));
    return this.one(x, this.y + 1, z, "lantern", lantern(false));
  }
  /** Lantern hanging directly from the ceiling, or on a chain when the ceiling is two blocks above. */
  hangingLight(x: number, z: number) {
    const c = this.room.ceiling;
    if (c === undefined || !this.g.get(x, c, z) || this.g.get(x, c, z)!.name === "ladder") return false;
    if (c - this.y >= 4) return this.place([[x, c - 1, z, "chain", { axis: "y", waterlogged: "false" }],
      [x, c - 2, z, "lantern", lantern(true)]]);
    return this.one(x, c - 1, z, "lantern", lantern(true));
  }
}

/** One quarter of a room: `xs` from the side wall inward, `zs` from the end wall inward. */
export interface Quad { xs: number[]; zs: number[]; side: Dir; end: Dir }

/** Split a room around a central walkway column `aisle` into back/front x left/right quarters. */
export function quads(room: Room, aisle: number): Quad[] {
  const zm = Math.floor((room.z0 + room.z1) / 2);
  const range = (a: number, b: number) => a <= b ? [...Array(b - a + 1).keys()].map(i => a + i) : [...Array(a - b + 1).keys()].map(i => a - i);
  const left = range(room.x0, aisle - 1), right = range(room.x1, aisle + 1);
  const back = range(room.z0, zm), front = range(room.z1, zm + 1);
  return [
    { xs: left, zs: back, side: "west", end: "north" }, { xs: right, zs: back, side: "east", end: "north" },
    { xs: left, zs: front, side: "west", end: "south" }, { xs: right, zs: front, side: "east", end: "south" }
  ].filter(q => q.xs.length && q.zs.length) as Quad[];
}

/**
 * A ladder shaft against a side wall through all given floors (bottom first). The ladder fills the floor cell of every
 * upper storey; the shaft and the cell in front of it stay clear on every floor. Returns false if no window-free spot.
 */
export function ladderShaft(g: Grid, rooms: Room[], x: number, wall: Dir, zs: number[], keep: Furnisher[]) {
  if (rooms.length < 2) return false;
  const facing = opposite(wall);
  const [fx] = STEP[facing];
  const bottom = rooms[0].floor + 1, topFloor = rooms[rooms.length - 1].floor;
  const glass = (y: number, z: number) => DIRS.some(d => /glass_pane$/.test(g.get(x + STEP[d][0], y, z + STEP[d][1])?.name ?? ""));
  const backed = (y: number, z: number) => {
    const c = g.get(x - fx, y, z);
    return Boolean(c) && !/(glass_pane|_door|_trapdoor|ladder)$/.test(c!.name);
  };
  for (const z of zs) {
    let ok = true;
    for (let y = bottom; y <= topFloor && ok; y++) {
      const floorCell = rooms.some(r => r.floor === y);
      const c = g.get(x, y, z);
      if (glass(y, z) || !backed(y, z) || (floorCell ? !c || c.name.endsWith("_log") : Boolean(c))) ok = false;
    }
    if (!ok || !rooms.every(r => !g.get(x + fx, r.floor + 1, z) && !g.get(x + fx, r.floor + 2, z))) continue;
    for (let y = bottom; y <= topFloor; y++) g.set(x, y, z, "ladder", { facing, waterlogged: "false" });
    for (const f of keep) { f.reserve(x, z, true); f.reserve(x + fx, z, true); }
    return true;
  }
  return false;
}

// ---- Pieces -------------------------------------------------------------------------------------------------

const inward = (q: Quad) => opposite(q.side);
const forward = (q: Quad) => opposite(q.end);

/** Small round table (fence post with a carpet cloth) or a slab table, with stair chairs facing it. */
export function diningTable(f: Furnisher, q: Quad, salt: number) {
  const w = f.wood;
  const cols = q.xs.length, rows = q.zs.length;
  const long = cols >= 3 && rows >= 3 && f.rnd(salt, 1) < 0.6;
  const i = Math.min(cols - 1, Math.max(cols >= 3 ? 1 : 0, Math.floor(cols / 2)));
  const j = Math.min(rows - 1, Math.max(rows >= 3 ? 1 : 0, Math.floor(rows / 2)));
  const table: [number, number][] = long && rows >= 4 ? [[q.xs[i], q.zs[j]], [q.xs[i], q.zs[j + 1]]] : [[q.xs[i], q.zs[j]]];
  const cells: Cell[] = table.length > 1 || f.rnd(salt, 2) < 0.4
    ? table.map(([x, z]) => [x, f.y, z, `${w}_slab`, slabTop])
    : table.flatMap(([x, z]) => [[x, f.y, z, `${w}_fence`], [x, f.y + 1, z, f.pick(["white_carpet", "red_carpet", "green_carpet"], salt + 4)]] as Cell[]);
  if (!f.place(cells)) return false;
  for (const [x, z] of table) {
    for (const d of DIRS) {
      const [dx, dz] = STEP[d];
      if (table.some(([tx, tz]) => tx === x + dx && tz === z + dz)) continue;
      f.one(x + dx, f.y, z + dz, `${w}_stairs`, stairs(d));
    }
    f.ornament(x, z, salt + 3);
  }
  return true;
}

/** Kitchen corner: a smooth-stone stove, a cauldron, counters of upside-down stairs with pots, cupboards above. */
export function kitchen(f: Furnisher, q: Quad, salt: number) {
  const w = f.wood;
  const z = q.zs[0];
  let placed = 0;
  q.xs.forEach((x, i) => {
    const name = i === 0 ? "smooth_stone" : i === 1 ? "cauldron" : `${w}_stairs`;
    if (!f.one(x, f.y, z, name, name.endsWith("_stairs") ? stairs(q.end, "top") : {})) return;
    placed++;
    if (i >= 2 && f.rnd(salt, x) < 0.6) f.ornament(x, z, salt + 1);
    if (i !== 1) f.one(x, f.y + 2, z, `${w}_trapdoor`, trapdoor(forward(q), "top"));
  });
  for (const z2 of q.zs.slice(1, 3)) {
    if (!f.one(q.xs[0], f.y, z2, `${w}_stairs`, stairs(q.side, "top"))) continue;
    placed++;
    if (f.rnd(salt + 2, z2) < 0.5) f.ornament(q.xs[0], z2, salt + 3);
  }
  // An iron grate above the stove reads like a range hood.
  if (placed) f.one(q.xs[0], f.y + 1, q.zs[0], "iron_bars");
  return placed > 0;
}

/** A bed without the bed block: wool pillow, slab + carpet blanket, trapdoor headboard, nightstand. */
export function bedroom(f: Furnisher, q: Quad, salt: number, beds = 1) {
  const w = f.wood;
  if (q.zs.length < 2) return false;
  const blanket = f.pick(["red_carpet", "green_carpet", "brown_carpet"] as const, salt, q.xs[0], q.zs[0]);
  let made = 0;
  for (const i of [0, 2, 1, 3]) {
    if (made >= beds || i >= q.xs.length) continue;
    const x = q.xs[i];
    const [head, foot] = [q.zs[0], q.zs[1]];
    if (!f.place([[x, f.y, head, "white_wool"], [x, f.y, foot, `${w}_slab`, slabTop], [x, f.y + 1, foot, blanket]])) continue;
    made++;
    f.one(x, f.y + 1, head, `${w}_trapdoor`, trapdoor(forward(q), "bottom"));
    for (const s of [1, -1]) {
      const n = q.xs[i + s];
      if (n !== undefined && f.one(n, f.y, head, `${w}_slab`, slabTop)) { f.ornament(n, head, salt + 1); break; }
    }
    const [fx, fz] = STEP[forward(q)];
    f.one(x + fx, f.y, foot + fz, blanket === "brown_carpet" ? "white_carpet" : "brown_carpet");
  }
  return made > 0;
}

/** Bookshelf wall (2-3 high) along the side wall, and a reading table with a chair and light. */
export function library(f: Furnisher, q: Quad, salt: number) {
  let shelves = 0;
  const x = q.xs[0];
  for (const z of q.zs) for (let y = f.y; y <= Math.min(f.top, f.y + 2); y++) {
    if (y > f.y && !f.g.get(x, y - 1, z)) break;
    if (f.one(x, y, z, "bookshelf")) shelves++;
  }
  for (const x2 of q.xs.slice(1, 3)) if (f.one(x2, f.y, q.zs[0], "bookshelf")) shelves++;
  if (q.xs.length >= 3 && q.zs.length >= 2) {
    const tx = q.xs[2] ?? q.xs[1], tz = q.zs[Math.min(q.zs.length - 1, 1)];
    if (f.one(tx, f.y, tz, `${f.wood}_slab`, slabTop)) {
      f.ornament(tx, tz, salt);
      const [dx, dz] = STEP[forward(q)];
      f.one(tx + dx, f.y, tz + dz, `${f.wood}_stairs`, stairs(forward(q)));
    }
  }
  return shelves > 0;
}

/** Sitting corner: rug, armchair, potted plants, a lamp post. */
export function living(f: Furnisher, q: Quad, salt: number) {
  const w = f.wood;
  const rug = f.pick(CARPETS, salt, q.xs[0], q.zs[0]);
  const edge = rug === "white_carpet" ? "brown_carpet" : "white_carpet";
  let placed = 0;
  q.xs.slice(1, 4).forEach((x, i, a) => q.zs.slice(1, 4).forEach((z, j, b) => {
    const border = i === 0 || j === 0 || i === a.length - 1 || j === b.length - 1;
    if (f.one(x, f.y, z, a.length > 2 && b.length > 2 && border ? edge : rug)) placed++;
  }));
  if (f.one(q.xs[0], f.y, q.zs[0], `${w}_fence`)) f.one(q.xs[0], f.y + 1, q.zs[0], "lantern", lantern(false));
  if (q.zs[1] !== undefined) f.one(q.xs[0], f.y, q.zs[1], `${w}_stairs`, stairs(q.side));
  if (q.xs[1] !== undefined) f.one(q.xs[1], f.y, q.zs[0], f.pick(POTS, salt + 1, q.xs[1]));
  if (q.zs[2] !== undefined && f.one(q.xs[0], f.y, q.zs[2], "bookshelf")) placed++;
  return placed > 0;
}

/** Workshop: craft stations along the walls, a slab workbench and hay bales in the corner. */
export function workshop(f: Furnisher, q: Quad, salt: number) {
  const order = [...STATIONS].sort((a, b) => f.rnd(salt, STATIONS.indexOf(a)) - f.rnd(salt, STATIONS.indexOf(b)));
  const spots: [number, number, Dir][] = [
    ...q.zs.slice(1).map(z => [q.xs[0], z, inward(q)] as [number, number, Dir]),
    ...q.xs.slice(1).map(x => [x, q.zs[0], forward(q)] as [number, number, Dir])
  ];
  let k = 0;
  for (const [x, z, facing] of spots) {
    const name = order[k % order.length];
    const props: Props = name === "anvil" || name === "stonecutter" || name === "loom" ? { facing: cw(facing) }
      : name === "grindstone" ? { face: "floor", facing: cw(facing) } : {};
    if (f.rnd(salt + 1, x, z) < 0.25 ? f.one(x, f.y, z, `${f.wood}_slab`, slabTop) && (f.ornament(x, z, salt + 2), true)
      : f.one(x, f.y, z, name, props)) k++;
  }
  if (f.one(q.xs[0], f.y, q.zs[0], "hay_block", { axis: "y" })) f.one(q.xs[0], f.y + 1, q.zs[0], "hay_block", { axis: "y" });
  return k > 0;
}

/** Storage: stacked hay and wool bales and log piles, never containers. */
export function storage(f: Furnisher, q: Quad, salt: number) {
  let placed = 0;
  const bale = (x: number, z: number, h: number) => {
    const r = f.rnd(salt, x, z);
    const [name, props]: [string, Props] = r < 0.45 ? ["hay_block", { axis: "y" }] : r < 0.7 ? [f.pick(["white_wool", "red_wool"] as const, salt + 1, x, z), {}]
      : [`stripped_${f.wood}_log`, { axis: q.side === "west" || q.side === "east" ? "z" : "x" }];
    for (let y = f.y; y < f.y + h; y++) if (f.one(x, y, z, name, props)) placed++; else break;
  };
  q.zs.forEach((z, j) => bale(q.xs[0], z, j % 2 ? 1 : 2));
  q.xs.slice(1).forEach((x, i) => bale(x, q.zs[0], i % 2 ? 2 : 1));
  if (q.xs[1] !== undefined && q.zs[1] !== undefined) f.one(q.xs[1], f.y, q.zs[1], "crafting_table");
  return placed > 0;
}

/** Long tavern table of top slabs along z with stair benches on both sides. */
export function longTable(f: Furnisher, q: Quad, salt: number) {
  const w = f.wood;
  const i = q.xs.length >= 3 ? 1 : 0;
  const x = q.xs[i];
  const zs = q.zs.slice(q.zs.length >= 4 ? 1 : 0);
  if (!f.place(zs.map(z => [x, f.y, z, `${w}_slab`, slabTop] as Cell))) return false;
  const [ix] = STEP[inward(q)];
  zs.forEach((z, j) => {
    for (const s of [1, -1]) f.one(x + ix * s, f.y, z, `${w}_stairs`, stairs(s > 0 ? inward(q) : q.side));
    if (j % 2 === 0) f.ornament(x, z, salt + j);
  });
  return true;
}

/** Bar: counter of top stairs one row out from the end wall, a cauldron and shelves behind it. */
export function bar(f: Furnisher, q: Quad, salt: number) {
  const w = f.wood;
  if (q.zs.length < 3) return longTable(f, q, salt);
  const z = q.zs[1];
  let placed = 0;
  q.xs.forEach((x, i) => {
    if (i === 0) return;
    if (f.one(x, f.y, z, `${w}_stairs`, stairs(forward(q), "top"))) {
      placed++;
      if (f.rnd(salt, x) < 0.5) f.ornament(x, z, salt + 1);
    }
  });
  q.xs.forEach((x, i) => {
    const name = i === 1 ? "cauldron" : i === 0 ? "bookshelf" : `${w}_slab`;
    if (f.one(x, f.y, q.zs[0], name, name.endsWith("_slab") ? slabTop : {}) && name.endsWith("_slab")) f.ornament(x, q.zs[0], salt + 2);
  });
  // Fence-post bar stools in front of the counter.
  const [, dz] = STEP[forward(q)];
  q.xs.slice(1).forEach((x, i) => { if (i % 2 === 0) f.one(x, f.y, z + dz, `${w}_fence`); });
  return placed > 0;
}

/** Armory: anvils, grindstone and smithing table, iron-bar weapon racks on the wall. */
export function armory(f: Furnisher, q: Quad) {
  let placed = 0;
  q.zs.forEach((z, j) => {
    const name = ["anvil", "grindstone", "smithing_table", "anvil"][j % 4];
    const props: Props = name === "anvil" ? { facing: q.end } : name === "grindstone" ? { face: "floor", facing: q.end } : {};
    if (f.one(q.xs[0], f.y, z, name, props)) placed++;
  });
  q.xs.slice(1).forEach(x => {
    if (f.one(x, f.y, q.zs[0], "iron_bars")) { placed++; f.one(x, f.y + 1, q.zs[0], "iron_bars"); }
  });
  if (q.xs[2] !== undefined && q.zs[2] !== undefined) f.one(q.xs[2], f.y, q.zs[2], "anvil", { facing: q.side });
  return placed > 0;
}

export type RoomKind = "kitchen" | "dining" | "bedroom" | "library" | "living" | "workshop" | "storage" | "tavern" | "bar" | "armory";
const PIECES: Record<RoomKind, (f: Furnisher, q: Quad, salt: number) => boolean> = {
  kitchen, dining: diningTable, bedroom: (f, q, s) => bedroom(f, q, s, q.xs.length >= 4 ? 2 : 1), library, living, workshop,
  storage, tavern: longTable, bar, armory
};

/** Furnish each quarter; a quarter that does not fit its program falls back to a sitting corner. */
export function furnish(f: Furnisher, plan: [Quad, RoomKind][], salt: number) {
  plan.forEach(([q, kind], i) => { if (!PIECES[kind](f, q, salt + 17 * i)) living(f, q, salt + 17 * i + 5); });
}

/** A carpet runner along the walkway column. */
export function runner(f: Furnisher, x: number, color: string) {
  for (let z = f.room.z0; z <= f.room.z1; z++) f.one(x, f.y, z, color);
}

/** Wall banners at head height between the windows of a side wall, facing into the room. */
export function wallBanners(f: Furnisher, x: number, facing: Dir, color: "red" | "white", every = 3) {
  for (let z = f.room.z0 + 1; z < f.room.z1; z += every) f.one(x, f.y + 2, z, `${color}_wall_banner`, { facing });
}
