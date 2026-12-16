import { z } from "zod";
import { SnapshotBoundsSchema } from "./paper-bridge.js";
import { blockStateSchema, positionSchema } from "./blueprints.js";

export const MAX_TEST_EXECUTOR_OPERATIONS = 256;

const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const planHash = z.string().regex(/^[a-f0-9]{64}$/);
const forbiddenStates = new Set([
  "minecraft:tnt", "minecraft:tnt_minecart", "minecraft:lava", "minecraft:lava_cauldron", "minecraft:lava_bucket",
  "minecraft:fire", "minecraft:soul_fire", "minecraft:flint_and_steel", "minecraft:fire_charge",
  "minecraft:command_block", "minecraft:repeating_command_block", "minecraft:chain_command_block",
  "minecraft:command_block_minecart", "minecraft:end_crystal", "minecraft:structure_block", "minecraft:structure_void",
  "minecraft:jigsaw", "minecraft:barrier", "minecraft:bedrock", "minecraft:spawner", "minecraft:trial_spawner",
  "minecraft:reinforced_deepslate", "minecraft:end_portal", "minecraft:end_portal_frame", "minecraft:end_gateway",
  "minecraft:nether_portal", "minecraft:respawn_anchor", "minecraft:campfire", "minecraft:soul_campfire",
  "minecraft:magma_block", "minecraft:wither_rose", "minecraft:powder_snow", "minecraft:powder_snow_cauldron"
]);
const airStates = new Set(["minecraft:air", "minecraft:cave_air", "minecraft:void_air"]);

function assertSafeState(state: string): void {
  const name = state.split("[", 1)[0]!;
  if (!name.startsWith("minecraft:") || forbiddenStates.has(name)) {
    throw new Error(`Executor block state is not allowed: ${name}`);
  }
}

export function materialForState(state: string): { item: string; count: number } {
  const [name, propertiesText] = state.split("[");
  let item = name!;
  if (/^minecraft:.*_wall_(?:sign|hanging_sign|banner|head|skull)$/.test(item)) {
    item = item.replace(/_wall_(sign|hanging_sign|banner|head|skull)$/, "_$1");
  } else if (item === "minecraft:wall_torch" || item === "minecraft:soul_wall_torch" ||
      item === "minecraft:redstone_wall_torch") {
    item = item.replace("wall_", "");
  } else if (item === "minecraft:redstone_wire") {
    item = "minecraft:redstone";
  } else if (item === "minecraft:tripwire") {
    item = "minecraft:string";
  }
  const doubleSlab = item.endsWith("_slab") && propertiesText?.includes("type=double");
  return { item, count: doubleSlab ? 2 : 1 };
}

const executorOperationSchema = z.strictObject({
  sequence: z.int().nonnegative(),
  position: positionSchema,
  support: positionSchema.nullable(),
  expectedBefore: blockStateSchema,
  desiredAfter: blockStateSchema,
  purpose: z.enum(["structure", "foundation", "grading", "path", "scaffold", "scaffold_removal"])
}).superRefine((operation, context) => {
  for (const [field, state] of [["expectedBefore", operation.expectedBefore], ["desiredAfter", operation.desiredAfter]] as const) {
    try {
      assertSafeState(state);
    } catch (error) {
      context.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error), path: [field] });
    }
  }
  if (operation.expectedBefore === operation.desiredAfter) {
    context.addIssue({ code: "custom", message: "Operation must change the expected block state" });
  }
  if (operation.purpose === "scaffold") {
    if (operation.expectedBefore !== "minecraft:air" || operation.desiredAfter !== "minecraft:scaffolding" || !operation.support) {
      context.addIssue({ code: "custom", message: "Scaffold placement must place scaffolding against a declared support" });
    }
  } else if (operation.purpose === "scaffold_removal") {
    if (operation.expectedBefore !== "minecraft:scaffolding" || !airStates.has(operation.desiredAfter) || operation.support !== null) {
      context.addIssue({ code: "custom", message: "Scaffold removal must remove a tracked scaffold without a support" });
    }
  } else if (airStates.has(operation.desiredAfter) || !operation.support) {
    context.addIssue({ code: "custom", message: "Only tracked scaffolds may be removed; placements require a support" });
  }
});

