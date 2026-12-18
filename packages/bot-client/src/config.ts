import { chmodSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { SettlementBoundsSchema } from "@festas/shared";

export interface BotConfig {
  host: string;
  port: number;
  username: string;
  auth: "microsoft" | "offline";
  protocolVersion: string;
  authCacheDir: string;
  targetServer: string;
  joinServerCommand: string;
  switchDelayMs: number;
  switchCooldownMs: number;
  sqlitePath: string;
  geminiApiKey: string;
  /** Dedicated free key for all routine traffic; no paid fallback. */
  geminiFreeApiKey?: string;
  geminiFreeModel: string;
  geminiPaidModel: string;
  geminiFreeLimits: { rpm: number; tpm: number; rpd: number };
  geminiPaidLimits: { maxRequestsPerUtcDay: number; maxTokensPerUtcDay: number };
  geminiModel: string;
  priceTableVersion: string;
  dailyBudgetMicrousd: number;
  dailyTokenBudget: number;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  architect?: ArchitectConfig;
}

export interface ArchitectConfig {
  frontier?: boolean;
  bridgeBuild?: boolean;
  bridgeReach?: number;
  /** Master plans and gigabuilds far from the home settlement (needs frontier and bridgeBuild). */
  giga?: boolean;
  /** Allow policy-approved flagship milestones within both daily breakers. */
  modelPool?: boolean;
  redisHost: string;
  redisPort: number;
  redisUsername: string;
  redisPassword: string;
  world: string;
  zone: { minX: number; maxX: number; minZ: number; maxZ: number };
  intervalMs: number;
  maxRadiusCells: number;
  plannerIntervalMs: number;
  resourceMode: "HYBRID_DEPOT" | "AUTONOMOUS_SURVIVAL";
  minY: number;
  maxY: number;
}

function integer(value: string | undefined, name: string, fallback: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} must be an integer`);
  return parsed;
}

function nonNegativeInteger(value: string | undefined, name: string, fallback: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${name} must be a non-negative integer`);
  return parsed;
}

function boundedPositiveInteger(value: string | undefined, name: string, fallback: number, maximum: number): number {
  const parsed = positiveInteger(value, name, fallback);
  if (parsed > maximum) throw new Error(`${name} must not exceed ${maximum}`);
  return parsed;
}

function readSecretFile(path: string, name: string): string {
  try {
    const secretPath = resolve(path);
    const secretStat = statSync(secretPath);
    if (!secretStat.isFile() || secretStat.size <= 0 || secretStat.size > 4096) throw new Error("size");
    const value = readFileSync(secretPath, "utf8").trim();
    if (!value) throw new Error("empty");
    return value;
  } catch {
    throw new Error(`${name} could not be read`);
  }
}

