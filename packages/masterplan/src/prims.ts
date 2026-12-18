import { VoxelWriter } from "./writer.js";
import type { V2 } from "./geo.js";

export type Facing = "north" | "east" | "south" | "west";
export const FACINGS: readonly Facing[] = ["north", "east", "south", "west"];
export const FACING_STEP: Record<Facing, [number, number]> = { north: [0, -1], east: [1, 0], south: [0, 1], west: [-1, 0] };
export const opposite = (f: Facing): Facing => FACINGS[(FACINGS.indexOf(f) + 2) % 4]!;
export const turnRight = (f: Facing): Facing => FACINGS[(FACINGS.indexOf(f) + 1) % 4]!;
export const turnLeft = (f: Facing): Facing => FACINGS[(FACINGS.indexOf(f) + 3) % 4]!;

/** Cardinal direction closest to a 2D vector (x east, z south). */
export function facingOf(v: V2): Facing {
  return Math.abs(v[0]) > Math.abs(v[1]) ? (v[0] > 0 ? "east" : "west") : (v[1] > 0 ? "south" : "north");
}

/** A stair whose high side points to `rise` (the direction you climb). */
export const stair = (name: string, rise: Facing, half: "bottom" | "top" = "bottom") =>
  `minecraft:${name}[facing=${rise},half=${half},shape=straight,waterlogged=false]`;
export const slab = (name: string, type: "bottom" | "top" | "double" = "bottom") => `minecraft:${name}[type=${type},waterlogged=false]`;
export const log = (name: string, axis: "x" | "y" | "z" = "y") => `minecraft:${name}[axis=${axis}]`;
export const trapdoor = (name: string, facing: Facing, open: boolean, half: "bottom" | "top" = "bottom") =>
  `minecraft:${name}[facing=${facing},half=${half},open=${open},powered=false,waterlogged=false]`;
/** Lower and upper half of a closed door whose front looks to `facing`. */
export const door = (name: string, facing: Facing, hinge: "left" | "right" = "left", open = false): [string, string] => [
  `minecraft:${name}[facing=${facing},half=lower,hinge=${hinge},open=${open},powered=false]`,
  `minecraft:${name}[facing=${facing},half=upper,hinge=${hinge},open=${open},powered=false]`
];
export const lantern = (kind: "lantern" | "soul_lantern", hanging = false) => `minecraft:${kind}[hanging=${hanging},waterlogged=false]`;
export const wallTorch = (facing: Facing) => `minecraft:wall_torch[facing=${facing}]`;
export const leaves = (species: string) => `minecraft:${species}_leaves[distance=1,persistent=true,waterlogged=false]`;
export const gate = (name: string, facing: Facing, open = false) => `minecraft:${name}[facing=${facing},in_wall=false,open=${open},powered=false]`;
export const banner = (color: string, rotation: number) => `minecraft:${color}_banner[rotation=${rotation & 15}]`;
export const wallBanner = (color: string, facing: Facing) => `minecraft:${color}_wall_banner[facing=${facing}]`;
export const crop = (name: string, age: number) => `minecraft:${name}[age=${age}]`;
export const farmland = (moisture = 7) => `minecraft:farmland[moisture=${moisture}]`;
export const grassBlock = "minecraft:grass_block[snowy=false]";
export const carpetState = (name: string) => `minecraft:${name}`;

/** Fill a box (inclusive corners). */
export function box(w: VoxelWriter, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, state: string, keep = false) {
  for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) {
    if (x < w.window.minX || x > w.window.maxX) continue;
    for (let z = Math.min(z0, z1); z <= Math.max(z0, z1); z++) {
      if (z < w.window.minZ || z > w.window.maxZ) continue;
      for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) w.set(x, y, z, state, keep);
    }
  }
}
export function hollowBox(w: VoxelWriter, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, state: string, caps = true) {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
    const edge = x === x0 || x === x1 || z === z0 || z === z1;
    if (edge || caps && (y === y0 || y === y1)) w.set(x, y, z, state);
  }
}

/** Filled or ring-shaped disc in the XZ plane at height y. */
export function disc(w: VoxelWriter, cx: number, y: number, cz: number, r: number, state: string, innerR = -1, rz = r) {
  for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) for (let z = Math.floor(cz - rz); z <= Math.ceil(cz + rz); z++) {
    const dx = (x + 0.5 - cx) / r, dz = (z + 0.5 - cz) / rz, d = dx * dx + dz * dz;
    if (d <= 1 && (innerR < 0 || d >= (innerR / r) ** 2)) w.set(x, y, z, state);
  }
}
export function cylinder(w: VoxelWriter, cx: number, y0: number, y1: number, cz: number, r: number, state: string, hollow = false) {
  for (let y = y0; y <= y1; y++) disc(w, cx, y, cz, r, state, hollow ? Math.max(0, r - 1.2) : -1);
}
/** Solid cone from radius r at y0 down to a point at y0+h. */
export function cone(w: VoxelWriter, cx: number, y0: number, cz: number, r: number, h: number, state: string, hollow = false) {
  for (let i = 0; i < h; i++) {
    const rr = r * (1 - i / h);
    if (rr < 0.5) { w.set(Math.floor(cx), y0 + i, Math.floor(cz), state); continue; }
    disc(w, cx, y0 + i, cz, rr, state, hollow ? Math.max(0, rr - 1.2) : -1);
  }
}
export function dome(w: VoxelWriter, cx: number, y0: number, cz: number, r: number, state: string, hollow = true) {
  for (let y = 0; y <= r; y++) {
    const rr = Math.sqrt(Math.max(0, r * r - y * y));
    disc(w, cx, y0 + y, cz, rr, state, hollow ? Math.max(0, rr - 1.3) : -1);
  }
}
/** 3D Bresenham line of single blocks. */
export function line3(w: VoxelWriter, a: [number, number, number], b: [number, number, number], state: string) {
  const [x0, y0, z0] = a, [x1, y1, z1] = b;
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0));
  for (let i = 0; i <= n; i++) {
    const t = n === 0 ? 0 : i / n;
    w.set(Math.round(x0 + (x1 - x0) * t), Math.round(y0 + (y1 - y0) * t), Math.round(z0 + (z1 - z0) * t), state);
  }
}
/** Pillar of `h` blocks from y with a lower base and capital in other states. */
export function column(w: VoxelWriter, x: number, y: number, z: number, h: number, shaft: string, base?: string, capital?: string) {
  for (let i = 0; i < h; i++) w.set(x, y + i, z, i === 0 && base ? base : i === h - 1 && capital ? capital : shaft);
}
