import { createBot, type Bot, type BotOptions } from "mineflayer";
import { ChatService, shouldRespondToNearbyChat, shouldRespondToPublicChat } from "./chat-service.js";
import type { ArchitectConfig, BotConfig } from "./config.js";
import { BotDatabase } from "./database.js";
import { GeminiProvider, REASONING_MODELS } from "./gemini-provider.js";
import { reconnectDelayMs } from "./reconnect.js";
import { createServerRouteController } from "./server-routing.js";
import { RedisBridgeClient } from "@festas/shared";
import { CityArchitect, type ArchitectBridge } from "./architect-loop.js";
import { RespClient } from "./architect-resp.js";
import { FLAGSHIPS, freeLadder, plannerModel, plannerProvider, quotaLimited, releaseLegacyDailyBlocks, RESEARCH_MODEL, splitDailyBlocks } from "./architect-provider.js";
import { SettlementLoop } from "./settlement-loop.js";
import { GeminiQuotaRouter } from "@festas/world-brain";
import {
  createBotPresenceController,
  createMineflayerPresenceNavigation,
  type BotPresenceNavigation
} from "./bot-presence.js";

interface BotRuntimeDependencies {
  createBot?: (options: BotOptions) => Bot;
  reconnectDelayMs?: typeof reconnectDelayMs;
  createArchitectBridge?: () => ArchitectBridge;
  createPresenceNavigation?: (bot: Bot) => BotPresenceNavigation;
}

const ROUTE_VERIFICATION_TIMEOUT_MS = 15_000;

/**
 * Gigabuild steps that did real work (a tile stamped, a leg built, ground surveyed or a site candidate judged) and whose
 * successor can follow at once. Waits for the model, the server or Chunky keep the slower rhythm.
 */
const GIGA_BRISK = new Set([
  "giga-stamped", "giga-tile-done", "giga-leg-built", "giga-leg-planned", "giga-planned", "giga-macro-survey", "giga-macro-ranked",
  "giga-macro-refined", "giga-macro-profile", "giga-macro-trial", "giga-macro-draft", "giga-macro-detail", "giga-macro-frontier",
  "giga-macro-restart", "giga-site-rejected"
]);

function redisClient(config: ArchitectConfig): RespClient {
  return new RespClient({
    host: config.redisHost, port: config.redisPort,
    username: config.redisUsername, password: config.redisPassword
  });
}

export async function publishStatus(config: ArchitectConfig, payload: string): Promise<void> {
  const client = redisClient(config);
  const timeout = setTimeout(() => void client.close(), 5_000);
  try {
    await client.connect();
    if (await client.sendCommand(["SET", "festas:ai:public_status", payload, "EX", "180"]) !== "OK")
      throw new Error("Status publication failed");
  } finally {
    clearTimeout(timeout);
    await client.close();
  }
}

