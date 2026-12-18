import { createHash } from "node:crypto";
import { z } from "zod";
import {
  blueprintPackageSchema,
  blockNameSchema,
  blockStateSchema,
  positionSchema,
  SnapshotBoundsSchema,
  TerrainSnapshotSchema,
  VolumeSnapshotSchema,
  materialForState,
  type BlueprintPackage,
  type Position,
  type Rotation,
  type SnapshotBounds,
  type TerrainSnapshot,
  type VolumeSnapshot,
} from "@festas/shared";

export { checkRecipe, elevations, visionScore } from "./recipe.js";

const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const hashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const MAX_OPERATIONS = 65_536;
const MAX_REPORT_ISSUES = 256;
const MAX_APPROVAL_TTL_MS = 5 * 60_000;
const MAX_LIVE_SNAPSHOT_AGE_MS = 5_000;
const MAX_WORLD_SNAPSHOT_AGE_MS = 60_000;
const MAX_ENTRANCES = 128;
const pathDirections = [
  { x: 0, z: -1, facing: "north" },
  { x: 1, z: 0, facing: "east" },
  { x: 0, z: 1, facing: "south" },
  { x: -1, z: 0, facing: "west" },
] as const;
const airStates = new Set(["minecraft:air", "minecraft:cave_air", "minecraft:void_air"]);
const forbiddenBlocks = new Set([
  "minecraft:tnt", "minecraft:tnt_minecart", "minecraft:lava", "minecraft:lava_cauldron", "minecraft:lava_bucket",
  "minecraft:fire", "minecraft:soul_fire", "minecraft:flint_and_steel", "minecraft:fire_charge",
  "minecraft:command_block", "minecraft:repeating_command_block", "minecraft:chain_command_block",
  "minecraft:command_block_minecart", "minecraft:end_crystal", "minecraft:structure_block", "minecraft:structure_void",
  "minecraft:jigsaw", "minecraft:barrier", "minecraft:bedrock", "minecraft:spawner", "minecraft:trial_spawner",
  "minecraft:reinforced_deepslate", "minecraft:end_portal", "minecraft:end_portal_frame", "minecraft:end_gateway",
  "minecraft:nether_portal", "minecraft:respawn_anchor", "minecraft:campfire", "minecraft:soul_campfire",
  "minecraft:magma_block", "minecraft:wither_rose", "minecraft:powder_snow", "minecraft:powder_snow_cauldron",
]);
const nonSolidSuffixes = [
  "_button", "_carpet", "_door", "_fence", "_fence_gate", "_flower", "_glass_pane", "_hanging_sign", "_head",
  "_leaves", "_pressure_plate", "_rail", "_sapling", "_sign", "_slab", "_stairs", "_torch", "_trapdoor", "_wall",
];
const nonSolidBlocks = new Set([
  "minecraft:air", "minecraft:cave_air", "minecraft:void_air", "minecraft:water", "minecraft:lava",
  "minecraft:grass", "minecraft:short_grass", "minecraft:tall_grass", "minecraft:fern", "minecraft:large_fern",
  "minecraft:dead_bush", "minecraft:vine", "minecraft:glow_lichen", "minecraft:snow",
]);
const unstableSupport = /(?:sand|red_sand|gravel|(?:white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black)_concrete_powder|(?:chipped_|damaged_)?anvil|dragon_egg|pointed_dripstone)$/;

const verifierOperationSchema = z.strictObject({
  sequence: z.int().nonnegative(),
  position: positionSchema,
  support: positionSchema.nullable(),
  expectedCells: z.array(z.strictObject({
    position: positionSchema,
    expectedBefore: blockStateSchema,
    desiredAfter: blockStateSchema,
  })).max(4),
  expectedBefore: blockStateSchema,
  desiredAfter: blockStateSchema,
  purpose: z.enum(["structure", "foundation", "grading", "path", "scaffold", "scaffold_removal"]),
});

export const VerifierJobSchema = z.strictObject({
  schemaVersion: z.literal(2),
  jobId: uuid,
  projectId: uuid,
  planHash: hashSchema,
  snapshotId: uuid,
  claimRevision: z.string().min(1).max(128),
  templateId: z.string().min(1).max(128),
  templateHash: hashSchema,
  bounds: z.object({
    world: z.string().min(1).max(128),
    min: positionSchema,
    max: positionSchema,
  }).strict(),
  anchor: positionSchema,
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  palette: z.record(blockNameSchema, blockNameSchema).refine(value => Object.keys(value).length <= 256),
  supportBlocks: z.array(blockNameSchema).max(256).refine(values => new Set(values).size === values.length),
  operations: z.array(verifierOperationSchema).max(MAX_OPERATIONS),
  repairIteration: z.int().min(0).max(2),
  approvalExpiresAt: timestamp,
}).superRefine((job, context) => {
  const inside = (position: Position) => inBounds(job.bounds, position);
  for (let axis = 0; axis < 3; axis += 1) {
    if (job.bounds.min[axis] > job.bounds.max[axis]) {
      context.addIssue({ code: "custom", message: "Invalid job bounds", path: ["bounds", "min", axis] });
    }
  }
  job.operations.forEach((operation, index) => {
    if (operation.sequence !== index) {
      context.addIssue({ code: "custom", message: "Operations must be contiguous and ordered", path: ["operations", index, "sequence"] });
    }
    if (!inside(operation.position) || (operation.support && !inside(operation.support))) {
      context.addIssue({ code: "custom", message: "Operation or support is outside job bounds", path: ["operations", index] });
    }
    if (operation.expectedBefore === operation.desiredAfter) {
      context.addIssue({ code: "custom", message: "Operation must change the expected block state", path: ["operations", index] });
    }
    const sideEffectPositions = new Set<string>();
    operation.expectedCells.forEach((cell, cellIndex) => {
      const key = positionKey(cell.position);
      if (!inside(cell.position) || cell.expectedBefore !== "minecraft:air"
          || cell.expectedBefore === cell.desiredAfter || key === positionKey(operation.position)
          || sideEffectPositions.has(key)) {
        context.addIssue({ code: "custom", message: "Invalid or duplicate multi-block side effect", path: ["operations", index, "expectedCells", cellIndex] });
      }
      sideEffectPositions.add(key);
    });
    if (operation.purpose === "scaffold_removal") {
      if (operation.expectedBefore !== "minecraft:scaffolding" || operation.desiredAfter !== "minecraft:air"
          || operation.support !== null) {
        context.addIssue({ code: "custom", message: "Invalid temporary scaffold removal", path: ["operations", index] });
      }
    } else if (operation.expectedBefore !== "minecraft:air" || !operation.support
        || manhattan(operation.position, operation.support) !== 1) {
      context.addIssue({ code: "custom", message: "Placements require air and a face-adjacent support", path: ["operations", index] });
    }
  });
});

