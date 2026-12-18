import { type V2, add, ellipsePolygon, regularPolygon, rad, rotate, orientedBox, convexHull, polygonArea } from "../geo.js";
import type { BuildingSpec, Shape, Volume } from "./schema.js";

/** Polygon of one shape in its own frame (before the volume's offset and yaw). */
export function shapePolygon(shape: Shape): V2[] {
  switch (shape.kind) {
    case "rect": return orientedBox([0, 0], shape.w, shape.d, 0);
    case "ell": return ellipsePolygon([0, 0], shape.w / 2, shape.d / 2, Math.max(16, Math.round((shape.w + shape.d) * 1.2)));
    case "ngon": return regularPolygon([0, 0], shape.r, shape.n, -Math.PI / 2);
    case "poly": return shape.pts.map(p => [p[0], p[1]] as V2);
  }
}

/** World polygon of one volume for a building placed at `at` with `yawDeg`. */
export function volumePolygon(volume: Volume, at: V2, yawDeg: number): V2[] {
  const yaw = rad(yawDeg);
  return shapePolygon(volume.shape).map(p => add(rotate(add(rotate(p, rad(volume.yaw)), [volume.at[0], volume.at[1]]), yaw), at));
}

/** Convex outline of all volumes; the plan uses it for collisions, grading and the ground under the building. */
export function footprintPolygon(spec: BuildingSpec, at: V2, yawDeg: number): V2[] {
  const points = spec.volumes.flatMap(v => volumePolygon(v, at, yawDeg));
  return convexHull(points);
}

/** Rough size of a spec: bounding extents in its own frame and the number of storeys of the tallest volume. */
export function buildingExtent(spec: BuildingSpec) {
  const pts = spec.volumes.flatMap(v => volumePolygon(v, [0, 0], 0));
  const xs = pts.map(p => p[0]), zs = pts.map(p => p[1]);
  const top = Math.max(...spec.volumes.map(v => v.elevation + v.plinth + v.floors * v.floorHeight));
  return { w: Math.max(...xs) - Math.min(...xs), d: Math.max(...zs) - Math.min(...zs), height: top, area: polygonArea(convexHull(pts)) };
}

/** Short fingerprint of the silhouette-defining choices; used to measure and force variety. */
export function buildingSignature(spec: BuildingSpec): string {
  const main = spec.volumes[0]!;
  const roofs = [...new Set(spec.volumes.map(v => v.roof.type))].sort().join("+");
  const shapes = [...new Set(spec.volumes.map(v => v.shape.kind))].sort().join("+");
  const storeys = Math.max(...spec.volumes.map(v => v.floors));
  const tower = spec.volumes.some(v => v.floors >= main.floors + 2 || v.shape.kind === "ngon") ? "T" : "";
  const ext = buildingExtent(spec), feats = [...new Set(spec.features.map(f => f.type[0]! + f.type[1]!))].sort().join("");
  return [spec.role, spec.kit, shapes, roofs, `v${spec.volumes.length}`, `f${main.floors}${storeys > main.floors ? `-${storeys}` : ""}`,
    main.walls, `${main.roof.pitch}${main.roof.ridge === "short" ? "s" : ""}${tower}${main.jetty ? "j" : ""}`, `${Math.round(ext.w / 2)}x${Math.round(ext.d / 2)}`, feats, spec.yard, spec.ruin > 0.2 ? "ruin" : ""].join("/");
}

const roundOr = (v: number) => Math.round(v);

/** One short line for logs and prompts: what the building is made of and how it looks. */
export function describeBuilding(spec: BuildingSpec): string {
  const main = spec.volumes[0]!;
  const roofs = [...new Set(spec.volumes.map(v => v.roof.type))].join("/");
  const walls = [...new Set(spec.volumes.map(v => v.walls))].join("/");
  const ext = buildingExtent(spec);
  const feats = [...new Set(spec.features.map(f => f.type))].slice(0, 4).join(", ");
  const kinds = [...new Set(spec.volumes.map(v => v.shape.kind))].join("+");
  return `${spec.kit} ${spec.role}${spec.ruin > 0.25 ? " (ruin)" : ""}: ${spec.volumes.length} volume${spec.volumes.length === 1 ? "" : "s"} (${kinds}), `
    + `${main.floors}${spec.volumes.some(v => v.floors !== main.floors) ? "+" : ""} floors, ${roofs} roof, ${walls} walls, ${roundOr(ext.w)}x${roundOr(ext.d)}x${ext.height}`
    + `${feats ? `, ${feats}` : ""}${spec.yard !== "none" ? `, ${spec.yard} yard` : ""}`;
}
