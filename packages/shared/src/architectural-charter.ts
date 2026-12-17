import { z } from "zod";
import { blockNameSchema, blockStateSchema, positionSchema } from "./blueprints.js";

export const SettlementEraSchema = z.enum(["PIONEER_CAMP", "EARLY_VILLAGE", "GROWING_TOWN", "MATURE_CITY"]);
export type SettlementEra = z.infer<typeof SettlementEraSchema>;

const description = z.string().trim().min(1).max(160).regex(/^[\p{L}\p{M}\p{N} ,.'’():-]+$/u);
const localPalette = z.array(blockNameSchema).min(1).max(6)
  .refine(blocks => new Set(blocks).size === blocks.length);
const eraPalette = z.strictObject({
  primary: localPalette,
  accent: localPalette,
  road: blockNameSchema,
  light: blockNameSchema
});

export const ArchitecturalCharterSchema = z.strictObject({
  schemaVersion: z.literal(1),
  name: description.max(60),
  identity: description,
  siteRationale: description,
  form: z.strictObject({
    roof: z.enum(["flat", "gable", "hip", "shed"]),
    roofRise: z.int().min(0).max(6),
    overhang: z.int().min(0).max(2),
    facadeRhythm: z.int().min(2).max(5),
    windows: z.enum(["narrow", "paired", "wide"])
  }).refine(form => (form.roof === "flat") === (form.roofRise === 0)),
  eraPalettes: z.strictObject({
    PIONEER_CAMP: eraPalette,
    EARLY_VILLAGE: eraPalette,
    GROWING_TOWN: eraPalette,
    MATURE_CITY: eraPalette
  })
});

export type ArchitecturalCharter = z.infer<typeof ArchitecturalCharterSchema>;

export const PhysicalProjectSchema = z.strictObject({
  version: z.literal(1),
  id: z.uuid(),
  mode: z.enum(["HYBRID_DEPOT", "AUTONOMOUS_SURVIVAL"]),
  schematic: z.string().regex(/^[a-z0-9_-]{1,128}$/),
  purpose: z.string().min(1).max(128),
  repair: z.int().min(0).max(2).optional(),
  route: z.enum(["road", "bridge"]).optional(),
  town: z.string().max(60).optional(),
  /** Phase of a multi-phase landmark (castle). Landmark blocks may carry full block states. */
  landmark: z.strictObject({
    id: z.uuid(), name: z.string().min(1).max(48), phase: z.int().min(0).max(63), phases: z.int().min(1).max(64)
  }).optional(),
  i: z.int(), j: z.int(),
  origin: positionSchema,
  blocks: z.array(z.strictObject({ position: positionSchema, state: blockStateSchema })).min(1).max(4096),
  roads: z.array(positionSchema).min(1).max(100)
});
export type PhysicalProject = z.infer<typeof PhysicalProjectSchema>;

/** Block name without namespace and properties, e.g. "oak_stairs" for "minecraft:oak_stairs[facing=north]". */
export const baseBlock = (state: string) => state.replace(/^minecraft:/, "").split("[")[0];
