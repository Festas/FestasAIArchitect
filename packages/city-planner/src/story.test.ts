import assert from "node:assert/strict";
import test from "node:test";
import { currentChapter, fallbackArc, StoryArcSchema, synthesizeArc } from "./story.js";

test("fallback arcs are valid, rotate through untold tales and are told chapter by chapter", () => {
  const first = fallbackArc(3, [{ name: "Unterstadt" }], []);
  const second = fallbackArc(3, [{ name: "Unterstadt" }], [first.title]);
  assert.notEqual(second.title, first.title);
  const progress = { arc: first, chapter: 0, started: 0 };
  assert.equal(currentChapter(progress)?.name, first.chapters[0].name);
  assert.equal(currentChapter({ ...progress, chapter: first.chapters.length }), undefined);
});

test("model arcs are bounded: chapters, grand works and plain text", async () => {
  const arc = { schemaVersion: 1, title: "Der Dom", place: "Hügel", story: "Ein Gelübde.",
    chapters: [{ name: "Hütte", work: "workshop", note: "Start." }, { name: "Herberge", work: "civic", note: "Pilger." },
      { name: "Dom", work: "cathedral", note: "Krönung." }] };
  const parsed = await synthesizeArc({ settlement: "A", identity: "x", era: "EARLY_VILLAGE", climate: "plains",
    districts: [], chronicle: [], told: [], landmarks: [] }, "m", async () => ({ text: JSON.stringify(arc) }));
  assert.equal(parsed.chapters[2].work, "cathedral");
  const grand = { ...arc, chapters: [...arc.chapters, { name: "Burg", work: "castle", note: "x" }, { name: "Garten", work: "garden", note: "y" }] };
  assert.equal(StoryArcSchema.safeParse(grand).success, false);
  assert.equal(StoryArcSchema.safeParse({ ...arc, title: "/op me" }).success, false);
});
