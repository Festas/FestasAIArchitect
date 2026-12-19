#!/usr/bin/env bash
# Runs on the Hetzner host as the unprivileged deploy user. Output is published in
# public Actions logs, so it must never print secrets, auth codes or raw bot logs.
set -euo pipefail
umask 077

action="${1:-}"
base="$HOME/festas-ai-architect"
cfg="$HOME/.config/festas-ai/chat-pilot"
project="festas-chat-pilot"
release="$base/current"
env_file="$cfg/pilot.env"
runtime_secret="$cfg/runtime/gemini_api_key"
runtime_redis_secret="$cfg/runtime/redis_bot_password"
runtime_free_secret="$cfg/runtime/gemini_api_key_free"

require_distinct_keys() {
  local paid free file
  for file in "$cfg/secrets/gemini_api_key" "$cfg/secrets/gemini_api_key_free"; do
    [[ -f "$file" && -s "$file" && $(wc -c < "$file") -le 4096 ]] || return 1
  done
  paid=$(<"$cfg/secrets/gemini_api_key")
  free=$(<"$cfg/secrets/gemini_api_key_free")
  [[ "$paid" =~ ^[^[:space:]]+$ && "$free" =~ ^[^[:space:]]+$ && "$paid" != "$free" ]]
}

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
if [ -z "${DOCKER_HOST:-}" ] && [ -S "$XDG_RUNTIME_DIR/docker.sock" ]; then
  export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"
fi

compose() {
  GEMINI_API_KEY_SOURCE="$runtime_secret" GEMINI_FREE_API_KEY_SOURCE="$runtime_free_secret" REDIS_BOT_PASSWORD_SOURCE="$runtime_redis_secret" docker compose \
    --env-file "$env_file" -p "$project" \
    -f "$release/docker-compose.chat-pilot.yml" "$@"
}

# The container runs as `node`, which under rootless Docker maps to a subordinate
# host UID that cannot read the deploy user's 0600 key. Hand a 0400 runtime copy
# to that UID from a throwaway, network-less container of the freshly built image.
prepare_runtime_secret() {
  mkdir -p "$cfg/runtime"
  chmod 700 "$cfg/runtime"
  rm -f "$runtime_secret" "$runtime_redis_secret" "$runtime_free_secret"
  install -m 0400 "$cfg/secrets/gemini_api_key" "$runtime_secret"
  install -m 0400 "$cfg/secrets/gemini_api_key_free" "$runtime_free_secret"
  install -m 0400 "$cfg/secrets/redis_bot_password" "$runtime_redis_secret"
  docker run --rm --network none --user 0:0 --cap-drop ALL --cap-add CHOWN \
    --entrypoint chown -v "$cfg/runtime:/secret" "${project}-bot" node:node \
    /secret/gemini_api_key /secret/gemini_api_key_free /secret/redis_bot_password
}

require_docker() {
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1 \
    || ! docker compose version >/dev/null 2>&1; then
    echo "docker=unavailable for $(id -un)"
    exit 2
  fi
}

bot_logs() {
  compose logs --no-color --since 24h bot 2>/dev/null
}

status_report() {
  local container state logs
  if [ ! -f "$base/current/docker-compose.chat-pilot.yml" ]; then
    echo "bot_state=not-deployed"
    return
  fi
  echo "release=$(basename "$(readlink -f "$base/current")")"
  if ! container="$(compose ps -a -q bot 2>/dev/null)"; then
    echo "Could not look up the pilot container" >&2
    return 1
  fi
  if [ -z "$container" ]; then
    echo "bot_state=not-created"
    return
  fi
  state="$(docker inspect -f '{{.State.Status}} exit={{.State.ExitCode}} started={{.State.StartedAt}}' "$container")"
  echo "bot_state=$state"
  echo "bot_memory=$(docker stats --no-stream --format '{{.MemUsage}} cpu={{.CPUPerc}}' "$container" 2>/dev/null || echo unknown)"
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$container" | awk '
    /^GEMINI_FREE_(RPM|TPM|RPD)=[0-9]+$/ ||
    /^GEMINI_PAID_MAX_DAILY_(REQUESTS|TOKENS)=[0-9]+$/ ||
    /^ARCHITECT_(FRONTIER|ENABLED|BRIDGE_BUILD|MODEL_POOL)=(true|false)$/ { print }
    /^ARCHITECT_BRIDGE_REACH=[0-9]+$/ { print }
    /^AI_SETTLEMENT_BOUNDS=./ { bounds=1 }
    END { print "custom_settlement_bounds=" (bounds ? "yes" : "no") }
  '
  # Today's UTC ledger totals (numbers only). Unsettled reservations count conservatively.
  docker exec -i "$container" node --no-warnings - <<'JS' 2>/dev/null || echo "llm_ledger=unavailable"
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.env.SQLITE_PATH, { readOnly: true });
const day = new Date().toISOString().slice(0, 10);
for (const r of db.prepare(`SELECT state, COUNT(*) n,
  SUM(CASE WHEN state='settled' THEN actual_tokens ELSE reserved_tokens END) t,
  SUM(CASE WHEN state='settled' THEN actual_microusd ELSE reserved_microusd END) c
  FROM llm_usage_ledger WHERE utc_day=? GROUP BY state`).all(day))
  console.log(`llm_today_${r.state}=calls:${r.n} tokens:${r.t} microusd:${r.c}`);
