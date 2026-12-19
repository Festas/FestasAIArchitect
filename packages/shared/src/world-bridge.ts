import { z } from "zod";

const uuid = z.uuid().refine((value) => value === value.toLowerCase());
const timestamp = z.iso.datetime({ offset: true });

/** Edge length of one macro cell in blocks. */
export const WORLD_MACRO_CELL = 32;
/** Macro cells per region edge; a world.macro reply holds WORLD_REGION_CELLS x WORLD_REGION_CELLS cells. */
export const WORLD_REGION_CELLS = 16;
/** Blocks per region edge (the unit of region files and of world.macro). */
export const WORLD_REGION_BLOCKS = WORLD_MACRO_CELL * WORLD_REGION_CELLS;
/** The water entry of a world.columns column without water. */
export const WORLD_NO_WATER = -32_768;
/** Columns, inclusive block span per axis and distinct chunks one world.columns request may cover. */
export const WORLD_MAX_COLUMNS = 16_384;
export const WORLD_MAX_COLUMN_SPAN = 1_023;
export const WORLD_MAX_COLUMN_CHUNKS = 256;
export const WORLD_PREGEN_MIN_RADIUS = 64;
export const WORLD_PREGEN_MAX_RADIUS = 2_048;

const MACRO_CELLS = WORLD_REGION_CELLS * WORLD_REGION_CELLS;
const MAX_REGIONS = 4_096;
const MAX_REGION_COORDINATE = 58_594;
const MAX_COORDINATE = 30_000_000;
const MAX_PALETTE = 1_024;

const worldName = z.string().min(1).max(128);
const regionCoordinate = z.int().min(-MAX_REGION_COORDINATE).max(MAX_REGION_COORDINATE);
const coordinate = z.int().min(-MAX_COORDINATE).max(MAX_COORDINATE);
const height = z.int().min(-2_048).max(2_048);
const percent = z.int().min(0).max(100);
const byte = z.int().min(0).max(255);
const columnStep = z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]);
const biomeKey = z.string().max(128).regex(/^[a-z0-9_.-]+:[a-z0-9_./-]+$/);

const requestEnvelope = {
  schemaVersion: z.literal(1),
  requestId: uuid,
  deadline: timestamp,
  world: worldName
};

interface ColumnWindow {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  step: number;
}

/** Columns along one axis of a window: the sample at min, min + step, ... up to max. */
function columnCount(min: number, max: number, step: number): number {
  return Math.floor((max - min) / step) + 1;
}

/** Distinct chunks along one axis that hold at least one of the sampled columns. */
function chunkSpan(min: number, count: number, step: number): number {
  return Math.floor((min + (count - 1) * step) / 16) - Math.floor(min / 16) + 1;
}

function columnWindowProblem(window: ColumnWindow): string | undefined {
  if (window.maxX < window.minX || window.maxZ < window.minZ) return "Window is inverted";
  if (window.maxX - window.minX > WORLD_MAX_COLUMN_SPAN || window.maxZ - window.minZ > WORLD_MAX_COLUMN_SPAN) {
    return "Window is too wide";
  }
  const width = columnCount(window.minX, window.maxX, window.step);
  const depth = columnCount(window.minZ, window.maxZ, window.step);
  if (width * depth > WORLD_MAX_COLUMNS) return "Window has too many columns";
  const chunks = chunkSpan(window.minX, width, window.step) * chunkSpan(window.minZ, depth, window.step);
  if (chunks > WORLD_MAX_COLUMN_CHUNKS) return "Window needs too many chunks";
  return undefined;
}

const indexRequest = z.strictObject({
  ...requestEnvelope,
  operation: z.literal("world.index")
});

const macroRequest = z.strictObject({
  ...requestEnvelope,
  operation: z.literal("world.macro"),
  rx: regionCoordinate,
  rz: regionCoordinate
});

