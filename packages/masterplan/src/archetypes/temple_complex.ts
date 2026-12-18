import { type V2, add, convexHull, dist, fromAngle, len, lerp2, mul, norm, perp, pointInPolygon, sub } from "../geo.js";
import { clamp, valueNoise } from "../noise.js";
import type { Archetype, ArchetypeInput } from "./index.js";
import { Builder, OCC, TAU, blob } from "./toolkit.js";
import { addChronicle, circlePoly, companionKit, composeConcept, dryPoint, findHeart, knobValues, saltOf, speciesOf, terrainSense, trace, tryMonument, type KnobDef } from "./common.js";
import { ensureAccess, frontage, infill, pickRole, scatterGroves } from "./town.js";
import { farmland } from "./farmland.js";
import { yawFacing } from "./roadnet.js";

const ID = "temple_complex";
const KNOBS: KnobDef[] = [
  { name: "main", min: 0, max: 4, default: 0, about: "Sanctuary type: 0 by kit, 1 ziggurat, 2 step pyramid, 3 pagoda, 4 temple hall." },
  { name: "axis_deg", min: -1, max: 359, default: -1, about: "Compass bearing the processional way runs towards (north = 0); -1 picks it from the terrain." },
  { name: "approach_curve", min: 0, max: 1, default: 0.55, about: "How strongly the pilgrim road bends before the gate pylons." },
  { name: "halls", min: 0, max: 4, default: 2, about: "Secondary temple halls, mausolea and towers inside the precinct." },
  { name: "pilgrim_town", min: 0, max: 1, default: 0.8, about: "Size of the pilgrim town outside the wall." },
  { name: "gardens", min: 0, max: 1, default: 0.7, about: "Sacred gardens, pools and groves inside the wall." },
  { name: "ring_wall", min: 0, max: 1, default: 1, about: "Outer precinct wall (values below 0.4 leave it out)." }
];

interface Theme { main: string[]; approach: string[]; sides: string[]; court: string[]; corner: string[] }
const THEMES: Record<string, Theme> = {
  stepped: { main: ["ziggurat", "step_pyramid"], approach: ["obelisk_avenue"], sides: ["temple_hall", "mausoleum"], court: ["fountain_court", "colonnade"], corner: ["observatory", "round_tower"] },
  pagoda: { main: ["pagoda", "temple_hall"], approach: ["torii_avenue"], sides: ["temple_hall", "pagoda"], court: ["fountain_court"], corner: ["round_tower", "observatory"] },
  classical: { main: ["temple_hall", "mausoleum"], approach: ["colonnade", "obelisk_avenue"], sides: ["temple_hall", "mausoleum"], court: ["fountain_court", "colonnade"], corner: ["observatory", "round_tower"] },
  cathedral: { main: ["cathedral", "temple_hall"], approach: ["colonnade"], sides: ["temple_hall", "round_tower"], court: ["fountain_court"], corner: ["round_tower", "observatory"] }
};
const THEME_OF: Record<string, string> = {
  sunlit_sandstone: "stepped", terracotta_mesa: "stepped", jungle_ruin: "stepped", deep_dwarven: "stepped", dark_fortress: "stepped",
  sakura_shrine: "pagoda", bamboo_grove: "pagoda",
  royal_marble: "classical", pale_elven: "classical", prismarine_deep: "classical", steam_copper: "classical",
  gothic_stone: "cathedral", timber_town: "cathedral", nordic: "cathedral", harbor_brick: "cathedral"
};

