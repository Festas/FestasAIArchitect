import { type V2, add, angleOf, dist, fromAngle, len, lerp2, mul, norm, perp, rotate, sub } from "../geo.js";
import { clamp, valueNoise } from "../noise.js";
import type { Archetype, ArchetypeInput } from "./index.js";
import { Builder, TAU, blob, wobbleRing } from "./toolkit.js";
import { addChronicle, arcPoints, circlePoly, composeConcept, dryPoint, findHeart, knobValues, saltOf, speciesOf, stations, terrainSense, trace, type KnobDef } from "./common.js";
import { ensureAccess, frontage, infill, pickRole, scatterGroves } from "./town.js";
import { farmland, farmsteads, windmills } from "./farmland.js";
import { yawFacing } from "./roadnet.js";

const ID = "organic_village";
const KNOBS: KnobDef[] = [
  { name: "density", min: 0.5, max: 1.6, default: 1, about: "How tightly the cottages cluster around the green." },
  { name: "hamlets", min: 0, max: 5, default: 3, about: "Number of outlying hamlets." },
  { name: "farmland", min: 0, max: 1, default: 0.8, about: "Share of the surroundings that is fields." },
  { name: "lanes", min: 2, max: 7, default: 4, about: "Side lanes branching from the main street." },
  { name: "meander", min: 0, max: 1, default: 0.55, about: "How much the lanes wander." }
];

/** Which side of a path (as +1 right / -1 left) faces away from `c`. */
export function outward(pts: readonly V2[], c: V2): 1 | -1 {
  const i = Math.floor(pts.length / 2), a = pts[Math.max(0, i - 1)]!, p = pts[i]!, q = pts[Math.min(pts.length - 1, i + 1)]!;
  const t = norm(sub(q, a)), n = perp(t);
  return (p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1] >= 0 ? 1 : -1;
}

