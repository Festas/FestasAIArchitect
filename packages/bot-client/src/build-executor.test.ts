import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  materialForState,
  TestExecutorJobSchema,
  type ExecutorOperation,
  type TestExecutionApproval,
  type TestExecutorJob
} from "@festas/shared";
import {
  BuildExecutor,
  hashExecutorJob,
  type ExecutorWorldObservation,
  type PhysicalExecutorActions
} from "./build-executor.js";
import { BotDatabase } from "./database.js";

const fixedNow = new Date("2026-12-16T00:00:00.000Z");
const pointKey = (position: readonly number[]) => position.join(",");

class FakeWorld {
  readonly blocks = new Map<string, string>();
  readonly claims = new Map<string, ExecutorWorldObservation["claim"]>();
  readonly outsideBounds = new Set<string>();

  constructor() {
    this.blocks.set(pointKey([1, 60, 1]), "minecraft:chest");
    this.blocks.set(pointKey([3, 60, 3]), "minecraft:stone");
  }

  set(position: readonly number[], state: string): void {
    this.blocks.set(pointKey(position), state);
  }

  state(position: readonly number[]): string {
    return this.blocks.get(pointKey(position)) ?? "minecraft:air";
  }

  async inspect(job: TestExecutorJob, position: readonly [number, number, number]): Promise<ExecutorWorldObservation> {
    return {
      world: job.world,
      state: this.blocks.get(pointKey(position)) ?? "minecraft:air",
      claim: this.claims.get(pointKey(position)) ?? "allowed",
      claimRevision: job.claimRevision,
      loaded: true,
      withinServerBounds: !this.outsideBounds.has(pointKey(position)),
      solid: isFakeSolid(this.blocks.get(pointKey(position)) ?? "minecraft:air")
    };
  }

  async checkPath(job: TestExecutorJob, positions: readonly (readonly [number, number, number])[]): Promise<void> {
    for (const position of positions) {
      const observation = await this.inspect(job, position);
      if (!observation.withinServerBounds || observation.claim !== "allowed") {
        throw new Error("Unsafe fake navigation path");
      }
    }
  }
}

class FakeActions implements PhysicalExecutorActions {
  readonly inventoryItems: Record<string, number> = {};
  readonly depotItems: Record<string, number> = { "minecraft:oak_planks": 32, "minecraft:scaffolding": 32 };
  readonly placed: string[] = [];
  readonly removed: string[] = [];
  reachableDepot = true;
  mode: "survival" | "creative" = "survival";
  onNavigate?: () => void;
  onDelay?: () => void;
  validatePath?: (positions: readonly (readonly [number, number, number])[]) => Promise<void>;
  assertLease?: () => void;
  failPlace: "before" | "after" | undefined;

  constructor(private readonly world: FakeWorld) {}

  assertSurvival(): void {
    if (this.mode !== "survival") throw new Error("Not Survival");
  }

  configure(
    _job: TestExecutorJob,
    validatePath: (positions: readonly (readonly [number, number, number])[]) => Promise<void>,
    assertLease: () => void
  ): void {
    this.validatePath = validatePath;
    this.assertLease = assertLease;
  }

  async inventory(): Promise<Record<string, number>> {
    this.assertLease?.();
    return { ...this.inventoryItems };
  }

  async navigate(position: readonly [number, number, number]): Promise<void> {
    this.onNavigate?.();
    this.assertLease?.();
    await this.validatePath?.([position]);
  }

  async withdraw(_depot: readonly [number, number, number], materials: Record<string, number>): Promise<void> {
    if (!this.reachableDepot) throw new Error("Depot is unreachable");
    for (const [item, requested] of Object.entries(materials)) {
      const amount = Math.min(requested, this.depotItems[item] ?? 0);
      this.depotItems[item] = (this.depotItems[item] ?? 0) - amount;
      this.inventoryItems[item] = (this.inventoryItems[item] ?? 0) + amount;
    }
  }

  async prepareTool(): Promise<void> {}

