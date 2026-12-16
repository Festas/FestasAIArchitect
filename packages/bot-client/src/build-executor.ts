import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { Bot } from "mineflayer";
import {
  SettlementBoundsSchema,
  TerrainSnapshotSchema,
  TestExecutionApprovalSchema,
  TestExecutorJobSchema,
  VolumeSnapshotSchema,
  isWithinSettlementBounds,
  materialForState,
  type ExecutorOperation,
  type SettlementBounds,
  type TestExecutionApproval,
  type TestExecutorJob
} from "@festas/shared";
import type { RedisBridgeClient } from "@festas/shared";
import type { ExecutorLease, BotDatabase } from "./database.js";

const LEASE_TTL_MS = 30_000;
const LEASE_RENEW_MS = 10_000;
const APPROVAL_MAX_AGE_MS = 15 * 60_000;
const ACTION_CONFIRM_TIMEOUT_MS = 5_000;
const ACTION_CONFIRM_POLL_MS = 100;
const ACTION_DELAY_MS = 1_000;
type Block = NonNullable<ReturnType<Bot["blockAt"]>>;
const pathfinderModule = createRequire(import.meta.url)("mineflayer-pathfinder") as typeof import("mineflayer-pathfinder");
const { goals, Movements, pathfinder } = pathfinderModule;

export interface ExecutorWorldObservation {
  world: string;
  state: string;
  claim: "allowed" | "protected" | "unknown";
  claimRevision: string;
  loaded: boolean;
  withinServerBounds: boolean;
  solid: boolean;
}

export interface ExecutorWorldReader {
  inspect(job: TestExecutorJob, position: readonly [number, number, number]): Promise<ExecutorWorldObservation>;
  checkPath(job: TestExecutorJob, positions: readonly (readonly [number, number, number])[]): Promise<void>;
}

export interface PhysicalExecutorActions {
  configure(
    job: TestExecutorJob,
    validatePath: (positions: readonly (readonly [number, number, number])[]) => Promise<void>,
    assertLease: () => void
  ): void;
  inventory(): Promise<Record<string, number>>;
  assertSurvival(): void;
  navigate(position: readonly [number, number, number]): Promise<void>;
  withdraw(depot: readonly [number, number, number], materials: Record<string, number>): Promise<void>;
  prepareTool(position: readonly [number, number, number], state: string): Promise<void>;
  place(
    position: readonly [number, number, number],
    support: readonly [number, number, number],
    state: string
  ): Promise<void>;
  removeScaffold(position: readonly [number, number, number]): Promise<void>;
  delay(milliseconds: number): Promise<void>;
}

export interface TestApprovalPolicy {
  testWorld: string;
  approvers: readonly string[];
  approvedPlans: Readonly<Record<string, string>>;
}

export interface BuildExecutorOptions {
  database: BotDatabase;
  world: ExecutorWorldReader;
  actions: PhysicalExecutorActions;
  approvalPolicy: TestApprovalPolicy;
  now?: () => Date;
}

export class BuildExecutor {
  private readonly owner = randomUUID();
  private readonly now: () => Date;
  private activeApprovalExpiresAt = Number.MAX_SAFE_INTEGER;

