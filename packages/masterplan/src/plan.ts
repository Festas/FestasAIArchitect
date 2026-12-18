import { z } from "zod";
import { BuildingSpecSchema } from "./buildings/schema.js";

/**
 * The master plan: a vector description of a whole settlement or megastructure in world coordinates. Nothing in it
 * is a block; `fit` grades it against the surveyed terrain and the rasterizers turn tiles of it into blocks.
 */
const coord = z.number().finite().min(-30_000_000).max(30_000_000);
export const V2Schema = z.tuple([coord, coord]);
const id = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/);
const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[\p{L}\p{M}\p{N} .,:;!?'’()\-–/&]+$/u);
const poly = z.array(V2Schema).min(3).max(96);
const path = z.array(V2Schema).min(2).max(160);
const surface = z.string().regex(/^[a-z][a-z_]{0,15}$/);

export const ROAD_KINDS = ["avenue", "street", "lane", "trail", "ring", "processional", "causeway"] as const;
export const CROPS_ALL = ["wheat", "carrots", "potatoes", "beetroots", "hay", "orchard", "vineyard", "pasture", "meadow", "pumpkin", "melon"] as const;
export const PARK_STYLES = ["formal", "wild", "orchard", "cemetery", "garden", "grove"] as const;
export const WALL_KINDS = ["stone", "palisade", "hedge", "retaining", "rampart"] as const;
export const DISTRICT_ROLES = ["core", "market", "residential", "craft", "farm", "sacred", "military", "harbor", "outskirts", "ruin", "garden", "civic"] as const;

const base = { id, priority: z.int().min(0).max(100).default(50), district: id.optional() };

export const RoadSchema = z.strictObject({
  ...base, type: z.literal("road"), kind: z.enum(ROAD_KINDS), path, closed: z.boolean().default(false),
  width: z.int().min(1).max(21), lamps: z.enum(["none", "sparse", "regular"]).default("sparse"), curb: z.boolean().default(false),
  /** How strongly the compiler may bend the control points into a spline (0 keeps the polyline). */
  smooth: z.number().min(0).max(1).default(0.6)
});
export const WallSchema = z.strictObject({
  ...base, type: z.literal("wall"), kind: z.enum(WALL_KINDS), path, closed: z.boolean().default(false),
  height: z.int().min(2).max(32), thickness: z.int().min(1).max(8),
  towers: z.strictObject({ spacing: z.int().min(8).max(120), radius: z.int().min(2).max(8), height: z.int().min(2).max(24) }).optional(),
  gates: z.array(z.strictObject({ at: z.number().min(0).max(1), width: z.int().min(3).max(15) })).max(12).default([]),
  crenellated: z.boolean().default(true)
});
export const PlazaSchema = z.strictObject({
  ...base, type: z.literal("plaza"), poly, surface: surface.default("plaza"),
  features: z.array(z.enum(["fountain", "monument", "market", "well", "trees", "obelisk", "benches", "lanterns", "statue"])).max(8).default([])
});
export const FieldSchema = z.strictObject({
  ...base, type: z.literal("field"), poly, crop: z.enum(CROPS_ALL), angle: z.number().min(-180).max(180).default(0),
  fence: z.boolean().default(false), hedge: z.boolean().default(false)
});
export const GroveSchema = z.strictObject({
  ...base, type: z.literal("grove"), poly, species: z.array(z.enum(["oak", "birch", "spruce", "dark_oak", "cherry", "acacia", "jungle", "mangrove", "pale_oak", "azalea"])).min(1).max(5),
  density: z.number().min(0.02).max(1), clearings: z.number().min(0).max(1).default(0.15)
});
export const ParkSchema = z.strictObject({
  ...base, type: z.literal("park"), poly, style: z.enum(PARK_STYLES), features: z.array(z.enum(["pond_bed", "paths", "benches", "statue", "lanterns", "flowerbeds", "gazebo"])).max(6).default([])
});
export const BuildingElSchema = z.strictObject({
  ...base, type: z.literal("building"), at: V2Schema, yaw: z.number().min(-180).max(180),
  /** World polygon of the footprint including walls, filled in when the plan is generated. */
  poly, spec: BuildingSpecSchema,
  /** Floor height (the y of the floor block); set by the fitter. */
  pad: z.int().min(-64).max(319).optional(),
  /** Index of the road this building's door faces and the access point on it. */
  access: V2Schema.optional()
});
export const MonumentSchema = z.strictObject({
  ...base, type: z.literal("monument"), kind: z.string().regex(/^[a-z][a-z_]{1,23}$/), at: V2Schema, yaw: z.number().min(-180).max(180),
  poly, params: z.record(z.string().max(24), z.union([z.number().finite(), z.string().max(48), z.boolean()])).default({}),
  pad: z.int().min(-64).max(319).optional(), height: z.int().min(1).max(160).default(24)
});
export const TerraceSchema = z.strictObject({
  ...base, type: z.literal("terrace"), poly, level: z.int().min(-64).max(319).optional(), blend: z.int().min(0).max(24).default(6)
});

export const ElementSchema = z.discriminatedUnion("type", [RoadSchema, WallSchema, PlazaSchema, FieldSchema, GroveSchema, ParkSchema, BuildingElSchema, MonumentSchema, TerraceSchema]);
export type Element = z.infer<typeof ElementSchema>;
export type RoadEl = z.infer<typeof RoadSchema>;
export type WallEl = z.infer<typeof WallSchema>;
export type PlazaEl = z.infer<typeof PlazaSchema>;
export type FieldEl = z.infer<typeof FieldSchema>;
export type GroveEl = z.infer<typeof GroveSchema>;
export type ParkEl = z.infer<typeof ParkSchema>;
export type BuildingEl = z.infer<typeof BuildingElSchema>;
export type MonumentEl = z.infer<typeof MonumentSchema>;
export type TerraceEl = z.infer<typeof TerraceSchema>;

export const DistrictSchema = z.strictObject({
  id, name: text(40), role: z.enum(DISTRICT_ROLES), poly, kit: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/), story: text(200).optional()
});
export type District = z.infer<typeof DistrictSchema>;

