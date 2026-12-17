import { z } from "zod";

const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const vector = z.tuple([z.int(), z.int(), z.int()]);

export const SnapshotBoundsSchema = z.object({
  world: z.string().min(1).max(128),
  min: vector,
  max: vector
}).strict().superRefine((bounds, context) => {
  for (let axis = 0; axis < 3; axis += 1) {
    if (bounds.min[axis] > bounds.max[axis]) {
      context.addIssue({ code: "custom", message: "Bounds minimum must not exceed maximum", path: ["min", axis] });
    }
  }
});

export const SettlementBoundsSchema = z.object({
  world: z.string().min(1).max(128),
  minX: z.int(),
  maxX: z.int(),
  minY: z.int(),
  maxY: z.int(),
  minZ: z.int(),
  maxZ: z.int()
}).strict().superRefine((bounds, context) => {
  for (const axis of ["X", "Y", "Z"] as const) {
    if (bounds[`min${axis}`] > bounds[`max${axis}`]) {
      context.addIssue({ code: "custom", message: `min${axis} must not exceed max${axis}`, path: [`min${axis}`] });
    }
  }
});

const snapshotRequest = z.object({
  schemaVersion: z.literal(1),
  requestId: uuid,
  deadline: timestamp,
  operation: z.enum(["terrain", "volume", "claims", "action_claim", "frontier", "relocate"]),
  bounds: SnapshotBoundsSchema
}).strict();

