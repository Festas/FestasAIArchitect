import { z } from "zod";

const uuid = z.uuid().refine((value) => value === value.toLowerCase());
const timestamp = z.iso.datetime({ offset: true });
const vector = z.tuple([z.int(), z.int(), z.int()]);

export const BuildBlockSchema = z.object({
  position: vector,
  state: z.string().min(1).max(256).regex(/^[a-z0-9_.-]+:[a-z0-9_./-]+(?:\[[a-z0-9_.,=-]+\])?$/),
  expectedMaterial: z.string().max(128).regex(/^minecraft:[a-z0-9_]+$/).optional()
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

const story = z.string().trim().min(1).max(240).regex(/^[\p{L}\p{N} .,:;!?'()_-]+$/u);
export const SiteDetailSchema = z.discriminatedUnion("kind",[
  z.strictObject({ kind:z.literal("biome"),position:vector,biome:z.enum(["meadow","cherry_grove","flower_forest","lush_caves"]) }),
  z.strictObject({ kind:z.literal("resident"),position:vector,species:z.enum(["sheep","cow","villager"]) }),
  z.strictObject({ kind:z.literal("chronicle"),position:vector,title:story.max(32),pages:z.array(story).min(1).max(8) }),
  z.strictObject({ kind:z.literal("channel"),position:vector,fluid:z.enum(["water","lava"]) })
]);

/** A separate post-construction pass; never combine detail effects with a voxel write or undo. */
export const LivingBuildRequestSchema = z.strictObject({
  schemaVersion:z.literal(3),requestId:uuid,jobId:uuid,deadline:timestamp,operation:z.literal("build.apply"),
  world:z.string().min(1).max(128),details:z.array(SiteDetailSchema).min(1).max(32)
}).refine(r => new Set(r.details.map(d => `${d.kind}:${d.position}`)).size === r.details.length,"Duplicate site detail");
export type SiteDetail = z.infer<typeof SiteDetailSchema>;
export type LivingBuildRequest = z.infer<typeof LivingBuildRequestSchema>;

/** Largest stamp one request may carry; Paper's Redis reader caps a reply at a few MiB, so tiles are split above this. */
export const STAMP_MAX_BLOCKS = 120_000;
const STATE_PATTERN = /^[a-z0-9_.-]+:[a-z0-9_./-]+(?:\[[a-z0-9_.,=-]+\])?$/;

/**
 * A tile-sized stamp for the server-side bulk path: a palette plus 8-byte little-endian records
 * (dx, dy, dz, paletteIndex as u16) relative to `min`. The record order is the apply order.
 */
export const BuildStampRequestSchema = z.strictObject({
  schemaVersion: z.literal(4),
  requestId: uuid,
  jobId: uuid,
  deadline: timestamp,
  operation: z.literal("build.stamp"),
  world: z.string().min(1).max(128),
  min: vector,
  palette: z.array(z.string().min(1).max(256).regex(STATE_PATTERN)).min(1).max(4_096),
  count: z.int().min(1).max(STAMP_MAX_BLOCKS),
  data: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(Math.ceil(STAMP_MAX_BLOCKS * 8 / 3) * 4 + 8)
}).superRefine((request, context) => {
  if (new Set(request.palette).size !== request.palette.length) {
    context.addIssue({ code: "custom", message: "Stamp palette entries must be unique", path: ["palette"] });
  }
  if (request.data.length !== Math.ceil(request.count * 8 / 3) * 4) {
    context.addIssue({ code: "custom", message: "Stamp data does not match its block count", path: ["data"] });
  }
});
export type BuildStampRequest = z.infer<typeof BuildStampRequestSchema>;

export interface StampBlock { position: [number, number, number]; state: string }

/** Pack blocks, in the given order, into a stamp body. Throws when a block lies outside the world or the span exceeds 65535. */
export function encodeStamp(blocks: readonly StampBlock[]): Pick<BuildStampRequest, "min" | "palette" | "count" | "data"> {
  if (blocks.length < 1 || blocks.length > STAMP_MAX_BLOCKS) throw new RangeError("Stamp block count is out of range");
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  for (const { position: [x, y, z] } of blocks) {
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(z)) throw new RangeError("Stamp position is not an integer");
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
  }
  const palette: string[] = [];
  const index = new Map<string, number>();
  const buffer = Buffer.alloc(blocks.length * 8);
  blocks.forEach(({ position: [x, y, z], state }, n) => {
    let at = index.get(state);
    if (at === undefined) {
      if (palette.length >= 4_096) throw new RangeError("Stamp palette is too large");
      at = palette.push(state) - 1;
      index.set(state, at);
    }
    const dx = x - minX, dy = y - minY, dz = z - minZ;
    if (dx > 0xffff || dy > 0xffff || dz > 0xffff) throw new RangeError("Stamp span exceeds 65535 blocks");
    buffer.writeUInt16LE(dx, n * 8);
    buffer.writeUInt16LE(dy, n * 8 + 2);
    buffer.writeUInt16LE(dz, n * 8 + 4);
    buffer.writeUInt16LE(at, n * 8 + 6);
  });
  return { min: [minX, minY, minZ], palette, count: blocks.length, data: buffer.toString("base64") };
}

/** Inverse of {@link encodeStamp}; used by tests and by fakes that stand in for the bridge. */
export function decodeStamp(request: Pick<BuildStampRequest, "min" | "palette" | "count" | "data">): StampBlock[] {
  const buffer = Buffer.from(request.data, "base64");
  if (buffer.length !== request.count * 8) throw new RangeError("Stamp data does not match its block count");
  const out: StampBlock[] = [];
  for (let n = 0; n < request.count; n++) {
    const state = request.palette[buffer.readUInt16LE(n * 8 + 6)];
    if (state === undefined) throw new RangeError("Stamp palette index is out of range");
    out.push({ position: [request.min[0] + buffer.readUInt16LE(n * 8), request.min[1] + buffer.readUInt16LE(n * 8 + 2),
      request.min[2] + buffer.readUInt16LE(n * 8 + 4)], state });
  }
  return out;
}

export const BuildRequestSchema = z.union([
  BuildApplyRequestSchema,
  LivingBuildRequestSchema,
  BuildStampRequestSchema,
  BuildUndoRequestSchema
]);

export const BuildResultSchema = z.discriminatedUnion("status", [
  z.object({
    schemaVersion: z.literal(2),
    requestId: uuid,
    jobId: uuid,
    status: z.literal("completed"),
    appliedBlocks: z.int().min(0).max(STAMP_MAX_BLOCKS * 8),
    skippedBlocks: z.int().min(0).max(STAMP_MAX_BLOCKS * 8),
    /** Stamps only: blocks the bridge refused to change (claims, player builds, markers, players in the way). */
    refusedBlocks: z.int().min(0).max(STAMP_MAX_BLOCKS).optional(),
    snapshotRevision: z.string().min(1).max(128),
    error: z.null()
  }).strict(),
  z.object({
    schemaVersion: z.literal(2),
    requestId: uuid,
    jobId: uuid,
    status: z.literal("error"),
    appliedBlocks: z.int().min(0).max(STAMP_MAX_BLOCKS * 8),
    skippedBlocks: z.int().min(0).max(STAMP_MAX_BLOCKS * 8),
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

