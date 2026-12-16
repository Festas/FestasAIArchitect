import minecraftData from "minecraft-data";
import { blueprintProtocolVersion } from "@festas/shared";

const registry = minecraftData(blueprintProtocolVersion);

interface CraftStep {
  item: string;
  count: number;
  batches: number;
  table: boolean;
  ingredients: Record<string, number>;
}

/** Plans workbench recipes from observed inventory; never assumes unobserved inputs exist. */
export function planCrafting(target: string, quantity: number, stock: Readonly<Record<string, number>>): CraftStep[] | undefined {
  const inventory = new Map<number, number>();
  const lookup = (name: string) => Object.hasOwn(registry.itemsByName, name) ? registry.itemsByName[name] : undefined;
  const item = lookup(target);
  if (!item || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 4_096) throw new Error("Invalid crafting target");
  for (const [name, count] of Object.entries(stock)) {
    const input = lookup(name);
    if (!input || !Number.isSafeInteger(count) || count < 0) throw new Error("Invalid crafting stock");
    inventory.set(input.id, count);
  }
  const steps: CraftStep[] = [];
  let visits = 0;
  function consume(id: number, count: number, chain: ReadonlySet<number>): boolean {
    if (++visits > 2_000) return false;
    const available = inventory.get(id) ?? 0;
    if (available >= count) {
      inventory.set(id, available - count);
      return true;
    }
    if (chain.size >= 8 || chain.has(id)) return false;
    const next = new Set([...chain, id]);
    for (const recipe of registry.recipes[id] ?? []) {
      const shape = "inShape" in recipe ? recipe.inShape : undefined;
      const ingredients = shape?.flat() ?? ("ingredients" in recipe ? recipe.ingredients : undefined);
      const result = recipe.result;
      if (!ingredients?.length || ("outShape" in recipe && recipe.outShape) ||
          !result || typeof result !== "object" || !("id" in result) || !("count" in result) ||
          result.id !== id || typeof result.count !== "number" || !Number.isSafeInteger(result.count) || result.count <= 0) continue;
      const ids = ingredients.filter((ingredient): ingredient is number => typeof ingredient === "number");
      if (!ids.length || ingredients.some(ingredient => ingredient !== null && typeof ingredient !== "number") ||
          ids.some(ingredient => !registry.items[ingredient])) continue;
      const saved = new Map(inventory);
      const checkpoint = steps.length;
      inventory.set(id, 0);
      const batches = Math.ceil((count - available) / result.count);
      const needed = new Map<number, number>();
      for (const ingredient of ids) needed.set(ingredient, (needed.get(ingredient) ?? 0) + batches);
      if ([...needed].every(([ingredient, amount]) => consume(ingredient, amount, next))) {
        const produced = batches * result.count;
        inventory.set(id, produced + available - count);
        steps.push({
          item: registry.items[id]!.name, count: produced, batches,
          table: shape ? shape.length > 2 || shape.some(row => row.length > 2) : ids.length > 4,
          ingredients: Object.fromEntries([...needed].map(([ingredient, amount]) => [registry.items[ingredient]!.name, amount]))
        });
        return true;
      }
      inventory.clear();
      for (const [ingredient, amount] of saved) inventory.set(ingredient, amount);
      steps.length = checkpoint;
    }
    return false;
  }
  return consume(item.id, quantity, new Set()) ? steps : undefined;
}
