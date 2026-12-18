import { type V2, add, angleOf, dist, fromAngle, mul, norm, perp, pointInPolygon, sub } from "../geo.js";
import { clamp, valueNoise } from "../noise.js";
import type { Archetype, ArchetypeInput } from "./index.js";
import { Builder, TAU, blob, contourPath } from "./toolkit.js";
import { addChronicle, circlePoly, composeConcept, dryPoint, findHeart, knobValues, saltOf, speciesOf, terrainSense, trace, tryMonument, type KnobDef } from "./common.js";
import { ensureAccess, frontage, infill, pickRole, scatterGroves } from "./town.js";
import { farmland, farmsteads } from "./farmland.js";
import { yawFacing } from "./roadnet.js";

const ID = "monastery_gardens";
const KNOBS: KnobDef[] = [
  { name: "cloister", min: 0.7, max: 1.4, default: 1, about: "Size of the cloister court." },
  { name: "gardens", min: 0, max: 1, default: 0.7, about: "Share of the precinct given to herb gardens, fish ponds and orchards." },
  { name: "lay_village", min: 0, max: 1, default: 0.5, about: "Size of the lay settlement that grew outside the gate." },
  { name: "farms", min: 0, max: 1, default: 0.7, about: "Farmland and granges around the abbey." },
  { name: "axis_deg", min: 0, max: 360, default: 0, about: "Orientation of the abbey axis in degrees (0 = automatic)." }
];

const superEllipse = (c: V2, a: number, bz: number, rot: number, n = 56, k = 3): V2[] => Array.from({ length: n }, (_, i) => {
  const t = i * TAU / n, ct = Math.cos(t), st = Math.sin(t);
  const x = Math.sign(ct) * Math.pow(Math.abs(ct), 2 / k) * a, z = Math.sign(st) * Math.pow(Math.abs(st), 2 / k) * bz;
  return add(c, [x * Math.cos(rot) - z * Math.sin(rot), x * Math.sin(rot) + z * Math.cos(rot)]);
});