console.log(`llm_limit=tokens:${process.env.MAX_DAILY_LLM_TOKENS} usd:${process.env.MAX_DAILY_LLM_BUDGET_USD}`);
for (const r of db.prepare(`SELECT model, state, COUNT(*) n FROM llm_usage_ledger
  WHERE utc_day=? GROUP BY model,state`).all(day))
  if (/^gemini-[0-9a-z.-]{1,40}$/.test(r.model) && /^(settled|unknown|reserved)$/.test(r.state))
    console.log(`llm_model_${r.model}_${r.state}=${r.n}`);
const meta = key => JSON.parse(db.prepare("SELECT value FROM architect_meta WHERE key=?").get(key)?.value || "null");
const quota = meta("gemini-router-v1");
if (quota) {
  const now = Date.now(), recent = quota.free.events.filter(([at]) => now - at < 60000);
  const today = quota.paid.day === day;
  console.log(`llm_free=rpm:${recent.length} tpm:${recent.reduce((n,e) => n+Number(e[1]),0)} rpd:${quota.free.events.filter(([at]) => now-at<86400000).length} paused:${Number(quota.free.blockedUntil>now)} blocked_min:${Math.max(0, Math.ceil((Number(quota.free.blockedUntil)-now)/60000)) || 0} strikes:${Number(quota.free.strikes) || 0}`);
  // Models whose daily quota is used up (the other free models carry on); only a plain model name is ever printed.
  for (const [model, until] of Object.entries(quota.free.models ?? {}))
    if (/^gemini-[0-9a-z.-]{1,40}$/.test(model) && Number(until) > now)
      console.log(`llm_free_model_${model}_blocked_min=${Math.ceil((Number(until)-now)/60000)}`);
  const carried = today ? quota.paid.carried : undefined;
  console.log(`llm_paid=requests:${today ? quota.paid.requests-Number(carried?.requests ?? 0) : 0} reserved_tokens:${today ? quota.paid.tokens-Number(carried?.tokens ?? 0) : 0} prior_requests:${Number(carried?.requests ?? 0)} prior_tokens:${Number(carried?.tokens ?? 0)}`);
}
const goal = meta("world-brain-last-decision-v1");
if (/^(survey|infrastructure|seed-build|critique|renewal|lore|gigabuild)$/.test(goal?.goal)) {
  console.log(`architect_goal=${goal.goal} mode:${goal.productiveMode === "cpu" ? "cpu" : "llm"}`);
}
const gigaNext = Number(db.prepare("SELECT value FROM architect_meta WHERE key LIKE '%gigaNext' ORDER BY rowid DESC LIMIT 1").get()?.value);
if (Number.isFinite(gigaNext) && gigaNext > 0) console.log(`architect_giga_next_min=${Math.max(0, Math.ceil((gigaNext - Date.now()) / 60000))}`);
console.log(`architect_skills=${Number(meta("world-skills-v1")?.entries?.length ?? 0)}`);
for (const r of db.prepare("SELECT key, value FROM architect_meta WHERE key LIKE 'town:%:landmarkCount' OR key LIKE 'town:%:landmark'").all()) {
  if (r.key.endsWith("landmarkCount")) console.log(`architect_landmarks_built=${Number(r.value) || 0}`);
  else if (r.value) { try { const l = JSON.parse(r.value); console.log(`architect_landmark_phase=${l.phase + 1}/${l.phases}`); } catch {} }
}
// The bot's own design studio and its library (status, scores and counts only).
for (const r of db.prepare("SELECT key, value FROM architect_meta WHERE key LIKE 'town:%:studio' OR key LIKE 'town:%:designLibrary'").all()) {
  try {
    if (!r.value) continue;
    const v = JSON.parse(r.value);
    if (r.key.endsWith(":studio") && /^(concept|review|revise|ready)$/.test(v.status)) {
      console.log(`architect_studio=status:${v.status} iteration:${Number(v.iteration) || 0} best:${Number(v.best?.score) || 0} footprint:${v.brief?.footprint === "grand" ? "grand" : "plot"}`);
    } else if (Array.isArray(v)) {
      const built = v.filter(e => Number.isFinite(e.builtScore));
      const avg = built.length ? (built.reduce((s, e) => s + e.builtScore, 0) / built.length).toFixed(1) : "0";
      console.log(`architect_design_library=entries:${v.length} built:${built.length} avg_built:${avg}`);
    }
  } catch {}
}
// Learned building practices (counts only; principle text is untrusted web evidence).
for (const r of db.prepare("SELECT value FROM architect_meta WHERE key LIKE 'town:%:knowledge'").all()) {
  try {
    const topics = Object.values(JSON.parse(r.value).topics ?? {});
    const n = topics.reduce((sum, t) => sum + (Array.isArray(t?.principles) ? t.principles.length : 0), 0);
    console.log(`architect_knowledge=topics:${topics.length} principles:${n}`);
  } catch {}
}
JS
  # Report only counts and presence flags; never print stored coordinates or JSON.
  docker exec -i "$container" node --no-warnings - <<'JS' 2>/dev/null || echo "architect_resource_state=unavailable"
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.env.SQLITE_PATH, { readOnly: true });
const row = db.prepare("SELECT value FROM architect_meta WHERE key = 'survival:v1'").get();
if (row) {
  const state = JSON.parse(row.value);
  console.log(`architect_grove_registered=${state.grove.length}`);
  console.log(`architect_pending_replants=${state.pending_replants?.length ?? 0}`);
  console.log(`architect_quarries_registered=${state.quarries.length}`);
  console.log(`architect_quarry_steps=${state.quarries.reduce((n, q) => n + (Number.isSafeInteger(q.cursor) && q.cursor >= 0 ? q.cursor : 0), 0)}`);
  console.log(`architect_workbench_saved=${Number(Array.isArray(state.crafting_table))}`);
  console.log(`architect_depot_chest_saved=${Number(Array.isArray(state.chest))}`);
}
const has = name => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
if (has("world_constructs")) {
  for (const r of db.prepare("SELECT disposition, COUNT(*) n FROM world_constructs GROUP BY disposition").all())
    if (/^(active|partial|ruin|replaced|demolished)$/.test(r.disposition)) console.log(`architect_constructs_${r.disposition}=${r.n}`);
  const reviews = db.prepare(`SELECT COUNT(visual) visual, COUNT(*) FILTER (WHERE version='legacy-recipe') legacy FROM world_constructs`).get();
  console.log(`architect_legacy_audited=${reviews.legacy}`);
  console.log(`architect_visual_reviews=${reviews.visual}`);
  const gardens = db.prepare(`SELECT COUNT(*) FILTER (WHERE disposition='active') active,
    COUNT(*) FILTER (WHERE disposition='partial') partial FROM world_constructs WHERE kind='garden'`).get();
  console.log(`architect_gardens=active:${gardens.active} partial:${gardens.partial}`);
}
if (has("world_surveys")) console.log(`architect_survey_tiles=${db.prepare("SELECT COUNT(*) n FROM world_surveys").get().n}`);
if (has("world_renewals")) console.log(`architect_renewal_retries=${db.prepare("SELECT COUNT(*) n FROM world_renewals").get().n}`);
if (has("architect_meta")) {
  const queued = db.prepare(`SELECT COALESCE(SUM(json_array_length(value,?)),0) n
    FROM architect_meta WHERE key LIKE ? AND json_valid(value)`);
  for (const name of ["orders","details","visionQueue","renewalDistrict"]) {
    const n = queued.get(name === "details" ? "$.details" : "$",`town:%:${name}`).n;
    console.log(`architect_${name}=${n}`);
  }
}
if (has("architect_cells")) for (const r of db.prepare("SELECT state, COUNT(*) n FROM architect_cells GROUP BY state").all())
  console.log(`architect_cells_${r.state}=${r.n}`);