  constructor(private readonly options: BuildExecutorOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async execute(jobInput: unknown, approvalInput: unknown): Promise<void> {
    const job = TestExecutorJobSchema.parse(jobInput);
    const approval = TestExecutionApprovalSchema.parse(approvalInput);
    this.assertApproved(job, approval);
    const planJson = JSON.stringify(job);
    const nowMs = this.now().getTime();
    const approvalExpiresAt = Date.parse(approval.expiresAt);
    let lease = this.options.database.acquireExecutorLease(this.owner, nowMs, LEASE_TTL_MS);
    if (!lease) throw new Error("Another executor holds the active lease");
    try {
      this.options.database.saveExecutorJob(job.jobId, planJson, job.operations.length, lease, this.now());
    } catch (error) {
      this.options.database.releaseExecutorLease(lease, this.now().getTime());
      throw error;
    }

    this.activeApprovalExpiresAt = approvalExpiresAt;
    let leaseLost = false;
    const heartbeat = setInterval(() => {
      if (this.now().getTime() >= approvalExpiresAt) {
        leaseLost = true;
        return;
      }
      const renewed = this.options.database.renewExecutorLease(lease!, this.now().getTime(), LEASE_TTL_MS);
      if (!renewed) {
        leaseLost = true;
        return;
      }
      lease = renewed;
    }, LEASE_RENEW_MS);
    heartbeat.unref?.();

    try {
      this.options.actions.assertSurvival();
      this.options.actions.configure(job, async positions => {
        this.assertLease(lease!, leaseLost);
        const [minX, minY, minZ] = job.bounds.min;
        const [maxX, maxY, maxZ] = job.bounds.max;
        const checked = positions.flatMap(([x, y, z]) => [[x, y, z] as const, [x, y + 1, z] as const]);
        if (checked.length > 512 || checked.some(([x, y, z]) =>
          x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ)) {
          throw new Error("Navigation route exceeds approved job bounds");
        }
        await this.options.world.checkPath(job, checked);
        this.assertLease(lease!, leaseLost);
      }, () => this.assertLease(lease!, leaseLost));
      await this.reconcileBeforeResume(job, lease, () => leaseLost);
      await this.ensureMaterials(job, lease, () => leaseLost);
      for (const operation of job.operations) {
        this.assertLease(lease, leaseLost);
        this.options.actions.assertSurvival();
        const persisted = this.options.database.getExecutorOperation(job.jobId, operation.sequence);
        if (!persisted) throw new Error("Executor checkpoint is missing");
        if (persisted.state === "conflict") throw new Error("Conflicted executor job requires renewed approval");
        const observed = await this.inspectAllowed(job, operation.position, lease, leaseLost);
        if (persisted.state === "confirmed") {
          if (observed.state === operation.desiredAfter) continue;
          this.markConflict(job, operation, observed.state, lease);
        }
        if (observed.state === operation.desiredAfter) {
          this.options.database.setExecutorOperationState(
            job.jobId, operation.sequence, "confirmed", observed.state, lease, this.now()
          );
          continue;
        }
        if (observed.state !== operation.expectedBefore) {
          this.markConflict(job, operation, observed.state, lease);
        }
        if (operation.purpose !== "scaffold_removal") {
          const support = operation.support!;
          const supportObservation = await this.inspectAllowed(job, support, lease, leaseLost);
          if (!supportObservation.solid) {
            this.markConflict(job, operation, supportObservation.state, lease);
          }
          await this.options.actions.navigate(operation.position);
          this.assertLease(lease, leaseLost);
          this.options.actions.assertSurvival();
          const current = await this.inspectAllowed(job, operation.position, lease, leaseLost);
          if (current.state !== operation.expectedBefore) {
            if (current.state === operation.desiredAfter) {
              this.options.database.setExecutorOperationState(
                job.jobId, operation.sequence, "confirmed", current.state, lease, this.now()
              );
              continue;
            }
            this.markConflict(job, operation, current.state, lease);
          }
          const currentSupport = await this.inspectAllowed(job, support, lease, leaseLost);
          if (!currentSupport.solid) this.markConflict(job, operation, currentSupport.state, lease);
          this.options.database.setExecutorOperationState(
            job.jobId, operation.sequence, "intent", current.state, lease, this.now()
          );
          await this.options.actions.prepareTool(operation.position, operation.desiredAfter);
          this.assertLease(lease, leaseLost);
          await this.options.actions.place(operation.position, support, operation.desiredAfter);
        } else {
          await this.options.actions.navigate(operation.position);
          this.assertLease(lease, leaseLost);
          this.options.actions.assertSurvival();
          const current = await this.inspectAllowed(job, operation.position, lease, leaseLost);
          if (current.state !== operation.expectedBefore) {
            if (current.state === operation.desiredAfter) {
              this.options.database.setExecutorOperationState(
                job.jobId, operation.sequence, "confirmed", current.state, lease, this.now()
              );
              continue;
            }
            this.markConflict(job, operation, current.state, lease);
          }
          this.options.database.setExecutorOperationState(
            job.jobId, operation.sequence, "intent", current.state, lease, this.now()
          );
          await this.options.actions.prepareTool(operation.position, operation.expectedBefore);
          this.assertLease(lease, leaseLost);
          await this.options.actions.removeScaffold(operation.position);
        }

        const confirmed = await this.waitForState(job, operation, lease, () => leaseLost);
        this.options.database.setExecutorOperationState(
          job.jobId, operation.sequence, "confirmed", confirmed.state, lease, this.now()
        );
        await this.options.actions.delay(ACTION_DELAY_MS);
      }
      this.assertLease(lease, leaseLost);
      this.options.database.setExecutorJobState(job.jobId, "completed", lease, this.now());
    } catch (error) {
      try {
        this.options.database.setExecutorJobState(job.jobId, "paused", lease, this.now());
      } catch {
        // A successor may already own the lease; it alone may update durable job state.
      }
      throw error;
    } finally {
      clearInterval(heartbeat);
      this.options.database.releaseExecutorLease(lease, this.now().getTime());
      this.activeApprovalExpiresAt = Number.MAX_SAFE_INTEGER;
    }
  }

  private assertApproved(job: TestExecutorJob, approval: TestExecutionApproval): void {
    const approvedHash = Object.hasOwn(this.options.approvalPolicy.approvedPlans, job.jobId)
      ? this.options.approvalPolicy.approvedPlans[job.jobId]
      : undefined;
    const now = this.now().getTime();
    const approvedAt = Date.parse(approval.approvedAt);
    const expiresAt = Date.parse(approval.expiresAt);
    if (job.testOnly !== true || job.mode !== "HYBRID_DEPOT" ||
        job.world !== this.options.approvalPolicy.testWorld ||
        job.bounds.world !== this.options.approvalPolicy.testWorld ||
        approvedHash !== job.planHash ||
        approval.jobId !== job.jobId || approval.planHash !== job.planHash || approval.world !== job.world ||
        !this.options.approvalPolicy.approvers.includes(approval.approvedBy) ||
        !Number.isFinite(approvedAt) || !Number.isFinite(expiresAt) ||
        approvedAt > now || expiresAt <= now || expiresAt <= approvedAt ||
        expiresAt - approvedAt > APPROVAL_MAX_AGE_MS ||
        hashExecutorJob(job) !== job.planHash) {
      throw new Error("Test executor approval is invalid, expired, or not bound to this plan");
    }
  }

  private assertLease(lease: ExecutorLease, leaseLost: boolean): void {
    if (this.now().getTime() >= this.activeApprovalExpiresAt) {
      throw new Error("Test executor approval expired; execution stopped");
    }
    if (leaseLost || !this.options.database.isExecutorLeaseValid(lease, this.now().getTime())) {
      throw new Error("Executor lease was lost; execution stopped");
    }
  }

  private async reconcileBeforeResume(
    job: TestExecutorJob,
    lease: ExecutorLease,
    isLeaseLost: () => boolean
  ): Promise<void> {
    for (const operation of job.operations) {
      const persisted = this.options.database.getExecutorOperation(job.jobId, operation.sequence);
      if (!persisted) throw new Error("Executor checkpoint is missing");
      if (persisted.state === "conflict") throw new Error("Conflicted executor job requires renewed approval");
      const observed = await this.inspectAllowed(job, operation.position, lease, isLeaseLost());
      if (observed.state === operation.desiredAfter) {
        this.options.database.setExecutorOperationState(
          job.jobId, operation.sequence, "confirmed", observed.state, lease, this.now()
        );
        continue;
      }
      if (observed.state !== operation.expectedBefore || persisted.state === "confirmed") {
        this.markConflict(job, operation, observed.state, lease);
      }
      if (persisted.state === "intent") {
        this.options.database.setExecutorOperationState(
          job.jobId, operation.sequence, "pending", observed.state, lease, this.now()
        );
      }
      break;
    }
  }

  private async inspectAllowed(
    job: TestExecutorJob,
    position: readonly [number, number, number],
    lease: ExecutorLease,
    leaseLost: boolean
  ): Promise<ExecutorWorldObservation> {
    this.assertLease(lease, leaseLost);
    const observation = await this.options.world.inspect(job, position);
    this.assertLease(lease, leaseLost);
    if (observation.world !== job.world || observation.claimRevision !== job.claimRevision ||
        observation.claim !== "allowed" || !observation.loaded || !observation.withinServerBounds) {
      throw new Error("World, bounds, claim, or snapshot safety check failed");
    }
    return observation;
  }

  private async ensureMaterials(
    job: TestExecutorJob,
    lease: ExecutorLease,
    isLeaseLost: () => boolean
  ): Promise<void> {
    const required: Record<string, number> = {};
    for (const operation of job.operations) {
      if (operation.purpose === "scaffold_removal") continue;
      const state = this.options.database.getExecutorOperation(job.jobId, operation.sequence)?.state;
      if (state === undefined) throw new Error("Executor checkpoint is missing");
      if (state === "confirmed") continue;
      const { item, count } = materialForState(operation.desiredAfter);
      required[item] = (required[item] ?? 0) + count;
    }
    let inventory = await this.options.actions.inventory();
    const missing = () => Object.fromEntries(Object.entries(required)
      .map(([item, count]) => [item, Math.max(0, count - (inventory[item] ?? 0))] as const)
      .filter(([, count]) => count > 0));
    for (const depot of job.depotPositions) {
      const deficit = missing();
      if (Object.keys(deficit).length === 0) return;
      const chest = await this.inspectAllowed(job, depot, lease, isLeaseLost());
      if (!/^(?:minecraft:chest|minecraft:barrel)(?:\[|$)/.test(chest.state)) {
        throw new Error("Approved depot is not a chest or barrel");
      }
      this.options.actions.assertSurvival();
      await this.options.actions.navigate(depot);
      this.assertLease(lease, isLeaseLost());
      this.options.actions.assertSurvival();
      const currentDepot = await this.inspectAllowed(job, depot, lease, isLeaseLost());
      if (!/^(?:minecraft:chest|minecraft:barrel)(?:\[|$)/.test(currentDepot.state)) {
        throw new Error("Approved depot changed before interaction");
      }
      await this.options.actions.withdraw(depot, deficit);
      this.assertLease(lease, isLeaseLost());
      inventory = await this.options.actions.inventory();
    }
    if (Object.keys(missing()).length > 0) throw new Error("Depot and inventory do not contain the required materials");
  }

  private async waitForState(
    job: TestExecutorJob,
    operation: ExecutorOperation,
    lease: ExecutorLease,
    isLeaseLost: () => boolean
  ): Promise<ExecutorWorldObservation> {
    const deadline = this.now().getTime() + ACTION_CONFIRM_TIMEOUT_MS;
    while (this.now().getTime() < deadline) {
      const observation = await this.inspectAllowed(job, operation.position, lease, isLeaseLost());
      if (observation.state === operation.desiredAfter) return observation;
      if (observation.state !== operation.expectedBefore) {
        this.markConflict(job, operation, observation.state, lease);
      }
      await this.options.actions.delay(ACTION_CONFIRM_POLL_MS);
    }
    throw new Error("Server did not confirm the requested block state");
  }

  private markConflict(job: TestExecutorJob, operation: ExecutorOperation, state: string, lease: ExecutorLease): never {
    this.options.database.setExecutorOperationState(
      job.jobId, operation.sequence, "conflict", state, lease, this.now()
    );
    this.options.database.setExecutorJobState(job.jobId, "paused", lease, this.now());
    throw new Error("Live world state conflicts with the approved operation");
  }
}

export function hashExecutorJob(input: Omit<TestExecutorJob, "planHash"> | TestExecutorJob): string {
  const { planHash: _planHash, ...job } = input as TestExecutorJob;
  return createHash("sha256").update(canonicalJson(job)).digest("hex");
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`).join(",")}}`;
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("Executor job is not JSON serializable");
  return serialized;
}

export class PaperBridgeWorldReader implements ExecutorWorldReader {
  constructor(
    private readonly bridge: RedisBridgeClient,
    private readonly settlement: SettlementBounds,
    private readonly now: () => number = Date.now
  ) {
    SettlementBoundsSchema.parse(settlement);
  }

  async inspect(job: TestExecutorJob, position: readonly [number, number, number]): Promise<ExecutorWorldObservation> {
    const pointBounds = {
      world: job.world,
      min: [...position] as [number, number, number],
      max: [...position] as [number, number, number]
    };
    if (!isWithinSettlementBounds(pointBounds, this.settlement)) throw new Error("Position is outside server settlement bounds");
    const claimBounds = {
      world: job.world,
      min: [position[0], this.settlement.minY, position[2]] as [number, number, number],
      max: [position[0], this.settlement.maxY, position[2]] as [number, number, number]
    };
    const deadline = new Date(this.now() + 5_000).toISOString();
    const claimResponse = await this.bridge.request({
      schemaVersion: 1, requestId: randomUUID(), deadline, operation: "claims", bounds: claimBounds
    });
    if (claimResponse.status !== "ok") throw new Error("Server claim check did not succeed");
    const claims = await this.bridge.getSnapshot(claimResponse.snapshotKey, TerrainSnapshotSchema);
    const column = claims.columns.find(entry => entry.x === position[0] && entry.z === position[2]);
    if (!column || column.claim === "unknown") throw new Error("Server claim status is unknown");
    const volumeResponse = await this.bridge.request({
      schemaVersion: 1, requestId: randomUUID(), deadline: new Date(this.now() + 5_000).toISOString(),
      operation: "volume", bounds: pointBounds
    });
    if (volumeResponse.status !== "ok") throw new Error("Server block snapshot did not succeed");
    const volume = await this.bridge.getSnapshot(volumeResponse.snapshotKey, VolumeSnapshotSchema);
    const index = volume.indices[0];
    const state = index === undefined ? undefined : volume.palette[index];
    const capturedAtMs = this.now();
    const claimAgeMs = capturedAtMs - Date.parse(claims.capturedAt);
    const volumeAgeMs = capturedAtMs - Date.parse(volume.capturedAt);
    if (!state || claims.bounds.world !== job.world || volume.bounds.world !== job.world ||
        claims.claimRevision !== job.claimRevision || volume.claimRevision !== job.claimRevision ||
        !samePosition(claims.bounds.min, claimBounds.min) || !samePosition(claims.bounds.max, claimBounds.max) ||
        claims.bounds.min[0] !== position[0] || claims.bounds.max[0] !== position[0] ||
        claims.bounds.min[2] !== position[2] || claims.bounds.max[2] !== position[2] ||
        !samePosition(volume.bounds.min, position) || !samePosition(volume.bounds.max, position)) {
      throw new Error("Server snapshot is stale or does not match the approved job");
    }
    if (claimAgeMs < 0 || claimAgeMs > 5_000 || volumeAgeMs < 0 || volumeAgeMs > 5_000) {
      throw new Error("Server snapshot is stale");
    }
    return {
      world: job.world,
      state,
      claim: column.claim,
      claimRevision: claims.claimRevision,
      loaded: true,
      withinServerBounds: true,
      solid: isSafeSupport(state)
    };
  }

  async checkPath(job: TestExecutorJob, positions: readonly (readonly [number, number, number])[]): Promise<void> {
    if (positions.length < 1 || positions.length > 512) throw new Error("Navigation path exceeds the safe node limit");
    const minX = Math.min(...positions.map(([x]) => x));
    const maxX = Math.max(...positions.map(([x]) => x));
    const minZ = Math.min(...positions.map(([, , z]) => z));
    const maxZ = Math.max(...positions.map(([, , z]) => z));
    const claimBounds = {
      world: job.world,
      min: [minX, this.settlement.minY, minZ] as [number, number, number],
      max: [maxX, this.settlement.maxY, maxZ] as [number, number, number]
    };
    if (!isWithinSettlementBounds(claimBounds, this.settlement)) {
      throw new Error("Navigation path is outside server settlement bounds");
    }
    const response = await this.bridge.request({
      schemaVersion: 1,
      requestId: randomUUID(),
      deadline: new Date(this.now() + 5_000).toISOString(),
      operation: "claims",
      bounds: claimBounds
    });
    if (response.status !== "ok") throw new Error("Server navigation claim check did not succeed");
    const claims = await this.bridge.getSnapshot(response.snapshotKey, TerrainSnapshotSchema);
    const claimAgeMs = this.now() - Date.parse(claims.capturedAt);
    if (claims.claimRevision !== job.claimRevision || claims.bounds.world !== job.world ||
        !samePosition(claims.bounds.min, claimBounds.min) || !samePosition(claims.bounds.max, claimBounds.max) ||
        claimAgeMs < 0 || claimAgeMs > 5_000) {
      throw new Error("Navigation claim snapshot is stale or does not match the approved job");
    }
    for (const [x, , z] of positions) {
      const column = claims.columns.find(entry => entry.x === x && entry.z === z);
      if (!column || column.claim !== "allowed") {
        throw new Error("Navigation crosses an unknown or protected claim");
      }
    }
  }
}

function samePosition(left: readonly number[], right: readonly number[]): boolean {
  return left.length === 3 && left.every((value, index) => value === right[index]);
}

const supportBlocks = new Set([
  "minecraft:stone", "minecraft:granite", "minecraft:diorite", "minecraft:andesite", "minecraft:deepslate",
  "minecraft:cobblestone", "minecraft:mossy_cobblestone", "minecraft:dirt", "minecraft:grass_block",
  "minecraft:coarse_dirt", "minecraft:podzol", "minecraft:sand", "minecraft:gravel", "minecraft:sandstone",
  "minecraft:red_sandstone", "minecraft:bricks", "minecraft:glass", "minecraft:obsidian"
]);

function isSafeSupport(state: string): boolean {
  const name = state.split("[", 1)[0]!;
  return name === "minecraft:scaffolding" || supportBlocks.has(name) ||
    /minecraft:[a-z0-9_]+_(?:planks|log|wood|concrete|wool|terracotta|bricks)$/.test(name);
}

export class MineflayerPhysicalActions implements PhysicalExecutorActions {
  private readonly movements: InstanceType<typeof pathfinderModule.Movements>;
  private validatePath: (positions: readonly (readonly [number, number, number])[]) => Promise<void> = async () => {
    throw new Error("Navigation is not configured for an approved test job");
  };
  private assertLease: () => void = () => {
    throw new Error("Executor lease is not configured");
  };

  constructor(private readonly bot: Bot) {
    pathfinder(bot);
    this.movements = new Movements(bot);
    this.movements.canDig = false;
    this.movements.canOpenDoors = false;
    this.movements.allow1by1towers = false;
    this.movements.allowParkour = false;
    this.movements.allowSprinting = false;
    this.movements.maxDropDown = 1;
    this.movements.placeCost = Number.POSITIVE_INFINITY;
    this.movements.scafoldingBlocks = [];
    bot.pathfinder.setMovements(this.movements);
  }

  configure(
    job: TestExecutorJob,
    validatePath: (positions: readonly (readonly [number, number, number])[]) => Promise<void>,
    assertLease: () => void
  ): void {
    this.validatePath = validatePath;
    this.assertLease = assertLease;
    const [minX, minY, minZ] = job.bounds.min;
    const [maxX, maxY, maxZ] = job.bounds.max;
    this.movements.exclusionAreasStep = [block => {
      const { x, y, z } = block.position;
      return x < minX || x > maxX || y < minY || y > maxY || z < minZ || z > maxZ ? 101 : 0;
    }];
  }

  assertSurvival(): void {
    if (this.bot.game?.gameMode !== "survival") {
      throw new Error("Executor requires confirmed Survival game mode");
    }
  }

  async inventory(): Promise<Record<string, number>> {
    this.assertLease();
    const contents: Record<string, number> = {};
    for (const item of this.bot.inventory.items()) {
      const name = `minecraft:${item.name}`;
      contents[name] = (contents[name] ?? 0) + item.count;
    }
    return contents;
  }

  async navigate(position: readonly [number, number, number]): Promise<void> {
    this.assertLease();
    this.assertSurvival();
    this.bot.pathfinder.setMovements(this.movements);
    const goal = new goals.GoalNear(position[0], position[1], position[2], 3);
    const route = this.bot.pathfinder.getPathTo(this.movements, goal);
    if (route.status !== "success" || route.path.length < 1 || route.path.length > 256 ||
        route.path.some(point => point.toBreak.length > 0 || point.toPlace.length > 0)) {
      throw new Error("No safe, bounded physical route is available");
    }
    const pathPositions = route.path.map(point =>
      [Math.floor(point.x), Math.floor(point.y), Math.floor(point.z)] as const
    );
    await this.validatePath(pathPositions);
    let last = this.bot.entity?.position.clone();
    let lastProgressAt = Date.now();
    const startedAt = Date.now();
    let watchdog: ReturnType<typeof setInterval> | undefined;
    try {
      await Promise.race([
        this.bot.pathfinder.goto(goal),
        new Promise<never>((_, reject) => {
          watchdog = setInterval(() => {
            const current = this.bot.entity?.position;
            if (current && (!last || current.distanceTo(last) >= 0.2)) {
              last = current.clone();
              lastProgressAt = Date.now();
            }
            try {
              this.assertLease();
            } catch (error) {
              this.bot.pathfinder.stop();
              reject(error);
              return;
            }
            if (Date.now() - lastProgressAt > 10_000) {
              this.bot.pathfinder.stop();
              reject(new Error("Physical navigation is stuck"));
            } else if (Date.now() - startedAt > 120_000) {
              this.bot.pathfinder.stop();
              reject(new Error("Physical navigation exceeded its time limit"));
            }
          }, 1_000);
        })
      ]);
      const current = this.bot.entity?.position;
      if (!current || current.distanceTo(goalPosition(this.bot, position)) > 4) {
        throw new Error("Physical navigation did not reach the interaction area");
      }
    } finally {
      if (watchdog) clearInterval(watchdog);
      this.bot.pathfinder.stop();
    }
  }

  async withdraw(depot: readonly [number, number, number], materials: Record<string, number>): Promise<void> {
    this.assertLease();
    this.assertSurvival();
    const chestBlock = this.blockAt(depot);
    if (!chestBlock || !["chest", "barrel"].includes(chestBlock.name)) {
      throw new Error("Depot block is unavailable");
    }
    const chest = await this.bot.openChest(chestBlock);
    try {
      for (const [name, count] of Object.entries(materials)) {
        this.assertLease();
        const item = this.bot.registry.itemsByName[name.slice("minecraft:".length)];
        if (!item) throw new Error("Required depot item is not in the pinned Minecraft registry");
        await chest.withdraw(item.id, null, count);
      }
    } finally {
      await chest.close();
    }
  }

  async prepareTool(position: readonly [number, number, number], state: string): Promise<void> {
    this.assertLease();
    this.assertSurvival();
    const name = state.split("[", 1)[0]!.slice("minecraft:".length);
    const block = this.blockAt(position);
    if (!block) throw new Error("Target block is unavailable for tool selection");
    if (block.name === name) {
      const tool = this.bot.pathfinder.bestHarvestTool(block);
      if (tool && this.bot.inventory.items().some(item => item.slot === tool.slot)) {
        await this.bot.equip(tool, "hand");
      }
    } else {
      const item = this.bot.inventory.items().find(entry => entry.name === inventoryItemName(name));
      if (!item) throw new Error(`Missing physical inventory item ${name}`);
      await this.bot.equip(item, "hand");
    }
  }

  async place(
    position: readonly [number, number, number],
    support: readonly [number, number, number],
    state: string
  ): Promise<void> {
    this.assertLease();
    this.assertSurvival();
    const itemName = state.split("[", 1)[0]!.slice("minecraft:".length);
    const item = this.bot.inventory.items().find(entry => entry.name === inventoryItemName(itemName));
    if (!item) throw new Error(`Missing physical inventory item ${itemName}`);
    const doubleSlab = itemName.endsWith("_slab") && state.includes("type=double");
    if (doubleSlab && item.count < 2) throw new Error("Double slab placement requires two physical slab items");
    const reference = this.blockAt(support);
    if (!reference) throw new Error("Placement support is unavailable");
    await this.bot.equip(item, "hand");
    const face = this.bot.entity.position.clone().set(
      position[0] - support[0], position[1] - support[1], position[2] - support[2]
    );
    await this.bot.placeBlock(reference, face);
    if (doubleSlab) {
      await this.bot.waitForTicks(2);
      this.assertLease();
      const placed = this.blockAt(position);
      if (!placed || placed.name !== itemName) throw new Error("First slab placement was not observed");
      await this.bot.activateBlock(placed, face);
    }
  }

  async removeScaffold(position: readonly [number, number, number]): Promise<void> {
    this.assertLease();
    this.assertSurvival();
    const scaffold = this.blockAt(position);
    if (!scaffold || scaffold.name !== "scaffolding") throw new Error("Tracked scaffold is unavailable");
    await this.bot.dig(scaffold, true);
  }

  async delay(milliseconds: number): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, milliseconds));
  }

