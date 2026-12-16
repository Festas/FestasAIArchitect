import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { startBotClient } from "./bot-runtime.js";

export { loadConfig, parseUsdToMicrousd } from "./config.js";
export { sanitizeChatOutput, isDirectlyAddressed, looksLikeNearbyConversation } from "./chat-safety.js";
export { BotDatabase, estimateMicrousd } from "./database.js";
export { reconnectDelayMs } from "./reconnect.js";
export { ChatService } from "./chat-service.js";
export { generateStyleBrief, STYLE_BRIEF_GROUNDING } from "./style-brief.js";
export type { StyleBrief, StyleBriefCategory } from "./style-brief.js";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let stop: (() => Promise<void>) | undefined;
  try {
    stop = startBotClient(loadConfig());
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Bot startup failed");
    process.exitCode = 1;
  }
  const shutdown = async (): Promise<void> => {
    try {
      await stop?.();
      process.exitCode = 0;
    } catch {
      console.error("Graceful shutdown failed");
      process.exitCode = 1;
    }
  };
  process.once("SIGINT", () => { void shutdown(); });
  process.once("SIGTERM", () => { void shutdown(); });
}
