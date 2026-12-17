import type { Bot } from "mineflayer";
import { planCrafting } from "@festas/city-planner";
import { planQuarryTerraces } from "@festas/verifier";
import { SnapshotBoundsSchema, type Position, type SnapshotBounds } from "@festas/shared";
import { CELL_SIZE, cellOrigin } from "./architect-city.js";
import type { BotDatabase } from "./database.js";
import { CLEARABLE, FOUNDATION_GROUND as ground } from "./project-site.js";
import {
  add, check, ClaimUnavailable, coords, DigFailure, EquipmentUnavailable, inside, InteractionExpired, SightUnavailable,
  sides, SurvivalActions, SurvivalInactive, Unreachable, up
} from "./survival-actions.js";

type Job = {
  id: string; purpose: string; blocks: { position: Position; state: string }[];
  mode: "HYBRID_DEPOT" | "AUTONOMOUS_SURVIVAL";
};
type Result = "pending" | "completed" | "blocked";
type Tree = { root: Position; species: string; height: number; planted: boolean };
type Attempt = { key: string; since: number; turns: number; failures: number; unreachable: number };
type Watch = { job: string; skipped: string[]; attempt?: Attempt; materialRetry?: Record<string, number> };
type Quarry = { parcel: SnapshotBounds; cursor: number; entrance?: number; digging?: string };
type Resources = {
  bounds: SnapshotBounds;
  grove: Tree[];
  pending_replants: { root: Position; species: string; tries: number; retryAt?: number }[];
  groveCooldowns?: { root: Position; until: number }[];
  tendRetryAt?: number;
  scaffold?: { p: Position; exit: Position; retryAt: number };
  quarries: Quarry[];
  quarryCandidate?: number;
  quarryCooldowns?: { corner: Position; until: number }[];
  crafting_table?: Position;
  workbenchFailures?: number;
  furnace?: Position;
  chest?: Position;
  stored: Record<string, number>;
};
const KEY = "survival:v1";
const WATCH = "survival-watch:v1";
const wood = /^(oak|spruce|birch|acacia|jungle|cherry|dark_oak|pale_oak|mangrove)_(log|planks)$/;
const rock = new Set(["cobblestone", "stone", "stone_bricks", "cobbled_deepslate", "deepslate", "granite",
  "diorite", "andesite", "sandstone", "red_sandstone", "tuff", "calcite"]);
const mineable = new Set(["grass_block", "dirt", "stone", "granite", "diorite", "andesite", "tuff", "coal_ore"]);
const quarrySurface = new Set(["grass_block"]);
const maxTreeHeight = 6;
const saplingSoils = new Set(["grass_block", "dirt", "coarse_dirt", "rooted_dirt", "podzol", "moss_block"]);
const plants: ReadonlySet<string> = CLEARABLE;
const cube = (name: string) => wood.test(name) || rock.has(name) || name === "dirt";
const material = (name: string) => cube(name) || name === "torch" || name === "lantern";
const near = (p: Position, x: number, z: number, r: number) => Math.abs(p[0] - x) <= r && Math.abs(p[2] - z) <= r;
const parcelAt = (s: Resources, x: number, z: number) =>
  s.grove.some(t => near(t.root, x, z, 3)) || [s.crafting_table, s.furnace, s.scaffold?.p].some(p => p && near(p, x, z, 0)) ||
  s.quarries.some(({ parcel: { min, max } }) => min[0] <= x && x <= max[0] && min[2] <= z && z <= max[2]);

function read(db: BotDatabase, raw = db.getArchitectMeta(KEY)): Resources | undefined {
  if (raw === undefined) return;
  const s: Resources = JSON.parse(raw);
  const bounds = SnapshotBoundsSchema.parse(s.bounds);
  check(s.grove.length <= 64 && s.quarries.length <= 8);
  for (const t of s.grove) {
    check(inside(t.root, bounds) && wood.test(`${t.species}_log`) && Number.isInteger(t.height) &&
      t.height >= 3 && t.height <= maxTreeHeight && typeof t.planted === "boolean");
  }
  s.pending_replants ??= [];
  check(s.tendRetryAt === undefined || Number.isSafeInteger(s.tendRetryAt) && s.tendRetryAt >= 0);
  check(s.workbenchFailures === undefined || s.crafting_table && s.workbenchFailures === 1);
  check(s.quarryCandidate === undefined || Number.isSafeInteger(s.quarryCandidate) && s.quarryCandidate >= 0);
  check(s.quarryCooldowns === undefined || s.quarryCooldowns.length <= 16 &&
    s.quarryCooldowns.every(({corner, until}) => inside(corner, bounds) && Number.isSafeInteger(until) && until >= 0));
  check(s.groveCooldowns === undefined || s.groveCooldowns.length <= 64 && s.groveCooldowns.every(({root, until}) =>
    inside(root, bounds) && Number.isSafeInteger(until) && until >= 0));
  check(s.pending_replants.length <= 64 && s.pending_replants.every(r =>
    Number.isInteger(r.tries) && r.tries >= 0 && r.tries <= 4 &&
    (r.retryAt === undefined || Number.isSafeInteger(r.retryAt)) &&
    s.grove.some(t => String(t.root) === String(r.root) && t.species === r.species)));
  if (s.scaffold) {
    const { p, exit } = s.scaffold;
    check(inside(p, bounds) && inside(exit, bounds) && sides.some(s => String(add(p,s)) === String(exit)) &&
      Number.isSafeInteger(s.scaffold.retryAt) && s.scaffold.retryAt >= 0);
  }
  for (const { parcel, cursor, entrance, digging } of s.quarries) {
    check(Number.isInteger(cursor) && cursor >= 0 && cursor <= planQuarryTerraces(parcel, bounds, entrance).length);
    check(digging === undefined || mineable.has(digging));
  }
  for (const p of [s.crafting_table, s.furnace, s.chest]) if (p !== undefined) check(inside(p, bounds));
  check(Object.entries(s.stored).every(([name, count]) => material(name) && Number.isSafeInteger(count) && count >= 0 && count <= 1728));
  return s;
}

