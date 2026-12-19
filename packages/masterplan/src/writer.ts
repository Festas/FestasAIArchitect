import type { Bounds } from "./geo.js";

export type Layer = "terraform" | "fabric" | "structure" | "detail";
export const LAYERS: readonly Layer[] = ["terraform", "fabric", "structure", "detail"];
export const AIR = "minecraft:air";

export interface Op { x: number; y: number; z: number; state: string; layer: Layer }

/**
 * Sparse block buffer for one compile window. Writes outside the window are ignored, so every element can be
 * rasterized in full for any tile and tiles still agree on their seams. A later write replaces an earlier one
 * unless `keep` is set.
 */
export class VoxelWriter {
  private readonly cells = new Map<number, number>();
  private readonly states: string[] = [];
  private readonly stateIds = new Map<string, number>();
  layer: Layer = "structure";
  readonly width: number;
  readonly depth: number;

  constructor(readonly window: Bounds, readonly minY = -64, readonly maxY = 319) {
    this.width = window.maxX - window.minX + 1;
    this.depth = window.maxZ - window.minZ + 1;
    if (!(this.width > 0 && this.depth > 0 && this.width * this.depth <= 1_000_000)) throw new RangeError("Compile window is invalid");
  }

  inWindow(x: number, z: number) { return x >= this.window.minX && x <= this.window.maxX && z >= this.window.minZ && z <= this.window.maxZ; }
  private key(x: number, y: number, z: number) { return ((x - this.window.minX) * this.depth + (z - this.window.minZ)) * 512 + (y - this.minY); }
  private id(state: string) {
    let id = this.stateIds.get(state);
    if (id === undefined) { id = this.states.push(state) - 1; this.stateIds.set(state, id); }
    return id;
  }
  /** Full state string with the `minecraft:` prefix added when missing. */
  static state(name: string) { return name.includes(":") ? name : `minecraft:${name}`; }

