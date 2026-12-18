import type { V2 } from "../geo.js";

export const clamp = (v: number, lo: number, hi: number) => v < lo ? lo : v > hi ? hi : v;
export const oddOf = (n: number) => { const r = Math.round(n); return r % 2 === 0 ? r + 1 : r; };
export const sign = (n: number) => n < 0 ? -1 : 1;
/** Local-frame polygon of an axis-aligned rectangle. */
export const rectOutline = (a0: number, b0: number, a1: number, b1: number): V2[] => [[a0, b0], [a1, b0], [a1, b1], [a0, b1]];

/** Circle of radius `cr` around the origin with a rectangular tail of half width `w` running towards +z up to `zEnd`. */
export function tailedCircle(cr: number, w: number, zEnd: number, n = 28): V2[] {
  const out: V2[] = [];
  if (w >= cr) {
    for (let i = n / 2; i <= n; i++) { const t = i * 2 * Math.PI / n; out.push([Math.cos(t) * cr, Math.sin(t) * cr]); }
    out.push([w, 0], [w, zEnd], [-w, zEnd], [-w, 0]);
    return out;
  }
  let tail = false;
  for (let i = 0; i < n; i++) {
    const t = i * 2 * Math.PI / n, a = Math.cos(t) * cr, b = Math.sin(t) * cr;
    if (b > 0 && Math.abs(a) < w) {
      if (!tail) { out.push([w, zEnd], [-w, zEnd]); tail = true; }
      continue;
    }
    out.push([a, b]);
  }
  return out;
}
