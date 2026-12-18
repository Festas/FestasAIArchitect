import type { KindSpec } from "./types.js";
import { rectOutline } from "./common.js";
import { DIRS, bandCols } from "./parts.js";
import { rect } from "./shapes.js";
import type { Block } from "./site.js";
import { altarShrine, miniTemple, stackedTower } from "./shrines.js";

export type ZigP = {
  seed: number; size: number; tiers: number; tierH: number; terrace: number; hw: number; hd: number; stairs: number; stairW: number;
  shrine: "temple" | "tower" | "altar"; corners: boolean; finish: number;
};

export const SHRINE_H = { temple: 10, tower: 17, altar: 8 } as const;

export const spec: KindSpec<ZigP> = {
  id: "ziggurat",
  blurb: "stepped terraces with stairways on one to four sides and a shrine on top",
  size: { min: 40, def: 80, max: 140 },
  resolve(r, size) {
    const tierH = r.int("tierH", 2, 4, size < 60 ? 2 : r.rng.int(2, 4));
    const terrace = r.int("terrace", tierH + 2, 9, r.rng.int(tierH + 2, tierH + 4));
    const proj = tierH + 1;
    const hw = Math.floor(size / 2) - proj - 2;
    const hd = Math.round(hw * r.num("ratio", 0.72, 1, r.rng.range(0.78, 1)));
    const fit = 1 + Math.floor((Math.min(hw, hd) - 6) / terrace);
    const tiers = Math.min(r.int("tiers", 2, 6, Math.round(2.4 + size / 38)), Math.max(2, fit));
    const stairs = r.int("stairs", 1, 4, r.rng.weighted([1, 2, 4], v => v === 2 ? 2 : 3));
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, tiers, tierH, terrace, hw, hd, stairs: stairs === 3 ? 4 : stairs,
      stairW: r.odd("stairW", 3, 9, Math.round(size * 0.06)),
      shrine: r.pick("shrine", ["temple", "tower", "altar"] as const),
      corners: r.bool("corners", 0.6),
      finish: r.int("finish", 0, 2)
    };
  },
  outline: p => rectOutline(-(p.hw + p.tierH + 3), -(p.hd + p.tierH + 3), p.hw + p.tierH + 3, p.hd + p.tierH + 3),
  height: p => p.tiers * p.tierH + SHRINE_H[p.shrine],
  build(s, p) {
    const st = s.style, { hw, hd, tiers, tierH, terrace } = p, proj = tierH + 1;
    const plinth = rect(0, 0, hw + proj, hd + proj);
    s.foundation(plinth);
    s.fill(plinth, 0, 0, (x, y, z) => st.floor(x, y, z));
    s.fill(plinth, 0, 0, (x, y, z) => `minecraft:${st.trim.full}`, -1);
    const T = (k: number) => (k + 1) * tierH;
    const half = (k: number) => [hw - k * terrace, hd - k * terrace] as const;
    const sides = DIRS.slice(0, p.stairs === 1 ? 1 : p.stairs === 2 ? 2 : 4);
    const sw = (p.stairW - 1) / 2;

    for (let k = 0; k < tiers; k++) {
      const [ha, hb] = half(k), shape = rect(0, 0, ha, hb), top = T(k), low = k === 0 ? 0 : T(k - 1);
      const frieze = p.finish === 1 ? `minecraft:${st.palette[k % st.palette.length]}_terracotta` : p.finish === 2 ? `minecraft:${st.dark}` : undefined;
      const wall: Block = (x, y, z, a, b) => {
        if (y === low + 1) return `minecraft:${st.base.full}`;
        if (y === top - 1 && frieze) return frieze;
        const u = shape.along ? shape.along(a, b) : 0;
        if (Math.abs(Math.round(u)) % 6 === 0) return `minecraft:${st.trim.full}`;
        return st.stone(x, y, z);
      };
      s.shell(shape, 2, low + 1, top - 1, wall);
      s.fill(shape, top, top, (x, y, z) => st.floor(x, y, z));
      s.shell(shape, 1, top, top, (x, y, z) => st.n(x, y, z) > 0.4 ? `minecraft:${st.trim.full}` : `minecraft:${st.base.full}`);

      if (p.corners) {
        for (const [da, db] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
          const a = da * (ha - 1), b = db * (hb - 1);
          s.post(a, b, top + 1, top + 2, `minecraft:${st.trim.full}`);
          s.glowAt(a, b, top + 3);
        }
      }

      for (const d of sides) {
        const f = d[0] !== 0 ? ha : hb;
        bandCols(s, d, f + 0.5, f + tierH + 0.5, -sw - 0.5, sw + 0.5, (x, z, r) => {
          const j = Math.round(r - f), y = top - j + 1;
          for (let yy = low + 1; yy < y; yy++) s.put(x, yy, z, st.stone(x, yy, z));
          s.prop(x, low + 1, z, st.stone);
          s.stairCol(x, y, z, st.trim, -d[0], -d[1]);
        });
        for (const [u0, u1] of [[sw + 0.5, sw + 1.5], [-sw - 1.5, -sw - 0.5]] as const) {
          bandCols(s, d, f + 0.5, f + tierH + 0.5, u0, u1, (x, z, r) => {
            const y = top - Math.round(r - f) + 1;
            for (let yy = low + 1; yy <= y + 1; yy++) s.put(x, yy, z, `minecraft:${st.trim.full}`);
          });
        }
      }
    }
    const [ha, hb] = half(tiers - 1), tt = T(tiers - 1), room = Math.min(ha, hb) - 2;
    if (p.shrine === "temple") miniTemple(s, 0, 0, tt, Math.max(3, Math.min(room, 9)));
    else if (p.shrine === "tower") stackedTower(s, 0, 0, tt, Math.max(3, Math.min(room, 7)));
    else altarShrine(s, 0, 0, tt, Math.max(3, Math.min(room, 6)));
  }
};