// A site survey probes every column in a cell; validate the same immutable snapshot only once.
const reservations = new WeakMap<BotDatabase, { raw: string; state: Resources }>();
export function reserved(db: BotDatabase, x: number, z: number): boolean {
  try {
    const raw = db.getArchitectMeta(KEY);
    if (raw === undefined) return false;
    const cached = reservations.get(db);
    if (cached?.raw === raw) return parcelAt(cached.state, x, z);
    const state = read(db, raw)!;
    reservations.set(db, { raw, state });
    return parcelAt(state, x, z);
  } catch { return true; }
}

/** One bounded action per call. The job itself is owned by the architect; live blocks are its progress. */
export class SurvivalQueue extends SurvivalActions {
  private state!: Resources;
  private cells: { origin: [number, number]; active: boolean }[] = [];
  private running = false;
  private job!: Job;
  private watch!: Watch;
  private phase = "prepare";

  constructor(bot: Bot, private readonly db: BotDatabase, bounds: SnapshotBounds,
    allowed: (p: Position) => Promise<boolean>, active: () => boolean,
    private readonly fallback?: (p: Position, state: string) => Promise<boolean>) {
    super(bot, SnapshotBoundsSchema.parse(bounds), allowed, active);
  }

  get stock() {
    try {
      const items = Object.entries(this.inventory()).filter(([name]) => material(name));
      return [...items.map(([, n]) => n), ...Object.values(read(this.db)?.stored ?? {})].reduce((a, b) => a + b, 0);
    } catch { return 0; }
  }

  private save() { this.db.setArchitectMeta(KEY, JSON.stringify(this.state)); }

  private checkpoint() { this.db.setArchitectMeta(WATCH, JSON.stringify(this.watch)); }

  private skip(key: string): Result {
    this.watch.skipped.push(key);
    delete this.watch.attempt;
    this.checkpoint();
    return "pending";
  }

  // Charge the turn before any I/O: even a lost lease or restart costs an attempt.
  private async attempt(key: string, run: (a: Attempt) => Promise<Result>): Promise<Result> {
    const a = this.watch.attempt?.key === key ? this.watch.attempt :
      { key, since: Date.now(), turns: 0, failures: 0, unreachable: 0 };
    if (++a.turns > 24 || Date.now() - a.since >= 120_000 || Date.now() < a.since) return this.skip(key);
    this.watch.attempt = a;
    this.checkpoint();
    this.deadline = a.since + 120_000;
    try { return await run(a); }
    catch (error) {
      this.report(error);
      this.live();
      if (++a.failures >= 3) return this.skip(key);
      this.checkpoint();
      return "blocked";
    } finally { this.deadline = Infinity; }
  }

  private report(error: unknown) {
    const reason = error instanceof SightUnavailable ? "sight" : error instanceof Unreachable ? "unreachable" :
      error instanceof ClaimUnavailable ? "claim" : error instanceof DigFailure ? "dig" :
      error instanceof EquipmentUnavailable ? "equip" : error instanceof InteractionExpired ? "timeout" :
      error instanceof SurvivalInactive ? "inactive" : "precondition";
    console.warn(`Architect survival ${this.phase}-${reason}`);
  }