export const VerifierReportSchema = z.strictObject({
  schemaVersion: z.literal(2),
  jobId: uuid,
  planHash: hashSchema,
  snapshotId: uuid,
  claimRevision: z.string().min(1).max(128),
  passed: z.boolean(),
  issues: z.array(z.strictObject({
    code: z.string().min(1).max(64),
    message: z.string().max(512),
    position: positionSchema.nullable(),
  })).max(MAX_REPORT_ISSUES),
  materials: z.record(blockNameSchema, z.int().nonnegative()).refine(value => Object.keys(value).length <= 256),
}).superRefine((report, context) => {
  if (report.passed !== (report.issues.length === 0)) {
    context.addIssue({ code: "custom", message: "A report passes only when it has no issues", path: ["passed"] });
  }
});

export const VerifierApprovalSchema = z.strictObject({
  schemaVersion: z.literal(2),
  jobId: uuid,
  planHash: hashSchema,
  snapshotId: uuid,
  claimRevision: z.string().min(1).max(128),
  templateHash: hashSchema,
  actorId: z.string().min(1).max(128),
  expiresAt: timestamp,
});

const verifierInputSchema = z.strictObject({
  blueprint: blueprintPackageSchema,
  templateBytes: z.strictObject({
    blueprint: z.instanceof(Uint8Array),
    model: z.instanceof(Uint8Array),
  }).refine(files => files.blueprint.byteLength + files.model.byteLength <= 2 * 1024 * 1024),
  terrain: TerrainSnapshotSchema,
  volume: VolumeSnapshotSchema,
  jobId: uuid,
  projectId: uuid,
  templateId: z.string().min(1).max(128),
  anchor: positionSchema,
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  palette: z.record(blockNameSchema, blockNameSchema).refine(value => Object.keys(value).length <= 256),
  allowedBlocks: z.array(blockNameSchema).min(1).max(256).refine(values => new Set(values).size === values.length),
  supportBlocks: z.array(blockNameSchema).min(1).max(256).refine(values => new Set(values).size === values.length),
  roadStates: z.array(blockStateSchema).min(1).max(256),
  roadTargets: z.array(positionSchema).min(1).max(4096),
  inventory: z.record(blockNameSchema, z.int().nonnegative().max(MAX_OPERATIONS)).refine(value => Object.keys(value).length <= 256),
  foundationState: blockStateSchema,
  pathState: blockStateSchema,
  now: timestamp,
  actorId: z.string().min(1).max(128),
  repairIteration: z.int().min(0).max(2).default(0),
  maxFoundationDepth: z.int().nonnegative().max(16).default(4),
  approvalTtlMs: z.int().positive().max(MAX_APPROVAL_TTL_MS).default(MAX_APPROVAL_TTL_MS),
});
const verifierInputMetadataSchema = verifierInputSchema.extend({
  terrain: z.unknown(),
  volume: z.unknown(),
});
const snapshotHeaderSchema = z.object({
  snapshotId: uuid,
  claimRevision: z.string().min(1).max(128),
  bounds: SnapshotBoundsSchema,
}).passthrough();

export type VerifierJob = z.infer<typeof VerifierJobSchema>;
export type VerifierReport = z.infer<typeof VerifierReportSchema>;
export type VerifierApproval = z.infer<typeof VerifierApprovalSchema>;
export type VerificationInput = z.input<typeof verifierInputSchema>;
type ParsedVerificationInput = z.output<typeof verifierInputMetadataSchema>;
export type VerificationResult = {
  job: VerifierJob;
  report: VerifierReport;
  approval: VerifierApproval | null;
};

type Operation = VerifierJob["operations"][number];
type OperationSideEffect = Operation["expectedCells"][number];
type Issue = VerifierReport["issues"][number];
type TerrainColumn = TerrainSnapshot["columns"][number];

function hash(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function hashTemplateBytes(files: { blueprint: Uint8Array; model: Uint8Array }): string {
  return createHash("sha256")
    .update("festasai:verifier-template-v2\0")
    .update(String(files.blueprint.byteLength)).update(":").update(files.blueprint).update("\0")
    .update(String(files.model.byteLength)).update(":").update(files.model)
    .digest("hex");
}

function canonicalize(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonicalize(record[key])}`).join(",")}}`;
}

function planHash(job: Omit<VerifierJob, "planHash" | "approvalExpiresAt"> & Partial<Pick<VerifierJob, "approvalExpiresAt">>): string {
  const { approvalExpiresAt: _approvalExpiresAt, ...content } = job;
  return hash(canonicalize(content));
}

function positionKey([x, y, z]: Position): string {
  return `${x},${y},${z}`;
}

function columnKey(x: number, z: number): string {
  return `${x},${z}`;
}

function rotatePosition([x, y, z]: Position, size: Position, rotation: Rotation): Position {
  switch (rotation) {
    case 0: return [x, y, z];
    case 90: return [size[2] - 1 - z, y, x];
    case 180: return [size[0] - 1 - x, y, size[2] - 1 - z];
    case 270: return [z, y, size[0] - 1 - x];
  }
}

function rotateFacing(facing: string, rotation: Rotation): string {
  const directions = pathDirections.map(direction => direction.facing);
  return directions[(directions.indexOf(facing as typeof directions[number]) + rotation / 90) % 4]!;
}

function rotateState(state: string, rotation: Rotation, replacements: Record<string, string>): string {
  const separator = state.indexOf("[");
  const sourceName = separator < 0 ? state : state.slice(0, separator);
  const name = replacements[sourceName] ?? sourceName;
  if (separator < 0 || rotation === 0) return name + (separator < 0 ? "" : state.slice(separator));
  const properties = Object.fromEntries(state.slice(separator + 1, -1).split(",").map(entry => {
    const equals = entry.indexOf("=");
    return [entry.slice(0, equals), entry.slice(equals + 1)];
  }));
  const rotated: Record<string, string> = {};
  for (const [key, value] of Object.entries(properties)) {
    const direction = pathDirections.find(item => item.facing === key);
    if (direction) {
      rotated[rotateFacing(key, rotation)] = value;
    } else if (key === "facing" && pathDirections.some(item => item.facing === value)) {
      rotated[key] = rotateFacing(value, rotation);
    } else if (key === "axis" && value !== "y" && rotation % 180 !== 0) {
      rotated[key] = value === "x" ? "z" : "x";
    } else if (key === "rotation") {
      rotated[key] = String((Number(value) + rotation / 90 * 4) % 16);
    } else if (key === "shape" || key === "orientation") {
      rotated[key] = value.split("_").map(part =>
        pathDirections.some(item => item.facing === part) ? rotateFacing(part, rotation) : part
      ).join("_");
    } else {
      rotated[key] = value;
    }
  }
  return `${name}[${Object.keys(rotated).sort().map(key => `${key}=${rotated[key]}`).join(",")}]`;
}

