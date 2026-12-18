import type { V2 } from "../geo.js";
import { hash } from "../rng.js";
import { carveOpening, windowSlit } from "./parts.js";
import { capsule, rect, type Shape } from "./shapes.js";
import type { Site } from "./site.js";

export interface BaileyCfg {
  seed: number;
  /** Corner points of the curtain wall (local frame). */
  pts: readonly V2[];
  /** Inner area of the bailey. */
  area: Shape;
  /** Wall thickness. */
  thick: number;
  count: number;
  well: boolean;
  stables: boolean;
  /** Gate midpoint and the point in front of the keep door the yard path leads to. */
  gate: V2;
  door: V2;
  /** Keep centre and half width, kept free of buildings. */
  keep: V2;
  keepHa: number;
}

type Kind = "barracks" | "stable" | "smithy" | "granary";

/** Dry yard life: a paved path from the gate to the keep, a well, and low buildings along the inside of the curtain wall. */
export function buildBailey(s: Site, c: BaileyCfg): void {
  const st = s.style;
  const path = capsule(c.gate[0], c.gate[1], c.door[0], c.door[1], 1.6);
  s.fill(path, 0, 0, (x, y, z) => (st.n(x, y, z) > 0.55 ? `minecraft:${st.base.full}` : `minecraft:${st.trim.full}`));
  const placed: { a: number; b: number; r: number }[] = [];
  const dPath = (a: number, b: number) => {
    const [ax, az] = c.gate, [bx, bz] = c.door, dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((a - ax) * dx + (b - az) * dz) / l2));
    return Math.hypot(a - (ax + dx * t), b - (az + dz * t));
  };
  const free = (a: number, b: number, r: number, ext = r) =>
    c.area.sd(a, b) < -(c.thick / 2 + ext + 1.5) && dPath(a, b) > r + 3 && Math.hypot(a - c.keep[0], b - c.keep[1]) > c.keepHa + r + 4 && placed.every(q => Math.hypot(a - q.a, b - q.b) > q.r + r + 3);

  const kinds: Kind[] = ["barracks", "granary", "smithy", "barracks", "granary", "smithy"];
  if (c.stables) kinds.unshift("stable");
  const edges = c.pts.map((p, i) => [p, c.pts[(i + 1) % c.pts.length]!] as const).map(([p, q], i) => ({ i, p, q, len: Math.hypot(q[0] - p[0], q[1] - p[1]), h: hash(c.seed, 8101, i) }));
  edges.sort((x, y) => x.h - y.h);
  let made = 0;
  for (const e of edges) {
    if (made >= c.count) break;
    if (e.i === 0 || e.len < 16) continue;
    const kind = kinds[made % kinds.length]!;
    const ha = kind === "stable" ? 7 : 4 + Math.floor(hash(c.seed, 8102, e.i) * 3), hb = kind === "stable" ? 4 : 3 + Math.floor(hash(c.seed, 8103, e.i) * 2);
    const mid: V2 = [(e.p[0] + e.q[0]) / 2, (e.p[1] + e.q[1]) / 2], d = Math.hypot(mid[0], mid[1]) || 1;
    const ext = hb + 0.3 * ha + 1, inset = c.thick / 2 + 2.5 + ext;
    const ca = mid[0] - (mid[0] / d) * inset, cb = mid[1] - (mid[1] / d) * inset;
    const r = Math.max(ha, hb) + 1;
    if (!free(ca, cb, r, ext)) continue;
    // front towards the yard centre
    const rot = Math.atan2(mid[0], -mid[1]);
    house(s, ca, cb, rot, ha, hb, kind);
    placed.push({ a: ca, b: cb, r });
    made++;
  }
  if (c.well) {
    const side = hash(c.seed, 8104) < 0.5 ? -1 : 1;
    for (const [da, db] of [[1, 0.4], [1, 0], [1.5, 0.8], [0.8, 1]] as const) {
      const wa = c.keep[0] + side * (c.keepHa + 5 + da * 3), wb = c.keep[1] + c.keepHa * db + 3;
      if (free(wa, wb, 3)) { well(s, wa, wb); break; }
    }
  }
}