  async tick(job: Job): Promise<Result> {
    if (this.running) return "pending";
    this.running = true;
    this.phase = "prepare";
    try {
      this.live();
      check(job.id && job.blocks.length && job.blocks.length <= 4096 &&
        (job.mode === "HYBRID_DEPOT" || job.mode === "AUTONOMOUS_SURVIVAL"));
      this.job = job;
      this.state = read(this.db) ?? { bounds: this.bounds, grove: [], pending_replants: [], quarries: [], stored: {} };
      if (JSON.stringify(this.state.bounds) !== JSON.stringify(this.bounds)) {
        check(this.bounds.world === this.state.bounds.world && inside(this.state.bounds.min, this.bounds) &&
          inside(this.state.bounds.max, this.bounds));
        this.state.bounds = this.bounds;
        this.save();
      }
      const saved: Watch | null = JSON.parse(this.db.getArchitectMeta(WATCH) ?? "null");
      this.watch = saved?.job === job.id ? saved : { job: job.id, skipped: [] };
      const skipped = new Set(this.watch.skipped);
      this.cells = this.db.listArchitectCells().filter(c => c.state !== "skipped").map(c =>
        ({ origin: cellOrigin(c.i, c.j), active: c.state === "pending" && c.jobId === job.id }));
      const targets = new Map<string, string>();
      const remaining: { p: Position; item: string; current: string }[] = [];
      let conflict: { key: string; phase: "occupied" | "unloaded" } | undefined;
      for (const { position: p, state } of job.blocks) {
        check(inside(p, this.bounds) && !targets.has(String(p)) && !parcelAt(this.state, p[0], p[2]));
        const item = state.slice("minecraft:".length);
        check(state.startsWith("minecraft:") && material(item));
        targets.set(String(p), item);
        const current = this.name(p);
        if (current === item || skipped.has(String(p))) continue;
        if (current === "air" || current && plants.has(current) &&
          (!current.endsWith("_leaves") || this.at(p)?.getProperties().persistent === false))
          remaining.push({ p, item, current });
        else conflict ??= { key: String(p), phase: current === undefined ? "unloaded" : "occupied" };
      }
      const { x, y, z } = this.bot.entity.position;
      const distance = ({ p }: typeof remaining[number]) => Math.hypot(p[0] + .5 - x, p[1] + .5 - y, p[2] + .5 - z);
      remaining.sort((a, b) => a.p[1] - b.p[1] || distance(a) - distance(b));
      if (this.state.scaffold && this.state.scaffold.retryAt <= Date.now()) {
        this.state.scaffold.retryAt = Date.now() + 60_000;
        this.save();
        await this.cleanup();
        return "pending";
      }
      if (conflict) {
        this.phase = conflict.phase;
        return await this.attempt(conflict.key, async () => { throw new Error("Occupied or unloaded target"); });
      }
      if (job.purpose === "starter_depot" && !this.state.chest && !skipped.has("bootstrap")) {
        const stock = this.inventory();
        const preparing = !this.tablePosition() || !this.tool("axe") || !this.tool("pickaxe") || !stock.chest;
        const chestSite = stock.chest ? this.depotSite(targets) : undefined;
        if (preparing || chestSite || !remaining.length) {
          return await this.attempt("bootstrap", async () => {
            this.phase = "bootstrap";
            if (!await this.tend()) await this.bootstrap(targets);
            return "pending";
          });
        }
      }
      if (!remaining.length) {
        this.phase = "reserve";
        const result = skipped.size ? "completed" : await this.attempt("reserve", () => this.reserve());
        if (result === "completed") {
          this.watch = { job: job.id, skipped: [] };
          this.checkpoint();
        }
        return result;
      }
      const supportFor = ({ p, item }: typeof remaining[number]) =>
        [up(p, -1), ...sides.map(s => add(p, s))].find(q => {
          const name = this.name(q);
          return q[1] < p[1] && ground.has(name ?? "") ||
            name && cube(name) && targets.get(String(q)) === name && (q[1] < p[1] || cube(item));
        });
      const stock = this.inventory();
      const buildable = remaining.filter(t => t.current === "air" && supportFor(t));
      const target = buildable.find(t => stock[t.item] > 0) ??
        buildable.find(t => (this.watch.materialRetry?.[t.item] ?? 0) <= Date.now()) ??
        remaining.find(t => plants.has(t.current));
      if (!target) {
        if (buildable.length) return "pending";
        // Every remaining target is unsupported. Let the authoritative rescan plan bounded repairs.
        this.phase = "support";
        this.report(new Error("No supported build targets"));
        return "completed";
      }
      const { p, item, current } = target;
      return await this.attempt(String(p), async a => {
        this.phase = "tend";
        if (await this.tend()) return "pending";
        if (plants.has(current)) {
          this.phase = "clear";
          await this.dig(p, current);
          return "pending";
        }
        this.phase = "support";
        const support = supportFor(target);
        check(support);
        if (!this.inventory()[item]) {
          this.phase = "supply";
          try { await this.supply(item); }
          catch (error) {
            console.warn(`Architect unavailable build material ${item}`);
            this.live();
            if (buildable.some(t => t.item !== item)) {
              (this.watch.materialRetry ??= {})[item] = Date.now() + 90_000;
              this.checkpoint();
            }
            throw error;
          }
        }
        else {
          this.phase = "place";
          try { await this.place(p, item, support); }
          catch (error) {
            if (!(error instanceof Unreachable)) throw error;
            await this.permit(support);
            await this.permit(p);
            if (++a.unreachable === 1) {
              this.checkpoint();
              if (await this.climb(p)) await this.place(p, item, support);
              return "pending";
            }
            check(this.name(p) === "air" && this.inventory()[item] && String(supportFor(target)) === String(support));
            this.skip(a.key);
            if (this.fallback && await this.interaction(() => this.fallback!(p, `minecraft:${item}`))) {
              this.live();
              if (this.name(p) === item) {
                this.watch.skipped.pop();
                this.checkpoint();
              }
            }
          }
        }
        return "pending";
      });
    } catch (error) {
      if (this.phase === "prepare") this.report(error);
      return "blocked";
    } finally { this.running = false; }
  }

