import { deflateSync, inflateSync } from "node:zlib";
import type { Bounds } from "./geo.js";

/** What a column of the plan is used for; the ground painter reads it, nothing else decides surface blocks. */
export const SURFACES = ["natural", "avenue", "street", "lane", "trail", "plaza", "court", "yard", "field", "orchard", "pasture", "lawn", "park",
  "temple", "wall", "bridge", "dock", "stairs", "building", "garden", "path"] as const;
export type SurfaceKind = typeof SURFACES[number];
export const NO_TARGET = -32768;

/**
 * The graded plan, one cell per block column: target ground height after terraforming (the y of the top surface
 * block), the surface kind and which element owns the column. Produced by `fitPlan`, read by every rasterizer.
 */
export class PlanRaster {
  readonly width: number;
  readonly depth: number;
  readonly target: Int16Array;
  readonly surface: Uint8Array;
  readonly owner: Int16Array;

  constructor(readonly bounds: Bounds) {
    this.width = bounds.maxX - bounds.minX + 1;
    this.depth = bounds.maxZ - bounds.minZ + 1;
    if (!(this.width > 0 && this.depth > 0 && this.width * this.depth <= 4_200_000)) throw new RangeError("Raster size is invalid");
    const n = this.width * this.depth;
    this.target = new Int16Array(n).fill(NO_TARGET);
    this.surface = new Uint8Array(n);
    this.owner = new Int16Array(n).fill(-1);
  }
  inside(x: number, z: number) { return x >= this.bounds.minX && x <= this.bounds.maxX && z >= this.bounds.minZ && z <= this.bounds.maxZ; }
  index(x: number, z: number) { return (Math.floor(z) - this.bounds.minZ) * this.width + (Math.floor(x) - this.bounds.minX); }
  targetAt(x: number, z: number): number | undefined {
    if (!this.inside(Math.floor(x), Math.floor(z))) return undefined;
    const t = this.target[this.index(x, z)]!;
    return t === NO_TARGET ? undefined : t;
  }
  surfaceAt(x: number, z: number): SurfaceKind {
    return this.inside(Math.floor(x), Math.floor(z)) ? SURFACES[this.surface[this.index(x, z)]!] ?? "natural" : "natural";
  }
  ownerAt(x: number, z: number) { return this.inside(Math.floor(x), Math.floor(z)) ? this.owner[this.index(x, z)]! : -1; }
  setSurface(x: number, z: number, kind: SurfaceKind, owner?: number) {
    if (!this.inside(x, z)) return;
    const i = this.index(x, z);
    this.surface[i] = SURFACES.indexOf(kind);
    if (owner !== undefined) this.owner[i] = owner;
  }

  serialize(): string {
    const head = Buffer.from(JSON.stringify({ v: 1, ...this.bounds }));
    const len = Buffer.alloc(4);
    len.writeUInt32LE(head.length);
    return deflateSync(Buffer.concat([len, head, Buffer.from(this.target.buffer, this.target.byteOffset, this.target.byteLength),
      this.surface, Buffer.from(this.owner.buffer, this.owner.byteOffset, this.owner.byteLength)]), { level: 6 }).toString("base64");
  }
  static deserialize(text: string): PlanRaster {
    const raw = inflateSync(Buffer.from(text, "base64"));
    const n = raw.readUInt32LE(0);
    const head = JSON.parse(raw.subarray(4, 4 + n).toString("utf8")) as Bounds & { v: number };
    if (head.v !== 1) throw new Error("Unknown raster version");
    const r = new PlanRaster({ minX: head.minX, minZ: head.minZ, maxX: head.maxX, maxZ: head.maxZ });
    const cells = r.width * r.depth;
    let at = 4 + n;
    const take = (bytes: number) => { const part = raw.subarray(at, at + bytes); if (part.length !== bytes) throw new Error("Truncated raster"); at += bytes; return part; };
    const i16 = (b: Buffer) => new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
    r.target.set(i16(take(cells * 2)));
    r.surface.set(take(cells));
    r.owner.set(i16(take(cells * 2)));
    return r;
  }
}
