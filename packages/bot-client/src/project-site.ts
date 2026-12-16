import { randomUUID } from "node:crypto";
import type { GeneratedPlan, Selection, SiteSurvey } from "@festas/city-planner";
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
  operation: "frontier" | "action_claim" | "assist" | "inscribe" = "action_claim",
  action?: { material: string; lines?: string[] }) {
  if (!within(bounds, p)) return false;
  const snapshot = await reader.snapshot(operation, p, p, TerrainSnapshotSchema, action);
  checkSnapshot(snapshot, { world: bounds.world, min: p, max: p });
  return snapshot.columns.length === 1 && snapshot.columns[0].surfaceY === p[1] && snapshot.columns[0].claim === "allowed";
}

export async function inspectSite(reader: Pick<CityArchitect, "snapshot">, bounds: SnapshotBounds, i: number, j: number,
  local: SiteSurvey, rim = false): Promise<{ land: CellSurvey; survey: SiteSurvey }> {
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
  return { land, survey: {
    biomes: [...biomes].map(([name, columns]) => ({ name, columns })).sort((a,b) => b.columns-a.columns),
    waterPercent: Math.round(100 * terrain.columns.filter(c => c.waterY !== null).length / heights.length),
    elevation: { min: heights[0], median: heights[Math.floor(heights.length / 2)], max: heights.at(-1)! },
    woods: local.woods.filter(m => volume.palette.includes(m)), stones: local.stones.filter(m => volume.palette.includes(m))
  } };
}

/** One shared street along each north/west edge. Adjacent cells meet without placing into each other. */
export function siteProject(land: CellSurvey, plan: GeneratedPlan, selection: Selection,
  charter: ArchitecturalCharter, mode: PhysicalProject["mode"], i: number, j: number): PhysicalProject | undefined {
  const { road, light } = charter.eraPalettes[selection.era];
  const street = selection.palette.includes(road) ? road : selection.palette[0];
  const blocks: PhysicalProject["blocks"] = [];
  const roads: Position[] = [];
  const ground = (x: number, z: number) => {
    const column = land.column(x, z);
    if (!column.claimAllowed || column.artificial || column.water || column.ground === undefined) return;
    const y = column.ground;
    const material = land.materialAt(land.originX + x, y, land.originZ + z);
    if (!material || !/^minecraft:(grass_block|dirt|coarse_dirt|podzol|stone|andesite|granite|diorite|sand|gravel)$/.test(material)) return;
    return y;
  };
  const x0 = Math.floor((CELL_SIZE - plan.width) / 2);
  const z0 = Math.floor((CELL_SIZE - plan.depth) / 2);
  const entrance = x0 + Math.floor(plan.width / 2);
  const base: number[] = [];
  for (let x = x0; x < x0 + plan.width; x++) for (let z = z0; z < z0 + plan.depth; z++) {
    const y = ground(x, z);
    if (y === undefined) return;
    base.push(y);
  }
  const floor = Math.max(...base) + 1;
  if (floor - Math.min(...base) > 3) return;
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
    if (!selection.palette.includes(state)) return;
    if (!y) {
      if (!fill(x0 + x, z0 + z, floor, state)) return;
    } else blocks.push({ position: [origin[0] + x, floor + y, origin[2] + z], state });
  }
  // A permanent service stair reaches the low eave without pathfinder digging or pillaring.
  const eave = Math.max(...plan.blocks.filter(b => b.position[0] === 0 && b.position[2] === 0)
    .map(b => b.position[1]));
  for (let k = 0; k < eave; k++) {
    const x = x0 - 1, z = z0 + k;
    const bottom = ground(x, z);
    const top = floor + eave - k - 1;
    if (bottom === undefined || bottom >= top || (k === eave - 1 && top !== bottom + 1)) return;
    for (let h = bottom + 1; h <= top; h++)
      blocks.push({ position: [land.originX + x, h, land.originZ + z], state: accent });
  }
  for (const [dx, dz, length] of [[1,0,CELL_SIZE], [0,1,CELL_SIZE], [0,1,z0]]) {
    let previous: number | undefined;
    for (let k = dx ? 0 : 1; k < length; k++) {
      const x = length === z0 ? entrance : k * dx, z = k * dz;
      const y = ground(x,z);
      if (y === undefined || (previous !== undefined && Math.abs(previous - y) > 1)) return;
      previous = y;
      if (!fill(x,z,y + 1,street)) return;
      roads.push([land.originX + x, y + 1, land.originZ + z]);
    }
  }
  if (Math.abs(roads.at(-1)![1] - floor) > 1) return;
  const lamp = ground(2,2);
  if (lamp === undefined || !fill(2,2,lamp + 1,street)) return;
  blocks.push({ position: [land.originX + 2, lamp + 2, land.originZ + 2], state: light });
  for (const { position } of blocks) {
    const before = land.materialAt(...position);
    if (!before || !/^minecraft:(air|short_grass|fern|dandelion|poppy)$/.test(before)) return;
  }
  return PhysicalProjectSchema.parse({ version: 1, id: randomUUID(), schematic: plan.id, purpose: selection.purpose,
    mode, i, j, origin, blocks, roads });
}