const columnsRequest = z.strictObject({
  ...requestEnvelope,
  operation: z.literal("world.columns"),
  minX: coordinate,
  minZ: coordinate,
  maxX: coordinate,
  maxZ: coordinate,
  step: columnStep
}).superRefine((request, context) => {
  const problem = columnWindowProblem(request);
  if (problem !== undefined) context.addIssue({ code: "custom", message: problem });
});

const pregenRequest = z.strictObject({
  ...requestEnvelope,
  operation: z.literal("world.pregen"),
  x: coordinate,
  z: coordinate,
  radius: z.int().min(WORLD_PREGEN_MIN_RADIUS).max(WORLD_PREGEN_MAX_RADIUS)
});

/** Read and ops requests about the generated world; they never place a block. */
export const WorldRequestSchema = z.discriminatedUnion("operation", [
  indexRequest,
  macroRequest,
  columnsRequest,
  pregenRequest
]);

function resultEnvelope<Operation extends string>(operation: Operation) {
  return {
    schemaVersion: z.literal(1),
    requestId: uuid,
    status: z.literal("ok"),
    operation: z.literal(operation),
    world: worldName
  };
}

function palette(max: number) {
  return z.array(biomeKey).max(max).refine((keys) => new Set(keys).size === keys.length, "Duplicate palette entry");
}

const indexResult = z.strictObject({
  ...resultEnvelope("world.index"),
  /** [rx, rz, modified time in seconds, size in KiB], nearest to the spawn first. */
  regions: z.array(z.tuple([regionCoordinate, regionCoordinate, z.int().min(0), z.int().min(0)])).max(MAX_REGIONS),
  /** "probe" lists a square around the spawn because the region files could not be listed; entries are only maybes. */
  source: z.enum(["files", "probe"]),
  spawn: z.tuple([coordinate, coordinate]),
  /** Half the world border's side length in blocks. */
  border: z.int().min(0).max(MAX_COORDINATE),
  chunky: z.boolean()
}).superRefine((index, context) => {
  const seen = new Set<string>();
  for (const [rx, rz] of index.regions) {
    const key = `${rx}:${rz}`;
    if (seen.has(key)) {
      context.addIssue({ code: "custom", message: "Duplicate region", path: ["regions"] });
      return;
    }
    seen.add(key);
  }
});

const macroCells = <T extends z.ZodType>(item: T) => z.array(item).length(MACRO_CELLS);

const macroResult = z.strictObject({
  ...resultEnvelope("world.macro"),
  cell: z.literal(WORLD_MACRO_CELL),
  n: z.literal(WORLD_REGION_CELLS),
  palette: palette(MACRO_CELLS),
  /** 0 = chunk not generated, 1 = sampled, 2 = not reached before the deadline. */
  gen: macroCells(z.int().min(0).max(2)),
  ground: macroCells(height),
  /** Percent of samples with water above the ground. */
  wet: macroCells(percent),
  /** Deepest water above the ground in blocks. */
  depth: macroCells(byte),
  rough: macroCells(byte),
  tree: macroCells(percent),
  built: macroCells(percent),
  biome: macroCells(z.int().min(0).max(MAX_PALETTE)),
  /** 0 = allowed, 1 = protected, 2 = unknown. */
  claim: macroCells(z.int().min(0).max(2))
}).superRefine((macro, context) => {
  for (let index = 0; index < MACRO_CELLS; index += 1) {
    if (macro.gen[index] === 1) {
      if (macro.biome[index] >= macro.palette.length) {
        context.addIssue({ code: "custom", message: "Biome index is outside the palette", path: ["biome", index] });
        return;
      }
    } else if (macro.ground[index] !== 0 || macro.wet[index] !== 0 || macro.depth[index] !== 0
      || macro.rough[index] !== 0 || macro.tree[index] !== 0 || macro.built[index] !== 0
      || macro.biome[index] !== 0 || macro.claim[index] !== 0) {
      context.addIssue({ code: "custom", message: "Unsampled cell carries data", path: ["gen", index] });
      return;
    }
  }
});