  private blockAt(position: readonly [number, number, number]): Block | null {
    const point = this.bot.entity.position.clone().set(position[0], position[1], position[2]);
    return this.bot.blockAt(point);
  }
}

function goalPosition(bot: Bot, position: readonly [number, number, number]) {
  return bot.entity.position.clone().set(position[0], position[1], position[2]);
}

export function formatMineflayerBlock(block: Block): string {
  const properties = Object.fromEntries(Object.entries(block.getProperties())
    .map(([key, value]) => [key, String(value)] as const)
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  const entries = Object.entries(properties);
  return entries.length
    ? `minecraft:${block.name}[${entries.map(([key, value]) => `${key}=${value}`).join(",")}]`
    : `minecraft:${block.name}`;
}

function inventoryItemName(blockName: string): string {
  if (/^.*_wall_(?:sign|hanging_sign|banner|head|skull)$/.test(blockName)) {
    return blockName.replace(/_wall_(sign|hanging_sign|banner|head|skull)$/, "_$1");
  }
  if (blockName === "wall_torch" || blockName === "soul_wall_torch" || blockName === "redstone_wall_torch") {
    return blockName.replace("wall_", "");
  }
  if (blockName === "redstone_wire") return "redstone";
  if (blockName === "tripwire") return "string";
  return blockName;
}

export type ExecutorApprovalInput = TestExecutionApproval;
export type ExecutorJobInput = TestExecutorJob;
