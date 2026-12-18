import { type V2, add, dist, fromAngle, mul, norm, offsetPath, perp, rotate, sub, lerp2 } from "../geo.js";
import { clamp, valueNoise } from "../noise.js";
import type { Archetype, ArchetypeInput } from "./index.js";
import { Builder, TAU, blob, simplifyPoly } from "./toolkit.js";
import { addChronicle, circlePoly, composeConcept, dryPoint, knobValues, saltOf, speciesOf, stations, terrainSense, trace, tryMonument, type KnobDef } from "./common.js";
import { ensureAccess, frontage, infill, pickRole, scatterGroves } from "./town.js";
import { farmland } from "./farmland.js";
import { yawFacing } from "./roadnet.js";

const ID = "harbor_town";
const KNOBS: KnobDef[] = [
  { name: "piers", min: 2, max: 9, default: 5, about: "Number of timber piers jutting into the water." },
  { name: "streets", min: 2, max: 6, default: 4, about: "Fan streets climbing from the quay." },
  { name: "terraces", min: 1, max: 4, default: 3, about: "Streets running parallel to the shore." },
  { name: "density", min: 0.5, max: 1.5, default: 1, about: "How tightly the town packs behind the quay." },
  { name: "farmland", min: 0, max: 1, default: 0.5, about: "Share of the landward surroundings that is fields." }
];

type Shore = { p: V2; ok: boolean };

/** Walk the shore: for each lateral station, march towards the water and record the first lasting wet column. */
function shoreChain(b: Builder, origin: V2, toward: V2, lat: V2, span: number, reach: number, limit: (p: V2) => boolean): Shore[] {
  const out: Shore[] = [];
  for (let l = -span; l <= span; l += 4) {
    const start = add(origin, mul(lat, l));
    let found: V2 | undefined, last = start;
    if (!b.T.wet(start[0], start[1])) for (let t = 0; t < reach; t += 1.5) {
      const p = add(start, mul(toward, t));
      if (b.T.wet(p[0], p[1]) && b.T.wet(p[0] + toward[0] * 4.5, p[1] + toward[1] * 4.5)) { if (limit(last)) found = last; break; }
      if (!b.T.wet(p[0], p[1])) last = p;
    }
    out.push({ p: found ?? start, ok: !!found });
  }
  for (let pass = 0; pass < 3; pass++) for (let i = 1; i + 1 < out.length; i++) {
    if (out[i]!.ok && out[i - 1]!.ok && out[i + 1]!.ok) out[i]!.p = [(out[i - 1]!.p[0] + out[i]!.p[0] * 2 + out[i + 1]!.p[0]) / 4, (out[i - 1]!.p[1] + out[i]!.p[1] * 2 + out[i + 1]!.p[1]) / 4];
  }
  return out;
}

function runsOf(chain: Shore[], min: number): V2[][] {
  const runs: V2[][] = [];
  let cur: V2[] = [];
  for (const s of chain) {
    if (s.ok && (!cur.length || dist(cur[cur.length - 1]!, s.p) < 13)) cur.push(s.p);
    else { if (cur.length >= min) runs.push(cur); cur = s.ok ? [s.p] : []; }
  }
  if (cur.length >= min) runs.push(cur);
  return runs;
}

const pathLen = (pts: readonly V2[]) => pts.reduce((s, p, i) => s + (i ? dist(pts[i - 1]!, p) : 0), 0);