export const TestExecutionApprovalSchema = z.strictObject({
  schemaVersion: z.literal(1),
  jobId: uuid,
  planHash,
  world: z.string().min(1).max(128),
  approvedBy: z.string().min(1).max(64),
  approvedAt: timestamp,
  expiresAt: timestamp
});

export const TestExecutorJobSchema = z.strictObject({
  schemaVersion: z.literal(1),
  jobId: uuid,
  projectId: uuid,
  planHash,
  snapshotId: uuid,
  claimRevision: z.string().min(1).max(128),
  world: z.string().min(1).max(128),
  testOnly: z.literal(true),
  mode: z.literal("HYBRID_DEPOT"),
  bounds: SnapshotBoundsSchema,
  anchor: positionSchema,
  depotPositions: z.array(positionSchema).min(1).max(16),
  materials: z.record(z.string().regex(/^minecraft:[a-z0-9_./-]{1,128}$/), z.int().positive().max(65_536)).refine(
    materials => Object.keys(materials).length <= 256,
    "Too many executor materials"
  ),
  operations: z.array(executorOperationSchema).min(1).max(MAX_TEST_EXECUTOR_OPERATIONS)
}).strict().superRefine((job, context) => {
  if (job.world !== job.bounds.world) {
    context.addIssue({ code: "custom", message: "Job world must match its bounded world", path: ["world"] });
  }
  const [minX, minY, minZ] = job.bounds.min;
  const [maxX, maxY, maxZ] = job.bounds.max;
  const inside = ([x, y, z]: readonly number[]) =>
    x >= minX && x <= maxX && y >= minY && y <= maxY && z >= minZ && z <= maxZ;
  const volume = (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
  if (!Number.isSafeInteger(volume) || volume > 65_536) {
    context.addIssue({ code: "custom", message: "Executor job bounds exceed the block limit", path: ["bounds"] });
  }
  if (!inside(job.anchor)) {
    context.addIssue({ code: "custom", message: "Job anchor is outside its bounds", path: ["anchor"] });
  }
  job.depotPositions.forEach((position, index) => {
    if (!inside(position)) context.addIssue({ code: "custom", message: "Depot is outside job bounds", path: ["depotPositions", index] });
  });
  const scaffoldPlacements = new Map<string, number>();
  const scaffoldRemovals = new Map<string, number>();
  const seenSequences = new Set<number>();
  const seenPlacements = new Set<string>();
  const placementSequences: number[] = [];
  const requiredMaterials = new Map<string, number>();
  job.operations.forEach((operation, index) => {
    if (!inside(operation.position) || (operation.support && !inside(operation.support))) {
      context.addIssue({ code: "custom", message: "Operation or support is outside job bounds", path: ["operations", index] });
    }
    if (operation.support && operation.position.reduce(
      (distance, value, axis) => distance + Math.abs(value - operation.support![axis]!), 0
    ) !== 1) {
      context.addIssue({ code: "custom", message: "Placement support must share a face with its target", path: ["operations", index, "support"] });
    }
    if (operation.sequence !== index || seenSequences.has(operation.sequence)) {
      context.addIssue({ code: "custom", message: "Operation sequence must be contiguous and ordered", path: ["operations", index, "sequence"] });
    }
    seenSequences.add(operation.sequence);
    const key = operation.position.join(",");
    if (operation.purpose !== "scaffold_removal") {
      if (seenPlacements.has(key) || operation.expectedBefore !== "minecraft:air") {
        context.addIssue({ code: "custom", message: "Build operations may only place into unique air positions", path: ["operations", index] });
      }
      seenPlacements.add(key);
      const { item, count } = materialForState(operation.desiredAfter);
      requiredMaterials.set(item, (requiredMaterials.get(item) ?? 0) + count);
    }
    if (operation.purpose === "scaffold") scaffoldPlacements.set(key, operation.sequence);
    if (operation.purpose === "scaffold_removal") {
      if (scaffoldRemovals.has(key)) {
        context.addIssue({ code: "custom", message: `Duplicate scaffold removal at ${key}`, path: ["operations", index] });
      }
      scaffoldRemovals.set(key, operation.sequence);
    }
    if (operation.purpose !== "scaffold_removal") placementSequences.push(operation.sequence);
  });
  const firstRemoval = Math.min(...scaffoldRemovals.values());
  if (scaffoldRemovals.size > 0 && placementSequences.some(sequence => sequence > firstRemoval)) {
    context.addIssue({ code: "custom", message: "All build operations must precede scaffold removal", path: ["operations"] });
  }
  for (const [position, sequence] of scaffoldPlacements) {
    const removal = scaffoldRemovals.get(position);
    if (removal === undefined || removal <= sequence) {
      context.addIssue({ code: "custom", message: `Scaffold at ${position} must be removed after placement`, path: ["operations", sequence] });
    }
  }
  for (const [position, sequence] of scaffoldRemovals) {
    if (!scaffoldPlacements.has(position)) {
      context.addIssue({ code: "custom", message: `Untracked scaffold removal at ${position}`, path: ["operations", sequence] });
    }
    const placementOrder = [...scaffoldPlacements.entries()].sort((left, right) => left[1] - right[1]).map(([position]) => position);
    const removalOrder = [...scaffoldRemovals.entries()].sort((left, right) => left[1] - right[1]).map(([position]) => position);
    if (removalOrder.length > 0 &&
        removalOrder.some((position, index) => position !== placementOrder[placementOrder.length - index - 1])) {
      context.addIssue({ code: "custom", message: "Scaffolds must be removed in reverse placement order", path: ["operations"] });
    }
    for (const operation of job.operations) {
      if (operation.purpose === "scaffold" && operation.support) {
        const supportingScaffold = scaffoldPlacements.get(operation.support.join(","));
        if (supportingScaffold !== undefined && supportingScaffold >= operation.sequence) {
          context.addIssue({ code: "custom", message: "Scaffold must be supported by an earlier placed block", path: ["operations", operation.sequence] });
        }
      }
      if (operation.purpose !== "scaffold_removal" && operation.position[1] - job.anchor[1] > 4) {
        const scaffoldSequence = operation.support ? scaffoldPlacements.get(operation.support.join(",")) : undefined;
        if (scaffoldSequence === undefined || scaffoldSequence >= operation.sequence) {
          context.addIssue({ code: "custom", message: "High placements must use an earlier planned temporary scaffold", path: ["operations", operation.sequence] });
        }
      }
    }
  }
  const tallest = Math.max(...job.operations.filter(operation => operation.purpose !== "scaffold_removal")
    .map(operation => operation.position[1] - job.anchor[1]));
  if (tallest > 4 && scaffoldPlacements.size === 0) {
    context.addIssue({ code: "custom", message: "Builds above four blocks require temporary scaffolding", path: ["operations"] });
  }
  for (const [item, count] of Object.entries(job.materials)) {
    try {
      assertSafeState(item);
    } catch (error) {
      context.addIssue({ code: "custom", message: error instanceof Error ? error.message : String(error), path: ["materials", item] });
    }
    const expectedCount = requiredMaterials.get(item);
    if (!Number.isSafeInteger(count) || count <= 0 || count !== expectedCount) {
      context.addIssue({ code: "custom", message: "Materials must exactly match all placement operations", path: ["materials", item] });
    }
  }
  for (const [item, count] of requiredMaterials) {
    if (job.materials[item] !== count) {
      context.addIssue({ code: "custom", message: "Declared materials do not exactly cover placement operations", path: ["materials", item] });
    }
  }
});

export type TestExecutorJob = z.infer<typeof TestExecutorJobSchema>;
export type TestExecutionApproval = z.infer<typeof TestExecutionApprovalSchema>;
export type ExecutorOperation = TestExecutorJob["operations"][number];
