/**
 * "Did you mean" for names a model got slightly wrong. A rejected block or option is repaired from the
 * list of what is allowed, deterministically, so the next attempt can be told the exact correction.
 */

/** Optimal string alignment distance (insert, delete, replace, swap two neighbours), stopping once it exceeds `limit`. */
export function editDistance(a: string, b: string, limit = Infinity) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  let beforePrevious: number[] = [];
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      let value = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, beforePrevious[j - 2]! + 1);
      row.push(value);
      best = Math.min(best, value);
    }
    if (best > limit) return limit + 1;
    beforePrevious = previous;
    previous = row;
  }
  return previous[b.length]!;
}

const normal = (text: string) => text.trim().toLowerCase().replace(/^minecraft:/, "").replace(/[\s-]+/g, "_");

/** The allowed names closest to `input`, best first, at most `count`; empty when nothing is close enough to be a typo. */
export function didYouMean(input: string, allowed: Iterable<string>, count = 1) {
  const wanted = normal(input.slice(0, 80));
  if (wanted.length < 3) return [];
  const limit = Math.max(1, Math.min(3, Math.floor(wanted.length / 4)));
  const scored: { name: string; score: number }[] = [];
  for (const name of allowed) {
    const candidate = normal(name);
    if (candidate === wanted) return [name];
    let score = editDistance(wanted, candidate, limit);
    // An abbreviation such as "mossy_cobble" is a prefix of the real name.
    if (score > limit && wanted.length >= 4 && (candidate.startsWith(wanted) || wanted.startsWith(candidate))) score = limit;
    if (score <= limit) scored.push({ name, score });
  }
  return scored.sort((a, b) => a.score - b.score || a.name.localeCompare(b.name)).slice(0, count).map(item => item.name);
}
