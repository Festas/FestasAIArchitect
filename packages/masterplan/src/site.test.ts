import test from "node:test";
import assert from "node:assert/strict";
import { Heightfield } from "./terrain.js";
import { pickSites, rankArchetypes, scoreSite } from "./site.js";
import { ARCHETYPE_IDS } from "./archetypes/index.js";
import { dist } from "./geo.js";

const world = (preset: "plains" | "mountain" | "coast" | "hills", seed = 3, r = 300) => Heightfield.synthetic({ seed, minX: -r, minZ: -r, width: 2 * r, depth: 2 * r, preset });

test("flat land scores above a mountainside and open water is noticed", () => {
  const flat = scoreSite(world("plains"), [0, 0], 120), rough = scoreSite(world("mountain"), [0, 0], 120);
  assert.ok(flat.score > rough.score, `${flat.score} vs ${rough.score}`);
  assert.ok(flat.score >= 0 && flat.score <= 1 && rough.score >= 0 && rough.score <= 1);
  const coast = world("coast"), shore = scoreSite(coast, [-260, 0], 100);
  assert.ok((shore.metrics.wet ?? 0) > 0.05, JSON.stringify(shore.metrics));
  assert.ok(shore.notes.length > 0 || shore.score < 0.9);
});

test("rankArchetypes sorts best first and only penalises avoided ids", () => {
  const hf = world("hills"), ranked = rankArchetypes(hf, [0, 0], 140);
  assert.equal(ranked.length, ARCHETYPE_IDS.length);
  for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1]!.suitability >= ranked[i]!.suitability);
  const top = ranked[0]!.id, again = rankArchetypes(hf, [0, 0], 140, [`${top}:timber_town:r4`, `${top}:x`]);
  assert.equal(again.length, ranked.length);
  assert.ok(again.find(r => r.id === top)!.suitability < ranked[0]!.suitability);
});

test("pickSites returns spaced, deterministic centres", () => {
  const hf = world("hills"), a = pickSites(hf, 4, 160, 100), b = pickSites(hf, 4, 160, 100);
  assert.deepEqual(a, b);
  assert.ok(a.length >= 2);
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) assert.ok(dist(a[i]!, a[j]!) >= 150, "sites too close");
});
