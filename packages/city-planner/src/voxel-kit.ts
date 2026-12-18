import type { Position } from "@festas/shared";

/** Shared voxel tooling for the deterministic expert generators (castles, houses). */
export type Props = Record<string, string>;
export interface VoxelCell { name: string; props: Props; group: string; x: number; y: number; z: number }
export interface VoxelBlock { position: Position; state: string }
export const FLOWERS = ["poppy", "dandelion", "cornflower", "oxeye_daisy", "azure_bluet", "allium", "lily_of_the_valley"];
export const DIRS = ["north", "east", "south", "west"] as const;
export type Dir = typeof DIRS[number];
export const STEP: Record<Dir, [number, number]> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
export const cw = (d: Dir, n = 1): Dir => DIRS[(DIRS.indexOf(d) + n) % 4];
export const ccw = (d: Dir) => cw(d, 3);
const axisOf = (d: Dir) => d === "east" || d === "west" ? "x" : "z";

export function hash(seed: number, ...values: number[]) {
  let h = seed ^ 0x9e3779b9;
  for (const v of values) {
    h = Math.imul(h ^ (v | 0), 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 4_294_967_296;
}

export class Grid {
  readonly cells = new Map<string, VoxelCell>();
  group = "main";
  set(x: number, y: number, z: number, name: string, props: Props = {}) {
    const key = `${x},${y},${z}`;
    if (name === "air") this.cells.delete(key);
    else this.cells.set(key, { x, y, z, name, props, group: this.group });
  }
  get(x: number, y: number, z: number) { return this.cells.get(`${x},${y},${z}`); }
  /** Set only where nothing is planned yet. */
  fill(x: number, y: number, z: number, name: string, props: Props = {}) {
    if (!this.get(x, y, z)) this.set(x, y, z, name, props);
  }
  clear(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) {
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) this.set(x, y, z, "air");
  }
}

/**
 * Rotate a grid built facing south, then derive vanilla stair shapes and fence/wall/pane connections
 * so the bridge (which places without physics) gets exactly the states a hand-builder would see.
 */
export function finalize(g: Grid, rotation: 0 | 90 | 180 | 270, width: number, depth: number) {
  const full = { W: width, D: depth };
  const turns = rotation / 90;
  const rot = (x: number, z: number): [number, number] => {
    let [a, b, w, d] = [x, z, full.W, full.D];
    for (let t = 0; t < turns; t++) { [a, b] = [d - 1 - b, a]; [w, d] = [d, w]; }
    return [a, b];
  };
  const out = new Map<string, VoxelCell>();
  for (const cell of g.cells.values()) {
    const [x, z] = rot(cell.x, cell.z);
    const props = { ...cell.props };
    if (props.facing && DIRS.includes(props.facing as Dir)) props.facing = cw(props.facing as Dir, turns);
    if (props.axis && props.axis !== "y" && turns % 2) props.axis = props.axis === "x" ? "z" : "x";
    if (props.rotation) props.rotation = String((Number(props.rotation) + 4 * turns) % 16);
    out.set(`${x},${cell.y},${z}`, { ...cell, x, z, props });
  }
  const at = (x: number, y: number, z: number) => out.get(`${x},${y},${z}`);
  const isStairs = (c?: VoxelCell) => Boolean(c?.name.endsWith("_stairs"));
  const partial = /(_stairs|_slab|_fence|_wall|_pane|iron_bars|lantern|banner|_door|_trapdoor|_leaves|carpet|_gate|anvil|grindstone|stonecutter|candle|flower_pot|potted_\w+|chain|ladder|cauldron)$/;
  const sturdy = (c?: VoxelCell) => Boolean(c) && !partial.test(c!.name) && !FLOWERS.includes(c!.name);
  for (const c of out.values()) {
    if (isStairs(c)) {
      const f = c.props.facing as Dir;
      const [fx, fz] = STEP[f];
      const take = (d: Dir) => {
        const [dx, dz] = STEP[d];
        const o = at(c.x + dx, c.y, c.z + dz);
        return !isStairs(o) || o!.props.facing !== f || o!.props.half !== c.props.half;
      };
      let shape = "straight";
      const front = at(c.x + fx, c.y, c.z + fz);
      const back = at(c.x - fx, c.y, c.z - fz);
      if (isStairs(front) && front!.props.half === c.props.half && axisOf(front!.props.facing as Dir) !== axisOf(f) &&
          take(cw(front!.props.facing as Dir, 2))) {
        shape = front!.props.facing === ccw(f) ? "outer_left" : "outer_right";
      } else if (isStairs(back) && back!.props.half === c.props.half && axisOf(back!.props.facing as Dir) !== axisOf(f) &&
          take(back!.props.facing as Dir)) {
        shape = back!.props.facing === ccw(f) ? "inner_left" : "inner_right";
      }
      c.props.shape = shape;
    }
    const fence = c.name.endsWith("_fence"), wall = c.name.endsWith("_wall");
    const pane = c.name.endsWith("glass_pane") || c.name === "iron_bars";
    if (fence || wall || pane) {
      const links: Record<Dir, boolean> = { north: false, east: false, south: false, west: false };
      for (const d of DIRS) {
        const [dx, dz] = STEP[d];
        const o = at(c.x + dx, c.y, c.z + dz);
        links[d] = Boolean(o) && (sturdy(o) ||
          fence && o!.name.endsWith("_fence") || (wall || pane) && (o!.name.endsWith("_wall") || o!.name.endsWith("glass_pane") || o!.name === "iron_bars"));
      }
      if (wall) {
        const above = at(c.x, c.y + 1, c.z);
        const straight = links.north && links.south && !links.east && !links.west || links.east && links.west && !links.north && !links.south;
        c.props.up = String(!straight || Boolean(above && /lantern|banner|torch/.test(above.name)));
        for (const d of DIRS) c.props[d] = links[d] ? (sturdy(above) ? "tall" : "low") : "none";
      } else for (const d of DIRS) c.props[d] = String(links[d]);
      c.props.waterlogged = "false";
    }
  }
  const state = (c: VoxelCell) => {
    const keys = Object.keys(c.props).sort();
    return `minecraft:${c.name}${keys.length ? `[${keys.map(k => `${k}=${c.props[k]}`).join(",")}]` : ""}`;
  };
  const sorted = [...out.values()].sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
  const blocks = sorted.map(c => ({ position: [c.x, c.y, c.z] as Position, state: state(c) }));
  const phases = (order: readonly string[], max: number) => {
    const result: { name: string; blocks: VoxelBlock[] }[] = [];
    for (const name of order) {
      // Hanging fixtures (chains, hanging lanterns) come last and top-down, so each one has its support already.
      const hanging = (c: VoxelCell) => c.name === "chain" || c.props.hanging === "true";
      const cells = sorted.filter(c => c.group === name);
      const part = [...cells.filter(c => !hanging(c)), ...cells.filter(hanging).reverse()]
        .map(c => ({ position: [c.x, c.y, c.z] as Position, state: state(c) }));
      for (let i = 0; i < part.length; i += max) result.push({ name, blocks: part.slice(i, i + max) });
    }
    return result;
  };
  const dims = turns % 2 ? { width: full.D, depth: full.W } : { width: full.W, depth: full.D };
  return { rot, at, blocks, phases, ...dims, height: blocks.length ? blocks[blocks.length - 1].position[1] + 1 : 0 };
}

/** Smooth seeded value noise in [0,1); `scale` is the feature size in blocks. */
export function noise2(seed: number, x: number, z: number, scale: number) {
  const fx = x / scale, fz = z / scale;
  const x0 = Math.floor(fx), z0 = Math.floor(fz);
  const s = (t: number) => t * t * (3 - 2 * t);
  const u = s(fx - x0), v = s(fz - z0);
  const a = hash(seed, x0, z0), b = hash(seed, x0 + 1, z0), c = hash(seed, x0, z0 + 1), d = hash(seed, x0 + 1, z0 + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

const FACES: [number, number, number][] = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
/**
 * Lowest-first order in which every block touches the ground (y=0) or a block placed before it, so hanging
 * lanterns, canopy undersides and spans anchored on either end stay attached when placed without physics.
 */
export function supportOrder<T extends VoxelBlock>(blocks: readonly T[], placed: Set<string>): T[] {
  const out: T[] = [];
  let pending = [...blocks];
  const take = (b: T) => { out.push(b); placed.add(String(b.position)); };
  while (pending.length) {
    const next: T[] = [];
    for (const b of pending) {
      const [x, y, z] = b.position;
      if (y === 0 || FACES.some(([dx, dy, dz]) => placed.has(`${x + dx},${y + dy},${z + dz}`))) take(b);
      else next.push(b);
    }
    if (next.length === pending.length) { next.forEach(take); break; }
    pending = next;
  }
  return out;
}

/** Phases in group order, each internally support-ordered and split into chunks of at most `max` blocks. */
export function supportedPhases(fin: ReturnType<typeof finalize>, order: readonly string[], max: number) {
  const placed = new Set<string>();
  const result: { name: string; blocks: VoxelBlock[] }[] = [];
  for (const part of fin.phases(order, Number.MAX_SAFE_INTEGER)) {
    const ordered = supportOrder(part.blocks, placed);
    for (let i = 0; i < ordered.length; i += max) result.push({ name: part.name, blocks: ordered.slice(i, i + max) });
  }
  return result;
}

/** Drop cells that are not face-connected to the ground (y=0), e.g. leaf fragments cut off by clipping. */
export function pruneFloating(g: Grid, supported: (c: VoxelCell) => boolean = c => c.y === 0) {
  const reached = new Set<string>();
  const queue: VoxelCell[] = [];
  for (const [key, c] of g.cells) if (supported(c)) { reached.add(key); queue.push(c); }
  while (queue.length) {
    const c = queue.pop()!;
    for (const [dx, dy, dz] of FACES) {
      const key = `${c.x + dx},${c.y + dy},${c.z + dz}`;
      const o = g.cells.get(key);
      if (o && !reached.has(key)) { reached.add(key); queue.push(o); }
    }
  }
  for (const key of [...g.cells.keys()]) if (!reached.has(key)) g.cells.delete(key);
}
