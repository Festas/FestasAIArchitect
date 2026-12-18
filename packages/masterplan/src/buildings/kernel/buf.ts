import type { VoxelWriter } from "../../writer.js";

const AIR = 0;
const PARTIAL = /(_stairs|_slab|_fence|_wall|_pane|iron_bars|^(soul_)?lantern$|banner|_door|_trapdoor|_leaves|carpet|_gate|anvil|grindstone|stonecutter|candle|flower_pot|potted_|ladder|cauldron|_sapling|^short_grass|^tall_grass|^fern|^large_fern|^vine|^wheat|^carrots|^potatoes|^beetroots|cobweb|end_rod|^moss_carpet|^azalea|_tulip|^poppy|^dandelion|^cornflower|^oxeye_daisy|^azure_bluet|^allium|^lilac|^rose_bush|^peony|^sunflower)/;

interface Meta { name: string; full: boolean; props: string }

/** Dense block box of one building in world coordinates; everything is written here first and flushed to the writer at the end. */
export class BlockBuf {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  private readonly ids: Uint16Array;
  private readonly detail: Uint8Array;
  private readonly states: string[] = ["minecraft:air"];
  private readonly meta: Meta[] = [{ name: "air", full: false, props: "" }];
  private readonly lookup = new Map<string, number>([["minecraft:air", AIR]]);

  constructor(readonly x0: number, readonly y0: number, readonly z0: number, readonly x1: number, readonly y1: number, readonly z1: number) {
    this.sx = x1 - x0 + 1;
    this.sy = y1 - y0 + 1;
    this.sz = z1 - z0 + 1;
    this.ids = new Uint16Array(this.sx * this.sy * this.sz);
    this.detail = new Uint8Array(this.ids.length);
  }

  inside(x: number, y: number, z: number) { return x >= this.x0 && x <= this.x1 && y >= this.y0 && y <= this.y1 && z >= this.z0 && z <= this.z1; }
  private at(x: number, y: number, z: number) { return ((y - this.y0) * this.sz + (z - this.z0)) * this.sx + (x - this.x0); }

  private intern(state: string): number {
    const full = state.includes(":") ? state : `minecraft:${state}`;
    let id = this.lookup.get(full);
    if (id === undefined) {
      id = this.states.push(full) - 1;
      this.lookup.set(full, id);
      const name = full.slice(10).replace(/\[.*$/, "");
      this.meta.push({ name, full: !PARTIAL.test(name), props: full.includes("[") ? full.slice(full.indexOf("[")) : "" });
    }
    return id;
  }

  set(x: number, y: number, z: number, state: string, keep = false, detail = false): boolean {
    if (!this.inside(x, y, z)) return false;
    const i = this.at(x, y, z);
    if (keep && this.ids[i] !== AIR) return false;
    this.ids[i] = this.intern(state);
    this.detail[i] = detail ? 1 : 0;
    return true;
  }
  clear(x: number, y: number, z: number) { if (this.inside(x, y, z)) this.ids[this.at(x, y, z)] = AIR; }
  has(x: number, y: number, z: number) { return this.inside(x, y, z) && this.ids[this.at(x, y, z)] !== AIR; }
  get(x: number, y: number, z: number): string { return this.inside(x, y, z) ? this.states[this.ids[this.at(x, y, z)]!]! : "minecraft:air"; }
  /** Block name without namespace and properties; "air" when empty. */
  name(x: number, y: number, z: number): string { return this.inside(x, y, z) ? this.meta[this.ids[this.at(x, y, z)]!]!.name : "air"; }
  /** A full opaque-ish cube you can attach things to. */
  solid(x: number, y: number, z: number) { return this.inside(x, y, z) && this.meta[this.ids[this.at(x, y, z)]!]!.full && this.ids[this.at(x, y, z)] !== AIR; }
  isDetail(x: number, y: number, z: number) { return this.inside(x, y, z) && this.detail[this.at(x, y, z)] === 1; }
  setDetail(x: number, y: number, z: number, detail: boolean) { if (this.has(x, y, z)) this.detail[this.at(x, y, z)] = detail ? 1 : 0; }
  count() { let n = 0; for (const v of this.ids) if (v !== AIR) n++; return n; }

  /** Remove every block that is not 6-connected to a seed block; returns how many were removed. */
  prune(isSeed: (x: number, y: number, z: number) => boolean): number {
    const n = this.ids.length, seen = new Uint8Array(n), queue = new Int32Array(n);
    let head = 0, tail = 0, i = 0;
    for (let y = this.y0; y <= this.y1; y++) for (let z = this.z0; z <= this.z1; z++) for (let x = this.x0; x <= this.x1; x++, i++) {
      if (this.ids[i] !== AIR && isSeed(x, y, z)) { seen[i] = 1; queue[tail++] = i; }
    }
    const sx = this.sx, layer = this.sx * this.sz;
    while (head < tail) {
      const c = queue[head++]!, x = c % sx, z = Math.floor(c / sx) % this.sz, y = Math.floor(c / layer);
      const visit = (j: number) => { if (this.ids[j] !== AIR && !seen[j]) { seen[j] = 1; queue[tail++] = j; } };
      if (x > 0) visit(c - 1);
      if (x < sx - 1) visit(c + 1);
      if (z > 0) visit(c - sx);
      if (z < this.sz - 1) visit(c + sx);
      if (y > 0) visit(c - layer);
      if (y < this.sy - 1) visit(c + layer);
    }
    let removed = 0;
    for (let j = 0; j < n; j++) if (this.ids[j] !== AIR && !seen[j]) { this.ids[j] = AIR; removed++; }
    return removed;
  }

  /** Visit every non-air cell. */
  each(fn: (x: number, y: number, z: number, state: string) => void) {
    let i = 0;
    for (let y = this.y0; y <= this.y1; y++) for (let z = this.z0; z <= this.z1; z++) for (let x = this.x0; x <= this.x1; x++, i++) {
      const id = this.ids[i]!;
      if (id !== AIR) fn(x, y, z, this.states[id]!);
    }
  }

  flush(w: VoxelWriter, structure = w.layer) {
    const keep = w.layer;
    this.each((x, y, z, state) => {
      w.layer = this.detail[this.at(x, y, z)] ? "detail" : structure;
      w.set(x, y, z, state);
    });
    w.layer = keep;
  }
}
