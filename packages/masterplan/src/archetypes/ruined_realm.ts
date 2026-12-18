import { type V2, add, angleOf, dist, fromAngle, mul, norm, rotate, sub } from "../geo.js";
import { clamp, valueNoise } from "../noise.js";
import type { Archetype, ArchetypeInput } from "./index.js";
import { Builder, TAU, blob, wobbleRing } from "./toolkit.js";
import { addChronicle, circlePoly, composeConcept, dryPoint, findHeart, knobValues, saltOf, speciesOf, terrainSense, trace, tryMonument, type KnobDef } from "./common.js";
import { ensureAccess, frontage, infill, pickRole, scatterGroves } from "./town.js";
import { yawFacing } from "./roadnet.js";

const ID = "ruined_realm";
const KNOBS: KnobDef[] = [
  { name: "decay", min: 0.3, max: 1, default: 0.7, about: "How far the old city has fallen (1 = foundations and stumps)." },
  { name: "revival", min: 0, max: 1, default: 0.5, about: "Size of the squatter settlement rebuilt in the old centre; below 0.2 a sealed monument stands there instead." },
  { name: "overgrowth", min: 0.2, max: 1, default: 0.7, about: "Share of the ruins swallowed by groves and wild parks." },
  { name: "wall_gaps", min: 0.15, max: 0.6, default: 0.35, about: "Share of the old city wall that has collapsed." }
];

const MYSTERY = ["step_pyramid", "mausoleum", "obelisk_avenue", "henge", "colossus", "observatory"] as const;

