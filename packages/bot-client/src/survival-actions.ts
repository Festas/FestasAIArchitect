import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import type { Position, SnapshotBounds } from "@festas/shared";
import { CLEARABLE } from "./project-site.js";

const { goals, Movements, pathfinder } = createRequire(import.meta.url)("mineflayer-pathfinder") as typeof import("mineflayer-pathfinder");
export const sides: Position[] = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
export function add([x, y, z]: Position, [dx, dy, dz]: Position): Position {
  return [x + dx, y + dy, z + dz];
}
export function up([x, y, z]: Position, n = 1): Position { return [x, y + n, z]; }
export function coords({ x, y, z }: { x: number; y: number; z: number }): Position {
  return [Math.floor(x), Math.floor(y), Math.floor(z)];
}
export function check(value: unknown): asserts value {
  if (!value) throw new Error("Survival precondition not met");
}
export function inside(p: Position, bounds: SnapshotBounds) {
  return p.length === 3 && p.every((v, i) => Number.isSafeInteger(v) && v >= bounds.min[i] && v <= bounds.max[i]);
}

export class Unreachable extends Error {}
export class ClaimUnavailable extends Error {}

/** The pathfinder can only walk. All mutations go through an explicit live check. */
export class SurvivalActions {
  protected deadline = Infinity;
  constructor(protected readonly bot: Bot, protected readonly bounds: SnapshotBounds,
    private readonly allowed: (p: Position) => Promise<boolean>, private readonly active: () => boolean) {}

  protected live() {
    check(Date.now() < this.deadline && this.active() && this.bot.game.gameMode === "survival" && this.bot.health > 0 &&
      inside(coords(this.bot.entity.position), this.bounds));
  }

  protected vector([x, y, z]: Position) {
    const v = this.bot.entity.position;
    return v.offset(x - v.x, y - v.y, z - v.z);
  }

  protected at(p: Position) {
    return inside(p, this.bounds) ? this.bot.blockAt(this.vector(p)) : null;
  }

  protected name(p: Position) { return this.at(p)?.name; }

