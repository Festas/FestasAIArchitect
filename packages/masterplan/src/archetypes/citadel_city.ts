import { type V2, add, dist, fromAngle, lerp2, mul, norm, pointInPolygon, sub } from "../geo.js";
import { clamp, valueNoise } from "../noise.js";
import type { Archetype, ArchetypeInput } from "./index.js";
import { Builder, OCC, TAU, blob, crossRing, wobbleRing } from "./toolkit.js";
import { addChronicle, circlePoly, companionKit, composeConcept, dryPoint, findHeart, knobValues, saltOf, speciesOf, terrainSense, trace, tryMonument, type KnobDef } from "./common.js";
import { ensureAccess, frontage, infill, pickRole, scatterGroves, surround } from "./town.js";
import { farmland, farmsteads, windmills } from "./farmland.js";
import { yawFacing } from "./roadnet.js";
import { outward } from "./organic_village.js";

const ID = "citadel_city";
const KNOBS: KnobDef[] = [
  { name: "arms", min: 4, max: 8, default: 6, about: "Number of radial avenues leaving the castle." },
  { name: "twist", min: 0, max: 1, default: 0.45, about: "How strongly the radial avenues swirl around the castle." },
  { name: "wall", min: 0.42, max: 0.78, default: 0.6, about: "Wall radius as a share of the plan radius." },
  { name: "rings", min: 1, max: 3, default: 2, about: "Concentric ring streets inside the wall." },
  { name: "farmland", min: 0, max: 1, default: 0.85, about: "Share of the outer ring that is fields." },
  { name: "density", min: 0.6, max: 1.4, default: 1, about: "Building density inside the walls." }
];

const polar = (c: V2, r: number, a: number): V2 => add(c, fromAngle(a, r));

