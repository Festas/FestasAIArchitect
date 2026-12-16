export interface ServerRouteControllerOptions {
  targetServer: string;
  command: string;
  switchDelayMs: number;
  retryDelayMs: number;
  verificationTimeoutMs: number;
  sendCommand: (command: string) => void;
  onConfirmed?: () => void;
  onUnconfirmed?: () => void;
}

export function isServerRouteConfirmation(message: string, position: string, targetServer: string): boolean {
  if (position !== "system") return false;
  const plainMessage = message.replace(/§[0-9a-fk-or]/gi, "").trim();
  const target = targetServer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    `^(?:connecting you to|connected to|server(?: is)?\\s*[: ]+)\\s*${target}[.!…]?$`,
    "i"
  ).test(plainMessage);
}

export function createServerRouteController(options: ServerRouteControllerOptions): {
  onSpawn: () => void;
  onMessage: (message: string, position: string) => void;
  onRespawn: () => void;
  stop: () => void;
} {
  let attempts = 0;
  let verified = false;
  let stopped = false;
  let lastAttemptAt = 0;
  let awaitingConfirmation = false;
  let routeTimer: ReturnType<typeof setTimeout> | undefined;
  let verificationTimer: ReturnType<typeof setTimeout> | undefined;

  const confirmRoute = (): void => {
    if (stopped || verified || !awaitingConfirmation) return;
    verified = true;
    awaitingConfirmation = false;
    if (routeTimer) clearTimeout(routeTimer);
    if (verificationTimer) clearTimeout(verificationTimer);
    options.onConfirmed?.();
  };

  const attemptSwitch = (): void => {
    if (stopped || verified || attempts >= 2) return;
    attempts += 1;
    lastAttemptAt = Date.now();
    try {
      options.sendCommand(options.command);
      awaitingConfirmation = true;
    } catch {
      // A command send failure is handled like a missing proxy confirmation.
    }
    verificationTimer = setTimeout(() => {
      verificationTimer = undefined;
      if (stopped || verified) return;
      awaitingConfirmation = false;
      if (attempts < 2) {
        const cooldownRemaining = Math.max(0, options.retryDelayMs - (Date.now() - lastAttemptAt));
        routeTimer = setTimeout(attemptSwitch, cooldownRemaining);
      } else {
        options.onUnconfirmed?.();
      }
    }, options.verificationTimeoutMs);
  };

  return {
    onSpawn() {
      if (stopped || verified || attempts > 0 || routeTimer) return;
      routeTimer = setTimeout(() => {
        routeTimer = undefined;
        attemptSwitch();
      }, options.switchDelayMs);
    },
    onMessage(message, position) {
      if (!isServerRouteConfirmation(message, position, options.targetServer)) return;
      confirmRoute();
    },
    onRespawn() {
      confirmRoute();
    },
    stop() {
      stopped = true;
      if (routeTimer) clearTimeout(routeTimer);
      if (verificationTimer) clearTimeout(verificationTimer);
    }
  };
}