function inBounds(bounds: SnapshotBounds, [x, y, z]: Position): boolean {
  return x >= bounds.min[0] && x <= bounds.max[0]
    && y >= bounds.min[1] && y <= bounds.max[1]
    && z >= bounds.min[2] && z <= bounds.max[2];
}

function blockName(state: string): string {
  return state.split("[", 1)[0]!;
}

function stateProperties(state: string): string | undefined {
  const open = state.indexOf("[");
  if (open < 0) return undefined;
  const close = state.indexOf("]", open + 1);
  return close < 0 ? undefined : state.slice(open + 1, close);
}

function stateProperty(state: string, property: string): string | undefined {
  return stateProperties(state)?.split(",").find(entry => entry.startsWith(`${property}=`))?.slice(property.length + 1);
}

function voxelLocalPosition(size: Position, index: number): Position {
  return [
    index % size[0],
    Math.floor(index / (size[0] * size[2])),
    Math.floor(index / size[0]) % size[2],
  ];
}

function isAir(state: string | null): boolean {
  return state !== null && airStates.has(state);
}

function isSolidSupport(state: string | null, supportBlocks: ReadonlySet<string>): boolean {
  if (!state || isAir(state)) return false;
  const name = blockName(state);
  return supportBlocks.has(name) && !nonSolidBlocks.has(name)
    && !nonSolidSuffixes.some(suffix => name.endsWith(suffix))
    && !unstableSupport.test(name.slice("minecraft:".length))
    && name.startsWith("minecraft:") && !forbiddenBlocks.has(name);
}

function dimensions(bounds: SnapshotBounds): Position {
  return [
    bounds.max[0] - bounds.min[0] + 1,
    bounds.max[1] - bounds.min[1] + 1,
    bounds.max[2] - bounds.min[2] + 1,
  ];
}

function volumeState(volume: VolumeSnapshot, [x, y, z]: Position): string | null {
  if (!inBounds(volume.bounds, [x, y, z])) return null;
  const [minX, minY, minZ] = volume.bounds.min;
  const [, height, length] = dimensions(volume.bounds);
  const index = ((x - minX) * length + (z - minZ)) * height + (y - minY);
  const paletteIndex = volume.indices[index];
  return paletteIndex === undefined ? null : volume.palette[paletteIndex] ?? null;
}

function addPosition([x, y, z]: Position, dx: number, dy: number, dz: number): Position {
  return [x + dx, y + dy, z + dz];
}

function manhattan(left: Position, right: Position): number {
  return Math.abs(left[0] - right[0]) + Math.abs(left[1] - right[1]) + Math.abs(left[2] - right[2]);
}

function comparePositions(left: Position, right: Position): number {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function addIssue(issues: Issue[], code: string, message: string, position: Position | null = null): void {
  if (issues.length < MAX_REPORT_ISSUES - 1) {
    issues.push({ code, message, position });
  } else if (issues.length === MAX_REPORT_ISSUES - 1) {
    issues.push({ code: "ISSUE_LIMIT", message: "Further issues omitted; approval is blocked", position: null });
  }
}

type HeapEntry = { position: Position; cost: number; estimate: number };

export class MinHeap {
  private readonly entries: HeapEntry[] = [];

  push(entry: HeapEntry): void {
    this.entries.push(entry);
    let child = this.entries.length - 1;
    while (child > 0) {
      const parent = Math.floor((child - 1) / 2);
      if (this.compare(this.entries[parent]!, entry) <= 0) break;
      this.entries[child] = this.entries[parent]!;
      child = parent;
    }
    this.entries[child] = entry;
  }

  pop(): HeapEntry | undefined {
    const first = this.entries[0];
    const last = this.entries.pop();
    if (!first || !last || this.entries.length === 0) return first;
    let parent = 0;
    while (true) {
      const left = parent * 2 + 1;
      const right = left + 1;
      if (left >= this.entries.length) break;
      const child = right < this.entries.length && this.compare(this.entries[right]!, this.entries[left]!) < 0
        ? right : left;
      if (this.compare(last, this.entries[child]!) <= 0) break;
      this.entries[parent] = this.entries[child]!;
      parent = child;
    }
    this.entries[parent] = last;
    return first;
  }

  get size(): number {
    return this.entries.length;
  }

  private compare(left: HeapEntry, right: HeapEntry): number {
    return left.cost + left.estimate - right.cost - right.estimate
      || left.estimate - right.estimate
      || comparePositions(left.position, right.position);
  }
}

function findPath(
  start: Position,
  goals: readonly Position[],
  terrain: ReadonlyMap<string, TerrainColumn>,
  volume: VolumeSnapshot,
  virtual: ReadonlyMap<string, string>,
  pathState: string,
  supportBlocks: ReadonlySet<string>,
): Position[] | null {
  if (goals.length === 0) return null;
  const goalKeys = new Set(goals.map(([x, , z]) => columnKey(x, z)));
  const minGoalX = Math.min(...goals.map(goal => goal[0]));
  const maxGoalX = Math.max(...goals.map(goal => goal[0]));
  const minGoalZ = Math.min(...goals.map(goal => goal[2]));
  const maxGoalZ = Math.max(...goals.map(goal => goal[2]));
  const columnAt = (x: number, z: number) => terrain.get(columnKey(x, z));
  const canWalk = (x: number, z: number): Position | null => {
    const column = columnAt(x, z);
    if (!column || column.claim !== "allowed" || column.waterY !== null || column.slope > 1) return null;
    const foot: Position = [x, column.surfaceY + 1, z];
    const ground = volumeState(volume, [x, column.surfaceY, z]);
    const body = virtual.get(positionKey(foot)) ?? volumeState(volume, foot);
    const head = virtual.get(positionKey([x, column.surfaceY + 2, z]))
      ?? volumeState(volume, [x, column.surfaceY + 2, z]);
    const above = virtual.get(positionKey([x, column.surfaceY + 3, z]))
      ?? volumeState(volume, [x, column.surfaceY + 3, z]);
    if (!isSolidSupport(ground, supportBlocks) || (!isAir(body) && body !== pathState)
        || !isAir(head) || !isAir(above)) return null;
    return foot;
  };
  const startColumn = columnAt(start[0], start[2]);
  const startFoot = canWalk(start[0], start[2]);
  if (!startColumn || !startFoot || Math.abs(startFoot[1] - start[1]) > 1) return null;

  const heap = new MinHeap();
  const startKey = columnKey(start[0], start[2]);
  const costs = new Map<string, number>([[startKey, 0]]);
  const previous = new Map<string, string>();
  const positions = new Map<string, Position>([[startKey, startFoot]]);
  const heuristic = (position: Position) =>
    (Math.max(minGoalX - position[0], 0, position[0] - maxGoalX)
      + Math.max(minGoalZ - position[2], 0, position[2] - maxGoalZ)) * 10;
  heap.push({ position: startFoot, cost: 0, estimate: heuristic(startFoot) });
  let expanded = 0;
  let found: string | null = null;
  while (heap.size > 0 && expanded < 8192) {
    const current = heap.pop()!;
    const currentKey = columnKey(current.position[0], current.position[2]);
    if (current.cost !== costs.get(currentKey)) continue;
    expanded += 1;
    if (goalKeys.has(currentKey)) {
      found = currentKey;
      break;
    }
    for (const direction of pathDirections) {
      const next = canWalk(current.position[0] + direction.x, current.position[2] + direction.z);
      if (!next || Math.abs(next[1] - current.position[1]) > 1) continue;
      const nextKey = columnKey(next[0], next[2]);
      const cost = current.cost + 10 + Math.abs(next[1] - current.position[1]) * 2;
      if (cost >= (costs.get(nextKey) ?? Number.POSITIVE_INFINITY)) continue;
      costs.set(nextKey, cost);
      previous.set(nextKey, currentKey);
      positions.set(nextKey, next);
      heap.push({ position: next, cost, estimate: heuristic(next) });
    }
  }
  if (!found) return null;
  const route: Position[] = [];
  for (let key: string | undefined = found; key; key = previous.get(key)) {
    route.push(positions.get(key)!);
    if (key === startKey) break;
  }
  return route.reverse();
}

function getSupportPosition(
  position: Position,
  state: string,
  currentState: (position: Position) => string | null,
  supportBlocks: ReadonlySet<string>,
): Position | null {
  const name = blockName(state);
  const facing = stateProperties(state)?.split(",").find(part => part.startsWith("facing="))?.slice(7);
  if (facing && (name.includes("_wall_") || name.endsWith("_wall_sign") || name.endsWith("_wall_hanging_sign"))) {
    const direction = pathDirections.find(item => item.facing === facing);
    if (direction) {
      const contact = addPosition(position, -direction.x, 0, -direction.z);
      if (isSolidSupport(currentState(contact), supportBlocks)) return contact;
    }
  }
  const candidates = [
    addPosition(position, 0, -1, 0),
    ...pathDirections.map(direction => addPosition(position, direction.x, 0, direction.z)),
    addPosition(position, 0, 1, 0),
  ];
  return candidates.find(candidate => isSolidSupport(currentState(candidate), supportBlocks)) ?? null;
}

function assertJobHash(job: VerifierJob): void {
  const { planHash: _storedHash, approvalExpiresAt: _expiry, ...content } = job;
  if (job.planHash !== planHash(content)) throw new Error("Verifier plan hash does not match the job");
}

function templateBytesMatch(files: { blueprint: Uint8Array; model: Uint8Array }, blueprint: BlueprintPackage): boolean {
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const parsed = blueprintPackageSchema.parse({
      blueprint: JSON.parse(decoder.decode(files.blueprint)),
      model: JSON.parse(decoder.decode(files.model)),
    });
    const encoder = new TextEncoder();
    const canonicalBlueprint = encoder.encode(`${JSON.stringify(parsed.blueprint, null, 2)}\n`);
    const canonicalModel = encoder.encode(`${JSON.stringify(parsed.model)}\n`);
    return canonicalize(parsed) === canonicalize(blueprint)
      && Buffer.from(canonicalBlueprint).equals(Buffer.from(files.blueprint))
      && Buffer.from(canonicalModel).equals(Buffer.from(files.model));
  } catch {
    return false;
  }
}

