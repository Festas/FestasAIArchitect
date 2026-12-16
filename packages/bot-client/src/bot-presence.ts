import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
/** Minimal site shape shared by executor test jobs and architect builds. */
export interface PresenceSite {
  world: string;
  anchor: [number, number, number];
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

const MAX_SHORE_RADIUS = 24;
const MAX_JOB_DISTANCE = 64;
const STATUS_INTERVAL_MS = 5 * 60_000;
const PRESENCE_POLL_INTERVAL_MS = 30_000;
const MAX_CANDIDATES = 16;
const MAX_SHORE_PATH_NODES = 64;
const MAX_JOB_PATH_NODES = 128;
const SAFE_STATUS = "Ich schaue mir gerade eine Baustelle an.";
const unsafeSurfaceNames = new Set([
  "minecraft:cactus", "minecraft:fire", "minecraft:soul_fire", "minecraft:lava",
  "minecraft:magma_block", "minecraft:campfire", "minecraft:soul_campfire",
  "minecraft:powder_snow", "minecraft:sweet_berry_bush", "minecraft:wither_rose"
]);

const pathfinderModule = createRequire(import.meta.url)("mineflayer-pathfinder") as typeof import("mineflayer-pathfinder");
const { goals, Movements, pathfinder } = pathfinderModule;

export interface BotPresenceNavigation {
  isInWater(): boolean;
  findSafeDryBlock(radius: number): Promise<boolean>;
  visitJobSite(job: PresenceSite, maxDistance: number): Promise<boolean>;
  lookAtJob(job: PresenceSite): Promise<void>;
  stop(): void;
}

export interface BotPresenceControllerOptions {
  targetServer: string;
  getActiveJob: () => PresenceSite | undefined;
  navigation: BotPresenceNavigation;
  sendStatus: (message: string) => void;
  /** Fixed, non-privileged player command used once per connection when no shore is reachable. */
  sendRescueCommand?: () => void;
  now?: () => number;
}

export function createBotPresenceController(options: BotPresenceControllerOptions): {
  start: () => void;
  onRespawn: () => void;
  isNavigating: () => boolean;
  stop: () => void;
} {
  const now = options.now ?? Date.now;
  let enabled = false;
  let stopped = false;
  let busy = false;
  let lastStatusAt = Number.NEGATIVE_INFINITY;
  let rescueSent = false;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;

  const schedulePoll = (): void => {
    if (stopped || !enabled) return;
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      void visitActiveJob();
    }, PRESENCE_POLL_INTERVAL_MS);
  };

  const visitActiveJob = async (): Promise<void> => {
    if (stopped || !enabled || busy) return;
    busy = true;
    try {
      if (options.navigation.isInWater()) {
        const reached = await options.navigation.findSafeDryBlock(MAX_SHORE_RADIUS);
        if (options.navigation.isInWater()) {
          console.info("Pilot shore not found");
          if (!rescueSent && options.sendRescueCommand) {
            rescueSent = true;
            options.sendRescueCommand();
            console.info("Pilot sent spawn rescue");
          }
          return;
        }
        if (reached) console.info("Pilot reached shore");
      }

      let job: PresenceSite | undefined;
      try {
        job = options.getActiveJob();
      } catch {
        return;
      }
      if (!job || job.world !== options.targetServer) return;
      if (!await options.navigation.visitJobSite(job, MAX_JOB_DISTANCE)) return;
      await options.navigation.lookAtJob(job);
      const currentTime = now();
      if (currentTime - lastStatusAt >= STATUS_INTERVAL_MS) {
        options.sendStatus(SAFE_STATUS);
        lastStatusAt = currentTime;
      }
    } catch {
      // Presence is best-effort and must not interfere with reconnect or execution.
    } finally {
      busy = false;
      schedulePoll();
    }
  };

  return {
    start() {
      if (stopped || enabled) return;
      enabled = true;
      void visitActiveJob();
    },
    onRespawn() {
      if (enabled) void visitActiveJob();
    },
    isNavigating: () => busy,
    stop() {
      stopped = true;
      enabled = false;
      if (pollTimer) clearTimeout(pollTimer);
      options.navigation.stop();
    }
  };
}

