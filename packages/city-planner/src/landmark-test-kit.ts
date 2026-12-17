import assert from "node:assert/strict";
import type { Position } from "@festas/shared";
import { validateState } from "./block-states.js";

const FACES = [[0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
interface Plan { width: number; depth: number; height: number; blocks: { position: Position; state: string }[];
  phases: { name: string; blocks: { position: Position; state: string }[] }[] }

/** Shared invariants for big generated landmarks: valid, unique, attached in placement order, bounded phases, allowed materials. */
export function assertBuildable(plan: Plan, materials: ReadonlySet<string>) {
  const keys = new Set(plan.blocks.map(b => String(b.position)));
  assert.equal(keys.size, plan.blocks.length, "unique positions");
  for (const block of plan.blocks) validateState(block.state);
  assert.ok(plan.width <= 60 && plan.depth <= 60 && plan.height <= 64, `fits a 3x3 parcel (${plan.width}x${plan.depth}x${plan.height})`);
  assert.ok(plan.phases.every(p => p.blocks.length <= 4_000));
  const placed = new Set<string>();
  for (const phase of plan.phases) for (const b of phase.blocks) {
    const [x, y, z] = b.position;
    assert.ok(y === 0 || FACES.some(([dx, dy, dz]) => placed.has(String([x + dx, y + dy, z + dz]))), `attached ${b.state} at ${b.position}`);
    placed.add(String(b.position));
  }
  assert.equal(placed.size, keys.size, "phases cover every block exactly once");
  for (const b of plan.blocks) {
    const name = b.state.slice("minecraft:".length).split("[")[0];
    assert.ok(materials.has(name), `material ${name} is declared`);
  }
}
