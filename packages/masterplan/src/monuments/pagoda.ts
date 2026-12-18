import type { KindSpec } from "./types.js";
import { clamp, rectOutline } from "./common.js";
import { archTrim, carveOpening, finial, hangLamp, spiral, stepBase, windowSlit } from "./parts.js";
import { ngon, ngonPoints, rect, type Shape } from "./shapes.js";
import type { Site } from "./site.js";

export type PagodaP = {
  seed: number; size: number; shape: "square" | "octagon"; tiers: number; tierH: number; r0: number; shrink: number; ov: number; hp: number; spire: number; finish: number;
};

const DECK = 2, RISE = 2, CAP_TOP = 4;

/** Vertical layout: floor, ceiling and roof start of every tier. */
function layout(p: PagodaP) {
  const hw = p.tierH - 1 - RISE;
  const tier = (i: number) => {
    const f = DECK + i * p.tierH, c = f + hw + 1;
    return { f, c, lo: c + 1, r: p.r0 - i * p.shrink, hw };
  };
  const last = tier(p.tiers - 1);
  return { hw, tier, apex: last.lo + CAP_TOP, top: last.lo + CAP_TOP + p.spire };
}

export const spec: KindSpec<PagodaP> = {
  id: "pagoda",
  blurb: "tall multi-tier pagoda with curved upturned eaves, galleries and a finial spire",
  size: { min: 24, def: 48, max: 100 },
  resolve(r, size) {
    const r0 = r.int("r0", 4, 15, clamp(Math.round(size * 0.2), 4, 14));
    const shrink = r.int("shrink", 1, 2, r0 >= 8 ? r.rng.int(1, 2) : 1);
    const fit = 1 + Math.floor((r0 - 2) / shrink);
    const tiers = Math.min(r.int("tiers", 3, 9, r.rng.int(5, 9)), Math.max(3, fit));
    const ov = r.int("ov", 2, 4, 3);
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, shape: r.pick("shape", ["square", "octagon"] as const), tiers, tierH: r.int("tierH", 6, 8, r.rng.int(6, 8)),
      r0, shrink, ov, hp: r0 + ov + 3, spire: r.int("spire", 6, 14, r.rng.int(7, 12)), finish: r.int("finish", 0, 2)
    };
  },
  outline: p => {
    const e = p.hp + 5;
    return p.shape === "octagon" ? ngonPoints(0, 0, e * 1.1, 8, Math.PI / 8) : rectOutline(-e, -e, e, e);
  },
  height: p => layout(p).top + 1,
  build
};