export function createMineflayerPresenceNavigation(bot: Bot): BotPresenceNavigation {
  pathfinder(bot);
  const movements = new Movements(bot);
  movements.canDig = false;
  movements.canOpenDoors = false;
  movements.allow1by1towers = false;
  movements.allowParkour = false;
  movements.allowSprinting = false;
  movements.maxDropDown = 1;
  movements.placeCost = Number.POSITIVE_INFINITY;
  movements.scafoldingBlocks = [];
  bot.pathfinder.setMovements(movements);

  const findCandidates = (
    center: { x: number; y: number; z: number },
    radius: number,
    bounds?: PresenceSite["bounds"]
  ): Array<{ x: number; y: number; z: number; distance: number }> => {
    const candidates: Array<{ x: number; y: number; z: number; distance: number }> = [];
    const centerX = Math.floor(center.x);
    const centerY = Math.floor(center.y);
    const centerZ = Math.floor(center.z);
    const minY = bounds ? bounds.min[1] : centerY - 3;
    const maxY = bounds ? bounds.max[1] : centerY + 3;

    for (let dx = -radius; dx <= radius; dx += 1) {
      for (let dz = -radius; dz <= radius; dz += 1) {
        if (Math.hypot(dx, dz) > radius) continue;
        const x = centerX + dx;
        const z = centerZ + dz;
        for (let y = Math.max(minY, centerY - 3); y <= Math.min(maxY, centerY + 3); y += 1) {
          const feetY = y + 1;
          if (bounds && (
            x < bounds.min[0] || x > bounds.max[0] || y < bounds.min[1] || feetY + 1 > bounds.max[1] ||
            z < bounds.min[2] || z > bounds.max[2]
          )) continue;

          const support = bot.blockAt(bot.entity.position.offset(x + 0.5 - bot.entity.position.x,
            y + 0.5 - bot.entity.position.y, z + 0.5 - bot.entity.position.z));
          const feet = bot.blockAt(bot.entity.position.offset(x + 0.5 - bot.entity.position.x,
            feetY + 0.5 - bot.entity.position.y, z + 0.5 - bot.entity.position.z));
          const head = bot.blockAt(bot.entity.position.offset(x + 0.5 - bot.entity.position.x,
            feetY + 1.5 - bot.entity.position.y, z + 0.5 - bot.entity.position.z));
          if (!isSafeSurface(support) || !isClearBlock(feet) || !isClearBlock(head)) continue;
          candidates.push({ x, y: feetY, z, distance: Math.hypot(dx, y + 1 - center.y, dz) });
        }
      }
    }
    return candidates.sort((left, right) => left.distance - right.distance).slice(0, MAX_CANDIDATES);
  };

  const findReachable = (
    candidates: Array<{ x: number; y: number; z: number; distance: number }>,
    maxNodes: number,
    allowed: (x: number, y: number, z: number) => boolean
  ): { x: number; y: number; z: number } | undefined => {
    const origin = bot.entity.position;
    for (const candidate of candidates) {
      let path;
      try {
        path = bot.pathfinder.getPathTo(movements, new goals.GoalBlock(candidate.x, candidate.y, candidate.z), 1_000);
      } catch {
        continue;
      }
      if (path.status !== "success" || path.path.length > maxNodes ||
          !path.path.every(node => allowed(node.x, node.y, node.z))) continue;
      if (Math.hypot(origin.x - candidate.x, origin.y - candidate.y, origin.z - candidate.z) > maxNodes) continue;
      return candidate;
    }
    return undefined;
  };

  return {
    isInWater: () => {
      const entity = bot.entity;
      return !!entity && "isInWater" in entity && entity.isInWater === true;
    },
    async findSafeDryBlock(radius) {
      if (!bot.entity || !Number.isInteger(radius) || radius < 1 || radius > MAX_SHORE_RADIUS) return false;
      const origin = bot.entity.position;
      const candidate = findReachable(
        findCandidates(origin, radius),
        MAX_SHORE_PATH_NODES,
        (x, y, z) => Math.hypot(x - origin.x, y - origin.y, z - origin.z) <= radius + 1
      );
      if (!candidate) {
        bot.pathfinder.stop();
        return false;
      }
      try {
        await bot.pathfinder.goto(new goals.GoalBlock(candidate.x, candidate.y, candidate.z));
        return true;
      } catch {
        bot.pathfinder.stop();
        return false;
      }
    },
    async visitJobSite(job, maxDistance) {
      if (!bot.entity || !Number.isFinite(maxDistance) || maxDistance < 1 || maxDistance > MAX_JOB_DISTANCE) return false;
      const origin = bot.entity.position;
      if (Math.hypot(origin.x - job.anchor[0], origin.y - job.anchor[1], origin.z - job.anchor[2]) > maxDistance) {
        return false;
      }
      const candidate = findReachable(
        findCandidates({ x: job.anchor[0], y: job.anchor[1], z: job.anchor[2] }, 4, job.bounds),
        MAX_JOB_PATH_NODES,
        (x, y, z) =>
          x >= job.bounds.min[0] && x <= job.bounds.max[0] &&
          y >= job.bounds.min[1] && y <= job.bounds.max[1] &&
          z >= job.bounds.min[2] && z <= job.bounds.max[2]
      );
      if (!candidate) {
        bot.pathfinder.stop();
        return false;
      }
      if (Math.hypot(origin.x - candidate.x, origin.y - candidate.y, origin.z - candidate.z) <= 1.5) return true;
      try {
        await bot.pathfinder.goto(new goals.GoalBlock(candidate.x, candidate.y, candidate.z));
        return true;
      } catch {
        bot.pathfinder.stop();
        return false;
      }
    },
    async lookAtJob(job) {
      if (!bot.entity) return;
      const position = bot.entity.position;
      await bot.lookAt(position.offset(
        job.anchor[0] + 0.5 - position.x,
        job.anchor[1] + 1.5 - position.y,
        job.anchor[2] + 0.5 - position.z
      ), true);
    },
    stop() {
      bot.pathfinder.stop();
    }
  };
}

function isSafeSurface(block: ReturnType<Bot["blockAt"]>): boolean {
  return !!block && block.boundingBox === "block" && block.material !== "liquid" &&
    !block.isWaterlogged && !unsafeSurfaceNames.has(block.name);
}

function isClearBlock(block: ReturnType<Bot["blockAt"]>): boolean {
  return !!block && block.boundingBox === "empty" && block.material !== "liquid" &&
    !block.name.includes("water") && !block.name.includes("lava") && !unsafeSurfaceNames.has(block.name);
}
