#!/usr/bin/env node
// Checks that the server bridge accepts every block the architect can emit.
//   node scripts/bridge-allowlist.mjs <path to FestasAIBridge/config.yml> [--print]
// Exits 1 when the allowlist (or the replaceable list) misses a material; --print writes the missing YAML lines.
import { readFileSync } from "node:fs";
import { ALLOWED_MATERIALS } from "../packages/masterplan/dist/index.js";
import { NATURAL_TERRAIN } from "../packages/bot-client/dist/project-batch.js";

const [file, flag] = process.argv.slice(2);
if (!file) {
  console.error("usage: bridge-allowlist.mjs <config.yml> [--print]");
  process.exit(2);
}

function list(text, key) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(line => new RegExp(`^\\s*${key}:\\s*$`).test(line));
  if (start < 0) throw new Error(`${key} not found in ${file}`);
  const indent = /^\s*/.exec(lines[start])[0].length;
  const out = new Set();
  for (const line of lines.slice(start + 1)) {
    const item = /^(\s*)-\s*(?:minecraft:)?([a-z0-9_]+)\s*(?:#.*)?$/.exec(line);
    if (!item) {
      if (line.trim() === "" || line.trim().startsWith("#")) continue;
      break;
    }
    if (item[1].length <= indent) break;
    out.add(item[2]);
  }
  return out;
}

const text = readFileSync(file, "utf8");
const allowed = list(text, "allowed-materials");
const replaceable = list(text, "replaceable-materials");
// The client sends `chain` as `iron_chain` (Paper name), so that is the entry the server list needs.
const paperName = name => name === "chain" ? "iron_chain" : name;
const missingBuild = [...ALLOWED_MATERIALS].filter(name => !allowed.has(paperName(name))).sort();
const missingNatural = [...NATURAL_TERRAIN].filter(name => !replaceable.has(name)).sort();

console.log(`allowed-materials: ${allowed.size} configured, ${ALLOWED_MATERIALS.size} needed, ${missingBuild.length} missing`);
console.log(`replaceable-materials: ${replaceable.size} configured, ${NATURAL_TERRAIN.size} needed, ${missingNatural.length} missing`);
if (flag === "--print") {
  if (missingBuild.length) console.log(`\nallowed-materials:\n${missingBuild.map(name => `    - minecraft:${paperName(name)}`).join("\n")}`);
  if (missingNatural.length) console.log(`\nreplaceable-materials:\n${missingNatural.map(name => `    - minecraft:${name}`).join("\n")}`);
}
process.exit(missingBuild.length || missingNatural.length ? 1 : 0);
