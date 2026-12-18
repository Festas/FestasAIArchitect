/** Deterministic randomness: every plan, tile and building derives from integer seeds, never from Math.random. */

/** Stateless hash of integers to [0,1). Same construction as the town planner so seeds stay comparable. */
export function hash(seed: number, ...values: number[]): number {
  let h = seed ^ 0x9e3779b9;
  for (const v of values) {
    h = Math.imul(h ^ (v | 0), 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
  }
  return (h >>> 0) / 4_294_967_296;
}

/** Fold a string into a 32-bit seed. */
export function seedOf(text: string): number {
  let h = 2_166_136_261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16_777_619);
  }
  return h >>> 0;
}

export class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = (seed >>> 0) || 0x9e3779b9;
    for (let i = 0; i < 4; i++) this.next();
  }
  /** Mulberry32 step in [0,1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }
  range(min: number, max: number): number { return min + (max - min) * this.next(); }
  /** Inclusive integer. */
  int(min: number, max: number): number { return min + Math.floor(this.next() * (max - min + 1)); }
  chance(p: number): boolean { return this.next() < p; }
  sign(): 1 | -1 { return this.next() < 0.5 ? -1 : 1; }
  pick<T>(items: readonly T[]): T {
    if (!items.length) throw new RangeError("Cannot pick from an empty list");
    return items[Math.floor(this.next() * items.length)]!;
  }
  /** Approximately normal, mean 0, deviation 1 (sum of uniforms). */
  gauss(): number {
    let s = 0;
    for (let i = 0; i < 6; i++) s += this.next();
    return (s - 3) / Math.sqrt(0.5);
  }
  weighted<T>(items: readonly T[], weight: (item: T) => number): T {
    let total = 0;
    for (const item of items) total += Math.max(0, weight(item));
    if (!(total > 0)) return this.pick(items);
    let at = this.next() * total;
    for (const item of items) {
      at -= Math.max(0, weight(item));
      if (at <= 0) return item;
    }
    return items[items.length - 1]!;
  }
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }
  /** An independent stream for a labelled sub-task, so adding draws elsewhere never shifts this one. */
  fork(label: string | number): Rng {
    return new Rng(seedOf(String(label)) ^ Math.floor(this.next() * 4_294_967_296));
  }
}
