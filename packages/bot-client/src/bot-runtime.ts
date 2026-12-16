import { createBot, type Bot, type BotOptions } from "mineflayer";
import { ChatService, shouldRespondToNearbyChat, shouldRespondToPublicChat } from "./chat-service.js";
import type { BotConfig } from "./config.js";
import { BotDatabase } from "./database.js";
import { GeminiProvider } from "./gemini-provider.js";
import { reconnectDelayMs } from "./reconnect.js";
import { createServerRouteController } from "./server-routing.js";
import { RedisBridgeClient } from "@festas/shared";
import { CityArchitect, type ArchitectBridge } from "./architect-loop.js";
import { RespClient } from "./architect-resp.js";
import { plannerProvider, quotaLimited } from "./architect-provider.js";
import { SettlementLoop } from "./settlement-loop.js";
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

export function startBotClient(
  config: BotConfig,
  dependencies: BotRuntimeDependencies = {}
): () => Promise<void> {
  const gemini = config.geminiApiKey ? new GeminiProvider(config.geminiApiKey, { disableThinking: true }) : undefined;
  if (gemini && !gemini.supportsGatewayModel(config.geminiModel)) {
    throw new Error("Unsupported Gemini chat model");
  }
  if (config.architect && !gemini) throw new Error("Architect requires a Gemini provider");
  const db = new BotDatabase(config.sqlitePath);
  const provider = gemini && quotaLimited(db, gemini);
  const chat = new ChatService({
    db,
    provider,
    model: config.geminiModel,
    priceTableVersion: config.priceTableVersion,
    dailyBudgetMicrousd: config.dailyBudgetMicrousd,
    dailyTokenBudget: config.dailyTokenBudget,
    inputUsdPerMillion: config.inputUsdPerMillion,
    outputUsdPerMillion: config.outputUsdPerMillion,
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
      clientFactory: () => new RespClient({
        host: architectConfig.redisHost,
        port: architectConfig.redisPort,
        username: architectConfig.redisUsername,
        password: architectConfig.redisPassword
      }),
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
    announce: message => { try { bot?.chat(message); } catch { /* Announcements are best-effort. */ } }
  }) : undefined;
  const settlement = architect && architectConfig && provider
    ? new SettlementLoop(db, architect, architectConfig, config.sqlitePath, config.geminiModel,
      plannerProvider(config, db, provider, architectConfig.plannerIntervalMs))
    : undefined;
  if (settlement) console.info("Architect autonomous settlement enabled");

  let bot: Bot | undefined;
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
    const presence = createBotPresenceController({
      targetServer: config.targetServer,
      getActiveJob: () => architect?.activeSite() ?? db.getActiveExecutorJob(),
      navigation: lazyNavigation,
      sendStatus: (message) => currentBot.chat(message),
      sendRescueCommand: () => currentBot.chat("/spawn")
    });
    const routing = createServerRouteController({
      targetServer: config.targetServer,
      command: config.joinServerCommand,
      switchDelayMs: config.switchDelayMs,
      retryDelayMs: config.switchCooldownMs,
      verificationTimeoutMs: ROUTE_VERIFICATION_TIMEOUT_MS,
      sendCommand: (command) => currentBot.chat(command),
      onConfirmed: () => {
        console.info(`Proxy routing confirmed for target ${config.targetServer}`);
        if (!settlement) presence.start();
        scheduleArchitect(10_000);
      },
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
    const scheduleArchitect = (delayMs: number): void => {
      if (!settlement || !architectConfig || stopping || reconnectScheduled) return;
      if (architectTimer) clearTimeout(architectTimer);
      architectTimer = setTimeout(() => {
        architectTimer = undefined;
        const position = currentBot.entity?.position;
        if (!position || stopping || reconnectScheduled) {
          scheduleArchitect(architectConfig.intervalMs);
          return;
        }
        if (activeArchitectTask) {
          scheduleArchitect(architectConfig.intervalMs);
          return;
        }
        activeArchitectTask = settlement.step(currentBot, () => !stopping && !reconnectScheduled && bot === currentBot)
          .then(outcome => console.info(`Architect step ${outcome}`))
          .catch(() => console.warn("Architect step failed"))
          .finally(() => {
            activeArchitectTask = undefined;
            scheduleArchitect(settlement.hasJob() ? 5_000 : architectConfig.intervalMs);
          });
      }, delayMs);
    };
    const clearConnectionTimers = (): void => {
      if (architectTimer) clearTimeout(architectTimer);
      architectTimer = undefined;
      setFloating(false);
      routing.stop();
      presence.stop();
      if (idleTimer) clearTimeout(idleTimer);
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
      if (stopping || username.toLowerCase() === currentBot.username.toLowerCase()) return;
      const player = currentBot.players[username];
      const playerUuid = player?.uuid ?? `name:${username.toLowerCase()}`;
      await chat.handle(playerUuid, username, message, (text) => {
        if (stopping) return;
        if (privateMessage) currentBot.whisper(username, text);
        else currentBot.chat(text);
      });
    };

    currentBot.on("physicsTick", () => {
      if (stopping || reconnectScheduled) return;
      const entity = currentBot.entity;
      setFloating(!presence.isNavigating() && currentBot.game?.gameMode === "survival" && !!entity &&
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
      attempt = 0;
      scheduleIdleLook();
      routing.onSpawn();
    });

    currentBot.on("login", () => {
      if (stopping || reconnectScheduled) return;
      routing.onLogin();
    });

    currentBot.on("respawn", () => {
      if (stopping || reconnectScheduled) return;
      routing.onRespawn();
      if (!settlement) presence.onRespawn();
    });

    currentBot.on("messagestr", (message, position) => routing.onMessage(message, position));
    currentBot.on("chat", (username, message) => {
      const aliases = [config.username, "Festas", "Architect"];
      const isNearby = isNearbyPlayer(username, currentBot, 12);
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
    db.close();
  };
}

function isNearbyPlayer(username: string, bot: Bot | undefined, maxDistance: number): boolean {
  const origin = bot?.entity?.position;
  const target = bot?.players[username]?.entity?.position;
  if (!origin || !target) return false;
  return Math.hypot(origin.x - target.x, origin.y - target.y, origin.z - target.z) <= maxDistance;
}
