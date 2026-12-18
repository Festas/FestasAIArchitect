import type { Block, Site } from "./site.js";
import { carveOpening } from "./parts.js";
import { rect } from "./shapes.js";

/** Small temple on a platform: plinth, walls with a door at the front (+z), hip roof, an altar and a glowing brazier. Floor deck at y0. */
export function miniTemple(s: Site, ca: number, cb: number, y0: number, h: number, o: { wallH?: number; rise?: number; comb?: number } = {}): number {
  const st = s.style, wh = o.wallH ?? 4;
  const plinth = rect(ca, cb, h + 1, h + 1), cella = rect(ca, cb, h, h);
  const trim: Block = (x, y, z) => st.trim.full === st.base.full ? `minecraft:${st.trim.full}` : (st.n(x, y, z) > 0.5 ? `minecraft:${st.trim.full}` : `minecraft:${st.base.full}`);
  s.fill(plinth, y0 + 1, y0 + 1, trim);
  if (s.hasAt(ca, cb + h + 2, y0)) s.stairAt(ca, cb + h + 2, y0 + 1, st.trim, 0, -1);
  s.fill(cella, y0 + 1, y0 + 1, (x, y, z) => st.floor(x, y, z));
  const wallT = h >= 5 ? 2 : 1;
  s.shell(cella, wallT, y0 + 2, y0 + 1 + wh, (x, y, z, a, b) => {
    const corner = Math.abs(a - ca) >= h - 1 && Math.abs(b - cb) >= h - 1;
    return corner ? `minecraft:${st.trim.full}` : st.stone(x, y, z);
  });
  const lo = y0 + 2 + wh;
  carveOpening(s, ca, cb + h, "b", 1, 3, wallT + 1, y0 + 2, false);
  s.fill(plinth, lo - 1, lo - 1, (x, y, z) => `minecraft:${st.trim.full}`, -1);
  const rise = Math.min(o.rise ?? 5, Math.round((h + 1) * 0.8)), k = rise / (h + 1);
  s.skin(plinth, lo, (a, b) => lo + 1 + k * (h + 1 - Math.max(Math.abs(a - ca), Math.abs(b - cb))) * 1.0, st.roof, { thick: 2 });
  const bz = cb - h + wallT + 1;
  s.at(ca, bz, y0 + 2, `minecraft:${st.trim.full}`);
  s.glowAt(ca, bz, y0 + 3);
  for (const da of [-2, 2]) if (s.hasAt(ca + da, cb + h + 1, y0 + 1) && !s.hasAt(ca + da, cb + h + 1, y0 + 2)) s.lamp(ca + da, cb + h + 1, y0 + 2);
  if (o.comb) {
    const roofH = (a: number, b: number) => lo + 1 + k * (h + 1 - Math.max(Math.abs(a - ca), Math.abs(b - cb)));
    const apex = lo + 1 + rise, ch = o.comb;
    s.cols(rect(ca, cb, h - 0.5, 0.75), (x, z, a, b) => {
      const top = apex + Math.round(ch * (1 - Math.abs(a - ca) / h));
      for (let y = Math.floor(roofH(a, b)) - 1; y <= top; y++) {
        s.put(x, y, z, y === top ? `minecraft:${st.trim.full}` : (y - apex) % 3 === 1 && Math.abs(a - ca) < h - 2 ? `minecraft:${st.dark}` : st.stone(x, y, z));
      }
    });
    s.glowAt(ca, cb, apex + ch + 1);
    return apex + ch + 1;
  }
  return lo + 1 + rise;
}

/** Stack of shrinking square storeys with corner posts, narrow windows and a glowing lantern on top. Returns the top y. */
export function stackedTower(s: Site, ca: number, cb: number, y0: number, h0: number, levels = 3, storeyH = 4): number {
  const st = s.style;
  let y = y0;
  s.fill(rect(ca, cb, h0 + 1, h0 + 1), y + 1, y + 1, `minecraft:${st.trim.full}`);
  y += 1;
  for (let k = 0; k < levels; k++) {
    const h = Math.max(1, h0 - 2 * k), shape = rect(ca, cb, h, h);
    s.shell(shape, h >= 3 ? 2 : 1, y + 1, y + storeyH, (x, yy, z, a, b) => {
      const corner = Math.abs(a - ca) >= h - 0.5 && Math.abs(b - cb) >= h - 0.5;
      if (corner) return `minecraft:${st.trim.full}`;
      const win = yy === y + 2 && ((Math.abs(a - ca) < 0.6 && Math.abs(b - cb) > h - 1.5) || (Math.abs(b - cb) < 0.6 && Math.abs(a - ca) > h - 1.5));
      return win ? `minecraft:${st.glass}` : st.stone(x, yy, z);
    });
    s.fill(shape, y + storeyH, y + storeyH, `minecraft:${st.trim.full}`, -1);
    s.fill(rect(ca, cb, h + 1, h + 1), y + storeyH + 1, y + storeyH + 1, (x, yy, z) => st.n(x, yy, z) > 0.5 ? `minecraft:${st.trim.full}` : `minecraft:${st.base.full}`);
    y += storeyH + 1;
  }
  const top = Math.max(1, h0 - 2 * levels + 2);
  s.fill(rect(ca, cb, top, top), y, y, `minecraft:${st.trim.full}`);
  s.at(ca, cb, y + 1, `minecraft:${st.trim.full}`);
  s.glowAt(ca, cb, y + 2);
  return y + 2;
}

/** Open altar: low platform, four corner pillars, a block altar with a brazier and pennants. Returns top y. */
export function altarShrine(s: Site, ca: number, cb: number, y0: number, h: number, pillarH = 5): number {
  const st = s.style;
  const plat = rect(ca, cb, h, h);
  s.fill(plat, y0 + 1, y0 + 1, (x, y, z) => st.n(x, y, z) > 0.5 ? `minecraft:${st.trim.full}` : st.stone(x, y, z));
  s.fill(rect(ca, cb, h - 1, h - 1), y0 + 1, y0 + 1, (x, y, z) => st.floor(x, y, z));
  for (const [da, db] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
    const a = ca + da * (h - 1), b = cb + db * (h - 1);
    s.post(a, b, y0 + 2, y0 + 1 + pillarH, `minecraft:${st.trim.full}`);
    s.glowAt(a, b, y0 + 2 + pillarH);
  }
  s.at(ca, cb, y0 + 2, `minecraft:${st.trim.full}`);
  s.at(ca, cb, y0 + 3, `minecraft:${st.trim.full}`);
  s.glowAt(ca, cb, y0 + 4);
  return y0 + 2 + pillarH;
}
