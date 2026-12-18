import { paletteHints, paletteReport, type PaletteReport } from "@festas/verifier";

/**
 * A single 1-10 grade from a vision model drifts from call to call and rewards a pleasant mood. The rubric splits
 * the judgement into small questions (five categories, eight visible defects) and the score is computed here, the
 * same way every time. The categories follow the four criteria of the GDMC settlement competition (adaptation to
 * the terrain, function, narrative, aesthetics), aesthetics split into silhouette and detail; the defect list works
 * like a checklist whose penalties are fixed, a model only has to say what it sees.
 */
export const RUBRIC_WEIGHTS = { silhouette: 1.5, detail: 1.5, function: 1, story: 1, terrain: 1 } as const;
export type RubricCategory = keyof typeof RUBRIC_WEIGHTS;
export const RUBRIC_CATEGORIES = Object.keys(RUBRIC_WEIGHTS) as RubricCategory[];

export const DEFECT_PENALTIES = {
  flat_walls: 1.5, flush_roof: 1, monotone_palette: 1.5, floating_parts: 1.5,
  no_entrance: 1, terrain_clash: 1, unlit: 0.5, proportion_off: 0.5
} as const;
export type Defect = keyof typeof DEFECT_PENALTIES;
const DEFECTS = Object.keys(DEFECT_PENALTIES) as Defect[];

const FIXES: Record<Defect, string> = {
  flat_walls: "Break the flat walls with recesses, buttresses, a jetty or a change of material",
  flush_roof: "Give the roof overhang, a steeper pitch, dormers or a chimney instead of a flush lid",
  monotone_palette: "Use a contrasting base, frame, trim and roof material instead of one block",
  floating_parts: "Connect every floating part to the ground or to a support below it",
  no_entrance: "Mark the entrance with a porch, steps, a lantern or a framed door",
  terrain_clash: "Grade a foundation and terrace into the slope so the building grows out of the ground",
  unlit: "Add lanterns at the entrance, the eaves and the windows",
  proportion_off: "Correct the proportions: height, width and roof should relate in simple ratios"
};

/** The prompt block that asks for the rubric. `site` adds the terrain question for builds standing on real ground. */
export function rubricPrompt(site: boolean) {
  return `Rate each category as an integer 0-10 and list every defect you can SEE in the picture (a defect is a fact, not a taste).
Categories: silhouette (massing, height variety, roof forms), detail (depth, overhangs, recesses, window rhythm, texture),
function (entrance emphasis, legible rooms, circulation), story (looks inhabited, fits its purpose and region)${site ? ", terrain (how the build meets the ground, grading, paths)" : ""}.
Defects: ${DEFECTS.join(", ")}.
`;
}

export interface Rubric { scores: Partial<Record<RubricCategory, number>>; defects: Defect[] }

/** Anything the model returned that is not a known category, a finite number or a known defect is ignored. */
export function readRubric(scores: unknown, defects: unknown): Rubric | undefined {
  if (!scores || typeof scores !== "object" || Array.isArray(scores)) return undefined;
  const valid: Rubric["scores"] = {};
  for (const category of RUBRIC_CATEGORIES) {
    const value = Number((scores as Record<string, unknown>)[category]);
    if ((scores as Record<string, unknown>)[category] !== undefined && Number.isFinite(value)) valid[category] = Math.min(10, Math.max(0, Math.round(value)));
  }
  if (Object.keys(valid).length < 3) return undefined;
  const found = new Set<Defect>();
  if (Array.isArray(defects)) for (const item of defects.slice(0, 16)) if (DEFECTS.includes(item as Defect)) found.add(item as Defect);
  return { scores: valid, defects: [...found] };
}

/** Weighted mean of the answered categories minus the fixed penalties, between 1 and 10, one decimal. */
export function rubricScore({ scores, defects }: Rubric) {
  let weight = 0, total = 0;
  for (const category of RUBRIC_CATEGORIES) {
    const value = scores[category];
    if (value === undefined) continue;
    weight += RUBRIC_WEIGHTS[category];
    total += RUBRIC_WEIGHTS[category] * value;
  }
  const penalty = defects.reduce((sum, defect) => sum + DEFECT_PENALTIES[defect], 0);
  return Math.round(Math.min(10, Math.max(1, total / weight - penalty)) * 10) / 10;
}

export interface Judged { score: number; improve: string[]; scores?: Rubric["scores"]; defects?: Defect[] }

/**
 * Measured facts outrank what the model believes it saw: a palette that measures fine clears a claimed monotone
 * palette, a monotone one adds the defect, and every defect that applies becomes a concrete change for the next draft.
 */
export function withEvidence<V extends Judged>(verdict: V, palette?: PaletteReport): V {
  const defects = new Set(verdict.defects ?? []);
  if (palette && palette.blocks > 0) {
    if (palette.flags.includes("monotone") && verdict.scores) defects.add("monotone_palette");
    else if (!palette.flags.length && palette.materials >= 3 && palette.blocks >= 150) defects.delete("monotone_palette");
  }
  const improve = [...verdict.improve];
  const add = (text: string) => { if (improve.length < 5 && !improve.includes(text)) improve.push(text); };
  const hints = palette ? paletteHints(palette) : [];
  for (const hint of hints) add(hint);
  for (const defect of defects) if (!(defect === "monotone_palette" && hints.length)) add(FIXES[defect]);
  if (!verdict.scores) return { ...verdict, improve };
  const list = [...defects];
  return { ...verdict, defects: list, improve, score: rubricScore({ scores: verdict.scores, defects: list }) };
}

export { paletteReport };
