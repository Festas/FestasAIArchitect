import type { Bounds, V2 } from "@festas/masterplan";

/** A rectangle the architect keeps clear of; the reason is German text for the chronicle ("die Heimatsiedlung"). */
export interface Exclusion extends Bounds { reason: string }

/** Distance in blocks from a point to a rectangle, 0 inside it. */
export function rectGap(x: number, z: number, r: Bounds): number {
  return Math.hypot(Math.max(r.minX - x, 0, x - r.maxX), Math.max(r.minZ - z, 0, z - r.maxZ));
}

/** The nearest zone that the disc of `radius` around (x, z), grown by `margin`, reaches; undefined when the disc is clear. */
export function touching(zones: readonly Exclusion[], x: number, z: number, radius: number, margin = 0): Exclusion | undefined {
  let best: Exclusion | undefined, bestGap = Infinity;
  for (const zone of zones) {
    const gap = rectGap(x, z, zone);
    if (gap < radius + margin && gap < bestGap) { best = zone; bestGap = gap; }
  }
  return best;
}

/** Squares along a straight road, so the road is kept clear without reserving the whole box around its two ends. */
export function corridor(a: V2, b: V2, half: number, reason: string): Exclusion[] {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steps = Math.max(1, Math.ceil(length / (half * 1.6)));
  return Array.from({ length: steps + 1 }, (_, k) => {
    const x = a[0] + (b[0] - a[0]) * k / steps, z = a[1] + (b[1] - a[1]) * k / steps;
    return { minX: Math.round(x - half), minZ: Math.round(z - half), maxX: Math.round(x + half), maxZ: Math.round(z + half), reason };
  });
}

/** A square of `half` blocks around a centre. */
export function around(centre: V2, half: number, reason: string): Exclusion {
  return { minX: Math.round(centre[0] - half), minZ: Math.round(centre[1] - half), maxX: Math.round(centre[0] + half), maxZ: Math.round(centre[1] + half), reason };
}