  async place(
    position: readonly [number, number, number],
    _support: readonly [number, number, number],
    state: string
  ): Promise<void> {
    this.placed.push(pointKey(position));
    if (this.failPlace === "before") {
      this.failPlace = undefined;
      throw new Error("Simulated interruption before server confirmation");
    }
    this.world.set(position, state);
    const item = itemForTest(state);
    this.inventoryItems[item] = (this.inventoryItems[item] ?? 0) - 1;
    if (this.failPlace === "after") {
      this.failPlace = undefined;
      throw new Error("Simulated interruption after server confirmation");
    }
  }

  async removeScaffold(position: readonly [number, number, number]): Promise<void> {
    this.removed.push(pointKey(position));
    this.world.set(position, "minecraft:air");
  }

  async delay(): Promise<void> {
    this.onDelay?.();
  }
}

function isFakeSolid(state: string): boolean {
  return state === "minecraft:stone" || state === "minecraft:scaffolding";
}

function itemForTest(state: string): string {
  const name = state.split("[", 1)[0]!;
  return name === "minecraft:wall_torch" ? "minecraft:torch" : name;
}

function baseOperations(): TestExecutorJob["operations"] {
  return [{
    sequence: 0,
    position: [3, 61, 3],
    support: [3, 60, 3],
    expectedBefore: "minecraft:air",
    desiredAfter: "minecraft:oak_planks",
    purpose: "structure"
  }];
}

function createJob(operations = baseOperations()): TestExecutorJob {
  const materials: Record<string, number> = {};
  for (const operation of operations) {
    if (operation.purpose === "scaffold_removal") continue;
    const material = materialForState(operation.desiredAfter);
    materials[material.item] = (materials[material.item] ?? 0) + material.count;
  }
  const base: Omit<TestExecutorJob, "planHash"> = {
    schemaVersion: 1,
    jobId: randomUUID(),
    projectId: randomUUID(),
    snapshotId: randomUUID(),
    claimRevision: "test-claim-revision",
    world: "isolated-executor-test",
    testOnly: true,
    mode: "HYBRID_DEPOT",
    bounds: { world: "isolated-executor-test", min: [0, 60, 0], max: [10, 70, 10] },
    anchor: [3, 60, 3],
    depotPositions: [[1, 60, 1]],
    materials,
    operations
  };
  const hashed = { ...base, planHash: hashExecutorJob(base) };
  return TestExecutorJobSchema.parse(hashed);
}

function approvalFor(job: TestExecutorJob): TestExecutionApproval {
  return {
    schemaVersion: 1,
    jobId: job.jobId,
    planHash: job.planHash,
    world: job.world,
    approvedBy: "test-operator",
    approvedAt: fixedNow.toISOString(),
    expiresAt: new Date(fixedNow.getTime() + 60_000).toISOString()
  };
}

function unauthorizedExecutor(
  database: BotDatabase,
  world: FakeWorld,
  actions: FakeActions
): BuildExecutor {
  return new BuildExecutor({
    database,
    world,
    actions,
    approvalPolicy: {
      testWorld: "isolated-executor-test",
      approvers: ["test-operator"],
      approvedPlans: {}
    },
    now: () => fixedNow
  });
}

function createExecutor(
  database: BotDatabase,
  world: FakeWorld,
  actions: FakeActions,
  job: TestExecutorJob,
  now: () => Date = () => fixedNow
): BuildExecutor {
  return new BuildExecutor({
    database,
    world,
    actions,
    approvalPolicy: {
      testWorld: "isolated-executor-test",
      approvers: ["test-operator"],
      approvedPlans: { [job.jobId]: job.planHash }
    },
    now
  });
}