if (has("settlement_state")) for (const r of db.prepare("SELECT era FROM settlement_state").all())
  if (/^[A-Z_]+$/.test(r.era)) console.log(`architect_era=${r.era}`);
if (has("blueprint_metrics")) {
  const m = db.prepare(`SELECT COUNT(*) n, SUM(deprecated) d, SUM(successful_builds) s, SUM(failed_builds) f,
    ROUND(AVG(CASE WHEN successful_builds + failed_builds > 0 THEN vision_score END), 2) v FROM blueprint_metrics`).get();
  console.log(`architect_catalog=designs:${m.n} deprecated:${m.d ?? 0} built_ok:${m.s ?? 0} built_failed:${m.f ?? 0} avg_vision:${m.v ?? "n/a"}`);
}
if (has("city_chronicle")) console.log(`architect_chronicle_projects=${db.prepare("SELECT COUNT(*) n FROM city_chronicle").get().n}`);
if (has("districts")) console.log(`architect_districts=${db.prepare("SELECT COUNT(*) n FROM districts").get().n}`);
if (has("giga_projects")) {
  // Counts and fixed identifiers only: no names, coordinates or stored JSON.
  // The newest big projects come first, then the newest road legs: every project spawns several legs, which would crowd it out.
  const parsed = db.prepare("SELECT status, meta, created_at FROM giga_projects ORDER BY updated_at DESC LIMIT 40").all().flatMap(r => {
    try { const m = JSON.parse(r.meta); return m && typeof m === "object" ? [{ status: r.status, m, created: Number(r.created_at) || 0 }] : []; } catch { return []; }
  });
  const rows = [...parsed.filter(r => !r.m.leg).slice(0, 3), ...parsed.filter(r => r.m.leg).slice(0, 3)];
  console.log(`architect_giga_projects=${db.prepare("SELECT COUNT(*) n FROM giga_projects").get().n}`);
  // Minutes with one decimal; the founding is the row's creation, the other times are stored by the project.
  const minutes = (from, to) => from > 0 && to >= from ? Math.round((to - from) / 6000) / 10 : undefined;
  for (const { status, m, created } of rows) {
    if (!/^(scouting|planning|building|complete|abandoned)$/.test(status)) continue;
    const state = String(m.tiles?.state ?? ""), count = c => state.split(c).length - 1;
    const kind = /^[a-z_]{1,32}$/.test(m.archetype ?? "") ? m.archetype : "none";
    const kit = /^[a-z_]{1,32}$/.test(m.kit ?? "") ? m.kit : "none";
    const stage = /^[a-z]{1,12}$/.test(m.stage ?? "") ? m.stage : "unknown";
    const macro = m.macro && /^[a-z]{1,12}$/.test(m.macro.phase ?? "") ? ` macro:${m.macro.phase}/${Number(m.macro.round) || 0} field:${Array.isArray(m.macro.field) ? m.macro.field.length : 0} regions:${Number(m.macro.loaded) || 0}/${Number(m.macro.wanted) || 0} pregens:${Number(m.macro.pregens) || 0} restarts:${Number(m.macro.restarts) || 0}` : "";
    // Planning against building time of a big project, and where a road stretch stands: its number, the blocks still to go home, the failed steps.
    const plan = minutes(created, Number(m.timing?.planned)), build = minutes(Number(m.timing?.planned), Number(m.timing?.done));
    const times = m.leg ? "" : `${plan === undefined ? "" : ` plan_min:${plan}`}${build === undefined ? "" : ` build_min:${build}`}`;
    const togo = Math.round(Math.hypot(Number(m.leg?.to?.[0]) - Number(m.center?.[0]), Number(m.leg?.to?.[1]) - Number(m.center?.[1]))) || 0;
    const failed = Number(m.failures) || 0;
    const road = m.leg ? ` leg:${Number(m.leg.ordinal) || 0} togo:${togo} failures:${failed} stuck:${Number(m.scout?.stuck) || 0}${m.leg.retried ? " retried:1" : ""}${/^(water|cliff|both|none)$/.test(m.leg.why ?? "") ? ` why:${m.leg.why}` : ""}${m.leg.wet ? " start:wet" : ""}` : failed ? ` failures:${failed}` : "";
    console.log(`architect_giga=${status} stage:${stage}${m.leg ? " leg" : ""} archetype:${kind} kit:${kit} radius:${Math.round(Number(m.radius)) || 0} round:${Number(m.atelier?.round) || 0} best:${Number(m.atelier?.bestScore) || 0} tiles_done:${count("d")} partial:${count("p")} todo:${count(".")} blocks:${Number(m.stats?.blocks) || 0} refused:${Number(m.stats?.refused) || 0}${m.mended ? " mended:1" : ""}${times}${road}${macro}`);
  }
}
if (has("design_reviews")) {
  const r = db.prepare(`SELECT COUNT(*) n, ROUND(AVG(json_extract(verdict,'$.score')),1) score FROM design_reviews`).get();
  console.log(`architect_design_reviews=${r.n} avg_aesthetic:${r.score ?? "n/a"}`);
}
JS
  if ! logs="$(bot_logs)"; then
    echo "Could not read the pilot container logs" >&2
    return 1
  fi

  # Log lines can contain credentials or server-supplied text. Emit only counters.
  awk '
    tolower($0) ~ /microsoft[.]com\/link/ { prompts++ }
    /Proxy routing confirmed for target / { routed++ }
    /Proxy routing was not confirmed for target / { unconfirmed++ }
    /Minecraft connection ended; reconnecting/ { reconnects++ }
    /Pilot swimming up$/ { swims++ }
    /Pilot stopped after death$/ { deaths++ }
    /Pilot reached shore$/ { shore++ }
    /Pilot shore not found$/ { noshore++ }
    /Pilot sent spawn rescue$/ { rescue++ }
    /Architect step built$/ { abuilt++ }
    /Architect step (skipped|idle|not-loaded)$/ { aidle++ }
    /Architect step (retry|paused|busy)$/ { adefer++ }
    /Architect step (failed|partial)$/ { afail++ }
    /Architect step bridge-unavailable$/ { abridge++ }
    /Architect physical lease renewed$/ { lease_renewed++ }
    match($0, /Architect bridge confirmed [0-9]+$/) { bridge_confirmed += substr($0, RSTART + 27, RLENGTH - 27) }
    match($0, /Architect bridge isolated [a-z_]+$/) && length($NF) <= 48 { isolated[$NF]++ }
    /Architect bridge readback expired$/ { bridge_expired++ }
    /Architect bridge relocated$/ { relocated++ }
    match($0, /Architect bridge readback (stale|mismatch|distance (near|far)|error \([A-Za-z_]+\))$/) { readback[substr($0, RSTART + 26, RLENGTH - 26)]++ }
    match($0, /Architect build denied [a-z-]+$/) { denied[substr($0, RSTART + 23, RLENGTH - 23)]++ }
    /Architect bridge relocation denied( \([A-Za-z_]+\))?$/ { relocation_denied++ }
    match($0, /Architect bridge relocation denied \([A-Za-z_]+\)$/) { reloc_why[substr($0, RSTART + 36, RLENGTH - 37)]++ }
    /Architect untouched quarry released$/ { quarry_released++ }
    /Architect build (deferred|rejected|partial) \([A-Z_]+\)$/ { acode[substr($0, index($0, "(") + 1, length($0) - index($0, "(") - 1)]++ }
    match($0, /Architect schema issue [A-Za-z0-9_.]+ [a-z_]+$/) { aschema[substr($0, RSTART + 23, RLENGTH - 23)]++ }
    match($0, /Architect progress [0-9]+\/[0-9]+ [a-z_]+$/) { aprog = substr($0, RSTART + 19, RLENGTH - 19) }
    match($0, /Architect survival (prepare|bootstrap|occupied|unloaded|reserve|tend|clear|support|supply|place|grove|grove-access|craft(-access|-recipe|-interaction|-result)?|station|depot-chest|quarry-(tool|survey|cut|access|parcel|guard|clear|dig|drop))-(unreachable|sight|claim|dig|equip|timeout|inactive|precondition)$/) {
      physical[substr($0, RSTART + 19, RLENGTH - 19)]++
    }
    match($0, /Architect grove search (no-logs|reserved|cooldown|shape)$/) {
      grove[substr($0, RSTART + 23, RLENGTH - 23)]++
    }
    match($0, /Architect harvest failure \((claim|path|sight|dig|other)\)$/) {
      harvest[substr($0, RSTART + 27, RLENGTH - 28)]++
    }
    match($0, /Architect unavailable build material [a-z_]{1,48}$/) {
      shortage[substr($0, RSTART + 37, RLENGTH - 37)]++
    }
    /Architect depot approach arrived$/ { depot_arrived++ }
    /Architect depot approach unavailable$/ { depot_unavailable++ }
    /Architect job return arrived$/ { job_return_arrived++ }
    /Architect job return unavailable$/ { job_return_unavailable++ }
    /Architect job return detour$/ { job_return_detour++ }
    match($0, /Architect job return failure (claim|path|no-stance)$/) {
      job_return_failure[substr($0, RSTART + 29, RLENGTH - 29)]++
    }
    match($0, /Architect bot cell -?[0-9]+,-?[0-9]+( outside zone)?$/) { acell = substr($0, RSTART + 19, RLENGTH - 19) }
    match($0, /Architect step [a-z-]+$/) { astep[substr($0, RSTART + 15, RLENGTH - 15)]++ }
    match($0, /Architect garden deferred \((parcel|recipe|footprint|unloaded|structure|bed)\)$/) { gardens[substr($NF,2,length($NF)-2)]++ }
    match($0, /Architect studio [a-z-]+/) { astudio[substr($0, RSTART + 17, RLENGTH - 17)]++ }
    match($0, /Architect llm (research|critique|vision|studio) failed \(([a-z-]+|http-[0-9][0-9][0-9])\)$/) { k = substr($0, RSTART + 14, RLENGTH - 14); gsub(/[ ()]+/, "_", k); sub(/_$/, "", k); allm[k]++ }
    match($0, /Architect landmark [a-z]+( [a-z]+)?( \([a-z,]+\))?/) { k = substr($0, RSTART + 19, RLENGTH - 19); gsub(/[ (),]+/, "_", k); sub(/_$/, "", k); alm[k]++ }
    match($0, /Architect atlas published [0-9]+ [0-9]+ (active|absent)$/) { atlas_ok++; atlas_bluemap[$NF]++ }
    match($0, /Architect atlas rejected \([A-Z_]+\)$/) { atlas_rejected[substr($NF, 2, length($NF) - 2)]++ }
    /Architect atlas unavailable$/ { atlas_unavailable++ }
    /Architect gigabuild site rejected \((unreachable|wet|steep|unseen|unsuitable)\)$/ { grej[substr($NF, 2, length($NF) - 2)]++ }
    /Architect gigabuild abandoned \((no-site|failed)\)$/ { gab[substr($NF, 2, length($NF) - 2)]++ }
    /Architect gigabuild abandon reason \((clash|errors|search|tour|leg-start|leg-route)\)$/ { gabwhy[substr($NF, 2, length($NF) - 2)]++ }
    /Architect gigabuild leg route \((direct|around|viaduct)\)$/ { glegroute[substr($NF, 2, length($NF) - 2)]++ }
    /Architect gigabuild leg survey busy \((LIMIT|TIMEOUT|UNLOADED|PAUSED)\)$/ { glegbusy[substr($NF, 2, length($NF) - 2)]++ }
    /Architect gigabuild stamp denied \((allowlist|schema|invalid-state|unplaceable|interactive|duplicate|no-actor|data|other)\)$/ { gdenied[substr($NF, 2, length($NF) - 2)]++ }
    /Architect gigabuild stamp failed \((PAUSED|TPS|LIMIT|PLAYER_PRESENT|CONFLICT|JOURNAL|UNLOADED|TIMEOUT|INTERNAL|BOUNDS|DENIED|CLAIMS_UNKNOWN|NOT_FOUND)\)$/ { gstampfail[substr($NF, 2, length($NF) - 2)]++ }
    match($0, /Architect gigabuild (survey|stamping) unavailable \((PAUSED|TPS|LIMIT|PLAYER_PRESENT|CONFLICT|JOURNAL|UNLOADED|TIMEOUT|INTERNAL|BOUNDS|DENIED|CLAIMS_UNKNOWN|NOT_FOUND)\)/) {
      k = substr($0, RSTART + 20, RLENGTH - 20); sub(/ unavailable \(/, "_", k); sub(/\)$/, "", k); gdown[k]++
    }
    match($0, /Architect gigabuild step failed \([a-z]+\)/) { gstepfail[substr($0, RSTART + 33, RLENGTH - 34)]++ }
    /Architect gigabuild walk (unreachable|failed)$/ { gwalk[$NF]++ }
    /Architect gigabuild hop (none-unloaded|none-blocked|cooling|detour|refused)$/ { ghop[$NF]++ }
    /Architect gigabuild stance blocked [a-z_]+$/ && length($NF) <= 40 { gstance[$NF]++ }
    match($0, /Architect gigabuild site quick wet [0-9]+ steep [0-9]+ samples [0-9]+$/) { gquick = substr($0, RSTART + 31, RLENGTH - 31); gsub(/ /, ":", gquick) }
    match($0, /Architect gigabuild site early steep [0-9]+ wet [0-9]+ known [0-9]+$/) { gearly = substr($0, RSTART + 31, RLENGTH - 31); gsub(/ /, ":", gearly) }
    match($0, /Architect gigabuild site score [0-9]+ wet [0-9]+ steep [0-9]+ flat [0-9]+ samples [0-9]+$/) { gscore = substr($0, RSTART + 31, RLENGTH - 31); gsub(/ /, ":", gscore) }
    match($0, /Architect gigabuild package (complete|partial) [0-9]+\/[0-9]+$/) { k = substr($0, RSTART + 28); split(k, parts, " "); gpkg[parts[1]]++ }
    match($0, /Architect progress [0-9]+\/[0-9]+ landmark [0-9]+\/[0-9]+$/) { alprog = substr($0, RSTART + 19, RLENGTH - 19); gsub(/ /, ":", alprog) }
    match($0, /Architect model [a-z]+ gemini-[0-9a-z.-]+( unavailable \([a-z-]+\))?$/) { k = substr($0, RSTART + 16, RLENGTH - 16); gsub(/[ ()]+/, "_", k); sub(/_$/, "", k); amodel[k]++ }
    /Architect snapshot unavailable \([A-Z_]+\)$/ { asnap[substr($0, index($0, "(") + 1, length($0) - index($0, "(") - 1)]++ }
    /Architect claim check \([a-z-]+\)$/ { claim[substr($0, index($0, "(") + 1, length($0) - index($0, "(") - 1)]++ }
    /Architect failure \([a-z-]+\)$/ { afreason[substr($0, index($0, "(") + 1, length($0) - index($0, "(") - 1)]++ }
    /Architect bridge unavailable \([a-z-]+\)$/ { abcat[substr($0, index($0, "(") + 1, length($0) - index($0, "(") - 1)]++ }
    /Architect skipped cell \([a-z-]+\)$/ { askip[substr($0, index($0, "(") + 1, length($0) - index($0, "(") - 1)]++ }
    /Error: (Failed to obtain profile data for |Your account currently does not have an Xbox profile)/ { profile++ }
    /Error: (Xbox Live authentication failed|Authentication failed, timed out|Failed to acquire authorization code|Failed to request live[.]com device code)/ { auth++ }
    /Error: (getaddrinfo (ENOTFOUND|EAI_AGAIN)|connect (ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH))/ { network++ }
    /GEMINI_(API_KEY(_FREE)?|FREE_API_KEY)_FILE could not be read/ { keyfile++ }
    # OAuth error enums and numeric Xbox XErr codes are fixed identifiers, not credentials.
    match($0, /from device token \([a-z_]{1,40}\)/) { oauth[substr($0, RSTART + 19, RLENGTH - 20)]++ }
    match($0, /XErr: [0-9]{1,12}/) { xerr[substr($0, RSTART + 6, RLENGTH - 6)]++ }
    END {
      printf "microsoft_login_prompts=%d\nroute_confirmed=%d\nroute_unconfirmed=%d\n", prompts, routed, unconfirmed
      printf "minecraft_reconnects=%d\nminecraft_profile_errors=%d\nmicrosoft_auth_errors=%d\n", reconnects, profile, auth
      printf "network_connection_errors=%d\ngemini_keyfile_errors=%d\n", network, keyfile
      printf "pilot_swims=%d\npilot_deaths=%d\n", swims, deaths
      printf "pilot_shore_reached=%d\npilot_shore_not_found=%d\npilot_spawn_rescues=%d\n", shore, noshore, rescue
      printf "architect_built=%d\narchitect_idle=%d\narchitect_deferred=%d\narchitect_failed=%d\narchitect_bridge_unavailable=%d\n", abuilt, aidle, adefer, afail, abridge
      if (lease_renewed) printf "architect_physical_lease_renewed=%d\n", lease_renewed
      if (bridge_confirmed) printf "architect_bridge_confirmed_blocks=%d\n", bridge_confirmed
      for (c in isolated) printf "architect_bridge_isolated_%s=%d\n", c, isolated[c]
      if (bridge_expired) printf "architect_bridge_readback_expired=%d\n", bridge_expired
      if (relocated) printf "architect_bridge_relocated=%d\n", relocated
      for (c in readback) { k = c; gsub(/[^A-Za-z_]+/, "_", k); sub(/_$/, "", k); printf "architect_bridge_readback_%s=%d\n", k, readback[c] }
      for (c in denied) printf "architect_bridge_denied_%s=%d\n", c, denied[c]
      if (relocation_denied) printf "architect_bridge_relocation_denied=%d\n", relocation_denied
      for (c in reloc_why) printf "architect_bridge_relocation_denied_%s=%d\n", c, reloc_why[c]
      for (c in grej) printf "architect_giga_rejected_%s=%d\n", c, grej[c]
      for (c in gab) printf "architect_giga_abandoned_%s=%d\n", c, gab[c]
      for (c in gabwhy) printf "architect_giga_abandon_%s=%d\n", c, gabwhy[c]
      for (c in glegroute) printf "architect_giga_leg_route_%s=%d\n", c, glegroute[c]
      for (c in glegbusy) printf "architect_giga_leg_busy_%s=%d\n", c, glegbusy[c]
      for (c in gstampfail) printf "architect_giga_stamp_failed_%s=%d\n", c, gstampfail[c]
      for (c in gdenied) printf "architect_giga_stamp_denied_%s=%d\n", c, gdenied[c]
      for (c in gdown) printf "architect_giga_unavailable_%s=%d\n", c, gdown[c]
      for (c in gstepfail) printf "architect_giga_step_failed_%s=%d\n", c, gstepfail[c]
      for (c in gwalk) printf "architect_giga_walk_%s=%d\n", c, gwalk[c]
      for (c in ghop) printf "architect_giga_hop_%s=%d\n", c, ghop[c]
      for (c in gstance) printf "architect_giga_stance_blocked_%s=%d\n", c, gstance[c]
      for (c in gpkg) printf "architect_giga_package_%s=%d\n", c, gpkg[c]
      if (gquick) printf "architect_giga_site_quick=%s\n", gquick
      if (gscore) printf "architect_giga_site_score=%s\n", gscore
      if (gearly) printf "architect_giga_site_early=%s\n", gearly
      if (quarry_released) printf "architect_quarry_released=%d\n", quarry_released
      for (c in acode) printf "architect_code_%s=%d\n", c, acode[c]
      for (c in askip) printf "architect_skip_%s=%d\n", c, askip[c]
      if (aprog != "") printf "architect_progress=%s\n", aprog
      for (c in physical) printf "architect_physical_%s=%d\n", c, physical[c]
      for (c in grove) printf "architect_grove_search_%s=%d\n", c, grove[c]
      for (c in harvest) printf "architect_harvest_%s=%d\n", c, harvest[c]
      for (c in shortage) printf "architect_material_retry_%s=%d\n", c, shortage[c]
      if (depot_arrived || depot_unavailable) printf "architect_depot_approach_arrived=%d\narchitect_depot_approach_unavailable=%d\n", depot_arrived, depot_unavailable
      if (job_return_arrived || job_return_unavailable) printf "architect_job_return_arrived=%d\narchitect_job_return_unavailable=%d\n", job_return_arrived, job_return_unavailable
      if (job_return_detour) printf "architect_job_return_detour=%d\n", job_return_detour
      for (c in job_return_failure) printf "architect_job_return_%s=%d\n", c, job_return_failure[c]
      if (acell != "") printf "architect_bot_cell=%s\n", acell
      for (c in astep) printf "architect_step_%s=%d\n", c, astep[c]
      for (c in gardens) printf "architect_garden_deferred_%s=%d\n", c, gardens[c]
      for (c in astudio) printf "architect_studio_%s=%d\n", c, astudio[c]
      for (c in allm) printf "architect_llm_%s=%d\n", c, allm[c]
      for (c in alm) printf "architect_landmark_%s=%d\n", c, alm[c]
      if (atlas_ok || atlas_unavailable) printf "architect_atlas_published=%d\narchitect_atlas_unavailable=%d\n", atlas_ok, atlas_unavailable
      for (c in atlas_bluemap) printf "architect_atlas_bluemap_%s=%d\n", c, atlas_bluemap[c]
      for (c in atlas_rejected) printf "architect_atlas_rejected_%s=%d\n", c, atlas_rejected[c]
      if (alprog != "") printf "architect_landmark_progress=%s\n", alprog
      for (c in amodel) printf "architect_model_%s=%d\n", c, amodel[c]
      for (c in asnap) printf "architect_snapshot_%s=%d\n", c, asnap[c]
      for (c in claim) printf "architect_claim_%s=%d\n", c, claim[c]
      for (c in aschema) { k = c; gsub(/ /, ":", k); printf "architect_schema_%s=%d\n", k, aschema[c] }
      for (c in afreason) printf "architect_failure_%s=%d\n", c, afreason[c]
      for (c in abcat) printf "architect_bridge_%s=%d\n", c, abcat[c]
      for (c in oauth) printf "microsoft_oauth_error_%s=%d\n", c, oauth[c]
      for (c in xerr) printf "xbox_xerr_%s=%d\n", c, xerr[c]
    }
  ' <<<"$logs"
}

