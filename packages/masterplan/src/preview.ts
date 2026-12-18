import { blockColor, encodePng, renderIso, type RenderView } from "@festas/verifier";
import { clamp } from "./noise.js";
import { type Bounds } from "./geo.js";
import type { Heightfield } from "./terrain.js";
import type { Op, VoxelWriter } from "./writer.js";

export interface IsoOptions { views?: RenderView[]; maxSize?: number; limit?: number }

/** Isometric render of the blocks of a writer or an op list (air skipped). Large sets are cropped to the highest blocks. */
export function renderOpsIso(source: VoxelWriter | readonly Op[], options: IsoOptions = {}): Uint8Array {
  const ops = Array.isArray(source) ? source as readonly Op[] : (source as VoxelWriter).ops();
  const limit = options.limit ?? 190_000;
  const solid = ops.filter(o => o.state !== "minecraft:air").map(o => ({ position: [o.x, o.y, o.z] as [number, number, number], state: o.state }));
  const blocks = solid.length > limit ? solid.sort((a, b) => b.position[1] - a.position[1]).slice(0, limit) : solid;
  return renderIso(blocks, { views: options.views ?? ["sw", "ne"], maxSize: options.maxSize ?? 1024 });
}

export interface TopDownOptions { scale?: number; hf?: Heightfield; shade?: number }

/**
 * Orthographic top view: the highest block of every column, shaded by height difference to its north-west
 * neighbour so slopes and walls read as relief. Returns a PNG.
 */
export function renderTopDown(source: VoxelWriter | readonly Op[], window: Bounds, options: TopDownOptions = {}): Uint8Array {
  const ops = Array.isArray(source) ? source as readonly Op[] : (source as VoxelWriter).ops();
  const scale = options.scale ?? 2;
  const w = window.maxX - window.minX + 1, d = window.maxZ - window.minZ + 1;
  const top = new Map<number, { y: number; state: string }>();
  for (const o of ops) {
    if (o.x < window.minX || o.x > window.maxX || o.z < window.minZ || o.z > window.maxZ || o.state === "minecraft:air") continue;
    const k = (o.z - window.minZ) * w + (o.x - window.minX);
    const cur = top.get(k);
    if (!cur || o.y >= cur.y) top.set(k, { y: o.y, state: o.state });
  }
  const pixels = new Uint8Array(w * scale * d * scale * 3);
  const shade = options.shade ?? 6;
  for (let z = 0; z < d; z++) for (let x = 0; x < w; x++) {
    const wx = x + window.minX, wz = z + window.minZ;
    const cell = top.get(z * w + x);
    let rgb: [number, number, number];
    let y: number;
    if (cell) { rgb = blockColor(cell.state)?.rgb ?? [120, 120, 120]; y = cell.y; }
    else if (options.hf) {
      const water = options.hf.waterAt(wx, wz);
      y = water ?? options.hf.groundAt(wx, wz);
      rgb = water !== undefined ? [48, 90, 170] : options.hf.canopyAt(wx, wz) > 2 ? [46, 98, 52] : [96, 140, 70];
    } else { rgb = [24, 24, 28]; y = 0; }
    const nw = top.get((z - 1) * w + x - 1)?.y ?? (options.hf && z > 0 && x > 0 ? (options.hf.waterAt(wx - 1, wz - 1) ?? options.hf.groundAt(wx - 1, wz - 1)) : y);
    const f = 1 + clamp((y - nw) * 0.06, -0.35, 0.35) * (shade / 6) + clamp((y - 63) * 0.004, -0.15, 0.25);
    for (let dz = 0; dz < scale; dz++) for (let dx = 0; dx < scale; dx++) {
      const i = ((z * scale + dz) * w * scale + (x * scale + dx)) * 3;
      pixels[i] = clamp(Math.round(rgb[0] * f), 0, 255); pixels[i + 1] = clamp(Math.round(rgb[1] * f), 0, 255); pixels[i + 2] = clamp(Math.round(rgb[2] * f), 0, 255);
    }
  }
  return encodePng(w * scale, d * scale, pixels);
}
