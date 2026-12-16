export interface ServerRouteControllerOptions {
  targetServer: string;
  command: string;
  switchDelayMs: number;
  retryDelayMs: number;
  verificationTimeoutMs: number;
  sendCommand: (command: string) => void;
  onConfirmed?: () => void;
  onLost?: () => void;
  onUnconfirmed?: () => void;
}

export function isServerRouteConfirmation(message: string, position: string, targetServer: string): boolean {
  if (position !== "system") return false;
  const plainMessage = message.replace(/§[0-9a-fk-or]/gi, "").trim();
  const target = targetServer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^(?:connected to|server(?: is)?\\s*[: ]+)\\s*${target}[.!…]?$`,
    "i"
  ).test(plainMessage);
}

export function createServerRouteController(options: ServerRouteControllerOptions): {
  onSpawn: () => void;
  onMessage: (message: string, position: string) => void;
  onRespawn: () => void;
  onLogin: () => void;
  stop: () => void;
} {
  let attempts = 0;
  let verified = false;
  let stopped = false;
  let lastAttemptAt = -Infinity;
  let pairedSpawnUntil = -Infinity;
  let awaitingConfirmation = false;
  let routeTimer: ReturnType<typeof setTimeout> | undefined;
  let verificationTimer: ReturnType<typeof setTimeout> | undefined;

  const confirmRoute = (expectSpawn = false): void => {
    if (stopped || verified || !awaitingConfirmation) return;
    verified = true;
    attempts = 0;
    pairedSpawnUntil = expectSpawn ? Date.now() + options.verificationTimeoutMs : -Infinity;
    awaitingConfirmation = false;
    if (routeTimer) clearTimeout(routeTimer);
    if (verificationTimer) clearTimeout(verificationTimer);
    options.onConfirmed?.();
  };

  const scheduleSwitch = (delay: number): void => {
    if (stopped || verified || routeTimer) return;
    const remaining = options.retryDelayMs - (Date.now() - lastAttemptAt);
    routeTimer = setTimeout(() => {
      routeTimer = undefined;
      attemptSwitch();
    }, Math.max(delay, remaining));
  };

  const loseRoute = (): void => {
    if (stopped || (!verified && !awaitingConfirmation)) return;
    if (verificationTimer) clearTimeout(verificationTimer);
    if (verified) {
      verified = false;
      options.onLost?.();
    }
    awaitingConfirmation = false;
    scheduleSwitch(attempts >= 2 ? 60_000 : options.switchDelayMs);
  };

  const attemptSwitch = (): void => {
    if (stopped || verified) return;
    attempts += 1;
    lastAttemptAt = Date.now();
    awaitingConfirmation = true;
    try {
      options.sendCommand(options.command);
    } catch {
      awaitingConfirmation = false;
    }
    verificationTimer = setTimeout(() => {
      verificationTimer = undefined;
      if (stopped || verified) return;
      awaitingConfirmation = false;
      if (attempts >= 2) options.onUnconfirmed?.();
      scheduleSwitch(attempts >= 2 ? 60_000 : 0);
    }, options.verificationTimeoutMs);
  };

  const transition = (): void => {
    if (verified) loseRoute();
    else confirmRoute(true);
  };

  return {
    onSpawn() {
      // Mineflayer can emit spawn for the same join or respawn packet sequence.
      if (verified && Date.now() <= pairedSpawnUntil) {
        pairedSpawnUntil = -Infinity;
        return;
      }
      if (verified) loseRoute();
      else if (awaitingConfirmation) confirmRoute();
      else if (!attempts) scheduleSwitch(options.switchDelayMs);
    },
    onMessage(message, position) {
      if (position !== "system") return;
      const plain = message.replace(/§[0-9a-fk-or]/gi, "").trim();
      if (isServerRouteConfirmation(plain, position, options.targetServer) ||
          /^(?:you are already connected to this server|du bist bereits mit diesem server verbunden)[.!]?$/i.test(plain)) {
        confirmRoute();
      } else if (/^(?:connected to|connecting (?:you )?to|server(?: is)?\s*[: ]+)\s*(?:lobby|hub)[\w-]*[.!…]*$/i.test(plain) ||
          /^(?:you were )?kicked from (?:server )?[\w-]+(?:[:.! ]|$)/i.test(plain)) {
        loseRoute();
      }
    },
    onRespawn: transition,
    onLogin: transition,
    stop() {
      stopped = true;
      if (routeTimer) clearTimeout(routeTimer);
      if (verificationTimer) clearTimeout(verificationTimer);
    }
  };
}
