import { type V2, dist } from "./geo.js";
import type { Heightfield } from "./terrain.js";
import { ARCHETYPES } from "./archetypes/index.js";
import { terrainSense } from "./archetypes/common.js";

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export interface SiteScore {
  /** 0..1, higher is a better place to build a settlement or megastructure. */
  score: number;
  notes: string[];
  /** Raw measurements behind the score (flat, wet, steep, slope, relief, canopy, known, interest ...). */
  metrics: Record<string, number>;
}

/**
 * Rate a disc of terrain as a building site: buildable flat land, little water, gentle slopes, open ground, plus a bonus for
 * interesting features (shore, river, crest, relief). Unknown columns count against the site.
 */
export function scoreSite(hf: Heightfield, center: V2, radius: number): SiteScore {
  const s = terrainSense(hf, center, Math.max(8, radius));
  const notes: string[] = [];
  const shore = s.wet > 0.03 && s.wet < 0.4 ? 1 : 0;
  const hilly = clamp((s.relief - 0.1) / 0.3, 0, 1) * (s.steep < 0.25 ? 1 : 0.4);
  const crest = clamp(s.crest / Math.max(8, radius * 0.25), 0, 1);
  const interest = clamp(shore * 0.55 + s.rimSwitches / 6 * 0.2 + hilly * 0.45 + crest * 0.25, 0, 1);
  const open = 1 - clamp(s.canopy, 0, 1);
  const base = 0.08 + s.flat * 0.55 + open * 0.1 + interest * 0.2 + (s.wet < 0.3 ? 0.1 : 0) - s.wet * 0.9 - s.steep * 0.8 - Math.max(0, s.slope - 0.5) * 0.4;
  const score = clamp(base, 0, 1) * (0.25 + 0.75 * s.known);
  if (s.known < 0.8) notes.push(`${Math.round((1 - s.known) * 100)}% of the area is unexplored terrain`);
  if (s.wet > 0.45) notes.push(`${Math.round(s.wet * 100)}% of the area is under water`);
  else if (s.wet > 0.2) notes.push(`${Math.round(s.wet * 100)}% water: only a harbour or river town fits`);
  if (s.steep > 0.3) notes.push(`${Math.round(s.steep * 100)}% of the ground is steep`);
  if (s.flat < 0.25 && s.steep <= 0.3) notes.push("little level ground; terraces or earthworks needed");
  if (s.canopy > 0.5) notes.push("dense forest cover would have to be cleared");
  if (s.relief < 0.04 && s.wet < 0.03) notes.push("featureless flat plain, nothing to build the plan around");
  if (!notes.length) notes.push(interest > 0.5 ? "open buildable land with an interesting shore or relief" : "open, gently sloping buildable land");
  return {
    score: Math.round(score * 1000) / 1000, notes,
    metrics: { flat: s.flat, wet: s.wet, steep: s.steep, slope: s.slope, relief: s.relief, crest: s.crest, canopy: s.canopy, known: s.known, interest, rimSwitches: s.rimSwitches }
  };
}

export interface ArchetypeRank {
  id: string;
  suitability: number;
  why: string;
}

/**
 * All archetypes ordered by how well they suit the terrain at `center`. Ids that appear in `avoid` (plan signatures or
 * plain archetype ids of recent plans) are pushed down, never removed. `maxRadius` caps the radius each archetype is judged at.
 */
export function rankArchetypes(hf: Heightfield, center: V2, maxRadius: number, avoid: readonly string[] = []): ArchetypeRank[] {
  const out: ArchetypeRank[] = [];
  const site = scoreSite(hf, center, Math.min(maxRadius, 160));
  for (const a of Object.values(ARCHETYPES)) {
    let suit = 0;
    try { suit = clamp(a.suitability(hf, center, maxRadius), 0, 1); } catch { suit = 0; }
    const repeats = avoid.filter(sig => sig === a.id || sig.startsWith(`${a.id}:`) || sig.startsWith(`${a.id}/`) || sig.includes(a.id)).length;
    const penalty = repeats ? Math.pow(0.62, Math.min(3, repeats)) : 1;
    const note = repeats ? `used ${repeats}x recently` : site.notes[0] ?? "";
    out.push({ id: a.id, suitability: Math.round(suit * penalty * 1000) / 1000, why: `${suit.toFixed(2)} on this terrain${repeats ? `, ${note}` : ""}` });
  }
  return out.sort((p, q) => q.suitability - p.suitability || (p.id < q.id ? -1 : 1));
}

/**
 * Best centres for settlements of `radius` blocks in the known part of the heightfield, at least `minSpacing` apart.
 * Deterministic greedy pick over a coarse candidate grid.
 */
export function pickSites(hf: Heightfield, count: number, minSpacing: number, radius: number): V2[] {
  const step = Math.max(12, Math.round(radius * 0.5)), margin = radius * 0.8;
  const cands: { p: V2; s: number }[] = [];
  for (let x = hf.minX + margin; x <= hf.maxX - margin; x += step) {
    for (let z = hf.minZ + margin; z <= hf.maxZ - margin; z += step) {
      if (!hf.isKnown(x, z)) continue;
      const p: V2 = [Math.round(x), Math.round(z)];
      cands.push({ p, s: scoreSite(hf, p, radius).score });
    }
  }
  cands.sort((a, b) => b.s - a.s || a.p[0] - b.p[0] || a.p[1] - b.p[1]);
  const picked: V2[] = [];
  for (const c of cands) {
    if (picked.length >= count) break;
    if (c.s <= 0.05) break;
    if (picked.every(q => dist(q, c.p) >= minSpacing)) picked.push(c.p);
  }
  return picked;
}
