import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { Worker } from "node:worker_threads";
import { PlannerStore, type ExecutorConfirmation, type ExecutorConfirmationSource } from "./planner-store.js";

function job(projectId: string, jobId: string) {
  const content = { jobId, projectId, template: "house" };
  const planHash = createHash("sha256").update(JSON.stringify(content)).digest("hex");
  return { planHash, planJson: JSON.stringify({ ...content, planHash, approvalExpiresAt: "2030-01-01T00:00:00Z" }) };
}
const { planJson, planHash } = job("project-1", "job-1");
const request = { projectId: "project-1", jobId: "job-1", planHash };
const confirmed: ExecutorConfirmation = {
  ...request, confirmationId: "confirmation-1", outcome: "completed",
};

function fixture() {
  const dir = join(process.cwd(), `.planner-store-test-${randomUUID()}`);
  mkdirSync(dir, { mode: 0o700 });
  return { dir, path: join(dir, "planner.sqlite"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("reservations and confirmed chronicle survive restart, and replay is idempotent", async () => {
  const f = fixture();
  const source: ExecutorConfirmationSource = { findConfirmation: async () => confirmed };
  try {
    let store = new PlannerStore(f.path, source);
    assert.equal(store.reserveProject(request.projectId), "reserved");
    assert.equal(store.reserveProject(request.projectId), "already-reserved");
    assert.equal(store.saveValidatedPlan(request.projectId, { jobId: request.jobId, planJson }).planHash, request.planHash);
    store.close();
    store = new PlannerStore(f.path, source);
    assert.equal(store.getProject(request.projectId)?.state, "planned");
    assert.equal(await store.recordConfirmation(request.projectId), "recorded");
    assert.equal(await store.recordConfirmation(request.projectId), "already-recorded");
    store.close();
    store = new PlannerStore(f.path, source);
    assert.equal(store.getProject(request.projectId)?.state, "completed");
    assert.deepEqual(store.listChronicle(10).map(({ projectId, summary }) => ({ projectId, summary })), [
      { projectId: request.projectId, summary: "Project completed." },
    ]);
    assert.equal(store.reserveProject("project-2"), "reserved");
    store.pauseProject("project-2");
    assert.equal(store.getProject("project-2")?.state, "paused");
    store.close();
    assert.equal(statSync(f.path).mode & 0o777, 0o600);
    const raw = new DatabaseSync(f.path);
    assert.throws(() => raw.exec("UPDATE planner_chronicle SET summary = 'rewritten'"));
    assert.throws(() => raw.exec("DELETE FROM planner_chronicle"));
    assert.throws(() => raw.exec("INSERT OR REPLACE INTO planner_chronicle SELECT * FROM planner_chronicle"));
    raw.close();
  } finally { f.cleanup(); }
});

test("only trusted matching completed confirmations are recorded; conflicts and replays fail closed", async () => {
  const f = fixture();
  let value: unknown = null;
  const source: ExecutorConfirmationSource = { findConfirmation: async () => value as ExecutorConfirmation | null };
  try {
    const store = new PlannerStore(f.path, source);
    store.reserveProject(request.projectId);
    store.saveValidatedPlan(request.projectId, { jobId: request.jobId, planJson });
    assert.equal(await store.recordConfirmation(request.projectId), "unconfirmed");
    for (const invalid of [
      { ...confirmed, outcome: "pending" }, { ...confirmed, projectId: "other" },
      { ...confirmed, jobId: "other" }, { ...confirmed, planHash: "b".repeat(64) },
      { ...confirmed, confirmationId: "" }, { ...confirmed, confirmationId: "x".repeat(129) },
    ]) {
      value = invalid;
      await assert.rejects(store.recordConfirmation(request.projectId));
      assert.deepEqual(store.listChronicle(10), []);
      assert.equal(store.getProject(request.projectId)?.state, "planned");
    }
    value = { ...confirmed, summary: "secret coordinates 100 200 300" };
    await store.recordConfirmation(request.projectId);
    assert.equal(store.listChronicle(10)[0].summary, "Project completed.");
    value = { ...confirmed, confirmationId: "other-confirmation" };
    await assert.rejects(store.recordConfirmation(request.projectId));
    store.reserveProject("project-2");
    const second = job("project-2", "job-2");
    store.saveValidatedPlan("project-2", { jobId: "job-2", planJson: second.planJson });
    value = { ...confirmed, projectId: "project-2", jobId: "job-2", planHash: second.planHash };
    await assert.rejects(store.recordConfirmation("project-2"));
    assert.equal(store.getProject("project-2")?.state, "planned");
    assert.equal(store.listChronicle(10).length, 1);
    store.close();
  } finally { f.cleanup(); }
});

test("competing connections reserve at most one project", async () => {
  const f = fixture();
  const source: ExecutorConfirmationSource = { findConfirmation: async () => null };
  try {
    const initial = new PlannerStore(f.path, source);
    initial.close();
    const gate = new SharedArrayBuffer(8);
    const moduleUrl = new URL("./planner-store.js", import.meta.url).href;
    const worker = (n: number) => new Promise<string>((resolve, reject) => {
      const thread = new Worker(`
        const { parentPort, workerData } = require("node:worker_threads");
        (async () => {
          const { PlannerStore } = await import(workerData.moduleUrl);
          const store = new PlannerStore(workerData.path, { findConfirmation: async () => null });
          parentPort.postMessage("ready");
          Atomics.wait(new Int32Array(workerData.gate), 1, 0);
          try { parentPort.postMessage(store.reserveProject("project-" + workerData.n)); }
          catch { parentPort.postMessage("rejected"); }
          store.close();
        })().catch(error => { throw error; });
      `, { eval: true, workerData: { moduleUrl, path: f.path, gate, n } });
      thread.on("message", message => {
        if (message === "ready") {
          if (Atomics.add(new Int32Array(gate), 0, 1) === 1) {
            Atomics.store(new Int32Array(gate), 1, 1);
            Atomics.notify(new Int32Array(gate), 1, 2);
          }
        } else resolve(message as string);
      });
      thread.on("error", reject);
    });
    assert.deepEqual((await Promise.all([worker(1), worker(2)])).sort(), ["rejected", "reserved"]);
  } finally { f.cleanup(); }
});

test("rejects malformed or reused reservations and insecure database directories", () => {
  const f = fixture();
  try {
    const store = new PlannerStore(f.path, { findConfirmation: async () => null });
    assert.throws(() => store.reserveProject("x".repeat(129)));
    assert.throws(() => store.listChronicle(0));
    store.reserveProject(request.projectId);
    assert.throws(() => store.saveValidatedPlan(request.projectId, { jobId: "job", planJson: "not json" }));
    assert.throws(() => store.saveValidatedPlan(request.projectId, { jobId: request.jobId, planJson: planJson.replace("house", "barn") }));
    assert.throws(() => store.saveValidatedPlan(request.projectId, { jobId: "other", planJson }));
    store.saveValidatedPlan(request.projectId, { jobId: request.jobId, planJson });
    assert.throws(() => store.saveValidatedPlan(request.projectId, { jobId: "other", planJson }));
    assert.throws(() => store.reserveProject("other"));
    store.close();
    mkdirSync(join(f.dir, "insecure"), { mode: 0o755 });
    assert.throws(() => new PlannerStore(join(f.dir, "insecure", "db.sqlite"), { findConfirmation: async () => null }));
  } finally { f.cleanup(); }
});

test("refuses foreign databases before changing their journal mode", () => {
  const f = fixture();
  try {
    const raw = new DatabaseSync(f.path);
    raw.exec("CREATE TABLE unrelated (id INTEGER); PRAGMA user_version=1;");
    const before = raw.prepare("PRAGMA journal_mode").get();
    raw.close();
    chmodSync(f.path, 0o600);
    assert.throws(() => new PlannerStore(f.path, { findConfirmation: async () => null }), /Unsupported planner database/);
    const after = new DatabaseSync(f.path);
    assert.deepEqual(after.prepare("PRAGMA journal_mode").get(), before);
    assert.ok(after.prepare("SELECT name FROM sqlite_master WHERE name='unrelated'").get());
    after.close();
  } finally { f.cleanup(); }
});

test("planning ticks persist globally and fail closed for future timestamps", () => {
  const f = fixture();
  const source: ExecutorConfirmationSource = { findConfirmation: async () => null };
  try {
    let first = new PlannerStore(f.path, source);
    const second = new PlannerStore(f.path, source);
    assert.equal(first.claimPlanningTick(), true);
    assert.equal(second.claimPlanningTick(), false);
    first.close();
    second.close();
    first = new PlannerStore(f.path, source);
    assert.equal(first.claimPlanningTick(), false);
    first.close();
    const raw = new DatabaseSync(f.path);
    raw.prepare("UPDATE planner_tick SET last_ms=? WHERE id=1").run(Date.now() + 60_000);
    raw.close();
    first = new PlannerStore(f.path, source);
    assert.equal(first.claimPlanningTick(), false);
    first.close();
  } finally { f.cleanup(); }
});

test("concurrent tick claims admit only one planning cycle", async () => {
  const f = fixture();
  try {
    new PlannerStore(f.path, { findConfirmation: async () => null }).close();
    const gate = new SharedArrayBuffer(8);
    const moduleUrl = new URL("./planner-store.js", import.meta.url).href;
    const worker = () => new Promise<boolean>((resolve, reject) => {
      const thread = new Worker(`
        const { parentPort, workerData } = require("node:worker_threads");
        (async () => {
          const { PlannerStore } = await import(workerData.moduleUrl);
          const store = new PlannerStore(workerData.path, { findConfirmation: async () => null });
          parentPort.postMessage("ready");
          Atomics.wait(new Int32Array(workerData.gate), 1, 0);
          const result = store.claimPlanningTick();
          store.close();
          parentPort.postMessage(result);
        })().catch(error => { throw error; });
      `, { eval: true, workerData: { moduleUrl, path: f.path, gate } });
      thread.on("message", message => {
        if (message === "ready") {
          if (Atomics.add(new Int32Array(gate), 0, 1) === 1) {
            Atomics.store(new Int32Array(gate), 1, 1);
            Atomics.notify(new Int32Array(gate), 1, 2);
          }
        } else resolve(message as boolean);
      });
      thread.on("error", reject);
    });
    assert.deepEqual((await Promise.all([worker(), worker()])).sort(), [false, true]);
  } finally { f.cleanup(); }
});

test("confirmation cannot complete a project paused while executor lookup is pending", async () => {
  const f = fixture();
  let release!: (confirmation: ExecutorConfirmation) => void;
  const source: ExecutorConfirmationSource = {
    findConfirmation: () => new Promise(resolve => { release = resolve; }),
  };
  try {
    const store = new PlannerStore(f.path, source);
    store.reserveProject(request.projectId);
    store.saveValidatedPlan(request.projectId, { jobId: request.jobId, planJson });
    const pending = store.recordConfirmation(request.projectId);
    store.pauseProject(request.projectId);
    release(confirmed);
    await assert.rejects(pending);
    assert.deepEqual(store.listChronicle(10), []);
    assert.equal(store.getProject(request.projectId)?.state, "paused");
    store.resumeProject(request.projectId);
    assert.equal(store.getProject(request.projectId)?.state, "planned");
    store.close();
  } finally { f.cleanup(); }
});

test("operator can abandon only paused unplanned projects, preserving identity and throttle across restart", () => {
  const f = fixture();
  const source: ExecutorConfirmationSource = { findConfirmation: async () => null };
  try {
    let store = new PlannerStore(f.path, source);
    assert.equal(store.claimPlanningTick(), true);
    store.reserveProject("failed");
    assert.throws(() => store.abandonUnplannedProject("failed"));
    store.pauseProject("failed");
    assert.throws(() => store.reserveProject("new"));
    store.abandonUnplannedProject("failed");
    store.abandonUnplannedProject("failed");
    store.close();
    store = new PlannerStore(f.path, source);
    assert.equal(store.getProject("failed")?.state, "abandoned");
    assert.throws(() => store.reserveProject("failed"));
    assert.throws(() => store.resumeProject("failed"));
    assert.equal(store.claimPlanningTick(), false);
    store.reserveProject(request.projectId);
    store.saveValidatedPlan(request.projectId, { jobId: request.jobId, planJson });
    store.pauseProject(request.projectId);
    assert.throws(() => store.abandonUnplannedProject(request.projectId));
    store.close();
  } finally { f.cleanup(); }
});
