import { randomUUID } from "node:crypto";
import type { GeneratedPlan, Selection, SiteSurvey } from "@festas/city-planner";
import { analyzeSpatialContext, type SpatialSummary } from "@festas/world-brain";
import {
  PhysicalProjectSchema, TerrainSnapshotSchema, VolumeSnapshotSchema,
  type ArchitecturalCharter, type PhysicalProject, type Position, type SnapshotBounds
} from "@festas/shared";
import { cellOrigin, CELL_SIZE, surveyCell, type CellSurvey } from "./architect-city.js";
import type { CityArchitect } from "./architect-loop.js";

export function within(bounds: SnapshotBounds, p: Position) {
  return p.every((v, axis) => Number.isSafeInteger(v) && v >= bounds.min[axis] && v <= bounds.max[axis]);
}

function checkSnapshot(snapshot: { bounds: SnapshotBounds; capturedAt: string }, bounds: SnapshotBounds) {
  const age = Date.now() - Date.parse(snapshot.capturedAt);
  if (!(age >= 0 && age <= 5000) || bounds.world !== snapshot.bounds.world ||
      bounds.min.some((n, i) => n !== snapshot.bounds.min[i] || bounds.max[i] !== snapshot.bounds.max[i]))
    throw new Error("Stale or mismatched project snapshot");
}

export async function actionAllowed(reader: Pick<CityArchitect, "snapshot">, bounds: SnapshotBounds, p: Position,
  operation: "frontier" | "action_claim" | "assist" | "inscribe" | "relocate" = "action_claim",
  action?: { material: string; lines?: string[] }) {
  if (!within(bounds, p)) return false;
  const snapshot = await reader.snapshot(operation, p, p, TerrainSnapshotSchema, action);
  checkSnapshot(snapshot, { world: bounds.world, min: p, max: p });
  return snapshot.columns.length === 1 && snapshot.columns[0].surfaceY === p[1] && snapshot.columns[0].claim === "allowed";
}

export async function inspectSite(reader: Pick<CityArchitect, "snapshot">, bounds: SnapshotBounds, i: number, j: number,
  local: SiteSurvey, rim = false): Promise<{ land: CellSurvey; survey: SiteSurvey; spatial: SpatialSummary }> {
  const [x, z] = cellOrigin(i, j);
  const min: Position = [x, Math.max( bounds.min[1], local.elevation.median - 60), z];
  const max: Position = [x + CELL_SIZE - 1, Math.min(bounds.max[1], min[1] + 149), z + CELL_SIZE - 1];
  if (rim) {
    for (const axis of [0,2]) {
      min[axis] = Math.max(bounds.min[axis], min[axis]-1);
      max[axis] = Math.min(bounds.max[axis], max[axis]+1);
    }
    max[1] = Math.min(max[1], min[1]+134);
  }
  if (!within(bounds, min) || !within(bounds, max)) throw new Error("Parcel outside settlement");
  const terrain = await reader.snapshot("terrain", min, max, TerrainSnapshotSchema);
  const volume = await reader.snapshot("volume", min, max, VolumeSnapshotSchema);
  checkSnapshot(terrain, { world: bounds.world, min, max });
  checkSnapshot(volume, { world: bounds.world, min, max });
  if (terrain.claimRevision !== volume.claimRevision) throw new Error("Claim revision changed");
  const land = surveyCell(x, z, terrain.columns, volume);
  const heights = terrain.columns.map(c => c.surfaceY).sort((a,b) => a-b);
  const biomes = new Map<string, number>();
  for (const c of terrain.columns) biomes.set(c.biome, (biomes.get(c.biome) ?? 0) + 1);
  return { land, spatial: analyzeSpatialContext(terrain, volume), survey: {
    biomes: [...biomes].map(([name, columns]) => ({ name, columns })).sort((a,b) => b.columns-a.columns),
    waterPercent: Math.round(100 * terrain.columns.filter(c => c.waterY !== null).length / heights.length),
    elevation: { min: heights[0], median: heights[Math.floor(heights.length / 2)], max: heights.at(-1)! },
    woods: local.woods.filter(m => volume.palette.includes(m)), stones: local.stones.filter(m => volume.palette.includes(m))
  } };
}

