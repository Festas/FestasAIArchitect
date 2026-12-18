import { type V2, add, angleOf, dist, fromAngle, len, mul, norm, perp, pointInPolygon, sub } from "../geo.js";
import { clamp } from "../noise.js";
import type { Archetype, ArchetypeInput } from "./index.js";
import { Builder, OCC, TAU, blob, hillRing, wobbleRing } from "./toolkit.js";
import { addChronicle, circlePoly, composeConcept, dryPoint, findHeart, knobValues, saltOf, speciesOf, terrainSense, trace, tryMonument, type KnobDef } from "./common.js";
import { ensureAccess, frontage, infill, pickRole, scatterGroves } from "./town.js";
import { farmland } from "./farmland.js";
import { yawFacing } from "./roadnet.js";

const ID = "fortress_stronghold";
const KNOBS: KnobDef[] = [
  { name: "wards", min: 1, max: 2, default: 2, about: "1 = a single walled bailey around the keep, 2 = inner and outer ward." },
  { name: "towers", min: 0.5, max: 1.6, default: 1, about: "Density of wall towers." },
  { name: "camp", min: 0, max: 1, default: 0.6, about: "Size of the soldiers' camp and civilian huts outside the walls." },
  { name: "garrison", min: 0.5, max: 1.5, default: 1, about: "How many barracks, workshops and stores fill the wards." },
  { name: "castle", min: 0, max: 1, default: 0.5, about: "Probability that the main keep is a full castle rather than a plain keep." }
];

/** Point of a closed ring in direction `dir` from `c`. */
function ringAt(ring: readonly V2[], c: V2, dir: V2): V2 {
  let best = ring[0]!, bd = -Infinity;
  for (const p of ring) { const d = norm(sub(p, c)); const s = d[0] * dir[0] + d[1] * dir[1]; if (s > bd) { bd = s; best = p; } }
  return best;
}

