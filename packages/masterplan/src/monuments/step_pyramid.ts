import type { KindSpec } from "./types.js";
import { clamp, rectOutline } from "./common.js";
import { DIRS } from "./parts.js";
import { grow, rect } from "./shapes.js";
import { altarShrine, miniTemple } from "./shrines.js";

export type PyramidP = {
  seed: number; size: number; tiers: number; riser: number; hw: number; hd: number; stairW: number; stairs: number;
  crown: "temple" | "comb" | "altar"; finish: number;
};
export const CROWN_H = 14;

export const spec: KindSpec<PyramidP> = {
  id: "step_pyramid",
  blurb: "steep mesoamerican step pyramid with a central stairway and a temple crown",
  size: { min: 32, def: 64, max: 120 },
  resolve(r, size) {
    const riser = r.int("riser", 2, 3, size < 56 ? 2 : r.rng.int(2, 3));
    const hw = Math.floor(size / 2) - 3;
    const hd = Math.round(hw * r.num("ratio", 0.82, 1, r.rng.range(0.88, 1)));
    const fit = 1 + Math.floor((Math.min(hw, hd) - 7) / riser);
    const tiers = Math.min(r.int("tiers", 3, 12, r.rng.int(5, 9)), Math.max(3, fit));
    const stairs = r.int("stairs", 1, 4, r.rng.weighted([1, 2, 4], v => v === 1 ? 3 : v === 2 ? 1 : 2));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, tiers, riser, hw, hd, stairW: r.odd("stairW", 5, 11, Math.round(size / 9)),
      stairs: stairs === 3 ? 4 : stairs, crown: r.pick("crown", ["temple", "comb", "altar"] as const), finish: r.int("finish", 0, 2)
    };
  },
  outline: p => rectOutline(-(p.hw + 3), -(p.hd + 3), p.hw + 3, p.hd + 3),
  height: p => p.tiers * p.riser + CROWN_H,
  build(s, p) {
    const st = s.style, { hw, hd, tiers, riser } = p, T = tiers * riser;
    const base = rect(0, 0, hw, hd);
    s.foundation(grow(base, 1));
    const dirs = DIRS.slice(0, p.stairs === 1 ? 1 : p.stairs === 2 ? 2 : 4);
    const sw = (p.stairW - 1) / 2;
    const face = (x: number, y: number, z: number, k: number, u: number) => {
      const row = y - k * riser;
      if (row === 1) return `minecraft:${st.base.full}`;
      if (row === riser && p.finish === 1) return (Math.floor(u) & 3) === 0 ? `minecraft:${st.glow}` : `minecraft:${st.trim.full}`;
      if (row === riser && p.finish === 2) return `minecraft:${st.palette[k % st.palette.length]}_terracotta`;
      if (row === riser) return `minecraft:${st.trim.full}`;
      if (Math.floor(u) % 6 === 0) return `minecraft:${st.base.full}`;
      return st.stone(x, y, z);
    };
    s.cols(base, (x, z, a, b, d) => {
      const e = -d, k = Math.min(tiers - 1, Math.floor(e / riser)), body = (k + 1) * riser;
      let stairY = -1, side: readonly [number, number] | undefined, cheek = false;
      for (const dir of dirs) {
        const [da, db] = dir, f = da === 0 ? hd : hw, r = da * a + db * b, u = Math.abs(da === 0 ? a : b);
        if (r <= 0 || u > sw + 1.5) continue;
        const ys = Math.floor(f - r + 1e-6) + 1;
        if (ys > body) continue;
        if (u <= sw + 0.5) { stairY = ys; side = dir; } else { cheek = true; stairY = ys; }
      }
      if (stairY > 0 && !cheek && side) {
        for (let y = Math.max(1, stairY - riser - 1); y < stairY; y++) s.put(x, y, z, st.stone(x, y, z));
        s.prop(x, Math.max(1, stairY - riser - 1), z, st.stone);
        s.stairCol(x, stairY, z, st.trim, -side[0], -side[1]);
        return;
      }
      const top = cheek ? Math.max(body, stairY + 2) : body;
      for (let y = Math.max(1, body - riser - 1); y <= top; y++) {
        if (y === top && !cheek) s.put(x, y, z, e - k * riser < 1 ? `minecraft:${st.trim.full}` : st.floor(x, y, z));
        else s.put(x, y, z, cheek && y > body ? `minecraft:${st.trim.full}` : face(x, y, z, k, base.along!(a, b)));
      }
    });
    s.fill(grow(base, 1), 0, 0, (x, y, z) => st.floor(x, y, z));
    for (let k = 0; k < tiers; k++) {
      for (const [sa, sb] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) s.brazier(sa * (hw - k * riser - 1.5), sb * (hd - k * riser - 1.5), (k + 1) * riser + 1, k === tiers - 1 ? 2 : 1);
    }

    const room = Math.min(hw, hd) - (tiers - 1) * riser;
    const h = clamp(room - 4, 3, 9);
    if (p.crown === "altar") altarShrine(s, 0, 0, T, Math.min(h, 6), 6);
    else if (p.crown === "comb") miniTemple(s, 0, 0, T, h, { wallH: 4, rise: 1, comb: CROWN_H - 6 });
    else miniTemple(s, 0, 0, T, h, { wallH: 5, rise: 4 });
  }
};