function generate(input: ArchetypeInput): ReturnType<Builder["finish"]> {
  const b = new Builder(input, ID, saltOf(input));
  const K = knobValues(input.knobs, KNOBS), R = b.radius, rng = b.rng, T = b.T;
  const heart = findHeart(b, b.center, R * 0.2, 20);
  const g = T.hf.gradient(heart[0], heart[1], 16);
  const axisA = Math.hypot(g[0], g[1]) > 0.04 ? angleOf(g) + rng.range(-0.6, 0.6) : rng.range(0, TAU);
  const species = speciesOf(b.kit.id);
  const revive = K.revival >= 0.2;
  const rm = R * 0.86;

  const ruinD = b.district("ruin", b.namer.district("ruin"), wobbleRing(heart, rm, rng, { amp: 0.14, rot: axisA }), b.kit.id, "Tumbled halls and avenues under moss and roots.");
  const coreRad = revive ? clamp(R * (0.12 + K.revival * 0.1), 14, 44) : clamp(R * 0.18, 18, 34);
  const coreD = b.district(revive ? "core" : "sacred", b.namer.district(revive ? "core" : "sacred"), wobbleRing(heart, coreRad * 1.25, rng, { amp: 0.12 }), b.kit.id);
  const wildD = b.district("outskirts", b.namer.district("outskirts"), circlePoly(b.center, R - 0.8, 40), b.kit.id);

  // The broken city wall: arcs with long gaps, low and without battlements.
  const ring = wobbleRing(heart, rm, rng, { n: 72, amp: 0.1, stretch: 0.15, rot: axisA });
  const n = ring.length, gapShare = K.wall_gaps;
  let i = rng.int(0, n - 1), used = 0;
  const gateAt: V2[] = [];
  while (used < n - 4) {
    const run = Math.min(n - used - 1, rng.int(6, 16)), gap = Math.max(1, Math.round(run * gapShare / (1 - gapShare) * rng.range(0.6, 1.4)));
    const pts: V2[] = [];
    for (let k = 0; k <= run; k++) pts.push(ring[(i + k) % n]!);
    if (pts.length >= 3) {
      b.wall({
        kind: "stone", pts, closed: false, height: Math.round(clamp(3 + (1 - K.decay) * 9 + rng.range(-1, 3), 3, 11)), thickness: 3, crenellated: false, spacing: 4, district: wildD,
        ...(rng.chance(0.6) ? { towers: { spacing: Math.round(rng.range(22, 40)), radius: 3, height: Math.round(clamp(6 + (1 - K.decay) * 6, 4, 12)) } } : {})
      });
    }
    gateAt.push(ring[(i + run + Math.ceil(gap / 2)) % n]!);
    i = (i + run + gap) % n; used += run + gap;
  }

  // Old avenue from the heart to the main gap, a broken ring avenue, radial streets.
  const gates = gateAt.filter(p => b.inside(p, 10)).slice(0, 4);
  const frontages: { idx: number; pts: V2[]; width: number }[] = [];
  const addFrontage = (idx: number, width: number) => { const e = b.el(idx); if (e && e.type === "road") frontages.push({ idx, pts: e.path as V2[], width }); };
  gates.forEach((p, k) => {
    const out = dryPoint(b, add(heart, mul(norm(sub(p, heart)), R * 0.96)), p);
    const via = add(heart, mul(rotate(norm(sub(p, heart)), rng.range(-0.25, 0.25)), dist(heart, p) * 0.5));
    const idx = trace(b, heart, out, { kind: k === 0 ? "avenue" : "street", width: k === 0 ? 7 : 5, wander: 0.5, lamps: "none", avoidBuildings: false }, [via]);
    addFrontage(idx, k === 0 ? 7 : 5);
    b.gate(out, norm(sub(out, heart)), k === 0 ? "main" : "side");
  });
  if (!gates.length) {
    const out = dryPoint(b, add(heart, fromAngle(axisA, R * 0.95)), heart);
    addFrontage(trace(b, heart, out, { kind: "avenue", width: 7, wander: 0.4, lamps: "none", avoidBuildings: false }), 7);
    b.gate(out, norm(sub(out, heart)), "main");
  }
  for (const f of [0.42, 0.7]) {
    const pts = wobbleRing(heart, rm * f, rng, { n: 48, amp: 0.08, rot: axisA });
    const a0 = rng.int(0, pts.length - 1), len = Math.round(pts.length * rng.range(0.45, 0.7));
    const arc = Array.from({ length: len }, (_, k) => pts[(a0 + k) % pts.length]!);
    if (arc.every(p => b.inside(p, 8))) addFrontage(b.road({ kind: "street", pts: arc, width: 4, lamps: "none", district: ruinD }), 4);
  }

  // The heart: a squatter settlement and its well, or a sealed old monument.
  let heartMonument = -1;
  const placed: number[] = [];
  if (!revive) {
    const kinds = rng.chance(0.5) ? MYSTERY : [...MYSTERY].reverse();
    for (const kind of kinds) {
      heartMonument = tryMonument(b, { kind, at: heart, yaw: yawFacing(fromAngle(axisA)), size: clamp(R * 0.3, 24, 56), district: coreD, maxSlope: 1.4, maxRange: 12 });
      if (heartMonument >= 0) break;
    }
  }
  if (revive || heartMonument < 0) {
    b.plaza(blob(heart, coreRad * 0.35, coreRad * 0.3, rng, 9, 0.12), { features: ["well", "benches"], district: coreD });
    const fort = wobbleRing(heart, coreRad * 1.1, rng, { n: 24, amp: 0.1 });
    b.wall({ kind: "palisade", pts: fort, closed: true, height: 4, thickness: 1, crenellated: false, spacing: 3, district: coreD, gates: [{ point: add(heart, mul(fromAngle(axisA + 0.3), coreRad * 1.1)), width: 4 }] });
    placed.push(...infill(b, {
      bounds: { minX: heart[0] - coreRad, minZ: heart[1] - coreRad, maxX: heart[0] + coreRad, maxZ: heart[1] + coreRad },
      inside: p => dist(p, heart) < coreRad * 0.95 && dist(p, heart) > coreRad * 0.42, spacing: 9, density: () => 0.8, roleAt: () => pickRole(rng, "outskirts", b.kit.id),
      scaleAt: () => 0.8, reach: 14, focus: heart, maxSlope: 0.7
    }));
  }

  // Ruins along every old street; some walls still stand to roof height.
  const roleAt = (p: V2) => {
    const r = rng.next();
    if (r < 0.55) return "ruin";
    if (r < 0.7) return "watchtower";
    return pickRole(rng, dist(p, heart) < R * 0.4 ? "core" : "residential", b.kit.id);
  };
  for (const f of frontages) {
    placed.push(...frontage(b, f.pts, {
      width: f.width, sides: [1, -1], roleAt, scaleAt: p => 0.9 + dist(p, heart) / R * 0.5, gapAt: () => rng.range(1, 7),
      fill: p => clamp(0.85 - dist(p, heart) / R * 0.55, 0.15, 0.85) * K.decay * 1.15, maxSlope: 0.7, margin: 2, jitter: 0.5
    }));
  }
  placed.push(...infill(b, {
    bounds: { minX: heart[0] - rm, minZ: heart[1] - rm, maxX: heart[0] + rm, maxZ: heart[1] + rm },
    inside: p => dist(p, heart) < rm * 0.9 && dist(p, heart) > coreRad * 1.35 && b.inside(p, 8), spacing: 12, density: p => clamp((1 - dist(p, heart) / rm) * 0.8, 0.12, 0.7),
    roleAt, scaleAt: () => 1, reach: 22, focus: heart, maxSlope: 0.8
  }));
  ensureAccess(b, placed, 8, 40);
  // Age the buildings: how much of each shell is left grows with distance from the revived core.
  for (const idx of placed) {
    const e = b.el(idx);
    if (!e || e.type !== "building") continue;
    const inCore = dist(e.at as V2, heart) < coreRad * 1.1 && revive;
    const spec = e.spec as { ruin: number; role: string };
    spec.ruin = inCore ? 0 : Math.round(clamp(K.decay * rng.range(0.45, 1) + (spec.role === "ruin" ? 0.15 : 0), 0.25, 1) * 100) / 100;
  }

  // Moss, roots and meadows reclaim what the builders left.
  const box = { minX: b.center[0] - R, minZ: b.center[1] - R, maxX: b.center[0] + R, maxZ: b.center[1] + R };
  const grown = (p: V2) => valueNoise(input.seed + 11, p[0], p[1], 46) < 0.3 + K.overgrowth * 0.5;
  scatterGroves(b, { bounds: box, inside: p => dist(p, b.center) < R - 3 && dist(p, heart) > coreRad * 1.4 && grown(p), count: Math.round(R / 3.5 * (0.5 + K.overgrowth)), radius: [5, 15], species: [...species, "dark_oak"].slice(0, 5) as typeof species, density: [0.25, 0.7], district: wildD });
  for (let k = 0, made = 0; k < 40 && made < Math.round(R / 30); k++) {
    const a = rng.range(0, TAU), r = rng.range(0.25, 0.8) * rm, c: V2 = [heart[0] + Math.cos(a) * r, heart[1] + Math.sin(a) * r];
    if (!b.inside(c, 12) || T.wet(c[0], c[1]) || b.occ.at(c[0], c[1]) !== 0) continue;
    const pond = blob(c, rng.range(4, 9), rng.range(3, 7), rng, 9);
    if (pond.some(p => b.occ.at(p[0], p[1]) !== 0)) continue;
    b.park(pond, rng.chance(0.5) ? "wild" : "cemetery", ["benches"], { district: ruinD }); made++;
  }
  // Abandoned fields gone to meadow, ploughed at the old angles.
  for (let k = 0, made = 0; k < 40 && made < 5; k++) {
    const a = rng.range(0, TAU), r = rng.range(0.9, 1.05) * rm, c: V2 = [heart[0] + Math.cos(a) * r, heart[1] + Math.sin(a) * r];
    if (!b.inside(c, 16) || T.wet(c[0], c[1]) || b.occ.at(c[0], c[1]) !== 0 || T.slope(c[0], c[1]) > 0.5) continue;
    const poly = blob(c, rng.range(14, 24), rng.range(9, 16), rng, 8, 0.1);
    if (poly.some(p => b.occ.at(p[0], p[1]) !== 0 || !b.inside(p, 3))) continue;
    b.field(poly, "meadow", rng.range(-90, 90), { district: wildD }); made++;
  }

  addChronicle(b);
  return b.finish({
    concept: composeConcept(b, `${b.name} was a great city and is now ${revive ? "a haunted shell around a small rebuilt settlement" : "a hushed wilderness of toppled halls around a sealed monument"}. Broken walls, streets that still run straight enough to be followed, and ruins swallowed by oak and moss lie under ${b.namer.adjective()} skies; every ruined hall hides some story.`)
  });
}

export const ruinedRealm: Archetype = {
  id: ID,
  label: "Ruined realm",
  blurb: "A fallen old city: broken curtain wall, tumbled avenues lined with roofless halls, overgrown groves and meadows, with a small rebuilt settlement or a sealed ancient monument at its heart. 100-250 radius.",
  knobs: KNOBS,
  suitability(hf, center, radius) {
    const s = terrainSense(hf, center, Math.min(radius, 160));
    return clamp(0.18 + s.flat * 0.35 + clamp(s.canopy, 0, 0.5) * 0.4 + s.relief / 90 - s.wet * 1.1 - s.steep * 0.7, 0.03, 0.75);
  },
  generate
};