  private async reserve(): Promise<Result> {
    if (await this.tend()) return "pending";
    if (this.state.chest && this.job.mode === "AUTONOMOUS_SURVIVAL") {
      const buildings = this.db.listArchitectCells().filter(c => c.state === "built").length + 1;
      const reserve = buildings >= 16 ? 512 : buildings >= 8 ? 256 : buildings >= 3 ? 64 : 0;
      if (this.stock < reserve) {
        const logs = this.bot.inventory.items().find(i => wood.test(i.name) && i.name.endsWith("_log"));
        if (!logs) await this.harvest();
        else {
          const planks = logs.name.replace("_log", "_planks");
          const count = this.inventory()[planks] ?? 0;
          if (count >= 64) await this.transfer();
          else await this.supply(planks, count + 1);
        }
        return "pending";
      }
    }
    if (this.state.chest) await this.transfer();
    return "completed";
  }

  private clearStep(p: Position) {
    return ground.has(this.name(up(p, -1)) ?? "") && [0,1,2].every(n => this.name(up(p,n)) === "air");
  }

  private async climb(target: Position) {
    const y = coords(this.bot.entity.position)[1];
    if (target[1] <= y + 2 || this.state.scaffold || !this.inventory().scaffolding) return false;
    for (const side of sides) {
      const p = add([target[0], y, target[2]], side);
      const exit = add(p, side);
      if (!this.clearStep(p) || !this.clearStep(exit) || parcelAt(this.state, p[0], p[2]) ||
        this.job.blocks.some(b => near(b.position, p[0], p[2], 0)) ||
        sides.some(s => this.name(add(p, s)) === "scaffolding")) continue;
      await this.permit(exit);
      await this.place(p, "scaffolding", up(p,-1));
      this.state.scaffold = { p, exit, retryAt: 0 };
      this.save();
      await this.stand(up(p));
      return true;
    }
    return false;
  }

  private async cleanup() {
    const { p, exit } = this.state.scaffold!;
    if (this.name(p) !== "air") {
      check(this.name(p) === "scaffolding" && this.clearStep(exit));
      if (near(coords(this.bot.entity.position), p[0], p[2], 0)) await this.stand(exit);
      await this.dig(p, "scaffolding", undefined, () =>
        this.name(up(p)) === "air" && sides.every(s => this.at(add(p,s)) && this.name(add(p,s)) !== "scaffolding"));
    }
    delete this.state.scaffold;
    this.save();
  }

  private async bootstrap(targets: Map<string, string>) {
    const stock = this.inventory();
    if (!this.state.crafting_table) await this.station("crafting_table");
    else if (!this.tool("axe")) await this.supply(stock.cobblestone >= 3 ? "stone_axe" : "wooden_axe");
    else if (!this.tool("pickaxe")) await this.supply(stock.cobblestone >= 3 ? "stone_pickaxe" : "wooden_pickaxe");
    else if (!stock.chest) await this.supply("chest");
    else {
      this.phase = "depot-chest";
      const chestSite = this.depotSite(targets);
      check(chestSite);
      await this.place(chestSite, "chest", up(chestSite, -1));
      this.state.chest = chestSite;
      this.save();
    }
  }

  private depotSite(targets: Map<string, string>) {
    const floors = this.job.blocks.map(b => b.position).filter(p =>
      cube(targets.get(String(p)) ?? "") && this.name(p) === targets.get(String(p)) &&
      sides.every(s => cube(targets.get(String(add(p, s))) ?? "")) &&
      !targets.has(String(up(p))) && !targets.has(String(up(p, 2))) &&
      this.name(up(p)) === "air" && this.name(up(p, 2)) === "air");
    const covered = floors.filter(p => [3, 4, 5, 6].some(n => targets.has(String(up(p, n)))));
    // Prefer an inside wall over a doorway or the central aisle.
    const floor = covered.find(p => sides.filter(s => targets.has(String(up(add(p, s))))).length === 2) ?? covered[0];
    return floor && up(floor);
  }

  private async transfer(wanted?: string) {
    const p = this.state.chest;
    check(p);
    const block = await this.reach(p);
    check(block.name === "chest" && block.getProperties().type === "single" && this.name(up(p)) === "air");
    const chest = await this.interaction(() => this.bot.openChest(block));
    try {
      await this.permit(p);
      check(this.name(p) === "chest" && this.at(p)?.getProperties().type === "single");
      if (wanted) {
        const items = chest.containerItems();
        const inventory = this.inventory();
        const available = { ...inventory };
        for (const { name, count } of items) available[name] = (available[name] ?? 0) + count;
        const plan = planCrafting(wanted, 1, available);
        const missing = plan?.flatMap(step => Object.entries(step.ingredients))
          .find(([name, count]) => (inventory[name] ?? 0) < count && available[name] >= count);
        const item = items.find(i => i.name === wanted) ?? items.find(i => i.name === missing?.[0]);
        if (item) {
          await this.interaction(() => chest.withdraw(item.type, null, item.count));
          check(this.inventory()[item.name] > (inventory[item.name] ?? 0));
        }
      } else {
        const item = this.bot.inventory.items().find(i => material(i.name) && i.count > 8);
        if (item && chest.containerItems().length < 27) await this.interaction(() => chest.deposit(item.type, null, item.count - 8));
      }
      this.live();
      this.state.stored = {};
      for (const { name, count } of chest.containerItems()) {
        if (material(name)) this.state.stored[name] = (this.state.stored[name] ?? 0) + count;
      }
      this.save();
    } finally { await chest.close(); }
  }