/** Soft vegetation the survival queue clears by hand. Tree trunks and ground are never cleared. */
export const CLEARABLE = new Set(["short_grass", "tall_grass", "fern", "large_fern", "dandelion", "poppy",
  "blue_orchid", "allium", "azure_bluet", "red_tulip", "orange_tulip", "white_tulip", "pink_tulip", "oxeye_daisy",
  "cornflower", "lily_of_the_valley", "sunflower", "lilac", "rose_bush", "peony", "dead_bush", "moss_carpet",
  "pink_petals", "bush", "firefly_bush", "leaf_litter", "short_dry_grass", "tall_dry_grass", "wildflowers",
  "snow", "oak_leaves", "spruce_leaves", "birch_leaves", "jungle_leaves", "acacia_leaves", "dark_oak_leaves",
  "mangrove_leaves", "cherry_leaves", "pale_oak_leaves", "azalea_leaves", "flowering_azalea_leaves"]);
const free = (name: string | undefined) => name === "minecraft:air" ||
  !!name?.startsWith("minecraft:") && CLEARABLE.has(name.slice(10));
export const FOUNDATION_GROUND: ReadonlySet<string> = new Set(["grass_block", "dirt", "coarse_dirt",
  "rooted_dirt", "podzol", "moss_block", "stone", "andesite", "granite", "diorite", "tuff", "sand", "gravel"]);

export type SiteRejection = "footprint" | "slope" | "stair" | "entrance" | "street" | "occupied" | "palette";

/** Fit the plan at the best of several offsets. North/west streets are best-effort; the entrance path is required. */
export function siteProject(land: CellSurvey, plan: GeneratedPlan, selection: Selection,
  charter: ArchitecturalCharter, mode: PhysicalProject["mode"], i: number, j: number,
  why?: (reason: SiteRejection) => void, setting?: "lanterns" | "courtyard" | "avenue"): PhysicalProject | undefined {
  const reasons = new Map<SiteRejection, number>();
  const center = [Math.floor((CELL_SIZE - plan.width) / 2), Math.floor((CELL_SIZE - plan.depth) / 2)];
  const offsets: [number, number][] = [[0, 0]];
  for (let r = 1; r <= 4; r++) for (const [a, b] of [[r,0],[-r,0],[0,r],[0,-r],[r,r],[-r,-r],[r,-r],[-r,r]]) offsets.push([a, b]);
  for (const [dx, dz] of offsets) {
    const x0 = center[0] + dx, z0 = center[1] + dz;
    if (x0 < 2 || z0 < 2 || x0 + plan.width > CELL_SIZE || z0 + plan.depth > CELL_SIZE) continue;
    const result = fit(land, plan, selection, charter, mode, i, j, x0, z0, setting);
    if (typeof result !== "string") return result;
    reasons.set(result, (reasons.get(result) ?? 0) + 1);
  }
  if (why) why([...reasons].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "footprint");
}

