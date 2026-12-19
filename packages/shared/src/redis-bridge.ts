import {
  BridgeRequestSchema,
  BridgeResponseSchema,
  type BridgeRequest,
  type BridgeResponse
} from "./paper-bridge.js";
import { AtlasPublishRequestSchema, AtlasResultSchema, type AtlasResult } from "./atlas-bridge.js";
import { WorldRequestSchema, WorldResultSchema, type WorldResult } from "./world-bridge.js";
import {
  BuildRequestSchema,
  BuildResultSchema,
  BuildStampRequestSchema,
  LivingBuildRequestSchema,
  validateBuildApplyRequest,
  type BuildRequest,
  type BuildResult
} from "./build-bridge.js";

export interface RedisCommandClient {
  isOpen: boolean;
  connect(): Promise<void>;
  sendCommand(command: string[]): Promise<unknown>;
  close(): Promise<void>;
}

export interface RedisBridgeOptions {
  clientFactory: () => RedisCommandClient;
  prefix?: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  reconnectAttempts?: number;
  buildTimeoutMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface SnapshotValidator<T> {
  parse(input: unknown): T;
}

export class RedisBridgeClient {
  private readonly prefix: string;
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly reconnectAttempts: number;
  private readonly buildTimeoutMs: number;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(private readonly options: RedisBridgeOptions) {
    this.prefix = options.prefix ?? "festas:ai";
    if (this.prefix !== "festas:ai") {
      throw new Error("Redis bridge keys must use the festas:ai namespace");
    }
    this.timeoutMs = options.timeoutMs ?? 5_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 50;
    this.reconnectAttempts = options.reconnectAttempts ?? 3;
    this.buildTimeoutMs = options.buildTimeoutMs ?? 300_000;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 5_000
      || !Number.isSafeInteger(this.pollIntervalMs) || this.pollIntervalMs < 1 || this.pollIntervalMs > 1_000
      || !Number.isSafeInteger(this.reconnectAttempts) || this.reconnectAttempts < 1 || this.reconnectAttempts > 5) {
      throw new Error("Redis bridge timeout, poll interval, or reconnect attempts exceed safe limits");
    }
    if (!Number.isSafeInteger(this.buildTimeoutMs) || this.buildTimeoutMs < 1_000 || this.buildTimeoutMs > 300_000) {
      throw new Error("Redis build bridge timeout exceeds safe limits");
    }
  }

  async request(input: unknown): Promise<BridgeResponse> {
    const request = BridgeRequestSchema.parse(input);
    const deadline = Math.min(Date.parse(request.deadline), this.now() + this.timeoutMs);
    if (deadline <= this.now()) throw new RedisBridgeError("TIMEOUT", "Bridge request deadline has expired");

    const requestKey = `${this.prefix}:rpc:requests`;
    const replyKey = `${this.prefix}:rpc:reply:${request.requestId}`;
    const payload = JSON.stringify(request);
    let published = false;
    let lastError: unknown;

    for (let attempt = 0; attempt < this.reconnectAttempts && this.now() < deadline; attempt += 1) {
      let client: RedisCommandClient | undefined;
      try {
        client = this.options.clientFactory();
        await this.withDeadline(this.connect(client), client, deadline);
        if (!published) {
          await this.withDeadline(client.sendCommand(["XADD", requestKey, "*", "payload", payload]), client, deadline);
          published = true;
        }
        while (this.now() < deadline) {
          const response = await this.withDeadline(client.sendCommand(["GET", replyKey]), client, deadline);
          if (typeof response === "string") {
            if (new TextEncoder().encode(response).byteLength > 4_096) {
              throw new RedisBridgeError("INTERNAL", "Paper bridge response exceeds the byte limit");
            }
            const parsed = BridgeResponseSchema.parse(JSON.parse(response));
            if (parsed.requestId !== request.requestId) {
              throw new RedisBridgeError("INTERNAL", "Bridge reply request ID does not match");
            }
            return parsed;
          }
          await this.sleep(Math.min(this.pollIntervalMs, deadline - this.now()));
        }
      } catch (error) {
        if (error instanceof RedisBridgeError && error.code === "TIMEOUT") throw error;
        if (error instanceof RedisBridgeError) throw error;
        lastError = error;
      } finally {
        if (client?.isOpen) await client.close();
      }
    }

    if (lastError !== undefined) throw new RedisBridgeError("INTERNAL", "Redis bridge connection failed", { cause: lastError });
    throw new RedisBridgeError("TIMEOUT", "Timed out waiting for Paper bridge response");
  }

