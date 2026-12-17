import { SnapshotBoundsSchema, type Position, type SnapshotBounds } from "@festas/shared";

/** Candidate excavation only. Each coordinate still needs live material/claim and access checks. */
export function planQuarryTerraces(parcel: SnapshotBounds, settlement: SnapshotBounds, entrance = 0): Position[] {
  const { world, min, max } = SnapshotBoundsSchema.parse(parcel);
  const bounds = SnapshotBoundsSchema.parse(settlement);
  const width = max[0] - min[0] + 1;
  const depth = max[2] - min[2] + 1;
  const layers = max[1] - min[1];
  if (world !== bounds.world || min.some((value, axis) => value < bounds.min[axis]!) ||
      max.some((value, axis) => value > bounds.max[axis]!) ||
      width < 5 || width > 24 || depth < 5 || depth > 24 || layers < 1 || layers > 8 ||
      Math.min(width, depth) <= layers * 2 || !Number.isInteger(entrance) || entrance < 0 || entrance > 3) {
    throw new Error("Quarry parcel is outside its supported bounds");
  }
  const output: Position[] = [];
  for (let layer = 0; layer < layers; layer++) {
    const inset = layer + 1;
    for (let z = min[2] + inset; z <= max[2] - inset; z++) {
      for (let x = min[0] + inset; x <= max[0] - inset; x++) {
        const reverse = (z - min[2] - inset) % 2 === 1;
        const px = reverse ? max[0] - (x - min[0]) : x;
        output.push([entrance & 1 ? min[0] + max[0] - px : px, max[1] - layer,
          entrance & 2 ? min[2] + max[2] - z : z]);
      }
    }
  }
  return output;
}