test("requires explicit test approval and rejects forbidden block operations", async () => {
  const world = new FakeWorld();
  const actions = new FakeActions(world);
  const database = new BotDatabase(":memory:");
  const job = createJob();
  try {
    const invalidExecutor = new BuildExecutor({
      database,
      world,
      actions,
      approvalPolicy: { testWorld: job.world, approvers: ["test-operator"], approvedPlans: {} },
      now: () => fixedNow
    });
    await assert.rejects(invalidExecutor.execute(job, approvalFor(job)), /approval is invalid/);
    const forbidden = {
      ...job,
      operations: [{
        ...job.operations[0]!,
        desiredAfter: "minecraft:tnt"
      }],
      materials: { "minecraft:tnt": 1 }
    };
    await assert.rejects(
      unauthorizedExecutor(database, world, actions).execute(forbidden, approvalFor(job)),
      /not allowed/
    );
    const overdeclared = { ...job, materials: { "minecraft:oak_planks": 100 } };
    assert.throws(() => TestExecutorJobSchema.parse(overdeclared), /exactly match/);
    assert.deepEqual(actions.placed, []);
  } finally {
    database.close();
  }
});

test("fencing leases reject concurrent acquisitions and advance after expiry", () => {
  const database = new BotDatabase(":memory:");
  try {
    const first = database.acquireExecutorLease("executor", 100, 30_000);
    assert.ok(first);
    assert.equal(database.acquireExecutorLease("executor", 101, 30_000), undefined);
    database.releaseExecutorLease(first, 102);
    const second = database.acquireExecutorLease("executor", 103, 30_000);
    assert.ok(second);
    assert.ok(second.fencingToken > first.fencingToken);
  } finally {
    database.close();
  }
});

test("presence reads only one schema-valid job with a live executor lease", () => {
  const database = new BotDatabase(":memory:");
  const job = createJob();
  const nowMs = 100;
  try {
    const lease = database.acquireExecutorLease("executor", nowMs, 30_000);
    assert.ok(lease);
    database.saveExecutorJob(job.jobId, JSON.stringify(job), job.operations.length, lease, new Date(nowMs));
    assert.deepEqual(database.getActiveExecutorJob(nowMs), job);
    assert.equal(database.getActiveExecutorJob(nowMs + 30_000), undefined);

    const secondJob = createJob();
    database.saveExecutorJob(secondJob.jobId, JSON.stringify(secondJob), secondJob.operations.length, lease, new Date(nowMs));
    assert.equal(database.getActiveExecutorJob(nowMs), undefined);
  } finally {
    database.close();
  }
});

test("unreachable depot and missing materials stop before any build operation", async t => {
  for (const scenario of ["unreachable", "shortage"] as const) {
    await t.test(scenario, async () => {
      const world = new FakeWorld();
      const actions = new FakeActions(world);
      const database = new BotDatabase(":memory:");
      const job = createJob();
      if (scenario === "unreachable") actions.reachableDepot = false;
      else actions.depotItems["minecraft:oak_planks"] = 0;
      try {
        await assert.rejects(createExecutor(database, world, actions, job).execute(job, approvalFor(job)));
        assert.deepEqual(actions.placed, []);
        assert.equal(world.state([3, 61, 3]), "minecraft:air");
      } finally {
        database.close();
      }
    });
  }
});

test("bounds and unknown or protected claims fail closed", async t => {
  for (const scenario of ["bounds", "unknown", "protected"] as const) {
    await t.test(scenario, async () => {
      const world = new FakeWorld();
      const actions = new FakeActions(world);
      const database = new BotDatabase(":memory:");
      const job = createJob();
      if (scenario === "bounds") world.outsideBounds.add("3,61,3");
      else world.claims.set("3,61,3", scenario);
      try {
        await assert.rejects(
          createExecutor(database, world, actions, job).execute(job, approvalFor(job)),
          /safety check failed/
        );
        assert.deepEqual(actions.placed, []);
      } finally {
        database.close();
      }
    });
  }
});

test("lease loss stops movement before a block action", async () => {
  const world = new FakeWorld();
  const actions = new FakeActions(world);
  const database = new BotDatabase(":memory:");
  const job = createJob();
  let now = fixedNow;
  actions.onNavigate = () => { now = new Date(now.getTime() + 31_000); };
  try {
    await assert.rejects(
      createExecutor(database, world, actions, job, () => now).execute(job, approvalFor(job)),
      /lease was lost/
    );
    assert.deepEqual(actions.placed, []);
  } finally {
    database.close();
  }
});

