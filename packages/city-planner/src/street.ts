import { z } from "zod";
import { finalize, FLOWERS, Grid, hash, type Props } from "./voxel-kit.js";
import { SIDES, type Side } from "./town.js";

/**
 * Deterministic street, plaza and park cells (20x20) that follow the surveyed terrain column by column:
 * paving with frayed edges and slab ramps, spurs to every front door, lamp posts, benches, verge trees,
 * flowers; the plaza gets a village lime tree with a ring bench and market stalls.
 */
export const STREET_CELL = 20;
const C = 9;
/** Column codes: "0".."X" ground offset -20..+20 from the origin height, "~" water, "#" keep (tree, building). */
export const GROUND_CODES = 41;
export const StreetRecipeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  kind: z.enum(["plaza", "main", "lane", "park"]),
  name: z.string().trim().min(1).max(28),
  links: z.array(z.enum(["n", "e", "s", "w"])).max(4),
  gates: z.array(z.enum(["n", "e", "s", "w"])).max(4),
  wood: z.enum(["oak", "spruce", "dark_oak", "birch"]),
  stone: z.enum(["cobblestone", "stone_bricks", "sandstone", "mud_bricks", "deepslate_bricks"]),
  ground: z.string().length(STREET_CELL * STREET_CELL).regex(/^[0-9:;<=>?@A-X~#]+$/),
  seed: z.int().min(0).max(2_147_483_647)
});
export type StreetRecipe = z.infer<typeof StreetRecipeSchema>;

export function encodeGround(height: (x: number, z: number) => number | "water" | "keep") {
  let out = "";
  for (let z = 0; z < STREET_CELL; z++) for (let x = 0; x < STREET_CELL; x++) {
    const h = height(x, z);
    out += h === "water" ? "~" : h === "keep" || Math.abs(h) > 20 ? "#" : String.fromCharCode(48 + h + 20);
  }
  return out;
}

const PAVING: Record<StreetRecipe["stone"], [string, number][]> = {
  cobblestone: [["cobblestone", 5], ["stone_bricks", 2], ["andesite", 2], ["mossy_cobblestone", 1], ["gravel", 1]],
  stone_bricks: [["stone_bricks", 5], ["cracked_stone_bricks", 1], ["mossy_stone_bricks", 1], ["andesite", 2], ["cobblestone", 1]],
  sandstone: [["smooth_sandstone", 4], ["sandstone", 3], ["packed_mud", 1], ["gravel", 1]],
  mud_bricks: [["packed_mud", 4], ["mud_bricks", 3], ["coarse_dirt", 1], ["gravel", 1]],
  deepslate_bricks: [["cobbled_deepslate", 3], ["stone_bricks", 3], ["andesite", 2], ["cobblestone", 2]]
};
const LANE: [string, number][] = [["dirt_path", 6], ["gravel", 2], ["coarse_dirt", 2], ["packed_mud", 1]];
const PARK: [string, number][] = [["gravel", 5], ["dirt_path", 2], ["coarse_dirt", 1]];
const SLAB: Record<string, string> = { cobblestone: "cobblestone_slab", stone_bricks: "stone_brick_slab", andesite: "andesite_slab",
  mossy_cobblestone: "mossy_cobblestone_slab", mossy_stone_bricks: "mossy_stone_brick_slab", smooth_sandstone: "smooth_sandstone_slab",
  sandstone: "sandstone_slab", mud_bricks: "mud_brick_slab", cobbled_deepslate: "cobbled_deepslate_slab" };

const pick = (list: [string, number][], r: number) => {
  let t = r * list.reduce((s, [, w]) => s + w, 0);
  for (const [name, w] of list) if ((t -= w) < 0) return name;
  return list[0][0];
};

