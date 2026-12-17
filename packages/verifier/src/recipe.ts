import type { Position } from "@festas/shared";

type Block = { position: Position; state: string };
type View = Map<string, { depth: number; name: string }>;

/** Orthographic depth buffers looking from north, south, west, east and above. */
function project(blocks: Block[]): View[] {
  const views: View[] = Array.from({ length: 5 }, () => new Map());
  for (const { position: [x, y, z], state } of blocks) {
    const name = state.split("[", 1)[0].replace(/^minecraft:/, "");
    if (["air", "cave_air", "void_air"].includes(name)) continue;
    const pixel = (view: number, u: number, v: number, depth: number) => {
      const key = `${u},${v}`;
      if ((views[view].get(key)?.depth ?? Infinity) > depth) views[view].set(key, { depth, name });
    };
    pixel(0, x, y, z);
    pixel(1, x, y, -z);
    pixel(2, z, y, x);
    pixel(3, z, y, -x);
    pixel(4, x, z, -y);
  }
  return views;
}

export function elevations(blocks: Block[]) {
  const [north,,west] = project(blocks);
  const legend: string[] = [];
  const draw = (view: View, axis: 0 | 2) => {
    const width = Math.max(...blocks.map(b => b.position[axis])) + 1;
    const top = Math.max(...blocks.map(b => b.position[1]));
    if (!(width >= 1 && width <= 32 && top >= 0 && top < 32)) throw new Error("Invalid elevation");
    return Array.from({length: top+1}, (_, row) => Array.from({length: width}, (_, col) => {
      const pixel = view.get(`${col},${top-row}`);
      if (!pixel) return ".";
      if (!legend.includes(pixel.name)) legend.push(pixel.name);
      return String.fromCharCode(65 + legend.indexOf(pixel.name));
    }).join(""));
  };
  return { front: draw(north,0), side: draw(west,2), legend };
}

export function visionScore(blocks: Block[], observed: (p: Position) => string | undefined): number {
  if (!blocks.length) return 0;
  const min = [...blocks[0].position], max = [...min];
  for (const { position } of blocks) {
    for (let i = 0; i < 3; i++) {
      if (!Number.isSafeInteger(position[i])) return 0;
      min[i] = Math.min(min[i], position[i]);
      max[i] = Math.max(max[i], position[i]);
    }
  }
  if (max.some((n, i) => n - min[i] >= 32)) return 0;
  // Scan the entire envelope, including intentional voids such as windows.
  const actual: Block[] = [];
  for (let x = min[0]; x <= max[0]; x++) for (let y = min[1]; y <= max[1]; y++) for (let z = min[2]; z <= max[2]; z++) {
    const position: Position = [x, y, z];
    const state = observed(position);
    if (state) actual.push({ position, state });
  }
  const expected = project(blocks), seen = project(actual);
  let matches = 0, pixels = 0;
  for (const [i, view] of expected.entries()) {
    for (const key of new Set([...view.keys(), ...seen[i].keys()])) {
      const a = view.get(key), b = seen[i].get(key);
      if (a && b && a.depth === b.depth && a.name === b.name) matches++;
      pixels++;
    }
  }
  return pixels ? matches / pixels : 0;
}

/** Check the generated local model and return a bottom-up, face-supported placement order. */
export function checkRecipe(blocks: Block[], width: number, depth: number, wallHeight: number, rise: number): Block[] {
  if (![width, depth, wallHeight, rise].every(Number.isInteger) ||
      width < 5 || width > 11 || depth < 5 || depth > 11 || wallHeight < 3 || wallHeight > 5 || rise < 0 || rise > 6) {
    throw new Error("Invalid recipe dimensions");
  }
  const occupied = new Map<string, Block>();
  const layers = Array.from({ length: wallHeight + rise + 2 }, (): Block[] => []);
  for (const block of blocks) {
    const [x, y, z] = block.position;
    if (!block.position.every(Number.isInteger) || x < 0 || x >= width || z < 0 || z >= depth ||
      !layers[y] || occupied.has(block.position.join())) throw new Error("Invalid recipe volume");
    occupied.set(block.position.join(), block);
    layers[y].push(block);
  }
  const middle = Math.floor(width / 2);
  for (let z = 0; z <= Math.floor(depth / 2); z++) {
    if (occupied.has(`${middle},1,${z}`) || occupied.has(`${middle},2,${z}`)) throw new Error("Blocked entrance");
  }
  const [north, , west, , top] = project(blocks);
  const lintel = north.get(`${middle},3`);
  if (!lintel || (north.get(`${middle},1`)?.depth ?? Infinity) <= lintel.depth ||
      (north.get(`${middle},2`)?.depth ?? Infinity) <= lintel.depth) throw new Error("No visible north doorway");
  if (layers[0].length !== width * depth || top.size !== width * depth ||
      [...top.values()].some(pixel => -pixel.depth <= wallHeight) ||
      !layers.at(-1)?.length || north.size < width * 3 || west.size < depth * 3) {
    throw new Error("Incomplete foundation, roof or facade silhouette");
  }
  const ordered: Block[] = [];
  for (const [y, layer] of layers.entries()) {
    const pending = new Set(layer);
    while (pending.size) {
      const before = pending.size;
      for (const block of pending) {
        const [x, , z] = block.position;
        if (y && !occupied.has(`${x},${y - 1},${z}`) &&
            ![[x - 1, z], [x + 1, z], [x, z - 1], [x, z + 1]].some(([a, b]) => {
              const neighbor = occupied.get(`${a},${y},${b}`);
              return neighbor && !pending.has(neighbor);
            })) continue;
        pending.delete(block);
        ordered.push(block);
      }
      if (pending.size === before) throw new Error("Unsupported recipe component");
    }
  }
  return ordered;
}