  async applyBuild(input: unknown, maxVolume?: number): Promise<BuildResult> {
    if (input && typeof input === "object" && "schemaVersion" in input && input.schemaVersion === 3) {
      return this.requestBuild(LivingBuildRequestSchema.parse(input));
    }
    if (input && typeof input === "object" && "schemaVersion" in input && input.schemaVersion === 4) {
      return this.requestBuild(BuildStampRequestSchema.parse(input));
    }
    const request = validateBuildApplyRequest(input, maxVolume);
    return this.requestBuild(request);
  }

  async undoBuild(input: unknown): Promise<BuildResult> {
    const request = BuildRequestSchema.parse(input);
    if (request.operation !== "build.undo") {
      throw new RedisBridgeError("INTERNAL", "Expected a build.undo request");
    }
    return this.requestBuild(request);
  }

  /** Display-only map publication; the Paper side stores it and mirrors it to BlueMap when that plugin is loaded. */
  async publishAtlas(input: unknown): Promise<AtlasResult> {
    const request = AtlasPublishRequestSchema.parse(input);
    const deadline = Math.min(Date.parse(request.deadline), this.now() + 15_000);
    if (deadline <= this.now()) throw new RedisBridgeError("TIMEOUT", "Bridge request deadline has expired");
    const payload = JSON.stringify(request);
    if (new TextEncoder().encode(payload).byteLength > 1_048_576) {
      throw new RedisBridgeError("INTERNAL", "Atlas request exceeds the byte limit");
    }
    const requestKey = `${this.prefix}:rpc:requests`;
    const replyKey = `${this.prefix}:rpc:reply:${request.requestId}`;
    let published = false;
    let lastError: unknown;
    for (let attempt = 0; attempt < this.reconnectAttempts && this.now() < deadline; attempt += 1) {
      let client: RedisCommandClient | undefined;
      try {
        client = this.options.clientFactory();
        await this.withDeadline(this.connect(client), client, deadline);
        if (!published) {
          await this.withDeadline(client.sendCommand(["XADD", requestKey, "*", "payload", payload]), client, deadline);
          published = true;
        }
        while (this.now() < deadline) {
          const response = await this.withDeadline(client.sendCommand(["GET", replyKey]), client, deadline);
          if (typeof response === "string") {
            if (new TextEncoder().encode(response).byteLength > 4_096) {
              throw new RedisBridgeError("INTERNAL", "Atlas response exceeds the byte limit");
            }
            const parsed = AtlasResultSchema.parse(JSON.parse(response));
            if (parsed.requestId !== request.requestId) {
              throw new RedisBridgeError("INTERNAL", "Atlas reply request ID does not match");
            }
            return parsed;
          }
          await this.sleep(Math.min(this.pollIntervalMs, deadline - this.now()));
        }
      } catch (error) {
        if (error instanceof RedisBridgeError) throw error;
        lastError = error;
      } finally {
        if (client?.isOpen) await client.close();
      }
    }
    if (lastError !== undefined) throw new RedisBridgeError("INTERNAL", "Redis atlas bridge connection failed", { cause: lastError });
    throw new RedisBridgeError("TIMEOUT", "Timed out waiting for the Paper atlas response");
  }

