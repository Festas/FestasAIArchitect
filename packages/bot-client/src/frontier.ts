import { randomUUID } from "node:crypto";
import { PhysicalProjectSchema, type PhysicalProject, type Position } from "@festas/shared";
import type { CellSurvey } from "./architect-city.js";

export function signLines(town: string, era: string, purpose: string, ordinal: number) {
  const name = town.replace(/[^A-Za-z0-9ÄÖÜäöüß -]/g, "").trim().slice(0, 15) || "Talstadt";
  const label = new Map([
    ["road", "Fernweg"], ["bridge", "Talbrücke"], ["starter_depot", "Gründerlager"],
    ["workshop", "Werkstatt"], ["civic", "Stadthalle"], ["warehouse", "Speicher"],
    ["harbor", "Hafen"], ["outpost", "Aussenposten"], ["gate", "Stadttor"]
  ]).get(purpose) ?? "Heim";
  return [name, `${label} ${ordinal}`.slice(0, 15), era.replaceAll("_", " ").slice(0, 15),
    purpose === "bridge" ? "Ufer vereint" : purpose === "road" ? "Zum neuen Tal" : "Hier wuchs Rat"];
}

/** Continue the north/west street grid from the shared corner, never replace water. */
export function frontierRoad(land: CellSurvey, i: number, j: number, state: string,
  town: string, mode: PhysicalProject["mode"], reverseX: boolean, reverseZ: boolean) {
  const roads: Position[] = [];
  let water = false;
  for (const axis of [0, 2]) {
    let last: number | undefined;
    for (let n = 0; n < 20; n++) {
      const k = (axis === 0 ? reverseX : reverseZ) ? 19 - n : n;
      const x = axis === 0 ? k : 0, z = axis === 2 ? k : 0;
      const c = land.column(x, z);
      if (!c.claimAllowed || c.artificial) return;
      const a = land.originX + x, b = land.originZ + z;
      let y = c.ground;
      if (c.water) {
        water = true;
        for (let h = land.maxY; h >= land.minY; h--) {
          if (land.materialAt(a,h,b) === "minecraft:water") { y = h; break; }
        }
      }
      if (y === undefined || (last !== undefined && Math.abs(last-y) > 1)) return;
      const surface = y;
      if (![1,2,3].every(d => land.materialAt(a,surface+d,b) === "minecraft:air")) return;
      if (axis === 0 || k !== 0) roads.push([a,y+1,b]);
      last = y;
    }
  }
  const route = water ? "bridge" : "road";
  return PhysicalProjectSchema.parse({
    version: 1, id: randomUUID(), mode, schematic: `route-${route}`, purpose: route, route, town,
    i, j, origin: roads[0], roads, blocks: roads.map(position => ({position, state}))
  });
}

/** Only fill newly exposed one-block gaps with solid, natural backing. Never excavate a conflict. */
export function inspectBuilt(job: PhysicalProject, land: CellSurvey) {
  const expected = new Set(job.blocks.map(b => String(b.position)));
  const missing = job.blocks.filter(b => land.materialAt(...b.position) !== b.state);
  const repairs = new Map<string, PhysicalProject["blocks"][number]>();
  for (const { position: [x,y,z], state } of job.blocks) {
    const below: Position = [x,y-1,z];
    if (expected.has(String(below)) || land.materialAt(...below) !== "minecraft:air") continue;
    if (!/^minecraft:(stone|dirt|grass_block|gravel|sand|andesite|granite|diorite)$/.test(land.materialAt(x,y-2,z) ?? "")) continue;
    const col = land.column(x-land.originX,z-land.originZ);
    if (!col.claimAllowed || col.water || state.endsWith("torch") || state.endsWith("lantern")) continue;
    if ([[-1,0],[1,0],[0,-1],[0,1]].some(([dx,dz]) =>
      /^minecraft:(stone|dirt|grass_block|gravel|sand)$/.test(land.materialAt(x+dx,y-1,z+dz) ?? ""))) {
      repairs.set(String(below), {position: below, state});
    }
  }
  const gaps = [...repairs.values()].slice(0, Math.min(32, 4096-job.blocks.length));
  const repairable = missing.some(b => land.materialAt(...b.position) === "minecraft:air") || gaps.length > 0;
  const retry = repairable && (job.repair ?? 0) < 2
    ? PhysicalProjectSchema.parse({...job, id: randomUUID(), repair: (job.repair ?? 0)+1, blocks: [...gaps,...job.blocks]})
    : undefined;
  return { success: !missing.length && !repairs.size, retry };
}
