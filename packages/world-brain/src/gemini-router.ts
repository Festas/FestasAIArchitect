import type { LLMProvider, LLMTextRequest, LLMTextResponse } from "@festas/shared";
import { z } from "zod";

export type WorkPriority = "critical" | "high" | "normal" | "low";
export type QuotaTier = "free" | "paid";
export type EscalationReason =
  | { kind: "macro-civilization-planning"; newDistricts: number; founding: boolean }
  | { kind: "novel-tool-synthesis"; existingSkill: boolean; failedFreeTrials: number }
  | { kind: "landmark-multimodal-audit"; grand: boolean; completion: number; previewScore: number; builtScore: number }
  | { kind: "heuristic-evolution"; reviewedBuilds: number; regressions: number };

/** Evidence is supplied by the deterministic caller, never taken from a model's request for more quota. */
export function escalationPolicy(reason: EscalationReason, request: LLMTextRequest): boolean {
  if (request.grounding || request.responseFormat !== "json") return false;
  switch (reason.kind) {
    case "macro-civilization-planning": return reason.founding === true && Number.isSafeInteger(reason.newDistricts) && reason.newDistricts >= 3;
    case "novel-tool-synthesis": return reason.existingSkill === false && Number.isSafeInteger(reason.failedFreeTrials) && reason.failedFreeTrials >= 2;
    case "landmark-multimodal-audit":
      return reason.grand === true && Boolean(request.images?.length) && reason.completion >= 95 && reason.completion <= 100 &&
        [reason.previewScore, reason.builtScore].every(score => Number.isFinite(score) && score >= 1 && score <= 10) &&
        Math.abs(reason.previewScore - reason.builtScore) >= 3;
    case "heuristic-evolution": return Number.isSafeInteger(reason.reviewedBuilds) && reason.reviewedBuilds >= 20 &&
      Number.isSafeInteger(reason.regressions) && reason.regressions >= 3 && reason.regressions <= reason.reviewedBuilds;
    default: return false;
  }
}

export interface QuotaPersistence {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

export interface GeminiRouterOptions {
  freeProvider: LLMProvider;
  paidProvider?: LLMProvider;
  store: QuotaPersistence;
  freeModel: string;
  freeAlternates?: readonly string[];
  /**
   * Free models that stand in for each other on plain (not search-grounded) requests, the preferred one first. Free-tier
   * daily quotas are counted per model: when one is used up, its work moves to the next model of the list, and only when
   * every one is used up does the free key wait for the refill. Every entry must be a free model; the paid key is never a stand-in.
   */
  freeLadder?: readonly string[];
  paidModel: string;
  freeLimits: { rpm: number; tpm: number; rpd: number };
  paidLimits: { maxRequestsPerUtcDay: number; maxTokensPerUtcDay: number };
  previousPaidUsage?: (day:string) => { requests:number; tokens:number };
  maxInFlight?: number;
  now?: () => number;
}

const count = z.int().nonnegative();
const stateSchema = z.object({
  version: z.literal(1),
  sequence: count,
  free: z.object({
    // Compact [time, tokens, sequence] tuples fit a full rolling day in architect_meta.
    events: z.array(z.tuple([count, count, count])).max(1_000),
    blockedUntil: count, searchUntil: count, strikes: count,
    // Free models whose daily quota is used up, with the refill time; the other models of the ladder keep working.
    models: z.record(z.string().max(96), count).optional(),
    at: count, requestsLeft: z.number().nonnegative(), tokensLeft: z.number()
  }).strict(),
  paid: z.object({ day: z.iso.date(), requests: count, tokens: count, blockedUntil: count,
    carried:z.strictObject({requests:count,tokens:count}).optional() }).strict()
}).strict();
type RouterState = z.infer<typeof stateSchema>;
interface QueuedCall {
  tier: QuotaTier;
  priority: WorkPriority;
  request: LLMTextRequest;
  reservation: number;
  deadline: number;
  resolve(value: LLMTextResponse): void;
  reject(error: unknown): void;
}

const STATE_KEY = "gemini-router-v1";
const MINUTE = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
/** Free-tier daily quotas are refilled at midnight Pacific time; a minute of margin keeps the first call clear of clock skew. */
export const QUOTA_RESET_MARGIN_MS = MINUTE;
const pacificClock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", hourCycle: "h23", hour: "numeric", minute: "numeric", second: "numeric"
});