function generate(input: ArchetypeInput) {
  const b = new Builder(input, ID, saltOf(input));
  const K = knobValues(input.knobs, KNOBS), R = b.radius, rng = b.rng, T = b.T;
  const species = speciesOf(b.kit.id);
  const heart = findHeart(b, b.center, R * 0.2, 26);
  const gr = T.hf.gradient(heart[0], heart[1], 18);
  let auto = Math.hypot(gr[0], gr[1]) > 0.03 ? angleOf(gr) + rng.range(-0.3, 0.3) : rng.range(0, TAU);
  // An abbey that sits exactly on the compass axes would read as a grid; swing it at least 14 degrees off.
  const offAxis = ((auto * 180 / Math.PI) % 90 + 90) % 90;
  if (Math.min(offAxis, 90 - offAxis) < 14) auto += (offAxis < 45 ? 1 : -1) * (14 - Math.min(offAxis, 90 - offAxis) + rng.range(2, 12)) * Math.PI / 180;
  const axA = K.axis_deg > 0.5 ? K.axis_deg * Math.PI / 180 : auto;
  const ax = fromAngle(axA), nrm = perp(ax), flip: 1 | -1 = rng.sign();
  const Rw = clamp(R * 0.52, 46, 150);
  const at = (u: number, v: number): V2 => add(add(heart, mul(ax, u)), mul(nrm, v * flip));

  const wallRing = superEllipse(heart, Rw, Rw * rng.range(0.78, 0.9), axA, 56, rng.range(2.6, 3.6));
  const dCloister = b.district("sacred", b.namer.district("sacred"), superEllipse(heart, Rw * 0.5, Rw * 0.4, axA, 40, 3), b.kit.id);
  const dPrecinct = b.district("garden", b.namer.district("garden"), wallRing, b.kit.id);
  const dLay = b.district("outskirts", b.namer.district("outskirts"), blob(add(heart, mul(ax, Rw * 1.35)), R * 0.2, R * 0.16, rng, 12, 0.15, axA), b.kit.id);
  const dFarm = b.district("farm", b.namer.district("farm"), circlePoly(b.center, R - 0.8, 40), b.kit.id);

  // Church: a cathedral monument on large sites, else a big church building; front to the entrance.
  const churchAt = at(-Rw * 0.12, 0);
  let churchIdx = -1;
  if (R >= 120) churchIdx = tryMonument(b, { kind: "cathedral", at: churchAt, yaw: yawFacing(ax), size: clamp(R * 0.42, 60, 96), district: dCloister, maxSlope: 1.2, maxRange: 14 });
  let churchW = 18, churchL = 34;
  if (churchIdx < 0) {
    churchIdx = b.building({ role: "church", at: churchAt, yaw: yawFacing(ax), w: clamp(Rw * 0.2, 12, 20), d: clamp(Rw * 0.44, 24, 40), height: "tall", wealth: 0.9, district: dCloister, priority: 90, maxSlope: 1.2, maxRange: 10 });
  }
  const chEl = b.el(churchIdx);
  const churchPoly = chEl && (chEl.type === "monument" || chEl.type === "building") ? chEl.poly as V2[] : circlePoly(churchAt, 12, 10);
  {
    const us = churchPoly.map(p => (p[0] - churchAt[0]) * ax[0] + (p[1] - churchAt[1]) * ax[1]), vs = churchPoly.map(p => (p[0] - churchAt[0]) * nrm[0] + (p[1] - churchAt[1]) * nrm[1]);
    churchL = Math.max(...us) - Math.min(...us); churchW = Math.max(...vs) - Math.min(...vs);
  }
  const frontU = -Rw * 0.12 + churchL / 2;

  // Forecourt and entrance avenue.
  const gateU = Rw * 0.98;
  const forecourt = b.plaza(blob(at(frontU + 11, 0), 11, 9, rng, 12, 0.1, axA), { features: ["trees", "lanterns"], district: dCloister, priority: 82 });
  void forecourt;
  const gateP = at(gateU, 0);
  const outGate = dryPoint(b, add(heart, mul(ax, R * 0.94)), heart);
  const entrIdx = trace(b, outGate, at(frontU + 18, 0), { kind: "avenue", width: 6, wander: 0.35, lamps: "regular", avoidBuildings: false }, [gateP]);
  const rear = at(-Rw * 0.98, 0);
  const rearOut = dryPoint(b, add(heart, mul(ax, -R * 0.93)), heart);
  b.wall({ kind: "stone", pts: wallRing, closed: true, height: 6, thickness: 2, crenellated: false, towers: { spacing: 34, radius: 2, height: 9 }, gates: [{ point: gateP, width: 7 }, { point: rear, width: 4 }], district: dPrecinct, priority: 60, spacing: 4 });
  tryMonument(b, { kind: "gatehouse", at: gateP, yaw: yawFacing(ax), size: 24, district: dPrecinct, allowOver: 8, noCheck: true, maxSlope: 3, maxRange: 30 });
  b.gate(outGate, norm(sub(outGate, b.center)), "main");

  // Cloister court beside the nave, ringed by the conventual ranges.
  const side = Math.max(...churchPoly.map(p => Math.abs((p[0] - churchAt[0]) * nrm[0] + (p[1] - churchAt[1]) * nrm[1])));
  const cs = clamp(Rw * 0.36 * K.cloister, 18, 40);
  const cu = -Rw * 0.12 - churchL * 0.12, cv = side + cs / 2 + 4;
  const cc = at(cu, cv);
  const court = [at(cu - cs / 2, cv - cs / 2), at(cu + cs / 2, cv - cs / 2), at(cu + cs / 2, cv + cs / 2), at(cu - cs / 2, cv + cs / 2)].map((p, i) => add(p, mul(norm(sub(p, cc)), rng.range(-0.8, 0.8) + (i % 2) * 0.3)));
  b.plaza(court, { surface: "court", features: ["fountain", "trees", "benches"], district: dCloister, priority: 82 });
  const ranges: { role: string; u: number; v: number; w: number; d: number; face: V2 }[] = [
    { role: "library", u: cu - cs / 2 - 8, v: cv, w: cs * 0.95, d: 11, face: ax },
    { role: "guildhall", u: cu + cs / 2 + 8, v: cv, w: cs * 0.95, d: 11, face: mul(ax, -1) },
    { role: "townhouse", u: cu, v: cv + cs / 2 + 8, w: 11, d: cs * 0.95, face: mul(nrm, -flip) }
  ];
  const wingN = (r: typeof ranges[number]) => Math.abs(r.face[0] * ax[0] + r.face[1] * ax[1]) > 0.7;
  for (const r of ranges) {
    const pos = at(r.u, r.v);
    const w = wingN(r) ? r.d : r.w, d = wingN(r) ? r.w : r.d;
    b.building({ role: r.role, at: pos, yaw: yawFacing(r.face), w: Math.round(Math.min(w, d)) < 9 ? 9 : Math.round(w), d: Math.round(d), height: "mid", wealth: 0.7, district: dCloister, priority: 86, maxSlope: 1.2, maxRange: 8, allowOver: 0 });
  }
  const cloisterLane = b.road({ kind: "lane", pts: [at(cu - cs / 2 - 3, cv - cs / 2 - 3), at(cu + cs / 2 + 3, cv - cs / 2 - 3), at(cu + cs / 2 + 3, cv + cs / 2 + 3), at(cu - cs / 2 - 3, cv + cs / 2 + 3)], width: 2, closed: true, spline: true, district: dCloister, lamps: "none", spacing: 3 });
  void cloisterLane;

  // Gardens: herb beds, fish ponds, orchard and kitchen garden in the precinct.
  const inPrec = (p: V2) => pointInPolygon(p, wallRing);
  const gardenSpots: { u: number; v: number; kind: "herb" | "pond" | "orchard" | "kitchen" }[] = [
    { u: -Rw * 0.12, v: -(side + 22) * 1, kind: "herb" }, { u: -Rw * 0.62, v: (rng.chance(0.5) ? 1 : -1) * Rw * 0.28, kind: "orchard" },
    { u: Rw * 0.5, v: -Rw * 0.4, kind: "pond" }, { u: Rw * 0.5, v: Rw * 0.4, kind: "kitchen" }, { u: -Rw * 0.52, v: -Rw * 0.1, kind: "pond" }
  ];
  for (const gs of gardenSpots) {
    if (rng.next() > 0.35 + K.gardens * 0.65) continue;
    const p = at(gs.u, gs.v);
    const rx = clamp(Rw * rng.range(0.1, 0.16), 8, 18);
    const poly = blob(p, rx, rx * rng.range(0.6, 0.9), rng, 10, 0.08, axA);
    if (poly.some(q => !inPrec(q)) || b.occ.hits(poly, 15) > 0) continue;
    if (gs.kind === "herb") b.park(poly, "formal", ["flowerbeds", "paths", "benches"], { district: dPrecinct });
    else if (gs.kind === "pond") b.park(poly, "garden", ["pond_bed", "paths", "benches"], { district: dPrecinct });
    else if (gs.kind === "orchard") b.park(poly, "orchard", ["paths"], { district: dPrecinct });
    else b.park(poly, "formal", ["flowerbeds", "paths"], { district: dPrecinct });
  }
  b.park(blob(at(-Rw * 0.78, 0), Rw * 0.1, Rw * 0.14, rng, 9, 0.1), "cemetery", ["paths"], { district: dPrecinct });

  // Service ring lane inside the wall with barns, mill, brewery, guest house and infirmary.
  const ringPts = wallRing.map(p => add(p, mul(norm(sub(heart, p)), 9)));
  const ringIdx = b.road({ kind: "lane", pts: ringPts, width: 3, closed: true, district: dPrecinct, lamps: "sparse", spacing: 4 });
  const ringEl = b.el(ringIdx);
  const placed: number[] = [];
  if (ringEl && ringEl.type === "road") {
    placed.push(...frontage(b, ringEl.path as V2[], {
      width: 3, sides: [rng.chance(0.5) ? 1 : -1, 1, -1].slice(0, 2) as (1 | -1)[], closed: true, roleAt: () => rng.weighted([["barn", 1.2], ["workshop", 1.4], ["bakery", 0.8], ["tavern", 0.6], ["house", 1.2], ["inn", 0.5], ["warehouse", 0.8], ["smithy", 0.5], ["cottage", 1]] as [string, number][], m => m[1])[0],
      scaleAt: () => 0.95, gapAt: () => rng.range(2, 8), fill: () => 0.55, skip: p => !inPrec(p) || dist(p, heart) < Rw * 0.5, maxSlope: 0.8, maxRange: 6, margin: 3
    }));
  }
  const spur = trace(b, at(frontU + 18, 0), at(cu + cs / 2 + 4, cv - cs / 2 - 3), { kind: "lane", width: 3, wander: 0.2, lamps: "sparse", direct: false });
  void spur;
  ensureAccess(b, placed, 7, 26);

  // Postern trail, lay village outside the gate, farm outliers.
  const near = b.roads.nearest(rear, 40);
  if (near && trace(b, near.point, rearOut, { kind: "trail", width: 3, wander: 0.8 }, [rear]) >= 0) b.gate(rearOut, norm(sub(rearOut, b.center)), "postern");
  const entr = b.el(entrIdx);
  if (entr && entr.type === "road" && K.lay_village > 0.05) {
    placed.push(...frontage(b, entr.path as V2[], {
      width: 6, roleAt: () => pickRole(rng, "outskirts", b.kit.id), scaleAt: () => 1, gapAt: () => rng.range(1, 5), fill: p => dist(p, heart) > Rw * 1.08 ? K.lay_village : 0, skip: p => dist(p, heart) < Rw * 1.08 || !b.inside(p, 6), maxSlope: 0.7, margin: 4
    }));
    for (let k = 0; k < 2; k++) {
      const pts = entr.path as V2[];
      const s0 = pts[Math.floor(pts.length * rng.range(0.55, 0.85))]!, sd = rng.sign();
      const e = dryPoint(b, add(s0, mul(perp(norm(sub(pts[pts.length - 1]!, pts[0]!))), sd * rng.range(26, 46))), s0);
      if (b.inside(e, 8) && dist(s0, heart) > Rw * 1.1) { const li = trace(b, s0, e, { kind: "lane", width: 3, wander: 0.7, lamps: "none" }); const le = b.el(li);
        if (le && le.type === "road") placed.push(...frontage(b, le.path as V2[], { width: 3, roleAt: () => rng.pick(["cottage", "house", "hut", "barn"]), gapAt: () => rng.range(1, 5), fill: () => K.lay_village * 0.8, maxSlope: 0.7, margin: 3 })); }
    }
    ensureAccess(b, placed, 7, 34);
  }
  const box = { minX: b.center[0] - R, minZ: b.center[1] - R, maxX: b.center[0] + R, maxZ: b.center[1] + R };
  if (K.farms > 0.05) {
    farmsteads(b, { count: Math.round(R / 38 * (0.4 + K.farms)), inside: p => dist(p, heart) > Rw * 1.25 && dist(p, b.center) < R - 10, bounds: box, district: dFarm, spacing: 36 });
    farmland(b, {
      inside: p => dist(p, b.center) < R - 3 && dist(p, heart) > Rw * 1.08 && b.occ.at(p[0], p[1]) === 0 && valueNoise(input.seed + 9, p[0], p[1], 60) < 0.25 + K.farms * 0.75, bounds: box,
      spacing: p => clamp(14 + dist(p, heart) / R * 12, 14, 28), town: heart, townRadius: R, district: dFarm, maxCount: 300, maxSlope: 0.7, hedges: 0.5, wineSlopes: true
    });
  }
  scatterGroves(b, { bounds: box, inside: p => dist(p, b.center) < R - 3 && dist(p, heart) > Rw * 1.05, count: Math.round(R / 6), radius: [5, 13], species, district: dFarm });
  void infill; void contourPath;

  addChronicle(b);
  return b.finish({
    concept: composeConcept(b, `${b.name} is a walled abbey of ${rng.pick(["quiet", "ancient", "learned", "hospitable"])} order: a great church on the axis, a cloister court of library, refectory and dormitory beside its nave, and inside the wall herb gardens, fish ponds and an orchard. Outside, a small lay village, granges and vineyards feed the community.`)
  });
}

export const monasteryGardens: Archetype = {
  id: ID,
  label: "Monastery gardens",
  blurb: "Calm walled abbey: church or cathedral on an axis, cloister court with library and dormitory, herb gardens, fish ponds, orchard, outer wall with gatehouse, lay village and farm granges. 90-200 radius.",
  knobs: KNOBS,
  suitability(hf, center, radius) {
    const s = terrainSense(hf, center, Math.min(radius, 140));
    return clamp(0.15 + s.flat * 0.6 + (s.slope < 0.3 ? 0.1 : 0) - s.wet * 1.1 - s.steep * 0.9, 0.03, 1);
  },
  generate
};