function build(s: Site, p: PagodaP) {
  const st = s.style, { tiers, ov, finish } = p, L = layout(p);
  const oct = p.shape === "octagon";
  const shapeOf = (r: number): Shape => oct ? ngon(0, 0, r / Math.cos(Math.PI / 8), 8, 0) : rect(0, 0, r, r);
  const dark = st.timberLog("y"), darkFull = `minecraft:${st.kit.timber.log}`;
  const wallBlock = (x: number, y: number, z: number) =>
    finish === 1 ? st.stone(x, y, z) : finish === 2 ? `minecraft:${st.timberPlanks}` : st.wall(x, y, z);
  const step = Math.PI / 4;

  stepBase(s, shapeOf(p.hp), DECK);
  // vertices of the body (corner posts) and of the veranda ring
  const vertices = (r: number): [number, number][] => oct
    ? Array.from({ length: 8 }, (_, k) => { const R = r / Math.cos(Math.PI / 8), an = step / 2 + k * step; return [R * Math.cos(an), R * Math.sin(an)] as [number, number]; })
    : [[-r, -r], [r, -r], [-r, r], [r, r]];

  for (let i = 0; i < tiers; i++) {
    const { f, c, lo, r, hw } = L.tier(i), last = i === tiers - 1;
    const body = shapeOf(r), R = r + ov;
    // body: walls, corner posts, windows
    s.shell(body, 1, f + 1, c - 1, (x, y, z) => wallBlock(x, y, z));
    for (const [a, b] of vertices(r - 0.5)) s.post(a, b, f + 1, c - 1, dark);
    s.fill(body, c, c, (x, y, z) => ((x + z) & 1) === 0 ? darkFull : `minecraft:${st.kit.timber.stripped}`);
    if (i > 0) s.fill(body, f, f, (x, y, z) => st.floor(x, y, z));
    const wy0 = f + 2, wy1 = c - 2;
    for (const [da, db] of [[0, 1], [0, -1], [1, 0], [-1, 0]] as const) {
      const axis = da === 0 ? "b" : "a";
      if (i === 0) {
        carveOpening(s, da * (r - 0.5), db * (r - 0.5), axis, 1, Math.min(hw - 1, 3), 2, f + 1, false);
        archTrim(s, da * (r - 0.5), db * (r - 0.5), axis, 1, Math.min(hw - 1, 3), 1, st.trim.full ? `minecraft:${st.trim.full}` : darkFull, f + 1);
      } else if (r >= 3) {
        windowSlit(s, da * (r - 0.5), db * (r - 0.5), axis, Math.min(1, r / 3), wy0, Math.max(wy0, wy1), `minecraft:${st.glass}`);
      }
    }
    // veranda posts and soffit carrying the eaves
    s.fill(shapeOf(R - 0.5), c, c, (x, y, z) => ((x + z) & 1) === 0 ? darkFull : `minecraft:${st.kit.timber.stripped}`);
    s.shell(body, 1.2, c, c, darkFull);
    if (i === 0) {
      const rp = R - 1.2, na = Math.max(2, Math.round(2 * rp / 4));
      const posts: [number, number][] = [];
      if (oct) {
        const Rv = rp / Math.cos(Math.PI / 8);
        for (let k = 0; k < 16; k++) { const an = k * step / 2, rr = k % 2 ? Rv : rp; posts.push([rr * Math.cos(an), rr * Math.sin(an)]); }
      } else {
        for (let k = 0; k <= na; k++) { const a = -rp + 2 * rp * k / na; posts.push([a, -rp], [a, rp]); if (k > 0 && k < na) posts.push([-rp, a], [rp, a]); }
      }
      for (const [a, b] of posts) { s.post(a, b, f + 1, c - 1, darkFull); s.post(a, b, f + 1, f + 1, `minecraft:${st.trim.full}`); }
    }
    // hip roof with upturned corners
    const cap = last ? CAP_TOP : RISE, K = last ? CAP_TOP / (R - 0.2) : RISE / (ov + p.shrink);
    const lift = last ? 2 : 2.5;
    const hip = (a: number, b: number) => {
      const t = -(oct ? shapeOf(R).sd(a, b) : Math.max(Math.abs(a), Math.abs(b)) - R);
      let corner: number;
      if (oct) {
        const m = ((Math.atan2(b, a) - step / 2) % step + step) % step, dv = Math.min(m, step - m);
        corner = Math.pow(Math.max(0, 1 - 2 * dv / step), 3);
      } else corner = Math.pow(Math.abs(a) / R, 4) * Math.pow(Math.abs(b) / R, 4);
      return lo + 0.4 + Math.min(cap, K * Math.max(0, t)) + lift * Math.max(0, 1 - t / 4) * corner;
    };
    s.skin(shapeOf(R), lo, hip, st.roof, { thick: 2 });
    // lanterns under the eave corners
    for (const [a, b] of vertices(R - 1.2)) hangLamp(s, a, b, c - 1);
    s.glowAt(0, 0, c - 1);
  }

  // stair up through the tower
  const top = L.tier(tiers - 1);
  if (top.r >= 4) {
    const ro = clamp(top.r - 1, 2.5, 3.5);
    const sp = spiral(s, 0, 0, ro, DECK + 1, L.tier(tiers - 1).c - 1, st.base, { n: Math.max(6, p.tierH), rNewel: 1.05 });
    for (let i = 0; i < tiers; i++) {
      const { f, c } = L.tier(i);
      for (const y of i === 0 ? [c] : [f, c]) s.cols(shapeOf(ro), (x, z, a, b) => { if (sp.hole(a, b, y)) s.clear(x, y, z); });
    }
  }
  const apex = s.topAt(0, 0, L.apex + 3);
  finial(s, 0, 0, apex + 1, Math.max(5, L.top - apex));
}
