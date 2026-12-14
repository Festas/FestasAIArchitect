const CHAT_LIMIT = 256;
const COORDINATE_TRIPLE = /(?:(?:x|y|z)\s*[:=]\s*)?-?\d{1,6}(?:\s*,\s*|\s+)(?:(?:x|y|z)\s*[:=]\s*)?-?\d{1,6}(?:\s*,\s*|\s+)(?:(?:x|y|z)\s*[:=]\s*)?-?\d{1,6}/gi;

export function sanitizeChatOutput(value: string): string {
  const singleLine = value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(COORDINATE_TRIPLE, " [coordinates omitted] ")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/^[\s/]+/u, "")
    .slice(0, CHAT_LIMIT);
  return singleLine;
}

export function isDirectlyAddressed(message: string, aliases: string[]): boolean {
  const normalized = message.trim();
  return aliases.some((alias) =>
    new RegExp(`(?:^|\\b)${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\b|[,!:?])`, "i").test(normalized)
  );
}

export function looksLikeNearbyConversation(message: string): boolean {
  return /(?:\?|^(?:hey|hi|hello|hallo|moin)\b|(?:was meinst du|what do you think|kannst du|could you|can you)\b)/i.test(message);
}

export function looksLikeBuildSuggestion(message: string): boolean {
  return /\b(?:bauen|baue|bau|errichte|build|construct|wunsch|could you make)\b/i.test(message);
}