function createResult(
  input: ParsedVerificationInput,
  metadata: { snapshotId: string; claimRevision: string; bounds: SnapshotBounds },
  operations: Operation[],
  materials: Record<string, number>,
  issues: Issue[],
): VerificationResult {
  const templateHash = hashTemplateBytes(input.templateBytes);
  const expiry = new Date(Date.parse(input.now) + input.approvalTtlMs).toISOString();
  const withoutHash = {
    schemaVersion: 2 as const,
    jobId: input.jobId,
    projectId: input.projectId,
    snapshotId: metadata.snapshotId,
    claimRevision: metadata.claimRevision,
    templateId: input.templateId,
    templateHash,
    bounds: metadata.bounds,
    anchor: input.anchor,
    rotation: input.rotation,
    palette: input.palette,
    supportBlocks: [...input.supportBlocks].sort(),
    operations,
    repairIteration: input.repairIteration,
  };
  const computedHash = planHash(withoutHash);
  const job = VerifierJobSchema.parse({
    ...withoutHash,
    planHash: computedHash,
    approvalExpiresAt: expiry,
  });
  const report = VerifierReportSchema.parse({
    schemaVersion: 2,
    jobId: job.jobId,
    planHash: job.planHash,
    snapshotId: job.snapshotId,
    claimRevision: job.claimRevision,
    passed: issues.length === 0,
    issues,
    materials: Object.fromEntries(Object.entries(materials)
      .sort(([left], [right]) => left.localeCompare(right)).slice(0, 256)),
  });
  const approval = report.passed
    ? VerifierApprovalSchema.parse({
      schemaVersion: 2,
      jobId: job.jobId,
      planHash: job.planHash,
      snapshotId: job.snapshotId,
      claimRevision: job.claimRevision,
      templateHash: job.templateHash,
      actorId: input.actorId,
      expiresAt: expiry,
    })
    : null;
  if (approval) assertJobHash(job);
  return { job, report, approval };
}

