import { z } from "zod";
import { blockNameSchema } from "./blueprints.js";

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
