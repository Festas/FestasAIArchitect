import { finalize, Grid, noise2, validateState } from "@festas/city-planner";

export type Position3 = readonly [x: number, y: number, z: number];

export interface Voxel {
  position: Position3;
  state: string;
}

export interface VoxelPlan {
  schemaVersion: 1;
  id: string;
  kind: string;
  dimensions: { x: number; y: number; z: number };
  blocks: Voxel[];
}

const STATE = /^[a-z0-9_.-]+:[a-z0-9_./-]+(?:\[[a-z0-9_.,=-]+\])?$/;
const MAX_BLOCKS = 262_144;
const MAX_WORLD_COORDINATE = 30_000_000;
const FORBIDDEN_MATERIALS = new Set([
  "air", "cave_air", "void_air", "water", "lava", "flowing_water", "flowing_lava", "tnt", "spawner",
  "trial_spawner", "command_block", "chain_command_block", "repeating_command_block", "structure_block",
  "structure_void", "jigsaw", "bedrock", "barrier", "end_portal", "end_gateway", "nether_portal",
  "fire", "soul_fire", "end_crystal", "iron_door", "iron_trapdoor", "chest", "trapped_chest",
  "ender_chest", "barrel", "hopper", "furnace", "blast_furnace", "smoker", "dispenser", "dropper",
  "brewing_stand", "crafter", "lectern", "decorated_pot", "chiseled_bookshelf", "beacon",
  "lever", "repeater", "comparator", "note_block", "daylight_detector", "observer", "piston",
  "sticky_piston", "redstone_wire", "redstone_torch", "redstone_wall_torch", "tripwire_hook", "target"
]);
const integer = (value: number) => Number.isSafeInteger(value);

export function validMaterialState(state: string): boolean {
  if (!STATE.test(state) || !state.startsWith("minecraft:") || state.includes("waterlogged=true")) return false;
  const material = state.slice("minecraft:".length).split("[", 1)[0]!;
  return !FORBIDDEN_MATERIALS.has(material) && !material.endsWith("_shulker_box");
}

function finitePoint(point: Position3): boolean {
  return point.every(Number.isFinite);
}

export function sdfSphere(point: Position3, center: Position3, radius: number): number {
  if (!finitePoint(point) || !finitePoint(center) || !Number.isFinite(radius) || radius <= 0) {
    throw new RangeError("Invalid sphere SDF arguments");
  }
  return Math.hypot(point[0] - center[0], point[1] - center[1], point[2] - center[2]) - radius;
}

export function sdfBox(point: Position3, center: Position3, halfExtents: Position3): number {
  if (!finitePoint(point) || !finitePoint(center) || !finitePoint(halfExtents) ||
      halfExtents.some(value => value <= 0)) throw new RangeError("Invalid box SDF arguments");
  const q = point.map((value, axis) => Math.abs(value - center[axis]) - halfExtents[axis]) as [number, number, number];
  return Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0))
    + Math.min(Math.max(q[0], q[1], q[2]), 0);
}

export const csgUnion = (a: number, b: number) => Math.min(a, b);
export const csgIntersection = (a: number, b: number) => Math.max(a, b);
export const csgDifference = (a: number, b: number) => Math.max(a, -b);

export function quadraticBezier(from: Position3, control: Position3, to: Position3, segments: number): Position3[] {
  if (![from, control, to].every(finitePoint) || !Number.isSafeInteger(segments) || segments < 1 || segments > 8_192) {
    throw new RangeError("Invalid quadratic Bezier parameters");
  }
  return Array.from({ length: segments + 1 }, (_, step) => {
    const t = step / segments, inverse = 1 - t;
    return from.map((value, axis) =>
      inverse * inverse * value + 2 * inverse * t * control[axis] + t * t * to[axis]) as [number, number, number];
  });
}

export function facingState(state: string, facing: "north" | "east" | "south" | "west"): string {
  if (!validMaterialState(state)) throw new TypeError("Invalid block state");
  const [name, properties = ""] = state.split("[");
  const values = new Map<string, string>();
  for (const property of properties.replace(/\]$/, "").split(",").filter(Boolean)) {
    const [key, value] = property.split("=");
    if (!key || !value) throw new TypeError("Invalid block state properties");
    values.set(key, value);
  }
  values.set("facing", facing);
  const oriented = `${name}[${[...values].sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join(",")}]`;
  validateState(oriented);
  return oriented;
}

