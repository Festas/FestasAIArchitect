import { type V2, add, dist, fromAngle, len, mul, norm, offsetPath, perp, sub } from "../geo.js";
import { clamp } from "../noise.js";
import type { Archetype, ArchetypeInput } from "./index.js";
import { Builder, OCC, TAU, blob, contourPath, simplifyPoly, wobbleRing } from "./toolkit.js";
import { addChronicle, circlePoly, composeConcept, dryPoint, knobValues, saltOf, speciesOf, terrainSense, trace, tryMonument, type KnobDef } from "./common.js";
import { ensureAccess, frontage, infill, pickRole, scatterGroves } from "./town.js";
import { farmland, farmsteads } from "./farmland.js";
import { yawFacing } from "./roadnet.js";

const ID = "terraced_hill_town";
const KNOBS: KnobDef[] = [
  { name: "levels", min: 4, max: 12, default: 8, about: "Number of contour streets stepping down the hill." },
  { name: "stairs", min: 2, max: 8, default: 4, about: "Stairways joining each pair of terraces." },
  { name: "density", min: 0.5, max: 1.5, default: 1, about: "How tightly houses crowd the terraces." },
  { name: "vineyards", min: 0, max: 1, default: 0.7, about: "Share of the lower slopes laid out as vineyards and orchards." },
  { name: "fan", min: 0.5, max: 1, default: 0.75, about: "Angular spread of the town around the crest (1 = a full half circle)." }
];

