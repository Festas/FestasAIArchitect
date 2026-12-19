import { Heightfield, type V2 } from "@festas/masterplan";

interface RouteOptions {
  /** Longest stretch of open water the route may bridge, in blocks. */
  maxSpan?: number;
  /** Steepest slope a dry step may have, as rise per block of run. */
  maxGrade?: number;
  /** Search window margin around the straight line. */
  margin?: number;
  maxNodes?: number;
}

const STEP = 2;
const MOVES: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

class Heap {
  private readonly items: number[] = [];
  private readonly priority: number[] = [];
  get size() { return this.items.length; }
  push(item: number, priority: number) {
    this.items.push(item); this.priority.push(priority);
    let i = this.items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.priority[parent]! <= this.priority[i]!) break;
      this.swap(i, parent); i = parent;
    }
  }
  pop(): number {
    const top = this.items[0]!;
    const last = this.items.pop()!, lastPriority = this.priority.pop()!;
    if (this.items.length) {
      this.items[0] = last; this.priority[0] = lastPriority;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < this.items.length && this.priority[l]! < this.priority[m]!) m = l;
        if (r < this.items.length && this.priority[r]! < this.priority[m]!) m = r;
        if (m === i) break;
        this.swap(i, m); i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number) {
    [this.items[a], this.items[b]] = [this.items[b]!, this.items[a]!];
    [this.priority[a], this.priority[b]] = [this.priority[b]!, this.priority[a]!];
  }
}

/**
 * Cheapest walkable route across a surveyed heightfield: climbing, wet columns and dense woods cost extra, steep
 * faces and very long water crossings are refused. The result is a simplified polyline from `from` to `to`.
 */
export function findRoute(hf: Heightfield, from: V2, to: V2, options: RouteOptions = {}): V2[] | undefined {
  // The crossed span is kept in a byte, so no longer crossing can be told apart.
  const margin = options.margin ?? 40, maxSpan = Math.min(250, options.maxSpan ?? 36), maxGrade = options.maxGrade ?? 1.25, maxNodes = options.maxNodes ?? 120_000;
  const minX = Math.max(hf.minX, Math.floor(Math.min(from[0], to[0]) - margin)), maxX = Math.min(hf.maxX, Math.ceil(Math.max(from[0], to[0]) + margin));
  const minZ = Math.max(hf.minZ, Math.floor(Math.min(from[1], to[1]) - margin)), maxZ = Math.min(hf.maxZ, Math.ceil(Math.max(from[1], to[1]) + margin));
  const w = Math.floor((maxX - minX) / STEP) + 1, d = Math.floor((maxZ - minZ) / STEP) + 1;
  if (w < 2 || d < 2 || w * d > 400_000) return undefined;
  const cell = (p: V2): [number, number] => [Math.round((p[0] - minX) / STEP), Math.round((p[1] - minZ) / STEP)];
  const [sx, sz] = cell(from), [gx, gz] = cell(to);
  if (sx < 0 || sz < 0 || sx >= w || sz >= d || gx < 0 || gz < 0 || gx >= w || gz >= d) return undefined;
  const n = w * d;
  const cost = new Float32Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const span = new Uint8Array(n);
  const world = (x: number, z: number) => [minX + x * STEP, minZ + z * STEP] as const;
  const wetOf = (x: number, z: number) => { const [wx, wz] = world(x, z); return hf.wetAt(wx, wz); };
  const heap = new Heap();
  const closed = new Uint8Array(n);
  const start = sz * w + sx, goal = gz * w + gx;
  cost[start] = 0;
  heap.push(start, 0);
  let expanded = 0;
  while (heap.size && expanded < maxNodes) {
    const current = heap.pop();
    if (closed[current]) continue;
    closed[current] = 1;
    expanded++;
    if (current === goal) break;
    const cx = current % w, cz = (current - cx) / w;
    const [wx, wz] = world(cx, cz);
    const h0 = hf.groundAt(wx, wz);
    const fromWet = wetOf(cx, cz);
    for (const [dx, dz] of MOVES) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= w || nz >= d) continue;
      const [ax, az] = world(nx, nz);
      const run = Math.hypot(dx, dz) * STEP;
      const wet = wetOf(nx, nz);
      // A bridge deck stays level across the banks, so slopes into and over water do not count.
      const bridging = wet || fromWet;
      const grade = bridging ? 0 : Math.abs(hf.groundAt(ax, az) - h0) / run;
      if (grade > maxGrade) continue;
      const ni = nz * w + nx;
      if (closed[ni]) continue;
      const nextSpan = wet ? span[current]! + STEP : 0;
      if (nextSpan > maxSpan) continue;
      let step = run * (1 + grade * grade * 5);
      if (wet) step += run * 5 + hf.depthAt(ax, az) * 0.8;
      if (hf.canopyAt(ax, az) > 2) step += run * 0.6;
      const next = cost[current]! + step;
      if (next < cost[ni]!) {
        cost[ni] = next; prev[ni] = current; span[ni] = nextSpan;
        heap.push(ni, next + Math.hypot(nx - gx, nz - gz) * STEP);
      }
    }
  }
  if (!Number.isFinite(cost[goal]!)) return undefined;
  const path: V2[] = [];
  for (let at = goal; at >= 0; at = prev[at]!) {
    const x = at % w, z = (at - x) / w;
    const [wx, wz] = world(x, z);
    path.push([wx, wz]);
    if (at === start) break;
  }
  path.reverse();
  path[0] = [from[0], from[1]];
  path[path.length - 1] = [to[0], to[1]];
  return simplify(path, 1.4);
}

/** What keeps a road from its goal: water too wide to bridge, slopes too steep to climb, both together, or neither. */
export type RouteBlocker = "water" | "cliff" | "both" | "none";

/**
 * Why `findRoute` finds no way to any of `ends`: the search is repeated with the span, the grade, or both relaxed.
 * "water" means an end is reached if the water is bridged (whatever the slopes); that end may itself lie in the water, so
 * it does not prove a shore within reach. "cliff" means an end is reached if the slopes are taken, "both" that it needs
 * both, and "none" that even then there is none (the start is walled in).
 */
export function routeBlocker(hf: Heightfield, from: V2, ends: readonly V2[], options: RouteOptions = {}): RouteBlocker {
  const reaches = (relaxed: RouteOptions) => ends.some(end => findRoute(hf, from, end, { ...options, ...relaxed }) !== undefined);
  if (reaches({ maxSpan: 250 })) return "water";
  if (reaches({ maxGrade: 4 })) return "cliff";
  return reaches({ maxSpan: 250, maxGrade: 4 }) ? "both" : "none";
}

/** Douglas-Peucker line simplification. */
export function simplify(points: readonly V2[], tolerance: number): V2[] {
  if (points.length < 3) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let far = -1, best = tolerance;
    const [ax, az] = points[a]!, [bx, bz] = points[b]!;
    const len = Math.hypot(bx - ax, bz - az) || 1;
    for (let i = a + 1; i < b; i++) {
      const [px, pz] = points[i]!;
      const dist = Math.abs((bx - ax) * (az - pz) - (ax - px) * (bz - az)) / len;
      if (dist > best) { best = dist; far = i; }
    }
    if (far >= 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return points.filter((_, i) => keep[i]);
}
