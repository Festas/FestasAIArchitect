import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
        GEMINI_API_KEY_SOURCE: temporarySecret,
        REDIS_BOT_PASSWORD_SOURCE: temporarySecret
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
  assert.equal(Object.hasOwn(bot.environment, "ARCHITECT_REDIS_PASSWORD"), false);
  assert.equal(bot.environment.ARCHITECT_REDIS_PASSWORD_FILE, "/run/secrets/redis_bot_password");
  assert.equal(bot.environment.ARCHITECT_REDIS_USERNAME, "ai_bot");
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
  }, {
    source: "redis_bot_password",
    target: "/run/secrets/redis_bot_password"
  }]);
  assert.deepEqual(Object.keys(config.secrets ?? {}).sort(), ["gemini_api_key", "redis_bot_password"]);
  assert.equal(config.secrets.gemini_api_key.file, temporarySecret);
  assert.equal(Object.values(config.networks ?? {}).some((network) => network.external), false);
  // Must never overlap the host game network that hosts Redis (172.18.0.0/16).
  assert.deepEqual(config.networks.pilot.ipam.config, [{ subnet: "10.231.0.0/24" }]);

  const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8");
  assert.match(dockerfile, /^USER node$/m);
}

function validateRemoteStatus(home) {
  const bin = join(home, "bin");
  const release = join(home, "festas-ai-architect", "current");
  mkdirSync(bin);
  mkdirSync(release, { recursive: true });
  writeFileSync(join(release, "docker-compose.chat-pilot.yml"), "");
  writeFileSync(join(bin, "docker"), `#!/usr/bin/env bash
case " $* " in
  " info "|" compose version ") exit 0 ;;
  *" ps -a -q bot ") echo pilot-container ;;
  " inspect "*) echo "exited exit=0" ;;
  *" logs "*)
    cat <<'LOGS'
bot-1 | Visit https://www.microsoft.com/link and enter code FIXTURE-CODE
bot-1 | Error: Failed to obtain profile data for FIXTURE-ACCOUNT
bot-1 | Error: getaddrinfo ENOTFOUND fixture.invalid
bot-1 | Error: Failed to acquire authorization code from device token (expired_token) - FIXTURE-DESCRIPTION
bot-1 | Error: Xbox Live authentication failed to obtain a XSTS token. XErr: 2148916233 {"Identity":"FIXTURE-IDENTITY"}
bot-1 | Minecraft connection ended; reconnecting
bot-1 | failed with private payload FIXTURE-PAYLOAD
LOGS
    ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const { stdout } = run("bash", ["scripts/chat-pilot-remote.sh", "status"], {
    env: { ...safeEnv, HOME: home, PATH: `${bin}:${safeEnv.PATH}` }
  });
  assert.match(stdout, /^bot_state=exited exit=0$/m);
  assert.match(stdout, /^microsoft_login_prompts=1$/m);
  assert.match(stdout, /^route_confirmed=0$/m);
  assert.match(stdout, /^minecraft_profile_errors=1$/m);
  assert.match(stdout, /^network_connection_errors=1$/m);
  assert.match(stdout, /^microsoft_auth_errors=2$/m);
  assert.match(stdout, /^microsoft_oauth_error_expired_token=1$/m);
  assert.match(stdout, /^xbox_xerr_2148916233=1$/m);
  assert.doesNotMatch(stdout, /FIXTURE-|fixture[.]invalid|microsoft[.]com/);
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
    validateRemoteStatus(temporaryDirectory);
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