/** Plain sentences spoken by the bot through Paper's server-side chat; never commands, codes or links. */
export const BOT_CHAT_TEXT = /^(?!\/)[\p{L}\p{N} .,:;!?()'’"„“–-]{1,240}$/u;
const chatRequest = z.object({
  schemaVersion: z.literal(1),
  requestId: uuid,
  deadline: timestamp,
  operation: z.literal("say"),
  message: z.string().regex(BOT_CHAT_TEXT).refine(text => text.trim().length > 0, "Blank chat")
}).strict();

export const BridgeRequestSchema = z.discriminatedUnion("operation", [
  chatRequest,
  chatRequest.extend({ operation: z.literal("whisper"), to: z.string().regex(/^[A-Za-z0-9_]{3,16}$/) }),
  snapshotRequest,
  snapshotRequest.extend({ operation: z.literal("assist"),
    material: z.string().regex(/^minecraft:([a-z_]+_(log|planks)|cobblestone|torch|lantern)$/) }),
  snapshotRequest.extend({ operation: z.literal("inscribe"), material: z.literal("minecraft:oak_sign"),
    lines: z.array(z.string().regex(/^[A-Za-z0-9ÄÖÜäöüß .,:!?'()_-]{0,15}$/)).length(4) })
]).refine(r => !("bounds" in r) || ["terrain","volume","claims"].includes(r.operation) ||
  r.bounds.min.every((v,i) => v === r.bounds.max[i]), "Expected a single position");

export const BridgeErrorSchema = z.object({
  code: z.enum(["BOUNDS", "CLAIMS_UNKNOWN", "UNLOADED", "LIMIT", "TIMEOUT", "INTERNAL"]),
  message: z.string().max(512)
}).strict();

export const BridgeResponseSchema = z.discriminatedUnion("status", [
  z.object({
    schemaVersion: z.literal(1),
    requestId: uuid,
    status: z.literal("ok"),
    snapshotKey: z.string().regex(/^festas:ai:snapshot:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i),
    error: z.null()
  }).strict(),
  z.object({
    schemaVersion: z.literal(1),
    requestId: uuid,
    status: z.literal("error"),
    snapshotKey: z.null(),
    error: BridgeErrorSchema
  }).strict()
]);

export const TerrainColumnSchema = z.object({
  x: z.int(),
  z: z.int(),
  surfaceY: z.int(),
  biome: z.string().min(1).max(256),
  waterY: z.int().nullable(),
  slope: z.number().finite().min(0),
  claim: z.enum(["allowed", "protected", "unknown"])
}).strict();

export const TerrainSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  snapshotId: uuid,
  capturedAt: timestamp,
  bounds: SnapshotBoundsSchema,
  claimRevision: z.string().min(1).max(128),
  columns: z.array(TerrainColumnSchema).max(65_536)
}).strict().superRefine((snapshot, context) => {
  const [minX, minY, minZ] = snapshot.bounds.min;
  const [maxX, maxY, maxZ] = snapshot.bounds.max;
  const expectedColumns = (maxX - minX + 1) * (maxZ - minZ + 1);
  if (!Number.isSafeInteger(expectedColumns) || snapshot.columns.length !== expectedColumns) {
    context.addIssue({ code: "custom", message: "Terrain snapshot must contain exactly one column per X/Z coordinate", path: ["columns"] });
  }
  const seen = new Set<string>();
  const heights = new Map<string, number>();
  for (const [index, column] of snapshot.columns.entries()) {
    const key = `${column.x},${column.z}`;
    if (seen.has(key)) {
      context.addIssue({ code: "custom", message: "Duplicate terrain column", path: ["columns", index] });
    }
    seen.add(key);
    heights.set(key, column.surfaceY);
    if (column.x < minX || column.x > maxX || column.z < minZ || column.z > maxZ) {
      context.addIssue({ code: "custom", message: "Terrain column is outside snapshot bounds", path: ["columns", index] });
    }
    if (column.surfaceY < minY || column.surfaceY > maxY) {
      context.addIssue({ code: "custom", message: "Surface is outside snapshot bounds", path: ["columns", index, "surfaceY"] });
    }
    if (column.waterY !== null && (column.waterY < minY || column.waterY > maxY)) {
      context.addIssue({ code: "custom", message: "Water surface is outside snapshot bounds", path: ["columns", index, "waterY"] });
    }
  }
  for (const [index, column] of snapshot.columns.entries()) {
    const neighbors = [
      heights.get(`${column.x - 1},${column.z}`),
      heights.get(`${column.x + 1},${column.z}`),
      heights.get(`${column.x},${column.z - 1}`),
      heights.get(`${column.x},${column.z + 1}`)
    ].filter((height): height is number => height !== undefined);
    const expectedSlope = neighbors.reduce((maximum, height) => Math.max(maximum, Math.abs(column.surfaceY - height)), 0);
    if (column.slope !== expectedSlope) {
      context.addIssue({ code: "custom", message: "Slope must equal the maximum height difference to neighboring columns", path: ["columns", index, "slope"] });
    }
  }
});

export const VolumeSnapshotSchema = z.object({
  schemaVersion: z.literal(1),
  snapshotId: uuid,
  capturedAt: timestamp,
  bounds: SnapshotBoundsSchema,
  claimRevision: z.string().min(1).max(128),
  palette: z.array(z.string().min(1).max(256)).min(1).max(65_536).refine(
    (palette) => new Set(palette).size === palette.length,
    "Palette entries must be unique"
  ),
  indices: z.array(z.int().min(0)).max(65_536)
}).strict().superRefine((snapshot, context) => {
  const dimensions = snapshot.bounds.min.map((min, axis) => snapshot.bounds.max[axis]! - min + 1);
  const volume = dimensions.reduce((product, dimension) => product * dimension, 1);
  if (!Number.isSafeInteger(volume) || volume !== snapshot.indices.length) {
    context.addIssue({ code: "custom", message: "Volume indices must exactly match bounds volume", path: ["indices"] });
  }
  snapshot.indices.forEach((index, position) => {
    if (index >= snapshot.palette.length) {
      context.addIssue({ code: "custom", message: "Palette index is out of range", path: ["indices", position] });
    }
  });
});

export const ClaimCheckSchema = z.object({
  schemaVersion: z.literal(1),
  world: z.string().min(1).max(128),
  position: vector,
  status: z.enum(["allowed", "protected", "unknown"]),
  revision: z.string().min(1).max(128)
}).strict();

export type SnapshotBounds = z.infer<typeof SnapshotBoundsSchema>;
export type SettlementBounds = z.infer<typeof SettlementBoundsSchema>;
export type BridgeRequest = z.infer<typeof BridgeRequestSchema>;
export type BridgeResponse = z.infer<typeof BridgeResponseSchema>;
export type BridgeError = z.infer<typeof BridgeErrorSchema>;
export type TerrainSnapshot = z.infer<typeof TerrainSnapshotSchema>;
export type VolumeSnapshot = z.infer<typeof VolumeSnapshotSchema>;
export type ClaimCheck = z.infer<typeof ClaimCheckSchema>;

export function isWithinSettlementBounds(bounds: SnapshotBounds, settlement: SettlementBounds): boolean {
  return bounds.world === settlement.world
    && bounds.min[0] >= settlement.minX && bounds.max[0] <= settlement.maxX
    && bounds.min[1] >= settlement.minY && bounds.max[1] <= settlement.maxY
    && bounds.min[2] >= settlement.minZ && bounds.max[2] <= settlement.maxZ;
}

export function validateBridgeRequest(
  input: unknown,
  settlement: SettlementBounds,
  limits: { maxBlocks: number; maxChunks: number }
): BridgeRequest {
  const request = BridgeRequestSchema.parse(input);
  if (!("bounds" in request)) return request;
  if (!isWithinSettlementBounds(request.bounds, settlement)) {
    throw new BridgeRequestError("BOUNDS", "Requested bounds are outside the configured settlement zone");
  }
  const [minX, minY, minZ] = request.bounds.min;
  const [maxX, maxY, maxZ] = request.bounds.max;
  const dimensions = [maxX - minX + 1, maxY - minY + 1, maxZ - minZ + 1];
  const blocks = dimensions.reduce((product, dimension) => product * dimension, 1);
  const chunks = (Math.floor(maxX / 16) - Math.floor(minX / 16) + 1)
    * (Math.floor(maxZ / 16) - Math.floor(minZ / 16) + 1);
  if (!Number.isSafeInteger(blocks) || blocks > limits.maxBlocks || chunks > limits.maxChunks) {
    throw new BridgeRequestError("LIMIT", "Requested snapshot exceeds configured size limits");
  }
  return request;
}

export class BridgeRequestError extends Error {
  constructor(readonly code: BridgeError["code"], message: string) {
    super(message);
    this.name = "BridgeRequestError";
  }
}