export function warpedNoise(seed: number, x: number, z: number, scale: number) {
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError("Invalid noise scale");
  const warp = (salt: number) => scale * (noise2(seed + salt, x, z, scale * 1.7) - .5);
  return .75 * noise2(seed, x + warp(1), z + warp(2), scale) + .25 * noise2(seed + 3, x, z, scale / 3);
}

export function catenary(from: Position3, to: Position3, sag: number, steps: number): Position3[] {
  if (![from, to].every(finitePoint) || !Number.isFinite(sag) || sag < 0 || !integer(steps) || steps < 1 || steps > 8192) {
    throw new RangeError("Invalid catenary");
  }
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps, drop = sag * (Math.cosh(1) - Math.cosh(2 * t - 1)) / (Math.cosh(1) - 1);
    return [from[0] + t * (to[0] - from[0]), from[1] + t * (to[1] - from[1]) - drop, from[2] + t * (to[2] - from[2])];
  });
}

export class VoxelBuilder {
  private readonly voxels = new Map<string, Voxel>();
  private readonly palette = new Set<string>();

  constructor(readonly id: string, readonly kind: string) {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id) || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(kind)) {
      throw new TypeError("Invalid voxel plan identity");
    }
  }

  set(position: Position3, state: string): this {
    if (!this.palette.has(state)) {
      if (!validMaterialState(state)) throw new TypeError("Invalid voxel material");
      validateState(state);
      this.palette.add(state);
    }
    return this.write(position, state);
  }

  carve(position: Position3): this {
    return this.write(position, "minecraft:air");
  }

  private write(position: Position3, state: string): this {
    if (position.some(value => !integer(value) || Math.abs(value) > MAX_WORLD_COORDINATE)) throw new TypeError("Invalid voxel");
    const key = position.join(",");
    if (!this.voxels.has(key) && this.voxels.size >= MAX_BLOCKS) throw new RangeError("Voxel plan exceeds block limit");
    this.voxels.set(key, { position: [...position] as [number, number, number], state });
    return this;
  }

  box(min: Position3, max: Position3, state: string): this {
    if (min.some((value, axis) => !integer(value) || !integer(max[axis]!) || value > max[axis]!)) {
      throw new RangeError("Invalid box bounds");
    }
    const count = (max[0] - min[0] + 1) * (max[1] - min[1] + 1) * (max[2] - min[2] + 1);
    if (!Number.isSafeInteger(count) || count > MAX_BLOCKS) throw new RangeError("Box exceeds block limit");
    for (let x = min[0]; x <= max[0]; x++) {
      for (let y = min[1]; y <= max[1]; y++) {
        for (let z = min[2]; z <= max[2]; z++) this.set([x, y, z], state);
      }
    }
    return this;
  }

  shell(min: Position3, max: Position3, state: string): this {
    this.box([min[0], min[1], min[2]], [max[0], min[1], max[2]], state)
      .box([min[0], max[1], min[2]], [max[0], max[1], max[2]], state)
      .box([min[0], min[1], min[2]], [max[0], max[1], min[2]], state)
      .box([min[0], min[1], max[2]], [max[0], max[1], max[2]], state)
      .box([min[0], min[1], min[2]], [min[0], max[1], max[2]], state)
      .box([max[0], min[1], min[2]], [max[0], max[1], max[2]], state);
    return this;
  }

  line(from: Position3, to: Position3, state: string): this {
    if (![...from, ...to].every(integer)) throw new RangeError("Invalid line");
    const span = Math.max(...from.map((value, axis) => Math.abs(to[axis] - value)));
    if (span > MAX_BLOCKS) throw new RangeError("Line exceeds block limit");
    const position: [number, number, number] = [...from];
    this.set(position, state);
    // Rasterize every crossed face. A diagonal-only cable is disconnected in Minecraft.
    for (let step = 1; step <= span; step++) {
      for (let axis = 0; axis < 3; axis++) {
        const next = Math.round(from[axis] + (to[axis] - from[axis]) * step / span);
        if (position[axis] === next) continue;
        position[axis] = next;
        this.set(position, state);
      }
    }
    return this;
  }

  spline(samples: readonly Position3[], state: string): this {
    let prev: Position3 | undefined;
    for (const [x,y,z] of samples) {
      const next: Position3 = [Math.round(x), Math.round(y), Math.round(z)];
      this.line(prev ?? next, next, state);
      prev = next;
    }
    return this;
  }

  /** Swept elliptical sections along Z. Close changes of section as well as both end caps. */
  loft(start: number, sections: readonly { y: number; rx: number; ry: number }[], state: string, hollow = false): this {
    const inside = (n: number, x: number, y: number) => {
      const s = sections[n];
      return s && (x / s.rx) ** 2 + ((y - s.y) / s.ry) ** 2 <= 1;
    };
    for (const [n, s] of sections.entries()) {
      if (![s.y, s.rx, s.ry].every(integer) || Math.min(s.rx, s.ry) < 1 || s.rx * s.ry > MAX_BLOCKS) {
        throw new RangeError("Invalid loft section");
      }
      for (let x = -s.rx; x <= s.rx; x++) for (let y = s.y - s.ry; y <= s.y + s.ry; y++) {
        if (!inside(n, x, y)) continue;
        if (hollow && inside(n-1, x, y) && inside(n+1, x, y) &&
            inside(n, Math.abs(x)+1, y) && inside(n, x, y + (y < s.y ? -1 : 1))) continue;
        this.set([x,y,start+n], state);
      }
    }
    return this;
  }

  revolve(center: Position3, radii: readonly number[], material: (y: number, angle: number) => string): this {
    for (const [y, r] of radii.entries()) {
      if (!integer(r) || r < 0 || r*r > MAX_BLOCKS) throw new RangeError("Invalid lathe profile");
      const inner = Math.min(r - 1.4, radii[y-1] ?? -1, radii[y+1] ?? -1);
      for (let x = -r; x <= r; x++) for (let z = -r; z <= r; z++) {
        const d = Math.hypot(x,z);
        if (d <= r && d >= inner) this.set([center[0]+x,center[1]+y,center[2]+z], material(y, Math.atan2(z,x)));
      }
    }
    return this;
  }

  ellipsoid(center: Position3, radii: Position3, state: string, shell = true): this {
    if (radii.some(value => !integer(value) || value < 1)) throw new RangeError("Ellipsoid radii must be positive integers");
    const volume = (radii[0] * 2 + 1) * (radii[1] * 2 + 1) * (radii[2] * 2 + 1);
    if (!Number.isSafeInteger(volume) || volume > MAX_BLOCKS) throw new RangeError("Ellipsoid exceeds block limit");
    for (let x = -radii[0]; x <= radii[0]; x++) {
      for (let y = -radii[1]; y <= radii[1]; y++) {
        for (let z = -radii[2]; z <= radii[2]; z++) {
          const d = (x / radii[0]) ** 2 + (y / radii[1]) ** 2 + (z / radii[2]) ** 2;
          const inside = (v: number, r: number) => (Math.abs(v) / Math.max(.1, r - 1.4)) ** 2;
          if (d <= 1 && (!shell || inside(x,radii[0]) + inside(y,radii[1]) + inside(z,radii[2]) >= 1)) {
            this.set([center[0] + x, center[1] + y, center[2] + z], state);
          }
        }
      }
    }
    return this;
  }

  finish(connect = false): VoxelPlan {
    let blocks = [...this.voxels.values()];
    if (connect) {
      const grid = new Grid();
      const cache = new Map<string, ReturnType<typeof validateState>>();
      for (const { position: [x,y,z], state } of blocks) {
        if (state === "minecraft:air") continue;
        if (!cache.has(state)) cache.set(state, validateState(state));
        const { name, properties } = cache.get(state)!;
        grid.set(x,y,z,name.slice(10),properties);
      }
      blocks = [...finalize(grid,0,0,0).blocks, ...blocks.filter(b => b.state === "minecraft:air")];
    }
    blocks.sort((a, b) =>
      a.position[1] - b.position[1] || a.position[0] - b.position[0] || a.position[2] - b.position[2]);
    if (!blocks.length) throw new Error("Cannot finish an empty voxel plan");
    const minima = [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER];
    const maxima = [Number.MIN_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, Number.MIN_SAFE_INTEGER];
    for (const block of blocks) {
      for (let axis = 0; axis < 3; axis++) {
        minima[axis] = Math.min(minima[axis]!, block.position[axis]!);
        maxima[axis] = Math.max(maxima[axis]!, block.position[axis]!);
      }
    }
    return {
      schemaVersion: 1,
      id: this.id,
      kind: this.kind,
      dimensions: {
        x: maxima[0]! - minima[0]! + 1,
        y: maxima[1]! - minima[1]! + 1,
        z: maxima[2]! - minima[2]! + 1
      },
      blocks
    };
  }
}