  /** Read-only world surveys and Chunky pre-generation; the reply is bound to the request ID and capped at 1.5 MB. */
  async worldQuery(input: unknown): Promise<WorldResult> {
    const request = WorldRequestSchema.parse(input);
    const deadline = Math.min(Date.parse(request.deadline), this.now() + 14_000);
    if (deadline <= this.now()) throw new RedisBridgeError("TIMEOUT", "Bridge request deadline has expired");
    const payload = JSON.stringify(request);
    const requestKey = `${this.prefix}:rpc:requests`;
    const replyKey = `${this.prefix}:rpc:reply:${request.requestId}`;
    let published = false;
    let lastError: unknown;
    for (let attempt = 0; attempt < this.reconnectAttempts && this.now() < deadline; attempt += 1) {
      let client: RedisCommandClient | undefined;
      try {
        client = this.options.clientFactory();
        await this.withDeadline(this.connect(client), client, deadline);
        if (!published) {
          await this.withDeadline(client.sendCommand(["XADD", requestKey, "*", "payload", payload]), client, deadline);
          published = true;
        }
        while (this.now() < deadline) {
          const response = await this.withDeadline(client.sendCommand(["GET", replyKey]), client, deadline);
          if (typeof response === "string") {
            if (new TextEncoder().encode(response).byteLength > 1_500_000) {
              throw new RedisBridgeError("INTERNAL", "World response exceeds the byte limit");
            }
            let parsed: WorldResult;
            try {
              parsed = WorldResultSchema.parse(JSON.parse(response));
            } catch (error) {
              throw new RedisBridgeError("INTERNAL", "World response failed schema validation", { cause: error });
            }
            if (parsed.requestId !== request.requestId) {
              throw new RedisBridgeError("INTERNAL", "World reply request ID does not match");
            }
            return parsed;
          }
          await this.sleep(Math.min(this.pollIntervalMs, deadline - this.now()));
        }
      } catch (error) {
        if (error instanceof RedisBridgeError) throw error;
        lastError = error;
      } finally {
        if (client?.isOpen) await client.close();
      }
    }
    if (lastError !== undefined) throw new RedisBridgeError("INTERNAL", "Redis world bridge connection failed", { cause: lastError });
    throw new RedisBridgeError("TIMEOUT", "Timed out waiting for the Paper world response");
  }

  async getSnapshot<T>(snapshotKey: string, validator: SnapshotValidator<T>): Promise<T> {
    if (!/^festas:ai:snapshot:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(snapshotKey)) {
      throw new RedisBridgeError("INTERNAL", "Snapshot key is outside the bridge namespace");
    }
    const deadline = this.now() + this.timeoutMs;
    let lastError: unknown;
    for (let attempt = 0; attempt < this.reconnectAttempts && this.now() < deadline; attempt += 1) {
      let client: RedisCommandClient | undefined;
      try {
        client = this.options.clientFactory();
        await this.withDeadline(this.connect(client), client, deadline);
        const snapshot = await this.withDeadline(client.sendCommand(["GET", snapshotKey]), client, deadline);
        if (typeof snapshot !== "string") {
          throw new RedisBridgeError("TIMEOUT", "Snapshot is missing or has expired");
        }
        if (new TextEncoder().encode(snapshot).byteLength > 1_048_576) {
          throw new RedisBridgeError("INTERNAL", "Paper bridge snapshot exceeds the byte limit");
        }
        try {
          return validator.parse(JSON.parse(snapshot));
        } catch (error) {
          throw new RedisBridgeError("INTERNAL", "Paper bridge snapshot failed schema validation", { cause: error });
        }
      } catch (error) {
        if (error instanceof RedisBridgeError) throw error;
        lastError = error;
      } finally {
        if (client?.isOpen) await client.close();
      }
    }
    if (lastError !== undefined) throw new RedisBridgeError("INTERNAL", "Redis bridge connection failed", { cause: lastError });
    throw new RedisBridgeError("TIMEOUT", "Timed out reading Paper bridge snapshot");
  }

  private async connect(client: RedisCommandClient): Promise<void> {
    if (!client.isOpen) await client.connect();
    if (!client.isOpen) throw new Error("Redis client did not enter the open state");
  }

