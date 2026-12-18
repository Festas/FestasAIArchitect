export type Column = readonly [x: number, z: number];

/** The compact, map-ready outline of an exact as-built mask. */
export interface Footprint {
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number;
  /** Non-air blocks in the mask. */
  blocks: number;
  /** Convex outline of the occupied columns in block-edge coordinates, at most MAX_HULL vertices. */
  hull: Array<[number, number]>;
  /** Centreline of an elongated work (road, bridge, tunnel), at most MAX_CENTRE points. */
  centre: Array<[number, number, number]>;
  /** The most used materials as [block name, items needed], largest first, at most MAX_MATERIALS. */
  materials: Array<[string, number]>;
}

export const MAX_HULL = 24;
export const MAX_CENTRE = 48;
export const MAX_MATERIALS = 6;

const NOT_A_MATERIAL = /^(?:water|lava|fire|soul_fire|bubble_column|light|barrier|structure_void|moving_piston|piston_head)$/;
const BLOCKS_PER_STACK_16 = /(?:_sign|_hanging_sign|_banner|bucket|snowball|egg|ender_pearl)$/;

/** Items a builder must carry for this block: a double slab is two. */
const itemsFor = (state: string) => /^[^[]*_slab\[.*type=double/.test(state) ? 2 : 1;

/** How many items fill one stack; signs and banners stack to 16, everything else a build uses stacks to 64. */
export const stackSize = (name: string) => BLOCKS_PER_STACK_16.test(name) ? 16 : 64;

export function materialsOf(blocks: ReadonlyArray<{ state: string }>): Footprint["materials"] {
  const counts = new Map<string, number>();
  for (const { state } of blocks) {
    const name = state.replace(/^minecraft:/, "").split("[", 1)[0]!;
    if (!name || /(?:^|_)air$/.test(name) || NOT_A_MATERIAL.test(name)) continue;
    counts.set(name, (counts.get(name) ?? 0)+itemsFor(state));
  }
  return [...counts].sort((a, b) => b[1]-a[1] || a[0].localeCompare(b[0])).slice(0, MAX_MATERIALS);
}

const cross = (o: Column, a: Column, b: Column) => (a[0]-o[0])*(b[1]-o[1])-(a[1]-o[1])*(b[0]-o[0]);

/** Andrew's monotone chain; returns a counter-clockwise ring without repeated endpoints. */
export function convexHull(points: Iterable<Column>): Array<[number, number]> {
  const sorted = [...new Map([...points].map(p => [`${p[0]},${p[1]}`,p] as const)).values()]
    .sort((a,b) => a[0]-b[0] || a[1]-b[1]);
  if (sorted.length < 3) return sorted.map(([x,z]) => [x,z]);
  const half = (items: Column[]) => {
    const ring: Column[] = [];
    for (const p of items) {
      while (ring.length >= 2 && cross(ring[ring.length-2]!,ring[ring.length-1]!,p) <= 0) ring.pop();
      ring.push(p);
    }
    ring.pop();
    return ring;
  };
  return [...half(sorted),...half([...sorted].reverse())].map(([x,z]) => [x,z]);
}

const area = (a: Column, b: Column, c: Column) => Math.abs(cross(a,b,c))/2;

/** Visvalingam: repeatedly drop the vertex whose removal changes the outline least. */
export function simplifyRing(ring: Array<[number, number]>, limit: number): Array<[number, number]> {
  const kept = ring.map(point => [...point] as [number, number]);
  while (kept.length > Math.max(3,limit)) {
    let best = 0, smallest = Infinity;
    for (let n=0; n<kept.length; n++) {
      const size = area(kept[(n+kept.length-1)%kept.length]!,kept[n]!,kept[(n+1)%kept.length]!);
      if (size < smallest) { smallest = size; best = n; }
    }
    kept.splice(best,1);
  }
  return kept;
}

function centreline(columns: Column[], heights: Map<number,number>, key: (x:number,z:number) => number): Footprint["centre"] {
  if (columns.length < 2) return [];
  let mx = 0, mz = 0;
  for (const [x,z] of columns) { mx += x; mz += z; }
  mx /= columns.length; mz /= columns.length;
  let sxx = 0, szz = 0, sxz = 0;
  for (const [x,z] of columns) { sxx += (x-mx)**2; szz += (z-mz)**2; sxz += (x-mx)*(z-mz); }
  const angle = Math.atan2(2*sxz,sxx-szz)/2, ax = Math.cos(angle), az = Math.sin(angle);
  const t = columns.map(([x,z]) => (x-mx)*ax+(z-mz)*az);
  const lo = Math.min(...t), hi = Math.max(...t);
  const step = Math.max(4,Math.ceil((hi-lo)/(MAX_CENTRE-1)));
  const bins = new Map<number,{ x:number,y:number,z:number,n:number }>();
  columns.forEach(([x,z],n) => {
    const bin = Math.floor((t[n]!-lo)/step), at = bins.get(bin) ?? { x:0,y:0,z:0,n:0 };
    at.x += x+0.5; at.z += z+0.5; at.y += heights.get(key(x,z)) ?? 0; at.n++;
    bins.set(bin,at);
  });
  return [...bins.entries()].sort((a,b) => a[0]-b[0]).slice(0,MAX_CENTRE)
    .map(([,at]) => [Math.round(at.x/at.n),Math.round(at.y/at.n),Math.round(at.z/at.n)]);
}

export function footprintOf(mask: ReadonlyArray<{ position: readonly [number, number, number]; state: string }>): Footprint {
  const blocks = mask.filter(b => !/^minecraft:(?:cave_|void_)?air(?:\[|$)/.test(b.state));
  if (!blocks.length) throw new RangeError("A footprint needs at least one block");
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const SPAN = 60_000_001, OFFSET = 30_000_000;
  const key = (x: number, z: number) => (x+OFFSET)*SPAN+(z+OFFSET);
  const top = new Map<number,number>();
  const columns = new Map<number,Column>();
  for (const { position: [x,y,z] } of blocks) {
    x0 = Math.min(x0,x); x1 = Math.max(x1,x); y0 = Math.min(y0,y); y1 = Math.max(y1,y);
    z0 = Math.min(z0,z); z1 = Math.max(z1,z);
    const k = key(x,z);
    columns.set(k,[x,z]);
    top.set(k,Math.max(top.get(k) ?? -Infinity,y));
  }
  const cells = [...columns.values()];
  const corners = cells.flatMap(([x,z]) => [[x,z],[x+1,z],[x,z+1],[x+1,z+1]] as Column[]);
  let hull = convexHull(corners);
  if (hull.length < 3) hull = [[x0,z0],[x1+1,z0],[x1+1,z1+1],[x0,z1+1]];
  hull = simplifyRing(hull,MAX_HULL);
  const length = Math.max(x1-x0,z1-z0)+1, width = Math.min(x1-x0,z1-z0)+1;
  return { x0,x1,y0,y1,z0,z1,blocks:blocks.length,hull,
    centre:length >= 12 && length >= width*3 ? centreline(cells,top,key) : [], materials:materialsOf(blocks) };
}