  set(x: number, y: number, z: number, state: string, keep = false): boolean {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (!this.inWindow(x, z) || y < this.minY || y > this.maxY) return false;
    const k = this.key(x, y, z);
    if (keep && this.cells.has(k)) return false;
    this.cells.set(k, this.id(VoxelWriter.state(state)) * 4 + LAYERS.indexOf(this.layer));
    return true;
  }
  carve(x: number, y: number, z: number) { return this.set(x, y, z, AIR); }
  get(x: number, y: number, z: number): string | undefined {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z);
    if (!this.inWindow(x, z) || y < this.minY || y > this.maxY) return undefined;
    const v = this.cells.get(this.key(x, y, z));
    return v === undefined ? undefined : this.states[Math.floor(v / 4)];
  }
  has(x: number, y: number, z: number) { const s = this.get(x, y, z); return s !== undefined && s !== AIR; }
  delete(x: number, y: number, z: number) { if (this.inWindow(Math.floor(x), Math.floor(z))) this.cells.delete(this.key(Math.floor(x), Math.floor(y), Math.floor(z))); }
  get size() { return this.cells.size; }

  /** All writes, in layer order and bottom-up inside a layer. */
  ops(): Op[] {
    const out: Op[] = [];
    for (const [k, v] of this.cells) {
      const y = (k % 512) + this.minY, column = Math.floor(k / 512);
      out.push({ x: Math.floor(column / this.depth) + this.window.minX, y, z: column % this.depth + this.window.minZ,
        state: this.states[Math.floor(v / 4)]!, layer: LAYERS[v % 4]! });
    }
    return out.sort((a, b) => LAYERS.indexOf(a.layer) - LAYERS.indexOf(b.layer) || a.y - b.y || a.x - b.x || a.z - b.z);
  }

  /**
   * Make the buffer something the game keeps: Paper refuses a dirt path or farmland under a solid block and a candle, torch
   * or lantern on a bottom slab. Paths and farmland under such a block become dirt, the slab under a standing light turns
   * into a top slab. Only vertical neighbours are looked at, so the result does not depend on the compile window.
   */
  settle(): number {
    const NOT_SOLID = /(^|_)(short_grass|tall_grass|fern|large_fern|dead_bush|vine|snow|carpet|torch|candle|lantern|button|pressure_plate|sign|banner|flower_pot|sapling|petals|wheat|carrots|potatoes|beetroots|sweet_berry_bush|lily_pad|rail|ladder|string|lever|cobweb|mushroom|sunflower|lilac|rose_bush|peony|poppy|dandelion|cornflower|oxeye_daisy|azure_bluet|allium|lily_of_the_valley|orchid|tulip|torchflower|leaf_litter|wildflowers|bush|firefly_bush|gate|chain|end_rod)$/;
    const bare = (state: string) => state.replace(/^minecraft:/, "").replace(/\[.*$/, "");
    const replace = (x: number, y: number, z: number, state: string) => {
      const k = this.key(x, y, z), v = this.cells.get(k);
      if (v !== undefined) this.cells.set(k, this.id(state) * 4 + v % 4);
    };
    let changed = 0;
    for (const op of this.ops()) {
      const name = bare(op.state);
      if (name === "dirt_path" || name === "farmland") {
        const above = this.get(op.x, op.y + 1, op.z);
        if (above && above !== AIR && !NOT_SOLID.test(bare(above))) { replace(op.x, op.y, op.z, "minecraft:dirt"); changed++; }
      } else if (/(^|_)candle$|^(soul_)?lantern$|^(soul_|redstone_)?torch$/.test(name) && !/hanging=true/.test(op.state)) {
        const below = this.get(op.x, op.y - 1, op.z);
        if (below && bare(below).endsWith("_slab") && /type=bottom/.test(below)) {
          replace(op.x, op.y - 1, op.z, below.replace("type=bottom", "type=top")); changed++;
        }
      }
    }
    return changed;
  }

  /** Derive vanilla stair shapes and fence/wall/pane connections from the neighbours inside this buffer. */
  connect(): void {
    const parse = (state: string) => {
      const [name, raw] = state.split("[");
      const props: Record<string, string> = {};
      for (const pair of raw?.slice(0, -1).split(",") ?? []) { const [a, b] = pair.split("="); if (a && b !== undefined) props[a] = b; }
      return { name: name!.replace(/^minecraft:/, ""), props };
    };
    const format = (name: string, props: Record<string, string>) => {
      const keys = Object.keys(props).sort();
      return `minecraft:${name}${keys.length ? `[${keys.map(k => `${k}=${props[k]}`).join(",")}]` : ""}`;
    };
    const DIRS = ["north", "east", "south", "west"] as const;
    const STEP: Record<string, [number, number]> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
    const axisOf = (d: string) => d === "east" || d === "west" ? "x" : "z";
    const turn = (d: string, n: number) => DIRS[(DIRS.indexOf(d as typeof DIRS[number]) + n) % 4]!;
    const partial = /(_stairs|_slab|_fence|_wall|_pane|iron_bars|lantern|banner|_door|_trapdoor|_leaves|carpet|_gate|anvil|grindstone|stonecutter|candle|flower_pot|potted_\w+|chain|ladder|cauldron|_sign|torch|_bed|_sapling|^short_grass|^tall_grass|^fern|^large_fern|^vine|^wheat|^carrots|^potatoes|^beetroots|cobweb|_roots|^bamboo$|end_rod|_petals)$/;
    const sturdy = (n: string) => !partial.test(n) && n !== "air" && !/^(poppy|dandelion|cornflower|oxeye_daisy|azure_bluet|allium|lily_of_the_valley|[a-z_]+_tulip|blue_orchid|sunflower|lilac|rose_bush|peony)$/.test(n);
    const at = (x: number, y: number, z: number) => { const s = this.get(x, y, z); return s ? parse(s) : undefined; };
    for (const op of this.ops()) {
      const { name, props } = parse(op.state);
      const isStair = name.endsWith("_stairs");
      const fence = name.endsWith("_fence"), wall = name.endsWith("_wall"), pane = name.endsWith("glass_pane") || name === "iron_bars";
      if (!isStair && !fence && !wall && !pane) continue;
      const layer = this.layer;
      this.layer = op.layer;
      if (isStair && props.facing) {
        const f = props.facing, [fx, fz] = STEP[f]!;
        const stairs = (c?: { name: string; props: Record<string, string> }) => Boolean(c?.name.endsWith("_stairs"));
        const open = (d: string) => {
          const [dx, dz] = STEP[d]!;
          const o = at(op.x + dx, op.y, op.z + dz);
          return !stairs(o) || o!.props.facing !== f || o!.props.half !== props.half;
        };
        let shape = "straight";
        const front = at(op.x + fx, op.y, op.z + fz), back = at(op.x - fx, op.y, op.z - fz);
        if (stairs(front) && front!.props.half === props.half && axisOf(front!.props.facing!) !== axisOf(f) && open(turn(front!.props.facing!, 2))) {
          shape = front!.props.facing === turn(f, 3) ? "outer_left" : "outer_right";
        } else if (stairs(back) && back!.props.half === props.half && axisOf(back!.props.facing!) !== axisOf(f) && open(back!.props.facing!)) {
          shape = back!.props.facing === turn(f, 3) ? "inner_left" : "inner_right";
        }
        props.shape = shape;
        props.waterlogged ??= "false";
        props.half ??= "bottom";
      } else {
        const links: Record<string, boolean> = {};
        for (const d of DIRS) {
          const [dx, dz] = STEP[d]!;
          const o = at(op.x + dx, op.y, op.z + dz);
          links[d] = Boolean(o) && (sturdy(o!.name) || o!.name.endsWith("_gate") && fence ||
            fence && o!.name.endsWith("_fence") && (o!.name === "nether_brick_fence") === (name === "nether_brick_fence") ||
            (wall || pane) && (o!.name.endsWith("_wall") || o!.name.endsWith("glass_pane") || o!.name === "iron_bars"));
        }
        if (wall) {
          const above = at(op.x, op.y + 1, op.z);
          const straight = links.north && links.south && !links.east && !links.west || links.east && links.west && !links.north && !links.south;
          props.up = String(!straight || Boolean(above && /lantern|banner|torch/.test(above.name)));
          for (const d of DIRS) props[d] = links[d] ? (above && sturdy(above.name) ? "tall" : "low") : "none";
        } else for (const d of DIRS) props[d] = String(links[d]);
        props.waterlogged = "false";
      }
      this.set(op.x, op.y, op.z, format(name, props));
      this.layer = layer;
    }
  }
}