function visitorIdea(message: string) {
  if (message.length > 160 || /[\/\d]|n['’]t\b|\b(?:no|not|never|dont|kein\w*|nicht|nie|ohne|remove|destroy|abreißen)\b/iu.test(message))
    return;
  if (!/\b(?:please|nice|love|great|would like|could you|how about|bitte|gerne?|toll|cool|schön|wünsche|wie wäre|kannst du)\b/iu.test(message))
    return;
  const categories = [
    ["house", /\b(?:house|haus)\b/i], ["road", /\b(?:road|street|weg|strasse|straße)\b/i],
    ["garden", /\b(?:garden|garten)\b/i], ["park", /\bpark\b/i], ["bridge", /\b(?:bridge|brücke)\b/i]
  ] as const;
  return categories.find(([, pattern]) => pattern.test(message))?.[0];
}

export function startBotClient(
  config: BotConfig,
  dependencies: BotRuntimeDependencies = {}
): () => Promise<void> {
  const freeGemini = config.geminiFreeApiKey
    ? new GeminiProvider(config.geminiFreeApiKey, { disableThinking: true }) : undefined;
  if (config.geminiFreeApiKey && config.geminiFreeApiKey === config.geminiApiKey) throw new Error("Gemini keys must be distinct");
  const paidGemini = config.geminiApiKey && config.architect?.modelPool &&
    config.geminiPaidLimits.maxRequestsPerUtcDay > 0 && config.geminiPaidLimits.maxTokensPerUtcDay > 0
    ? new GeminiProvider(config.geminiApiKey, { disableThinking: true }) : undefined;
  if (freeGemini && (!freeGemini.supportsGatewayModel(config.geminiFreeModel) || REASONING_MODELS.has(config.geminiFreeModel))) {
    throw new Error("Unsupported Gemini free-tier model");
  }
  if (paidGemini && !FLAGSHIPS.some(m => m.model === config.geminiPaidModel)) {
    throw new Error("Unsupported Gemini paid escalation model");
  }
  if (config.architect && !freeGemini) throw new Error("Architect requires GEMINI_API_KEY_FREE");
  const db = new BotDatabase(config.sqlitePath);
  const router = freeGemini && new GeminiQuotaRouter({
    freeProvider: freeGemini,
    ...(paidGemini ? { paidProvider: paidGemini } : {}),
    store: { get: key => db.getArchitectMeta(key), set: (key, value) => db.setArchitectMeta(key, value) },
    freeModel: config.geminiFreeModel,
    paidModel: config.geminiPaidModel,
    freeAlternates: [RESEARCH_MODEL, "gemini-2.5-flash-lite", "gemini-3.5-flash-lite"],
    freeLadder: freeLadder(config.geminiFreeModel),
    previousPaidUsage: day => db.previousGeminiUsage(day),
    maxInFlight: 3,
    freeLimits: config.geminiFreeLimits,
    paidLimits: config.geminiPaidLimits
  });
  const provider = router && quotaLimited(db, router);
  if (router && releaseLegacyDailyBlocks(db, router)) console.info("Gemini free-tier daily block cut back to the next refill");
  if (router && splitDailyBlocks(db, router, plannerModel(config.geminiFreeModel))) console.info("Gemini free-tier daily block moved onto its model; the other free models take over");
  if (provider) console.info("Gemini free-tier key serves routine requests");
  const chat = new ChatService({
    db,
    provider,
    model: config.geminiFreeModel,
    priceTableVersion: "free-tier-v1",
    dailyBudgetMicrousd: config.dailyBudgetMicrousd,
    dailyTokenBudget: config.dailyTokenBudget,
    inputUsdPerMillion: 0,
    outputUsdPerMillion: 0,
    settlementSummary: () => settlement?.summary(),
    positiveFeedback: player => settlement?.feedback(player)
  });

  const architectConfig = config.architect;
  const architect = architectConfig ? new CityArchitect({
    world: architectConfig.world,
    presenceWorld: config.targetServer,
    zone: architectConfig.zone,
    maxRadiusCells: architectConfig.maxRadiusCells,
    bridge: dependencies.createArchitectBridge?.() ?? new RedisBridgeClient({
      clientFactory: () => redisClient(architectConfig),
      timeoutMs: 5_000,
      buildTimeoutMs: 300_000
    }),
    store: {
      getMeta: key => db.getArchitectMeta(key),
      setMeta: (key, value) => db.setArchitectMeta(key, value),
      getCell: (i, j) => db.getArchitectCell(i, j),
      putCell: record => db.putArchitectCell(record),
      listCells: () => db.listArchitectCells()
    },
    announce: message => { void speak(message); }
  }) : undefined;
  const settlement = architect && architectConfig && provider
    ? new SettlementLoop(db, architect, architectConfig, config.sqlitePath, config.geminiFreeModel,
      plannerProvider({ ...config, geminiModel: config.geminiFreeModel }, db, provider, architectConfig.plannerIntervalMs,
        router, { research: true, freeTier: true }),
      (payload: string) => publishStatus(architectConfig, payload))
    : undefined;
  if (settlement) console.info("Architect autonomous settlement enabled");

  let bot: Bot | undefined;
  /** Bridge chat first (Paper enforces signed chat); plain client chat only while the bridge cannot speak. */
  const speak = async (text: string, to?: string) => {
    if (architect && await architect.say(text, to)) return;
    try {
      if (to) bot?.whisper(to, text);
      else bot?.chat(text);
    } catch { /* Chat is best-effort. */ }
  };
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopping = false;
  let clearTimersForCurrentConnection = (): void => {};
  const activeChatTasks = new Set<Promise<void>>();
  let activeArchitectTask: Promise<void> | undefined;
  const makeBot = dependencies.createBot ?? createBot;
  const getReconnectDelayMs = dependencies.reconnectDelayMs ?? reconnectDelayMs;
  const trackChatTask = (task: Promise<void>, label: string): void => {
    const tracked = task.catch(() => console.error(label));
    activeChatTasks.add(tracked);
    void tracked.finally(() => activeChatTasks.delete(tracked));
  };

  const connect = (): void => {
    if (stopping) return;
    let currentBot: Bot;
    try {
      currentBot = makeBot({
        host: config.host,
        port: config.port,
        username: config.username,
        auth: config.auth,
        respawn: false,
        version: config.protocolVersion,
        profilesFolder: config.authCacheDir
      });
      bot = currentBot;
    } catch {
      scheduleReconnect();
      return;
    }

    let reconnectScheduled = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let presenceNavigation: BotPresenceNavigation | undefined;
    let presenceNavigationUnavailable = false;
    const getPresenceNavigation = (): BotPresenceNavigation | undefined => {
      if (presenceNavigation || presenceNavigationUnavailable) return presenceNavigation;
      try {
        presenceNavigation = (dependencies.createPresenceNavigation ?? createMineflayerPresenceNavigation)(currentBot);
      } catch {
        presenceNavigationUnavailable = true;
        console.warn("Presence navigation is unavailable");
      }
      return presenceNavigation;
    };
    const lazyNavigation: BotPresenceNavigation = {
      isInWater: () => getPresenceNavigation()?.isInWater() ?? false,
      findSafeDryBlock: radius => getPresenceNavigation()?.findSafeDryBlock(radius) ?? Promise.resolve(false),
      visitJobSite: (job, maxDistance) =>
        getPresenceNavigation()?.visitJobSite(job, maxDistance) ?? Promise.resolve(false),
      lookAtJob: job => getPresenceNavigation()?.lookAtJob(job) ?? Promise.resolve(),
      stop: () => presenceNavigation?.stop()
    };
    let routeActive: (() => boolean) | undefined;
    const startPresence = (active: () => boolean) => createBotPresenceController({
      targetServer: config.targetServer,
      getActiveJob: () => active() ? architect?.activeSite() ?? db.getActiveExecutorJob() : undefined,
      navigation: lazyNavigation,
      sendStatus: (message) => { if (active()) void speak(message); },
      sendRescueCommand: () => { if (active()) currentBot.chat("/spawn"); }
    });
    let presence: ReturnType<typeof startPresence> | undefined;
    const routing = createServerRouteController({
      targetServer: config.targetServer,
      command: config.joinServerCommand,
      switchDelayMs: config.switchDelayMs,
      retryDelayMs: config.switchCooldownMs,
      verificationTimeoutMs: ROUTE_VERIFICATION_TIMEOUT_MS,
      sendCommand: (command) => currentBot.chat(command),
      onConfirmed: () => {
        attempt = 0;
        const active = (): boolean => routeActive === active && !stopping && !reconnectScheduled && bot === currentBot;
        routeActive = active;
        console.info(`Proxy routing confirmed for target ${config.targetServer}`);
        if (!settlement) {
          presence = startPresence(active);
          presence.start();
        }
        scheduleIdleLook();
        scheduleArchitect(10_000, active);
      },
      onLost: () => clearRoute(),
      onUnconfirmed: () => console.warn(`Proxy routing was not confirmed for target ${config.targetServer}`)
    });

    let floating = false;
    const setFloating = (enabled: boolean): void => {
      if (enabled === floating) return;
      currentBot.setControlState("jump", enabled);
      floating = enabled;
      if (enabled) console.info("Pilot swimming up");
    };
    let architectTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleArchitect = (delayMs: number, active: () => boolean): void => {
      if (!settlement || !architectConfig || !active()) return;
      if (architectTimer) clearTimeout(architectTimer);
      architectTimer = setTimeout(() => {
        architectTimer = undefined;
        const position = currentBot.entity?.position;
        if (!active()) return;
        if (!position || activeArchitectTask) {
          scheduleArchitect(5_000, active);
          return;
        }
        let workDelayMs = 5_000;
        activeArchitectTask = settlement.step(currentBot, active)
          .then(outcome => {
            if (outcome === "bridge-written" || outcome === "bridge-confirmed" ||
                outcome === "bridge-reconciled" || outcome === "bridge-isolated" || GIGA_BRISK.has(String(outcome))) workDelayMs = 2_000;
            console.info(`Architect step ${outcome}`);
          })
          .catch((error: unknown) => {
            console.warn("Architect step failed");
            if (error instanceof SyntaxError) console.warn("Architect failure (invalid-json)");
            else if (error instanceof Error && error.name === "ZodError") {
              console.warn("Architect failure (invalid-schema)");
              // Field paths and issue codes only, never model text.
              const issues = (error as Error & { issues?: { path: PropertyKey[]; code: string }[] }).issues ?? [];
              for (const issue of issues.slice(0, 5)) {
                const path = issue.path.map(String).join(".").replace(/[^A-Za-z0-9_.]/g, "").slice(0, 80);
                console.warn(`Architect schema issue ${path || "root"} ${issue.code.replace(/[^a-z_]/g, "")}`);
              }
            }
            else if (error instanceof Error && error.message === "Budget exhausted") console.warn("Architect failure (budget)");
            else if (error instanceof Error && error.message === "Gateway call failed") console.warn("Architect failure (gateway)");
            else if (error instanceof Error && error.message === "Charter contains unsuitable or unobserved materials") {
              console.warn("Architect failure (charter-materials)");
            }
            else {
              // Class name and a fixed message fingerprint only; never coordinates or model text.
              const name = error instanceof Error ? error.constructor.name.replace(/[^A-Za-z]/g, "").toLowerCase() : "unknown";
              const kind = error instanceof Error ? error.message.toLowerCase().replace(/[^a-z]+/g, "-")
                .replace(/^-+|-+$/g, "").split("-").slice(0, 4).join("-") : "";
              console.warn(`Architect failure (${name || "error"}-${kind || "none"})`);
            }
          })
          .finally(() => {
            activeArchitectTask = undefined;
            if (active()) scheduleArchitect(settlement.hasJob() ? workDelayMs : Math.min(90_000, architectConfig.intervalMs), active);
          });
      }, delayMs);
    };
    const clearRoute = (): void => {
      routeActive = undefined;
      if (architectTimer) clearTimeout(architectTimer);
      architectTimer = undefined;
      if (idleTimer) clearTimeout(idleTimer);
      try {
        setFloating(false);
        presence?.stop();
        if (settlement) currentBot.pathfinder?.setGoal(null);
      } catch { /* A disconnected client may already have dropped its controls. */ }
      presence = undefined;
    };
    const clearConnectionTimers = (): void => {
      routing.stop();
      clearRoute();
    };
    clearTimersForCurrentConnection = clearConnectionTimers;

    const scheduleConnectionReconnect = (): void => {
      if (reconnectScheduled || stopping) return;
      reconnectScheduled = true;
      clearConnectionTimers();
      scheduleReconnect();
    };

    const scheduleIdleLook = (): void => {
      if (stopping || reconnectScheduled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        const position = currentBot.entity?.position;
        if (position && !settlement?.hasJob()) {
          const nearby = Object.values(currentBot.players)
            .filter((player) => player.username.toLowerCase() !== config.username.toLowerCase() && player.entity)
            .filter((player) => {
              const other = player.entity!.position;
              return Math.hypot(position.x - other.x, position.y - other.y, position.z - other.z) <= 8;
            });
          if (nearby.length > 0) {
            const target = nearby[Math.floor(Math.random() * nearby.length)]!.entity!.position.offset(0, 1, 0);
            void currentBot.lookAt(target, true).catch(() => undefined);
          }
        }
        scheduleIdleLook();
      }, 15_000 + Math.floor(Math.random() * 15_000));
    };

    const handleMessage = async (username: string, message: string, privateMessage: boolean): Promise<void> => {
      const active = routeActive;
      if (!active?.() || username.toLowerCase() === currentBot.username.toLowerCase()) return;
      const player = currentBot.players[username];
      const playerUuid = player?.uuid ?? `name:${username.toLowerCase()}`;
      await chat.handle(playerUuid, username, message, (text) => {
        if (!active()) return;
        void speak(text, privateMessage ? username : undefined);
      });
    };

    currentBot.on("physicsTick", () => {
      if (!routeActive?.()) return;
      const entity = currentBot.entity;
      setFloating(!presence?.isNavigating() && currentBot.game?.gameMode === "survival" && !!entity &&
        "isInWater" in entity && entity.isInWater === true);
    });
    currentBot.on("death", () => {
      if (stopping || reconnectScheduled) return;
      console.error("Pilot stopped after death");
      stopping = true;
      clearConnectionTimers();
      currentBot.quit("Survival protection check required");
    });
    currentBot.on("spawn", () => {
      if (stopping || reconnectScheduled) return;
      routing.onSpawn();
    });

    currentBot.on("login", () => {
      if (stopping || reconnectScheduled) return;
      routing.onLogin();
    });

    currentBot.on("respawn", () => {
      if (stopping || reconnectScheduled) return;
      routing.onRespawn();
    });

    currentBot.on("messagestr", (message, position) => routing.onMessage(message, position));
    currentBot.on("chat", (username, message) => {
      if (!routeActive?.() || username.toLowerCase() === currentBot.username.toLowerCase()) return;
      const aliases = [config.username, "Festas", "Architect"];
      const isNearby = isNearbyPlayer(username, currentBot, 12);
      if (settlement && isNearby) {
        const category = visitorIdea(message);
        if (category) {
          try { settlement.idea(category); } catch { console.warn("Visitor idea unavailable"); }
        }
      }
      if (shouldRespondToPublicChat(message, aliases) || (isNearby && shouldRespondToNearbyChat(message))) {
        trackChatTask(handleMessage(username, message, false), "Chat processing failed");
      }
    });
    currentBot.on("whisper", (username, message) => {
      trackChatTask(handleMessage(username, message, true), "Whisper processing failed");
    });
    currentBot.on("kicked", () => {
      scheduleConnectionReconnect();
      try { currentBot.end(); } catch { /* The connection may already be closed. */ }
    });
    currentBot.on("error", () => {
      scheduleConnectionReconnect();
      try { currentBot.end(); } catch { /* The connection may already be closed. */ }
    });
    currentBot.on("end", () => scheduleConnectionReconnect());
  };

  const scheduleReconnect = (): void => {
    if (stopping || reconnectTimer) return;
    const delay = getReconnectDelayMs(attempt++);
    console.warn(`Minecraft connection ended; reconnecting in ${delay}ms (attempt ${attempt})`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connect();
    }, delay);
  };

  connect();
  return async () => {
    if (stopping) return;
    stopping = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    clearTimersForCurrentConnection();
    try { bot?.quit("Bot shutting down"); } catch { /* The connection may already be closed. */ }
    await Promise.all(activeChatTasks);
    await activeArchitectTask;
    await settlement?.settleBackground();
    db.close();
  };
}

function isNearbyPlayer(username: string, bot: Bot | undefined, maxDistance: number): boolean {
  const origin = bot?.entity?.position;
  const target = bot?.players[username]?.entity?.position;
  if (!origin || !target) return false;
  return Math.hypot(origin.x - target.x, origin.y - target.y, origin.z - target.z) <= maxDistance;
}
