import type { KindSpec } from "./types.js";
import { clamp, rectOutline } from "./common.js";
import { stepBase } from "./parts.js";
import { rect } from "./shapes.js";
import type { Site } from "./site.js";

export type ColossusP = {
  seed: number; size: number; pose: "seated" | "standing" | "raised" | "rhodes"; H: number; plinthH: number; wa: number; wd: number;
  head: "crown" | "nemes" | "helm" | "rays" | "hood"; eyes: boolean; item: "sword" | "torch" | "book" | "none"; finish: number;
};

/** Half extents (across, depth) of each pose in units of H, covering every limb and item. */
const EXT = { seated: [0.34, 0.36], standing: [0.28, 0.2], raised: [0.28, 0.2], rhodes: [0.5, 0.2] } as const;

export const spec: KindSpec<ColossusP> = {
  id: "colossus",
  blurb: "giant seated, standing, torch-bearing or harbour-straddling statue on a plinth, carved from SDF volumes with a recognisable face, shoulders and hands",
  size: { min: 30, def: 90, max: 160 },
  resolve(r, size) {
    const pose = r.pick("pose", ["seated", "standing", "raised", "rhodes"] as const);
    const H = r.int("H", 28, 100, clamp(Math.round(size * 0.62), 30, 90));
    const plinthH = r.int("plinthH", 2, 10, clamp(Math.round(H * 0.1), 3, 8));
    const [ea, ed] = EXT[pose];
    return {
      seed: r.int("seed", 0, 2147483647, 1), size, pose, H, plinthH, wa: Math.max(8, Math.ceil(H * ea) + 2), wd: Math.max(7, Math.ceil(H * ed) + 2),
      head: r.pick("head", ["crown", "nemes", "helm", "rays", "hood"] as const), eyes: r.bool("eyes", 0.75),
      item: r.pick("item", ["sword", "torch", "book", "none"] as const, pose === "raised" || pose === "rhodes" ? "torch" : undefined), finish: r.int("finish", 0, 2)
    };
  },
  outline: p => rectOutline(-(p.wa + p.plinthH + 4), -(p.wd + p.plinthH + 4), p.wa + p.plinthH + 4, p.wd + p.plinthH + 4),
  height: p => p.plinthH + p.H + (p.pose === "raised" || p.pose === "rhodes" ? Math.round(p.H * 0.45) : Math.max(6, Math.round(p.H * 0.12))),
  build(s, p) { buildColossus(s, p); }
};

const ROBE = 0, SKIN = 1, GILT = 2, THRONE = 3, BLADE = 4, GLOW = 5;

/** One signed-distance volume: ellipsoid (0), tapered capsule (1), box (2) or horizontal ring (3), with a bounding box and optional clips. */
interface Prim {
  k: 0 | 1 | 2 | 3; m: number; v: number[];
  x0: number; y0: number; z0: number; x1: number; y1: number; z1: number;
  yMin?: number; zMax?: number;
}

let lastMat = ROBE;

function distance(q: Prim, x: number, y: number, z: number): number {
  const v = q.v;
  switch (q.k) {
    case 0: {
      const k = Math.hypot((x - v[0]!) / v[3]!, (y - v[1]!) / v[4]!, (z - v[2]!) / v[5]!);
      return (k - 1) * Math.min(v[3]!, v[4]!, v[5]!);
    }
    case 1: {
      const bx = v[3]! - v[0]!, by = v[4]! - v[1]!, bz = v[5]! - v[2]!, px = x - v[0]!, py = y - v[1]!, pz = z - v[2]!;
      const t = clamp((px * bx + py * by + pz * bz) / (bx * bx + by * by + bz * bz), 0, 1);
      return Math.hypot(px - bx * t, py - by * t, pz - bz * t) - (v[6]! + (v[7]! - v[6]!) * t);
    }
    case 2: {
      const qx = Math.abs(x - v[0]!) - v[3]!, qy = Math.abs(y - v[1]!) - v[4]!, qz = Math.abs(z - v[2]!) - v[5]!;
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0);
    }
    default:
      return Math.max(Math.abs(Math.hypot(x - v[0]!, z - v[2]!) - v[3]!) - v[4]!, Math.abs(y - v[1]!) - v[5]!);
  }
}