  private forgetTable() {
    delete this.state.crafting_table;
    delete this.state.workbenchFailures;
    this.save();
  }

  private tablePosition() {
    const position = this.state.crafting_table;
    const block = position && this.at(position);
    if (block && block.name !== "crafting_table") {
      this.forgetTable();
      return;
    }
    return position;
  }

  private async supply(item: string, quantity = 1): Promise<void> {
    const inventory = this.inventory();
    const depot = this.state.chest;
    const hybrid = this.job.mode === "HYBRID_DEPOT" && this.job.purpose !== "starter_depot";
    const step = planCrafting(item, quantity, inventory)?.[0];
    if (!step && (hybrid || depot && this.state.stored[item])) {
      await this.transfer(item);
      const refreshed = this.inventory();
      if (hybrid) check(Object.keys(refreshed).some(name => refreshed[name] > (inventory[name] ?? 0)));
      return;
    }
    if (step) {
      this.phase = "craft-access";
      const position = step.table ? this.tablePosition() : undefined;
      if (step.table && !position) return this.station("crafting_table");
      const table = position ? await this.reach(position).catch(error => {
        this.live();
        if (error instanceof Unreachable) {
          if (this.state.workbenchFailures) this.forgetTable();
          else {
            this.state.workbenchFailures = 1;
            this.save();
          }
        }
        throw error;
      }) : undefined;
      if (table) check(table.name === "crafting_table");
      else await this.permit(coords(this.bot.entity.position));
      if (table && this.state.workbenchFailures) {
        delete this.state.workbenchFailures;
        this.save();
      }
      this.phase = "craft-recipe";
      const id = this.bot.registry.itemsByName[step.item]?.id;
      check(id !== undefined);
      const recipe = this.bot.recipesFor(id, null, step.count, table ?? null).find(r =>
        r.requiresTable === step.table && r.result.count * step.batches === step.count &&
        r.delta.filter(d => d.count < 0).every(d => step.ingredients[this.bot.registry.items[d.id].name] === -d.count * step.batches));
      check(recipe);
      this.phase = "craft-interaction";
      await this.interaction(() => this.bot.craft(recipe, step.batches, table));
      this.live();
      this.phase = "craft-result";
      check(this.inventory()[step.item] >= (inventory[step.item] ?? 0) + step.count);
      return;
    }
    if (item === "torch" && !inventory.coal && !inventory.charcoal) return this.charcoal();
    if (item === "lantern" && !inventory.torch && (inventory.iron_ingot || inventory.iron_nugget >= 8)) return this.supply("torch");
    if (item === "furnace" || item === "cobblestone" || item === "dirt") return this.mine();
    check(wood.test(item) || ["chest", "crafting_table", "torch", "wooden_pickaxe", "wooden_axe", "stone_pickaxe", "stone_axe"].includes(item));
    if (this.state.chest && !this.tool("axe") && wood.test(item)) {
      return this.supply(inventory.cobblestone >= 3 ? "stone_axe" : "wooden_axe");
    }
    await this.harvest(wood.exec(item)?.[1]);
  }

  private available([x, y, z]: Position, radius: number, existing = false, allowActiveCell = false) {
    if (!inside([x - radius, y, z - radius], this.bounds) || !inside([x + radius, y, z + radius], this.bounds) ||
      this.cells.some(({origin: [a,b], active}) => !(allowActiveCell && active) &&
        x + radius >= a && x - radius < a + CELL_SIZE && z + radius >= b && z - radius < b + CELL_SIZE) ||
      this.job.blocks.some(({ position }) => near(position, x, z, radius))) return false;
    if (!existing) {
      for (let a = x - radius; a <= x + radius; a++) for (let b = z - radius; b <= z + radius; b++) {
        if (parcelAt(this.state, a, b)) return false;
      }
    }
    return true;
  }

  private *sites(radius: number, footing: ReadonlySet<string> = quarrySurface, allowActiveCell = false) {
    const [x, y, z] = coords(this.bot.entity.position);
    for (let r = 2; r <= 40; r += 2) for (const d of sides) {
      for (let shift = -r; shift < r; shift += 4) {
        const p: Position = [x + d[0] * r + d[2] * shift, y, z + d[2] * r - d[0] * shift];
        if (!this.available(p, radius, false, allowActiveCell)) continue;
        for (let dy = 2; dy >= -4; dy--) {
          const q = up(p, dy);
          if (footing.has(this.name(q) ?? "") && this.name(up(q)) === "air") yield q;
        }
      }
    }
  }

  private async station(item: "crafting_table" | "furnace") {
    if (!this.inventory()[item]) return this.supply(item);
    this.phase = "station";
    const candidates: Position[] = [];
    for (const support of this.sites(0, ground, item === "crafting_table")) {
      if (this.at(support)?.boundingBox !== "block") continue;
      candidates.push(support);
      if (candidates.length === 4) break;
    }
    check(candidates.length);
    const support = candidates[((this.watch.attempt?.turns ?? 1) - 1) % candidates.length];
    const p = up(support);
    await this.place(p, item, support);
    this.state[item] = p;
    this.save();
  }

