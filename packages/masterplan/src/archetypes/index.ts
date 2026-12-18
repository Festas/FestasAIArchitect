import type { V2 } from "../geo.js";
import type { MasterPlan } from "../plan.js";
import type { Heightfield } from "../terrain.js";
import { organicVillage } from "./organic_village.js";
import { citadelCity } from "./citadel_city.js";
import { templeComplex } from "./temple_complex.js";
import { terracedHillTown } from "./terraced_hill_town.js";
import { harborTown } from "./harbor_town.js";
import { fortressStronghold } from "./fortress_stronghold.js";
import { ruinedRealm } from "./ruined_realm.js";
import { monasteryGardens } from "./monastery_gardens.js";

export type Knobs = Record<string, number | string | boolean | undefined>;

export interface ArchetypeInput {
  seed: number;
  hf: Heightfield;
  center: V2;
  /** Overall radius in blocks (the plan stays inside it); 80..300. */
  radius: number;
  /** Style kit id of the main culture (see KITS). */
  kit: string;
  name: string;
  concept: string;
  /** Optional per-archetype tuning knobs; unknown keys are ignored and values are clamped to the declared ranges. */
  knobs?: Knobs;
  /** Signatures of recent plans and buildings to avoid repeating (variety pressure). */
  avoid?: readonly string[];
}

export interface Archetype {
  id: string;
  label: string;
  /** One or two sentences for prompts. */
  blurb: string;
  knobs: { name: string; min: number; max: number; default: number; about: string }[];
  /** 0..1 how well the terrain around `center` suits this archetype (flatness, water, relief ...). */
  suitability(hf: Heightfield, center: V2, radius: number): number;
  generate(input: ArchetypeInput): MasterPlan;
}

/** Registry of layout generators. */
export const ARCHETYPES: Record<string, Archetype> = {};
for (const a of [citadelCity, templeComplex, organicVillage, terracedHillTown, harborTown, fortressStronghold, monasteryGardens, ruinedRealm]) ARCHETYPES[a.id] = a;

export const ARCHETYPE_IDS: string[] = Object.keys(ARCHETYPES);

export function archetypeCatalog(): string[] {
  return Object.values(ARCHETYPES).map(a => `${a.id}: ${a.blurb} knobs: ${a.knobs.map(k => `${k.name}(${k.min}-${k.max})`).join(", ")}`);
}

/** Compact layout fingerprint of a plan (archetype, kit, scale, orientation, landmarks, counts) used for variety pressure. */
export function planSignature(plan: MasterPlan): string {
  const kinds = new Map<string, number>();
  let buildings = 0, walls = 0, fields = 0;
  for (const e of plan.elements) {
    if (e.type === "monument") kinds.set(e.kind, (kinds.get(e.kind) ?? 0) + 1);
    else if (e.type === "building") buildings++;
    else if (e.type === "wall") walls++;
    else if (e.type === "field") fields++;
  }
  const mon = [...kinds.entries()].sort((p, q) => (p[0] < q[0] ? -1 : 1)).map(([k, n]) => (n > 1 ? `${k}x${n}` : k)).join("+") || "none";
  const bearing = plan.gates[0] ? Math.round(plan.gates[0].bearing / 45) % 8 : 0;
  return `${plan.archetype}:${plan.kit}:r${Math.round(plan.radius / 40)}:g${plan.gates.length}b${bearing}:m=${mon}:w${walls}:b${Math.round(buildings / 25)}:f${Math.round(fields / 25)}`;
}

/** Generate a plan; when its signature matches one in `input.avoid`, re-roll up to three times with a different layout salt. */
export function generatePlan(archetype: string, input: ArchetypeInput): MasterPlan {
  const a = ARCHETYPES[archetype];
  if (!a) throw new RangeError(`Unknown archetype ${archetype}`);
  let plan = a.generate(input);
  const avoid = input.avoid ?? [];
  for (let k = 1; k <= 3 && avoid.length && avoid.includes(planSignature(plan)); k++) {
    plan = a.generate({ ...input, knobs: { ...input.knobs, _salt: k * 7919 + (typeof input.knobs?._salt === "number" ? input.knobs._salt : 0) } });
  }
  return plan;
}