function house(s: Site, ca: number, cb: number, rot: number, ha: number, hb: number, kind: Kind): void {
  const st = s.style, b = s.sub(ca, cb, { rot }), shape = rect(0, 0, ha, hb), wh = kind === "stable" ? 4 : 5;
  const trim = `minecraft:${st.trim.full}`, base = `minecraft:${st.base.full}`;
  b.fill(shape, 1, wh, (x, y, z, a, bb) => {
    const corner = Math.abs(a) >= ha - 1.5 && Math.abs(bb) >= hb - 1.5;
    if (corner) return st.timberLog("y");
    if (y === 1) return base;
    if (y === wh) return trim;
    return st.wall(x, y, z);
  }, -2);
  b.fill(shape, wh, wh, trim, -2);
  // hip roof with a modest overhang
  const rise = Math.max(2, Math.round(hb * 0.9)), lo = wh + 1;
  b.skin(rect(0, 0, ha + 1, hb + 1), lo, (a, bb) => lo + 0.6 + Math.min(hb + 1 - Math.abs(bb), (ha + 1 - Math.abs(a)) * 1.4 + 0.3) * (rise / (hb + 1)) * 1.1, st.roof, { thick: 1 });
  // door towards the yard (+b) and glazed slits on the long sides
  carveOpening(b, 0, hb, "b", kind === "stable" ? 2 : 1, 3, 3, 1, false);
  for (const a of [-ha + 2.5, ha - 2.5]) windowSlit(b, a, hb, "b", 0.5, 3, 3, `minecraft:${st.glass}`);
  for (const side of [-1, 1]) windowSlit(b, side * ha, 0, "a", 0.5, 3, 3, `minecraft:${st.glass}`);
  windowSlit(b, 0, -hb, "b", 0.5, 3, 3, `minecraft:${st.glass}`);
  // contents
  if (kind === "stable") {
    for (const a of [-ha + 3, ha - 3]) for (const bb of [-hb + 2.5, -hb + 3.5]) b.at(a, bb, 1, "minecraft:hay_block");
    for (let a = -ha + 2; a <= ha - 2; a += 1) b.at(a, -0.2, 1, `minecraft:${st.kit.timber.fence}`);
  } else if (kind === "smithy") {
    b.at(-ha + 2.5, -hb + 2.5, 1, "minecraft:crafting_table");
    b.at(-ha + 3.5, -hb + 2.5, 1, `minecraft:${st.dark}`);
    b.glowAt(-ha + 3.5, -hb + 2.5, 2);
  } else if (kind === "granary") {
    for (const a of [-ha + 2.5, -ha + 3.5, ha - 2.5]) b.at(a, -hb + 2.5, 1, "minecraft:hay_block");
  }
  if (kind !== "stable") b.glowAt(0, hb - 0.5, wh - 1);
}

/** A dry well: a low ring of masonry with a roofed frame; the shaft is dark and empty. */
function well(s: Site, ca: number, cb: number): void {
  const st = s.style, w = s.sub(ca, cb), ring = rect(0, 0, 1.5, 1.5);
  w.foundation(rect(0, 0, 2, 2));
  w.fill(ring, 1, 1, (x, y, z) => st.stone(x, y, z));
  w.fill(rect(0, 0, 0.5, 0.5), 1, 1, `minecraft:${st.dark}`);
  w.fill(rect(0, 0, 0.5, 0.5), 0, 0, `minecraft:${st.dark}`);
  for (const [a, b] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) w.post(a, b, 2, 4, `minecraft:${st.kit.timber.fence}`);
  w.fill(rect(0, 0, 2, 2), 5, 5, (x, y, z) => st.slab(st.roof, "bottom"));
  w.fill(rect(0, 0, 1.5, 1.5), 5, 5, `minecraft:${st.trim.full}`);
}
