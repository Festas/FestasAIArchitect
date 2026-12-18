import { collision, GARDEN_PLANTS, GARDEN_SOILS, validateState, type ValidatedState } from "@festas/city-planner";
import { MinHeap } from "@festas/verifier";
import { validMaterialState, type Position3, type Voxel, type VoxelPlan } from "./geometry.js";

type Point = [number, number, number];
const horizontal = [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]];
const faces = [...horizontal,[0,1,0],[0,-1,0]];
type Field = ReturnType<typeof field>;

function field(blocks: readonly Voxel[]) {
  const states = new Map<string, ValidatedState | null>();
  const cells = new Map<string, { position: Position3; data: ValidatedState }>();
  const seen = new Set<string>();
  let duplicatePositions = 0, malformedStates = 0;
  for (const { position, state } of blocks) {
    const key = String(position);
    if (seen.has(key)) duplicatePositions++;
    seen.add(key);
    if (!position.every(Number.isSafeInteger)) { malformedStates++; continue; }
    if (state === "minecraft:air") continue;
    if (!states.has(state)) {
      try { states.set(state, validMaterialState(state) ? validateState(state) : null); }
      catch { states.set(state, null); }
    }
    const data = states.get(state);
    if (data) cells.set(key, { position, data });
    else malformedStates++;
  }
  const at = (x: number, y: number, z: number) => cells.get(`${x},${y},${z}`)?.data;
  const ladder = (x: number, y: number, z: number) => at(x,y,z)?.name === "minecraft:ladder";
  const open = (x: number, y: number, z: number) => {
    const data = at(x,y,z);
    return !data || data.name.endsWith("_door") || data.name === "minecraft:ladder" || !collision(data).length;
  };
  const stand = (x: number, y: number, z: number) => {
    if (!open(x,y,z) || !open(x,y+1,z)) return false;
    const floor = at(x,y-1,z);
    if (ladder(x,y,z) || ladder(x,y-1,z)) return true;
    return !!floor && !/(_door|_fence|_wall|_pane|lantern|chain|iron_bars)$/.test(floor.name) &&
      collision(floor).some(([x0,,z0,x1,top,z1]) => top >= .5 && top <= 1 && x1-x0 >= .5 && z1-z0 >= .5);
  };
  return { cells, seen, at, ladder, open, stand, duplicatePositions, malformedStates };
}

/** Feet, not a height map: several walkable floors and ladder links may share the same x/z. */
function route(map: Field, start: Point, goal: Point): Point[] | undefined {
  if (!map.stand(...start) || !map.stand(...goal)) return;
  const heap = new MinHeap();
  const cost = new Map([[String(start), 0]]);
  const previous = new Map<string, Point>();
  heap.push({ position: start, cost: 0, estimate: 0 });
  while (heap.size) {
    const node = heap.pop()!, p = node.position;
    const [x,y,z] = p;
    if (node.cost !== cost.get(String(p))) continue;
    if (x === goal[0] && y === goal[1] && z === goal[2]) {
      const path: Point[] = [];
      for (let step: Point | undefined = p; step; step = previous.get(String(step))) path.push(step);
      return path.reverse();
    }
    const visit = (q: Point, distance: number) => {
      const key = String(q), next = node.cost + distance;
      if (next >= (cost.get(key) ?? Infinity) || !map.stand(...q)) return;
      if (q[1] > y && !map.open(x,y+2,z) || q[1] < y && !map.open(q[0],y+1,q[2])) return;
      cost.set(key, next);
      previous.set(key, p);
      const estimate = Math.abs(q[0]-goal[0]) + Math.abs(q[1]-goal[1]) + Math.abs(q[2]-goal[2]);
      heap.push({ position: q, cost: next, estimate });
    };
    for (const [dx,,dz] of horizontal) for (const dy of [0,-1,1]) visit([x+dx,y+dy,z+dz], 1+Math.abs(dy));
    if (map.ladder(x,y,z)) visit([x,y+1,z], 1);
    if (map.ladder(x,y-1,z)) visit([x,y-1,z], 1);
  }
}

export function walkPath(plan: VoxelPlan, from: Point, to: Point) {
  return route(field(plan.blocks), from, to);
}

