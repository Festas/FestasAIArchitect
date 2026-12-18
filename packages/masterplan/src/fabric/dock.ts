import type { CompileCtx } from "../ctx.js";
import { hash } from "../rng.js";
import { lampBlock, logState, mc } from "./common.js";

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
const mod = (n: number, m: number) => ((n % m) + m) % m;

/** One column of a landing stage: planks at the graded height on spruce posts that stand in the river bed. */
export function compileDock(ctx: CompileCtx, x: number, z: number): void {
  const w = ctx.w, y = ctx.ground(x, z), seed = ctx.plan.seed;
  const rim = SIDES.some(([dx, dz]) => ctx.surface(x + dx, z + dz) !== "dock");
  w.set(x, y, z, mc(hash(seed ^ 0xf01, x, z) < 0.22 ? "dark_oak_planks" : "spruce_planks"));
  const post = rim && mod(x + 2 * z, 3) === 0 || mod(x, 4) === 0 && mod(z, 4) === 0;
  if (post) for (let py = y - 1; py >= Math.min(ctx.natural(x, z), y - 1); py--) w.set(x, py, z, logState("spruce_log"));
  if (rim && post && hash(seed ^ 0xf02, x, z) < 0.35) {
    w.set(x, y + 1, z, mc("spruce_fence"));
    if (hash(seed ^ 0xf03, x, z) < 0.5) w.set(x, y + 2, z, lampBlock(ctx.kitAt(x, z)));
  }
}
