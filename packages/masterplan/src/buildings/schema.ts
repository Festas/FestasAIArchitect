import { z } from "zod";

/**
 * Building description in the building's own frame: +x east, +z south, the front door looks south at yaw 0.
 * `designBuilding` (spec.ts) invents these; `compileBuilding` (compile.ts) turns them into blocks at any yaw.
 */
export const ROOF_TYPES = ["gable", "hip", "half_hip", "gambrel", "mansard", "cone", "dome", "onion", "spire", "flat", "crenellated", "shed",
  "stepped", "pagoda", "barrel"] as const;
export const WALL_STYLES = ["plain", "timber_frame", "banded", "rusticated", "arcade", "buttressed", "stucco", "log", "open", "vertical", "adobe"] as const;
export const WINDOW_STYLES = ["none", "slit", "small", "tall", "arched", "round", "shutters", "lancet", "grid", "lattice"] as const;
export const DOOR_STYLES = ["none", "single", "double", "arched", "portal"] as const;
export const FEATURE_TYPES = ["chimney", "dormer", "porch", "balcony", "stairs", "buttresses", "banner", "awning", "lantern_post",
  "well", "cart", "crates", "hay", "sign", "flower_boxes", "tower_cap", "weathervane", "gargoyles", "colonnade", "chain_lamp",
  "hoist", "tank", "pergola", "sails", "wheel", "torii", "bell", "stack", "cupola", "arch", "stilts"] as const;
export const YARD_KINDS = ["none", "garden", "court", "fenced", "orchard", "market", "stable", "paved", "graveyard", "crops"] as const;

const int = (min: number, max: number) => z.int().min(min).max(max);
const id = z.string().regex(/^[a-z][a-z0-9_]{0,15}$/);

export const ShapeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("rect"), w: int(3, 64), d: int(3, 64) }),
  z.strictObject({ kind: z.literal("ell"), w: int(3, 64), d: int(3, 64) }),
  z.strictObject({ kind: z.literal("ngon"), r: int(2, 32), n: int(5, 12) }),
  z.strictObject({ kind: z.literal("poly"), pts: z.array(z.tuple([int(-48, 48), int(-48, 48)])).min(3).max(16) })
]);
export type Shape = z.infer<typeof ShapeSchema>;

export const RoofSchema = z.strictObject({
  type: z.enum(ROOF_TYPES),
  pitch: z.enum(["flat", "low", "mid", "steep"]).default("mid"),
  overhang: int(0, 2).default(1),
  /** Along which side of the volume's own frame the ridge of a gable runs. */
  ridge: z.enum(["long", "short"]).default("long"),
  trim: z.boolean().default(true),
  /** High side of a shed roof (in the volume's own frame). */
  lean: z.enum(["front", "back", "left", "right"]).optional()
});
export type Roof = z.infer<typeof RoofSchema>;

export const VolumeSchema = z.strictObject({
  id,
  shape: ShapeSchema,
  /** Centre of the volume in the building frame, and its own turn against the building (degrees). */
  at: z.tuple([int(-48, 48), int(-48, 48)]),
  yaw: z.number().min(-180).max(180).default(0),
  floors: int(1, 8),
  floorHeight: int(3, 8).default(4),
  plinth: int(0, 3).default(1),
  elevation: int(0, 16).default(0),
  roof: RoofSchema,
  walls: z.enum(WALL_STYLES).default("plain"),
  windows: z.enum(WINDOW_STYLES).default("small"),
  rhythm: int(2, 8).default(4),
  door: z.strictObject({ side: z.enum(["front", "back", "left", "right"]).default("front"), style: z.enum(DOOR_STYLES).default("single") }).optional(),
  jetty: z.boolean().default(false),
  accent: z.boolean().default(false),
  /** Open rafters instead of a flat ceiling under the roof (halls, barns, naves). */
  vaulted: z.boolean().default(false)
});
export type Volume = z.infer<typeof VolumeSchema>;

export const FeatureSchema = z.strictObject({
  type: z.enum(FEATURE_TYPES),
  volume: id.optional(),
  side: z.enum(["front", "back", "left", "right"]).optional(),
  count: int(1, 12).optional(),
  size: int(1, 16).optional()
});
export type Feature = z.infer<typeof FeatureSchema>;

/** Indices into the kit's material lists; anything left out is derived from the seed. */
export const BuildingPaletteSchema = z.strictObject({
  wall: int(0, 15).optional(),
  /** Wall choice of the storeys above the first. */
  upper: int(0, 15).optional(),
  roof: int(0, 15).optional(),
  trim: int(0, 15).optional(),
  timber: z.string().regex(/^[a-z_]{3,16}$/).optional(),
  /** Colour of awnings, banners and rugs. */
  tint: z.string().regex(/^[a-z_]{3,16}$/).optional()
});
export type BuildingPalette = z.infer<typeof BuildingPaletteSchema>;

export const BuildingSpecSchema = z.strictObject({
  version: z.literal(1),
  role: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/),
  kit: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/),
  seed: int(0, 2_147_483_647),
  volumes: z.array(VolumeSchema).min(1).max(8),
  features: z.array(FeatureSchema).max(16).default([]),
  yard: z.enum(YARD_KINDS).default("none"),
  name: z.string().max(40).optional(),
  /** 0 = intact, 1 = a heap of overgrown rubble: missing wall chunks, collapsed roofs, moss and vines. */
  ruin: z.number().min(0).max(1).default(0),
  palette: BuildingPaletteSchema.optional()
});
export type BuildingSpec = z.infer<typeof BuildingSpecSchema>;