case "$action" in
  preflight)
    echo "user=$(id -un) arch=$(uname -m)"
    echo "disk_free_home_mib=$(df -Pk "$HOME" | awk 'NR==2 {print int($4 / 1024)}')"
    echo "mem_available_mib=$(awk '/MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)"
    echo "os=$(. /etc/os-release 2>/dev/null && echo "${ID:-unknown}-${VERSION_ID:-unknown}")"
    for tool in newuidmap dockerd-rootless-setuptool.sh rootlesskit slirp4netns loginctl; do
      if command -v "$tool" >/dev/null 2>&1; then echo "tool_$tool=present"; else echo "tool_$tool=missing"; fi
    done
    if grep -q "^$(id -un):" /etc/subuid 2>/dev/null; then echo "subuid=present"; else echo "subuid=missing"; fi
    if [ -S "$XDG_RUNTIME_DIR/docker.sock" ]; then echo "rootless_socket=present"; else echo "rootless_socket=missing"; fi
    echo "linger=$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || echo unknown)"
    echo "userns_restricted=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo n/a)"
    if ! command -v docker >/dev/null 2>&1; then
      echo "docker=missing"
      exit 2
    fi
    if ! docker info >/dev/null 2>&1; then
      echo "docker=no-access"
      exit 2
    fi
    echo "docker_server=$(docker version --format '{{.Server.Version}}')"
    if docker info --format '{{json .SecurityOptions}}' | grep -q rootless; then
      echo "docker_mode=rootless"
    else
      echo "docker_mode=rootful"
    fi
    if ! docker compose version >/dev/null 2>&1; then
      echo "compose=missing"
      exit 2
    fi
    echo "compose=$(docker compose version --short)"
    ;;
  deploy)
    require_docker
    [[ "${2:-}" =~ ^[0-9a-f]{40}$ ]] || exit 64
    release="$base/releases/$2"
    require_distinct_keys || { echo "Two distinct Gemini key files are required" >&2; exit 2; }
    test -s "$cfg/secrets/redis_bot_password" || { echo "redis bot password file missing"; exit 2; }
    # Keep operator overrides, auth and storage paths. Seed only missing options.
    env_file="$cfg/pilot.env.next"
    trap 'rm -f "$cfg/pilot.env.next"' EXIT
    if [[ -e "$cfg/pilot.env" ]]; then
      test -s "$cfg/pilot.env" || { echo "Existing pilot.env is empty"; exit 2; }
      # Values that were only ever seeded by an older release are replaced by the current default.
      awk -F= 'NR==FNR { key=$1; sub(/^[ \t]*(export[ \t]+)?/, "", key); sub(/[ \t]+$/, "", key)
          if (key == "MAX_DAILY_LLM_TOKENS" && ($2 == "20000" || $2 == "200000")) { print "legacy_default_migrated=" key > "/dev/stderr"; next }
          if (key == "PLANNER_INTERVAL_MINUTES" && $2 == "20") { print "legacy_default_migrated=" key > "/dev/stderr"; next }
          if (key == "MAX_DAILY_LLM_BUDGET_USD" && $2 == "0.25") { print "legacy_default_migrated=" key > "/dev/stderr"; next }
          seen[key]=1; print; next }
        /^[A-Z0-9_]+=/ && !($1 in seen) { print }' \
        "$cfg/pilot.env" "$release/deploy/chat-pilot.env" > "$env_file"
    else
      cp "$release/deploy/chat-pilot.env" "$env_file"
    fi
    test -s "$env_file"
    # compose config needs the secret source to exist before the image is built.
    mkdir -p "$cfg/runtime"
    [ -e "$runtime_secret" ] || install -m 0400 "$cfg/secrets/gemini_api_key" "$runtime_secret"
    [ -e "$runtime_free_secret" ] || install -m 0400 "$cfg/secrets/gemini_api_key_free" "$runtime_free_secret"
    echo "gemini_free_key=present"
    [ -e "$runtime_redis_secret" ] || install -m 0400 "$cfg/secrets/redis_bot_password" "$runtime_redis_secret"
    compose config --quiet
    if ! compose build bot >"$cfg/last-build.log" 2>&1; then
      echo "build failed; inspect the private host build log"
      exit 1
    fi
    prepare_runtime_secret
    # Same Compose project and data volume; never overlap two Microsoft sessions.
    compose stop bot
    mv "$env_file" "$cfg/pilot.env"
    env_file="$cfg/pilot.env"
    ln -sfn "$release" "$base/current.tmp"
    mv -T "$base/current.tmp" "$base/current"
    compose up -d --force-recreate bot
    # Unused rootless bridges keep their gateway IP inside the user namespace and would shadow the
    # host Redis at 172.18.0.1. Remove the legacy default network and report any remaining overlap.
    docker network rm "${project}_default" >/dev/null 2>&1 || true
    for net in $(docker network ls -q); do
      if docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}} {{end}}' "$net" 2>/dev/null | grep -q '^172\.18\.\|[[:space:]]172\.18\.'; then
        echo "rootless_network_overlaps_redis=$(docker network inspect -f '{{.Name}}' "$net")"
      fi
    done
    sleep 25
    status_report
    test "$(docker inspect -f '{{.State.Status}}' "$(compose ps -q bot)")" = running
    ;;
  status)
    require_docker
    status_report
    ;;
  stop)
    require_docker
    if [ -f "$base/current/docker-compose.chat-pilot.yml" ]; then
      compose stop bot
    fi
    status_report
    ;;
  login-code)
    # Interactive use on the host only; refuses to run inside a non-terminal session.
    if [ ! -t 1 ]; then
      echo "login-code only works in an interactive terminal"
      exit 2
    fi
    require_docker
    bot_logs | grep -i 'microsoft.com/link' | tail -n 1
    ;;
  *)
    echo "usage: $0 preflight|deploy <sha>|status|stop|login-code"
    exit 64
    ;;
esac