function generate(input: ArchetypeInput) {
  const b = new Builder(input, ID, saltOf(input));
  const K = knobValues(input.knobs, KNOBS), R = b.radius, rng = b.rng, T = b.T;
  const crest = T.crest(b.center, R * 0.35, 12);
  const heart = dryPoint(b, crest, b.center);
  const g = T.hf.gradient(heart[0], heart[1], Math.max(14, R * 0.3));
  const sloped = len(g) > 0.05;
  const down: V2 = sloped ? norm([-g[0], -g[1]]) : fromAngle(rng.range(0, TAU));
  const downA = Math.atan2(down[1], down[0]);
  const lat = perp(down);
  const species = speciesOf(b.kit.id);
  const spread = Math.PI * 0.56 * K.fan + 0.25;

  const core = b.district("core", b.namer.district("core"), blob(heart, R * 0.16, R * 0.16, rng, 12, 0.12), b.kit.id);
  const upper = b.district("residential", b.namer.district("residential"), wobbleRing(add(heart, mul(down, R * 0.3)), R * 0.42, rng, { amp: 0.15, stretch: 0.2, rot: downA }), b.kit.id);
  const lower = b.district("craft", b.namer.district("craft"), wobbleRing(add(heart, mul(down, R * 0.6)), R * 0.36, rng, { amp: 0.18, stretch: 0.3, rot: downA }), b.kit.id);
  const outer = b.district("farm", b.namer.district("farm"), circlePoly(b.center, R - 0.8, 40), b.kit.id);
  void lower;

  // Crest: plaza, church and tower.
  const plazaR = clamp(R * 0.065, 7, 12);
  b.plaza(blob(heart, plazaR, plazaR * 0.8, rng, 10, 0.1), { features: ["well", "benches", "trees"], district: core, priority: 82 });
  const churchAt = add(heart, mul(lat, plazaR + 9 + rng.range(-2, 3)));
  const church = b.building({ role: "church", at: churchAt, yaw: yawFacing(norm(sub(heart, churchAt))), w: 12, d: 20, height: "tall", wealth: 0.75, district: core, priority: 90, maxSlope: 1, maxRange: 8 });
  const towerAt = add(heart, mul(lat, -(plazaR + 14)));
  const tower = tryMonument(b, { kind: "round_tower", at: towerAt, yaw: yawFacing(norm(sub(heart, towerAt))), size: clamp(R * 0.13, 18, 30), district: core, maxSlope: 1.2, maxRange: 10 });
  void church; void tower;

  // Contour streets stepping down from the crest.
  const levels = Math.round(K.levels);
  const spacing = clamp((R * 0.78) / levels, 11, 19);
  const inSector = (p: V2) => {
    const d = sub(p, heart), a = Math.atan2(d[1], d[0]);
    let da = a - downA;
    while (da > Math.PI) da -= TAU;
    while (da < -Math.PI) da += TAU;
    return dist(p, heart) < plazaR + 4 || (Math.abs(da) < spread + 0.1 && dist(p, b.center) < R * 0.92);
  };
  const roadsK: { idx: number; pts: V2[]; width: number; level: number }[] = [];
  const reachMax = R * 0.92;
  // Each street is a ring around the crest whose radius drifts to keep to one elevation; rings never cross because each is pushed outside the previous one.
  const nA = 72, a0 = downA - spread, a1 = downA + spread;
  let prev: number[] = new Array(nA + 1).fill(plazaR + 3);
  for (let k = 0; k < levels; k++) {
    const s = plazaR + 10 + k * spacing;
    const probe = add(heart, mul(down, s));
    const hold = T.ground(probe[0], probe[1]);
    const rr: number[] = [];
    for (let i = 0; i <= nA; i++) {
      const a = a0 + (a1 - a0) * i / nA, dir = fromAngle(a);
      let best = s * (1 + 0.04 * Math.sin(a * 3.1 + k * 1.3)), bestScore = Infinity;
      if (sloped) for (let r = Math.max(plazaR + 6, s * 0.7); r <= s * 1.3; r += 2) {
        const q = add(heart, mul(dir, r));
        const sc = Math.abs(T.ground(q[0], q[1]) - hold) * 1.4 + Math.abs(r - s) * 0.12;
        if (sc < bestScore) { bestScore = sc; best = r; }
      }
      rr.push(best);
    }
    for (let pass = 0; pass < 5; pass++) for (let i = 1; i < nA; i++) rr[i] = (rr[i - 1]! + rr[i]! * 2 + rr[i + 1]!) / 4;
    for (let i = 0; i <= nA; i++) rr[i] = Math.max(rr[i]!, prev[i]! + spacing * 0.62);
    for (let pass = 0; pass < 3; pass++) for (let i = 1; i < nA; i++) rr[i] = Math.max(prev[i]! + spacing * 0.62, (rr[i - 1]! + rr[i]! * 2 + rr[i + 1]!) / 4);
    prev = rr;
    let pts: V2[] = [];
    const runs: V2[][] = [];
    for (let i = 0; i <= nA; i++) {
      const q = add(heart, fromAngle(a0 + (a1 - a0) * i / nA, rr[i]!));
      if (rr[i]! > reachMax || T.wet(q[0], q[1]) || !b.inside(q, 3)) { if (pts.length > 4) runs.push(pts); pts = []; } else pts.push(q);
    }
    if (pts.length > 4) runs.push(pts);
    const kind = k % 3 === 0 ? "street" : "lane";
    const width = kind === "street" ? 5 : 3;
    for (const run of runs) {
      const idx = b.road({ kind, pts: run, width, district: upper, lamps: kind === "street" ? "sparse" : "none", spacing: 4 });
      const el = b.el(idx);
      if (el && el.type === "road") roadsK.push({ idx, pts: el.path as V2[], width, level: k });
    }
  }

  // Main switchback road from the plaza to the foot of the hill, then stairways between neighbouring terraces.
  const foot = dryPoint(b, add(heart, mul(down, Math.min(R * 0.93, plazaR + 10 + levels * spacing + 22))), heart);
  const sw = trace(b, add(heart, mul(down, plazaR + 2)), foot, { kind: "avenue", width: 6, wander: 0.6, slope: 9, district: upper, lamps: "regular", avoidBuildings: false });
  const swEl = b.el(sw);
  if (swEl && swEl.type === "road") roadsK.push({ idx: sw, pts: swEl.path as V2[], width: 6, level: -1 });
  b.gate(foot, norm(sub(foot, b.center)), "main");
  const stairs = Math.round(K.stairs);
  for (let k = 0; k + 1 < roadsK.length; k++) {
    const r = roadsK[k]!;
    if (r.level < 0) continue;
    for (let n = 0; n < stairs; n++) {
      const p = r.pts[Math.floor(r.pts.length * (n + 0.5 + rng.range(-0.3, 0.3)) / stairs)]!;
      const hit = b.roads.nearest(add(p, mul(down, 6)), 26, r.idx);
      if (!hit || hit.edge > 22) continue;
      b.road({ kind: "lane", pts: [p, hit.point], width: 2, spline: false, spacing: 2, district: upper, lamps: "none" });
    }
  }
  // Each contour street gets a levelled bench on its uphill side and a retaining wall on the downhill edge.
  if (sloped) for (const r of roadsK) {
    if (r.level < 0 || r.pts.length < 6) continue;
    const m = r.pts.length >> 1, mid = r.pts[m]!, nxt = r.pts[m + 1]!;
    const t = norm(sub(nxt, mid)), side = perp(t)[0] * down[0] + perp(t)[1] * down[1] >= 0 ? 1 : -1;
    const lvl = r.pts.map(p => T.ground(p[0], p[1])).sort((a, c) => a - c)[m]!;
    const bench = [...offsetPath(r.pts, side * (r.width / 2 + 1.5)), ...offsetPath(r.pts, -side * (r.width / 2 + 9)).reverse()];
    b.terrace(simplifyPoly(bench, 90), lvl, { blend: 7, district: upper, priority: 30 });
    if (r.width >= 5) b.wall({ kind: "retaining", pts: offsetPath(r.pts, side * (r.width / 2 + 1.2)), height: 4, thickness: 1, crenellated: false, district: upper, priority: 54 });
  }

  // Houses step along every terrace street.
  const roleAt = (p: V2) => { const d = dist(p, heart) / R; return d < 0.18 ? pickRole(rng, "core", b.kit.id) : d < 0.55 ? pickRole(rng, "residential", b.kit.id) : pickRole(rng, d < 0.7 ? "craft" : "outskirts", b.kit.id); };
  const placed: number[] = [];
  for (const r of roadsK) {
    placed.push(...frontage(b, r.pts, {
      width: r.width, roleAt, scaleAt: p => 0.8 + dist(p, heart) / R * 0.5, gapAt: p => rng.range(0, 0.3 + dist(p, heart) / R * 1.6),
      fill: p => clamp((1.2 - dist(p, heart) / R * 0.55) * K.density, 0.2, 1), maxSlope: 1.2, maxRange: 8, margin: 2
    }));
  }
  placed.push(...infill(b, {
    bounds: { minX: heart[0] - R, minZ: heart[1] - R, maxX: heart[0] + R, maxZ: heart[1] + R }, inside: p => inSector(p) && dist(p, heart) < R * 0.72 && b.inside(p, 8),
    spacing: 10 / Math.sqrt(K.density), density: p => clamp((1 - dist(p, heart) / (R * 0.8)) * 0.8, 0.1, 0.8), roleAt, reach: 20, focus: heart, maxSlope: 1.1, maxRange: 8
  }));
  ensureAccess(b, placed, 7, 32);

  // Vineyards, orchards and pastures on the lower slopes; farmsteads and groves around.
  const box = { minX: b.center[0] - R, minZ: b.center[1] - R, maxX: b.center[0] + R, maxZ: b.center[1] + R };
  const outside = (p: V2) => b.occ.at(p[0], p[1]) === 0 && dist(p, b.center) < R - 3 && (!inSector(p) || dist(p, heart) > R * 0.62);
  farmland(b, {
    inside: outside, bounds: box, spacing: p => clamp(14 + dist(p, heart) / R * 10, 14, 26), town: heart, townRadius: R, district: outer, maxCount: 320, maxSlope: 1.1, wineSlopes: K.vineyards > 0.3, hedges: 0.5,
    angleHint: p => { const h = b.roads.nearest(p, 50); return h ? Math.atan2(h.tangent[1], h.tangent[0]) * 180 / Math.PI : undefined; }
  });
  farmsteads(b, { count: Math.round(R / 40), inside: p => dist(p, heart) > R * 0.55, bounds: box, district: outer, spacing: 40 });
  scatterGroves(b, { bounds: box, inside: p => dist(p, b.center) < R - 4 && (dist(p, heart) > R * 0.15), count: Math.round(R / 7), radius: [5, 13], species, district: outer });

  // A trail over the ridge for the second gate.
  const back = dryPoint(b, add(b.center, mul(norm(sub(heart, b.center).every(v => Math.abs(v) < 1e-6) ? mul(down, -1) : sub(heart, b.center)), R * 0.93)), b.center);
  if (dist(back, foot) > R * 0.8 || true) {
    const from = b.roads.nearest(add(heart, mul(down, -plazaR - 4)), 30);
    if (from && trace(b, from.point, back, { kind: "trail", width: 3, wander: 0.9 }) >= 0) b.gate(back, norm(sub(back, b.center)), "side");
  }

  addChronicle(b);
  return b.finish({
    concept: composeConcept(b, `${b.name} climbs a ${sloped ? "steep hillside" : "low rise"} in ${levels} stepped terraces, each a curving street with houses perched above the one below and tied together by stairways. A church and a tower crown the crest, while vineyards, orchards and stone-walled terraces fall away towards the valley.`)
  });
}

export const terracedHillTown: Archetype = {
  id: ID,
  label: "Terraced hill town",
  blurb: "Contour-following streets and stairways on a slope, houses stepping uphill, church and tower on the crest, vineyards and orchards on the lower terraces. 100-200 radius.",
  knobs: KNOBS,
  suitability(hf, center, radius) {
    const s = terrainSense(hf, center, Math.min(radius, 150));
    const hilly = clamp((s.relief - 0.08) / 0.3, 0, 1);
    return clamp(0.12 + hilly * 0.7 + clamp(s.crest / 20, 0, 0.12) - s.wet * 1.2 - Math.max(0, s.steep - 0.35) * 1.2 - (radius > 230 ? 0.15 : 0), 0.03, 1);
  },
  generate
};
void OCC;