function generate(input: ArchetypeInput) {
  const b = new Builder(input, ID, saltOf(input));
  const K = knobValues(input.knobs, KNOBS), R = b.radius, rng = b.rng, T = b.T;
  const themeId = K.main >= 3 && K.main < 4 ? "pagoda" : THEME_OF[b.kit.id] ?? "stepped";
  const theme = THEMES[themeId]!;
  let axisAng: number;
  const g0 = T.hf.gradient(b.center[0], b.center[1], Math.max(12, R * 0.3));
  if (K.axis_deg >= 0) axisAng = (K.axis_deg - 90) * Math.PI / 180;
  else if (len(g0) > 0.025) axisAng = Math.atan2(g0[1], g0[0]) + rng.range(-0.3, 0.3);
  else axisAng = rng.range(0, TAU);
  const ax = fromAngle(axisAng), nx = perp(ax);
  const heart = findHeart(b, add(b.center, mul(ax, R * 0.11)), R * 0.08, 22);
  const P = (u: number, v: number): V2 => add(add(heart, mul(ax, u)), mul(nx, v));
  const faceIn = (at: V2, to: V2) => yawFacing(norm(sub(to, at)));
  const outYaw = yawFacing(mul(ax, -1));

  const Rw = R * 0.57, hv = R * 0.45;
  const walled = K.ring_wall >= 0.4;
  const precinct = (u: number, v: number, g = 1) => Math.pow(Math.abs(u / (Rw * g)), 3) + Math.pow(Math.abs(v / (hv * g)), 3) <= 1;
  const inPrecinct = (p: V2, g = 1) => { const d = sub(p, heart); return precinct(d[0] * ax[0] + d[1] * ax[1], d[0] * nx[0] + d[1] * nx[1], g); };
  const wallPts = Array.from({ length: 72 }, (_, i) => {
    const a = i * TAU / 72, c = Math.cos(a), s = Math.sin(a), k = Math.pow(Math.pow(Math.abs(c), 3) + Math.pow(Math.abs(s), 3), -1 / 3);
    const wob = 1 + 0.03 * Math.sin(3 * a + axisAng * 2) + 0.02 * Math.sin(5 * a);
    return P(c * k * Rw * wob, s * k * hv * wob);
  });

  // Districts: inner ones first (kitAt takes the first hit).
  const sanctum = b.district("sacred", b.namer.district("sacred"), wallPts.map(p => lerp2(p, heart, 0.04)), b.kit.id);
  const pilgrimKit = companionKit(b.kit.id, rng);
  const pilgrimPoly = (() => {
    const pts: V2[] = [];
    for (let u = -Rw * 0.3; u > -R * 1.1; u -= 12) for (let v = -R * 0.72; v <= R * 0.72; v += 12) { const q = P(u, v); if (dist(q, b.center) < R * 0.96 && (u < -Rw - 10 || Math.abs(v) > hv * 1.04)) pts.push(q); }
    return convexHull(pts).map(p => b.clamp(p));
  })();
  const pilgrim = b.district("market", b.namer.district("market"), pilgrimPoly, pilgrimKit);
  const outer = b.district("farm", b.namer.district("farm"), circlePoly(b.center, R - 0.8, 40), b.kit.id);

  // Main sanctuary at the head of the axis.
  const mainKinds = K.main >= 1 && K.main < 5 ? [["ziggurat", "step_pyramid", "pagoda", "temple_hall"][Math.floor(K.main) - 1]!] : theme.main;
  const mainKind = rng.pick(mainKinds);
  const mainSize = clamp(R * rng.range(0.4, 0.48), 56, 130);
  let main = -1;
  for (let t = 0; t < 12 && main < 0; t++) {
    const size = mainSize * (1 - t * 0.05);
    main = tryMonument(b, { kind: mainKind, at: P(Rw * 0.8 - size / 2, (t % 3 - 1) * 4), yaw: outYaw, size, district: sanctum, maxSlope: 1.3, maxRange: 20, priority: 92 });
  }
  const extentU = (i: number): [number, number] | undefined => {
    const e = b.el(i);
    if (!e || e.type !== "monument") return undefined;
    const us = (e.poly as V2[]).map(q => (q[0] - heart[0]) * ax[0] + (q[1] - heart[1]) * ax[1]);
    return [Math.min(...us), Math.max(...us)];
  };
  const mainFront = extentU(main)?.[0] ?? -Rw * 0.1;

  // Approach monument just inside the gate.
  const apKind = rng.pick(theme.approach);
  const apSize = clamp(R * rng.range(0.34, 0.44), 56, 112);
  let approach = -1, apEnd = -Rw + 8;
  for (let t = 0; t < 8 && approach < 0; t++) {
    const size = apSize * (1 - t * 0.07);
    approach = tryMonument(b, { kind: apKind, at: P(-Rw + size / 2 + 3, 0), yaw: outYaw, size, district: sanctum, maxSlope: 1.3, maxRange: 16, priority: 88, allowOver: OCC.ROAD });
    if (approach >= 0) apEnd = extentU(approach)?.[1] ?? -Rw + size + 3;
  }

  // Forecourt between approach and sanctuary: a court monument, flanking colonnades, or an open plaza.
  const gap = mainFront - apEnd;
  let court = -1;
  if (gap > 40) {
    const kind = rng.pick(theme.court);
    if (kind === "colonnade") {
      for (const side of [-1, 1]) tryMonument(b, { kind, at: P((apEnd + mainFront) / 2, side * clamp(gap * 0.42, 22, 36)), yaw: yawFacing(mul(nx, side)), size: clamp(gap * 0.85, 30, 80), district: sanctum, maxSlope: 1.1, allowOver: OCC.ROAD, priority: 86 });
    } else {
      court = tryMonument(b, { kind, at: P((apEnd + mainFront) / 2, 0), yaw: outYaw, size: clamp(Math.min(gap - 8, R * 0.26), 30, 72), district: sanctum, maxSlope: 1.1, allowOver: OCC.ROAD, priority: 86 });
    }
  }
  const forecourt = [P(apEnd + 2, -clamp(gap * 0.28, 12, 24)), P(apEnd + 2, clamp(gap * 0.28, 12, 24)), P(mainFront - 4, clamp(gap * 0.28, 12, 24)), P(mainFront - 4, -clamp(gap * 0.28, 12, 24))];
  if (gap > 14 && court < 0) b.plaza(forecourt, { surface: "court", features: ["lanterns"], district: sanctum, priority: 70 });

  // Secondary halls beside the forecourt.
  const halls = Math.round(K.halls);
  const sideKinds = theme.sides, cornerKinds = theme.corner;
  const hallSpots: { u: number; v: number; kind: string; size: number }[] = [
    { u: apEnd + gap * 0.3, v: -hv * 0.7, kind: sideKinds[0]!, size: R * 0.19 }, { u: apEnd + gap * 0.3, v: hv * 0.7, kind: sideKinds[1 % sideKinds.length]!, size: R * 0.19 },
    { u: -Rw * 0.2, v: -hv * 0.42, kind: cornerKinds[0]!, size: R * 0.12 }, { u: -Rw * 0.2, v: hv * 0.42, kind: cornerKinds[1 % cornerKinds.length]!, size: R * 0.12 }
  ];
  const hallIdx: number[] = [];
  hallSpots.slice(0, halls).forEach(h => {
    for (let t = 0; t < 8; t++) {
      const size = clamp(h.size * (1 - t * 0.08), 24, 70), at = P(h.u + (t % 3 - 1) * 6, h.v * (1 - (t > 3 ? 0.12 : 0)));
      const i = tryMonument(b, { kind: h.kind, at, yaw: faceIn(at, P(h.u, 0)), size, district: sanctum, maxSlope: 1.1, maxRange: 14, priority: 84 });
      if (i >= 0) { hallIdx.push(i); return; }
    }
  });

  // Sacred ways: the processional road from the outer approach through the gate and the courts to the sanctuary.
  const curve = K.approach_curve * R * 0.16 * rng.sign();
  const startOut = P(-R * 0.95, curve * 0.2);
  const gateAt = P(-Rw - 3, 0);
  const approachPts = [startOut, P(-R * 0.86, curve), P(-R * 0.76, curve * 0.1), P(-R * 0.68, -curve * 0.9), P(-Rw - 14, -curve * 0.25), gateAt];
  const proc = b.road({ kind: "processional", pts: approachPts.map(p => dryPoint(b, p, heart)), width: 11, lamps: "regular", curb: true, district: pilgrim, spacing: 4 });
  b.road({ kind: "processional", pts: [gateAt, P(mainFront + 3, 0)], width: 11, spline: false, lamps: "regular", curb: true, district: sanctum });
  b.gate(startOut, mul(ax, -1), "main");

  // Terraces: the sanctuary platform and a lower forecourt platform follow the ground along the axis.
  const medianGround = (u0: number, u1: number) => {
    const hs: number[] = [];
    for (let u = u0; u <= u1; u += 6) for (const v of [-hv * 0.3, 0, hv * 0.3]) { const p = P(u, v); hs.push(T.ground(p[0], p[1])); }
    hs.sort((a, c) => a - c);
    return hs[hs.length >> 1]!;
  };
  const platform = (u0: number, u1: number, v: number, lift: number, blend: number) => {
    const poly = [P(u0, -v), P(u0, v), P(u1, v), P(u1, -v)];
    b.terrace(poly, Math.round(medianGround(u0, u1)) + lift, { blend, district: sanctum, priority: 24 });
  };
  platform(mainFront - 6, Rw * 0.95, hv * 0.62, 2, 12);
  platform(apEnd - 4, mainFront - 6, hv * 0.8, 1, 10);
  platform(-Rw * 0.98, apEnd - 4, hv * 0.9, 0, 8);

  // Ring road inside the wall connecting the halls and the rear, plus lanes to the side gates.
  const ringPts = Array.from({ length: 40 }, (_, i) => {
    const a = i * TAU / 40, c = Math.cos(a), s = Math.sin(a), k = Math.pow(Math.pow(Math.abs(c), 3) + Math.pow(Math.abs(s), 3), -1 / 3);
    let q = P(c * k * Rw * 0.9, s * k * hv * 0.86);
    for (let t = 0; t < 8 && (b.occ.at(q[0], q[1]) & (OCC.SOLID | OCC.BUILDING)) !== 0; t++) q = lerp2(q, heart, -0.03);
    return q;
  });
  b.road({ kind: "ring", pts: ringPts, width: 6, closed: true, lamps: "sparse", district: sanctum });
  const sideGates: V2[] = [];
  for (const side of [-1, 1]) {
    const g = P(Rw * 0.05, side * hv * 0.995);
    sideGates.push(g);
    trace(b, P(Rw * 0.05, side * hv * 0.85), P(Rw * 0.1, 0), { kind: "street", width: 6, wander: 0.4, district: sanctum, direct: true, avoidBuildings: false });
  }
  if (walled) {
    b.wall({
      kind: "stone", pts: wallPts, closed: true, height: 8, thickness: 3, crenellated: true, towers: { spacing: 28, radius: 3, height: 12 },
      gates: [{ point: P(-Rw, 0), width: 13 }, ...sideGates.map(g => ({ point: g, width: 7 })), { point: P(Rw, 0), width: 5 }], district: sanctum
    });
    for (const g of sideGates) b.gate(add(g, mul(norm(sub(g, heart)), 1)), norm(sub(g, heart)), "side");
  }

  // Gardens, pools and sacred groves between the monuments and the wall.
  const species = speciesOf(b.kit.id);
  const gardens = Math.round(2 + K.gardens * 6);
  const free = (p: V2, m = 0) => b.occ.at(p[0], p[1]) === 0 && inPrecinct(p, 0.92) && !T.wet(p[0], p[1]) && m >= 0;
  let made = 0;
  for (let t = 0; t < 400 && made < gardens && b.room(120); t++) {
    const p = P(rng.range(-Rw * 0.8, Rw * 0.85), rng.range(-hv * 0.85, hv * 0.85));
    if (!free(p)) continue;
    const r = rng.range(9, 20) * (0.7 + K.gardens * 0.5);
    const poly = blob(p, r, r * rng.range(0.55, 0.9), rng, 10, 0.14);
    if (poly.some(q => !free(q)) || b.occ.hits(poly, OCC.BUILDING | OCC.SOLID | OCC.WALL | OCC.ROAD | OCC.SOFT) > 0) continue;
    b.park(poly, rng.chance(0.6) ? "garden" : "formal", rng.chance(0.5) ? ["pond_bed", "paths", "lanterns"] : ["paths", "flowerbeds", "benches"], { district: sanctum });
    made++;
  }
  scatterGroves(b, { bounds: { minX: heart[0] - Rw, minZ: heart[1] - Rw, maxX: heart[0] + Rw, maxZ: heart[1] + Rw }, inside: p => inPrecinct(p, 0.94), count: Math.round(4 + K.gardens * 8), radius: [6, 13], species, density: [0.3, 0.65], district: sanctum });

  // Monastery: cells and a cloister lane at the rear corners.
  const monk = b.district("residential", b.namer.district("residential"), [P(Rw * 0.3, -hv * 0.95), P(Rw * 0.98, -hv * 0.6), P(Rw * 0.98, hv * 0.6), P(Rw * 0.3, hv * 0.95)], companionKit(b.kit.id, rng));
  const rear = b.road({ kind: "lane", pts: [P(Rw * 0.4, -hv * 0.8), P(Rw * 0.62, -hv * 0.4), P(Rw * 0.7, 0), P(Rw * 0.62, hv * 0.4), P(Rw * 0.4, hv * 0.8)], width: 4, district: monk, lamps: "sparse" });
  const rearEl = b.el(rear);
  const monkBuildings: number[] = [];
  if (rearEl && rearEl.type === "road") {
    monkBuildings.push(...frontage(b, rearEl.path as V2[], {
      width: 4, roleAt: () => pickRole(rng, "sacred", b.kit.id), fill: () => 0.75, gapAt: () => rng.range(1, 4), scaleAt: () => 1, maxSlope: 0.6, margin: 3
    }));
    ensureAccess(b, monkBuildings, 7, 30);
  }

  // Priests' houses, hostels and small shrines scattered between the gardens.
  infill(b, {
    bounds: { minX: heart[0] - Rw, minZ: heart[1] - Rw, maxX: heart[0] + Rw, maxZ: heart[1] + Rw }, inside: p => inPrecinct(p, 0.9) && b.inside(p, 8), spacing: 15,
    density: () => 0.4, roleAt: () => pickRole(rng, "sacred", b.kit.id), scaleAt: () => 1, reach: 30, focus: heart, maxSlope: 0.5, maxCount: 36
  });

  // Pilgrim town outside the entrance: a crossing market street, arcs and lanes.
  const town = clamp(K.pilgrim_town, 0, 1);
  const inTown = (p: V2) => { const d = sub(p, heart), u = d[0] * ax[0] + d[1] * ax[1], v = d[0] * nx[0] + d[1] * nx[1]; return u < -Rw * 0.3 && Math.abs(v) < R * 0.72 && dist(p, b.center) < R * 0.96 && !inPrecinct(p, 1.1) && (u < -Rw - 10 || Math.abs(v) > hv * 1.04); };
  const townIdx: number[] = [];
  if (town > 0.05) {
    const crossU = -Rw - (R - Rw) * 0.3;
    const mid = dryPoint(b, P(crossU, 0), heart);
    const pw = clamp(R * 0.05, 10, 16);
    b.plaza(blob(mid, pw * 1.5, pw, rng, 12, 0.08, axisAng), { features: ["well", "market", "lanterns"], district: pilgrim });
    const arcs: number[] = [];
    const reachV = R * 0.5;
    const market = trace(b, dryPoint(b, P(crossU + R * 0.05, -reachV), mid), dryPoint(b, P(crossU - R * 0.05, reachV), mid), { kind: "street", width: 7, wander: 0.6, district: pilgrim, lamps: "sparse", avoidBuildings: false }, [mid]);
    if (market >= 0) arcs.push(market);
    for (const side of [-1, 1]) {
      const join = b.roads.nearest(P(-Rw - 24, side * 6), 30);
      const from = dryPoint(b, P(crossU + R * 0.03, side * R * 0.44), mid);
      const idx = join ? trace(b, from, join.point, { kind: "street", width: 6, wander: 0.5, district: pilgrim, lamps: "sparse", avoidBuildings: false }, [P(crossU + (-Rw - crossU) * 0.55, side * R * 0.3)]) : -1;
      if (idx >= 0) arcs.push(idx);
      const idx2 = trace(b, mid, dryPoint(b, P(crossU - R * 0.2, side * R * 0.38), mid), { kind: "street", width: 5, wander: 0.7, district: pilgrim }, [P(crossU - R * 0.12, side * R * 0.06)]);
      if (idx2 >= 0) arcs.push(idx2);
      const exit = dryPoint(b, P(crossU - R * 0.04, side * R * 0.5), mid);
      b.gate(exit, norm(sub(exit, b.center)), "side");
    }
    const ringPts: V2[] = [];
    for (let i = 0; i <= 28; i++) {
      const a = Math.PI * 0.5 + i * Math.PI / 28, c = Math.cos(a), sn = Math.sin(a), k = Math.pow(Math.pow(Math.abs(c), 3) + Math.pow(Math.abs(sn), 3), -1 / 3);
      let q = P(c * k * Rw * 1.17, sn * k * hv * 1.17);
      for (let t = 0; t < 12 && dist(q, b.center) > R * 0.9; t++) q = lerp2(q, b.center, 0.04);
      ringPts.push(dryPoint(b, q, b.center));
    }
    const outerRing = trace(b, ringPts[0]!, ringPts[ringPts.length - 1]!, { kind: "street", width: 6, district: pilgrim, lamps: "sparse", direct: true, avoidBuildings: false }, ringPts.slice(1, -1));
    if (outerRing >= 0) arcs.push(outerRing);
    const procEl = b.el(proc);
    const lines: { pts: V2[]; width: number }[] = [];
    if (procEl && procEl.type === "road") lines.push({ pts: procEl.path as V2[], width: 11 });
    for (const i of arcs) { const e = b.el(i); if (e && e.type === "road") lines.push({ pts: e.path as V2[], width: e.width }); }
    const roleAt = (p: V2) => { const d = dist(p, mid) / (R * 0.4); return d < 0.5 ? pickRole(rng, "market", b.kit.id) : pickRole(rng, d < 1 ? "residential" : "outskirts", b.kit.id); };
    for (const l of lines) {
      townIdx.push(...frontage(b, l.pts, {
        width: l.width, roleAt, fill: p => inTown(p) ? clamp(town * 0.95, 0.2, 0.95) : 0, gapAt: () => rng.range(0.3, 2.5),
        scaleAt: p => 0.85 + dist(p, mid) / R * 0.5, maxSlope: 0.55, margin: 3
      }));
    }
    townIdx.push(...infill(b, {
      bounds: { minX: b.center[0] - R, minZ: b.center[1] - R, maxX: b.center[0] + R, maxZ: b.center[1] + R }, inside: p => inTown(p) && b.inside(p, 8), spacing: 11.5 / Math.sqrt(0.6 + town),
      density: p => clamp((1.1 - dist(p, mid) / (R * 0.5)) * town, 0.08, 0.8), roleAt, scaleAt: () => 1, reach: 26, focus: mid, maxSlope: 0.55
    }));
    ensureAccess(b, townIdx, 7, 36);
    // A small shrine and a hostel beside the plaza.
    for (const role of ["shrine", "inn"]) {
      const a = rng.range(0, TAU), at = add(mid, fromAngle(a, pw * 1.9 + 8));
      b.building({ role, at, yaw: yawFacing(norm(sub(mid, at))), w: 9, d: 9, height: "mid", wealth: 0.7, district: pilgrim, priority: 85 });
    }
  }

  // Outer fields, orchards and groves feeding the temple.
  const outside = (p: V2) => !inPrecinct(p, 1.12) && !inTown(p) && b.occ.at(p[0], p[1]) === 0 && dist(p, b.center) < R - 4 && valueNoise(input.seed + 9, p[0], p[1], 80) < 0.7;
  const box = { minX: b.center[0] - R, minZ: b.center[1] - R, maxX: b.center[0] + R, maxZ: b.center[1] + R };
  farmland(b, {
    inside: outside, bounds: box, spacing: p => clamp(14 + dist(p, heart) / R * 12, 14, 28), town: heart, townRadius: R, district: outer, maxCount: 260, hedges: 0.35,
    angleHint: p => { const h = b.roads.nearest(p, 40); return h ? Math.atan2(h.tangent[1], h.tangent[0]) * 180 / Math.PI : undefined; }
  });
  scatterGroves(b, { bounds: box, inside: p => !inPrecinct(p, 1.05) && !inTown(p) && dist(p, b.center) < R - 6, count: Math.round(R / 8), radius: [6, 16], species, district: outer });

  // Back gate trail.
  const rearEnd = dryPoint(b, P(Rw * 1.25, 0), heart);
  if (b.inside(rearEnd, 8) && dist(rearEnd, heart) > Rw * 1.1) {
    const trailEnd = dryPoint(b, add(b.center, mul(norm(sub(rearEnd, b.center)), R * 0.93)), heart);
    const wallHit = b.roads.nearest(P(Rw * 0.95, 0), 40);
    if (wallHit && trace(b, wallHit.point, trailEnd, { kind: "trail", width: 3, wander: 0.8 }) >= 0) b.gate(trailEnd, norm(sub(trailEnd, heart)), "side");
  }

  const mk = (e: ReturnType<Builder["el"]>) => (e && e.type === "monument" ? e.kind : "");
  const kinds = [...new Set([main, approach, court, ...hallIdx].map(i => mk(b.el(i))).filter(Boolean))];
  addChronicle(b, { monument: kinds[0] ?? "sanctuary" });
  return b.finish({
    concept: composeConcept(b, `${b.name} is a sacred precinct laid out on a single processional axis: pilgrims climb from the market town through the gate pylons${approach >= 0 ? ` and a ${apKind.replace(/_/g, " ")}` : ""}, cross a forecourt and reach the ${mainKind.replace(/_/g, " ")} on its raised platform. Halls, ${kinds.length > 2 ? "towers, " : ""}pools and sacred groves fill the walled precinct while a monastery sits behind and fields feed the whole.`)
  });
}

export const templeComplex: Archetype = {
  id: ID,
  label: "Temple complex",
  blurb: "A 300-500 block sacred megaproject: processional avenue through gate pylons, platforms, a ziggurat, pyramid, pagoda or hall as sanctuary, colonnades, halls, gardens, monastery, pilgrim town and fields inside an outer wall.",
  knobs: KNOBS,
  suitability(hf, center, radius) {
    const s = terrainSense(hf, center, radius * 0.7);
    return clamp(0.15 + s.flat * 0.85 - s.wet * 1.4 - s.steep * 0.9 - (radius < 150 ? 0.25 : 0) + (radius >= 200 ? 0.05 : 0), 0.03, 1);
  },
  generate
};
