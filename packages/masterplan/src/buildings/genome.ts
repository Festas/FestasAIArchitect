import type { Feature, Roof, Volume } from "./schema.js";
import type { z } from "zod";
import type { VolumeSchema } from "./schema.js";

/** Weighted choice list. */
export type W<T> = readonly (readonly [T, number])[];

export type RoofName = Roof["type"];
export type PitchName = Roof["pitch"];
export type WallName = Volume["walls"];
export type WindowName = Volume["windows"];
export type FeatureName = Feature["type"];
export type DoorStyleName = NonNullable<Volume["door"]>["style"];
export type YardName = "none" | "garden" | "court" | "fenced" | "orchard" | "market" | "stable" | "paved" | "graveyard" | "crops";
export type VolumeDraft = z.input<typeof VolumeSchema>;

/** The ground plans a building can grow from; roles weight them and kits bias them. */
export const MASS_KINDS = ["single", "ell", "tee", "back_wing", "lean_to", "tower_side", "tower_center", "courtyard", "stepped", "twin", "skew", "cluster",
  "row", "hall_towers", "centre_dome", "round", "nave", "apse", "pagoda", "mill", "gatehouse", "tower"] as const;
export type MassKind = typeof MASS_KINDS[number];