export function loadArchitectConfig(env: NodeJS.ProcessEnv): ArchitectConfig | undefined {
  if (env.ARCHITECT_ENABLED !== "true") return undefined;
  const world = required(env.ARCHITECT_WORLD, "ARCHITECT_WORLD", "world");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(world)) throw new Error("ARCHITECT_WORLD is invalid");
  const zone = {
    minX: integer(env.ARCHITECT_ZONE_MIN_X, "ARCHITECT_ZONE_MIN_X", -256),
    maxX: integer(env.ARCHITECT_ZONE_MAX_X, "ARCHITECT_ZONE_MAX_X", 255),
    minZ: integer(env.ARCHITECT_ZONE_MIN_Z, "ARCHITECT_ZONE_MIN_Z", -256),
    maxZ: integer(env.ARCHITECT_ZONE_MAX_Z, "ARCHITECT_ZONE_MAX_Z", 255)
  };
  if (zone.minX > zone.maxX || zone.minZ > zone.maxZ) throw new Error("ARCHITECT_ZONE bounds are invalid");
  const intervalMs = positiveInteger(env.ARCHITECT_INTERVAL_MS, "ARCHITECT_INTERVAL_MS", 90_000);
  if (intervalMs < 15_000) throw new Error("ARCHITECT_INTERVAL_MS must be at least 15000");
  const maxRadiusCells = positiveInteger(env.ARCHITECT_MAX_RADIUS_CELLS, "ARCHITECT_MAX_RADIUS_CELLS", 5);
  if (maxRadiusCells > 12) throw new Error("ARCHITECT_MAX_RADIUS_CELLS must be at most 12");
  const resourceMode = env.RESOURCE_AUTONOMY_MODE ?? "HYBRID_DEPOT";
  if (resourceMode !== "HYBRID_DEPOT" && resourceMode !== "AUTONOMOUS_SURVIVAL") {
    throw new Error("Unsupported RESOURCE_AUTONOMY_MODE");
  }
  const limits = env.AI_SETTLEMENT_BOUNDS
    ? SettlementBoundsSchema.parse(JSON.parse(env.AI_SETTLEMENT_BOUNDS))
    : { world, ...zone, minY: -64, maxY: 319 };
  if (limits.world !== world || limits.minY < -64 || limits.maxY > 319 ||
      limits.minX < zone.minX || limits.maxX > zone.maxX || limits.minZ < zone.minZ || limits.maxZ > zone.maxZ)
    throw new Error("AI_SETTLEMENT_BOUNDS must be inside the architect zone");
  const plannerMinutes = positiveInteger(env.PLANNER_INTERVAL_MINUTES, "PLANNER_INTERVAL_MINUTES", 6);
  if (plannerMinutes < 5 || plannerMinutes > 1_440) throw new Error("PLANNER_INTERVAL_MINUTES must be between 5 and 1440");
  return {
    redisHost: required(env.ARCHITECT_REDIS_HOST, "ARCHITECT_REDIS_HOST"),
    redisPort: positiveInteger(env.ARCHITECT_REDIS_PORT, "ARCHITECT_REDIS_PORT", 6380),
    redisUsername: required(env.ARCHITECT_REDIS_USERNAME, "ARCHITECT_REDIS_USERNAME", "ai_bot"),
    redisPassword: readSecretFile(required(env.ARCHITECT_REDIS_PASSWORD_FILE, "ARCHITECT_REDIS_PASSWORD_FILE"),
      "ARCHITECT_REDIS_PASSWORD_FILE"),
    world,
    zone: { minX: limits.minX, maxX: limits.maxX, minZ: limits.minZ, maxZ: limits.maxZ },
    frontier: env.ARCHITECT_FRONTIER === "true" && !env.AI_SETTLEMENT_BOUNDS,
    bridgeBuild: env.ARCHITECT_BRIDGE_BUILD === "true",
    giga: env.ARCHITECT_GIGA === "true" && env.ARCHITECT_FRONTIER === "true" && env.ARCHITECT_BRIDGE_BUILD === "true" && !env.AI_SETTLEMENT_BOUNDS,
    modelPool: env.ARCHITECT_MODEL_POOL === "true",
    bridgeReach: Math.min(95, Math.max(1, Number.parseInt(env.ARCHITECT_BRIDGE_REACH ?? "5", 10) || 5)),
    intervalMs,
    maxRadiusCells,
    minY: limits.minY, maxY: limits.maxY, resourceMode,
    plannerIntervalMs: plannerMinutes * 60_000
  };
}

function required(value: string | undefined, name: string, fallback?: string): string {
  const resolved = value ?? fallback;
  if (!resolved?.trim()) throw new Error(`${name} must be configured`);
  return resolved.trim();
}

function positiveInteger(value: string | undefined, name: string, fallback: number): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

