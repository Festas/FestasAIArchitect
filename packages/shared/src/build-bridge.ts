import { z } from "zod";

const uuid = z.uuid().refine((value) => value === value.toLowerCase());
const timestamp = z.iso.datetime({ offset: true });
const vector = z.tuple([z.int(), z.int(), z.int()]);

export const BuildBlockSchema = z.object({
  position: vector,
  state: z.string().min(1).max(256).regex(/^[a-z0-9_.-]+:[a-z0-9_./-]+(?:\[[a-z0-9_.,=-]+\])?$/)
}).strict();

export const BuildApplyRequestSchema = z.object({
  schemaVersion: z.literal(2),
  requestId: uuid,
  deadline: timestamp,
  operation: z.literal("build.apply"),
  jobId: uuid,
  planHash: z.string().regex(/^[a-f0-9]{64}$/),
  world: z.string().min(1).max(128),
  origin: vector,
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  blocks: z.array(BuildBlockSchema).min(1).max(65_536)
}).strict().superRefine((request, context) => {
  const seen = new Set<string>();
  request.blocks.forEach((block, index) => {
    const key = block.position.join(",");
    if (seen.has(key)) {
      context.addIssue({ code: "custom", message: "Duplicate local build position", path: ["blocks", index, "position"] });
    }
    seen.add(key);
  });
});

export const BuildUndoRequestSchema = z.object({
  schemaVersion: z.literal(2),
  requestId: uuid,
  deadline: timestamp,
  operation: z.literal("build.undo"),
  jobId: uuid
}).strict();

export const BuildRequestSchema = z.discriminatedUnion("operation", [
  BuildApplyRequestSchema,
  BuildUndoRequestSchema
]);

export const BuildResultSchema = z.discriminatedUnion("status", [
  z.object({
    schemaVersion: z.literal(2),
    requestId: uuid,
    jobId: uuid,
    status: z.literal("completed"),
    appliedBlocks: z.int().min(0).max(65_536),
    skippedBlocks: z.int().min(0).max(65_536),
    snapshotRevision: z.string().min(1).max(128),
    error: z.null()
  }).strict(),
  z.object({
    schemaVersion: z.literal(2),
    requestId: uuid,
    jobId: uuid,
    status: z.literal("error"),
    appliedBlocks: z.int().min(0).max(65_536),
    skippedBlocks: z.int().min(0).max(65_536),
    snapshotRevision: z.string().min(1).max(128).nullable(),
    worldState: z.enum(["unchanged", "partial", "unknown"]),
    error: z.object({
      code: z.enum([
        "BOUNDS", "CLAIMS_UNKNOWN", "DENIED", "UNLOADED", "LIMIT", "TPS",
        "PLAYER_PRESENT", "PAUSED", "JOURNAL", "NOT_FOUND", "CONFLICT",
        "TIMEOUT", "INTERNAL"
      ]),
      message: z.string().max(512)
    }).strict()
  }).strict()
]);

export type BuildApplyRequest = z.infer<typeof BuildApplyRequestSchema>;
export type BuildUndoRequest = z.infer<typeof BuildUndoRequestSchema>;
export type BuildRequest = z.infer<typeof BuildRequestSchema>;
export type BuildResult = z.infer<typeof BuildResultSchema>;

export function validateBuildApplyRequest(
  input: unknown,
  maxVolume = 64 * 64 * 64
): BuildApplyRequest {
  const request = BuildApplyRequestSchema.parse(input);
  if (!Number.isSafeInteger(maxVolume) || maxVolume < 1 || maxVolume > 65_536 * 64) {
    throw new RangeError("Build volume limit is invalid");
  }
  const minima = [Infinity, Infinity, Infinity];
  const maxima = [-Infinity, -Infinity, -Infinity];
  for (const { position: [x, y, z] } of request.blocks) {
    const rotated = request.rotation === 90 ? [-z, x] as const
      : request.rotation === 180 ? [-x, -z] as const
        : request.rotation === 270 ? [z, -x] as const
          : [x, z] as const;
    const coordinates = [rotated[0], y, rotated[1]];
    coordinates.forEach((coordinate, axis) => {
      minima[axis] = Math.min(minima[axis]!, coordinate);
      maxima[axis] = Math.max(maxima[axis]!, coordinate);
    });
  }
  const dimensions = maxima.map((maximum, axis) => maximum - minima[axis]! + 1);
  const volume = dimensions.reduce((product, dimension) => product * dimension, 1);
  if (!Number.isSafeInteger(volume) || volume > maxVolume) {
    throw new RangeError("Build volume exceeds the configured limit");
  }
  return request;
}

