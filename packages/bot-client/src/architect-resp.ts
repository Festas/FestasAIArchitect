import { Socket } from "node:net";
import type { RedisCommandClient } from "@festas/shared";

export interface RespClientOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  connectTimeoutMs?: number;
  maxReplyBytes?: number;
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void };
type Parsed = { value: unknown; next: number } | undefined;

export class RespError extends Error {}

/** Minimal RESP2 client for the bridge's XADD/GET contract; never logs arguments or replies. */
export class RespClient implements RedisCommandClient {
  isOpen = false;
  private socket: Socket | undefined;
  private buffer: Buffer = Buffer.alloc(0);
  private readonly pending: Pending[] = [];
  private readonly maxReplyBytes: number;

  constructor(private readonly options: RespClientOptions) {
    this.maxReplyBytes = options.maxReplyBytes ?? 2 * 1024 * 1024;
  }

  async connect(): Promise<void> {
    if (this.isOpen) return;
    const socket = new Socket();
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("Redis connect timed out"));
      }, this.options.connectTimeoutMs ?? 3_000);
      socket.once("error", error => {
        clearTimeout(timer);
        reject(new Error(`Redis connection failed: ${(error as NodeJS.ErrnoException).code ?? "error"}`));
      });
      socket.connect(this.options.port, this.options.host, () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.isOpen = true;
    socket.on("data", chunk => this.onData(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
    socket.on("error", () => this.fail(new Error("Redis connection error")));
    socket.on("close", () => this.fail(new Error("Redis connection closed")));
    if (this.options.password) {
      const auth = this.options.username
        ? ["AUTH", this.options.username, this.options.password]
        : ["AUTH", this.options.password];
      try {
        await this.sendCommand(auth);
      } catch {
        await this.close();
        throw new Error("Redis authentication failed");
      }
    }
  }

  sendCommand(command: string[]): Promise<unknown> {
    if (!this.isOpen || !this.socket) return Promise.reject(new Error("Redis client is not connected"));
    const parts = [`*${command.length}\r\n`];
    for (const argument of command) parts.push(`$${Buffer.byteLength(argument)}\r\n${argument}\r\n`);
    return new Promise((resolve, reject) => {
      this.pending.push({ resolve, reject });
      this.socket!.write(parts.join(""));
    });
  }

  async close(): Promise<void> {
    const socket = this.socket;
    this.isOpen = false;
    this.socket = undefined;
    if (socket && !socket.destroyed) socket.destroy();
    this.fail(new Error("Redis client closed"));
  }

  private fail(error: Error): void {
    this.isOpen = false;
    while (this.pending.length > 0) this.pending.shift()!.reject(error);
  }

  private onData(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > this.maxReplyBytes) {
      this.fail(new Error("Redis reply exceeds the byte limit"));
      this.socket?.destroy();
      return;
    }
    for (;;) {
      let parsed: Parsed;
      try {
        parsed = parseReply(this.buffer, 0);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error("Invalid Redis reply"));
        this.socket?.destroy();
        return;
      }
      if (!parsed) return;
      this.buffer = this.buffer.subarray(parsed.next);
      const waiter = this.pending.shift();
      if (!waiter) continue;
      if (parsed.value instanceof RespError) waiter.reject(parsed.value);
      else waiter.resolve(parsed.value);
    }
  }
}

export function parseReply(buffer: Buffer, offset: number): Parsed {
  if (offset >= buffer.length) return undefined;
  const lineEnd = buffer.indexOf("\r\n", offset);
  if (lineEnd < 0) return undefined;
  const type = String.fromCharCode(buffer[offset]!);
  const line = buffer.toString("utf8", offset + 1, lineEnd);
  const next = lineEnd + 2;
  switch (type) {
    case "+":
      return { value: line, next };
    case "-":
      // Server error text never contains command arguments; keep only the error class.
      return { value: new RespError(`Redis error: ${line.split(" ")[0] ?? "ERR"}`), next };
    case ":":
      return { value: Number(line), next };
    case "$": {
      const length = Number(line);
      if (!Number.isSafeInteger(length) || length < -1) throw new Error("Invalid Redis bulk length");
      if (length === -1) return { value: null, next };
      if (buffer.length < next + length + 2) return undefined;
      return { value: buffer.toString("utf8", next, next + length), next: next + length + 2 };
    }
    case "*": {
      const count = Number(line);
      if (!Number.isSafeInteger(count) || count < -1 || count > 1_000_000) throw new Error("Invalid Redis array length");
      if (count === -1) return { value: null, next };
      const values: unknown[] = [];
      let cursor = next;
      for (let index = 0; index < count; index += 1) {
        const item = parseReply(buffer, cursor);
        if (!item) return undefined;
        values.push(item.value);
        cursor = item.next;
      }
      return { value: values, next: cursor };
    }
    default:
      throw new Error("Unsupported Redis reply type");
  }
}