function pricePerMillion(value: string | undefined, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${name} must be a positive USD-per-million-token price`);
  return parsed;
}

export function parseUsdToMicrousd(value: string): number {
  if (!/^\d+(?:\.\d{1,6})?$/.test(value)) throw new Error("MAX_DAILY_LLM_BUDGET_USD must have at most six decimal places");
  const [whole, fraction = ""] = value.split(".");
  const micros = BigInt(whole!) * 1_000_000n + BigInt(fraction.padEnd(6, "0"));
  if (micros <= 0n || micros > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("MAX_DAILY_LLM_BUDGET_USD must be positive and within the safe integer range");
  }
  return Number(micros);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BotConfig {
  const auth = required(env.MC_AUTH, "MC_AUTH", "microsoft");
  if (auth !== "microsoft" && auth !== "offline") throw new Error("MC_AUTH must be microsoft or offline");
  if (auth === "offline" && env.MC_ALLOW_OFFLINE_AUTH !== "true") {
    throw new Error("Offline auth requires MC_ALLOW_OFFLINE_AUTH=true");
  }

  const targetServer = required(env.MC_TARGET_SERVER, "MC_TARGET_SERVER", "survival");
  if (!/^[a-z0-9_-]{1,32}$/i.test(targetServer)) throw new Error("MC_TARGET_SERVER is invalid");
  const joinServerCommand = required(env.MC_JOIN_SERVER_COMMAND, "MC_JOIN_SERVER_COMMAND", `/server ${targetServer}`);
  if (!new RegExp(`^/server\\s+${targetServer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i").test(joinServerCommand)) {
    throw new Error("MC_JOIN_SERVER_COMMAND must be /server followed by MC_TARGET_SERVER");
  }

  const authCacheDir = resolve(required(env.AUTH_CACHE_DIR, "AUTH_CACHE_DIR", "/data/auth-cache"));
  mkdirSync(authCacheDir, { recursive: true, mode: 0o700 });
  chmodSync(authCacheDir, 0o700);
  const sqlitePath = resolve(required(env.SQLITE_PATH, "SQLITE_PATH", "/data/architect.sqlite"));
  const budgetUsd = required(env.MAX_DAILY_LLM_BUDGET_USD, "MAX_DAILY_LLM_BUDGET_USD", "2.00");
  const apiKeyFile = env.GEMINI_API_KEY_FILE?.trim();
  const environmentApiKey = env.GEMINI_API_KEY?.trim() ?? "";
  if (apiKeyFile && environmentApiKey) {
    throw new Error("Configure GEMINI_API_KEY or GEMINI_API_KEY_FILE, not both");
  }
  let geminiApiKey = environmentApiKey;
  if (apiKeyFile) {
    try {
      const secretPath = resolve(apiKeyFile);
      const secretStat = statSync(secretPath);
      if (!secretStat.isFile() || secretStat.size <= 0 || secretStat.size > 4096) {
        throw new Error("Invalid Gemini key file size or type");
      }
      geminiApiKey = readFileSync(secretPath, "utf8").trim();
    } catch {
      throw new Error("GEMINI_API_KEY_FILE could not be read");
    }
    if (!geminiApiKey) throw new Error("GEMINI_API_KEY_FILE must not be empty");
  }

  const freeEnvironmentApiKey = env.GEMINI_API_KEY_FREE?.trim() ?? "";
  const currentFreeKeyFile = env.GEMINI_API_KEY_FREE_FILE?.trim();
  const legacyFreeKeyFile = env.GEMINI_FREE_API_KEY_FILE?.trim();
  if (currentFreeKeyFile && legacyFreeKeyFile) throw new Error("Configure only one free Gemini key file");
  const freeKeyFile = currentFreeKeyFile || legacyFreeKeyFile;
  if (freeKeyFile && freeEnvironmentApiKey) throw new Error("Configure GEMINI_API_KEY_FREE or its file, not both");
  const geminiFreeApiKey = freeKeyFile ? readSecretFile(freeKeyFile, "GEMINI_API_KEY_FREE_FILE") : freeEnvironmentApiKey;
  if (geminiFreeApiKey && geminiFreeApiKey === geminiApiKey) throw new Error("Gemini keys must be distinct");
  if (geminiFreeApiKey && (geminiFreeApiKey.length > 4096 || /[\r\n]/.test(geminiFreeApiKey))) {
    throw new Error("GEMINI_API_KEY_FREE is invalid");
  }

  const priceTableVersion = required(env.LLM_PRICE_TABLE_VERSION, "LLM_PRICE_TABLE_VERSION");
  if (/^(?:replace|unverified)/i.test(priceTableVersion)) {
    throw new Error("LLM_PRICE_TABLE_VERSION must identify an operator-verified price table");
  }

  return {
    host: required(env.MC_HOST, "MC_HOST", "mc.festas-builds.com"),
    port: positiveInteger(env.MC_PORT, "MC_PORT", 25565),
    username: required(env.MC_BOT_USERNAME, "MC_BOT_USERNAME", "FestasArchitect"),
    auth,
    protocolVersion: required(env.MC_BOT_PROTOCOL_VERSION, "MC_BOT_PROTOCOL_VERSION", "1.21.4"),
    authCacheDir,
    targetServer,
    joinServerCommand,
    switchDelayMs: positiveInteger(env.MC_JOIN_SERVER_DELAY_MS, "MC_JOIN_SERVER_DELAY_MS", 5_000),
    switchCooldownMs: positiveInteger(env.MC_JOIN_SERVER_COOLDOWN_MS, "MC_JOIN_SERVER_COOLDOWN_MS", 60_000),
    sqlitePath,
    geminiApiKey,
    ...(geminiFreeApiKey ? { geminiFreeApiKey } : {}),
    geminiModel: required(env.GEMINI_FLASH_MODEL, "GEMINI_FLASH_MODEL", "gemini-2.5-flash"),
    geminiFreeModel: required(env.GEMINI_FREE_MODEL, "GEMINI_FREE_MODEL", env.GEMINI_FLASH_MODEL?.trim() || "gemini-2.5-flash"),
    geminiPaidModel: required(env.GEMINI_PAID_ESCALATION_MODEL, "GEMINI_PAID_ESCALATION_MODEL", "gemini-3.1-pro-preview"),
    geminiFreeLimits: {
      rpm: boundedPositiveInteger(env.GEMINI_FREE_RPM, "GEMINI_FREE_RPM", 10, 10_000),
      tpm: boundedPositiveInteger(env.GEMINI_FREE_TPM, "GEMINI_FREE_TPM", 250_000, 10_000_000),
      rpd: boundedPositiveInteger(env.GEMINI_FREE_RPD, "GEMINI_FREE_RPD", 1_000, 1_000)
    },
    geminiPaidLimits: {
      maxRequestsPerUtcDay: nonNegativeInteger(env.GEMINI_PAID_MAX_DAILY_REQUESTS, "GEMINI_PAID_MAX_DAILY_REQUESTS", 0),
      maxTokensPerUtcDay: nonNegativeInteger(env.GEMINI_PAID_MAX_DAILY_TOKENS, "GEMINI_PAID_MAX_DAILY_TOKENS", 0)
    },
    dailyBudgetMicrousd: parseUsdToMicrousd(budgetUsd),
    dailyTokenBudget: positiveInteger(env.MAX_DAILY_LLM_TOKENS, "MAX_DAILY_LLM_TOKENS", 200_000),
    priceTableVersion,
    inputUsdPerMillion: pricePerMillion(env.GEMINI_FLASH_INPUT_USD_PER_MILLION, "GEMINI_FLASH_INPUT_USD_PER_MILLION"),
    outputUsdPerMillion: pricePerMillion(env.GEMINI_FLASH_OUTPUT_USD_PER_MILLION, "GEMINI_FLASH_OUTPUT_USD_PER_MILLION"),
    architect: loadArchitectConfig(env)
  };
}