function generate(input: ArchetypeInput) {
  const b = new Builder(input, ID, saltOf(input));
  const K = knobValues(input.knobs, KNOBS), R = b.radius, rng = b.rng, T = b.T;
  const species = speciesOf(b.kit.id);
  const Cc = T.crest(findHeart(b, b.center, R * 0.12, 18), R * 0.16, 16);
  const Rw = R * K.wall;
  const arms = Math.round(K.arms);
  const base = rng.range(0, TAU), spin = rng.sign();
  const step = TAU / arms;
  const armBase = Array.from({ length: arms }, (_, k) => base + k * step + rng.range(-0.22, 0.22) * step);
  const armAngle = (k: number, r: number) => armBase[k]! + spin * K.twist * 0.9 * Math.pow(r / R, 1.25) + (valueNoise(input.seed + k, r, k * 9, 40) - 0.5) * 0.1;
  const armPoint = (k: number, r: number): V2 => polar(Cc, r, armAngle(k, r));
  const compan = companionKit(b.kit.id, rng.fork("kit"));

  // Castle on the crest, front towards the main avenue.
  const castleSize = clamp(R * 0.36, 56, 96);
  const castlePoly0 = circlePoly(Cc, castleSize * 0.5, 24);
  const dCastle = b.district("military", `${b.namer.district("core")}`, castlePoly0, b.kit.id);
  const mainDir = fromAngle(armAngle(0, castleSize * 0.7));
  const castleIdx = tryMonument(b, { kind: "castle", at: Cc, yaw: yawFacing(mainDir), size: castleSize, district: dCastle, maxSlope: 1.4, maxRange: 22, wetOk: true });
  let keepIdx = -1;
  if (castleIdx < 0) keepIdx = tryMonument(b, { kind: "keep", at: Cc, yaw: yawFacing(mainDir), size: clamp(castleSize * 0.55, 20, 60), district: dCastle, maxSlope: 1.4, maxRange: 22, wetOk: true });
  const castleEl = b.el(castleIdx >= 0 ? castleIdx : keepIdx);
  let castlePoly = castleEl && castleEl.type === "monument" ? castleEl.poly as V2[] : [];
  if (!castlePoly.length) {
    // No monument designer: a walled courtyard with tower houses instead.
    const court = circlePoly(Cc, castleSize * 0.3, 18);
    b.plaza(court, { surface: "court", district: dCastle });
    for (let i = 0; i < 5; i++) {
      const a = i * TAU / 5 + armBase[0]!;
      const at = polar(Cc, castleSize * 0.3 + 7, a);
      b.building({ role: i === 0 ? "barracks" : "tower_house", at, yaw: yawFacing(norm(sub(Cc, at))), w: 9, d: 9, height: "tall", district: dCastle, priority: 90, maxSlope: 1.2, maxRange: 8 });
    }
    castlePoly = circlePoly(Cc, castleSize * 0.38, 24);
  }
  const castleR = Math.max(...castlePoly.map(p => dist(p, Cc)));

  // Districts, innermost first so building kits resolve to the right quarter.
  const wallRing = wobbleRing(Cc, Rw, rng, { amp: 0.09, stretch: 0.1, rot: rng.range(0, TAU), n: 64 }).map(p => dryPoint(b, p, Cc));
  const sectorPoly = (k0: number, k1: number, r0: number, r1: number): V2[] => {
    const out: V2[] = [];
    for (let i = 0; i <= 6; i++) out.push(armPoint(k0, r0 + (r1 - r0) * i / 6));
    for (let i = 6; i >= 0; i--) { const r = r0 + (r1 - r0) * i / 6; out.push(armPoint(k1, r)); }
    return out.length > 96 ? out.filter((_, i) => i % 2 === 0) : out;
  };
  const plazaArm = 0, plazaR = castleR + R * 0.17;
  const plazaC0 = armPoint(plazaArm, plazaR);
  const plazaDir = norm(sub(plazaC0, Cc)), plazaSide = fromAngle(Math.atan2(plazaDir[1], plazaDir[0]) + Math.PI / 2 * rng.sign());
  const plazaHalf = clamp(R * 0.075, 12, 24);
  const plazaC = add(plazaC0, mul(plazaSide, plazaHalf * 0.7));
  const plazaPoly = blob(plazaC, plazaHalf * 1.25, plazaHalf * 0.9, rng, 11, 0.12, Math.atan2(plazaDir[1], plazaDir[0]));
  const dMarket = b.district("market", b.namer.district("market"), blob(plazaC, plazaHalf * 2.1, plazaHalf * 1.7, rng, 12, 0.1, Math.atan2(plazaDir[1], plazaDir[0])), b.kit.id);
  const arm1 = 1 + rng.int(0, Math.max(0, arms - 3));
  const dCraft = b.district("craft", b.namer.district("craft"), sectorPoly(arm1, (arm1 + 1) % arms, castleR + R * 0.1, Rw * 0.96), compan);
  const arm2 = (arm1 + 2 + rng.int(0, Math.max(0, arms - 4))) % arms;
  const dRes2 = b.district("residential", b.namer.district("residential"), sectorPoly(arm2, (arm2 + 1) % arms, castleR + R * 0.1, Rw * 0.96), compan);
  const dTown = b.district("residential", b.namer.district("residential"), wallRing, b.kit.id);
  const dSub = b.district("outskirts", b.namer.district("outskirts"), wobbleRing(Cc, Math.min(R * 0.86, Rw + R * 0.22), rng, { amp: 0.08, n: 48 }), b.kit.id);
  const dFarm = b.district("farm", b.namer.district("farm"), circlePoly(b.center, R - 0.8, 44), b.kit.id);

  // Market plaza and the cathedral beside it come first; the streets bend around them.
  b.plaza(plazaPoly, { features: ["market", "fountain", "trees"], district: dMarket });
  const plazaAng = Math.atan2(plazaDir[1], plazaDir[0]);
  const cathSize = clamp(R * 0.27, 60, 78);
  let cathedral = -1;
  if (R >= 150) {
    const sideSign = plazaSide[0] * plazaDir[1] - plazaSide[1] * plazaDir[0] > 0 ? 1 : -1;
    for (let t = 0; t < 22 && cathedral < 0; t++) {
      const a = plazaAng + sideSign * Math.PI / 2 + (t % 2 ? 1 : -1) * Math.floor(t / 2) * 0.22;
      const at = polar(plazaC, plazaHalf * 1.15 + cathSize * 0.5 + 4 + (t > 10 ? 10 : 0), a);
      cathedral = tryMonument(b, { kind: "cathedral", at, yaw: yawFacing(norm(sub(plazaC, at))), size: cathSize, district: dMarket, maxSlope: 1.0, maxRange: 10 });
    }
  }

  // Radial avenues from the castle through the gates to the countryside.
  const armRoads: { idx: number; k: number; inner: V2[]; width: number }[] = [];
  const gateInfo: { k: number; point: V2; width: number; fraction?: number; end: V2 }[] = [];
  for (let k = 0; k < arms; k++) {
    let r0 = castleR + 1;
    while (r0 < castleR + 30 && pointInPolygon(armPoint(k, r0), castlePoly)) r0 += 2;
    r0 += 3;
    const rEnd = R * 0.955;
    const via = [0.22, 0.4, 0.58, 0.76].map(f => f * R).filter(r => r > r0 + 12 && r < rEnd - 10).map(r => armPoint(k, r));
    const a = armPoint(k, r0), z = dryPoint(b, armPoint(k, rEnd), Cc);
    const main = k === 0;
    const idx = trace(b, a, z, { kind: main ? "avenue" : k % 2 === 0 ? "street" : "avenue", width: main ? 9 : k % 2 === 0 ? 6 : 7, wander: 0.35, district: dTown, lamps: main ? "regular" : "sparse", curb: main, avoidBuildings: false }, via);
    const el = b.el(idx);
    if (!el || el.type !== "road") continue;
    const path = el.path as V2[];
    armRoads.push({ idx, k, inner: path, width: el.width });
    const cross = crossRing(path, wallRing);
    gateInfo.push({ k, point: cross?.point ?? armPoint(k, Rw), width: main ? 9 : 7, fraction: cross?.fraction, end: path[path.length - 1]! });
    b.gate(path[path.length - 1]!, norm(sub(path[path.length - 1]!, Cc)), main ? "main" : "side");
  }

  // Civic buildings around the plaza.
  const civic = ["guildhall", "townhall", "inn", "library", "tavern", "guildhall", "church", "shop", "shop"];
  if (cathedral < 0) civic.unshift("cathedral");
  surround(b, plazaC, plazaPoly, civic, { district: dMarket, setback: 3, scale: 1.15 });

  // Ring streets between the avenues.
  const rings = Math.round(K.rings);
  const ringRadii = [0.3, 0.46, 0.6].slice(0, rings).map((f, i) => (i === rings - 1 && rings > 1 ? Rw * 0.88 : (Rw * f * 1.45 + castleR * 0.35)));
  const ringIdx: number[] = [];
  ringRadii.forEach((r, i) => {
    const ph = rng.range(0, TAU);
    const pts = Array.from({ length: 60 }, (_, j) => {
      const a = j * TAU / 60;
      let rr = r * (1 + 0.07 * Math.sin(3 * a + ph) + 0.04 * Math.sin(5 * a + ph * 2));
      let p = polar(Cc, rr, a);
      for (let t = 0; t < 10 && T.wet(p[0], p[1]); t++) { rr *= 0.94; p = polar(Cc, rr, a); }
      const blocked = (q: number) => [-3.5, 0, 3.5].some(d => { const s = polar(Cc, q + d, a); return (b.occ.at(s[0], s[1]) & (OCC.SOLID | OCC.BUILDING)) !== 0; });
      for (let t = 0; t < 30 && blocked(rr); t++) { rr += 2.5; p = polar(Cc, rr, a); }
      return p;
    });
    const idx = b.road({ kind: "ring", pts, width: i === 0 ? 6 : 5, closed: true, district: dTown, lamps: "sparse" });
    if (idx >= 0) ringIdx.push(idx);
  });

  // Diagonal connector lanes between neighbouring avenues.
  const connectors: number[] = [];
  for (let k = 0; k < arms; k++) {
    const n = rng.int(2, 3);
    for (let j = 0; j < n; j++) {
      const r1 = rng.range(castleR + R * 0.12, Rw * 0.82), r2 = clamp(r1 + rng.range(-0.18, 0.22) * R, castleR + R * 0.1, Rw * 0.88);
      const a = armPoint(k, r1), c = armPoint((k + 1) % arms, r2);
      if (dist(a, c) < 14 || dist(a, c) > R * 0.7) continue;
      const mid = lerp2(a, c, 0.5), bulge = mul(norm([-(c[1] - a[1]), c[0] - a[0]]), rng.range(-0.18, 0.18) * dist(a, c));
      const idx = trace(b, a, c, { kind: "lane", width: 3, wander: 0.6, district: dTown }, [add(mid, bulge)]);
      if (idx >= 0) connectors.push(idx);
    }
  }

  // Wall with towers and gates.
  b.wall({
    kind: "stone", pts: wallRing, closed: true, height: 9, thickness: 3, crenellated: true, towers: { spacing: 22, radius: 3, height: 13 }, district: dTown,
    gates: gateInfo.map(g => ({ point: g.point, width: g.width })), spacing: 4, priority: 62
  });

  // Streets are lined with houses: dense in the core, looser outwards.
  const density = K.density;
  const roleAt = (p: V2) => {
    const d = b.districtAt(p);
    const r = d ? (b.districts.find(x => x.id === d.id)?.role ?? "residential") : "outskirts";
    return pickRole(rng, r === "military" ? "residential" : r, d?.kit ?? b.kit.id);
  };
  const placed: number[] = [];
  const inTown = (p: V2) => pointInPolygon(p, wallRing);
  const lane = (idx: number, w: number, closedRing = false) => {
    const el = b.el(idx);
    if (!el || el.type !== "road") return;
    const pts = el.path as V2[];
    const sides: (1 | -1)[] = closedRing ? [rng.chance(0.5) ? 1 : -1, ...(rng.chance(0.75) ? [] : [])] : [1, -1];
    placed.push(...frontage(b, pts, {
      width: w, sides: closedRing ? [outward(pts, Cc), -outward(pts, Cc) as 1 | -1] : sides, closed: closedRing, roleAt,
      scaleAt: p => 0.78 + dist(p, Cc) / Rw * 0.5, gapAt: () => rng.range(0.2, 1.4), fill: p => clamp((1.02 - dist(p, Cc) / Rw * 0.3) * density, 0.2, 0.98),
      skip: p => !inTown(p), maxSlope: 0.7, margin: 2
    }));
  };
  for (const a of armRoads) lane(a.idx, a.width);
  for (const r of ringIdx) lane(r, 5, true);
  for (const c of connectors) lane(c, 3);
  placed.push(...infill(b, {
    bounds: { minX: Cc[0] - Rw, minZ: Cc[1] - Rw, maxX: Cc[0] + Rw, maxZ: Cc[1] + Rw }, inside: p => inTown(p) && dist(p, Cc) > castleR + 6, spacing: 9 / Math.sqrt(density),
    density: p => clamp(1.05 - dist(p, Cc) / Rw * 0.4, 0.3, 1) * density, roleAt, scaleAt: p => 0.8 + dist(p, Cc) / Rw * 0.5, reach: 22, focus: Cc, maxSlope: 0.7
  }));
  ensureAccess(b, placed, 7, 30);

  // Suburbs and farm lanes outside the wall.
  const outer: number[] = [];
  for (const a of armRoads) {
    const el = b.el(a.idx);
    if (!el || el.type !== "road") continue;
    const outerPts = (el.path as V2[]).filter(p => !inTown(p));
    if (outerPts.length < 3) continue;
    outer.push(...frontage(b, outerPts, {
      width: a.width, roleAt: () => pickRole(rng, "outskirts", b.kit.id), scaleAt: () => 1.05, gapAt: () => rng.range(1.5, 7),
      fill: p => clamp(0.85 - (dist(p, Cc) - Rw) / (R - Rw) * 0.8, 0.1, 0.8), skip: p => inTown(p) || dist(p, Cc) > R * 0.86, maxSlope: 0.5, margin: 3
    }));
    if (rng.chance(0.7)) {
      const s = outerPts[Math.floor(outerPts.length * rng.range(0.3, 0.8))]!;
      const dir = norm(sub(s, Cc)), side = rng.sign();
      const e = dryPoint(b, add(s, mul(norm([-dir[1] * side + dir[0] * 0.5, dir[0] * side + dir[1] * 0.5]), rng.range(40, 90))), s);
      if (b.inside(e, 6)) trace(b, s, e, { kind: "lane", width: 3, wander: 0.9, district: dFarm });
    }
  }
  ensureAccess(b, outer, 7, 36);

  const box = { minX: b.center[0] - R, minZ: b.center[1] - R, maxX: b.center[0] + R, maxZ: b.center[1] + R };
  const outsideWall = (p: V2) => !pointInPolygon(p, wallRing) && dist(p, Cc) > Rw + 8;
  farmsteads(b, { count: Math.round(R / 22 * (0.5 + K.farmland)), inside: p => outsideWall(p) && dist(p, Cc) > Rw + 22, bounds: box, district: dFarm, spacing: 36 });
  if (K.farmland > 0.05) {
    farmland(b, {
      inside: p => outsideWall(p) && dist(p, b.center) < R - 3 && valueNoise(input.seed + 3, p[0], p[1], 60) < 0.45 + K.farmland * 0.55,
      bounds: box, spacing: p => 11 + clamp((dist(p, Cc) - Rw) / (R - Rw), 0, 1) * 12, town: Cc, townRadius: R, district: dFarm, maxCount: 900,
      angleHint: p => { const h = b.roads.nearest(p, 40); return h ? Math.atan2(h.tangent[1], h.tangent[0]) * 180 / Math.PI : undefined; }, hedges: 0.45
    });
  }
  windmills(b, { count: R > 170 ? 3 : 2, inside: p => outsideWall(p) && dist(p, Cc) > Rw + 14, bounds: box, district: dFarm, spacing: 60 });
  scatterGroves(b, { bounds: box, inside: p => outsideWall(p) && dist(p, b.center) < R - 3, count: Math.round(R / 5), radius: [5, 15], species, district: dFarm });
  // Pocket parks inside the walls.
  for (let t = 0, made = 0; t < 40 && made < 4; t++) {
    const a = rng.range(0, TAU), r = rng.range(castleR + 14, Rw * 0.85), p = polar(Cc, r, a);
    const poly = blob(p, rng.range(6, 10), rng.range(5, 8), rng, 9);
    if (!inTown(p) || b.occ.hits(poly, 15) > 0 || poly.some(q => T.wet(q[0], q[1]))) continue;
    b.park(poly, rng.chance(0.5) ? "garden" : "grove", ["paths", "benches"], { district: dTown });
    made++;
  }

  addChronicle(b);
  const concept = `${b.name} is a walled castle city: a keep on the crest, ${arms} avenues swirling out through the gates, ring streets, and a market square beside the ${cathedral >= 0 ? "great cathedral" : "church"}. Outside the wall a mosaic of fields, orchards and pastures is dotted with farmsteads and windmills; commoners' cottages cluster along the gate roads.`;
  return b.finish({ concept: composeConcept(b, concept) });
}

export const citadelCity: Archetype = {
  id: ID,
  label: "Citadel city",
  blurb: "A castle on the crest at the heart of a walled town with radial avenues, ring streets, a market plaza and cathedral; fields, farmsteads and windmills ring the walls. 300-500 diameter.",
  knobs: KNOBS,
  suitability(hf, center, radius) {
    const s = terrainSense(hf, center, Math.min(radius, 230));
    return clamp(0.2 + s.flat * 0.55 + Math.min(0.2, Math.max(0, s.crest) * 0.03) + (s.relief < 0.5 ? 0.1 : 0) - s.wet * 1.1 - s.steep * 0.7 + (radius >= 180 ? 0.1 : -0.1), 0.03, 1);
  },
  generate
};
