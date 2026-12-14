export function reconnectDelayMs(
  attempt: number,
  random: () => number = Math.random,
  baseMs = 1_000,
  capMs = 60_000
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const safeRandom = Math.min(1, Math.max(0, random()));
  const exponential = Math.min(capMs, baseMs * 2 ** Math.min(safeAttempt, 30));
  return Math.min(capMs, Math.floor(exponential * (0.5 + safeRandom)));
}