export const ReviewSchema = z.strictObject({
  score: z.number().min(0).max(10),
  metrics: z.record(z.string().max(32), z.number().finite()),
  defects: z.array(z.strictObject({ code: z.string().max(32), severity: z.number().min(0).max(3), detail: z.string().max(200) })).max(24),
  strengths: z.array(z.string().max(160)).max(8).default([])
});
export type PlanReview = z.infer<typeof ReviewSchema>;

export const MasterPlanSchema = z.strictObject({
  version: z.literal(1),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{3,40}$/),
  name: text(48),
  /** Free text: the archetype generator that produced the layout, or an invented movement. */
  archetype: z.string().regex(/^[a-z][a-z0-9_ -]{1,31}$/),
  concept: text(600),
  seed: z.int().min(0).max(2_147_483_647),
  revision: z.int().min(0).max(1000).default(0),
  center: V2Schema,
  radius: z.number().min(20).max(400),
  kit: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/),
  districts: z.array(DistrictSchema).max(24),
  elements: z.array(ElementSchema).max(3000),
  /** Where long-distance roads arrive: position, outward bearing in degrees, kind. */
  gates: z.array(z.strictObject({ at: V2Schema, bearing: z.number().min(-180).max(360), kind: z.enum(["main", "side", "postern", "harbor"]) })).max(12).default([]),
  chronicle: z.array(text(200)).max(12).default([]),
  review: ReviewSchema.optional()
});
export type MasterPlan = z.infer<typeof MasterPlanSchema>;

/** Axis-aligned extent of everything in the plan, with a margin for blended terrain. */
export function planBounds(plan: MasterPlan, margin = 12) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  const take = (p: readonly [number, number]) => { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minZ = Math.min(minZ, p[1]); maxZ = Math.max(maxZ, p[1]); };
  for (const e of plan.elements) {
    if ("poly" in e) e.poly.forEach(take);
    if ("path" in e) e.path.forEach(take);
  }
  if (!Number.isFinite(minX)) { take([plan.center[0] - plan.radius, plan.center[1] - plan.radius]); take([plan.center[0] + plan.radius, plan.center[1] + plan.radius]); }
  return { minX: Math.floor(minX - margin), minZ: Math.floor(minZ - margin), maxX: Math.ceil(maxX + margin), maxZ: Math.ceil(maxZ + margin) };
}
