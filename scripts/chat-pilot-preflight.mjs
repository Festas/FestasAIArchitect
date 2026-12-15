import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const composeFile = join(root, "docker-compose.chat-pilot.yml");
const exampleEnv = join(root, ".env.chat-pilot.example");
const safeEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !/(?:KEY|TOKEN|PASSWORD|SECRET|CREDENTIAL)/i.test(name))
);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: safeEnv,
    encoding: "utf8",
    ...options
  });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed`);
  }
  return result;
}

function validateCompose(temporarySecret) {
  const configResult = run(
    "docker",
    [
      "compose",
      "--env-file",
      exampleEnv,
      "-p",
      "festas-chat-pilot-preflight",
      "-f",
      composeFile,
      "config",
      "--format",
      "json"
    ],
    {
      env: {
        ...safeEnv,
        GEMINI_API_KEY_SOURCE: temporarySecret
      },
      stdio: ["ignore", "pipe", "ignore"]
    }
  );
  const config = JSON.parse(configResult.stdout);
  assert.deepEqual(Object.keys(config.services ?? {}), ["bot"]);
  const bot = config.services.bot;
  assert.equal(bot.environment.MC_AUTH, "microsoft");
  assert.equal(bot.environment.MC_ALLOW_OFFLINE_AUTH, "false");
  assert.equal(bot.environment.MC_BOT_PROTOCOL_VERSION, "1.21.4");
  assert.equal(bot.environment.MC_TARGET_SERVER, "survival");
  assert.equal(bot.environment.GEMINI_API_KEY_FILE, "/run/secrets/gemini_api_key");
  assert.equal(Object.hasOwn(bot.environment, "GEMINI_API_KEY"), false);
  assert.equal(Object.hasOwn(bot.environment, "REDIS_URL"), false);
  assert.equal(Object.hasOwn(bot.environment, "PAPER_BRIDGE_URL"), false);
  assert.equal(bot.read_only, true);
  assert.notEqual(bot.privileged, true);
  assert.equal(bot.restart, "no");
  assert.deepEqual(bot.cap_drop, ["ALL"]);
  assert.equal(bot.ports, undefined);
  assert.ok(bot.volumes.some(({ target }) => target === "/data"));
  assert.deepEqual(bot.secrets, [{
    source: "gemini_api_key",
    target: "/run/secrets/gemini_api_key"
  }]);
  assert.deepEqual(Object.keys(config.secrets ?? {}), ["gemini_api_key"]);
  assert.equal(config.secrets.gemini_api_key.file, temporarySecret);
  assert.equal(Object.values(config.networks ?? {}).some((network) => network.external), false);

  const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");
  assert.match(dockerfile, /^USER node$/m);
}

function main() {
  if (Number(process.versions.node.split(".")[0]) < 22) {
    throw new Error("Node.js 22 or newer is required");
  }

  run("npm", ["run", "check"]);
  run("npm", ["test"]);

  const temporaryDirectory = mkdtempSync(join(tmpdir(), "festas-chat-pilot-preflight-"));
  try {
    const temporarySecret = join(temporaryDirectory, "test-key");
    writeFileSync(temporarySecret, "offline-only-not-a-real-key\n", { mode: 0o600 });
    validateCompose(temporarySecret);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }

  console.log("Offline chat-pilot preflight passed. No service was started and no host was contacted.");
}

try {
  main();
} catch {
  console.error("Offline chat-pilot preflight failed. Review the local checks and Compose configuration.");
  process.exitCode = 1;
}