  private async charcoal() {
    const p = this.state.furnace;
    if (!p) return this.station("furnace");
    const block = await this.reach(p);
    check(block.name === "furnace");
    const furnace = await this.interaction(() => this.bot.openFurnace(block));
    try {
      await this.permit(p);
      check(this.name(p) === "furnace");
      if (furnace.outputItem()) {
        check(furnace.outputItem().name === "charcoal");
        await this.interaction(() => furnace.takeOutput());
        return;
      }
      const input = furnace.inputItem();
      check(!input || input.name.endsWith("_log"));
      if (input && (furnace.fuel > 0 || furnace.fuelItem() || this.at(p)?.getProperties().lit === true)) return;
      const log = this.bot.inventory.items().find(i => wood.test(i.name) && i.name.endsWith("_log"));
      const fuel = this.bot.inventory.items().find(i => wood.test(i.name) && i.name.endsWith("_planks")) ?? log;
      if (!input && log) return await this.interaction(() => furnace.putInput(log.type, null, 1));
      if (input && fuel) return await this.interaction(() => furnace.putFuel(fuel.type, null, 1));
    } finally { await furnace.close(); }
    await this.harvest();
  }

  private tool(kind: "axe" | "pickaxe") {
    return this.bot.inventory.items().find(i => new RegExp(`^(wooden|stone|iron|diamond|netherite)_${kind}$`).test(i.name))?.name;
  }

  private *quarrySites(): Iterable<SnapshotBounds> {
    for (const [radius, layers] of [[7,6], [3,3], [2,2]]) {
      let surveyed = 0;
      for (const [x, y, z] of this.sites(radius, radius === 7 ? quarrySurface : mineable)) {
        if (++surveyed > 96) break;
        if (y - layers < this.bounds.min[1]) continue;
        const parcel: SnapshotBounds = {
          world: this.bounds.world, min: [x-radius, y-layers, z-radius], max: [x+radius, y, z+radius]
        };
        if (this.state.quarryCooldowns?.some(({corner, until}) =>
          until > Date.now() && near(corner, parcel.min[0], parcel.min[2], 2))) continue;
        const surface = planQuarryTerraces(parcel, this.bounds).filter(p => p[1] === y);
        const valid = surface.every(p => {
          const top = this.at(up(p));
          return mineable.has(this.name(p) ?? "") && mineable.has(this.name(up(p,-1)) ?? "") &&
            top && (top.name === "air" || plants.has(top.name) &&
              (!top.name.endsWith("_leaves") || top.getProperties().persistent === false));
        });
        if (valid) yield parcel;
      }
    }
  }

  private async mine() {
    const pick = this.tool("pickaxe");
    this.phase = "quarry-tool";
    if (!pick) return this.supply(this.inventory().cobblestone >= 3 ? "stone_pickaxe" : "wooden_pickaxe");
    const quarries = this.state.quarries;
    let quarry = quarries.at(-1);
    this.phase = "quarry-survey";
    if (!quarry || quarry.cursor === planQuarryTerraces(quarry.parcel, this.bounds, quarry.entrance).length) {
      check(quarries.length < 8);
      const candidates: { parcel: SnapshotBounds; first: Position; entrance: number }[] = [];
      let parcels = 0;
      for (const parcel of this.quarrySites()) {
        for (const entrance of [0, 1, 2, 3]) {
          const first = planQuarryTerraces(parcel, this.bounds, entrance)[0];
          if (sides.every(s => mineable.has(this.name(add(first, s)) ?? ""))) candidates.push({ parcel, first, entrance });
        }
        if (++parcels === 8) break;
      }
      check(candidates.length);
      const position = this.bot.entity.position;
      const distance = ({first}: typeof candidates[number]) => this.vector(first).offset(.5,.5,.5).distanceTo(position);
      candidates.sort((a,b) => distance(a) - distance(b));
      const candidate = this.state.quarryCandidate ?? 0;
      const { parcel, first, entrance } = candidates[candidate % candidates.length];
      this.state.quarryCandidate = (candidate + 1) % candidates.length;
      this.save();
      this.phase = "quarry-access";
      const block = await this.reach(first, first, "dig");
      check(mineable.has(block.name));
      quarry = { parcel, cursor: 0, entrance };
      quarries.push(quarry);
      this.save();
    }
    check(quarry);
    this.phase = "quarry-parcel";
    const path = planQuarryTerraces(quarry.parcel, this.bounds, quarry.entrance);
    const { min, max } = quarry.parcel;
    const radius = Math.max(max[0] - min[0], max[2] - min[2]) / 2;
    check(this.available([(min[0] + max[0]) / 2, max[1], (min[2] + max[2]) / 2], radius, true));
    const p = path[quarry.cursor];
    check(p && this.available(p, 0, true));
    const name = this.name(p);
    if (name === "air" && quarry.digging) {
      this.phase = "quarry-drop";
      quarry.cursor++;
      delete quarry.digging;
      this.save();
      await this.collect(p);
      return;
    }
    this.phase = "quarry-guard";
    check(name && mineable.has(name));
    check(!quarry.digging || quarry.digging === name);
    const above = this.name(up(p));
    if (above && plants.has(above)) {
      this.phase = "quarry-clear";
      return this.dig(up(p), above);
    }
    const safe = () => this.name(up(p)) === "air" && mineable.has(this.name(up(p, -1)) ?? "") &&
      sides.every(s => {
        const q = add(p, s);
        return mineable.has(this.name(q) ?? "") ||
          this.name(q) === "air" && path.slice(0, quarry.cursor).some(v => String(q) === String(v));
      });
    check(safe());
    quarry.digging = name;
    this.save();
    const soil = name === "dirt" || name === "grass_block";
    this.phase = "quarry-dig";
    try { await this.dig(p, name, soil ? undefined : pick, safe); }
    catch (error) {
      this.live();
      if (error instanceof Unreachable && quarry.cursor === 0 && this.name(p) === name) {
        const now = Date.now();
        this.state.quarryCooldowns = [...(this.state.quarryCooldowns ?? [])
          .filter(c => c.until > now).slice(-15), { corner: quarry.parcel.min, until: now + 300_000 }];
        quarries.pop();
        this.save();
        console.info("Architect untouched quarry released");
      }
      throw error;
    }
    quarry.cursor++;
    delete quarry.digging;
    this.save();
    if (!soil) {
      this.phase = "quarry-drop";
      await this.collect(p);
    }
  }