function lighting(map: Field) {
  const lit = new Map<string, number>();
  const queue: [number, number, number, number][] = [];
  const floors: Point[] = [];
  const bounds = [Infinity,Infinity,Infinity], max = [-Infinity,-Infinity,-Infinity];
  for (const { position, data } of map.cells.values()) {
    const [x,y,z] = position;
    if (map.stand(x,y+1,z)) floors.push([x,y+1,z]);
    for (let i = 0; i < 3; i++) {
      bounds[i] = Math.min(bounds[i], position[i]);
      max[i] = Math.max(max[i], position[i]);
    }
    if (/(lantern|torch|glowstone|shroomlight|froglight)$/.test(data.name)) {
      queue.push([x,y,z,data.name.includes("soul_") ? 10 : data.name.endsWith("torch") ? 14 : 15]);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const [x,y,z,l] = queue[i];
    if (l <= 1) continue;
    for (const [a,b,c] of faces) {
      const u = x+a, v = y+b, w = z+c, key = `${u},${v},${w}`;
      if (u < bounds[0] || u > max[0] || v < bounds[1] || v > max[1]+1 || w < bounds[2] || w > max[2] ||
          (lit.get(key) ?? 0) >= l-1 || !map.open(u,v,w) && !map.at(u,v,w)?.name.includes("glass")) continue;
      lit.set(key, l-1);
      queue.push([u,v,w,l-1]);
    }
  }
  const darkWalkable = floors.reduce((n,p) => n + Number(!lit.has(String(p))), 0);
  return { darkWalkable, walkable: floors.length, floors };
}

export interface InspectionOptions {
  allowFloating?: boolean;
  requireGroundContact?: boolean;
  ground?: (x: number, z: number) => number | undefined;
  routes?: [Point, Point][];
  circulation?: "interior" | "through";
  reference?: readonly Voxel[];
}

export function inspectVoxelPlan(plan: VoxelPlan, options: InspectionOptions = {}) {
  const map = field(plan.blocks);
  let { malformedStates, duplicatePositions } = map;
  let orientationMismatches = 0;
  // Compare authored geometry only. Crop age, open doors and powered states change during play.
  for (const {position,state} of options.reference ?? []) {
    if (!state.includes("[")) continue;
    const actual = map.at(...position);
    if (!actual || !state.startsWith(actual.name+"[")) continue;
    for (const [,key,value] of state.matchAll(/[\[,](facing|axis|half|hinge|type|shape|hanging|north|south|east|west)=([a-z0-9_]+)/g)) {
      if (actual.properties[key] !== value) { orientationMismatches++; break; }
    }
  }
  const visited = new Set<string>();
  const components: { count: number; anchored: boolean }[] = [];
  for (const [key, { position, data }] of map.cells) {
    const [x,y,z] = position;
    if (data.name.endsWith("_door")) {
      const other = map.at(x,y+(data.properties.half === "lower" ? 1 : -1),z);
      if (!other || other.name !== data.name || other.properties.half === data.properties.half ||
          ["hinge", "facing", "open"].some(k => other.properties[k] !== data.properties[k])) malformedStates++;
    }
    if (/:(wheat|carrots|potatoes)$/.test(data.name) && map.at(x,y-1,z)?.name !== "minecraft:farmland") malformedStates++;
    if (GARDEN_PLANTS.has(data.name.slice(10))) {
      const below = map.at(x,y-1,z);
      if (data.properties.half === "upper") {
        if (below?.name !== data.name || below.properties.half !== "lower") malformedStates++;
      } else {
        // Terrain outside the observed mask is checked by the live placer.
        if (below ? !GARDEN_SOILS.has(below.name.slice(10)) : map.seen.has(`${x},${y-1},${z}`)) malformedStates++;
        const above = map.at(x,y+1,z);
        if (data.properties.half === "lower" && (above?.name !== data.name || above.properties.half !== "upper")) malformedStates++;
      }
    }
    if (data.name.endsWith("_fence")) {
      for (const [dir, dx, dz] of [["north",0,-1],["east",1,0],["south",0,1],["west",-1,0]] as const) {
        if (data.properties[dir] === "true" && !map.at(x+dx,y,z+dz)) malformedStates++;
      }
    }
    if (visited.has(key)) continue;
    const stack = [position];
    visited.add(key);
    let count = 0, anchored = false;
    while (stack.length) {
      const [u,v,w] = stack.pop()!;
      const height = options.ground ? options.ground(u,w) : 0;
      if (height !== undefined && (v === height || v === height+1)) anchored = true;
      count++;
      for (const [a,b,c] of faces) {
        const neighbor = `${u+a},${v+b},${w+c}`;
        if (visited.has(neighbor)) continue;
        const next = map.cells.get(neighbor);
        if (next) { visited.add(neighbor); stack.push(next.position); }
      }
    }
    components.push({ count, anchored });
  }
  components.sort((a,b) => b.count - a.count);
  const unsupported = options.allowFloating ? components.slice(1) : components.filter(c => !c.anchored);
  const unsupportedBlocks = unsupported.reduce((sum,c) => sum + c.count, 0);
  const { floors,walkable,darkWalkable } = lighting(map);
  const routes = [...(options.routes ?? [])];
  if (options.circulation && floors.length > 1) {
    const entrance = floors.find(p => map.at(...p)?.name.endsWith("_door"));
    const first = entrance ?? floors[0];
    const eligible = options.circulation === "through" ? floors : floors.filter(([x,y,z]) =>
      Math.abs(y-first[1]) <= 1 && [2,3,4,5,6].some(n => map.at(x,y+n,z)));
    const distance = (p: Point) => Math.abs(p[0]-first[0])+Math.abs(p[2]-first[2]);
    const last = eligible.reduce((best,p) => distance(p)>distance(best) ? p : best,first);
    if (last !== first) routes.push([first,last]);
  }
  const failedRoutes = routes.filter(([a,b]) => !route(map,a,b)).length;
  const issues: string[] = [];
  if (!map.cells.size) issues.push("no_structure");
  if (duplicatePositions) issues.push("duplicate_positions");
  if (malformedStates) issues.push("malformed_block_states");
  if (orientationMismatches) issues.push("orientation_mismatch");
  if (unsupportedBlocks) issues.push("unsupported_blocks");
  if (unsupported.length && components.length > 1) issues.push("isolated_components");
  if (options.requireGroundContact && !components.some(c => c.anchored)) issues.push("no_ground_contact");
  if (failedRoutes) issues.push("blocked_routes");
  if (plan.dimensions.y > 6 * Math.max(plan.dimensions.x, plan.dimensions.z)) issues.push("slenderness");
  return { passed: !issues.length, blockCount: plan.blocks.length, duplicatePositions, malformedStates, orientationMismatches, unsupportedBlocks,
    isolatedComponents: unsupported.length, failedRoutes, issues, darkWalkable, walkable, routes:routes.length };
}

export type VoxelIntegrityReport = ReturnType<typeof inspectVoxelPlan>;