test("expired approval stops after checkpointing the confirmed operation", async () => {
  const world = new FakeWorld();
  const actions = new FakeActions(world);
  const database = new BotDatabase(":memory:");
  const job = createJob();
  let now = fixedNow;
  actions.onDelay = () => { now = new Date(fixedNow.getTime() + 61_000); };
  try {
    await assert.rejects(
      createExecutor(database, world, actions, job, () => now).execute(job, approvalFor(job)),
      /approval expired/
    );
    assert.equal(world.state([3, 61, 3]), "minecraft:oak_planks");
    assert.equal(database.getExecutorOperation(job.jobId, 0)?.state, "confirmed");
    assert.equal(actions.placed.length, 1);
  } finally {
    database.close();
  }
});

test("temporary scaffolds are removed in the approved plan", async () => {
  const world = new FakeWorld();
  const actions = new FakeActions(world);
  const database = new BotDatabase(":memory:");
  const positions = Array.from({ length: 5 }, (_, index) => [3, 61 + index, 3] as const);
  const operations: ExecutorOperation[] = [
    ...positions.map((position, index) => ({
      sequence: index,
      position: [...position] as [number, number, number],
      support: index === 0 ? [3, 60, 3] as [number, number, number] : [...positions[index - 1]!] as [number, number, number],
      expectedBefore: "minecraft:air" as const,
      desiredAfter: "minecraft:scaffolding" as const,
      purpose: "scaffold" as const
    })),
    {
      sequence: 5,
      position: [3, 66, 3],
      support: [...positions[4]!],
      expectedBefore: "minecraft:air",
      desiredAfter: "minecraft:oak_planks",
      purpose: "structure"
    },
    ...[...positions].reverse().map((position, index) => ({
      sequence: 6 + index,
      position: [...position] as [number, number, number],
      support: null,
      expectedBefore: "minecraft:scaffolding" as const,
      desiredAfter: "minecraft:air" as const,
      purpose: "scaffold_removal" as const
    }))
  ];
  const job = createJob(operations);
  const parsedJob = TestExecutorJobSchema.parse(job);
  try {
    await createExecutor(database, world, actions, parsedJob).execute(parsedJob, approvalFor(parsedJob));
    assert.equal(actions.removed.length, positions.length);
    for (const position of positions) assert.equal(world.state(position), "minecraft:air");
    assert.equal(world.state([3, 66, 3]), "minecraft:oak_planks");
  } finally {
    database.close();
  }
});

test("restart reconciles a crash before server confirmation and safely retries", async () => {
  const directory = mkdtempSync(join(tmpdir(), "festas-executor-before-"));
  const databasePath = join(directory, "executor.sqlite");
  const world = new FakeWorld();
  const actions = new FakeActions(world);
  const job = createJob();
  actions.failPlace = "before";
  try {
    const first = new BotDatabase(databasePath);
    await assert.rejects(createExecutor(first, world, actions, job).execute(job, approvalFor(job)));
    assert.equal(first.getExecutorOperation(job.jobId, 0)?.state, "intent");
    first.close();
    const reopened = new BotDatabase(databasePath);
    await createExecutor(reopened, world, actions, job).execute(job, approvalFor(job));
    assert.equal(actions.placed.length, 2);
    assert.equal(reopened.getExecutorOperation(job.jobId, 0)?.state, "confirmed");
    reopened.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("restart observes a server-confirmed action and does not repeat it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "festas-executor-after-"));
  const databasePath = join(directory, "executor.sqlite");
  const world = new FakeWorld();
  const actions = new FakeActions(world);
  const job = createJob();
  actions.failPlace = "after";
  try {
    const first = new BotDatabase(databasePath);
    await assert.rejects(createExecutor(first, world, actions, job).execute(job, approvalFor(job)));
    assert.equal(world.state([3, 61, 3]), "minecraft:oak_planks");
    assert.equal(first.getExecutorOperation(job.jobId, 0)?.state, "intent");
    first.close();
    const reopened = new BotDatabase(databasePath);
    await createExecutor(reopened, world, actions, job).execute(job, approvalFor(job));
    assert.equal(actions.placed.length, 1);
    assert.equal(reopened.getExecutorOperation(job.jobId, 0)?.state, "confirmed");
    reopened.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