  private async requestBuild(request: BuildRequest): Promise<BuildResult> {
    const deadline = Math.min(Date.parse(request.deadline), this.now() + this.buildTimeoutMs);
    if (deadline <= this.now()) throw new RedisBridgeError("TIMEOUT", "Bridge request deadline has expired");
    const requestKey = `${this.prefix}:rpc:requests`;
    const replyKey = `${this.prefix}:rpc:reply:${request.requestId}`;
    const payload = JSON.stringify(request);
    if (new TextEncoder().encode(payload).byteLength > 20 * 1024 * 1024) {
      throw new RedisBridgeError("INTERNAL", "Paper build request exceeds the byte limit");
    }
    let published = false;
    let lastError: unknown;

    for (let attempt = 0; attempt < this.reconnectAttempts && this.now() < deadline; attempt += 1) {
      let client: RedisCommandClient | undefined;
      try {
        client = this.options.clientFactory();
        await this.withDeadline(this.connect(client), client, deadline);
        if (!published) {
          await this.withDeadline(client.sendCommand(["XADD", requestKey, "*", "payload", payload]), client, deadline);
          published = true;
        }
        while (this.now() < deadline) {
          const response = await this.withDeadline(client.sendCommand(["GET", replyKey]), client, deadline);
          if (typeof response === "string") {
            if (new TextEncoder().encode(response).byteLength > 4_096) {
              throw new RedisBridgeError("INTERNAL", "Paper build response exceeds the byte limit");
            }
            const parsed = BuildResultSchema.parse(JSON.parse(response));
            if (parsed.requestId !== request.requestId || parsed.jobId !== request.jobId) {
              throw new RedisBridgeError("INTERNAL", "Build reply request IDs do not match");
            }
            return parsed;
          }
          await this.sleep(Math.min(this.pollIntervalMs, deadline - this.now()));
        }
      } catch (error) {
        if (error instanceof RedisBridgeError && error.code === "TIMEOUT") throw error;
        if (error instanceof RedisBridgeError) throw error;
        lastError = error;
      } finally {
        if (client?.isOpen) await client.close();
      }
    }
    if (lastError !== undefined) throw new RedisBridgeError("INTERNAL", "Redis build bridge connection failed", { cause: lastError });
    throw new RedisBridgeError("TIMEOUT", "Timed out waiting for Paper build response");
  }

  private async withDeadline<T>(operation: Promise<T>, client: RedisCommandClient, deadline: number): Promise<T> {
    const remaining = deadline - this.now();
    if (remaining <= 0) throw new RedisBridgeError("TIMEOUT", "Timed out waiting for Paper bridge response");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(new RedisBridgeError("TIMEOUT", "Timed out waiting for Paper bridge response"));
            void client.close().catch(() => undefined);
          }, remaining);
        })
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

export class RedisBridgeError extends Error {
  constructor(readonly code: "TIMEOUT" | "INTERNAL", message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RedisBridgeError";
  }
}

export interface InMemoryBridgeOptions {
  handler: (request: BridgeRequest) => Promise<BridgeResponse> | BridgeResponse;
  latencyMs?: number;
  fail?: (request: BridgeRequest) => Error | undefined;
}

export class InMemoryBridgeAdapter {
  constructor(private readonly options: InMemoryBridgeOptions) {}

  async request(input: unknown): Promise<BridgeResponse> {
    const request = BridgeRequestSchema.parse(input);
    if (this.options.latencyMs) {
      await new Promise((resolve) => setTimeout(resolve, this.options.latencyMs));
    }
    const failure = this.options.fail?.(request);
    if (failure) throw failure;
    const response = BridgeResponseSchema.parse(await this.options.handler(request));
    if (response.requestId !== request.requestId) {
      throw new RedisBridgeError("INTERNAL", "Bridge reply request ID does not match");
    }
    return response;
  }
}

export interface InMemoryBuildBridgeOptions {
  handler: (request: BuildRequest) => Promise<BuildResult> | BuildResult;
}

export class InMemoryBuildBridgeAdapter {
  constructor(private readonly options: InMemoryBuildBridgeOptions) {}

  async request(input: unknown): Promise<BuildResult> {
    const request = BuildRequestSchema.parse(input);
    const response = BuildResultSchema.parse(await this.options.handler(request));
    if (response.requestId !== request.requestId || response.jobId !== request.jobId) {
      throw new RedisBridgeError("INTERNAL", "Build reply request IDs do not match");
    }
    return response;
  }
}
