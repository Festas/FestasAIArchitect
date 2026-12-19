import type { V2 } from "./geo.js";
import { type FamilyShares, compatibleKits, familyShares, kitFit } from "./biome.js";
import type { MasterPlan } from "./plan.js";
import type { Heightfield } from "./terrain.js";

/** Family shares of the surveyed columns inside a disc, sampled every `step` blocks; empty when nothing there was measured. */
export function siteShares(hf: Heightfield, center: V2, radius: number, step = 8): FamilyShares {
  const counts = new Map<string, number>();
  const r = Math.max(1, radius), s = Math.max(1, Math.round(step));
  for (let z = Math.floor(center[1] - r); z <= center[1] + r; z += s) {
    for (let x = Math.floor(center[0] - r); x <= center[0] + r; x += s) {
      if (Math.hypot(x - center[0], z - center[1]) > r || !hf.isKnown(x, z)) continue;
      const biome = hf.biomeAt(x, z);
      counts.set(biome, (counts.get(biome) ?? 0) + 1);
    }
  }
  return familyShares(counts);
}

/**
 * The plan with every style kit that the site's biomes forbid replaced by the best allowed kit: the plan's own kit, the
 * kit of each district and the kit each building was designed in (companion kits such as marble-with-sandstone would
 * otherwise carry a desert look into green land). Returns the same object when nothing needs to change.
 */
export function gateKits(plan: MasterPlan, shares: FamilyShares): MasterPlan {
  const best = compatibleKits(shares)[0]!.id;
  const kit = kitFit(plan.kit, shares) > 0 ? plan.kit : best;
  let changed = kit !== plan.kit;
  const allowedKits = new Map<string, boolean>();
  const allowed = (id: string) => {
    let ok = allowedKits.get(id);
    if (ok === undefined) { ok = kitFit(id, shares) > 0; allowedKits.set(id, ok); }
    return ok;
  };
  const districtKits = new Map<string, string>();
  const districts = plan.districts.map(d => {
    districtKits.set(d.id, allowed(d.kit) ? d.kit : kit);
    if (allowed(d.kit)) return d;
    changed = true;
    return { ...d, kit };
  });
  // Every building carries the kit it was designed in and is built from it: a forbidden one gives way to the kit of its district.
  const elements = plan.elements.map(e => {
    if (e.type !== "building" || allowed(e.spec.kit)) return e;
    changed = true;
    const home = e.district ? districtKits.get(e.district) : undefined;
    return { ...e, spec: { ...e.spec, kit: home && allowed(home) ? home : kit } };
  });
  return changed ? { ...plan, kit, districts, elements } : plan;
}
