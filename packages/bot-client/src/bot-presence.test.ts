import assert from "node:assert/strict";
import test from "node:test";
import type { TestExecutorJob } from "@festas/shared";
import { createBotPresenceController, type BotPresenceNavigation } from "./bot-presence.js";

const job = {
  world: "survival",
  anchor: [12, 64, -8],
  bounds: { world: "survival", min: [0, 60, -20], max: [24, 72, 8] }
} as unknown as TestExecutorJob;

function fakeNavigation(options: {
  inWater?: boolean;
  shoreFound?: boolean;
  siteFound?: boolean;
  calls?: string[];
} = {}): BotPresenceNavigation {
  let inWater = options.inWater ?? false;
  const calls = options.calls ?? [];
  return {
    isInWater: () => inWater,
    async findSafeDryBlock(radius) {
      calls.push(`shore:${radius}`);
      if (options.shoreFound) inWater = false;
      return options.shoreFound ?? false;
    },
    async visitJobSite(_job, maxDistance) {
      calls.push(`site:${maxDistance}`);
      return options.siteFound ?? false;
    },
    async lookAtJob() {
      calls.push("look");
    },
    stop() {
      calls.push("stop");
    }
  };
}

test("presence finds a bounded dry route before visiting and looking at an active job", async () => {
  const calls: string[] = [];
  const messages: string[] = [];
  const navigation = fakeNavigation({ inWater: true, shoreFound: true, siteFound: true, calls });
  const presence = createBotPresenceController({
    targetServer: "survival",
    getActiveJob: () => job,
    navigation,
    sendStatus: message => messages.push(message)
  });

  presence.start();
  await new Promise(resolve => setTimeout(resolve, 5));

  assert.deepEqual(calls, ["shore:24", "site:64", "look"]);
  assert.deepEqual(messages, ["Ich schaue mir gerade eine Baustelle an."]);
  presence.stop();
});

test("presence stops when no safe dry block exists in the shore-search radius", async () => {
  const calls: string[] = [];
  const messages: string[] = [];
  let rescues = 0;
  const navigation = fakeNavigation({ inWater: true, shoreFound: false, siteFound: true, calls });
  const presence = createBotPresenceController({
    targetServer: "survival",
    getActiveJob: () => job,
    navigation,
    sendStatus: message => messages.push(message),
    sendRescueCommand: () => { rescues += 1; }
  });

  presence.start();
  await new Promise(resolve => setTimeout(resolve, 5));

  assert.deepEqual(calls, ["shore:24"]);
  assert.deepEqual(messages, []);
  assert.equal(rescues, 1);
  presence.onRespawn();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(rescues, 1, "spawn rescue is sent at most once per connection");
  presence.stop();
});

test("presence follows only active jobs on the configured server and rate-limits its status", async () => {
  const calls: string[] = [];
  const messages: string[] = [];
  let currentTime = 10_000;
  const navigation = fakeNavigation({ siteFound: true, calls });
  const presence = createBotPresenceController({
    targetServer: "survival",
    getActiveJob: () => job,
    navigation,
    sendStatus: message => messages.push(message),
    now: () => currentTime
  });

  presence.start();
  await new Promise(resolve => setTimeout(resolve, 5));
  presence.onRespawn();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(messages.length, 1);
  assert.equal(calls.filter(call => call === "site:64").length, 2);

  currentTime += 5 * 60_000;
  presence.onRespawn();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(messages.length, 2);
  presence.stop();

  const wrongWorldMessages: string[] = [];
  const wrongWorldCalls: string[] = [];
  const wrongWorld = createBotPresenceController({
    targetServer: "survival",
    getActiveJob: () => ({ ...job, world: "lobby" }),
    navigation: fakeNavigation({ siteFound: true, calls: wrongWorldCalls }),
    sendStatus: message => wrongWorldMessages.push(message)
  });
  wrongWorld.start();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(wrongWorldCalls, []);
  assert.deepEqual(wrongWorldMessages, []);
  wrongWorld.stop();
});