function generate(input: ArchetypeInput): ReturnType<Builder["finish"]> {
  const b = new Builder(input, ID, saltOf(input));
  const K = knobValues(input.knobs, KNOBS), R = b.radius, rng = b.rng, T = b.T;
  const heart = findHeart(b, b.center, R * 0.18);
  const g = T.hf.gradient(heart[0], heart[1], 14);
  const axisAngle = len(g) > 0.04 ? angleOf(perp(g)) + rng.range(-0.4, 0.4) : rng.range(0, Math.PI);
  const dir = fromAngle(axisAngle), side = rng.sign(), nrm = mul(perp(dir), side);
  const species = speciesOf(b.kit.id);

  const core = b.district("core", b.namer.district("core"), wobbleRing(heart, R * 0.3, rng, { amp: 0.18, stretch: 0.2, rot: axisAngle }), b.kit.id);
  const res = b.district("residential", b.namer.district("residential"), wobbleRing(heart, R * 0.55, rng, { amp: 0.2, stretch: 0.25, rot: axisAngle }), b.kit.id);
  const farmDist = b.district("farm", b.namer.district("farm"), circlePoly(b.center, R - 0.8, 40), b.kit.id);

  // Green with a ring lane and a well.
  const greenR = clamp(R * 0.09, 8, 15);
  b.park(blob(heart, greenR, greenR * rng.range(0.75, 1), rng, 10, 0.15), "garden", ["paths", "benches", "lanterns"], { district: core });
  b.plaza(circlePoly(heart, 2.6, 10), { features: ["well"], district: core });
  const ringPts = circlePoly(heart, greenR + 3.2, 28).map(p => lerp2(p, heart, valueNoise(b.input.seed, p[0], p[1], 14) * 0.08));
  const ring = b.road({ kind: "lane", pts: ringPts, width: 3, closed: true, spline: true, district: core });

  // Main street: a long, wandering route that kisses the green.
  const reach = R * 0.93;
  const endA = dryPoint(b, add(heart, mul(dir, -reach)), heart), endB = dryPoint(b, add(heart, mul(dir, reach)), heart);
  const pass = add(heart, mul(nrm, greenR + 3.2));
  const mainIdx = trace(b, endA, endB, { kind: "street", width: 5, wander: 0.5 + K.meander, district: core, lamps: "sparse", avoidBuildings: false }, [pass]);
  const main = b.el(mainIdx);
  const mainPts = main && main.type === "road" ? main.path as V2[] : [endA, endB];
  b.gate(endA, norm(sub(endA, heart)), "main");
  b.gate(endB, norm(sub(endB, heart)), "main");

  // Side lanes: some branch out, some loop back to the main street.
  const roadsForFrontage: { idx: number; pts: V2[]; width: number }[] = [{ idx: mainIdx, pts: mainPts, width: 5 }];
  const laneCount = Math.round(K.lanes + rng.range(-0.5, 1.2));
  const st = stations(mainPts, laneCount, rng, 0.3);
  let flip: 1 | -1 = rng.sign();
  const laneEnds: V2[] = [];
  st.forEach((s, i) => {
    flip = (flip === 1 ? -1 : 1);
    const dd = dist(s.p, heart);
    const reachLane = clamp(R * rng.range(0.28, 0.6) * (1 - dd / R * 0.5), 20, R * 0.62);
    const ang = rng.range(0.9, 1.9) * flip;
    const out = rotate(s.t, ang);
    let end = dryPoint(b, add(s.p, mul(out, reachLane)), s.p);
    if (!b.inside(end, 10)) end = b.clamp(lerp2(s.p, end, 0.7));
    const loop = i + 1 < st.length && rng.chance(0.4) && dist(st[i + 1]!.p, s.p) < R * 0.9;
    let idx: number;
    if (loop) {
      const e2 = st[i + 1]!.p, mid = lerp2(s.p, e2, 0.5), bulge = mul(norm(rotate(s.t, Math.PI / 2 * flip)), clamp(dist(s.p, e2) * rng.range(0.4, 0.7), 18, 60));
      idx = trace(b, s.p, e2, { kind: "lane", width: 3, wander: K.meander * 1.2, district: res }, [add(mid, bulge)]);
    } else {
      idx = trace(b, s.p, end, { kind: "lane", width: 3, wander: K.meander * 1.4 + 0.2, district: res });
      laneEnds.push(end);
    }
    const el = b.el(idx);
    if (el && el.type === "road") {
      roadsForFrontage.push({ idx, pts: el.path as V2[], width: 3 });
      if (!loop && rng.chance(0.55)) {
        const sub1 = stations(el.path as V2[], 1, rng, 0.2)[0];
        if (sub1) {
          const e3 = dryPoint(b, add(sub1.p, mul(rotate(sub1.t, rng.sign() * rng.range(1.0, 1.9)), rng.range(18, 36))), sub1.p);
          if (b.inside(e3, 8)) { const i3 = trace(b, sub1.p, e3, { kind: "lane", width: 2, wander: 0.9, district: res }); const e = b.el(i3); if (e && e.type === "road") roadsForFrontage.push({ idx: i3, pts: e.path as V2[], width: 2 }); }
        }
      }
    }
  });

  // Landmarks on the green: chapel across from the street, inn beside it.
  const ringPath = b.el(ring);
  const chapelAt = add(heart, mul(nrm, -(greenR + 3.2 + 10)));
  const chapel = b.building({ role: "chapel", at: chapelAt, yaw: yawFacing(norm(sub(heart, chapelAt))), w: 9, d: 14, height: "tall", wealth: 0.65, district: core, priority: 90 });
  const innAt = add(heart, mul(dir, greenR + 3.2 + 9 + rng.range(-3, 3)));
  b.building({ role: rng.chance(0.5) ? "inn" : "tavern", at: innAt, yaw: yawFacing(norm(sub(heart, innAt))), w: 11, d: 10, height: "tall", district: core, priority: 85 });
  void ringPath; void chapel;
  if (ringPath && ringPath.type === "road") roadsForFrontage.unshift({ idx: ring, pts: ringPath.path as V2[], width: 3 });

  const dens = K.density;
  const roleAt = (p: V2) => { const d = dist(p, heart) / R; return d < 0.22 ? pickRole(rng, "core", b.kit.id) : d < 0.55 ? pickRole(rng, "residential", b.kit.id) : pickRole(rng, "outskirts", b.kit.id); };
  const placed: number[] = [];
  for (const r of roadsForFrontage) {
    const sides: (1 | -1)[] = r.idx === ring ? [outward(r.pts, heart)] : [1, -1];
    placed.push(...frontage(b, r.pts, {
      width: r.width, sides, roleAt, closed: r.idx === ring,
      scaleAt: p => 0.85 + dist(p, heart) / R * 0.45, gapAt: p => rng.range(0.3, 1.2 + dist(p, heart) / R * 4),
      fill: p => clamp((1 - dist(p, heart) / R * 0.75) * dens * 0.95, 0.12, 0.98), maxSlope: 0.6, margin: 2
    }));
  }
  placed.push(...infill(b, {
    bounds: { minX: heart[0] - R * 0.6, minZ: heart[1] - R * 0.6, maxX: heart[0] + R * 0.6, maxZ: heart[1] + R * 0.6 },
    inside: p => dist(p, heart) < R * 0.52 && dist(p, heart) > greenR + 10 && b.inside(p, 8), spacing: 11 / Math.sqrt(dens),
    density: p => clamp((1 - dist(p, heart) / (R * 0.55)) * 0.8 * dens, 0.1, 0.85), roleAt, scaleAt: p => 0.9 + dist(p, heart) / R * 0.5, reach: 24, focus: heart, maxSlope: 0.6
  }));
  ensureAccess(b, placed, 7, 36);

  // Hamlets on the outskirts, each with its own little street.
  const hamlets = Math.round(K.hamlets), baseAng = rng.range(0, TAU);
  for (let h = 0; h < hamlets && b.room(120); h++) {
    const a = baseAng + (h + rng.range(-0.25, 0.25)) * TAU / Math.max(1, hamlets);
    const want = add(heart, fromAngle(a, R * rng.range(0.62, 0.8)));
    const hc = findHeart(b, want, 14, 10);
    if (!b.inside(hc, 22) || T.wet(hc[0], hc[1]) || dist(hc, heart) < R * 0.5) continue;
    const near = b.roads.nearest(hc, R);
    if (!near) continue;
    const hd = b.district("outskirts", `${b.namer.place()} Hamlet`, circlePoly(hc, 24, 14), b.kit.id);
    const hAng = rng.range(0, Math.PI), hdir = fromAngle(hAng);
    const a1 = dryPoint(b, add(hc, mul(hdir, -rng.range(22, 34))), hc), a2 = dryPoint(b, add(hc, mul(hdir, rng.range(22, 34))), hc);
    const hi = trace(b, a1, a2, { kind: "lane", width: 3, wander: 0.8, district: hd }, [add(hc, mul(perp(hdir), rng.range(-5, 5)))]);
    const link = trace(b, near.point, lerp2(a1, a2, 0.5), { kind: "lane", width: 3, wander: 0.8, district: hd });
    const e = b.el(hi);
    void link;
    if (e && e.type === "road") {
      const list = frontage(b, e.path as V2[], {
        width: 3, roleAt: () => pickRole(rng, "outskirts", b.kit.id), fill: () => 0.8, gapAt: () => rng.range(2, 7), scaleAt: () => 1.05, maxSlope: 0.5, margin: 2
      });
      ensureAccess(b, list, 7, 30);
    }
    const green = b.park(blob(lerp2(a1, a2, 0.5), 5, 4, rng, 8), "wild", ["benches"], { district: hd });
    void green;
  }

  // Farmland, farmsteads, mills, groves.
  const inFarm = (p: V2) => dist(p, b.center) < R - 3 && dist(p, heart) > R * 0.24 && b.occ.at(p[0], p[1]) === 0 && valueNoise(input.seed + 3, p[0], p[1], 70) < 0.35 + K.farmland * 0.65;
  const box = { minX: b.center[0] - R, minZ: b.center[1] - R, maxX: b.center[0] + R, maxZ: b.center[1] + R };
  farmsteads(b, { count: Math.round(R / 20 * (0.5 + K.farmland)), inside: p => dist(p, heart) > R * 0.45 && dist(p, b.center) < R - 10, bounds: box, district: farmDist, spacing: 38 });
  if (K.farmland > 0.05) {
    farmland(b, {
      inside: inFarm, bounds: box, spacing: p => lerp(12, 26, dist(p, heart) / R), town: heart, townRadius: R, district: farmDist, maxCount: 520,
      angleHint: p => { const h = b.roads.nearest(p, 50); return h ? Math.atan2(h.tangent[1], h.tangent[0]) * 180 / Math.PI : undefined; }, hedges: 0.4
    });
  }
  windmills(b, { count: R > 110 ? 2 : 1, inside: p => dist(p, heart) > R * 0.35 && dist(p, b.center) < R - 10, bounds: box, district: farmDist });
  scatterGroves(b, { bounds: box, inside: p => dist(p, b.center) < R - 3 && dist(p, heart) > R * 0.2, count: Math.round(R / 7), radius: [5, 14], species, district: farmDist });

  // A trail out of the village at the second side for variety.
  const spur = laneEnds.length ? laneEnds[rng.int(0, laneEnds.length - 1)]! : undefined;
  if (spur) {
    const out = dryPoint(b, add(b.center, mul(norm(sub(spur, b.center)), R * 0.94)), spur);
    if (trace(b, spur, out, { kind: "trail", width: 2, wander: 0.9 }) >= 0) b.gate(out, norm(sub(out, b.center)), "side");
  }

  addChronicle(b);
  return b.finish({
    concept: composeConcept(b, `${b.name} is a ${rng.pick(["quiet", "snug", "sprawling", "windswept", "sleepy"])} village that grew around its green, a chapel and a well, with lanes that follow the lie of the land. Farmsteads, hamlets and patchwork fields spread out under ${b.namer.adjective()} skies, and the cottages face whichever lane reached them first. Nothing here is straight, and nothing is hurried.`)
  });
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * clamp(t, 0, 1);

export const organicVillage: Archetype = {
  id: ID,
  label: "Organic village",
  blurb: "Meandering lanes around a green with chapel and well, scattered farmsteads, hamlets, patchwork fields and groves. No walls; 80-200 radius.",
  knobs: KNOBS,
  suitability(hf, center, radius) {
    const s = terrainSense(hf, center, Math.min(radius, 140));
    return clamp(0.2 + s.flat * 0.7 + (s.slope < 0.35 ? 0.15 : 0) - s.wet * 1.2 - s.steep * 0.8 - (radius > 220 ? 0.2 : 0), 0.03, 1);
  },
  generate
};