export function verifyPlan(inputValue: unknown): VerificationResult {
  const parsedInput = verifierInputMetadataSchema.parse(inputValue);
  const terrainHeader = snapshotHeaderSchema.parse(parsedInput.terrain);
  snapshotHeaderSchema.parse(parsedInput.volume);
  const terrainResult = TerrainSnapshotSchema.safeParse(parsedInput.terrain);
  const volumeResult = VolumeSnapshotSchema.safeParse(parsedInput.volume);
  if (!terrainResult.success || !volumeResult.success) {
    const issues: Issue[] = [];
    if (!terrainResult.success) {
      addIssue(issues, "INCOMPLETE_TERRAIN", "Terrain snapshot is incomplete or invalid");
    }
    if (!volumeResult.success) {
      addIssue(issues, "INCOMPLETE_VOLUME", "Volume snapshot is incomplete or invalid");
    }
    return createResult(
      parsedInput,
      { snapshotId: terrainHeader.snapshotId, claimRevision: terrainHeader.claimRevision, bounds: terrainHeader.bounds },
      [],
      {},
      issues,
    );
  }
  const input: ParsedVerificationInput & { terrain: TerrainSnapshot; volume: VolumeSnapshot } = {
    ...parsedInput,
    terrain: terrainResult.data,
    volume: volumeResult.data,
  };
  const blueprint = blueprintPackageSchema.parse(input.blueprint);
  const terrain = input.terrain;
  const volume = input.volume;
  const issues: Issue[] = [];
  const materials: Record<string, number> = {};
  if (!templateBytesMatch(input.templateBytes, blueprint)) {
    addIssue(issues, "TEMPLATE_BYTES_MISMATCH", "Expanded template does not match the hashed UTF-8 package bytes");
  }
  if (input.templateId !== blueprint.blueprint.id) {
    addIssue(issues, "TEMPLATE_ID_MISMATCH", "Job template ID does not match the parsed blueprint package");
  }
  const terrainColumns = new Map(terrain.columns.map(column => [columnKey(column.x, column.z), column]));
  const allowedBlocks = new Set(input.allowedBlocks);
  const supportBlocks = new Set(input.supportBlocks);
  const roadStates = new Set(input.roadStates);
  const virtual = new Map<string, string>();
  const operations: Operation[] = [];
  const structurePositions = new Set<string>();
  const occupiedColumns = new Set<string>();
  const scaffoldSupportByTarget = new Map<string, Position>();
  const scaffoldTowers = new Map<string, { position: Position; topY: number }>();
  const scaffoldPlacements: Position[] = [];
  const rotatedSize: Position = input.rotation % 180 === 0
    ? [...blueprint.model.size]
    : [blueprint.model.size[2], blueprint.model.size[1], blueprint.model.size[0]];
  const sourceToTarget = input.palette;

  const addPositionInBoundsIssue = (position: Position, code = "OUT_OF_BOUNDS") => {
    if (!inBounds(terrain.bounds, position) || !inBounds(volume.bounds, position)) {
      addIssue(issues, code, "Position is outside the captured snapshot bounds", position);
      return false;
    }
    return true;
  };
  const claimAt = (position: Position): TerrainColumn["claim"] =>
    terrainColumns.get(columnKey(position[0], position[2]))?.claim ?? "unknown";
  const currentState = (position: Position): string | null =>
    virtual.get(positionKey(position)) ?? volumeState(volume, position);
  const checkClaim = (position: Position) => {
    const claim = claimAt(position);
    if (claim !== "allowed") {
      addIssue(issues, claim === "protected" ? "CLAIM_PROTECTED" : "CLAIM_UNKNOWN",
        "Position is not confirmed as buildable", position);
      return false;
    }
    return true;
  };
  const allowedState = (state: string, position: Position) => {
    const name = blockName(state);
    if (!blockStateSchema.safeParse(state).success || !name.startsWith("minecraft:")
        || forbiddenBlocks.has(name) || !allowedBlocks.has(name)) {
      addIssue(issues, "BLOCK_NOT_ALLOWED", "Block is forbidden or absent from the configured whitelist", position);
      return false;
    }
    return true;
  };
  const reserveMaterial = (state: string) => {
    const { item, count } = materialForState(state);
    materials[item] = (materials[item] ?? 0) + count;
  };
  const addPlacement = (
    position: Position,
    desiredAfter: string,
    purpose: Operation["purpose"],
    support: Position | null,
    expectedBefore = "minecraft:air",
    expectedCells: OperationSideEffect[] = [],
  ): Operation | null => {
    if (operations.length >= MAX_OPERATIONS) {
      addIssue(issues, "OPERATION_LIMIT", "Expanded plan exceeds the operation limit", position);
      return null;
    }
    const inside = addPositionInBoundsIssue(position) && checkClaim(position);
    if (!inside) return null;
    if (support && (!addPositionInBoundsIssue(support) || !checkClaim(support) || manhattan(position, support) !== 1)) {
      addIssue(issues, "INVALID_SUPPORT", "Placement support must be an in-bounds face neighbor", position);
      return null;
    }
    if (purpose === "scaffold_removal") {
      if (currentState(position) !== expectedBefore || desiredAfter !== "minecraft:air" || support !== null) {
        addIssue(issues, "INVALID_GENERATED_CHANGE", "Scaffold removal does not match the planned state", position);
        return null;
      }
    } else {
      if (!allowedState(desiredAfter, position)) return null;
      if (currentState(position) !== expectedBefore) {
        addIssue(issues, "GENERATED_COLLISION", "Generated change does not replace the expected air state", position);
        return null;
      }
      if (!support || !isSolidSupport(currentState(support), supportBlocks)) {
        addIssue(issues, "UNSUPPORTED_CHANGE", "Generated placement has no confirmed solid support", position);
        return null;
      }
    }
    for (const cell of expectedCells) {
      if (!addPositionInBoundsIssue(cell.position) || !checkClaim(cell.position)) return null;
      if (!allowedState(cell.desiredAfter, cell.position)
          || cell.expectedBefore !== "minecraft:air" || currentState(cell.position) !== cell.expectedBefore) {
        addIssue(issues, "MULTIBLOCK_COLLISION", "Multi-block side effect is not confirmed as empty and allowed", cell.position);
        return null;
      }
    }
    const operation: Operation = {
      sequence: operations.length,
      position,
      support,
      expectedCells,
      expectedBefore,
      desiredAfter,
      purpose,
    };
    operations.push(operation);
    virtual.set(positionKey(position), desiredAfter);
    for (const cell of expectedCells) virtual.set(positionKey(cell.position), cell.desiredAfter);
    if (purpose === "scaffold") scaffoldPlacements.push(position);
    if (purpose !== "scaffold_removal") reserveMaterial(desiredAfter);
    return operation;
  };

  if (terrain.bounds.world !== volume.bounds.world
      || terrain.snapshotId !== volume.snapshotId
      || terrain.claimRevision !== volume.claimRevision
      || terrain.capturedAt !== volume.capturedAt
      || canonicalize(terrain.bounds) !== canonicalize(volume.bounds)) {
    addIssue(issues, "SNAPSHOT_MISMATCH", "Terrain and volume snapshots are not one consistent revision");
  }
  const nowMs = Date.parse(input.now);
  for (const capturedAt of [terrain.capturedAt, volume.capturedAt]) {
    const capturedAtMs = Date.parse(capturedAt);
    if (!Number.isFinite(capturedAtMs) || capturedAtMs > nowMs
        || nowMs - capturedAtMs > MAX_WORLD_SNAPSHOT_AGE_MS) {
      addIssue(issues, "SNAPSHOT_STALE", "Planning snapshot is expired or was captured in the future");
      break;
    }
  }
  for (const [index, state] of volume.palette.entries()) {
    if (!blockStateSchema.safeParse(state).success) {
      addIssue(issues, "INVALID_SNAPSHOT_BLOCKSTATE", `Volume palette entry ${index} is not a valid block state`);
    }
  }

  for (const column of terrain.columns) {
    const top = volumeState(volume, [column.x, column.surfaceY, column.z]);
    if (!top || isAir(top)) {
      addIssue(issues, "INCOMPLETE_TERRAIN", "Terrain surface is not present in the volume snapshot", [column.x, column.surfaceY, column.z]);
    }
  }

  const templateMaterials: Record<string, number> = {};
  const transformed: Array<{ position: Position; state: string; generatedPart: boolean }> = [];
  for (const [index, voxel] of blueprint.model.voxels.entries()) {
    if (isAir(voxel.state)) continue;
    const local = voxelLocalPosition(blueprint.model.size, index);
    const rotated = rotatePosition(local, blueprint.model.size, input.rotation);
    const position: Position = [
      input.anchor[0] + rotated[0],
      input.anchor[1] + rotated[1],
      input.anchor[2] + rotated[2],
    ];
    const state = rotateState(voxel.state, input.rotation, sourceToTarget);
    transformed.push({ position, state, generatedPart: voxel.autoGeneratedPart === true });
    if (!voxel.autoGeneratedPart) {
      const { item, count } = materialForState(state);
      templateMaterials[item] = (templateMaterials[item] ?? 0) + count;
    }
    structurePositions.add(positionKey(position));
    occupiedColumns.add(columnKey(position[0], position[2]));
    addPositionInBoundsIssue(position);
    checkClaim(position);
    allowedState(state, position);
    const before = volumeState(volume, position);
    if (before === null) {
      addIssue(issues, "INCOMPLETE_VOLUME", "Template position is absent from the captured volume", position);
    } else if (!isAir(before)) {
      addIssue(issues, "STRUCTURE_COLLISION", "Template collides with an existing block", position);
    }
  }

  const transformedMaterials: Record<string, number> = {};
  for (const [source, count] of Object.entries(blueprint.blueprint.billOfMaterials)) {
    const target = sourceToTarget[source] ?? source;
    const state = rotateState(target, input.rotation, {});
    const { item, count: unitCount } = materialForState(state);
    transformedMaterials[item] = (transformedMaterials[item] ?? 0) + count * unitCount;
  }
  if (canonicalize(templateMaterials) !== canonicalize(transformedMaterials)) {
    addIssue(issues, "TEMPLATE_MATERIALS_MISMATCH", "Template material metadata does not match its voxel model");
  }

  const expectedCellsByPrimary = new Map<string, OperationSideEffect[]>();
  const primaryVoxels = transformed.filter(voxel => !voxel.generatedPart);
  for (const part of transformed.filter(voxel => voxel.generatedPart)) {
    const candidates = primaryVoxels.filter(voxel =>
      blockName(voxel.state) === blockName(part.state) && manhattan(voxel.position, part.position) <= 2
    );
    const nearestDistance = Math.min(...candidates.map(voxel => manhattan(voxel.position, part.position)));
    const nearest = candidates.filter(voxel => manhattan(voxel.position, part.position) === nearestDistance);
    if (nearest.length !== 1) {
      addIssue(issues, "MULTIBLOCK_PART_UNMATCHED", "Generated template part has no unique primary block", part.position);
      continue;
    }
    const primaryKey = positionKey(nearest[0]!.position);
    const cells = expectedCellsByPrimary.get(primaryKey) ?? [];
    cells.push({
      position: part.position,
      expectedBefore: "minecraft:air",
      desiredAfter: part.state,
    });
    expectedCellsByPrimary.set(primaryKey, cells);
  }

  const foundationState = input.foundationState;
  const pathState = input.pathState;
  allowedState(foundationState, input.anchor);
  allowedState(pathState, input.anchor);
  if (!isSolidSupport(foundationState, supportBlocks)) {
    addIssue(issues, "INVALID_FOUNDATION_MATERIAL", "Foundation material must be a solid full block", input.anchor);
  }
  if (!/\[type=bottom(?:,|])/.test(pathState) || !blockName(pathState).endsWith("_slab")) {
    addIssue(issues, "INVALID_PATH_MATERIAL", "Path material must be a bottom slab to preserve walkable clearance");
  }

  for (const key of [...occupiedColumns].sort()) {
    const [x, z] = key.split(",").map(Number);
    const column = terrainColumns.get(key);
    if (!column) {
      addIssue(issues, "INCOMPLETE_TERRAIN", "Foundation column is missing from the terrain snapshot", [x!, input.anchor[1], z!]);
      continue;
    }
    if (column.claim !== "allowed") {
      addIssue(issues, column.claim === "protected" ? "CLAIM_PROTECTED" : "CLAIM_UNKNOWN",
        "Foundation column is not confirmed as buildable", [x!, column.surfaceY, z!]);
      continue;
    }
    const foundationTop = input.anchor[1] - 1;
    const depth = foundationTop - column.surfaceY;
    if (depth < 0) {
      addIssue(issues, "TERRAIN_COLLISION", "Terrain is above the planned foundation surface", [x!, column.surfaceY, z!]);
      continue;
    }
    if (depth > input.maxFoundationDepth) {
      addIssue(issues, "FOUNDATION_DEPTH", "Foundation would exceed the configured grading depth", [x!, column.surfaceY, z!]);
      continue;
    }
    for (let y = column.surfaceY + 1; y <= foundationTop; y += 1) {
      const position: Position = [x!, y, z!];
      addPlacement(position, foundationState, y === foundationTop ? "foundation" : "grading", [x!, y - 1, z!]);
    }
  }

  const highBlocks = transformed.filter(voxel => !voxel.generatedPart && voxel.position[1] - input.anchor[1] > 4);
  for (const voxel of highBlocks) {
    const [x, targetY, z] = voxel.position;
    const candidates = [
      { dx: 0, dz: -1 }, { dx: 1, dz: 0 }, { dx: 0, dz: 1 }, { dx: -1, dz: 0 },
    ];
    let selected: { x: number; z: number; groundY: number } | null = null;
    for (const { dx, dz } of candidates) {
      const towerX = x + dx;
      const towerZ = z + dz;
      const column = terrainColumns.get(columnKey(towerX, towerZ));
      if (!column || column.claim !== "allowed" || column.waterY !== null
          || occupiedColumns.has(columnKey(towerX, towerZ))
          || !inBounds(volume.bounds, [towerX, targetY, towerZ])) continue;
      let allAir = true;
      for (let y = column.surfaceY + 1; y <= targetY; y += 1) {
        if (volumeState(volume, [towerX, y, towerZ]) !== "minecraft:air") {
          allAir = false;
          break;
        }
      }
      if (allAir) {
        selected = { x: towerX, z: towerZ, groundY: column.surfaceY };
        break;
      }
    }
    if (!selected) {
      addIssue(issues, "SCAFFOLD_UNAVAILABLE", "No bounded, claim-approved scaffold column is available", voxel.position);
      continue;
    }
    const towerKey = columnKey(selected.x, selected.z);
    const previous = scaffoldTowers.get(towerKey);
    scaffoldTowers.set(towerKey, {
      position: [selected.x, selected.groundY, selected.z],
      topY: Math.max(previous?.topY ?? selected.groundY, targetY),
    });
    scaffoldSupportByTarget.set(positionKey(voxel.position), [selected.x, targetY, selected.z]);
  }

  for (const tower of [...scaffoldTowers.values()].sort((left, right) => comparePositions(left.position, right.position))) {
    const [x, groundY, z] = tower.position;
    for (let y = groundY + 1; y <= tower.topY; y += 1) {
      addPlacement([x, y, z], "minecraft:scaffolding", "scaffold", [x, y - 1, z]);
    }
  }

  const structureOperations = transformed
    .filter(voxel => !voxel.generatedPart)
    .sort((left, right) => comparePositions(left.position, right.position));
  for (const voxel of structureOperations) {
    const positionKeyValue = positionKey(voxel.position);
    const support = scaffoldSupportByTarget.get(positionKeyValue)
      ?? getSupportPosition(voxel.position, voxel.state, currentState, supportBlocks);
    if (!support) {
      addIssue(issues, "FLOATING_BLOCK", "Template block has no confirmed support", voxel.position);
      continue;
    }
    addPlacement(
      voxel.position,
      voxel.state,
      "structure",
      support,
      "minecraft:air",
      expectedCellsByPrimary.get(positionKeyValue) ?? [],
    );
  }

  const roadTargets = new Map<string, Position>();
  for (const target of input.roadTargets) {
    const column = terrainColumns.get(columnKey(target[0], target[2]));
    const floor = volumeState(volume, target);
    if (occupiedColumns.has(columnKey(target[0], target[2]))) {
      addIssue(issues, "ROAD_COLLISION", "Template footprint overlaps a declared road", target);
    }
    if (!column || target[1] !== column.surfaceY || !floor || !roadStates.has(floor)
        || column.claim !== "allowed" || column.waterY !== null) {
      addIssue(issues, "INVALID_ROAD_TARGET", "Road target is not a confirmed, allowed road block", target);
      continue;
    }
    roadTargets.set(columnKey(target[0], target[2]), [target[0], target[1] + 1, target[2]]);
  }

  const facingDelta = (facing: string) => pathDirections.find(direction => direction.facing === facing)!;
  const generatedPaths = new Set<string>();
  const mappedDoorPositions = new Set<string>();
  const lowerDoorsByPosition = new Map<string, Array<{ local: Position; state: string }>>();
  for (const [index, voxel] of blueprint.model.voxels.entries()) {
    if (voxel.autoGeneratedPart === true || !blockName(voxel.state).endsWith("_door")
        || stateProperty(voxel.state, "half") !== "lower") continue;
    const local = voxelLocalPosition(blueprint.model.size, index);
    const key = positionKey(local);
    const doors = lowerDoorsByPosition.get(key) ?? [];
    doors.push({ local, state: voxel.state });
    lowerDoorsByPosition.set(key, doors);
  }
  const entrances = blueprint.blueprint.connectors.filter(connector => connector.type === "entrance");
  if (entrances.length === 0) addIssue(issues, "NO_EXTERIOR_DOORS", "Template has no exterior entrance connectors");
  if (entrances.length > MAX_ENTRANCES) {
    addIssue(issues, "ENTRANCE_LIMIT", "Template exceeds the exterior-door limit");
  }
  for (const entrance of entrances.slice(0, MAX_ENTRANCES)) {
    const matchingDoors = [
      [0, 0], [1, 0], [-1, 0], [0, 1], [0, -1],
    ].flatMap(([dx, dz]) => lowerDoorsByPosition.get(positionKey([
      entrance.position[0] + dx!,
      entrance.groundOffsetY,
      entrance.position[2] + dz!,
    ])) ?? []);
    if (matchingDoors.length !== 1) {
      addIssue(issues, "DOOR_TEMPLATE_INVALID", "Entrance must identify exactly one nearby lower door half", entrance.position);
      continue;
    }
    const { local: doorLocal } = matchingDoors[0]!;
    if (mappedDoorPositions.has(positionKey(doorLocal))) {
      addIssue(issues, "DOOR_TEMPLATE_INVALID", "More than one entrance connector identifies the same door", entrance.position);
      continue;
    }
    mappedDoorPositions.add(positionKey(doorLocal));
    const upperLocal: Position = [doorLocal[0], doorLocal[1] + 1, doorLocal[2]];
    const upperIndex = upperLocal[0] + blueprint.model.size[0]
      * (upperLocal[2] + blueprint.model.size[2] * upperLocal[1]);
    const upper = blueprint.model.voxels[upperIndex];
    const expectedUpper = matchingDoors[0]!.state.replace("half=lower", "half=upper");
    if (!upper?.autoGeneratedPart || upper.state !== expectedUpper) {
      addIssue(issues, "DOOR_TEMPLATE_INVALID", "Entrance door is missing its validated upper half", entrance.position);
      continue;
    }
    const rotated = rotatePosition(doorLocal, blueprint.model.size, input.rotation);
    const threshold: Position = [
      input.anchor[0] + rotated[0],
      input.anchor[1] + doorLocal[1],
      input.anchor[2] + rotated[2],
    ];
    const direction = facingDelta(rotateFacing(entrance.facing, input.rotation));
    const startX = threshold[0] + direction.x;
    const startZ = threshold[2] + direction.z;
    const startColumn = terrainColumns.get(columnKey(startX, startZ));
    const thresholdColumn = terrainColumns.get(columnKey(threshold[0], threshold[2]));
    if (!thresholdColumn || !startColumn) {
      addIssue(issues, "INCOMPLETE_TERRAIN", "Door or its exterior approach is missing from the terrain snapshot", threshold);
      continue;
    }
    if (thresholdColumn.claim !== "allowed" || startColumn.claim !== "allowed") {
      addIssue(issues, thresholdColumn.claim === "unknown" || startColumn.claim === "unknown"
        ? "CLAIM_UNKNOWN" : "CLAIM_PROTECTED", "Door or its exterior approach is not confirmed as buildable", threshold);
      continue;
    }
    if (Math.abs(thresholdColumn.surfaceY + 1 - threshold[1]) > 1) {
      addIssue(issues, "DOOR_BLOCKED", "Door threshold does not meet the captured terrain safely", threshold);
      continue;
    }
    const start: Position = [startX, startColumn.surfaceY + 1, startZ];
    const route = findPath(start, [...roadTargets.values()], terrainColumns, volume, virtual, pathState, supportBlocks);
    if (!route) {
      addIssue(issues, "DOOR_UNREACHABLE", "No safe A* route reaches an approved road", threshold);
      continue;
    }
    const goalKey = columnKey(route[route.length - 1]![0], route[route.length - 1]![2]);
    for (const step of route) {
      const key = positionKey(step);
      if (columnKey(step[0], step[2]) === goalKey || generatedPaths.has(key)) continue;
      const column = terrainColumns.get(columnKey(step[0], step[2]));
      if (!column) {
        addIssue(issues, "INCOMPLETE_TERRAIN", "A* route left the complete terrain snapshot", step);
        continue;
      }
      const support: Position = [step[0], column.surfaceY, step[2]];
      if (currentState(step) === pathState) {
        generatedPaths.add(key);
        continue;
      }
      if (addPlacement(step, pathState, "path", support)) generatedPaths.add(key);
    }
  }

  for (const position of [...scaffoldPlacements].reverse()) {
    addPlacement(position, "minecraft:air", "scaffold_removal", null, "minecraft:scaffolding");
  }

  const permanentState = new Map<string, string>();
  for (const operation of operations) {
    if (operation.purpose === "foundation" || operation.purpose === "grading") {
      permanentState.set(positionKey(operation.position), operation.desiredAfter);
    }
  }
  const permanentBlockAt = (position: Position): string | null =>
    permanentState.get(positionKey(position)) ?? volumeState(volume, position);
  for (const voxel of structureOperations) {
    if (!getSupportPosition(voxel.position, voxel.state, permanentBlockAt, supportBlocks)) {
      addIssue(issues, "FLOATING_BLOCK", "Template block has no permanent support after temporary scaffolds are removed", voxel.position);
      continue;
    }
    permanentState.set(positionKey(voxel.position), voxel.state);
  }

  const operationMaterials = Object.keys(materials).sort();
  if (operationMaterials.length > 256) {
    addIssue(issues, "MATERIAL_LIMIT", "Plan exceeds the material entry limit");
  }
  for (const [item, required] of Object.entries(materials)) {
    if ((input.inventory[item] ?? 0) < required) {
      addIssue(issues, "MATERIAL_MISSING", `Insufficient ${item}: need ${required}, have ${input.inventory[item] ?? 0}`);
    }
  }

  return createResult(
    input,
    { snapshotId: terrain.snapshotId, claimRevision: terrain.claimRevision, bounds: terrain.bounds },
    operations,
    materials,
    issues,
  );
}

