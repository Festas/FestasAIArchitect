import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

function validateCompose(temporarySecret, envFile) {
  const configResult = run(
    "docker",
    [
      "compose",
      "--env-file",
      envFile,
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
        GEMINI_FREE_API_KEY_SOURCE: temporarySecret,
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
  assert.equal(bot.environment.GEMINI_API_KEY_FREE_FILE, "/run/secrets/gemini_api_key_free");
  assert.equal(Object.hasOwn(bot.environment, "GEMINI_API_KEY_FREE"), false);
  assert.ok(bot.environment.GEMINI_FREE_MODEL);
  assert.ok(bot.environment.GEMINI_PAID_ESCALATION_MODEL);
  for (const key of ["GEMINI_FREE_RPM", "GEMINI_FREE_TPM", "GEMINI_FREE_RPD"]) {
    assert.ok(Number(bot.environment[key]) > 0);
  }
  for (const key of ["GEMINI_PAID_MAX_DAILY_REQUESTS", "GEMINI_PAID_MAX_DAILY_TOKENS"]) {
    assert.equal(Number(bot.environment[key]) > 0, envFile !== exampleEnv);
  }
  assert.equal(Object.hasOwn(bot.environment, "REDIS_URL"), false);
  assert.equal(Object.hasOwn(bot.environment, "ARCHITECT_REDIS_PASSWORD"), false);
  assert.equal(bot.environment.ARCHITECT_REDIS_PASSWORD_FILE, "/run/secrets/redis_bot_password");
  assert.equal(bot.environment.ARCHITECT_REDIS_USERNAME, "ai_bot");
  assert.equal(Object.hasOwn(bot.environment, "PAPER_BRIDGE_URL"), false);
  assert.equal(bot.read_only, true);
  assert.notEqual(bot.privileged, true);
  assert.equal(bot.restart, "unless-stopped");
  assert.equal(bot.environment.AUTH_CACHE_DIR, "/data/auth-cache");
  assert.equal(bot.environment.SQLITE_PATH, "/data/architect.sqlite");
  assert.equal(bot.environment.ARCHITECT_FRONTIER, envFile === exampleEnv ? "false" : "true");
  assert.equal(bot.environment.ARCHITECT_GIGA, envFile === exampleEnv ? "false" : "true");
  assert.deepEqual(bot.cap_drop, ["ALL"]);
  assert.equal(bot.ports, undefined);
  assert.ok(bot.volumes.some(({ target, source }) => target === "/data" && source === "chat-pilot-data"));
  assert.deepEqual(bot.secrets, [{
    source: "gemini_api_key",
    target: "/run/secrets/gemini_api_key"
  }, {
    source: "gemini_api_key_free",
    target: "/run/secrets/gemini_api_key_free"
  }, {
    source: "redis_bot_password",
    target: "/run/secrets/redis_bot_password"
  }]);
  assert.deepEqual(Object.keys(config.secrets ?? {}).sort(), ["gemini_api_key", "gemini_api_key_free", "redis_bot_password"]);
  assert.equal(config.secrets.gemini_api_key.file, temporarySecret);
  assert.equal(config.secrets.gemini_api_key_free.file, temporarySecret);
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
  const database = join(home, "status.sqlite");
  const db = new DatabaseSync(database);
  db.exec(`CREATE TABLE architect_meta (key TEXT, value TEXT);
    CREATE TABLE llm_usage_ledger (utc_day TEXT, model TEXT, state TEXT, actual_tokens INTEGER,
      reserved_tokens INTEGER, actual_microusd INTEGER, reserved_microusd INTEGER);
    CREATE TABLE world_constructs (disposition TEXT, version TEXT, visual REAL, kind TEXT);
    INSERT INTO world_constructs VALUES ('active','legacy-recipe',6.5,'house'), ('partial','unleashed-2',NULL,'garden');
    CREATE TABLE world_surveys (i INTEGER);
    INSERT INTO world_surveys VALUES (918281);
    CREATE TABLE world_renewals (id TEXT);
    INSERT INTO world_renewals VALUES ('FIXTURE-PRIVATE');
    CREATE TABLE giga_projects (id TEXT, status TEXT, meta TEXT, created_at INTEGER, updated_at INTEGER);
    INSERT INTO giga_projects VALUES ('g1', 'scouting', '{"stage":"scout","archetype":"terraced_hill_town","kit":"timber_town","radius":160,"atelier":{"round":2,"bestScore":7.5},"tiles":{"state":"dp.."},"stats":{"blocks":1234,"refused":7},"macro":{"phase":"rank","round":2,"field":[1,2],"loaded":3,"wanted":12,"pregens":1,"restarts":0}}', 1, 1);
    INSERT INTO giga_projects VALUES ('g2', 'abandoned', '{"stage":"done","archetype":"fernweg","kit":"nordic","radius":89.6,"center":[30,40],"failures":3,"scout":{"stuck":6},"leg":{"to":[330,440],"parent":"g1","ordinal":4,"kit":"nordic","retried":1700000000000,"why":"water","wet":true},"atelier":{"round":0,"bestScore":0},"tiles":{"state":"dddd"},"stats":{"blocks":2793}}', 2, 2);
    INSERT INTO giga_projects VALUES ('g6', 'abandoned', '{"stage":"done","archetype":"fernweg","kit":"nordic","radius":150,"center":[0,0],"leg":{"to":[300,400],"parent":"g1","ordinal":2,"kit":"nordic","why":"FIXTURE-PRIVATE"},"atelier":{"round":0,"bestScore":0},"stats":{"blocks":0}}', 1, 1);
    INSERT INTO giga_projects VALUES ('g3', 'complete', '{"stage":"done","archetype":"harbor_town","kit":"harbor_brick","radius":140,"mended":1700000000000,"timing":{"planned":1700000750000,"done":1700000900000},"atelier":{"round":4,"bestScore":8.4},"tiles":{"state":"ddpd"},"stats":{"blocks":50000,"refused":12}}', 1700000000000, 3);
    INSERT INTO giga_projects VALUES ('g4', 'complete', 'null', 0, 0), ('g5', 'complete', 'not JSON FIXTURE-PRIVATE', 0, 0);
    INSERT INTO architect_meta VALUES ('town:a:details','{"details":[{"title":"FIXTURE-STORY"}]}'),
      ('town:a:orders','[{"name":"FIXTURE-PRIVATE"}]'), ('town:b:details',''), ('unrelated','not JSON'),
      ('world-brain-last-decision-v1','{"goal":"renewal","productiveMode":"cpu"}');`);
  db.prepare("INSERT INTO architect_meta VALUES (?, ?)").run("gemini-router-v1", JSON.stringify({
    free: { events: [[Date.now(), 123, 1]], blockedUntil: 0, models: { "gemini-3.5-flash-lite": Date.now() + 90 * 60_000, "gemini-2.5-flash-lite": Date.now() - 60_000, "FIXTURE-PRIVATE": Date.now() + 60_000 } },
    paid: { day: new Date().toISOString().slice(0, 10), requests: 4, tokens: 50100, carried: { requests: 3, tokens: 30100 } }
  }));
  db.prepare("INSERT INTO architect_meta VALUES (?, ?)").run("town:a:gigaNext", String(Date.now() + 61 * 60_000));
  db.prepare("INSERT INTO architect_meta VALUES (?, ?)").run("survival:v1", JSON.stringify({
    grove: [{ root: [918281, 65, 918281] }], quarries: [{ cursor: 3 }], crafting_table: [918281, 65, 918281]
  }));
  db.close();
  writeFileSync(join(bin, "docker"), `#!/usr/bin/env bash
case " $* " in
  " info "|" compose version ") exit 0 ;;
  *" ps -a -q bot ") echo pilot-container ;;
  " inspect "*) echo "exited exit=0" ;;
  " exec -i pilot-container node --no-warnings - ") node --no-warnings - ;;
  *" logs "*)
    cat <<'LOGS'
bot-1 | Visit https://www.microsoft.com/link and enter code FIXTURE-CODE
bot-1 | Error: Failed to obtain profile data for FIXTURE-ACCOUNT
bot-1 | Error: getaddrinfo ENOTFOUND fixture.invalid
bot-1 | Error: Failed to acquire authorization code from device token (expired_token) - FIXTURE-DESCRIPTION
bot-1 | Error: Xbox Live authentication failed to obtain a XSTS token. XErr: 2148916233 {"Identity":"FIXTURE-IDENTITY"}
bot-1 | Minecraft connection ended; reconnecting
bot-1 | Architect llm vision failed (max-tokens)
bot-1 | Architect llm vision failed (http-403)
bot-1 | Architect llm vision failed (network) FIXTURE-PAYLOAD
bot-1 | Architect llm studio failed (http-server)
bot-1 | Architect bridge isolated oak_door
bot-1 | Architect bridge isolated oak_door FIXTURE-PAYLOAD
bot-1 | Architect bridge confirmed 3
bot-1 | Architect step bridge-reconciled
bot-1 | Architect garden deferred (bed)
bot-1 | Architect garden deferred (recipe) FIXTURE-PAYLOAD
bot-1 | Architect gigabuild survey unavailable (INTERNAL): world.macro: FIXTURE-PAYLOAD
bot-1 | Architect gigabuild survey unavailable (LIMIT): FIXTURE-PAYLOAD
bot-1 | Architect gigabuild stamping unavailable (INTERNAL): FIXTURE-PAYLOAD
bot-1 | Architect gigabuild stamp failed (LIMIT)
bot-1 | Architect gigabuild stamp failed (DENIED)
bot-1 | Architect gigabuild stamp denied (allowlist)
bot-1 | Architect gigabuild stamp denied (minecraft:chain[axis=y] FIXTURE-PAYLOAD)
bot-1 | Architect gigabuild abandon reason (leg-route)
bot-1 | Architect gigabuild leg route (direct)
bot-1 | Architect gigabuild leg route (around)
bot-1 | Architect gigabuild leg route (direct)
bot-1 | Architect gigabuild leg route (viaduct)
bot-1 | Architect gigabuild leg survey busy (LIMIT)
bot-1 | Architect gigabuild leg survey busy (LIMIT)
bot-1 | Architect gigabuild leg survey busy (TIMEOUT)
bot-1 | Architect gigabuild step failed (plan): FIXTURE-PAYLOAD
bot-1 | Architect bridge confirmed 20
bot-1 | failed with private payload FIXTURE-PAYLOAD
LOGS
    ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  const { stdout } = run("bash", ["scripts/chat-pilot-remote.sh", "status"], {
    env: { ...safeEnv, HOME: home, SQLITE_PATH: database, PATH: `${bin}:${safeEnv.PATH}` }
  });
  assert.match(stdout, /^bot_state=exited exit=0$/m);
  assert.match(stdout, /^microsoft_login_prompts=1$/m);
  assert.match(stdout, /^route_confirmed=0$/m);
  assert.match(stdout, /^minecraft_profile_errors=1$/m);
  assert.match(stdout, /^network_connection_errors=1$/m);
  assert.match(stdout, /^microsoft_auth_errors=2$/m);
  assert.match(stdout, /^microsoft_oauth_error_expired_token=1$/m);
  assert.match(stdout, /^xbox_xerr_2148916233=1$/m);
  assert.match(stdout, /^architect_grove_registered=1$/m);
  assert.match(stdout, /^architect_quarry_steps=3$/m);
  assert.match(stdout, /^architect_workbench_saved=1$/m);
  assert.match(stdout, /^architect_constructs_partial=1$/m);
  assert.match(stdout, /^architect_legacy_audited=1$/m);
  assert.match(stdout, /^architect_visual_reviews=1$/m);
  assert.match(stdout, /^architect_gardens=active:0 partial:1$/m);
  assert.match(stdout, /^architect_garden_deferred_bed=1$/m);
  assert.doesNotMatch(stdout, /architect_garden_deferred_recipe/);
  assert.match(stdout, /^architect_llm_vision_failed_max-tokens=1$/m);
  assert.match(stdout, /^architect_llm_vision_failed_http-403=1$/m);
  assert.match(stdout, /^architect_llm_studio_failed_http-server=1$/m);
  assert.match(stdout, /^architect_bridge_isolated_oak_door=1$/m);
  assert.match(stdout, /^architect_bridge_confirmed_blocks=23$/m);
  assert.match(stdout, /^architect_step_bridge-reconciled=1$/m);
  assert.doesNotMatch(stdout, /architect_llm_vision_failed_network/);
  assert.match(stdout, /^architect_survey_tiles=1$/m);
  assert.match(stdout, /^architect_renewal_retries=1$/m);
  assert.match(stdout, /^architect_orders=1$/m);
  assert.match(stdout, /^architect_details=1$/m);
  assert.match(stdout, /^architect_visionQueue=0$/m);
  assert.match(stdout, /^architect_goal=renewal mode:cpu$/m);
  assert.match(stdout, /^llm_free=rpm:1 tpm:123 rpd:1 paused:0 blocked_min:0 strikes:0$/m);
  assert.match(stdout, /^llm_free_model_gemini-3[.]5-flash-lite_blocked_min=(90|91)$/m);
  assert.doesNotMatch(stdout, /llm_free_model_gemini-2/, "a model whose block has ended is not listed");
  assert.match(stdout, /^architect_giga_next_min=6[01]$/m);
  assert.match(stdout, /^architect_giga_projects=6$/m);
  assert.match(stdout, /^architect_giga=complete stage:done archetype:harbor_town kit:harbor_brick radius:140 round:4 best:8[.]4 tiles_done:3 partial:1 todo:0 blocks:50000 refused:12 mended:1 plan_min:12[.]5 build_min:2[.]5$/m);
  assert.match(stdout, /^architect_giga=scouting stage:scout archetype:terraced_hill_town kit:timber_town radius:160 round:2 best:7[.]5 tiles_done:1 partial:1 todo:2 blocks:1234 refused:7 macro:rank\/2 field:2 regions:3\/12 pregens:1 restarts:0$/m);
  assert.match(stdout, /^architect_giga=abandoned stage:done leg archetype:fernweg kit:nordic radius:90 round:0 best:0 tiles_done:4 partial:0 todo:0 blocks:2793 refused:0 leg:4 togo:500 failures:3 stuck:6 retried:1 why:water start:wet$/m);
  assert.match(stdout, /^architect_giga=abandoned stage:done leg archetype:fernweg kit:nordic radius:150 round:0 best:0 tiles_done:0 partial:0 todo:0 blocks:0 refused:0 leg:2 togo:500 failures:0 stuck:0$/m, "an unknown reason is not printed");
  assert.ok(stdout.indexOf("architect_giga=scouting") < stdout.indexOf("architect_giga=abandoned stage:done leg"), "projects come before their road legs");
  assert.match(stdout, /^architect_giga_unavailable_survey_INTERNAL=1$/m);
  assert.match(stdout, /^architect_giga_unavailable_survey_LIMIT=1$/m);
  assert.match(stdout, /^architect_giga_unavailable_stamping_INTERNAL=1$/m);
  assert.match(stdout, /^architect_giga_stamp_failed_LIMIT=1$/m);
  assert.match(stdout, /^architect_giga_stamp_failed_DENIED=1$/m);
  assert.match(stdout, /^architect_giga_stamp_denied_allowlist=1$/m);
  assert.doesNotMatch(stdout, /architect_giga_stamp_denied_[a-z-]*chain/, "only the fixed words count, never a state");
  assert.match(stdout, /^architect_giga_abandon_leg-route=1$/m);
  assert.match(stdout, /^architect_giga_leg_route_direct=2$/m);
  assert.match(stdout, /^architect_giga_leg_route_around=1$/m);
  assert.match(stdout, /^architect_giga_leg_route_viaduct=1$/m);
  assert.match(stdout, /^architect_giga_leg_busy_LIMIT=2$/m);
  assert.match(stdout, /^architect_giga_leg_busy_TIMEOUT=1$/m);
  assert.match(stdout, /^architect_giga_step_failed_plan=1$/m);
  assert.match(stdout, /^llm_paid=requests:1 reserved_tokens:20000 prior_requests:3 prior_tokens:30100$/m);
  assert.doesNotMatch(stdout, /FIXTURE-|fixture[.]invalid|microsoft[.]com|918281/);
}

function validateRemoteDeploy(home) {
  const bin = join(home, "bin");
  const sha = "a".repeat(40);
  const release = join(home, "festas-ai-architect", "releases", sha);
  const cfg = join(home, ".config", "festas-ai", "chat-pilot");
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(release, "deploy"), { recursive: true });
  mkdirSync(join(cfg, "secrets"), { recursive: true });
  writeFileSync(join(release, "deploy/chat-pilot.env"), "MC_HOST=default\nARCHITECT_FRONTIER=true\n");
  writeFileSync(join(cfg, "pilot.env"), "MC_HOST=override\n");
  for (const key of ["gemini_api_key", "redis_bot_password"]) {
    writeFileSync(join(cfg, "secrets", key), "fixture");
  }
  writeFileSync(join(bin, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(join(bin, "docker"), `#!/bin/sh
echo "$*" >> "$HOME/commands"
case " $* " in
  *" build bot ") test "$FAIL_BUILD" != yes ;;
  *" ps -q bot ") echo pilot-container ;;
  " inspect "*) echo running ;;
esac
`, { mode: 0o700 });
  const deploy = (fail) => run("bash", ["scripts/chat-pilot-remote.sh", "deploy", sha], {
    env: { ...safeEnv, HOME: home, PATH: `${bin}:${safeEnv.PATH}`, FAIL_BUILD: fail }
  });
  const freeFile = join(cfg, "secrets", "gemini_api_key_free");
  assert.throws(() => deploy("no"));
  for (const value of ["", " \n", "fixture", "fixture\n", "one\ntwo"]) {
    writeFileSync(freeFile, value);
    assert.throws(() => deploy("no"));
  }
  assert.doesNotMatch(readFileSync(join(home, "commands"), "utf8"), / build bot| stop bot/);
  writeFileSync(freeFile, "free-fixture");
  assert.throws(() => deploy("yes"));
  assert.doesNotMatch(readFileSync(join(home, "commands"), "utf8"), / stop bot/);
  assert.equal(readFileSync(join(cfg, "pilot.env"), "utf8"), "MC_HOST=override\n");
  deploy("no");
  assert.equal(readFileSync(join(cfg, "pilot.env"), "utf8"), "MC_HOST=override\nARCHITECT_FRONTIER=true\n");
  const commands = readFileSync(join(home, "commands"), "utf8");
  assert.match(commands, /-p festas-chat-pilot .* stop bot\ncompose .* -p festas-chat-pilot .* up -d --force-recreate bot/);
  assert.doesNotMatch(commands, / down|volume rm/);
  assert.equal(readFileSync(join(cfg, "runtime", "gemini_api_key"), "utf8"), "fixture");
  assert.equal(readFileSync(join(cfg, "runtime", "gemini_api_key_free"), "utf8"), "free-fixture");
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
    validateCompose(temporarySecret, exampleEnv);
    validateCompose(temporarySecret, join(root, "deploy/chat-pilot.env"));
    validateRemoteStatus(temporaryDirectory);
    validateRemoteDeploy(join(temporaryDirectory, "deployment"));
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