function fit(land: CellSurvey, plan: GeneratedPlan, selection: Selection, charter: ArchitecturalCharter,
  mode: PhysicalProject["mode"], i: number, j: number, x0: number, z0: number,
  setting?: "lanterns" | "courtyard" | "avenue"): PhysicalProject | SiteRejection {
  const { road, light } = charter.eraPalettes[selection.era];
  const street = selection.palette.includes(road) ? road : selection.palette[0];
  const blocks: PhysicalProject["blocks"] = [];
  const roads: Position[] = [];
  const ground = (x: number, z: number) => {
    const column = land.column(x, z);
    if (!column.claimAllowed || column.artificial || column.water || column.ground === undefined) return;
    const y = column.ground;
    const material = land.materialAt(land.originX + x, y, land.originZ + z);
    if (!material?.startsWith("minecraft:") || !FOUNDATION_GROUND.has(material.slice(10))) return;
    return y;
  };
  const clear = (x: number, z: number, from: number, to: number) => {
    for (let h = from; h <= to; h++) if (!free(land.materialAt(land.originX + x, h, land.originZ + z))) return false;
    return true;
  };
  const entrance = x0 + Math.floor(plan.width / 2);
  const base: number[] = [];
  for (let x = x0; x < x0 + plan.width; x++) for (let z = z0; z < z0 + plan.depth; z++) {
    const y = ground(x, z);
    if (y === undefined) return "footprint";
    base.push(y);
  }
  const floor = Math.max(...base) + 1;
  if (floor - Math.min(...base) > 3) return "slope";
  const origin: Position = [land.originX + x0, floor, land.originZ + z0];
  function fill(x: number, z: number, y: number, state: string) {
    const bottom = ground(x, z);
    if (bottom === undefined || y <= bottom || y > bottom + 3) return false;
    for (let h = bottom + 1; h <= y; h++)
      blocks.push({ position: [land.originX + x, h, land.originZ + z], state });
    return true;
  }
  const accent = selection.palette[0];
  const alternate = selection.palette[1];
  for (const { position: [x,y,z], state: original } of plan.blocks) {
    const state = selection.reuse && alternate && y > 0
      ? original === accent ? alternate : original === alternate ? accent : original
      : original;
    if (!selection.palette.includes(state)) return "palette";
    if (!y) {
      if (!fill(x0 + x, z0 + z, floor, state)) return "footprint";
    } else blocks.push({ position: [origin[0] + x, floor + y, origin[2] + z], state });
  }
  // A permanent service stair reaches the low eave without pathfinder digging or pillaring.
  const eave = Math.max(...plan.blocks.filter(b => b.position[0] === 0 && b.position[2] === 0)
    .map(b => b.position[1]));
  for (let k = 0; !setting && k < eave; k++) {
    const x = x0 - 1, z = z0 + k;
    const bottom = ground(x, z);
    const top = floor + eave - k - 1;
    if (bottom === undefined || bottom >= top || (k === eave - 1 && top !== bottom + 1)) return "stair";
    for (let h = bottom + 1; h <= top; h++)
      blocks.push({ position: [land.originX + x, h, land.originZ + z], state: accent });
  }
  let previous: number | undefined;
  for (let k = 1; k < z0; k++) {
    const y = ground(entrance, k);
    if (y === undefined || (previous !== undefined && Math.abs(previous - y) > 1) ||
        !clear(entrance, k, y + 1, y + 3) || !fill(entrance, k, y + 1, street)) return "entrance";
    previous = y;
    roads.push([land.originX + entrance, y + 1, land.originZ + k]);
  }
  if (!roads.length || Math.abs(roads.at(-1)![1] - floor) > 1) return "entrance";
  const occupied = new Set(blocks.map(b => String(b.position)));
  let edge = 0;
  for (const [dx, dz] of [[1, 0], [0, 1]]) {
    for (let k = dx ? 0 : 1; k < CELL_SIZE; k++) {
      const x = k * dx, z = k * dz, y = ground(x, z);
      if (y === undefined || occupied.has(String([land.originX + x, y + 1, land.originZ + z])) ||
          !clear(x, z, y + 1, y + 2) || !fill(x, z, y + 1, street)) continue;
      roads.push([land.originX + x, y + 1, land.originZ + z]);
      edge++;
    }
  }
  if (edge < CELL_SIZE) return "street";
  const lamp = ground(2,2);
  if (lamp !== undefined && clear(2, 2, lamp + 1, lamp + 3) && !occupied.has(String([land.originX + 2, lamp + 1, land.originZ + 2]))) {
    if (!roads.some(r => r[0] === land.originX + 2 && r[2] === land.originZ + 2)) fill(2, 2, lamp + 1, street);
    blocks.push({ position: [land.originX + 2, lamp + 2, land.originZ + 2], state: light });
  }
  if (setting) {
    const used = new Set(blocks.map(b => `${b.position[0]},${b.position[2]}`));
    for (let z = z0 - 1; z >= 2; z--) for (const side of [-1, 1]) {
      const paving = setting === "courtyard" && z >= z0 - 3;
      if (!paving && (z0 - 1 - z) % (setting === "avenue" ? 4 : CELL_SIZE)) continue;
      const x = entrance + side, y = ground(x,z);
      if (y === undefined || used.has(`${land.originX+x},${land.originZ+z}`) || !clear(x,z,y+1,y+3)) continue;
      const path = ground(entrance,z);
      if (path !== y || !fill(x,z,y+1,paving ? street : alternate ?? accent)) continue;
      if (!paving || z === z0 - 3)
        blocks.push({ position: [land.originX+x,y+2,land.originZ+z], state: light });
    }
  }
  for (const { position } of blocks) if (!free(land.materialAt(...position))) return "occupied";
  return PhysicalProjectSchema.parse({ version: 1, id: randomUUID(), schematic: plan.id, purpose: selection.purpose,
    mode, i, j, origin, blocks, roads });
}