export const LiveActionSnapshotSchema = z.strictObject({
  snapshotId: uuid,
  capturedAt: timestamp,
  world: z.string().min(1).max(128),
  bounds: SnapshotBoundsSchema,
  position: positionSchema,
  state: blockStateSchema,
  claim: z.enum(["allowed", "protected", "unknown"]),
  claimRevision: z.string().min(1).max(128),
  loaded: z.boolean(),
  support: z.strictObject({
    position: positionSchema,
    state: blockStateSchema,
    claim: z.enum(["allowed", "protected", "unknown"]),
    claimRevision: z.string().min(1).max(128),
    loaded: z.boolean(),
  }).nullable(),
  sideEffects: z.array(z.strictObject({
    position: positionSchema,
    state: blockStateSchema,
    claim: z.enum(["allowed", "protected", "unknown"]),
    claimRevision: z.string().min(1).max(128),
    loaded: z.boolean(),
  })).max(4),
});

export type LiveActionSnapshot = z.infer<typeof LiveActionSnapshotSchema>;

export function assertActionAllowed(
  jobValue: unknown,
  approvalValue: unknown,
  actorId: string,
  sequence: number,
  confirmedThroughSequence: number,
  liveValue: unknown,
  now: Date,
): void {
  const job = VerifierJobSchema.parse(jobValue);
  const approval = VerifierApprovalSchema.parse(approvalValue);
  const live = LiveActionSnapshotSchema.parse(liveValue);
  assertJobHash(job);
  if (approval.jobId !== job.jobId || approval.planHash !== job.planHash
      || approval.snapshotId !== job.snapshotId || approval.claimRevision !== job.claimRevision
      || approval.templateHash !== job.templateHash || approval.actorId !== actorId
      || approval.expiresAt !== job.approvalExpiresAt) {
    throw new Error("Verifier approval binding is stale or belongs to another actor");
  }
  if (!Number.isSafeInteger(sequence) || confirmedThroughSequence !== sequence - 1) {
    throw new Error("Verifier actions must be confirmed in plan sequence");
  }
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) throw new Error("Verifier action check requires a valid clock");
  if (Date.parse(approval.expiresAt) <= nowMs) throw new Error("Verifier approval has expired");
  if (live.world !== job.bounds.world || live.bounds.world !== job.bounds.world
      || live.snapshotId === job.snapshotId
      || live.claimRevision !== job.claimRevision || live.claim !== "allowed" || !live.loaded) {
    throw new Error("Live snapshot or claim is not current and allowed");
  }
  const capturedAt = Date.parse(live.capturedAt);
  if (!Number.isFinite(capturedAt) || capturedAt > nowMs
      || nowMs - capturedAt > MAX_LIVE_SNAPSHOT_AGE_MS) {
    throw new Error("Live snapshot is stale");
  }
  const operation = job.operations[sequence];
  if (!operation || operation.sequence !== sequence || positionKey(operation.position) !== positionKey(live.position)
      || !inBounds(job.bounds, operation.position) || !inBounds(live.bounds, live.position)) {
    throw new Error("Live action is not part of the approved bounded plan");
  }
  if (live.state !== operation.expectedBefore) throw new Error("Live block state differs from the approved precondition");
  if (operation.support === null) {
    if (live.support !== null) throw new Error("Unexpected support state was supplied for this action");
  } else if (!live.support || positionKey(live.support.position) !== positionKey(operation.support)
      || !inBounds(job.bounds, live.support.position) || !inBounds(live.bounds, live.support.position)
      || live.support.claimRevision !== job.claimRevision || live.support.claim !== "allowed" || !live.support.loaded
      || !isSolidSupport(live.support.state, new Set(job.supportBlocks))) {
    throw new Error("Live support is not current, loaded, allowed, and solid");
  }
  if (live.sideEffects.length !== operation.expectedCells.length
      || operation.expectedCells.some((expected, index) => {
        const actual = live.sideEffects[index];
        return !actual || positionKey(actual.position) !== positionKey(expected.position)
          || actual.state !== expected.expectedBefore || !inBounds(job.bounds, actual.position)
          || !inBounds(live.bounds, actual.position) || actual.claimRevision !== job.claimRevision
          || actual.claim !== "allowed" || !actual.loaded;
      })) {
    throw new Error("Live multi-block side effect is not current, loaded, allowed, and at its expected state");
  }
}
export { planQuarryTerraces } from "./quarry.js";
export { renderIso, encodePng, blockColor, type RenderBlock, type RenderOptions, type RenderView } from "./render.js";
export { materialFamily, paletteHints, paletteReport, toOkLab, type PaletteFlag, type PaletteReport } from "./palette.js";