function generate(input: ArchetypeInput) {
  const b = new Builder(input, ID, saltOf(input));
  const K = knobValues(input.knobs, KNOBS), R = b.radius, rng = b.rng, T = b.T;
  const species = speciesOf(b.kit.id);
  const crest = dryPoint(b, T.crest(b.center, R * 0.3, 16), b.center);
  const keepAt = findHeart(b, crest, R * 0.1, 14);
  const g = T.hf.gradient(keepAt[0], keepAt[1], Math.max(16, R * 0.25));
  const down: V2 = len(g) > 0.03 ? norm([-g[0], -g[1]]) : fromAngle(rng.range(0, TAU));
  const appr = norm(add(down, mul(perp(down), rng.range(-0.35, 0.35))));
  const two = K.wards > 1.4;

  // The keep first (its size decides how big the bailey must be), front towards the approach.
  const keepSize = clamp(R * 0.3, 34, 74);
  let keepIdx = -1;
  if (rng.chance(K.castle) && R * 0.3 >= 52) keepIdx = tryMonument(b, { kind: "castle", at: keepAt, yaw: yawFacing(appr), size: keepSize, maxSlope: 1.5, maxRange: 20, wetOk: true });
  if (keepIdx < 0) keepIdx = tryMonument(b, { kind: "keep", at: keepAt, yaw: yawFacing(appr), size: clamp(keepSize * 0.62, 22, 56), maxSlope: 1.5, maxRange: 20, wetOk: true });
  const keepEl = b.el(keepIdx);
  const keepPoly = keepEl && keepEl.type === "monument" ? keepEl.poly as V2[] : circlePoly(keepAt, 12, 12);
  const keepR = Math.max(...keepPoly.map(p => dist(p, keepAt)));

  const innerR = clamp(Math.max(R * (two ? 0.2 : 0.3), keepR + (two ? 22 : 30)), 30, R * 0.4), outerR = clamp(R * 0.56, innerR * 1.9, R * 0.72);
  // Real hills give irregular rings; on flat ground add low harmonics so no wall is a perfect circle.
  const lumpy = (ring: V2[], amp: number): V2[] => {
    const ph = [rng.range(0, TAU), rng.range(0, TAU), rng.range(0, TAU)];
    return ring.map(p => { const d = sub(p, keepAt), a = Math.atan2(d[1], d[0]); return add(keepAt, mul(d, 1 + amp * (Math.sin(2 * a + ph[0]!) * 0.9 + Math.sin(3 * a + ph[1]!) * 0.6 + Math.sin(5 * a + ph[2]!) * 0.3))); });
  };
  const innerRing = two ? wobbleRing(keepAt, innerR, rng, { amp: 0.1, stretch: 0.14, rot: angleOf(appr), n: 44 }) : lumpy(hillRing(T, keepAt, innerR * 0.8, innerR * 1.3, { n: 44, drop: 10, steep: 1.1, seed: input.seed }), 0.07);
  const outerRing = two ? lumpy(hillRing(T, keepAt, outerR * 0.78, outerR * 1.12, { n: 52, drop: 12, steep: 1.1, seed: input.seed + 5 }), 0.07) : innerRing;
  const wardRing = two ? outerRing : innerRing;

  const dKeep = b.district("military", b.namer.district("core"), innerRing, b.kit.id);
  const dWard = two ? b.district("craft", b.namer.district("craft"), outerRing, b.kit.id) : dKeep;
  b.district("outskirts", b.namer.district("outskirts"), wobbleRing(keepAt, outerR * 1.4, rng, { amp: 0.15, stretch: 0.2 }), b.kit.id);
  const dFarm = b.district("farm", b.namer.district("farm"), circlePoly(b.center, R - 0.8, 40), b.kit.id);
  if (keepEl && keepEl.type === "monument") keepEl.district = dKeep;
  if (keepIdx < 0) b.park(blob(keepAt, 8, 8, rng, 9), "formal", ["statue"], { district: dKeep, priority: 70 });

  // Walls with towers and gates; the inner gate is offset from the outer one so attackers must turn along the wall.
  const outerGate = ringAt(wardRing, keepAt, appr);
  const innerGate = ringAt(innerRing, keepAt, norm(add(appr, mul(perp(appr), two ? 0.55 : 0))));
  const rear = ringAt(wardRing, keepAt, mul(appr, -1));
  const towerSp = clamp(24 / K.towers, 12, 34);
  b.wall({ kind: "stone", pts: wardRing, closed: true, height: two ? 10 : 12, thickness: 3, crenellated: true, towers: { spacing: Math.round(towerSp), radius: 3, height: two ? 14 : 16 }, gates: [{ point: outerGate, width: 7 }, { point: rear, width: 4 }], district: dWard, priority: 62, spacing: 4 });
  if (two) b.wall({ kind: "stone", pts: innerRing, closed: true, height: 13, thickness: 4, crenellated: true, towers: { spacing: Math.round(towerSp * 0.8), radius: 4, height: 18 }, gates: [{ point: innerGate, width: 6 }], district: dKeep, priority: 64, spacing: 4 });
  const gateKind = (at: V2, outward: V2, size: number, d: string) => tryMonument(b, { kind: "gatehouse", at, yaw: yawFacing(outward), size, district: d, maxSlope: 2, maxRange: 20, allowOver: OCC.WALL, wetOk: true, noCheck: true });
  gateKind(outerGate, norm(sub(outerGate, keepAt)), clamp(R * 0.16, 24, 36), dWard);
  if (two) gateKind(innerGate, norm(sub(innerGate, keepAt)), clamp(R * 0.14, 24, 30), dKeep);

  // Roads: approach from the countryside, up through the outer gate and a zigzag to the inner gate; a ring road behind the wall.
  const farOut = dryPoint(b, add(keepAt, mul(appr, R * 0.94)), keepAt);
  const apprIdx = trace(b, farOut, outerGate, { kind: "avenue", width: 6, wander: 0.7, slope: 6, lamps: "sparse", avoidBuildings: false });
  b.gate(farOut, norm(sub(farOut, b.center)), "main");
  const mid = add(keepAt, mul(norm(add(appr, mul(perp(appr), -0.9))), (innerR + outerR) * 0.52));
  const upIdx = trace(b, outerGate, innerGate, { kind: "street", width: 5, wander: 0.5, slope: 7, lamps: "regular", avoidBuildings: false }, two ? [mid] : []);
  const rearOut = dryPoint(b, add(keepAt, mul(norm(sub(rear, keepAt)), R * 0.93)), rear);
  const roadsK: { idx: number; pts: V2[]; width: number }[] = [];
  for (const [idx, width] of [[apprIdx, 6], [upIdx, 5]] as const) { const e = b.el(idx); if (e && e.type === "road") roadsK.push({ idx, pts: e.path as V2[], width }); }
  if (two) {
    const ringPts = wardRing.map(p => add(p, mul(norm(sub(keepAt, p)), 8)));
    const ri = b.road({ kind: "ring", pts: ringPts, width: 3, closed: true, district: dWard, lamps: "sparse", spacing: 4 });
    const re = b.el(ri);
    if (re && re.type === "road") roadsK.push({ idx: ri, pts: re.path as V2[], width: 3 });
    for (let k = 0; k < 4; k++) {
      const a = angleOf(appr) + (k + 0.5) * TAU / 4 + rng.range(-0.3, 0.3);
      const from = add(keepAt, mul(fromAngle(a), outerR * 0.78)), to = add(keepAt, mul(fromAngle(a), innerR * 1.08));
      if (dist(from, outerGate) < 14 || dist(to, innerGate) < 12) continue;
      const li = trace(b, from, to, { kind: "lane", width: 3, wander: 0.4, slope: 7, lamps: "none", avoidBuildings: false });
      const le = b.el(li);
      if (le && le.type === "road") roadsK.push({ idx: li, pts: le.path as V2[], width: 3 });
    }
  }

  const innerLane = two ? (() => {
    const rr = Math.max(keepR + 9, innerR * 0.66);
    if (rr > innerR - 7) return -1;
    const idx = b.road({ kind: "lane", pts: circlePoly(keepAt, rr, 30), width: 3, closed: true, district: dKeep, lamps: "sparse", spacing: 4 });
    const e = b.el(idx);
    if (e && e.type === "road") roadsK.push({ idx, pts: e.path as V2[], width: 3 });
    const hit = b.roads.nearest(innerGate, 30, idx);
    if (hit) trace(b, add(keepAt, mul(norm(sub(innerGate, keepAt)), rr)), hit.point, { kind: "lane", width: 3, wander: 0.2, lamps: "none", direct: true });
    return idx;
  })() : -1;
  void innerLane;
  // Postern trail from the ward road, through the rear gate, to the hills.
  const inner = b.roads.nearest(rear, 40);
  if (inner && trace(b, inner.point, rearOut, { kind: "trail", width: 3, wander: 0.8 }, [rear]) >= 0) b.gate(rearOut, norm(sub(rearOut, b.center)), "postern");

  // Inner bailey: parade yard before the keep, wells and the garrison's own quarters.
  const yardAt = add(keepAt, mul(appr, keepR + 9));
  const yardR = clamp(innerR * 0.28, 7, 13);
  if (pointInPolygon(yardAt, innerRing)) b.plaza(blob(yardAt, yardR, yardR * 0.8, rng, 10, 0.1), { features: ["well", "lanterns"], district: dKeep, priority: 80 });
  const inWard = (p: V2) => pointInPolygon(p, wardRing) && (!two || !pointInPolygon(p, innerRing)) && dist(p, keepAt) > keepR + 6;
  const inKeepWard = (p: V2) => pointInPolygon(p, innerRing) && dist(p, keepAt) > keepR + 5 && dist(p, yardAt) > yardR + 4;
  const mil = (_p?: V2) => rng.weighted([["barracks", 3], ["smithy", 1.2], ["warehouse", 1.2], ["workshop", 1.2], ["tower_house", 0.8], ["tavern", 0.5], ["chapel", 0.35], ["bakery", 0.5], ["watchtower", 0.4]] as [string, number][], m => m[1])[0];
  const placed: number[] = [];
  // The training yard is a big plaza in the outer ward, with barracks around it.
  const yard2 = two ? add(keepAt, mul(norm(add(appr, mul(perp(appr), 1.2))), (innerR + outerR) * 0.6)) : add(keepAt, mul(norm(sub(appr, mul(perp(appr), 1.3))), innerR * 0.68));
  const yr = clamp(outerR * 0.2, 9, 20);
  if (pointInPolygon(yard2, wardRing) && !pointInPolygon(yard2, keepPoly)) b.plaza(blob(yard2, yr, yr * 0.75, rng, 12, 0.1, angleOf(appr)), { features: ["lanterns"], district: dWard, priority: 80 });
  const garr = K.garrison;
  for (const r of roadsK) {
    placed.push(...frontage(b, r.pts, {
      width: r.width, roleAt: mil, scaleAt: () => 1, gapAt: () => rng.range(0.5, 4), fill: () => clamp(0.8 * garr, 0.25, 0.95),
      skip: p => !(inWard(p) || inKeepWard(p)), maxSlope: 1, maxRange: 8, margin: 3
    }));
  }
  placed.push(...infill(b, {
    bounds: { minX: keepAt[0] - outerR * 1.2, minZ: keepAt[1] - outerR * 1.2, maxX: keepAt[0] + outerR * 1.2, maxZ: keepAt[1] + outerR * 1.2 }, inside: p => (inWard(p) || inKeepWard(p)) && dist(p, yard2) > yr + 4 && b.inside(p, 8), spacing: 11 / Math.sqrt(garr),
    density: () => clamp(0.7 * garr, 0.2, 0.9), roleAt: mil, reach: 18, focus: keepAt, maxSlope: 1, maxRange: 8
  }));
  ensureAccess(b, placed, 7, 28);

  // Watchtowers on outlying high ground, a camp along the approach, and a few farms below.
  const box = { minX: b.center[0] - R, minZ: b.center[1] - R, maxX: b.center[0] + R, maxZ: b.center[1] + R };
  const nTowers = Math.round(R / 45);
  for (let i = 0; i < nTowers; i++) {
    const want = add(keepAt, mul(fromAngle(rng.range(0, TAU)), rng.range(outerR * 1.2, R * 0.85)));
    if (!b.inside(want, 8)) continue;
    const spot = T.crest(want, 14, 6);
    if (T.wet(spot[0], spot[1]) || dist(spot, keepAt) < outerR * 1.1) continue;
    const near = b.roads.nearest(spot, R);
    const idx = b.building({ role: "watchtower", at: spot, yaw: rng.range(0, TAU), w: 7, d: 7, height: "tall", district: dFarm, priority: 70, maxSlope: 1.2, maxRange: 8 });
    if (idx >= 0 && near) b.connect(idx, 8, R);
  }
  const campRoad = roadsK[0];
  if (campRoad && K.camp > 0.05) {
    placed.push(...frontage(b, campRoad.pts, {
      width: 6, roleAt: () => rng.pick(["hut", "hut", "hut", "tavern", "workshop", "smithy"]), scaleAt: () => 0.9, gapAt: () => rng.range(1, 6), fill: p => dist(p, keepAt) > outerR * 1.05 ? K.camp * 0.9 : 0,
      skip: p => dist(p, keepAt) < outerR * 1.05 || !b.inside(p, 6), maxSlope: 0.7, margin: 4
    }));
    placed.push(...infill(b, {
      bounds: { minX: keepAt[0] - outerR * 1.6, minZ: keepAt[1] - outerR * 1.6, maxX: keepAt[0] + outerR * 1.6, maxZ: keepAt[1] + outerR * 1.6 },
      inside: p => dist(p, keepAt) > outerR * 1.08 && dist(p, keepAt) < outerR * 1.5 && b.inside(p, 8) && (p[0] - keepAt[0]) * appr[0] + (p[1] - keepAt[1]) * appr[1] > outerR * 0.5, spacing: 12, density: () => K.camp * 0.55, roleAt: () => rng.pick(["hut", "hut", "cottage"]), reach: 22, focus: keepAt, maxSlope: 0.7
    }));
    ensureAccess(b, placed, 7, 34);
  }
  farmland(b, {
    inside: p => dist(p, b.center) < R - 3 && dist(p, keepAt) > outerR * 1.3 && b.occ.at(p[0], p[1]) === 0, bounds: box, spacing: p => clamp(16 + dist(p, keepAt) / R * 12, 16, 30), town: keepAt, townRadius: R,
    district: dFarm, maxCount: 150, maxSlope: 0.6, hedges: 0.3
  });
  scatterGroves(b, { bounds: box, inside: p => dist(p, b.center) < R - 3 && dist(p, keepAt) > outerR * 1.15, count: Math.round(R / 6), radius: [5, 13], species, district: dFarm });

  addChronicle(b);
  return b.finish({
    concept: composeConcept(b, `${b.name} is a hill fortress: a ${keepEl && keepEl.type === "monument" && keepEl.kind === "castle" ? "castle" : "stern keep"} on the crest inside ${two ? "two rings of crenellated wall" : "a single curtain wall"}, with barracks, smithies and a drill yard packed behind the gate. The road climbs in a dog-leg so that nobody reaches the gate unseen, and soldiers' huts and watchtowers spread over the slopes below.`)
  });
}

export const fortressStronghold: Archetype = {
  id: ID,
  label: "Fortress stronghold",
  blurb: "Military complex on a hill or ridge: keep or castle on the crest, one or two rings of towered curtain wall with gatehouses, barracks, smithy, drill yard, soldiers' camp and watchtowers outside. 100-220 radius.",
  knobs: KNOBS,
  suitability(hf, center, radius) {
    const s = terrainSense(hf, center, Math.min(radius, 150));
    const hilly = clamp((s.relief - 0.06) / 0.3, 0, 1);
    return clamp(0.1 + hilly * 0.5 + clamp(s.crest / 15, 0, 0.3) - s.wet * 1.1 - Math.max(0, s.steep - 0.5), 0.03, 1);
  },
  generate
};