export function generateStreet(recipe: StreetRecipe) {
  const r = StreetRecipeSchema.parse(recipe);
  const seed = r.seed;
  const g = new Grid();
  const code = (x: number, z: number) => x < 0 || z < 0 || x >= STREET_CELL || z >= STREET_CELL ? "#" : r.ground[z * STREET_CELL + x];
  const usable = (x: number, z: number) => !"~#".includes(code(x, z));
  const gy = (x: number, z: number) => code(x, z).charCodeAt(0) - 68;
  const main = r.kind === "main" || r.kind === "plaza";
  const hw = main ? 2 : 1;
  // Road mask: hub plus arms to linked sides; narrower spurs to every front door.
  const road = new Map<string, "road" | "spur">();
  const mark = (x: number, z: number, kind: "road" | "spur") => {
    if (x < 0 || z < 0 || x >= STREET_CELL || z >= STREET_CELL || !usable(x, z)) return;
    if (road.get(`${x},${z}`) !== "road") road.set(`${x},${z}`, kind);
  };
  const arm = (side: Side, width: number, kind: "road" | "spur", wobble: boolean) => {
    for (let t = 0; t <= C + 1; t++) {
      const off = wobble && t >= 3 && t <= 7 ? Math.round(Math.sin(seed % 7 + t * 0.7)) : 0;
      for (let w = -width; w <= width; w++) {
        const a = C + w + off;
        if (side === "n") mark(a, t, kind); else if (side === "s") mark(a, STREET_CELL - 1 - t, kind);
        else if (side === "w") mark(t, a, kind); else mark(STREET_CELL - 1 - t, a, kind);
      }
    }
  };
  if (r.kind === "plaza") {
    for (let x = 1; x < STREET_CELL - 1; x++) for (let z = 1; z < STREET_CELL - 1; z++) {
      if (Math.hypot(x - C, z - C) <= 9.2) mark(x, z, "road");
    }
  }
  const hub = r.links.length + r.gates.length > 2 ? hw + 1 : hw;
  for (let x = C - hub; x <= C + hub; x++) for (let z = C - hub; z <= C + hub; z++) {
    if (Math.abs(x - C) + Math.abs(z - C) <= hub * 2 - (hub > 1 ? 1 : 0)) mark(x, z, r.kind === "park" ? "spur" : "road");
  }
  for (const side of r.links) arm(side, r.kind === "park" ? 1 : hw, r.kind === "park" ? "spur" : "road", r.kind === "lane");
  for (const side of r.gates) arm(side, 1, "spur", false);
  const isRoad = (x: number, z: number) => road.has(`${x},${z}`);
  // Paving, frayed at the edges so the road blends into the meadow like a worn path.
  g.group = "paving";
  const palette = r.kind === "park" ? PARK : r.kind === "lane" ? LANE : PAVING[r.stone];
  for (const [k, kind] of road) {
    const [x, z] = k.split(",").map(Number);
    const edge = SIDES.some(s => { const [a, b] = s === "n" ? [0, -1] : s === "s" ? [0, 1] : s === "e" ? [1, 0] : [-1, 0]; return !isRoad(x + a, z + b); });
    const roll = hash(seed, 11, x, z);
    const material = kind === "spur" ? pick(LANE, roll)
      : edge && roll < 0.35 ? pick(main ? [["gravel", 2], ["coarse_dirt", 1], ["dirt_path", 2]] : [["coarse_dirt", 1], ["grass_block", 1]], hash(seed, 12, x, z))
      : pick(palette, roll);
    g.set(x, gy(x, z), z, material, material === "grass_block" ? { snowy: "false" } : {});
  }
  // Gentle ramps: a slab on the lower paving where the road climbs exactly one block.
  if (main) for (const k of road.keys()) {
    const [x, z] = k.split(",").map(Number);
    const here = g.get(x, gy(x, z), z);
    const slab = here && SLAB[here.name];
    if (!slab) continue;
    if (SIDES.some(s => { const [a, b] = s === "n" ? [0, -1] : s === "s" ? [0, 1] : s === "e" ? [1, 0] : [-1, 0];
      return isRoad(x + a, z + b) && gy(x + a, z + b) === gy(x, z) + 1; })) g.set(x, gy(x, z) + 1, z, slab, { type: "bottom" });
  }
  const verge = (x: number, z: number) => usable(x, z) && !isRoad(x, z) && !g.get(x, gy(x, z) + 1, z);
  const fence = `${r.wood}_fence`;
  g.group = "furniture";
  const lamp = (x: number, z: number) => {
    if (!verge(x, z)) return;
    const y = gy(x, z);
    if (main) g.set(x, y + 1, z, r.stone === "sandstone" ? "sandstone_wall" : "cobblestone_wall");
    else g.set(x, y + 1, z, fence);
    g.set(x, y + 2, z, fence);
    g.set(x, y + 3, z, "lantern", { hanging: "false", waterlogged: "false" });
  };
  const bench = (x: number, z: number, away: "north" | "south" | "east" | "west") => {
    const [dx, dz] = away === "north" || away === "south" ? [1, 0] : [0, 1];
    if (!verge(x, z) || !verge(x + dx, z + dz) || gy(x, z) !== gy(x + dx, z + dz)) return;
    for (const [a, b] of [[x, z], [x + dx, z + dz]]) g.set(a, gy(a, b) + 1, b, `${r.wood}_stairs`, { facing: away, half: "bottom", waterlogged: "false" });
  };
  // Lamp posts at the hub corner and along each arm, alternating sides; benches face the road.
  const awayOf: Record<Side, ["north" | "south" | "east" | "west", "north" | "south" | "east" | "west"]> =
    { n: ["west", "east"], s: ["west", "east"], e: ["north", "south"], w: ["north", "south"] };
  if (r.kind !== "park") lamp(C + hub + 1, C + hub + 1);
  for (const [n, side] of r.links.entries()) {
    const flip = (n + seed) % 2 ? 1 : -1, d = hw + 1;
    const t = 4, u = 7;
    const at = (along: number, across: number): [number, number] =>
      side === "n" ? [C + across, along] : side === "s" ? [C + across, STREET_CELL - 1 - along] : side === "w" ? [along, C + across] : [STREET_CELL - 1 - along, C + across];
    if (r.kind !== "park" || n === 0) lamp(...at(t, flip * d));
    if (main || r.kind === "park") {
      const [bx, bz] = at(u, -flip * (d + (r.kind === "plaza" ? 0 : 0)));
      bench(bx, bz, awayOf[side][flip > 0 ? 0 : 1]);
    }
  }
  if (r.kind === "plaza") {
    // The village lime: trunk, a broad crown and a ring bench around a flowered planter.
    const y = gy(C, C);
    if (usable(C, C)) {
      for (let x = C - 2; x <= C + 2; x++) for (let z = C - 2; z <= C + 2; z++) {
        const ring = Math.max(Math.abs(x - C), Math.abs(z - C));
        if (ring === 2 && usable(x, z)) {
          const facing = Math.abs(x - C) >= Math.abs(z - C) ? (x > C ? "west" : "east") : (z > C ? "north" : "south");
          g.set(x, gy(x, z) + 1, z, "stone_brick_stairs", { facing, half: "bottom", waterlogged: "false" });
        } else if (ring === 1 && usable(x, z)) {
          g.set(x, gy(x, z), z, "grass_block", { snowy: "false" });
          if (hash(seed, 30, x, z) < 0.6) g.set(x, gy(x, z) + 1, z, FLOWERS[Math.floor(hash(seed, 31, x, z) * FLOWERS.length)]);
        }
      }
      g.set(C, y, C, "grass_block", { snowy: "false" });
      g.group = "green";
      for (let h = 1; h <= 6; h++) g.set(C, y + h, C, "oak_log", { axis: "y" });
      crown(g, C, y + 5, C, 3, "oak_leaves", seed, STREET_CELL);
      g.group = "furniture";
    }
    // Market stalls with striped awnings on the free diagonals.
    const corners: [number, number][] = [[4, 4], [13, 4], [4, 13], [13, 13]];
    for (const [n, [sx, sz]] of corners.entries()) {
      if (hash(seed, 40, n) > 0.7) continue;
      const cells: [number, number][] = [];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 2; b++) cells.push([sx + a, sz + b]);
      if (!cells.every(([a, b]) => usable(a, b) && gy(a, b) === gy(sx, sz))) continue;
      const y = gy(sx, sz);
      for (const [a, b] of [[sx, sz], [sx + 2, sz], [sx, sz + 1], [sx + 2, sz + 1]]) { g.set(a, y + 1, b, fence); g.set(a, y + 2, b, fence); }
      for (const [a, b] of cells) g.set(a, y + 3, b, (a - sx) % 2 ? "white_wool" : "red_wool");
      g.set(sx + 1, y + 1, sz + 1, `${r.wood}_slab`, { type: "top", waterlogged: "false" });
      g.set(sx + 1, y + 1, sz, "hay_block", { axis: "y" });
      g.set(sx + 1, y + 2, sz + 1, "lantern", { hanging: "true", waterlogged: "false" });
      g.clear(sx + 1, sx + 1, y + 2, y + 2, sz + 1, sz + 1);
      g.set(sx + 1, y + 2, sz, "flower_pot");
    }
    for (const [x, z] of [[2, 9], [17, 9], [9, 2], [9, 17]] as [number, number][]) if (!isRoad(x, z) || r.kind === "plaza") {
      const free = usable(x, z) && !g.get(x, gy(x, z) + 1, z);
      if (free) { const y = gy(x, z); g.set(x, y + 1, z, "cobblestone_wall"); g.set(x, y + 2, z, fence); g.set(x, y + 3, z, "lantern", { hanging: "false", waterlogged: "false" }); }
    }
  }
  // Verge greenery: a tree per open quadrant, hedges and flowers; parks are planted densely.
  g.group = "green";
  const quadrants: [number, number][] = [[3, 3], [16, 3], [3, 16], [16, 16]];
  for (const [n, [qx, qz]] of quadrants.entries()) {
    const chance = r.kind === "park" ? 0.95 : r.kind === "plaza" ? 0.5 : 0.55;
    if (hash(seed, 50, n) > chance) continue;
    let clear = true;
    for (let x = qx - 2; x <= qx + 2 && clear; x++) for (let z = qz - 2; z <= qz + 2; z++) if (isRoad(x, z) || !usable(x, z)) { clear = false; break; }
    if (!clear || g.get(qx, gy(qx, qz) + 1, qz)) continue;
    const y = gy(qx, qz), wood = r.wood === "spruce" ? "spruce" : hash(seed, 51, n) < 0.3 ? "birch" : r.wood === "dark_oak" ? "dark_oak" : "oak";
    const height = 4 + Math.floor(hash(seed, 52, n) * 2);
    for (let h = 1; h <= height; h++) g.set(qx, y + h, qz, `${wood}_log`, { axis: "y" });
    if (wood === "spruce") {
      for (let h = 2; h <= height + 1; h++) {
        const rad = Math.max(0, Math.min(2, Math.floor((height + 2 - h) / 2)));
        for (let a = -rad; a <= rad; a++) for (let b = -rad; b <= rad; b++) {
          if (Math.abs(a) + Math.abs(b) <= rad + (rad > 1 ? 0 : 1)) g.fill(qx + a, y + h, qz + b, "spruce_leaves", { persistent: "true", distance: "1", waterlogged: "false" });
        }
      }
      g.set(qx, y + height + 2, qz, "spruce_leaves", { persistent: "true", distance: "1", waterlogged: "false" });
    } else crown(g, qx, y + height - 1, qz, 2, `${wood}_leaves`, seed + n, STREET_CELL);
  }
  for (let x = 0; x < STREET_CELL; x++) for (let z = 0; z < STREET_CELL; z++) {
    if (!verge(x, z) || code(x, z) === "#") continue;
    const roll = hash(seed, 60, x, z), density = r.kind === "park" ? 4 : 1;
    const nearRoad = SIDES.some(s => { const [a, b] = s === "n" ? [0, -1] : s === "s" ? [0, 1] : s === "e" ? [1, 0] : [-1, 0]; return isRoad(x + a, z + b); });
    if (r.kind === "park" && !nearRoad && (x === 1 || z === 1 || x === STREET_CELL - 2 || z === STREET_CELL - 2) && roll < 0.7) {
      g.set(x, gy(x, z) + 1, z, hash(seed, 61, x, z) < 0.5 ? "azalea_leaves" : "oak_leaves", { persistent: "true", distance: "1", waterlogged: "false" });
    } else if (roll < 0.06 * density) {
      g.set(x, gy(x, z) + 1, z, FLOWERS[Math.floor(hash(seed, 62, x, z) * FLOWERS.length)]);
    } else if (roll < 0.075 * density && !nearRoad) {
      g.set(x, gy(x, z) + 1, z, "oak_leaves", { persistent: "true", distance: "1", waterlogged: "false" });
    }
  }
  const fin = finalize(g, 0, STREET_CELL, STREET_CELL);
  const phases = fin.phases(["paving", "furniture", "green"], 1_500);
  const onRoad = [...road.keys()].map(k => k.split(",").map(Number) as [number, number])
    .sort(([a, b], [c, d]) => Math.hypot(a - C, b - C) - Math.hypot(c - C, d - C));
  const stances = onRoad.filter(([x, z]) => !g.get(x, gy(x, z) + 1, z) && !g.get(x, gy(x, z) + 2, z))
    .filter((_, n) => n % 7 === 0).slice(0, 12).map(([x, z]) => [x, gy(x, z), z] as [number, number, number]);
  const signSpot = [[C + hub + 1, C - hub - 1], [C - hub - 1, C + hub + 1], [C - hub - 1, C - hub - 1]]
    .find(([x, z]) => verge(x, z) && isRoad(x - Math.sign(x - C), z)) ?? [C + hub + 1, C - hub - 1];
  const [tx, tz] = signSpot, fx = tx - Math.sign(tx - C);
  return {
    recipe: r, rotation: 0 as const, width: STREET_CELL, depth: STREET_CELL, height: fin.height, blocks: fin.blocks, phases,
    stances, gate: stances[0] ?? [C, usable(C, C) ? gy(C, C) : 0, C] as [number, number, number],
    sign: { target: [tx, gy(tx, tz) + 1, tz] as [number, number, number], feet: [fx, gy(fx, tz) + 1, tz] as [number, number, number] },
    variant: `${r.kind}-${r.links.join("")}-${r.gates.join("")}`, columns: [...road.keys()]
  };
}

function crown(g: Grid, cx: number, cy: number, cz: number, radius: number, leaves: string, seed: number, limit: number) {
  const props: Props = { persistent: "true", distance: "1", waterlogged: "false" };
  for (let a = -radius; a <= radius; a++) for (let b = -1; b <= 2; b++) for (let c = -radius; c <= radius; c++) {
    const x = cx + a, z = cz + c;
    if (x < 0 || z < 0 || x >= limit || z >= limit) continue;
    const d = Math.hypot(a, b * 1.3, c);
    if (d <= radius + 0.3 && (d < radius - 0.4 || hash(seed, 70, a, b, c) < 0.7)) g.fill(x, cy + b, z, leaves, props);
  }
}
