import { createRequire } from "node:module";
import { setImmediate } from "node:timers/promises";
import type { Bot } from "mineflayer";
import type { Position, SnapshotBounds } from "@festas/shared";
import { CLEARABLE } from "./project-site.js";

const { goals, Movements, pathfinder } = createRequire(import.meta.url)("mineflayer-pathfinder") as typeof import("mineflayer-pathfinder");
export const sides: Position[] = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
const faces: Position[] = [...sides, [0, 1, 0], [0, -1, 0]];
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
export class SightUnavailable extends Unreachable {}
export class ClaimUnavailable extends Error {}
export class DigFailure extends Error {}
export class EquipmentUnavailable extends Error {}
export class SurvivalInactive extends Error {}
export class InteractionExpired extends Error {}

const unsafeFooting = new Set(["water", "lava", "powder_snow"]);

/** The pathfinder can only walk. All mutations go through an explicit live check. */
export class SurvivalActions {
  protected deadline = Infinity;
  constructor(protected readonly bot: Bot, protected readonly bounds: SnapshotBounds,
    private readonly allowed: (p: Position) => Promise<boolean>, private readonly active: () => boolean) {}

  protected live() {
    if (!(Date.now() < this.deadline && this.active() && this.bot.game.gameMode === "survival" && this.bot.health > 0 &&
      inside(coords(this.bot.entity.position), this.bounds))) throw new SurvivalInactive();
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
      if (!this.at(p) || await Promise.race([this.allowed(p).catch(() => false), new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), Math.min(5000, this.deadline - start));
      })]) !== true || Date.now() - start >= 5000) throw new ClaimUnavailable();
    } finally { clearTimeout(timer); }
    this.live();
    if (!this.at(p) || Object.values(this.bot.entities).some(e => e.type === "player" && e !== this.bot.entity &&
      (this.bot.entity.id === undefined || e.id !== this.bot.entity.id) &&
      e.position.distanceTo(this.vector(p).offset(.5, .5, .5)) < 2)) throw new ClaimUnavailable();
  }

  /** Mineflayer's window-open and craft promises can otherwise wait past the lease. */
  protected async interaction<T>(action: () => Promise<T>): Promise<T> {
    this.live();
    const start = Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      return await Promise.race([action(), new Promise<never>((_, reject) => {
        timer = setInterval(() => {
          try {
            this.live();
            if (Date.now() - start >= 10_000) throw new InteractionExpired();
          } catch (error) {
            // A timeout alone cannot cancel outstanding window clicks on this connection.
            reject(error);
            this.bot.end("Survival interaction interrupted");
          }
        }, 250);
      })]);
    } finally { clearInterval(timer); }
  }

  private movements() {
    const bot = this.bot;
    if (!bot.pathfinder) pathfinder(bot);
    const m = new Movements(bot);
    m.canDig = m.allow1by1towers = m.canOpenDoors = m.allowParkour = m.allowSprinting = false;
    m.infiniteLiquidDropdownDistance = false;
    // Pathfinder measures from the feet to the top solid block's Y, not the landing feet.
    m.maxDropDown = 3;
    m.scafoldingBlocks = [];
    m.placeCost = Infinity;
    m.exclusionAreasStep.push(b => b.position && inside(coords(b.position), this.bounds) &&
      !unsafeFooting.has(b.name) ? 0 : 100);
    return m;
  }

  private async search(m: InstanceType<typeof Movements>, goal: InstanceType<typeof goals.Goal>, range?: number) {
    for (const { result } of this.bot.pathfinder.getPathFromTo(m, this.bot.entity.position, goal, {
      timeout: 1000, tickTimeout: 20, optimizePath: false, ...(range === undefined ? {} : { searchRadius: range })
    })) {
      // Pathfinder's declarations omit the intermediate status yielded at the tick deadline.
      if (String(result.status) === "partial") {
        await setImmediate();
        this.live();
        continue;
      }
      return result;
    }
    throw new Unreachable();
  }

  private async walk(goal: InstanceType<typeof goals.Goal>) {
    const bot = this.bot;
    const m = this.movements();
    const result = await this.search(m, goal);
    if (result.status !== "success" || result.path.length > 96) throw new Unreachable();
    if (!result.path.every(n => inside(coords(n), this.bounds) && !n.toBreak.length && !n.toPlace.length))
      throw new Unreachable();
    if (result.path.some(n => unsafeFooting.has(this.name(coords(n)) ?? ""))) throw new Unreachable();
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

  async travelToward(target: Position) {
    check(inside(target, this.bounds));
    const result = await this.search(this.movements(), new goals.GoalBlock(...target), 24);
    const distance = ([x,y,z]: Position) => Math.hypot(x-target[0], y-target[1], z-target[2]);
    const initial = distance(coords(this.bot.entity.position));
    // A search ending at unloaded terrain can still return a path to its best reachable node.
    const point = result.path.slice(0, 24).map(coords).reverse()
      .find(p => this.canStand(p) && distance(p) < initial - 1);
    if (!point) throw new Unreachable();
    await this.stand(point);
  }

  private passable(p: Position) {
    const block = this.at(p);
    return block && (block.name === "air" || block.boundingBox === "empty" && CLEARABLE.has(block.name));
  }

  private canStand(p: Position) {
    return this.passable(p) && this.passable(up(p)) && this.at(up(p, -1))?.boundingBox === "block";
  }

  roadStance(road: Position): Position | undefined {
    // The survey stores the position of the future road block, not the bot's feet.
    return [road, up(road)].find(point => this.canStand(point));
  }

  approachStances(target: Position): Position[] {
    const [x,y,z] = coords(this.bot.entity.position);
    const dx = target[0] - x, dz = target[2] - z;
    const distance = Math.hypot(dx, dz);
    if (distance < 3) return [];
    const vx = dx / distance, vz = dz / distance;
    const candidates: Position[] = [];
    for (const step of [Math.min(16, distance), Math.min(8, distance), Math.min(4, distance)]) {
      for (const side of [0, -4, 4, -8, 8]) {
        const px = Math.round(x + step * vx - side * vz);
        const pz = Math.round(z + step * vz + side * vx);
        if (Math.hypot(target[0] - px, target[2] - pz) >= distance - 1) continue;
        const point = [0, 1, -1, 2, -2, 3, -3, 4, -4].map(dy => [px,y+dy,pz] as Position)
          .find(p => this.canStand(p));
        if (point && !candidates.some(p => String(p) === String(point))) candidates.push(point);
      }
    }
    return candidates;
  }

  detourStances(target: Position): Position[] {
    const here = coords(this.bot.entity.position);
    const distance = ([x,,z]: Position) => Math.hypot(x-target[0], z-target[2]);
    const initial = distance(here);
    const candidates: Position[] = [];
    for (const step of [2, 4]) {
      for (const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]]) {
        const point = [0, -1, 1, -2, 2].map(dy => add(here, [dx*step,dy,dz*step]))
          .find(p => this.canStand(p));
        if (point && distance(point) >= initial - 1) candidates.push(point);
      }
    }
    return candidates.sort((a,b) => distance(a) - distance(b));
  }

  protected async stand(p: Position) {
    await this.permit(p);
    if (!this.canStand(p)) throw new Unreachable();
    await this.walk(new goals.GoalBlock(...p));
    if (String(coords(this.bot.entity.position)) !== String(p)) throw new Unreachable();
  }

  protected firstBlockOnRay(eye: Bot["entity"]["position"], target: Bot["entity"]["position"]): Position | undefined {
    const toward = target.minus(eye);
    const hit = this.bot.world?.raycast(eye, toward.clone().normalize(), toward.norm());
    // The synchronous implementation returns a Block, not the iterator result in its typings.
    const point = hit && typeof hit === "object" && "position" in hit ? hit.position : undefined;
    if (point && typeof point === "object" && "x" in point && "y" in point && "z" in point &&
      typeof point.x === "number" && typeof point.y === "number" && typeof point.z === "number")
      return coords({x: point.x, y: point.y, z: point.z});
  }

  private digFace(p: Position, eye: Bot["entity"]["position"]) {
    const position = this.vector(p);
    const center = position.offset(.5, .5, .5);
    const offset = eye.minus(center);
    for (const [x,y,z] of faces) {
      if (offset.x*x + offset.y*y + offset.z*z <= .5) continue;
      const point = this.firstBlockOnRay(eye, center.offset(x*.49,y*.49,z*.49));
      if (point && point.every((coordinate, axis) => coordinate === p[axis])) return this.vector([x,y,z]);
    }
  }

  protected async reach(p: Position, target = p, mode: "use" | "dig" | "clear" = "use", approachOccluded = false) {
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
        (mode !== "use" || Math.abs(feet.x - target[0] - .5) > .81 || Math.abs(feet.z - target[2] - .5) > .81) &&
        (this.bot.canSeeBlock(b) || mode !== "use" && this.digFace(p, eye) ||
          mode === "clear" && CLEARABLE.has(b.name) && unobstructed(eye));
    };
    if (!visible()) {
      const candidates = [];
      const occluded: Position[] = [];
      for (let dy = -5; dy <= 1; dy++) for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) {
        if (mode === "use" && dx === 0 && dz === 0) continue;
        const feet = add(target, [dx, dy, dz]);
        const eye = this.vector(feet).offset(.5, 1.6, .5);
        if (eye.distanceTo(center) <= 4.2 && this.canStand(feet)) {
          if (unobstructed(eye) || mode !== "use" && this.digFace(p, eye)) candidates.push(new goals.GoalBlock(...feet));
          else occluded.push(feet);
        }
      }
      if (candidates.length) await this.walk(new goals.GoalCompositeAny(candidates));
      else if (occluded.length) {
        const here = this.bot.entity.position;
        if (approachOccluded && here.offset(0, 1.6, 0).distanceTo(center) > 4.3) {
          // Reach a legal vantage before deciding which actual block occludes the trunk.
          const distance = (point: Position) => here.distanceTo(this.vector(point).offset(.5, 0, .5));
          occluded.sort((a,b) => distance(a) - distance(b));
          await this.stand(occluded[0]);
        } else throw new SightUnavailable();
      } else throw new Unreachable();
    }
    await this.permit(p);
    if (!visible()) throw new SightUnavailable();
    return this.at(p)!;
  }

  protected inventory() {
    const stock: Record<string, number> = {};
    for (const { name, count } of this.bot.inventory.items()) stock[name] = (stock[name] ?? 0) + count;
    return stock;
  }

  protected async equip(name: string) {
    this.live();
    if (this.bot.heldItem?.name === name) return;
    const items = this.bot.inventory.items().filter(i => i.name === name);
    const hotbar = this.bot.inventory.hotbarStart;
    const item = items.find(i => i.slot >= hotbar && i.slot < hotbar + 9) ?? items[0];
    if (!item) throw new EquipmentUnavailable();
    try { await this.interaction(() => this.bot.equip(item, "hand")); }
    catch (error) {
      if (error instanceof SurvivalInactive || error instanceof InteractionExpired) throw error;
      throw new EquipmentUnavailable();
    }
    this.live();
    if (this.bot.heldItem?.name !== name) throw new EquipmentUnavailable();
  }

  protected async dig(p: Position, expected: string, tool?: string, safe?: () => boolean, approachOccluded = false) {
    if (tool) await this.equip(tool);
    const b = await this.reach(p, p, CLEARABLE.has(expected) ? "clear" : "dig", approachOccluded);
    try {
      check(b.name === expected && b.diggable && this.bot.canDigBlock(b) && (!tool || this.bot.heldItem?.name === tool));
      if (expected.endsWith("_leaves")) check(b.getProperties().persistent === false);
      check(!safe || safe());
      const face = this.digFace(p, this.bot.entity.position.offset(0, 1.6, 0));
      const started = Date.now();
      const guard = setInterval(() => {
        try { this.live(); check(Date.now() - started < 10_000); } catch { this.bot.stopDigging(); }
      }, 200);
      try { await this.interaction(() => face ? this.bot.dig(b, true, face) : this.bot.dig(b)); } finally { clearInterval(guard); }
      this.live();
      check(this.name(p) === "air");
    } catch (error) {
      if (error instanceof SurvivalInactive || error instanceof InteractionExpired) throw error;
      throw new DigFailure();
    }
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