/** The next midnight in Pacific time strictly after `now`. A day with a clock change is 23 or 25 hours long. */
export function nextQuotaReset(now: number): number {
  const sinceMidnight = (at: number) => {
    const part = (type: string) => Number(pacificClock.formatToParts(at).find(p => p.type === type)?.value);
    return ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1_000 + (((at % 1_000) + 1_000) % 1_000);
  };
  let at = now + DAY - sinceMidnight(now);
  for (let pass = 0; pass < 3; pass++) {
    const since = sinceMidnight(at);
    if (since === 0) break;
    at += since < 12 * HOUR ? -since : DAY - since;
  }
  return at;
}
const priorityOrder: Record<WorkPriority, number> = { critical: 0, high: 1, normal: 2, low: 3 };
const modelName = (value: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(value);
const positive = (value: number, max: number) => Number.isSafeInteger(value) && value > 0 && value <= max;

/** Only thrown before a network dispatch; the shared gateway can release its reservation. */
export class QuotaDeferredError extends Error {
  constructor(readonly tier: QuotaTier, readonly resumeAt: number, message = "Request deferred by quota pacing") {
    super(message);
    this.name = "QuotaDeferredError";
  }
}

/** Internal: a free model's daily quota ran out and another model of the ladder can take the same request. */
class ModelSwitch extends Error {}

function estimateTokens(request: LLMTextRequest) {
  const bytes = Buffer.byteLength(request.systemPrompt) + Buffer.byteLength(request.userMessage) + Buffer.byteLength(request.model);
  const input = request.grounding ? Math.max(32_000, bytes + 1_024) : bytes + 1_024;
  return input + (request.images?.length ?? 0) * 1_290 + request.maxOutputTokens;
}

function retryAfter(error: unknown, strikes: number, tier: QuotaTier, now: number): number {
  if (!error || typeof error !== "object" || !("scope" in error)) return 0;
  // The free tier is refilled at the next Pacific midnight; waiting a full day after the failing call would waste the refill.
  if (error.scope === "daily") return tier === "free" ? nextQuotaReset(now) + QUOTA_RESET_MARGIN_MS - now : DAY;
  if (error.scope !== "short") return 0;
  const delay = "retryAfterMs" in error && typeof error.retryAfterMs === "number" && Number.isFinite(error.retryAfterMs)
    ? Math.ceil(error.retryAfterMs) : 0;
  return Math.min(DAY, Math.max(MINUTE * 2 ** Math.min(5, strikes), delay));
}

export class GeminiQuotaRouter implements LLMProvider {
  private readonly now: () => number;
  private readonly queue: QueuedCall[] = [];
  private readonly freeModels: Set<string>;
  private readonly ladder: readonly string[];
  private inFlight = 0;
  private wake?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: GeminiRouterOptions) {
    this.now = options.now ?? Date.now;
    this.freeModels = new Set([options.freeModel, ...(options.freeAlternates ?? [])]);
    this.ladder = [...new Set(options.freeLadder ?? [])];
    const { rpm, tpm, rpd } = options.freeLimits;
    if (!options.store || !options.freeProvider || options.freeProvider === options.paidProvider ||
        !modelName(options.paidModel) || [...this.freeModels].some(model => !modelName(model) || model === options.paidModel) ||
        this.ladder.length > 8 || this.ladder.some(model => !this.freeModels.has(model)) ||
        !positive(rpm, 10_000) || !positive(tpm, 10_000_000) || !positive(rpd, 1_000) ||
        !positive(options.maxInFlight ?? 1, 16) ||
        !Object.values(options.paidLimits).every(limit => Number.isSafeInteger(limit) && limit >= 0 && limit <= 10_000_000)) {
      throw new Error("Invalid Gemini router configuration");
    }
    const state = this.read(this.now());
    if (options.previousPaidUsage && options.store.get(STATE_KEY) === undefined) {
      const carried = options.previousPaidUsage(state.paid.day);
      state.paid = { ...state.paid, ...carried, carried };
      this.write(stateSchema.parse(state));
    }
  }

  get flagshipModel() { return this.options.paidModel; }

  /**
   * A daily block used to last 24 hours from the failing call. One that is still stored from then is cut back to the
   * next refill after that call; later blocks are written with the refill time to begin with.
   */
  releaseLegacyDailyBlock(): boolean {
    const now = this.now();
    const state = this.read(now);
    const f = state.free;
    let changed = false;
    for (const field of ["blockedUntil", "searchUntil"] as const) {
      if (f[field] - now <= 2 * HOUR) continue;
      const reset = nextQuotaReset(f[field] - DAY) + QUOTA_RESET_MARGIN_MS;
      if (reset < f[field]) { f[field] = reset; changed = true; }
    }
    if (changed) this.write(state);
    return changed;
  }

  /**
   * Before the free models took turns, one used-up daily quota stopped the whole key until the refill. A block of that kind
   * still stored at the first start with a ladder belongs to the model all calls went to; it moves onto that model, so the
   * others can take over. Returns whether a block was moved.
   */
  moveDailyBlock(model: string): boolean {
    const now = this.now();
    const state = this.read(now);
    const f = state.free;
    if (!this.ladder.includes(model) || f.blockedUntil - now <= 2 * HOUR) return false;
    f.models = { ...f.models, [model]: Math.max(f.models?.[model] ?? 0, f.blockedUntil) };
    f.blockedUntil = 0;
    f.strikes = 0;
    this.write(state);
    return true;
  }

  generateText(request: LLMTextRequest) {
    return this.requestFree(request, request.grounding ? "low" : request.responseFormat === "json" || request.images ? "normal" : "high");
  }

  requestFree(request: LLMTextRequest, priority: WorkPriority = "normal"): Promise<LLMTextResponse> {
    const model = this.freeModels.has(request.model) ? request.model : this.options.freeModel;
    return this.enqueue("free", { ...request, model }, priority);
  }

  canEscalate(reason: EscalationReason, request: LLMTextRequest, reserve = estimateTokens(request)): boolean {
    const now = this.now();
    return request.model === this.flagshipModel && escalationPolicy(reason, request) &&
      this.paidReady(this.read(now), now, Math.max(reserve, estimateTokens(request)));
  }

  escalate(reason: EscalationReason, request: LLMTextRequest, reserve = estimateTokens(request)): Promise<LLMTextResponse> {
    if (request.model !== this.flagshipModel || !escalationPolicy(reason, request)) {
      return Promise.reject(new Error("Paid escalation is not authorized"));
    }
    return this.enqueue("paid", request, "high", reserve);
  }

  /** When a request for the preferred model of the ladder (or `model`) could run; the other models count only once all are used up. */
  nextReadyAt(reservation = 1, model: string | undefined = this.ladder[0]): number {
    const now = this.now();
    return this.readyAt(this.read(now).free, now, reservation, model);
  }

  /** Space speculative work across a rolling day; urgent work can still burst at the RPM ceiling. */
  backgroundIntervalMs(): number {
    const now = this.now();
    const { events } = this.read(now).free;
    const { rpm,rpd } = this.options.freeLimits;
    const nextExpiry = events.length ? events[0][0]+DAY : now+DAY;
    return Math.max(Math.ceil(MINUTE/rpm),Math.ceil((nextExpiry-now)/Math.max(1,rpd-events.length)));
  }

  private read(now: number): RouterState {
    const day = new Date(now).toISOString().slice(0, 10);
    const raw = this.options.store.get(STATE_KEY);
    const { rpm, tpm } = this.options.freeLimits;
    if (raw === undefined) return {
      version: 1, sequence: 0,
      free: { events: [], blockedUntil: 0, searchUntil: 0, strikes: 0, at: now, requestsLeft: rpm, tokensLeft: tpm },
      paid: { day, requests: 0, tokens: 0, blockedUntil: 0 }
    };
    const state = stateSchema.parse(JSON.parse(raw));
    if (state.paid.day > day || state.free.at > now + MINUTE) throw new Error("Gemini quota clock moved backwards");
    if (state.paid.day < day) state.paid = { day, requests: 0, tokens: 0, blockedUntil: state.paid.blockedUntil };
    const f = state.free;
    f.events = f.events.filter(([at]) => now - at < DAY);
    if (f.models) {
      for (const [model, until] of Object.entries(f.models)) if (until <= now) delete f.models[model];
      if (Object.keys(f.models).length === 0) delete f.models;
    }
    const elapsed = Math.max(0, now - f.at) / MINUTE;
    f.requestsLeft = Math.min(rpm, f.requestsLeft + elapsed * rpm);
    f.tokensLeft = Math.min(tpm, f.tokensLeft + elapsed * tpm);
    f.at = Math.max(f.at, now);
    return state;
  }

  private write(state: RouterState) {
    this.options.store.set(STATE_KEY, JSON.stringify(state));
  }

  /** The model a plain free request runs on: its own, or the first of the ladder whose daily quota is not used up (none: all are). */
  private standIn(f: RouterState["free"], model: string, now: number): string | undefined {
    const open = (candidate: string) => (f.models?.[candidate] ?? 0) <= now;
    if (!this.ladder.includes(model)) return model;
    return open(model) ? model : this.ladder.find(open);
  }

  private readyAt(f: RouterState["free"], now: number, reservation: number, model?: string): number {
    const { rpm, tpm, rpd } = this.options.freeLimits;
    let ready = Math.max(now, f.blockedUntil,
      now + Math.ceil((1 - f.requestsLeft) * MINUTE / rpm),
      now + Math.ceil((reservation - f.tokensLeft) * MINUTE / tpm));
    if (model !== undefined && this.standIn(f, model, now) === undefined) {
      ready = Math.max(ready, Math.min(...this.ladder.map(candidate => f.models?.[candidate] ?? 0)));
    }
    if (f.events.length >= rpd) ready = Math.max(ready, f.events[f.events.length - rpd][0] + DAY);
    const recent = f.events.filter(([at]) => now - at < MINUTE);
    let tokens = recent.reduce((sum, [, used]) => sum + used, reservation);
    for (let n = 0; n < recent.length && (recent.length - n >= rpm || tokens > tpm); n++) {
      tokens -= recent[n][1];
      ready = Math.max(ready, recent[n][0] + MINUTE);
    }
    return ready;
  }

  private paidReady(state: RouterState, now: number, reserve: number) {
    const { maxRequestsPerUtcDay, maxTokensPerUtcDay } = this.options.paidLimits;
    return Boolean(this.options.paidProvider) && state.paid.blockedUntil <= now &&
      state.paid.requests < maxRequestsPerUtcDay && state.paid.tokens + reserve <= maxTokensPerUtcDay;
  }

  private enqueue(tier: QuotaTier, request: LLMTextRequest, priority: WorkPriority, reserve = 0): Promise<LLMTextResponse> {
    if (typeof request.systemPrompt !== "string" || typeof request.userMessage !== "string" ||
        !positive(request.maxOutputTokens, 100_000) || !positive(request.timeoutMs, 120_000) ||
        !Object.hasOwn(priorityOrder, priority) || !Number.isSafeInteger(reserve) ||
        (request.images && (request.images.length > 2 || request.images.some(image =>
          image.mimeType !== "image/png" || !(image.data instanceof Uint8Array) || image.data.length > 600_000)))) {
      return Promise.reject(new Error("Invalid Gemini request"));
    }
    const now = this.now();
    const reservation = Math.max(reserve, estimateTokens(request));
    if (this.queue.length >= 256 || (tier === "free" && reservation > this.options.freeLimits.tpm)) {
      return Promise.reject(new QuotaDeferredError(tier, now + MINUTE, "Request exceeds queue or token capacity"));
    }
    return new Promise<LLMTextResponse>((resolve, reject) => {
      this.queue.push({ tier, request: { ...request }, priority, reservation, deadline: now + request.timeoutMs, resolve, reject });
      this.pump();
    });
  }

  private pump(): void {
    if (this.wake) clearTimeout(this.wake);
    let wakeAt = Infinity;
    this.queue.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);
    for (const job of [...this.queue]) {
      const now = this.now();
      try {
        if (now >= job.deadline) throw new QuotaDeferredError(job.tier, now);
        if (this.inFlight >= (this.options.maxInFlight ?? 1)) {
          wakeAt = Math.min(wakeAt, job.deadline);
          continue;
        }
        const state = this.read(now);
        const f = state.free;
        if (job.tier === "free") {
          const plain = !job.request.grounding;
          const ready = Math.max(this.readyAt(f, now, job.reservation, plain ? job.request.model : undefined), job.request.grounding ? f.searchUntil : 0);
          if (ready > now) {
            if (job.priority !== "low" || ready >= job.deadline) throw new QuotaDeferredError("free", ready);
            wakeAt = Math.min(wakeAt, ready);
            continue;
          }
          if (plain) job.request = { ...job.request, model: this.standIn(f, job.request.model, now) ?? job.request.model };
          f.events.push([now, job.reservation, ++state.sequence]);
          f.requestsLeft -= 1;
          f.tokensLeft -= job.reservation;
        } else {
          if (!this.paidReady(state, now, job.reservation)) {
            throw new QuotaDeferredError("paid", Math.max(state.paid.blockedUntil, (Math.floor(now / DAY) + 1) * DAY),
              "Paid Gemini daily budget circuit breaker is open");
          }
          state.paid.requests++;
          state.paid.tokens += job.reservation;
        }
        this.write(state);
        this.inFlight++;
        const provider = job.tier === "free" ? this.options.freeProvider : this.options.paidProvider!;
        void this.dispatch(job, provider, state.sequence, job.deadline - now)
          .then(job.resolve, error => { if (error instanceof ModelSwitch) this.queue.push(job); else job.reject(error); })
          .finally(() => {
            this.inFlight--;
            this.pump();
          });
      } catch (error) {
        job.reject(error);
      }
      this.queue.splice(this.queue.indexOf(job), 1);
    }
    if (Number.isFinite(wakeAt)) this.wake = setTimeout(() => this.pump(), Math.max(1, wakeAt - this.now()));
  }

  private async dispatch(job: QueuedCall, provider: LLMProvider, sequence: number, timeoutMs: number) {
    try {
      const response = await provider.generateText({ ...job.request, timeoutMs });
      const total = response.inputTokens + response.outputTokens;
      const validCounts = positive(response.inputTokens, 10_000_000) && positive(response.outputTokens, 10_000_000);
      const invalid = !validCounts || response.outputTokens > job.request.maxOutputTokens;
      const now = this.now();
      const state = this.read(now);
      if (job.tier === "paid" && (invalid || total > job.reservation)) {
        if (validCounts) state.paid.tokens += Math.max(0,total - job.reservation);
        state.paid.blockedUntil = Math.max(state.paid.blockedUntil, (Math.floor(now / DAY) + 1) * DAY);
        this.write(state);
        throw new Error("Paid Gemini usage outside its reservation", { cause: "router-usage" });
      }
      if (invalid) {
        throw new Error("Invalid Gemini token usage", { cause: "router-usage" });
      }
      if (job.tier === "free") {
        const event = state.free.events.find(([, , id]) => id === sequence);
        if (event) {
          state.free.tokensLeft = Math.min(this.options.freeLimits.tpm, state.free.tokensLeft + event[1] - total);
          event[1] = total;
        }
        if (!job.request.grounding && state.free.blockedUntil <= state.free.at) state.free.strikes = 0;
      }
      this.write(state);
      return response;
    } catch (error) {
      const now = this.now();
      const state = this.read(now);
      const f = state.free;
      const delay = retryAfter(error, job.tier === "free" && !job.request.grounding ? f.strikes : 0, job.tier, now);
      if (delay) {
        if (job.tier === "paid") state.paid.blockedUntil = Math.max(state.paid.blockedUntil, now + delay);
        else if (job.request.grounding) f.searchUntil = Math.max(f.searchUntil, now + delay);
        else {
          const model = job.request.model;
          if (typeof error === "object" && error !== null && "scope" in error && error.scope === "daily" && this.ladder.includes(model)) {
            // Daily quotas are counted per model: this one is used up, the next of the ladder may not be.
            f.models = { ...f.models, [model]: Math.max(f.models?.[model] ?? 0, now + delay) };
            if (this.standIn(f, model, now) !== undefined) {
              this.write(state);
              throw new ModelSwitch();
            }
          }
          f.strikes++;
          f.blockedUntil = Math.max(f.blockedUntil, now + delay);
        }
        this.write(state);
      }
      throw error;
    }
  }
}