  protected async permit(p: Position) {
    this.live();
    const start = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!this.at(p) || await Promise.race([this.allowed(p), new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), Math.min(5000, this.deadline - start));
      })]) !== true || Date.now() - start >= 5000) throw new ClaimUnavailable();
    } finally { clearTimeout(timer); }
    this.live();
    check(this.at(p) && !Object.values(this.bot.entities).some(e =>
      e.type === "player" && e !== this.bot.entity && e.position.distanceTo(this.vector(p).offset(.5, .5, .5)) < 2));
  }

  /** Mineflayer's window-open and craft promises can otherwise wait past the lease. */
  protected async interaction<T>(action: () => Promise<T>): Promise<T> {
    this.live();
    const start = Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      return await Promise.race([action(), new Promise<never>((_, reject) => {
        timer = setInterval(() => {
          try { this.live(); check(Date.now() - start < 10_000); } catch (error) {
            // A timeout alone cannot cancel outstanding window clicks on this connection.
            reject(error);
            this.bot.end("Survival interaction interrupted");
          }
        }, 250);
      })]);
    } finally { clearInterval(timer); }
  }

  private async walk(goal: InstanceType<typeof goals.Goal>) {
    const bot = this.bot;
    if (!bot.pathfinder) pathfinder(bot);
    const m = new Movements(bot);
    m.canDig = m.allow1by1towers = m.canOpenDoors = m.allowParkour = m.allowSprinting = false;
    m.infiniteLiquidDropdownDistance = false;
    m.maxDropDown = 1;
    m.scafoldingBlocks = [];
    m.placeCost = Infinity;
    m.exclusionAreasStep.push(b => inside(coords(b.position), this.bounds) && !["water", "lava", "powder_snow"].includes(b.name) ? 0 : 100);
    const path = bot.pathfinder.getPathTo(m, goal, 1000);
    if (path.status !== "success" || path.path.length > 96) throw new Unreachable();
    check(path.path.every(n => inside(coords(n), this.bounds) && !n.toBreak.length && !n.toPlace.length));
    bot.pathfinder.setMovements(m);
    const start = Date.now();
    let watchdog: ReturnType<typeof setInterval> | undefined;
    try {
      await Promise.race([bot.pathfinder.goto(goal).catch(() => {
        this.live();
        throw new Unreachable();
      }), new Promise<never>((_, reject) => {
        watchdog = setInterval(() => {
          try {
            this.live();
            // Leave time in the executor lease for the fallback and its fresh claim checks.
            if (Date.now() - start >= 15_000) throw new Unreachable();
          } catch (error) { reject(error); }
        }, 250);
      })]);
      this.live();
    } finally {
      clearInterval(watchdog);
      bot.pathfinder.setGoal(null);
    }
  }

  protected async collect(p: Position) {
    await this.permit(p);
    check(this.name(p) === "air" && this.at(up(p, -1))?.boundingBox === "block");
    await this.walk(new goals.GoalBlock(...p));
  }

  async travel(p: Position) { await this.stand(p); }

  protected async stand(p: Position) {
    await this.permit(p);
    check(this.name(p) === "air" && this.name(up(p)) === "air" &&
      this.at(up(p, -1))?.boundingBox === "block");
    await this.walk(new goals.GoalBlock(...p));
    check(String(coords(this.bot.entity.position)) === String(p));
  }

  protected async reach(p: Position, target = p, clearing = false) {
    this.live();
    const center = this.vector(p).offset(.5, .5, .5);
    const unobstructed = (eye: typeof center) => {
      const toward = center.minus(eye);
      return !this.bot.world.raycast(eye, toward.clone().normalize(), toward.norm() - .01, block =>
        !block.position.equals(this.vector(p)) && block.boundingBox === "block");
    };
    const visible = () => {
      const feet = this.bot.entity.position;
      const eye = feet.offset(0, 1.6, 0);
      const b = this.at(p);
      return b && eye.distanceTo(center) <= 4.3 &&
        (clearing || Math.abs(feet.x - target[0] - .5) > .81 || Math.abs(feet.z - target[2] - .5) > .81) &&
        (this.bot.canSeeBlock(b) || clearing && b.boundingBox === "empty" && unobstructed(eye));
    };
    if (!visible()) {
      const candidates = [];
      const passable = (point: Position) => {
        const block = this.at(point);
        return block && (block.name === "air" || block.boundingBox === "empty" && CLEARABLE.has(block.name));
      };
      for (let dy = -5; dy <= 1; dy++) for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
        if (!clearing && dx === 0 && dz === 0) continue;
        const feet = add(target, [dx, dy, dz]);
        const eye = this.vector(feet).offset(.5, 1.6, .5);
        if (eye.distanceTo(center) <= 4.2 && passable(feet) && passable(up(feet)) &&
          this.at(up(feet, -1))?.boundingBox === "block" &&
          unobstructed(eye)) {
          candidates.push(new goals.GoalBlock(...feet));
        }
      }
      if (!candidates.length) throw new Unreachable();
      await this.walk(new goals.GoalCompositeAny(candidates));
    }
    await this.permit(p);
    if (!visible()) throw new Unreachable();
    return this.at(p)!;
  }

  protected inventory() {
    const stock: Record<string, number> = {};
    for (const { name, count } of this.bot.inventory.items()) stock[name] = (stock[name] ?? 0) + count;
    return stock;
  }

  protected async equip(name: string) {
    const item = this.bot.inventory.items().find(i => i.name === name);
    check(item);
    await this.interaction(() => this.bot.equip(item, "hand"));
    this.live();
    check(this.bot.heldItem?.name === name);
  }

  protected async dig(p: Position, expected: string, tool?: string, safe?: () => boolean) {
    if (tool) await this.equip(tool);
    const b = await this.reach(p, p, CLEARABLE.has(expected));
    check(b.name === expected && b.diggable && this.bot.canDigBlock(b) && (!tool || this.bot.heldItem?.name === tool));
    check(!safe || safe());
    const started = Date.now();
    const guard = setInterval(() => {
      try { this.live(); check(Date.now() - started < 10_000); } catch { this.bot.stopDigging(); }
    }, 200);
    try { await this.interaction(() => this.bot.dig(b)); } finally { clearInterval(guard); }
    this.live();
    check(this.name(p) === "air");
  }

  protected async place(p: Position, item: string, support: Position) {
    const before = this.name(support);
    check(before && this.name(p) === "air");
    await this.equip(item);
    await this.reach(support, p);
    const start = Date.now();
    await this.permit(p);
    const block = this.at(support);
    check(Date.now() - start < 5000 && block && block.name === before && block.boundingBox === "block" && this.name(p) === "air" &&
      this.bot.heldItem?.name === item && this.bot.canSeeBlock(block));
    if (item === "chest") check(sides.every(s => this.at(add(p, s)) && this.name(add(p, s)) !== "chest"));
    await this.interaction(() => this.bot.placeBlock(block, this.vector([p[0] - support[0], p[1] - support[1], p[2] - support[2]])));
    this.live();
    check(this.name(p) === item);
  }
}