/** Union of all volumes at a point; sets `lastMat`. Glowing volumes always win where they overlap. */
function field(prims: Prim[], floor: number, x: number, y: number, z: number): number {
  if (y < floor) return 1;
  let best = 1, glow = false;
  for (const q of prims) {
    if (x < q.x0 || x > q.x1 || y < q.y0 || y > q.y1 || z < q.z0 || z > q.z1) continue;
    let d = distance(q, x, y, z);
    if (q.yMin !== undefined) d = Math.max(d, q.yMin - y);
    if (q.zMax !== undefined) d = Math.max(d, z - q.zMax);
    if (q.m === GLOW) { if (d <= 0) glow = true; }
    else if (d < best) { best = d; lastMat = q.m; continue; }
    if (d < best) best = d;
  }
  if (glow) { lastMat = GLOW; return Math.max(best, -0.5); }
  return best;
}

type V3 = readonly [number, number, number];

function buildColossus(s: Site, p: ColossusP): void {
  const st = s.style, { H, pose, plinthH, wa, wd } = p;
  const Y0 = plinthH + 1, sit = pose === "seated", dv = sit ? -0.09 : 0, rhodes = pose === "rhodes";
  const prims: Prim[] = [];
  const X = (u: number) => u * H, Y = (w: number) => Y0 + w * H, Z = (v: number) => (v + dv) * H;
  const rad = (r: number) => Math.max(1.15, r * H), half = (h: number) => Math.max(1, h * H);

  const ell = (m: number, c: V3, r: V3, o: { yMin?: number; zMax?: number } = {}) => {
    const cx = X(c[0]), cy = Y(c[1]), cz = Z(c[2]), rx = rad(r[0]), ry = rad(r[1]), rz = rad(r[2]);
    prims.push({ k: 0, m, v: [cx, cy, cz, rx, ry, rz], x0: cx - rx, x1: cx + rx, y0: cy - ry, y1: cy + ry, z0: cz - rz, z1: cz + rz, ...o });
  };
  const cap = (m: number, a: V3, b: V3, r0: number, r1 = r0) => {
    const ax = X(a[0]), ay = Y(a[1]), az = Z(a[2]), bx = X(b[0]), by = Y(b[1]), bz = Z(b[2]), q0 = rad(r0), q1 = rad(r1), rm = Math.max(q0, q1);
    prims.push({ k: 1, m, v: [ax, ay, az, bx, by, bz, q0, q1], x0: Math.min(ax, bx) - rm, x1: Math.max(ax, bx) + rm, y0: Math.min(ay, by) - rm, y1: Math.max(ay, by) + rm, z0: Math.min(az, bz) - rm, z1: Math.max(az, bz) + rm });
  };
  const box = (m: number, c: V3, h: V3) => {
    const cx = X(c[0]), cy = Y(c[1]), cz = Z(c[2]), hx = half(h[0]), hy = half(h[1]), hz = half(h[2]);
    prims.push({ k: 2, m, v: [cx, cy, cz, hx, hy, hz], x0: cx - hx, x1: cx + hx, y0: cy - hy, y1: cy + hy, z0: cz - hz, z1: cz + hz });
  };
  const ring = (m: number, c: V3, R: number, t: number, hh: number) => {
    const cx = X(c[0]), cy = Y(c[1]), cz = Z(c[2]), r = R * H, tt = Math.max(1.1, t * H), h = half(hh);
    prims.push({ k: 3, m, v: [cx, cy, cz, r, tt, h], x0: cx - r - tt, x1: cx + r + tt, y0: cy - h, y1: cy + h, z0: cz - r - tt, z1: cz + r + tt });
  };
  const arm = (side: number, sh: V3, el: V3, hand: V3) => {
    cap(ROBE, [side * sh[0], sh[1], sh[2]], [side * el[0], el[1], el[2]], 0.05, 0.045);
    cap(ROBE, [side * el[0], el[1], el[2]], [side * hand[0], hand[1], hand[2]], 0.045, 0.04);
    ell(SKIN, [side * hand[0], hand[1], hand[2]], [0.045, 0.045, 0.045]);
  };
  const torch = (at: V3, len: number) => {
    cap(GILT, at, [at[0], at[1] + len, at[2]], 0.03, 0.035);
    ell(GILT, [at[0], at[1] + len + 0.045, at[2]], [0.058, 0.045, 0.058]);
    ell(GLOW, [at[0], at[1] + len + 0.075, at[2]], [0.036, 0.04, 0.036]);
  };

  // pose, torso and legs
  const hy = sit ? 0.83 : 0.89, hv = sit ? -0.065 : 0.005, sw = sit ? 0.68 : 0.75;
  if (sit) {
    box(THRONE, [0, 0.11, 0.015], [0.28, 0.11, 0.25]);
    box(THRONE, [0, 0.43, -0.2], [0.3, 0.43, 0.05]);
    box(THRONE, [0, 0.88, -0.2], [0.32, 0.025, 0.065]);
    for (const sx of [-1, 1]) {
      box(THRONE, [sx * 0.27, 0.18, -0.025], [0.05, 0.18, 0.2]);
      cap(ROBE, [sx * 0.1, 0.28, -0.08], [sx * 0.11, 0.28, 0.28], 0.075);
      cap(ROBE, [sx * 0.11, 0.28, 0.28], [sx * 0.11, 0.05, 0.3], 0.07);
      box(ROBE, [sx * 0.11, 0.025, 0.34], [0.055, 0.025, 0.09]);
    }
    box(ROBE, [0, 0.5, -0.07], [0.15, 0.22, 0.085]);
    box(GILT, [0, 0.69, -0.07], [0.15, 0.02, 0.09]);
    for (const sx of [-1, 1]) ell(ROBE, [sx * 0.17, 0.68, -0.07], [0.065, 0.065, 0.065]);
    ell(ROBE, [0, 0.3, 0.1], [0.16, 0.04, 0.2]);
  } else {
    if (rhodes) {
      const fu = (wa - Math.round(H * 0.1) - 1) / H;
      for (const sx of [-1, 1]) {
        cap(ROBE, [sx * fu, 0.04, 0], [sx * 0.1, 0.52, 0], 0.075, 0.095);
        box(ROBE, [sx * fu, 0.018, 0.02], [0.08, 0.018, 0.09]);
      }
      ell(ROBE, [0, 0.53, 0], [0.18, 0.08, 0.1]);
      box(GILT, [0, 0.6, 0], [0.15, 0.02, 0.085]);
    } else {
      cap(ROBE, [0, 0.03, 0], [0, 0.52, 0], 0.14, 0.1);
      ring(GILT, [0, 0.045, 0], 0.125, 0.018, 0.018);
      box(GILT, [0, 0.55, 0], [0.12, 0.02, 0.085]);
      for (const sx of [-1, 1]) box(ROBE, [sx * 0.07, 0.018, 0.1], [0.05, 0.018, 0.06]);
    }
    box(ROBE, [0, 0.655, 0], [0.15, 0.125, 0.08]);
    box(GILT, [0, 0.77, 0], [0.15, 0.018, 0.085]);
    for (const sx of [-1, 1]) ell(ROBE, [sx * 0.17, 0.75, 0], [0.065, 0.065, 0.065]);
  }
  cap(SKIN, [0, hy - 0.1, hv], [0, hy - 0.04, hv], 0.045);

  // arms and the item they carry
  if (pose === "raised" || rhodes) {
    arm(1, [0.165, 0.76, 0], [0.2, 0.9, 0.02], [0.22, 1.1, 0.03]);
    if (p.item === "sword") {
      box(BLADE, [0.22, 1.26, 0.03], [0.014, 0.17, 0.008]);
      box(GILT, [0.22, 1.1, 0.03], [0.07, 0.012, 0.012]);
    } else if (p.item === "torch") torch([0.22, 1.1, 0.03], 0.12);
    if (p.item === "book" && !rhodes) {
      arm(-1, [0.165, 0.75, 0], [0.19, 0.64, 0.05], [0.09, 0.62, 0.11]);
      box(GILT, [-0.08, 0.66, 0.115], [0.07, 0.09, 0.018]);
    } else arm(-1, [0.165, 0.75, 0], [0.175, 0.6, 0.01], [0.18, 0.47, 0.03]);
  } else if (sit) {
    const sh: V3 = [0.165, 0.68, -0.07];
    for (const sx of [-1, 1]) {
      if (p.item === "torch" && sx === 1) {
        arm(1, sh, [0.24, 0.6, 0], [0.25, 0.8, 0.1]);
        torch([0.25, 0.8, 0.1], 0.1);
      } else arm(sx, sh, [0.19, 0.5, -0.05], [0.115, 0.37, 0.24]);
    }
    if (p.item === "sword") {
      box(BLADE, [0, 0.4, 0.22], [0.26, 0.012, 0.012]);
      box(GILT, [0.27, 0.4, 0.22], [0.012, 0.04, 0.012]);
    } else if (p.item === "book") box(GILT, [0, 0.4, 0.2], [0.09, 0.03, 0.1]);
  } else {
    const sh: V3 = [0.165, 0.75, 0];
    if (p.item === "sword") {
      for (const sx of [-1, 1]) arm(sx, sh, [0.17, 0.62, 0.08], [0.03, 0.54, 0.11]);
      box(BLADE, [0, 0.29, 0.11], [0.014, 0.25, 0.008]);
      box(GILT, [0, 0.55, 0.11], [0.075, 0.012, 0.015]);
      ell(GILT, [0, 0.6, 0.11], [0.02, 0.02, 0.02]);
    } else {
      if (p.item === "torch") {
        arm(1, sh, [0.19, 0.62, 0.08], [0.18, 0.72, 0.12]);
        torch([0.18, 0.72, 0.12], 0.16);
      } else arm(1, sh, [0.175, 0.6, 0.01], [0.18, 0.47, 0.03]);
      if (p.item === "book") {
        arm(-1, sh, [0.18, 0.62, 0.07], [0.07, 0.62, 0.1]);
        box(GILT, [-0.04, 0.65, 0.11], [0.07, 0.09, 0.018]);
      } else arm(-1, sh, [0.175, 0.6, 0.01], [0.18, 0.47, 0.03]);
    }
  }

  // head, face and headdress
  const ra = 0.074, ry = 0.088, rz = 0.078;
  ell(SKIN, [0, hy, hv], [ra, ry, rz]);
  box(SKIN, [0, hy - 0.01, hv + rz], [0.012, 0.022, 0.018]);
  box(SKIN, [0, hy + 0.025, hv + rz - 0.012], [0.05, 0.008, 0.012]);
  if (p.eyes) for (const sx of [-1, 1]) ell(GLOW, [sx * 0.032, hy + 0.01, hv + rz - 0.006], [0.014, 0.012, 0.016]);
  if (p.head === "crown") {
    ring(GILT, [0, hy + 0.06, hv], 0.078, 0.014, 0.02);
    for (let i = 0; i < 7; i++) {
      const t = i / 7 * Math.PI * 2, cx = Math.cos(t) * 0.078, cz = Math.sin(t) * 0.078;
      cap(GILT, [cx, hy + 0.06, hv + cz], [cx * 1.05, hy + 0.12, hv + cz * 1.05], 0.018, 0.009);
    }
  } else if (p.head === "nemes") {
    ell(GILT, [0, hy + 0.02, hv - 0.005], [ra + 0.012, ry + 0.012, rz + 0.015], { yMin: Y(hy + 0.025) });
    for (const sx of [-1, 1]) box(GILT, [sx * (ra + 0.01), hy - 0.06, hv - 0.01], [0.016, 0.07, 0.05]);
    box(GILT, [0, hy - 0.05, hv - 0.06], [0.045, 0.09, 0.02]);
    ell(GLOW, [0, hy + 0.058, hv + rz - 0.005], [0.014, 0.014, 0.014]);
  } else if (p.head === "helm") {
    ell(GILT, [0, hy + 0.012, hv], [ra + 0.012, ry + 0.02, rz + 0.014], { yMin: Y(hy + 0.016) });
    for (const sx of [-1, 1]) box(GILT, [sx * (ra + 0.005), hy - 0.025, hv], [0.012, 0.04, 0.05]);
    box(GILT, [0, hy + 0.105, hv - 0.01], [0.01, 0.035, 0.07]);
    cap(GILT, [0, hy + 0.09, hv - 0.07], [0, hy + 0.04, hv - 0.14], 0.016, 0.012);
  } else if (p.head === "rays") {
    ring(GILT, [0, hy + 0.06, hv], 0.074, 0.016, 0.014);
    for (let i = 0; i < 7; i++) {
      const t = (i - 3) / 3 * 1.2, sx = Math.sin(t), cy = Math.cos(t), bx = 0.065 * sx, by = hy + 0.05 + 0.025 * cy;
      cap(GILT, [bx, by, hv], [bx + 0.1 * sx, by + 0.1 * cy, hv], 0.022, 0.011);
      ell(GLOW, [bx + 0.105 * sx, by + 0.105 * cy, hv], [0.013, 0.013, 0.013]);
    }
  } else {
    ell(ROBE, [0, hy + 0.005, hv - 0.02], [ra + 0.025, ry + 0.03, rz + 0.035], { zMax: Z(hv + 0.028) });
    ell(ROBE, [0, sw + 0.03, hv - 0.01], [0.17, 0.05, 0.1]);
  }

  // plinth: a stepped podium (two piers under the legs for the harbour pose)
  const lamps: [number, number][] = [];
  if (rhodes) {
    const wp = Math.round(H * 0.1);
    for (const sx of [-1, 1]) {
      const cx = sx * (wa - wp - 1);
      stepBase(s, rect(cx, 0, wp + plinthH, wd + plinthH), plinthH);
      lamps.push([cx + sx * (wp - 1), wd - 1], [cx + sx * (wp - 1), -wd + 1]);
    }
  } else {
    stepBase(s, rect(0, 0, wa + plinthH, wd + plinthH), plinthH);
    for (const sa of [-1, 1]) for (const sb of [-1, 1]) lamps.push([sa * (wa - 1), sb * (wd - 1)]);
  }

  const x0 = -(wa - 0.5), x1 = wa - 0.5, z0 = -(wd - 0.5), z1 = wd - 0.5, y1 = spec.height(p);
  const f = (a: number, b: number, y: number) => field(prims, Y0, a, y, b);
  const shellT = H >= 44 ? 3.6 : Infinity;
  const mat = (x: number, y: number, z: number): string | undefined => {
    switch (lastMat) {
      case SKIN: case BLADE: return `minecraft:${st.trim.full}`;
      case GILT: return qual(st.accent);
      case THRONE: return st.n(x, y, z) < 0.55 ? `minecraft:${st.base.full}` : st.stone(x, y, z);
      case GLOW: return undefined;
      default: return p.finish === 2 && y % 6 === 0 ? `minecraft:${st.trim.full}` : st.stone(x, y, z);
    }
  };
  s.sdf(x0, z0, x1, z1, Y0, y1, f, mat, shellT);
  s.on("detail", () => s.sdf(x0, z0, x1, z1, Y0, y1, f, () => lastMat === GLOW ? `minecraft:${st.glow}` : undefined, shellT));
  for (const [a, b] of lamps) s.brazier(a, b, Y0, 1);
}

const qual = (b: string) => b.includes(":") ? b : `minecraft:${b}`;
