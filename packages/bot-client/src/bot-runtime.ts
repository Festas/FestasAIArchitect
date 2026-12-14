import { createBot, type Bot } from "mineflayer";
import { ChatService, shouldRespondToNearbyChat, shouldRespondToPublicChat } from "./chat-service.js";
import type { BotConfig } from "./config.js";
import { BotDatabase } from "./database.js";
import { GeminiProvider } from "./gemini-provider.js";
import { reconnectDelayMs } from "./reconnect.js";

const ROUTE_VERIFICATION_TIMEOUT_MS = 15_000;

export function startBotClient(config: BotConfig): () => Promise<void> {
  const db = new BotDatabase(config.sqlitePath);
  const provider = config.geminiApiKey ? new GeminiProvider(config.geminiApiKey) : undefined;
  const chat = new ChatService({
    db,
    provider,
    model: config.geminiModel,
    priceTableVersion: config.priceTableVersion,
    dailyBudgetMicrousd: config.dailyBudgetMicrousd,
    dailyTokenBudget: config.dailyTokenBudget,
    inputUsdPerMillion: config.inputUsdPerMillion,
    outputUsdPerMillion: config.outputUsdPerMillion
  });

  let bot: Bot | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let stopping = false;
  let clearTimersForCurrentConnection = (): void => {};
  const activeChatTasks = new Set<Promise<void>>();
  const trackChatTask = (task: Promise<void>, label: string): void => {
    const tracked = task.catch(() => console.error(label));
    activeChatTasks.add(tracked);
    void tracked.finally(() => activeChatTasks.delete(tracked));
  };

  const connect = (): void => {
    if (stopping) return;
    let currentBot: Bot;
    try {
      currentBot = createBot({
        host: config.host,
        port: config.port,
        username: config.username,
        auth: config.auth,
        version: config.protocolVersion,
        profilesFolder: config.authCacheDir
      });
      bot = currentBot;
    } catch {
      scheduleReconnect();
      return;
    }

    let reconnectScheduled = false;
    let routeAttempts = 0;
    let routeVerified = false;
    let lastRouteCommandAt = Number.NEGATIVE_INFINITY;
    let routeTimer: ReturnType<typeof setTimeout> | undefined;
    let verificationTimer: ReturnType<typeof setTimeout> | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    const clearConnectionTimers = (): void => {
      if (routeTimer) clearTimeout(routeTimer);
      if (verificationTimer) clearTimeout(verificationTimer);
      if (idleTimer) clearTimeout(idleTimer);
    };
    clearTimersForCurrentConnection = clearConnectionTimers;

    const scheduleConnectionReconnect = (): void => {
      if (reconnectScheduled || stopping) return;
      reconnectScheduled = true;
      clearConnectionTimers();
      scheduleReconnect();
    };

    const confirmServer = (message: string): void => {
      const target = config.targetServer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const confirmation = new RegExp(`(?:connecting you to|connected to|server(?: is)?\\s*[: ]+)\\s*${target}\\b`, "i");
      if (confirmation.test(message)) {
        routeVerified = true;
        if (verificationTimer) clearTimeout(verificationTimer);
        console.info(`Proxy routing confirmed for target ${config.targetServer}`);
      }
    };

    const attemptServerSwitch = (): void => {
      if (stopping || routeVerified || routeAttempts >= 2) return;
      const cooldownRemaining = config.switchCooldownMs - (Date.now() - lastRouteCommandAt);
      if (cooldownRemaining > 0) {
        routeTimer = setTimeout(attemptServerSwitch, cooldownRemaining);
        return;
      }
      routeAttempts += 1;
      lastRouteCommandAt = Date.now();
      currentBot.chat(config.joinServerCommand);
      verificationTimer = setTimeout(() => {
        if (routeVerified) return;
        console.warn(`Proxy routing was not confirmed for target ${config.targetServer}`);
        if (routeAttempts < 2) routeTimer = setTimeout(attemptServerSwitch, config.switchCooldownMs);
      }, ROUTE_VERIFICATION_TIMEOUT_MS);
    };

    const scheduleIdleLook = (): void => {
      if (stopping || reconnectScheduled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        const position = currentBot.entity?.position;
        if (position) {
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

    currentBot.on("spawn", () => {
      attempt = 0;
      scheduleIdleLook();
      if (routeAttempts > 0 || routeVerified) return;
      routeTimer = setTimeout(attemptServerSwitch, config.switchDelayMs);
    });

    currentBot.on("messagestr", (message) => confirmServer(message));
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
    const delay = reconnectDelayMs(attempt++);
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
    db.close();
  };
}

function isNearbyPlayer(username: string, bot: Bot | undefined, maxDistance: number): boolean {
  const origin = bot?.entity?.position;
  const target = bot?.players[username]?.entity?.position;
  if (!origin || !target) return false;
  return Math.hypot(origin.x - target.x, origin.y - target.y, origin.z - target.z) <= maxDistance;
}