function generate(input: ArchetypeInput) {
  const b = new Builder(input, ID, saltOf(input));
  const K = knobValues(input.knobs, KNOBS), R = b.radius, rng = b.rng, T = b.T;
  const species = speciesOf(b.kit.id);

  // Where is the water?
  let nearest: V2 | undefined, nd = Infinity, wetCount = 0, sum: V2 = [0, 0];
  for (let x = -R; x <= R; x += 6) for (let z = -R; z <= R; z += 6) {
    const p: V2 = [b.center[0] + x, b.center[1] + z];
    if (Math.hypot(x, z) > R || !T.wet(p[0], p[1])) continue;
    wetCount++; sum = add(sum, p);
    const d = Math.hypot(x, z);
    if (d < nd) { nd = d; nearest = p; }
  }
  const wet = wetCount > 14 && nearest !== undefined;
  const centroid: V2 = wetCount ? mul(sum, 1 / wetCount) : b.center;
  const toWater: V2 = wet ? norm(sub(nd > R * 0.2 || dist(centroid, b.center) < R * 0.1 ? nearest! : centroid, b.center)) : fromAngle(rng.range(0, TAU));
  const wd: V2 = Math.hypot(toWater[0], toWater[1]) < 1e-6 ? [1, 0] : toWater;
  const lat = perp(wd), inland = mul(wd, -1);
  const origin = add(b.center, mul(inland, R * 0.78));

  let chain: Shore[];
  let virtual = false;
  if (wet) chain = shoreChain(b, origin, wd, lat, R * 0.86, R * 1.9, p => dist(p, b.center) < R * 0.9);
  else {
    // No water at all: a straight-ish promenade stands in for the quay.
    virtual = true;
    chain = [];
    for (let l = -R * 0.86; l <= R * 0.86; l += 4) chain.push({ p: add(add(b.center, mul(wd, R * 0.38)), add(mul(lat, l), mul(wd, Math.sin(l / R * 2.6 + rng.range(0, 3)) * R * 0.05))), ok: true });
  }
  const runs = runsOf(chain, 6).sort((p, q) => pathLen(q) - pathLen(p));
  const mainRun = runs[0] && pathLen(runs[0]) > 36 ? runs[0] : undefined;
  if (!mainRun) {
    // Water exists but no usable shore: fall back to a promenade.
    virtual = true;
    chain = [];
    for (let l = -R * 0.86; l <= R * 0.86; l += 4) chain.push({ p: add(b.center, add(mul(lat, l), mul(wd, R * 0.35))), ok: true });
  }
  const raw = (mainRun ?? runsOf(chain, 6)[0]!).filter(p => b.inside(p, 4));
  // Natural shores are ragged: smooth them heavily, then push every point back onto dry land.
  const shore: V2[] = raw.map(p => [p[0], p[1]] as V2);
  for (let pass = 0; pass < (virtual ? 2 : 18); pass++) for (let i = 1; i + 1 < shore.length; i++) shore[i] = [(shore[i - 1]![0] + shore[i]![0] * 2 + shore[i + 1]![0]) / 4, (shore[i - 1]![1] + shore[i]![1] * 2 + shore[i + 1]![1]) / 4];
  const dry = (p: V2): V2 => { let q = p; for (let i = 0; i < 14 && T.wet(q[0], q[1]); i++) q = add(q, mul(inland, 1.5)); return q; };
  for (let i = 0; i < shore.length; i++) shore[i] = dry(shore[i]!);
  const quayInset = virtual ? 0 : 5.5;
  let quay: V2[] = shore.map(p => dry(add(p, mul(inland, quayInset))));
  // The lighthouse takes the more exposed end of the shore; the quay stops short of it.
  const endFirst = (shore[0]![0] - shore[shore.length - 1]![0]) * wd[0] + (shore[0]![1] - shore[shore.length - 1]![1]) * wd[1] > 0;
  const tipEnd = endFirst ? shore[0]! : shore[shore.length - 1]!;
  const lhAt: V2 = add(tipEnd, mul(inland, 12));
  if (!virtual && quay.length > 14) quay = quay.filter(p => dist(p, lhAt) > 22);
  const sideInland = (pts: readonly V2[]): 1 | -1 => { const m = pts.length >> 1, t = norm(sub(pts[Math.min(pts.length - 1, m + 1)]!, pts[Math.max(0, m - 1)]!)); return perp(t)[0] * inland[0] + perp(t)[1] * inland[1] >= 0 ? 1 : -1; };
  const inSide = sideInland(quay);
  const depth = R * 0.62;
  const midQuay = quay[quay.length >> 1]!;
  const townC = add(midQuay, mul(inland, depth * 0.45));

  const bandPoly = (d0: number, d1: number) => simplifyPoly([...offsetPath(quay, inSide * d0), ...offsetPath(quay, inSide * d1).reverse()], 40);
  const harborD = b.district("harbor", b.namer.district("harbor"), bandPoly(-8, depth * 0.3), b.kit.id);
  const marketD = b.district("market", b.namer.district("market"), blob(add(midQuay, mul(inland, depth * 0.3)), R * 0.2, R * 0.14, rng, 12, 0.12, Math.atan2(lat[1], lat[0])), b.kit.id);
  const resD = b.district("residential", b.namer.district("residential"), bandPoly(depth * 0.2, depth * 0.85), b.kit.id);
  const farmD = b.district("farm", b.namer.district("farm"), circlePoly(b.center, R - 0.8, 40), b.kit.id);

  // Quay street, piers and the quayside frontage.
  if (!virtual) tryMonument(b, { kind: "lighthouse", at: lhAt, yaw: yawFacing(inland), size: clamp(R * 0.3, 36, 60), district: harborD, maxSlope: 1.6, maxRange: 12, wetOk: true });
  const quayIdx = b.road({ kind: "street", pts: quay, width: 6, district: harborD, lamps: "regular", spacing: 4, curb: true });
  const quayEl = b.el(quayIdx);
  const quayPts = quayEl && quayEl.type === "road" ? quayEl.path as V2[] : quay;
  const pierN = Math.round(K.piers);
  if (!virtual) {
    for (const st of stations(shore, pierN, rng, 0.3)) {
      const t = st.t, w = rng.range(2.2, 3.4);
      let hit = -1;
      for (let m = 0; m < 24; m += 1.5) { const q = add(st.p, mul(wd, m)); if (T.wet(q[0], q[1])) { hit = m; break; } }
      if (hit < 0) continue;
      const len = hit + rng.range(9, 16) * clamp(R / 160, 0.8, 1.4);
      const root = add(st.p, mul(inland, quayInset - 0.5)), tip = add(st.p, mul(wd, len));
      const midw = add(st.p, mul(wd, hit + (len - hit) * 0.6));
      if (!T.wet(tip[0], tip[1]) || !T.wet(midw[0], midw[1])) continue;
      const n = mul(perp(t), w);
      const head = rng.chance(0.4);
      const poly: V2[] = [add(root, n), add(tip, n), ...(head ? [add(add(tip, n), mul(perp(t), 2)), add(add(tip, mul(wd, 3)), mul(perp(t), 2)), add(add(tip, mul(wd, 3)), mul(perp(t), -2)), add(sub(tip, n), mul(perp(t), -2))] : []), sub(tip, n), sub(root, n)];
      b.plaza(poly, { surface: "dock", features: head && rng.chance(0.5) ? ["lanterns"] : [], district: harborD, priority: 78 });
    }
  }
  const placed: number[] = [];
  const quayRole = (p: V2) => {
    const r = rng.next();
    if (virtual) return r < 0.4 ? "warehouse" : r < 0.65 ? "shop" : r < 0.8 ? "tavern" : "workshop";
    const edge = Math.abs(dist(p, midQuay)) > R * 0.5;
    if (edge) return r < 0.55 ? "boathouse" : r < 0.85 ? "hut" : "workshop";
    return r < 0.3 ? "warehouse" : r < 0.5 ? "boathouse" : r < 0.68 ? "tavern" : r < 0.82 ? "shop" : r < 0.9 ? "inn" : "workshop";
  };
  const mr = clamp(R * 0.075, 8, 15);
  const d0 = depth * 0.2 + 6;
  const marketAt = add(midQuay, mul(inland, d0 + 2));
  // Market square behind the quay at the foot of the main avenue, with a fountain.
    const plazaIdx = b.plaza(blob(marketAt, mr, mr * rng.range(0.7, 0.95), rng, 12, 0.14, Math.atan2(lat[1], lat[0])), { features: ["market", "fountain", "lanterns"], district: marketD, priority: 82 });
  void plazaIdx;

  // Parallel streets and fan streets climbing away from the water.
  const roadsK: { idx: number; pts: V2[]; width: number }[] = [{ idx: quayIdx, pts: quayPts, width: 6 }];
  const terr = Math.round(K.terraces);
  const parallels: number[] = [];
  for (let k = 0; k < terr; k++) {
    const d = depth * (0.2 + 0.26 * k) + 6 + rng.range(-2, 3);
    const pts = offsetPath(quayPts, inSide * d).map((p, i, a) => {
      const nz = (valueNoise(input.seed + 7 + k, p[0], p[1], 30) - 0.5) * 12;
      const sm = a[Math.max(0, i - 1)]!, sn = a[Math.min(a.length - 1, i + 1)]!;
      return add([(sm[0] + p[0] * 2 + sn[0]) / 4, (sm[1] + p[1] * 2 + sn[1]) / 4] as V2, mul(inland, nz));
    });
    const runs: V2[][] = [];
    let cur: V2[] = [];
    for (const p of pts) {
      if (!b.inside(p, 6) || T.wet(p[0], p[1]) || dist(p, marketAt) < mr + 3) { if (cur.length >= 6) runs.push(cur); cur = []; } else cur.push(p);
    }
    if (cur.length >= 6) runs.push(cur);
    for (const run of runs) {
      const idx = b.road({ kind: k === 0 ? "street" : "lane", pts: run, width: k === 0 ? 5 : 3, district: resD, lamps: "sparse", spacing: 4 });
      parallels.push(idx);
      const el = b.el(idx);
      if (el && el.type === "road") roadsK.push({ idx, pts: el.path as V2[], width: k === 0 ? 5 : 3 });
    }
  }
  const fanN = Math.round(K.streets + rng.range(-0.4, 0.9));
  const fanSt = stations(quayPts, fanN, rng, 0.28);
  const fanEnds: V2[] = [];
  fanSt.forEach((st, i) => {
    const lateral = clamp((dist(st.p, midQuay) / (R * 0.8)) * (perp(st.t)[0] * (st.p[0] - midQuay[0]) + perp(st.t)[1] * (st.p[1] - midQuay[1]) >= 0 ? 1 : -1), -1, 1);
    const dirIn = rotate(inland, lateral * 0.5 * (inSide === 1 ? 1 : -1) + rng.range(-0.25, 0.25));
    const end = dryPoint(b, add(st.p, mul(dirIn, depth * rng.range(0.85, 1.25))), st.p);
    const main = i === Math.floor(fanN / 2);
    const idx = trace(b, st.p, b.inside(end, 8) ? end : b.clamp(lerp2(st.p, end, 0.7)), { kind: main ? "avenue" : "street", width: main ? 7 : 5, wander: 0.6, district: resD, lamps: main ? "regular" : "sparse", avoidBuildings: false });
    const el = b.el(idx);
    if (el && el.type === "road") { roadsK.push({ idx, pts: el.path as V2[], width: main ? 7 : 5 }); fanEnds.push(el.path[el.path.length - 1] as V2); }
  });

  // Landmarks: a lighthouse on the headland (or a watchtower on a dry site), church on the rise, guildhall on the market.
  if (virtual) tryMonument(b, { kind: "round_tower", at: add(midQuay, mul(inland, depth * 0.8)), yaw: 0, size: 30, district: resD, maxSlope: 1.4, maxRange: 10 });
  const rise = T.crest(townC, depth * 0.45, 12);
  const near = b.roads.nearest(rise, 40);
  if (near) {
    const at = add(near.point, mul(norm(sub(rise, near.point)), 12));
    b.building({ role: "church", at, yaw: yawFacing(norm(sub(near.point, at))), w: 12, d: 20, height: "tall", wealth: 0.8, district: resD, priority: 90, maxSlope: 1, maxRange: 8 });
  }
  const hallAt = add(marketAt, mul(perp(inland), mr + 11));
  b.building({ role: rng.pick(["guildhall", "townhall"]), at: hallAt, yaw: yawFacing(norm(sub(marketAt, hallAt))), w: 18, d: 14, height: "tall", wealth: 0.85, district: marketD, priority: 88 });

  placed.push(...frontage(b, quayPts, {
    width: 6, sides: [inSide], roleAt: quayRole, scaleAt: p => 1.1 + (dist(p, midQuay) > R * 0.5 ? -0.25 : 0.15), gapAt: p => rng.range(0, 1 + dist(p, midQuay) / R * 4), fill: p => clamp(1.05 - dist(p, midQuay) / R * 0.7, 0.35, 1), margin: 3, maxSlope: 0.8, maxRange: 6
  }));

  // Town houses along the inland streets, graded from rich near the market to poor at the edge.
  const dens = K.density;
  const roleAt = (p: V2) => { const d = dist(p, marketAt) / R; return d < 0.22 ? pickRole(rng, "market", b.kit.id) : d < 0.5 ? pickRole(rng, "residential", b.kit.id) : pickRole(rng, "outskirts", b.kit.id); };
  for (const r of roadsK.slice(1)) {
    placed.push(...frontage(b, r.pts, {
      width: r.width, roleAt, scaleAt: p => 0.85 + dist(p, marketAt) / R * 0.5, gapAt: p => rng.range(0.2, 1 + dist(p, marketAt) / R * 4),
      fill: p => clamp((1.05 - dist(p, marketAt) / R * 0.8) * dens, 0.15, 0.98), maxSlope: 0.8, margin: 3
    }));
  }
  placed.push(...infill(b, {
    bounds: { minX: townC[0] - R * 0.7, minZ: townC[1] - R * 0.7, maxX: townC[0] + R * 0.7, maxZ: townC[1] + R * 0.7 },
    inside: p => dist(p, marketAt) < R * 0.62 && b.inside(p, 8) && (virtual || (p[0] - midQuay[0]) * wd[0] + (p[1] - midQuay[1]) * wd[1] < -6), spacing: 11 / Math.sqrt(dens),
    density: p => clamp((1 - dist(p, marketAt) / (R * 0.65)) * 0.85 * dens, 0.1, 0.85), roleAt, scaleAt: p => 0.9 + dist(p, marketAt) / R * 0.4, reach: 22, focus: marketAt, maxSlope: 0.7
  }));
  ensureAccess(b, placed, 7, 34);

  // A river splitting the site: bridge to a second quarter on the far bank.
  if (!virtual && K.piers > 0) {
    const far = add(b.center, mul(wd, R * 0.85));
    const farChain = shoreChain(b, far, inland, lat, R * 0.6, R * 1.9, p => dist(p, b.center) < R * 0.92).filter(s => s.ok);
    if (farChain.length > 8 && !T.wet(far[0], far[1]) && dist(farChain[farChain.length >> 1]!.p, midQuay) < R * 1.1) {
      const farRun = farChain.map(s => s.p).filter(p => b.inside(p, 6));
      const farQuay = farRun.map(p => add(p, mul(wd, 5)));
      if (farQuay.length > 6) {
        const fi = b.road({ kind: "street", pts: farQuay, width: 5, district: harborD, lamps: "sparse", spacing: 4 });
        const fe = b.el(fi);
        if (fe && fe.type === "road") {
          const s2 = sideInland(farQuay) === 1 ? -1 : 1;
          void s2;
          const mate = farQuay[farQuay.length >> 1]!;
          const fromQ = b.roads.nearest(add(midQuay, mul(lat, rng.range(-12, 12))), 30, fi);
          if (fromQ) trace(b, fromQ.point, mate, { kind: "causeway", width: 6, wander: 0.1, wet: 1, direct: false, lamps: "regular" });
          const farSide = perp(norm(sub(farQuay[Math.min(farQuay.length - 1, (farQuay.length >> 1) + 1)]!, farQuay[Math.max(0, (farQuay.length >> 1) - 1)]!)))[0] * wd[0] + perp(norm(sub(farQuay[Math.min(farQuay.length - 1, (farQuay.length >> 1) + 1)]!, farQuay[Math.max(0, (farQuay.length >> 1) - 1)]!)))[1] * wd[1] >= 0 ? 1 : -1;
          const list = frontage(b, fe.path as V2[], { width: 5, sides: [farSide], roleAt: () => rng.pick(["house", "shop", "warehouse", "boathouse", "tavern"]), gapAt: () => rng.range(0.4, 2), fill: () => 0.8, margin: 3, maxSlope: 0.8, maxRange: 6 });
          ensureAccess(b, list, 7, 30);
        }
      }
    }
  }

  // Gates: one inland, two along the shore, one to the sea.
  const hubRoad = roadsK.find(r => r.width >= 7) ?? roadsK[1];
  const gateOuts: V2[] = [];
  if (hubRoad) {
    const endP = hubRoad.pts[hubRoad.pts.length - 1]!;
    const out = dryPoint(b, add(b.center, mul(norm(sub(endP, b.center)), R * 0.94)), endP);
    if (dist(endP, out) > 6) trace(b, endP, out, { kind: "avenue", width: 6, wander: 0.4, lamps: "sparse" });
    b.gate(out, norm(sub(out, b.center)), "main");
    gateOuts.push(out);
  }
  for (const end of [quayPts[0]!, quayPts[quayPts.length - 1]!]) {
    const out = dryPoint(b, add(b.center, mul(norm(sub(end, b.center)), R * 0.95)), end);
    if (!b.inside(out, 3)) continue;
    if (dist(end, out) > 6 && trace(b, end, out, { kind: "street", width: 5, wander: 0.5, lamps: "sparse" }) < 0) continue;
    b.gate(out, norm(sub(out, b.center)), "side");
  }
  if (!virtual) b.gate(add(midQuay, mul(wd, 3)), wd, "harbor");

  // Fields and groves on the landward side, huts at the outskirts.
  const box = { minX: b.center[0] - R, minZ: b.center[1] - R, maxX: b.center[0] + R, maxZ: b.center[1] + R };
  if (K.farmland > 0.05) farmland(b, {
    inside: p => dist(p, b.center) < R - 3 && b.occ.at(p[0], p[1]) === 0 && dist(p, marketAt) > R * 0.55 && (virtual || (p[0] - midQuay[0]) * wd[0] + (p[1] - midQuay[1]) * wd[1] < -R * 0.12) && valueNoise(input.seed + 5, p[0], p[1], 60) < 0.3 + K.farmland * 0.7,
    bounds: box, spacing: p => clamp(14 + dist(p, marketAt) / R * 12, 14, 28), town: marketAt, townRadius: R, district: farmD, maxCount: 260, maxSlope: 0.7, hedges: 0.4
  });
  scatterGroves(b, { bounds: box, inside: p => dist(p, b.center) < R - 3 && dist(p, marketAt) > R * 0.2, count: Math.round(R / 8), radius: [4, 12], species, district: farmD });

  addChronicle(b);
  return b.finish({
    concept: composeConcept(b, virtual
      ? `${b.name} is a trading town without a coast: a long promenade of warehouses and counting houses stands where a harbour would be, and streets fan out from a fountain market behind it.`
      : `${b.name} turns its face to the water: a curving quay lined with warehouses and boathouses, timber piers reaching into the harbour, and a lighthouse on the headland. Streets fan up the shore from a fountain market, parallel lanes step inland, and farms and orchards fill the land behind.`)
  });
}

export const harborTown: Archetype = {
  id: ID,
  label: "Harbor town",
  blurb: "Town along a coast, lake or river: curving quay, timber piers, warehouses and boathouses, lighthouse on a headland, market behind the quay, fan streets, bridge to a far-bank quarter. Without water it degrades to a promenade trading town. 100-220 radius.",
  knobs: KNOBS,
  suitability(hf, center, radius) {
    const s = terrainSense(hf, center, Math.min(radius, 150));
    const shore = s.wet > 0.04 && s.wet < 0.6 ? 1 : 0;
    return clamp(0.05 + shore * (0.45 + s.flat * 0.4) + (s.rimSwitches > 0 ? 0.1 : 0) - s.steep * 0.7, 0.03, 1);
  },
  generate
};