const columnsResult = z.strictObject({
  ...resultEnvelope("world.columns"),
  minX: coordinate,
  minZ: coordinate,
  width: z.int().min(1).max(WORLD_MAX_COLUMN_SPAN + 1),
  depth: z.int().min(1).max(WORLD_MAX_COLUMN_SPAN + 1),
  step: columnStep,
  palette: palette(MAX_PALETTE),
  /** Row-major, index = row * width + column; column (i, j) is block (minX + i * step, minZ + j * step). */
  ground: z.array(height).max(WORLD_MAX_COLUMNS),
  /** Y of the topmost water or ice, WORLD_NO_WATER when the column has none. */
  water: z.array(z.union([z.literal(WORLD_NO_WATER), height])).max(WORLD_MAX_COLUMNS),
  biome: z.array(z.int().min(0).max(MAX_PALETTE)).max(WORLD_MAX_COLUMNS),
  /** Blocks of trees and plants above the ground; 0 under water. */
  canopy: z.array(byte).max(WORLD_MAX_COLUMNS),
  /** 1 when the chunk exists and was read; the other columns carry neutral values. */
  known: z.array(z.union([z.literal(0), z.literal(1)])).max(WORLD_MAX_COLUMNS)
}).superRefine((columns, context) => {
  const size = columns.width * columns.depth;
  if (size > WORLD_MAX_COLUMNS) {
    context.addIssue({ code: "custom", message: "Too many columns", path: ["width"] });
    return;
  }
  for (const key of ["ground", "water", "biome", "canopy", "known"] as const) {
    if (columns[key].length !== size) {
      context.addIssue({ code: "custom", message: "Array length does not match width * depth", path: [key] });
      return;
    }
  }
  for (let index = 0; index < size; index += 1) {
    if (columns.known[index] === 1) {
      if (columns.biome[index] >= columns.palette.length) {
        context.addIssue({ code: "custom", message: "Biome index is outside the palette", path: ["biome", index] });
        return;
      }
    } else if (columns.ground[index] !== 0 || columns.water[index] !== WORLD_NO_WATER
      || columns.biome[index] !== 0 || columns.canopy[index] !== 0) {
      context.addIssue({ code: "custom", message: "Unknown column carries data", path: ["known", index] });
      return;
    }
  }
});

const pregenResult = z.strictObject({
  ...resultEnvelope("world.pregen"),
  x: coordinate,
  z: coordinate,
  radius: z.int().min(WORLD_PREGEN_MIN_RADIUS).max(WORLD_PREGEN_MAX_RADIUS),
  /** The Chunky commands were accepted; the task itself runs on in the background. */
  started: z.literal(true)
});

const worldFailure = z.strictObject({
  schemaVersion: z.literal(1),
  requestId: uuid,
  status: z.literal("error"),
  operation: z.enum(["world.index", "world.macro", "world.columns", "world.pregen", "world.unknown"]),
  error: z.strictObject({
    code: z.enum(["BOUNDS", "LIMIT", "TIMEOUT", "UNLOADED", "PAUSED", "INTERNAL"]),
    message: z.string().max(200)
  })
});

export const WorldResultSchema = z.discriminatedUnion("status", [
  z.discriminatedUnion("operation", [indexResult, macroResult, columnsResult, pregenResult]),
  worldFailure
]);

export type WorldRequest = z.infer<typeof WorldRequestSchema>;
export type WorldResult = z.infer<typeof WorldResultSchema>;
export type WorldIndexResult = z.infer<typeof indexResult>;
export type WorldMacroResult = z.infer<typeof macroResult>;
export type WorldColumnsResult = z.infer<typeof columnsResult>;
export type WorldPregenResult = z.infer<typeof pregenResult>;
export type WorldFailure = z.infer<typeof worldFailure>;