  private naturalTree(root: Position, species: string) {
    if (!saplingSoils.has(this.name(up(root, -1)) ?? "")) return;
    let height = 0;
    while (height < maxTreeHeight && this.name(up(root, height)) === `${species}_log`) {
      const p = up(root, height);
      if (this.at(p)?.getProperties().axis !== "y" || !this.treeSafe(p, species, height === 0)) return;
      height++;
    }
    const top = this.at(up(root, height));
    if (height >= 3 && top?.name === `${species}_leaves` && top.getProperties().persistent === false) return height;
  }

  private treeSafe(p: Position, species: string, root: boolean) {
    const naturalAir = (point: Position) => {
      const b = this.at(point);
      return b && (b.name === "air" || (b.name.endsWith("_leaves")
        ? b.name === `${species}_leaves` && b.getProperties().persistent === false : plants.has(b.name)));
    };
    return sides.every(s => {
      const neighbor = add(p, s);
      return naturalAir(neighbor) || root && saplingSoils.has(this.name(neighbor) ?? "") &&
        saplingSoils.has(this.name(up(neighbor, -1)) ?? "") && naturalAir(up(neighbor));
    });
  }

  private async harvest(wanted?: string) {
    this.phase = "grove";
    const grove = this.state.grove;
    const match = (species: string) => !wanted || wanted === species;
    let attempts = 0;
    const failures = new Set<"claim" | "path" | "sight" | "dig" | "other">();
    const record = (error: unknown) => failures.add(error instanceof ClaimUnavailable ? "claim" :
      error instanceof SightUnavailable ? "sight" : error instanceof Unreachable ? "path" :
        error instanceof DigFailure ? "dig" : "other");
    const tryTree = async (tree: Tree, register = false) => {
      this.live();
      attempts++;
      const { root, species } = tree;
      const now = Date.now();
      this.state.groveCooldowns = [...(this.state.groveCooldowns ?? [])
        .filter(c => c.until > now && String(c.root) !== String(root)).slice(-63), { root, until: now + 300_000 }];
      this.save();
      try {
        if (register) {
          await this.permit(root);
          grove.push(tree);
          this.save();
        }
        await this.cut(tree);
        tree.planted = false;
        this.state.groveCooldowns = this.state.groveCooldowns.filter(c => String(c.root) !== String(root));
        this.save();
        return true;
      } catch (error) {
        this.live();
        record(error);
        if (register && grove.at(-1) === tree && this.name(root) === `${species}_log`) {
          grove.pop();
          this.save();
        }
        return false;
      }
    };
    for (const tree of grove) {
      if (attempts >= 4) break;
      if (!tree.planted || !match(tree.species) || this.coolingGrove(tree.root)) continue;
      const height = this.naturalTree(tree.root, tree.species);
      if (height) {
        tree.height = height;
        if (await tryTree(tree)) return;
      }
    }
    check(grove.length < 64);
    const names = ["oak", "birch", "spruce", "cherry", "acacia", "jungle"].filter(match);
    const matching = names.flatMap(n => this.bot.registry.blocksByName[`${n}_log`]?.id ?? []);
    check(matching.length);
    const points = this.bot.findBlocks({ matching, maxDistance: 40, count: 1024 });
    const rejected = new Set<"reserved" | "cooldown" | "shape">();
    for (const point of points) {
      if (attempts >= 4 || grove.length >= 64) break;
      const root = coords(point);
      if (this.coolingGrove(root)) { rejected.add("cooldown"); continue; }
      if (!this.available(root, 3, false, true)) { rejected.add("reserved"); continue; }
      const species = this.name(root)?.replace(/_log$/, "");
      if (!species || !names.includes(species)) continue;
      const height = this.naturalTree(root, species);
      if (!height) { rejected.add("shape"); continue; }
      if (await tryTree({ root, species, height, planted: false }, true)) return;
    }
    if (attempts) this.phase = "grove-access";
    else {
      if (!points.length) console.warn("Architect grove search no-logs");
      for (const reason of rejected) console.warn(`Architect grove search ${reason}`);
    }
    for (const reason of failures) console.warn(`Architect harvest failure (${reason})`);
    throw new Error("No available grove");
  }

  private coolingGrove(root: Position) {
    return this.state.groveCooldowns?.some(c => c.until > Date.now() && String(c.root) === String(root));
  }

  private async cut(tree: Tree) {
    const { root, species, height } = tree;
    check(this.available(root, 3, true, true));
    for (let i = 0; i < height; i++) {
      const p = up(root, i);
      if (this.name(p) === "air") continue;
      try {
        await this.dig(p, `${species}_log`, this.tool("axe"), () => this.treeSafe(p, species, i === 0) &&
          ["air", `${species}_log`, `${species}_leaves`].includes(this.name(up(p)) ?? ""), true);
      } catch (error) {
        if (!(error instanceof SightUnavailable) || !await this.clearGroveSight(tree, p)) throw error;
        return;
      }
      if (i === height - 1) this.deferReplant(tree);
      return;
    }
  }

  private async clearGroveSight({root, species, height}: Tree, trunk: Position) {
    const eye = this.bot.entity.position.offset(0, 1.6, 0);
    const leaf = this.firstBlockOnRay(eye, this.vector(trunk).offset(.5, .5, .5));
    if (!leaf || !near(root, leaf[0], leaf[2], 3) || leaf[1] < root[1] || leaf[1] > root[1] + height ||
      String(leaf) === String(up(root, height))) return false;
    const expected = `${species}_leaves`;
    const natural = () => this.name(leaf) === expected && this.at(leaf)?.getProperties().persistent === false;
    if (!natural()) return false;
    await this.dig(leaf, expected, undefined, natural);
    return true;
  }

  private deferReplant({ root, species }: Tree) {
    const task = { root, species, tries: 0 };
    this.state.pending_replants.push(task);
    this.save();
    return task;
  }

  private async tend() {
    if (!this.state.grove.length || (this.state.tendRetryAt ?? 0) > Date.now()) return false;
    // A maintenance turn interrupted by the lease must not consume the next build turn too.
    this.live();
    this.state.tendRetryAt = Date.now() + 60_000;
    this.save();
    let failures = 0;
    try {
      for (const tree of this.state.grove) {
        if (this.coolingGrove(tree.root)) continue;
        try {
          if (await this.tendTree(tree)) return true;
        } catch {
          this.live();
          if (++failures >= 2) break;
        }
      }
      return false;
    } finally {
      this.live();
      delete this.state.tendRetryAt;
      this.save();
    }
  }

  private async tendTree(tree: Tree) {
    const { root, species, height } = tree;
    if (!this.at(root)) return false;
    const seed = `${species}_sapling`;
    const pending = this.state.pending_replants;
    let task = pending.find(r => String(r.root) === String(root));
    const done = () => {
      tree.planted = true;
      if (task) pending.splice(pending.indexOf(task), 1);
      this.save();
    };
    if (this.name(root) === seed) {
      if (!tree.planted || task) done();
      return false;
    }
    if (tree.planted || !this.available(root, 3, true, true)) return false;
    if (!task && Array.from({ length: height }, (_, i) => this.name(up(root, i))).includes(`${species}_log`)) {
      await this.cut(tree);
      return true;
    }
    if (this.name(root) !== "air") return false;
    task ??= this.deferReplant(tree);
    if (this.inventory()[seed]) {
      if (task.retryAt && Date.now() < task.retryAt) return false;
      task.retryAt = Date.now() + 60_000;
      this.save();
      check(saplingSoils.has(this.name(up(root, -1)) ?? ""));
      await this.place(root, seed, up(root, -1));
      done();
      return true;
    }
    if (task.tries >= 4) return false;
    task.tries++;
    this.save();
    const drop = Object.values(this.bot.entities).find(e => e.name === "item" &&
      near(root, e.position.x, e.position.z, 3) && Math.abs(root[1] - e.position.y) <= 2 &&
      [seed, `${species}_log`].includes(e.getDroppedItem()?.name ?? "") &&
      this.name(coords(e.position)) === "air" && this.at(up(coords(e.position), -1))?.boundingBox === "block");
    if (drop) {
      await this.collect(coords(drop.position));
      return true;
    }
    const leaf = this.bot.findBlocks({
      point: this.vector(root), matching: this.bot.registry.blocksByName[`${species}_leaves`].id,
      maxDistance: 6, count: 64
    }).map(coords).find(p => near(root, p[0], p[2], 3) && p[1] > root[1] &&
      p[1] <= root[1] + height + 1 && this.at(p)?.getProperties().persistent === false);
    if (!leaf) return false;
    await this.dig(leaf, `${species}_leaves`, undefined, () => this.at(leaf)?.getProperties().persistent === false);
    return true;
  }
}
