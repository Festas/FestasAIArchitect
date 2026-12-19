import { createHash } from "node:crypto";
import type { ResearchRequest } from "./architect-provider.js";
import { compileDesign, GARDEN_PLANTS, GARDEN_SOILS, type DesignScript } from "@festas/city-planner";
import { DesignStudio, STUDIO_PATIENCE_MS, type StudioBrief, type StudioDeps } from "./design-studio.js";
import { knowledgeFor, learnPractices, type ResearchTopic } from "./research.js";
import {
  ArcProgressSchema, currentChapter, fallbackArc, fallbackCathedral, fallbackGarden, GRAND_WORKS, synthesizeArc, synthesizeCathedral,
  synthesizeGarden, type ArcProgress
} from "@festas/city-planner";
import { dirname, join } from "node:path";
import type { Bot } from "mineflayer";
import {
  castleElevations, castleMetrics, EXPERT_PRINCIPLES, fallbackCastle, fallbackHouse, generateCastle, generateHouse, mutateHouse,
  FACING, generateStreet, HOUSE_PLOT, inventCharter, layoutTown, nextStreetToward, reviewTown, SIDE_STEP, streetDistances,
  streetLinks, synthesizeHouse, synthesizeTownNames, townMap, townPlots, TownPlanSchema, tradeCorridor, type HouseRecipe, type StreetRecipe,
  type TownCell, type TownPlan, type TownPlot, type TownStreet, readRecipe, saveRecipe,
  synthesizeCastle, synthesizeRecipe, type CastleRecipe, type GeneratedPlan, type Selection, type SiteSurvey
} from "@festas/city-planner";
import {
  baseBlock, LivingBuildRequestSchema, PhysicalProjectSchema, RedisBridgeError, TerrainSnapshotSchema, type ArchitecturalCharter, type PhysicalProject,
  type SnapshotBounds, type LLMTextRequest, type Position, type StampBlock, type WorldResult
} from "@festas/shared";
import { elevations, visionScore } from "@festas/verifier";
import { cellOrigin, CELL_SIZE } from "./architect-city.js";
import { SnapshotUnavailable, type CityArchitect } from "./architect-loop.js";
import type { ArchitectConfig } from "./config.js";
import type { BotDatabase } from "./database.js";
import { actionAllowed, inspectSite, siteProject, within } from "./project-site.js";
import { reserved, SurvivalQueue } from "./survival.js";
import { frontierRoad, inspectBuilt, signLines } from "./frontier.js";
import { ClaimUnavailable, coords, SurvivalActions, Unreachable, up } from "./survival-actions.js";
import { inspectBatch, nearbyBatch, projectBatchRequest, writableTarget } from "./project-batch.js";
import { formatMineflayerBlock } from "./build-executor.js";
import { airborne, forgeCrossing, forgePlot, joinTiles, livingDetails, maritime, type Commission, type ForgeRecipe } from "./forge-site.js";
import { WorldDirector, assessBuild, PIPELINE } from "./world-director.js";
import { SchematicLibrary } from "./schematic-library.js";
import type { ConstructHeader, WorldGoal } from "@festas/world-brain";
import {
  decodeSite, demolishState, designOf, encodeSite, houseState, streetState, surveyStreet, inspectLandmark, LANDMARK_CELLS, landmarkBlocks, landmarkJob, landmarkSign, landmarkSites, landmarkState, parcelOrigin,
  designState, LegacyPlotSchema, replayGarden, rotationToward, surveyParcel, weatheredFabric, type Apron, type GrandEntry, type GrandKind, type GrandRecipe, type LandmarkState
} from "./landmark.js";
import { GigaBuilder, type GigaHost } from "./giga/orchestrator.js";
import type { AtelierLLM } from "./giga/atelier.js";
import { botReader, stanceVerdict } from "./giga/read.js";
import { stampRequest, type StampOutcome } from "./giga/stamp.js";
import { bridgeSurvey, type WorldSurvey } from "./giga/survey.js";
import type { Exclusion } from "./giga/zones.js";

/** Cells that carry streets, plazas, parks or a running demolition rather than a building. */
const INFRASTRUCTURE = new Set(["landmark", "street", "plaza", "park", "bridge", "demolition", "skipped"]);
const REPLANT = "garden-replant";
const cellKey = (i: number, j: number) => `${i},${j}`;
const matchesLabel = (label:string, kind:string, id:string) =>
  label === `${kind}-${id}` || label === `${kind}-${id.slice(0,8)}`;
const PHASE_WORDS: Record<string, string> = {
  site: "ich forme das Gelände", structure: "jetzt ziehe ich die Wände hoch", roof: "der Dachstuhl kommt",
  details: "Fensterläden, Laternen und Feinschliff", garden: "zum Schluss der Garten",
  walls: "die Ringmauer wächst", towers: "die Türme steigen", keep: "der Bergfried entsteht", court: "der Burghof wird belebt",
  paving: "ich pflastere die Straße", furniture: "Laternen und Bänke", green: "Bäume und Beete",
  scaffold: "das Baugerüst wächst", unrig: "das Gerüst kommt weg", excavate: "ich hebe die Gewölbe aus",
  mooring: "ich setze den Anker", foundation: "ich lege das Fundament", rigging:"ich setze die Segel",
  envelope:"die Ballonhülle entsteht", hull:"ich schließe die Außenhaut",vault:"das Gewölbe schließt sich"
};
/** Name of the design phase a pipeline state is in ("site" for terraforming). */
function designPhaseName(state: LandmarkState) {
  if (state.phase < state.siteChunks) return "site";
  try { return designOf(state).phases[state.phase - state.siteChunks]?.name ?? ""; } catch { return ""; }
}

interface Planner {
  ready(): boolean;
  freeReady?(): boolean;
  backgroundIntervalMs?(): number;
  milestone?: StudioDeps["milestone"];
  studioReady?(): boolean;
  studio?(request: Omit<LLMTextRequest, "model">): Promise<{ text: string }>;
  visionReady?(): boolean;
  see?: StudioDeps["see"];
  researchReady?(): boolean;
  research?(request: ResearchRequest): Promise<{ text: string; sources?: string[] } | undefined>;
  call(request: LLMTextRequest): Promise<{text: string}>;
  critiqueReady?(): boolean;
  critique?(evidence: string): Promise<unknown>;
  architectReady?(): boolean;
  architect?(request: Omit<LLMTextRequest, "model">): Promise<{text: string}>;
  review?(evidence: string): Promise<unknown>;
}

interface LandmarkReview { score: number; strengths: string[]; improve: string[]; note: string }
const reviewText = (value: unknown, max: number) => typeof value === "string"
  ? value.replace(/[^\p{L}\p{N} ,.;:'()%/-]/gu, "").trim().slice(0, max) : "";
function parseReview(value: unknown): LandmarkReview | undefined {
  if (!value || typeof value !== "object") return;
  const v = value as Record<string, unknown>;
  const score = Number(v.score);
  if (v.schemaVersion !== 1 || !Number.isInteger(score) || score < 1 || score > 10) return;
  const list = (items: unknown) => Array.isArray(items) ? items.slice(0, 3).map(i => reviewText(i, 80)).filter(Boolean) : [];
  return { score, strengths: list(v.strengths), improve: list(v.improve), note: reviewText(v.note, 160) };
}

type Queue = Pick<SurvivalQueue,"tick"|"stock">;
const leaseTtl = 30_000;
const maxPhysicalTurn = 120_000;

/** Deterministic direction for the next sister town. */
function hashAngle(seed: number, n: number) {
  const x = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * Math.PI * 2;
}

export function designViewKey(scope: string, schematic: string) {
  return createHash("sha256").update(JSON.stringify(["view-v1", scope, schematic])).digest("hex");
}

export class SettlementLoop {
  private readonly bounds: SnapshotBounds;
  /** The configured home zone; unlike `bounds` it stays the settlement's own ground when the frontier opens the whole world. */
  private readonly home: { minX: number; minZ: number; maxX: number; maxZ: number };
  private readonly state;
  private readonly key: string;
  private readonly studio?: DesignStudio;
  private studioWork?: Promise<void>;
  private readonly director: WorldDirector;
  private readonly giga?: GigaBuilder;
  private readonly directory: string;
  private readonly owner = crypto.randomUUID();
  private readonly radius: number;
  private readonly mode: PhysicalProject["mode"];
  private readonly interval: number;
  private nextSurvey = 0;
  private readonly frontier: boolean;
  private readonly bridgeBuild: boolean;
  private readonly bridgeReach: number;
  private narrowUntil = 0;
  private lastRelocation = 0;
  private singleUntil = 0;
  private lastPublication = 0;
  private worldSurvey?: WorldSurvey;
  private placed = -1;

  constructor(private readonly db: BotDatabase, private readonly reader: Pick<CityArchitect, "snapshot" | "surveyFoundingSite"> &
    Partial<Pick<CityArchitect, "applyProjectBatch" | "applySiteDetails" | "applyStamp" | "worldQuery" | "say" | "publishAtlas">>, cfg: ArchitectConfig,
    path: string, private readonly model: string, private readonly planner: Planner,
    private readonly publish?: (payload: string) => Promise<void>) {
    const { minX, maxX, minZ, maxZ } = cfg.zone;
    this.home = { minX, minZ, maxX, maxZ };
    this.bounds = { world: cfg.world, min: [minX,cfg.minY,minZ], max: [maxX,cfg.maxY,maxZ] };
    const scope = createHash("sha256").update(JSON.stringify(this.bounds)).digest("hex").slice(0, 32);
    this.frontier = cfg.frontier === true;
    this.bridgeBuild = cfg.bridgeBuild === true;
    this.bridgeReach = cfg.bridgeReach ?? 5;
    if (this.frontier) {
      this.bounds.min = [-29_999_984,cfg.minY,-29_999_984];
      this.bounds.max = [29_999_984,cfg.maxY,29_999_984];
    }
    this.key = `town:${scope}:`;
    this.director = new WorldDirector(db,this.key,new SchematicLibrary(join(dirname(path),"schematics")));
    if (cfg.giga) this.giga = new GigaBuilder(db, this.key);
    if (planner.studio && planner.see && planner.studioReady && planner.visionReady) {
      this.studio = new DesignStudio({
        get: key => db.getArchitectMeta(key) ?? undefined, set: (key, value) => db.setArchitectMeta(key, value), key: this.key,
        studioReady: () => planner.studioReady!(), studio: request => planner.studio!(request),
        visionReady: () => planner.visionReady!(), see: request => planner.see!(request),
        milestone: planner.milestone,
        context: brief => this.studioContext(brief)
      });
    }
    this.state = db.evolution(scope);
    this.directory = join(dirname(path), "blueprints", "generated");
    this.mode = cfg.resourceMode;
    this.radius = cfg.maxRadiusCells;
    this.interval = cfg.intervalMs;
  }

  summary() {
    const current = this.state.summary();
    return current && `${current} ${this.state.history().slice(0,2).map(e => e.summary).join(" ")}`;
  }
  idea(category: string) {
    if (!this.state.charter() || !["house","garden","road","park","bridge"].includes(category)) return;
    const key = this.key+"visitor";
    if (Number(this.db.getArchitectMeta(key) ?? 0) > Date.now()) return;
    this.state.remember(`Besucher wünschten sich: ${category}.`);
    this.db.setArchitectMeta(key, String(Date.now()+300_000));
  }
  feedback(player: string) { this.state.feedback(player); }
  /** True while there is physical work to do; an active gigabuild also counts, so its scouting and planning hops run on the short cadence. */
  hasJob() { return Boolean(this.db.settlementWork(this.key) || this.db.getArchitectMeta(this.key+"details") || this.giga?.active()); }
  async settleBackground() { await this.studioWork; }

  /** Zero-token housekeeping: mirror the archive, civilizations and chronicle onto the public live map. */
  private async publishAtlas() {
    const send = this.reader.publishAtlas, charter = this.state.charter();
    if (!this.bridgeBuild || !send || !charter) return;
    const now = Date.now(), after = this.key+"atlasAfter";
    if (now < Number(this.db.getArchitectMeta(after) ?? 0)) return;
    const defer = (minutes:number) => this.db.setArchitectMeta(after,String(now+minutes*60_000));
    let document;
    try {
      document = this.director.atlas(this.bounds.world,charter.name,this.giga?.footprints());
    } catch {
      console.warn("Architect atlas unavailable");
      defer(30);
      return;
    }
    if (document.revision === this.db.getArchitectMeta(this.key+"atlasRevision")) {
      defer(10);
      return;
    }
    try {
      const result = await send.call(this.reader,{ ...document,requestId:crypto.randomUUID(),
        deadline:new Date(now+15_000).toISOString(),operation:"atlas.publish" });
      if (result.status === "ok") {
        this.db.setArchitectMeta(this.key+"atlasRevision",document.revision);
        console.info(`Architect atlas published ${result.markers} ${result.maps} ${result.bluemap}`);
        defer(10);
        return "atlas-published";
      }
      console.warn(`Architect atlas rejected (${result.error.code})`);
      defer(result.error.code === "PAUSED" ? 30 : 10);
    } catch {
      console.warn("Architect atlas unavailable");
      defer(5);
    }
  }

  private async survey(i:number,j:number,rim=false) {
    const result = await inspectSite(this.reader,this.bounds,i,j,this.local(),rim);
    this.db.world.survey(this.key,i,j,result.spatial);
    return result;
  }

  private observed(bot:Bot, blocks:PhysicalProject["blocks"]) {
    const p = bot.entity.position;
    const mask:PhysicalProject["blocks"] = [];
    for (const {position,state} of blocks) {
      if (state === "minecraft:air") continue;
      const [x,y,z] = position;
      const actual = bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z));
      if (actual && actual.name === baseBlock(state)) {
        mask.push({ position, state:typeof actual.getProperties === "function" ? formatMineflayerBlock(actual) : `minecraft:${actual.name}` });
      }
    }
    return mask;
  }

  async step(bot: Bot, active: () => boolean, executor?: Queue) {
    const p = bot.entity.position;
    if (!active() || bot.game.gameMode !== "survival" ||
        !within(this.bounds, [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)])) return "paused";
    const started = Date.now();
    const initialLease = this.db.acquireExecutorLease(this.owner, started, leaseTtl);
    if (!initialLease) return "busy";
    let lease = initialLease;
    let physical = false;
    const valid = () => {
      const now = Date.now();
      if (!active() || now >= started + maxPhysicalTurn || now >= lease.expiresAtMs) return false;
      if (lease.expiresAtMs - now <= 10_000 && lease.expiresAtMs < started + maxPhysicalTurn) {
        const renewed = this.db.renewExecutorLease(lease, now, Math.min(leaseTtl, started + maxPhysicalTurn - now));
        if (!renewed) return false;
        lease = renewed;
        console.info(physical ? "Architect physical lease renewed" : "Architect planning lease renewed");
        return true;
      }
      return this.db.isExecutorLeaseValid(lease, now);
    };
    try {
      const work = this.db.settlementWork(this.key);
      const details = this.db.getArchitectMeta(this.key+"details");
      physical = Boolean(work || details);
      this.studioTick(bot);
      if (this.publish && Date.now()-this.lastPublication > 60_000) {
        this.lastPublication = Date.now();
        await this.publish(JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(),
          state: work ? "building" : "planning", project: this.state.era() ?? "survey",
          chronicle: this.state.history() })).catch(() => console.warn("Architect public status unavailable"));
      }
      const mapped = await this.publishAtlas();
      if (mapped) return mapped;
      if (this.frontier && (!await actionAllowed(this.reader,this.bounds,coords(p),"frontier") || !valid())) return "paused";
      const permit = (point: Position) => actionAllowed(this.reader, this.bounds, point);
      const walker = new SurvivalActions(bot,this.bounds,permit,valid);
      if (work) {
        const job = PhysicalProjectSchema.parse(JSON.parse(work));
        if (job.mode !== this.mode || !job.blocks.every(b => within(this.bounds,b.position))) return "paused";
        const batchKey = this.key + "bridgePending";
        const pending = this.db.getArchitectMeta(batchKey);
        if (pending) {
          const batch: { project: string; positions: string[]; deadline: number; before?: string[] } = JSON.parse(pending);
          const index = new Map(job.blocks.map(b => [String(b.position),b]));
          if (batch.project !== job.id || !batch.positions.length || new Set(batch.positions).size !== batch.positions.length ||
              batch.positions.some(key => !index.has(key))) {
            this.db.setArchitectMeta(batchKey, "");
            return "bridge-review";
          }
          if (Date.now() < batch.deadline) return "bridge-review";
          const before = batch.positions.map((key,i) => batch.before?.[i]);
          const ordered = batch.positions.map(key => index.get(key)!);
          // An unloaded or unavailable readback counts as unknown, so the batch expires instead of looping.
          const outcome = await inspectBatch(this.reader, this.bounds.world, ordered, batch.deadline, before,
            job.purpose === "demolition" || airborne.has(job.purpose))
            .catch((error: unknown) => {
              const code = error instanceof SnapshotUnavailable ? error.code : "other";
              console.warn(`Architect bridge readback error (${code})`);
              const [x,y,z] = ordered[0].position;
              console.warn(`Architect bridge readback distance ${Math.hypot(x-p.x,y-p.y,z-p.z) <= 48 ? "near" : "far"}`);
              // Server-sent client chunks are the fallback evidence when Paper cannot read the volume back.
              const seen = ordered.every(({position: [x,y,z], state}) =>
                bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z))?.name === baseBlock(state));
              return seen ? "confirmed" as const : "unknown" as const;
            });
          if (!valid()) return "bridge-review";
          if (outcome === "unknown") {
            // Never let an unverifiable batch block the queue; the site readback catches any leftovers.
            if (Date.now() < batch.deadline + 60_000) return "bridge-review";
            console.warn("Architect bridge readback expired");
          }
          this.db.setArchitectMeta(batchKey, "");
          if (outcome === "confirmed" || typeof outcome === "object") {
            if (outcome === "confirmed") this.db.setArchitectMeta(this.key + "supplied", job.id);
            this.db.setArchitectMeta(this.key + "bridgeCursor", "0");
            console.info(`Architect bridge confirmed ${outcome === "confirmed" ? ordered.length : outcome.confirmed}`);
            return outcome === "confirmed" ? "bridge-confirmed" : "bridge-reconciled";
          }
          if (outcome === "unchanged") console.warn("Architect bridge readback unchanged");
        } else if (job.landmark && !executor) {
          if (job.purpose === REPLANT && !this.partialGarden(job.i-1,job.j-1,job.landmark.id)) {
            this.db.transaction(() => {
              this.db.setSettlementWork(this.key);
              this.db.setArchitectMeta(this.key+"landmark","");
              this.director.note("renewal","Replanting cancelled: garden parcel changed.");
            });
            return "garden-replant-stale";
          }
          if (job.purpose === "demolition") {
            const demolition: LandmarkState = JSON.parse(this.db.getArchitectMeta(this.key+"landmark") || "null");
            if (demolition?.kind !== "demolish" || demolition.id !== job.landmark.id) throw new Error("Missing demolition state");
            // Jobs from before the mask registry had a heuristic footprint; never resume those writes.
            if (!demolition.removing) return this.finishDemolition(demolition,0,1);
          }
          const outcome = this.landmarkProgress(bot, job);
          if (outcome) return outcome;
        }
        const condition = this.conditionalMask(job);
        const marine = Boolean(job.landmark && maritime.has(job.purpose));
        const parked = new Set<string>();
        if (!pending && this.bridgeBuild && !executor && this.reader.applyProjectBatch && valid()) {
          const cursor = this.key + "bridgeCursor";
          const deniedKey = this.key + "bridgeDenied";
          const saved: { project?: string; retry?: Record<string, number> } =
            JSON.parse(this.db.getArchitectMeta(deniedKey) || "{}");
          const denied = Object.entries(saved.project === job.id ? saved.retry ?? {} : {})
            .filter(([, at]) => at > Date.now());
          for (const [key] of denied) parked.add(key);
          const blocks = nearbyBatch(bot, job.blocks, this.advance("bridgeCursor"), p, this.reach(),
            Date.now() < this.singleUntil ? 1 : job.landmark ? job.schematic.startsWith("giga-") ? 1024 : 512 : 96, parked, condition, marine);
          if (blocks.length) {
            const before = blocks.map(({position: [x,y,z]}) => bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z))?.name)
              .map(name => name === undefined ? undefined : "minecraft:" + name);
            const request = projectBatchRequest(this.bounds.world, job.id, blocks, condition ? before : undefined);
            const batch = { project: job.id, positions: blocks.map(b => String(b.position)), before };
            this.db.setArchitectMeta(batchKey, JSON.stringify({ ...batch, deadline: Date.parse(request.deadline) }));
            await this.gesture(bot, blocks.map(b => b.position));
            if (!valid()) return "paused";
            const result = await this.reader.applyProjectBatch(request);
            if (!valid()) return "paused";
            if (result.status === "completed" || result.worldState === "partial") {
              // Paper has stopped mutating. Only an unknown or lost reply needs the original deadline.
              this.db.setArchitectMeta(batchKey, JSON.stringify({ ...batch, deadline: Date.now() }));
              if (result.status === "completed") return "bridge-written";
            }
            console.warn(`Architect build ${result.worldState === "unchanged" ? "deferred" : "partial"} (${result.error.code})`);
            // An older bridge without build.reach rejects distant targets; fall back to arm's length.
            if (result.error.code === "BOUNDS" && this.reach() > 5) this.narrowUntil = Date.now() + 10 * 60_000;
            if (result.error.code === "DENIED" || result.error.code === "CONFLICT") {
              console.warn(`Architect build denied ${result.error.message.toLowerCase().replace(/[^a-z]+/g, "-")
                .replace(/^-+|-+$/g, "").slice(0, 48)}`);
              // Paper checks support in request order, but counts skips for the entire slice up front.
              // With zero skips the first failed placement is known. The count is never proof of success.
              const unsupported = result.error.code === "DENIED" && result.error.message === "Unsupported placement" &&
                result.skippedBlocks === 0 && result.worldState !== "unknown" &&
                (result.worldState === "partial" ? result.appliedBlocks > 0 : result.appliedBlocks === 0);
              const isolated = unsupported ? blocks[result.appliedBlocks]
                : blocks.length === 1 && result.worldState === "unchanged" ? blocks[0] : undefined;
              if (isolated && denied.length < 4096) {
                this.db.setArchitectMeta(deniedKey, JSON.stringify({ project: job.id,
                  retry: Object.fromEntries([...denied, [String(isolated.position), Date.now() + 3 * 60_000]]) }));
                console.info(`Architect bridge isolated ${baseBlock(isolated.state)}`);
                if (result.worldState === "unchanged") {
                  this.db.setArchitectMeta(batchKey, "");
                  return "bridge-isolated";
                }
              } else if (blocks.length > 1) this.singleUntil = Date.now() + 45_000;
            }
            if (result.worldState !== "unchanged") return "bridge-review";
            this.db.setArchitectMeta(batchKey, "");
            if (result.error.code === "PAUSED") return "paused";
          } else if (this.db.getArchitectMeta(cursor) !== "0") this.db.setArchitectMeta(cursor, "0");
        }
        const distance = (a: Position, b: Position) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
        const stances = (range = 48) => job.roads.flatMap(road => {
          const point = walker.roadStance(road);
          return point ? [point] : [];
        })
          .filter(point => distance(point, coords(bot.entity.position)) <= range);
        const approach = async (point: Position, returning = false, nearby = false) => {
          try {
            if (nearby) await walker.travelToward(point);
            else await walker.travel(point);
            return true;
          } catch (error) {
            if (!(error instanceof Unreachable || error instanceof ClaimUnavailable) && valid()) throw error;
            if (returning && valid()) console.warn(`Architect job return failure ${error instanceof ClaimUnavailable ? "claim" : "path"}`);
            return false;
          }
        };
        const here = coords(bot.entity.position);
        if (this.bridgeBuild && !executor && this.reader.applyProjectBatch && !pending &&
            this.db.getArchitectMeta(this.key + "bridgeCursor") === "0") {
          // A submerged pier has no stance at its own elevation. Keep its banks up to Paper's relocation range.
          const positions = [...stances(192), ...walker.approachStances(job.origin)];
          const closest = job.blocks.filter(b => !parked.has(String(b.position)) && writableTarget(bot,b,condition,marine))
            .sort((a,b) => distance(a.position, here) - distance(b.position, here)).slice(0, 12);
          for (const { position: [x,y,z] } of closest) {
            for (const [dx,dz] of [[2,0],[-2,0],[0,2],[0,-2],[3,3],[-3,3],[3,-3],[-3,-3]]) {
              const stance = [0,-1,1,-2,2,-3,3].map(dy => [x+dx,y+dy,z+dz] as Position)
                .map(point => walker.roadStance(point)).find(point => point !== undefined);
              if (stance && !positions.some(point => String(point) === String(stance))) positions.push(stance);
            }
          }
          const candidates = positions
            .filter(point => distance(point, here) >= 2)
            .map(point => ({ point, count: nearbyBatch(bot, job.blocks, 0,
              p.offset(point[0] + .5 - p.x, point[1] - p.y, point[2] + .5 - p.z), this.reach(),16,parked,condition,marine).length }))
            .filter(candidate => candidate.count > 0)
            .sort((a,b) => b.count - a.count || distance(a.point, here) - distance(b.point, here));
          if (candidates.length) {
            const attempt = this.advance("bridgeTravel");
            if (attempt % 2 === 0) {
              const point = candidates[Math.floor(attempt / 2) % candidates.length].point;
              const arrived = await approach(point) || (distance(point, here) > 8 && await approach(point, false, true));
              if (arrived) return "bridge-approach-arrived";
              console.info("Architect step bridge-approach-unavailable");
              if (valid() && await this.relocate(bot, point)) return "bridge-relocated";
            }
          } else if (distance(here, job.origin) > 12 && this.advance("bridgeTravel") % 2 === 0 &&
              await approach(job.origin, false, true)) {
            return "bridge-approach-arrived";
          }
        }
        const trailKey = this.key + "returnTrail";
        if (!executor && job.blocks.some(({ position: [x,y,z] }) =>
          !bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z)))) {
          // A resource turn can move the client beyond the job's loaded chunks.
          const candidates = [...stances().sort((a,b) => distance(a, job.origin) - distance(b, job.origin)).slice(0,3),
            ...walker.approachStances(job.origin)];
          const attempt = this.advance("return");
          const trail: Position[] = JSON.parse(this.db.getArchitectMeta(trailKey) ?? "[]");
          const detours = attempt % 3 === 2 ? walker.detourStances(job.origin)
            .filter(point => !trail.some(previous => distance(point,previous) < 2)) : [];
          const detour = detours.length ? detours[Math.floor(attempt / 3) % detours.length] : undefined;
          const arrived = detour ? await approach(detour, true) : !candidates.length || attempt % 3 !== 0
            ? await approach(job.origin, true, true)
            : await approach(candidates[Math.floor(attempt / 3) % candidates.length], true);
          if (arrived && detour) {
            this.db.setArchitectMeta(trailKey, JSON.stringify([...trail, here, detour].slice(-24)));
            console.info("Architect job return detour");
          }
          console.info(`Architect job return ${arrived ? "arrived" : "unavailable"}`);
          return arrived ? "pending" : "not-loaded";
        }
        if (!executor && this.db.getArchitectMeta(trailKey) !== "[]") this.db.setArchitectMeta(trailKey, "[]");
        if (!executor && job.purpose === "starter_depot" && distance(here, job.origin) > 8) {
          const previous = Number(this.db.getArchitectMeta(this.key + "approach") ?? 0);
          if (previous < 3) {
            const candidates = stances().sort((a,b) => distance(a, job.origin) - distance(b, job.origin) ||
              distance(a, here) - distance(b, here));
            const point = candidates[previous * 3];
            if (point) {
              this.advance("approach");
              const arrived = await approach(point);
              console.info(`Architect depot approach ${arrived ? "arrived" : "unavailable"}`);
              return arrived ? "pending" : "blocked";
            }
          }
        }
        // Landmarks are only ever placed through the guarded bridge, never gathered by hand.
        if (job.landmark) return await this.inspectWalk(bot, job, walker) ? "landmark-inspecting" : "landmark-building";
        const action = async (point: Position, material: string, lines?: string[]) => {
          if (!valid()) return false;
          if (distance(point, coords(bot.entity.position)) > 5) {
            const near = stances().find(p => distance(p, point) < 5 && String(p) !== String(point));
            if (!near || !await approach(near)) return false;
          }
          return valid() && actionAllowed(this.reader,this.bounds,point,lines ? "inscribe" : "assist",
            lines ? { material, lines } : { material });
        };
        const queue = executor ?? new SurvivalQueue(bot, this.db, this.bounds,
          permit, valid, action);
        const attempts = this.advance("turns");
        if (attempts > 48 * job.blocks.length + 200) {
          this.finish(job,false,0,queue.stock,false);
          return "partial";
        }
        const placed = job.blocks.filter(({ position: [x,y,z], state }) =>
          bot.blockAt?.(bot.entity.position.offset(x-bot.entity.position.x,y-bot.entity.position.y,z-bot.entity.position.z))
            ?.name === baseBlock(state)).length;
        const result = !executor && this.bridgeBuild && placed === job.blocks.length ? "completed" : await queue.tick(job);
        if (placed !== this.placed) {
          this.placed = placed;
          console.info(`Architect progress ${placed}/${job.blocks.length} ${job.purpose.replace(/[^a-z_]/g, "_")}`);
        }
        if (result !== "completed") return result;
        if (!valid()) return "paused";
        const site = await this.survey(job.i, job.j, true);
        const { success, retry } = inspectBuilt(job,site.land);
        if (!valid()) return "paused";
        if (retry) {
          this.db.transaction(() => {
            this.db.setSettlementWork(this.key);
            this.store(retry);
          });
          return "repair";
        }
        const [x,y,z] = job.origin;
        const expected = new Map(job.blocks.map(b => [String(b.position), b.state]));
        const design = job.route ? job.blocks : readRecipe(this.directory, job.schematic).blocks.map(({ position: [dx,dy,dz], ...block }) => ({
          position: [dx,dy,dz] as [number,number,number],
          state: expected.get(String([x+dx,y+dy,z+dz])) ?? block.state
        }));
        const score = visionScore(design, ([dx,dy,dz]) => job.route ? site.land.materialAt(dx,dy,dz) :
          site.land.materialAt(x+dx,y+dy,z+dz));
        const connected = job.roads.every(point => site.land.materialAt(...point) ===
          job.blocks.find(b => b.position.join() === point.join())?.state);
        if (!valid()) return "paused";
        if (success && !job.route && this.bridgeBuild) {
          const visible = design.filter(({position: [a,b,c], state}) => site.land.materialAt(x+a,y+b,z+c) === state);
          if (visible.length) this.db.setArchitectMeta(designViewKey(this.key,job.schematic), JSON.stringify(elevations(visible)));
        }
        this.db.transaction(() => {
          this.director.built({ id:job.id,kind:job.purpose,region:job.town || this.bounds.world,i:job.i,j:job.j,baseY:job.origin[1],
            complete:success,expected:job.blocks.length,mask:job.blocks.filter(b => site.land.materialAt(...b.position) === b.state) });
          this.finish(job, success, score, queue.stock, connected);
        });
        return success ? "built" : "partial";
      }
      if (details && this.bridgeBuild && this.reader.applySiteDetails) {
        const pending = LivingBuildRequestSchema.parse(JSON.parse(details));
        if (pending.world !== this.bounds.world || !pending.details.every(d => within(this.bounds,d.position))) {
          throw new Error("Invalid finishing site");
        }
        const attempt = this.advance("detailAttempts");
        if (attempt >= 3) {
          this.director.note("critique",`Unconfirmed site details after restart: ${pending.details.length}.`);
          this.db.setArchitectMeta(this.key+"details","");
          return "details-incomplete";
        }
        const result = await this.reader.applySiteDetails({ ...pending,requestId:crypto.randomUUID(),
          deadline:new Date(Date.now()+15_000).toISOString() });
        if (!valid()) return "paused";
        const finished = result.appliedBlocks + result.skippedBlocks;
        if (result.status === "completed" && finished === pending.details.length) {
          this.director.note("build",`Site finishing confirmed: ${pending.details.map(d => d.kind).join(", ")}.`);
          this.db.setArchitectMeta(this.key+"details","");
          return "details-built";
        }
        if (result.status !== "error" || finished >= pending.details.length) throw new Error("Invalid finishing receipt");
        const conflict = result.error.code === "CONFLICT" || result.error.code === "DENIED";
        const rest = pending.details.slice(finished+Number(conflict));
        this.director.note("critique",`Site finishing ${result.error.code} after ${finished} details; ${rest.length} pending.`);
        this.db.transaction(() => {
          if (rest.length < pending.details.length) this.db.setArchitectMeta(this.key+"detailAttempts","0");
          this.db.setArchitectMeta(this.key+"details",rest.length ? JSON.stringify({ ...pending,details:rest }) : "");
        });
        return "details-incomplete";
      }
      const sign = this.db.getArchitectMeta(this.key+"sign");
      if (sign && this.frontier) {
        const { target, feet, lines } = JSON.parse(sign);
        if (this.advance("signTries") >= 3) this.db.setArchitectMeta(this.key+"sign","");
        else {
          try { await walker.travel(feet); }
          catch (error) {
            if (!(error instanceof Unreachable)) throw error;
            if (valid() && await this.relocate(bot, feet)) return "bridge-relocated";
            return "deferred";
          }
          if (valid() && await actionAllowed(this.reader,this.bounds,target,"inscribe",{material:"minecraft:oak_sign",lines}))
            this.db.setArchitectMeta(this.key+"sign","");
          return "sign";
        }
      }
      if (this.giga && this.bridgeBuild && this.giga.active() && this.state.charter()) {
        // An active gigabuild runs on the short work cadence, outside the slow town-planning interval.
        const outcome = await this.gigaStep(bot, valid, walker, 0);
        if (outcome) return outcome;
      }
      if (Date.now() < this.nextSurvey) return "idle";
      this.nextSurvey = Date.now() + this.interval;
      const charter = this.state.charter();
      if (!charter) {
        if (!this.planner.ready()) return "deferred";
        const attempt = this.advance("founding");
        const survey = await this.foundingSurvey(bot, attempt);
        if (this.mode === "AUTONOMOUS_SURVIVAL" && !survey.woods.length) return "surveying";
        const founded = await inventCharter(survey, this.model, this.planner.call, this.mode === "AUTONOMOUS_SURVIVAL");
        if (!valid()) return "paused";
        this.db.transaction(() => {
          this.state.found(founded);
          this.state.remember(`${signLines(founded.name,"","",0)[0]}: Die ersten Wege folgen dem Tal.`);
          this.db.setArchitectMeta(this.key + "site", JSON.stringify(survey));
        });
        return "founded";
      }

      const plan = this.townPlan();
      if (plan) this.director.region(plan,charter,this.state.era() ?? "PIONEER_CAMP");
      const free = this.planner.freeReady?.() ?? this.planner.ready();
      const pendingReview = this.db.getArchitectMeta(this.key + "landmarkReview");
      const works = Number(this.db.getArchitectMeta(this.key+"townWorks") ?? 0);
      const rebuild = this.redevelopment(plan);
      const inTown = this.bridgeBuild;
      const after = Number(this.db.getArchitectMeta(this.key+"redevelopAfter") ?? 0);
      const weak = inTown && plan && !rebuild && Date.now() >= after && this.director.renewal(
        this.db.world.weak(this.key,this.director.threshold,Date.now()-86_400_000,this.db.getArchitectMeta(this.key+"region"))
          .filter(c => {
            const current = this.db.getArchitectCell(c.i,c.j);
            return current && !INFRASTRUCTURE.has(current.kind) && matchesLabel(current.label,c.kind,c.id) &&
              this.loaded(bot,c.i,c.j) && Math.max(Math.abs(c.i-plan.plaza[0]),Math.abs(c.j-plan.plaza[1])) <= plan.radius &&
              plan.streets.some(s => s.kind !== "park" && Math.abs(s.i-c.i)+Math.abs(s.j-c.j) === 1);
          }));
      const due = this.bridgeBuild ? this.db.world.dueNearby(this.key,Date.now(),PIPELINE,
        Math.round(p.x/CELL_SIZE),Math.round(p.z/CELL_SIZE)) : [];
      const audit = due.find(c => c.disposition === "partial" && this.loaded(bot,c.i,c.j)) ??
        due.find(c => this.loaded(bot,c.i,c.j));
      if (inTown && plan && !rebuild && !weak && !audit) this.auditLegacy(bot,plan);
      const target = free && this.bridgeBuild && this.planner.critiqueReady?.() && this.planner.critique ? this.state.reviewTarget() : undefined;
      const grand = this.bridgeBuild && this.landmarkDue();
      const scout = inTown && plan && works > 0 && Date.now() >= Number(this.db.getArchitectMeta(this.key+"scoutAfter") ?? 0);
      const gigaWant = this.giga && this.bridgeBuild ? this.giga.want({ works, now: Date.now(), stamping: Boolean(this.frontier && this.reader.applyStamp) }) : undefined;
      const decision = this.director.decide({ infrastructure:inTown && (!plan || plan.streets.some(s => !this.db.getArchitectCell(s.i,s.j))),
        available:free,grand,weak:Boolean(weak),rebuild,survey:Boolean(scout),works,
        giga:Boolean(gigaWant?.ready),gigaActive:Boolean(gigaWant?.active),
        review:Boolean(audit || free && pendingReview && this.planner.review || target),
        lore:Boolean(plan && inTown && !currentChapter(this.arcProgress()) && this.planner.ready()) });
      if (decision.goal === "gigabuild" && this.giga) {
        const outcome = await this.gigaStep(bot, valid, walker, works);
        if (outcome) return outcome;
      }
      if (decision.goal === "renewal" && weak) return this.planDemolition(bot,weak.i,weak.j,charter);
      if (decision.goal === "critique" && audit) {
        const mask = this.db.world.mask(this.key,audit.id);
        if (inspectLandmark(bot,mask).unknown === 0) {
          if (audit.kind === "garden" && audit.disposition === "partial") {
            const outcome = this.restoreGarden(bot,audit,mask,charter.name);
            if (outcome) return outcome;
          }
          const visible = this.observed(bot,mask);
          const reviewed = assessBuild(audit.kind,visible,mask.length,mask);
          const score = audit.disposition === "partial" ? Math.min(4,reviewed.score) : reviewed.score;
          this.db.world.review(this.key,audit.id,score,Date.now(),PIPELINE,"cpu");
          this.director.note("critique",`Revisited ${audit.kind}: ${visible.length}/${mask.length}, score ${score}.`);
          return "world-audited";
        }
      }
      if (decision.goal === "survey" && plan) {
        this.db.setArchitectMeta(this.key+"scoutAfter",String(Date.now()+15*60_000));
        const known = new Set(this.db.world.vicinity(this.key,...plan.plaza,plan.radius).map(c => cellKey(c.i,c.j)));
        const next = townPlots(plan,this.townCells()).find(c => !known.has(cellKey(c.i,c.j)) && this.loaded(bot,c.i,c.j)
          && this.inBounds(c.i,c.j));
        if (next) {
          const { spatial:s } = await this.survey(next.i,next.j);
          this.director.note("survey",`${s.waterColumns} wet columns, ${s.caverns.length} caverns, ${s.cliffColumns} cliffs, ${s.roadAxes.length} roads.`);
          return "world-surveyed";
        }
      }
      if (decision.goal === "lore" && plan) {
        const arc = await this.storyArc(bot,plan,charter,valid);
        return arc === "paused" ? "paused" : "world-lore";
      }
      if (decision.goal === "critique" && free && pendingReview && this.planner.review) {
        const reviewed = await this.reviewLandmark(bot, JSON.parse(pendingReview) as LandmarkState).catch(() => {
          console.warn("Architect landmark review unavailable");
          return undefined;
        });
        if (!valid()) return "paused";
        if (reviewed) return reviewed;
      }
      if (decision.goal === "seed-build" && grand && !rebuild) {
        const outcome = await this.planLandmark(bot, charter, valid);
        if (outcome) return outcome;
      }
      // Keep learning: one grounded web lesson on a rotating topic whenever the free research slot opens.
      if (this.planner.researchReady?.() && this.planner.research) {
        const learned = await learnPractices(this.db, this.key, request => this.planner.research!(request)).catch(() => undefined);
        if (!valid()) return "paused";
        if (learned?.status === "learned") console.info(`Architect learned ${learned.topic} ${learned.added}`);
      }
      if (decision.goal === "critique" && this.planner.critique) {
        if (target) {
          const { id, ...metrics } = target;
          const view = this.db.getArchitectMeta(designViewKey(this.key,id));
          let projection;
          try {
            projection = view ? JSON.parse(view) : elevations(readRecipe(this.directory,id).blocks);
          } catch {
            console.warn("Architect rejected damaged catalogue file");
            this.state.deprecate(id);
            return "skipped";
          }
          try {
            const verdict = await this.planner.critique(JSON.stringify({
              ...metrics, form: charter.form, recent: this.state.designAdvice(),
              source: view ? "confirmed design blocks" : "catalogue",
              elevations: projection
            }));
            if (!valid()) return "paused";
            if (verdict !== undefined) {
              this.state.review(id, verdict);
              const score = this.state.scores([id]).get(id)?.score;
              if (score) this.director.review(id.replace(/^(expert|design)-/,""),score,`Street review: ${metrics.variant}`);
              return "reviewed";
            }
          } catch {
            console.warn("Architect step critique-unavailable");
            if (!valid()) return "paused";
          }
        }
      }
      if (inTown) {
        const outcome = await this.townStep(bot, charter, valid, walker,decision.goal);
        if (outcome) return outcome;
      }
      const candidates = this.candidates(Math.round(p.x/CELL_SIZE), Math.round(p.z/CELL_SIZE));
      if (!candidates.length) return "idle";
      const [i,j] = candidates[this.advance("cursor") % candidates.length];
      const {land,survey} = await this.survey(i,j);
      for (let x=0;x<CELL_SIZE;x++) for (let z=0;z<CELL_SIZE;z++) {
        const column = land.column(x,z);
        const reason = !column.claimAllowed ? "claim" : column.artificial ? "artificial" :
          reserved(this.db, land.originX+x, land.originZ+z) ? "reserved" : undefined;
        if (reason) {
          console.info(`Architect skipped cell (${reason})`);
          return "skipped";
        }
      }
      const choice = this.state.select(land.originX,land.originZ,survey,this.mode);
      const advice = this.state.designAdvice();
      if (this.bridgeBuild && choice.purpose === "workshop" && advice[0]?.purpose === "workshop" &&
          this.db.listArchitectCells().some(c => c.state === "built" && c.kind === "workshop")) {
        choice.purpose = "residence";
        delete choice.reuse;
      }
      const grown = this.frontier && choice.era === "MATURE_CITY";
      const distance = Number(this.db.getArchitectMeta(this.key+"distance") ?? 0);
      const district = Number(this.db.getArchitectMeta(this.key+"town") ?? 0);
      const town = district ? `${district} Neu-${charter.name.slice(0,48)}` : charter.name;
      if (grown && (distance < 4 || survey.waterPercent > 45)) {
        const link = frontierRoad(land,i,j,charter.eraPalettes[choice.era].road,town,this.mode,
          this.db.getArchitectCell(i+1,j)?.state === "built",this.db.getArchitectCell(i,j+1)?.state === "built");
        if (!link || !valid()) return "skipped";
        this.db.transaction(() => this.store(link));
        return "queued";
      }
      if (grown) {
        choice.purpose = survey.waterPercent > 5 ? "harbor" : "outpost";
        choice.district = `${district+1} Neu-${charter.name}: ${survey.biomes[0].name.slice(10)}`.slice(0,128);
        delete choice.reuse;
      }
      // Harbours and outposts keep their waterfront templates; every settlement house is an expert design.
      if (this.bridgeBuild && !grown) {
        return this.planHouse(bot, charter, valid, choice, i, j, land.originX, land.originZ, survey,
          charter.name);
      }
      const blueprint = await this.blueprint(choice);
      if (!blueprint) return "deferred";
      const job = siteProject(land, blueprint, choice, charter, this.mode,i,j,
        reason => console.info(`Architect skipped cell (${reason})`),
        this.bridgeBuild ? advice[0]?.setting ?? "lanterns" : undefined);
      if (!job || !valid()) return "skipped";
      this.db.transaction(() => {
        this.state.start(choice, blueprint.id, blueprint.variant, land.originX,land.originZ);
        this.store({...job, town: grown ? `${district+1} Neu-${charter.name.slice(0,48)}` : charter.name});
        this.db.setArchitectMeta(this.key+"candidate","");
      });
      return "queued";
    } catch (error) {
      if (error instanceof SnapshotUnavailable) {
        console.warn(`Architect snapshot unavailable (${error.code})`);
        if (error.reason) console.warn(`Architect claim check (${error.reason})`);
        const work = error.code === "UNLOADED" ? this.db.settlementWork(this.key) : undefined;
        if (work) {
          const [x,y,z] = PhysicalProjectSchema.parse(JSON.parse(work)).roads[0];
          if (await this.relocate(bot, [x,y+1,z])) return "bridge-relocated";
        }
        // Standing beside its own signs or a marker makes the bot's own spot unauthorised; step aside.
        if (error.code === "CLAIMS_UNKNOWN" && error.reason === "point-not-authorized" && await this.stepAside(bot))
          return "bridge-stepped-aside";
        return "bridge-unavailable";
      }
      throw error;
    } finally {
      this.db.releaseExecutorLease(lease, Date.now());
    }
  }

  /**
   * Expert house: free-tier model picks bounded parameters (deterministic expert fallback), the generator
   * makes every block, and the phased bridge pipeline levels the plot and builds it.
   */
  private async planHouse(bot: Bot, charter: ArchitecturalCharter, valid: () => boolean, choice: Selection,
    i: number, j: number, ox: number, oz: number, survey: SiteSurvey, town: string, facing?: 0 | 90 | 180 | 270,
    tolerateSigns = false, chapter?: { name: string; story: string; key?: string }): Promise<string> {
    const cells = this.db.listArchitectCells();
    const rotation = facing ?? rotationToward(i, j, cells, 1);
    const designed = this.takeStudio("plot", chapter?.key);
    if (designed) return this.planDesign(bot, valid, choice, i, j, ox, oz, town, rotation, tolerateSigns, designed, chapter);
    const seed = Math.floor(Math.random() * 2_147_483_647);
    const climate = survey.biomes.slice(0, 2).map(b => b.name).join(", ");
    let recipe: HouseRecipe | undefined;
    const ranked = this.rankedGenomes();
    if (this.planner.ready()) {
      const neighbours = cells.filter(c => c.state === "built" && Math.abs(c.i - i) + Math.abs(c.j - j) <= 2)
        .map(c => c.label).slice(0, 6);
      try {
        recipe = await synthesizeHouse({ settlement: charter.name, climate, identity: charter.identity,
          purpose: choice.purpose, era: choice.era, district: choice.district,
          lessons: this.state.designAdvice().map(a => ({ variant: a.variant, purpose: a.purpose, score: a.score,
            improve: a.improve })), neighbours,
          exemplars: [...ranked.slice(0, 3), ...ranked.slice(3).slice(-2)].map(({ recipe: { seed: _s, name: _n, schemaVersion: _v, ...traits }, score }) =>
            ({ recipe: traits, score })),
          practices: this.practices(["house-facades", "roofs", "palettes", "interiors"]),
          ...(chapter ? { story: chapter.story } : {}) }, this.model, request => this.planner.call(request));
        recipe = { ...recipe, seed };
        console.info("Architect house designed by model");
      } catch {
        console.warn("Architect house design fallback");
      }
      if (!valid()) return "paused";
    }
    if (!recipe && ranked.length >= 2 && Math.random() < 0.75) {
      // Tournament over the three best-rated houses, then a small mutation: learning without a model call.
      const parent = ranked[Math.floor(Math.random() * Math.min(3, ranked.length))];
      recipe = mutateHouse(parent.recipe, seed, choice.purpose, `${parent.recipe.name.slice(0, 30)} II`);
      console.info(`Architect house evolved from score ${parent.score}`);
    }
    recipe ??= fallbackHouse(seed, choice.purpose, climate, `${charter.name.slice(0, 24)} Haus`);
    if (chapter) recipe = { ...recipe, name: chapter.name.slice(0, 40) };
    const plan = generateHouse(recipe, rotation, choice.purpose);
    const offset = Math.floor((CELL_SIZE - HOUSE_PLOT) / 2);
    const parcel = surveyParcel(bot, plan, ox + offset, oz + offset, tolerateSigns, this.apron([[i, j]]));
    if (typeof parcel === "string") {
      console.info(`Architect skipped cell (${parcel})`);
      if (parcel !== "unloaded") this.db.putArchitectCell({ i, j, kind: "skipped", label: parcel, jobId: null,
        attempts: 1, updatedAt: Date.now(), state: "skipped" });
      return "skipped";
    }
    const origin: Position = [ox + offset, parcel.y, oz + offset];
    const site = encodeSite(parcel.blocks, origin);
    const state = houseState(plan.recipe, choice.purpose, rotation, i, j, origin, site.length);
    const job = landmarkJob(state, this.mode, town, decodeSite(site[0] ?? "", origin));
    this.db.transaction(() => {
      this.state.start(choice, `expert-${state.id}`, plan.variant, ox, oz);
      this.db.setArchitectMeta(this.key + "landmark", JSON.stringify(state));
      site.forEach((chunk, n) => this.db.setArchitectMeta(`${this.key}landmarkSite${n}`, chunk));
      this.store(job);
      this.db.setArchitectMeta(this.key + "candidate", "");
      this.db.setArchitectMeta(this.key + "arcHouse", chapter ? cellKey(i, j) : "");
    });
    console.info(`Architect house queued ${plan.blocks.length + parcel.blocks.length} blocks`);
    this.say(bot, `Neues Projekt: ${state.name} (${plan.recipe.style === "timber" ? "Fachwerk" : plan.recipe.style === "stone" ? "Stein" : "Backstein"}, ${plan.recipe.floors} Etage${plan.recipe.floors > 1 ? "n" : ""}). Zuerst forme ich das Gelände.`);
    return "house-queued";
  }

  /** Face the batch and swing the arm, so watchers see the bot build rather than blocks appearing from nowhere. */
  private async gesture(bot: Bot, targets: Position[]) {
    if (!targets.length || typeof bot.lookAt !== "function") return;
    const c = targets.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]).map(v => v / targets.length);
    const feet = bot.entity.position;
    try {
      await bot.lookAt(feet.offset(c[0] + .5 - feet.x, c[1] + .5 - feet.y, c[2] + .5 - feet.z), false);
      bot.swingArm?.("right");
    } catch { /* Cosmetic only. */ }
  }

  /**
   * While a phase waits on stubborn blocks, walk to a vantage point near what is still missing and look it over:
   * that brings the blocks into reach for the next batch and shows the bot inspecting its work.
   */
  private async inspectWalk(bot: Bot, job: PhysicalProject, walker: SurvivalActions) {
    const key = this.key + "inspectAt";
    if (Number(this.db.getArchitectMeta(key) ?? 0) > Date.now()) return false;
    this.db.setArchitectMeta(key, String(Date.now() + 45_000));
    const missing = inspectLandmark(bot, job.blocks).missing;
    const focus = missing[Math.floor(Math.random() * missing.length)]?.position ?? job.origin;
    const spots = [[3, 0], [-3, 0], [0, 3], [0, -3], [4, 4], [-4, 4], [4, -4], [-4, -4]]
      .flatMap(([dx, dz]) => {
        const stance = [0, -1, 1, -2, 2].map(dy => [focus[0] + dx, focus[1] + dy, focus[2] + dz] as Position)
          .map(point => walker.roadStance(point)).find(point => point !== undefined);
        return stance ? [stance] : [];
      });
    const spot = spots[Math.floor(Math.random() * spots.length)];
    try {
      if (spot) await walker.travelToward(spot);
      await this.gesture(bot, [focus]);
      return true;
    } catch {
      return false;
    }
  }

  /** A phase with only a few stubborn blocks left moves on quickly; a final rescan and repair follow anyway. */
  private stallLimit(missing: number, total: number, giga = false) {
    // Gigabuild packages hold dozens of phases; a few stubborn blocks must not cost minutes each.
    if (giga) return missing <= Math.max(6, total * 0.03) ? 40_000 : 4 * 60_000;
    return missing <= Math.max(4, total * 0.03) ? 3 * 60_000 : 10 * 60_000;
  }

  /** Organic slope around a plot that never touches streets, other buildings or reserved groves and quarries. */
  private apron(own: [number, number][]): Apron {
    const mine = new Set(own.map(([i, j]) => `${i},${j}`));
    const used = new Set(this.db.listArchitectCells().filter(c => c.state !== "skipped").map(c => `${c.i},${c.j}`));
    const cell = (v: number) => Math.floor((v + CELL_SIZE / 2) / CELL_SIZE);
    return { width: 4, keep: (x, z) => {
      const id = `${cell(x)},${cell(z)}`;
      return !mine.has(id) && used.has(id) || reserved(this.db, x, z);
    } };
  }

  private genomes(): { id: string; purpose: string; recipe: HouseRecipe }[] {
    try { return JSON.parse(this.db.getArchitectMeta(this.key + "houseGenomes") ?? "[]"); } catch { return []; }
  }

  /** Finished houses ranked by critic score plus player likes: the fitness of the house evolution. */
  private rankedGenomes() {
    const genomes = this.genomes();
    const scores = this.state.scores(genomes.map(g => g.id));
    return genomes.flatMap(g => {
      const rated = scores.get(g.id);
      return rated ? [{ ...g, score: rated.score + Math.min(3, rated.likes) }] : [];
    }).sort((a, b) => b.score - a.score);
  }

  /** Short in-character progress notes in chat so watchers can follow along; at most one every three minutes. */
  private say(bot: Bot, message: string) {
    const key = this.key + "saidAt";
    if (Number(this.db.getArchitectMeta(key) ?? 0) > Date.now()) return;
    this.db.setArchitectMeta(key, String(Date.now() + 3 * 60_000));
    const text = message.replace(/[^\p{L}\p{N} .,:;!?()'’–-]/gu, "").slice(0, 200);
    void (this.reader.say?.(text) ?? Promise.resolve(false))
      .then(spoken => { if (!spoken) bot.chat(text); }).catch(() => undefined);
  }

  private arcProgress(): ArcProgress | undefined {
    try {
      const parsed = ArcProgressSchema.safeParse(JSON.parse(this.db.getArchitectMeta(this.key + "arc") || "null"));
      return parsed.success ? parsed.data : undefined;
    } catch { return undefined; }
  }

  /**
   * The current story arc of the town; a new one is only invented once the last is told to the end.
   * Free-tier planner writes it, a deterministic tale stands in while the planner is resting.
   */
  private async storyArc(bot: Bot, plan: TownPlan, charter: ArchitecturalCharter, valid: () => boolean)
    : Promise<ArcProgress | "paused" | undefined> {
    const progress = this.arcProgress();
    if (progress && currentChapter(progress)) return progress;
    const told: string[] = JSON.parse(this.db.getArchitectMeta(this.key + "arcsTold") || "[]");
    const seed = Math.floor(Math.random() * 2_147_483_647);
    let arc;
    if (this.planner.ready()) {
      try {
        arc = await synthesizeArc({ settlement: charter.name, identity: charter.identity, era: this.state.era() ?? "PIONEER_CAMP",
          climate: this.local().biomes.slice(0, 2).map(b => b.name).join(", "), districts: plan.names.districts,
          chronicle: [...this.director.stories().slice(0,3),...this.state.history().slice(0,5).map(h => h.summary)], told: told.slice(-8),
          landmarks: this.landmarkHistory().map(h => h.name).slice(-6),
          practices: this.practices(["village-layout", "formal-gardens", "gothic-cathedrals"]) },
          this.model, request => this.planner.call(request));
        console.info("Architect story arc by model");
      } catch {
        console.warn("Architect story arc fallback");
      }
      if (!valid()) return "paused";
    }
    arc ??= fallbackArc(seed, plan.names.districts, told);
    const next: ArcProgress = { arc, chapter: 0, started: Date.now() };
    this.db.transaction(() => {
      this.db.setArchitectMeta(this.key + "arc", JSON.stringify(next));
      this.state.remember(`Neue Geschichte – ${arc.title} (${arc.place}): ${arc.story}`.slice(0, 200));
    });
    this.say(bot, `Ich habe eine neue Geschichte für ${arc.place}: ${arc.title}. Erstes Kapitel: ${arc.chapters[0].name}.`);
    return next;
  }

  /** Close the current chapter; the last chapter closes the whole arc in the chronicle. */
  private advanceArc(bot: Bot, built: string) {
    const progress = this.arcProgress();
    const chapter = currentChapter(progress);
    if (!progress || !chapter) return;
    const next = { ...progress, chapter: progress.chapter + 1 };
    const finished = !currentChapter(next);
    this.db.transaction(() => {
      this.db.setArchitectMeta(this.key + "arc", JSON.stringify(next));
      this.state.remember(`${progress.arc.title}, Kapitel ${progress.chapter + 1}: ${chapter.name} (${built}).`.slice(0, 200));
      if (finished) {
        const told: string[] = JSON.parse(this.db.getArchitectMeta(this.key + "arcsTold") || "[]");
        this.db.setArchitectMeta(this.key + "arcsTold", JSON.stringify([...told, progress.arc.title].slice(-20)));
        this.state.remember(`Die Geschichte „${progress.arc.title}“ ist zu Ende erzählt.`.slice(0, 200));
      }
    });
    this.say(bot, finished ? `Die Geschichte ${progress.arc.title} ist vollendet!`
      : `${progress.arc.title}: Kapitel ${progress.chapter + 1} fertig. Weiter mit ${next.arc.chapters[next.chapter].name}.`);
  }

  /** Learned web practices (untrusted evidence) for design prompts; empty until the bot has researched. */
  private practices(topics: ResearchTopic[]) {
    return [...this.director.advice(),...knowledgeFor(this.db,this.key,topics)].slice(0,10);
  }

  /**
   * Runs one design-studio action in the background so building never waits for a model. It stands aside while a gigabuild
   * designs: the free key is shared, and the studio's large calls (and the pauses its server errors cause) starve the revision rounds.
   */
  private studioTick(bot: Bot) {
    if (!this.studio || this.studioWork || !this.bridgeBuild || !this.state.charter() || this.giga?.designing() || !this.planner.studioReady?.()) return;
    const studio = this.studio;
    this.studioWork = (async () => {
      if (this.planner.visionReady?.()) {
        const built = this.db.getArchitectMeta(this.key+"studioBuilt");
        if (built && await this.reviewBuiltDesign(bot,built)) return;
        if (this.planner.see && await this.director.critique(this.planner.see)) return;
      }
      if (this.planner.milestone && await this.director.evolve(this.planner.milestone)) return;
      const result = await studio.tick(() => this.studioBrief());
      if (result !== "resting" && result !== "waiting" && result !== "idle") return;
      const plan = this.townPlan();
      const now = Date.now();
      const gap = this.planner.backgroundIntervalMs?.() ?? 60_000;
      if (plan && this.planner.studio && this.db.reserveCharterSurvey(this.key+"commissionAt",now,now+gap)) {
        if (await this.director.foundCulture(plan,this.planner.studio,this.planner.milestone)) return;
        await this.director.commission(this.planner.studio,this.planner.milestone,plan,
          this.planner.visionReady?.() ? this.planner.see : undefined);
      }
    })().catch((error:unknown) => {
      console.warn(`Architect studio failed (${error instanceof Error ? error.name : "unknown"})`);
    }).finally(() => { this.studioWork = undefined; });
  }

  private chapterKey() {
    const arc = this.arcProgress();
    return arc && currentChapter(arc) ? `${arc.arc.title.slice(0, 40)}#${arc.chapter}` : undefined;
  }

  /** May the chapter be built now? Yes once its studio design is ready, already built, or the studio stalls. */
  private chapterOpen(key: string) {
    if (!this.studio) return true;
    if (this.db.getArchitectMeta(this.key + "studioDone") === key) return true;
    const status = this.studio.statusFor(key);
    if (status === "ready" || status === "stale") return true;
    const since = this.db.getArchitectMeta(this.key + "chapterSince") ?? "";
    if (!since.startsWith(key + "|")) {
      this.db.setArchitectMeta(this.key + "chapterSince", `${key}|${Date.now()}`);
      return false;
    }
    return Date.now() - Number(since.slice(key.length + 1)) > STUDIO_PATIENCE_MS;
  }

  /** The next commission: the current story chapter first, otherwise a free design of the bot's own choosing. */
  private studioBrief(): StudioBrief | undefined {
    const arc = this.arcProgress();
    const chapter = currentChapter(arc);
    const key = this.chapterKey();
    if (arc && chapter && key && this.db.getArchitectMeta(this.key + "studioDone") !== key) {
      const grand = GRAND_WORKS.has(chapter.work);
      const kind = { castle: "eine Burg", cathedral: "einen Dom oder eine große Halle", garden: "eine große Gartenanlage" } as Record<string, string>;
      return { key, footprint: grand ? "grand" : "plot", purpose: chapter.work, name: chapter.name.slice(0, 40),
        brief: `${chapter.name}: ${chapter.note} ${grand ? `Ein großes Wahrzeichen: ${kind[chapter.work] ?? chapter.work}.` : `Ein Gebäude für den Zweck ${chapter.work}.`} Geschichte „${arc.arc.title}“ (${arc.arc.place}): ${arc.arc.story}`.slice(0, 400) };
    }
    const n = this.advance("studioFree");
    const purposes = ["residence", "civic", "workshop", "residence", "warehouse"];
    const grand = n % 3 === 2;
    const purpose = grand ? "landmark" : purposes[n % purposes.length];
    return { key: `free#${n}`, footprint: grand ? "grand" : "plot", purpose, name: grand ? "Wahrzeichen" : "Haus",
      brief: grand
        ? "Ein eigenes großes Wahrzeichen nach freier Idee, passend zur Stadt und ihrer Geschichte (z. B. Rathaus, Markthalle, Kloster, Turm, Palast)."
        : `Ein liebevoll gestaltetes Gebäude für den Zweck ${purpose}, eigenständig und anders als die Nachbarn.` };
  }

  private studioContext(brief: StudioBrief) {
    const charter = this.state.charter();
    let climate = "";
    try { climate = this.local().biomes.slice(0, 2).map(b => b.name).join(", "); } catch { climate = ""; }
    const plan = this.townPlan();
    return {
      brief: brief.brief, footprint: brief.footprint, settlement: charter?.name ?? "Siedlung", identity: charter?.identity ?? "",
      climate, era: this.state.era() ?? "EARLY_VILLAGE",
      neighbours: [...(plan ? [plan.names.plaza] : []), ...this.landmarkHistory().map(h => h.name)].slice(-6),
      practices: this.practices(brief.footprint === "grand"
        ? ["castle-silhouettes", "gothic-cathedrals", "formal-gardens", "palettes"]
        : ["house-facades", "roofs", "palettes", "interiors"])
    };
  }

  /** Takes the studio's finished design for this footprint (a chapter's own, or a free one when no chapter waits). */
  private takeStudio(footprint: "plot" | "grand", chapterKey?: string) {
    const state = this.studio?.state();
    if (!state || state.status !== "ready" || state.brief.footprint !== footprint) return undefined;
    if (chapterKey ? state.brief.key !== chapterKey : !state.brief.key.startsWith("free#")) return undefined;
    const taken = this.studio!.take(footprint, state.brief.key);
    if (taken) this.db.setArchitectMeta(this.key + "studioDone", state.brief.key);
    return taken;
  }

  /** Queue a studio design on one plot through the phased pipeline. */
  private planDesign(bot: Bot, valid: () => boolean, choice: Selection, i: number, j: number, ox: number, oz: number, town: string,
    rotation: 0 | 90 | 180 | 270, tolerateSigns: boolean, designed: { script: DesignScript; score: number; brief: StudioBrief },
    chapter?: { name: string; key?: string }) {
    const plan = compileDesign(designed.script, rotation);
    const offX = Math.max(0, Math.floor((CELL_SIZE - plan.width) / 2)), offZ = Math.max(0, Math.floor((CELL_SIZE - plan.depth) / 2));
    const parcel = surveyParcel(bot, plan, ox + offX, oz + offZ, tolerateSigns, this.apron([[i, j]]));
    if (typeof parcel === "string" || !valid()) {
      // The design is not lost: it waits for the next plot.
      this.studio!.restore(designed);
      this.db.setArchitectMeta(this.key + "studioDone", "");
      if (typeof parcel === "string") {
        console.info(`Architect skipped cell (${parcel})`);
        if (parcel !== "unloaded") this.db.putArchitectCell({ i, j, kind: "skipped", label: parcel, jobId: null,
          attempts: 1, updatedAt: Date.now(), state: "skipped" });
        return "skipped";
      }
      return "paused";
    }
    const origin: Position = [ox + offX, parcel.y, oz + offZ];
    const site = encodeSite(parcel.blocks, origin);
    const state = designState(designed.script, choice.purpose, rotation, i, j, origin, site.length, 1);
    const job = landmarkJob(state, this.mode, town, decodeSite(site[0] ?? "", origin));
    this.db.transaction(() => {
      this.state.start(choice, `design-${state.id}`, plan.variant, ox, oz);
      this.db.setArchitectMeta(this.key + "landmark", JSON.stringify(state));
      site.forEach((chunk, n) => this.db.setArchitectMeta(`${this.key}landmarkSite${n}`, chunk));
      this.db.setArchitectMeta(this.key + "studioActive", JSON.stringify({ brief: designed.brief, designScore: designed.score }));
      this.store(job);
      this.db.setArchitectMeta(this.key + "candidate", "");
      this.db.setArchitectMeta(this.key + "arcHouse", chapter ? cellKey(i, j) : "");
      this.state.remember(`${state.name}: eigener Entwurf (${designed.score}/10 in der Kritik) – ${designed.brief.brief}`.slice(0, 200));
    });
    console.info("Architect step studio-design-queued");
    this.say(bot, `Ich baue jetzt meinen eigenen Entwurf: ${state.name}. Die Jury gab ihm ${designed.score}/10.`);
    return "design-queued";
  }

  /** A finished studio design is queued for a review of its real blocks. */
  private markStudioBuilt(state: LandmarkState, job: PhysicalProject) {
    if (state.kind !== "design") return;
    const active = this.db.getArchitectMeta(this.key + "studioActive");
    this.db.setArchitectMeta(this.key + "studioActive", "");
    if (!active) return;
    this.db.setArchitectMeta(this.key + "studioBuilt", JSON.stringify({ ...JSON.parse(active), state, label: job.schematic }));
  }

  private async reviewBuiltDesign(bot: Bot, raw: string) {
    let pending: { brief: StudioBrief; designScore: number; state: LandmarkState; label: string };
    try { pending = JSON.parse(raw); } catch { this.db.setArchitectMeta(this.key + "studioBuilt", ""); return; }
    const p = bot.entity.position;
    const design = landmarkBlocks(pending.state);
    const unknown = design.filter(({ position: [x, y, z] }) => !bot.blockAt(p.offset(x - p.x, y - p.y, z - p.z))).length;
    if (unknown > design.length / 4) return; // Too far away to see it; look again later.
    const live = this.observed(bot,design);
    const [ox, oy, oz] = pending.state.origin;
    const entry = await this.studio!.reviewBuilt({ name: pending.state.name, brief: pending.brief, designScore: pending.designScore,
      script: pending.state.recipe as DesignScript, variant: compileDesign(pending.state.recipe as DesignScript, 0).variant,
      blocks: live.map(b => ({ position: [b.position[0] - ox, b.position[1] - oy, b.position[2] - oz] as Position, state: b.state })),
      completion: 100 * live.length / Math.max(1, design.length) });
    if (!entry) return;
    const scores: Record<string, number> = JSON.parse(this.db.getArchitectMeta(this.key + "designScores") || "{}");
    scores[pending.label] = entry.builtScore ?? entry.designScore;
    this.db.transaction(() => {
      this.director.review(pending.state.id,entry.builtScore ?? entry.designScore,`${pending.state.name}: ${entry.note}`);
      this.db.setArchitectMeta(this.key + "designScores", JSON.stringify(Object.fromEntries(Object.entries(scores).slice(-60))));
      this.db.setArchitectMeta(this.key + "studioBuilt", "");
      this.state.remember(`Urteil über meinen Entwurf ${pending.state.name}: ${entry.builtScore}/10. ${entry.note}`.slice(0, 200));
    });
    return true;
  }

  private landmarkDue() {
    if (this.db.getArchitectMeta(this.key + "landmark")) return false;
    if (Number(this.db.getArchitectMeta(this.key + "landmarkRetryAt") ?? 0) > Date.now()) return false;
    const count = Number(this.db.getArchitectMeta(this.key + "landmarkCount") ?? 0) +
      Number(this.db.getArchitectMeta(this.key + "landmarkPartial") ?? 0);
    if (this.db.getArchitectMeta(this.key + "landmarkWant")) return true;
    const studio = this.studio?.state();
    if (studio?.status === "ready" && studio.brief.footprint === "grand" && studio.brief.key.startsWith("free#")) return true;
    const houses = this.db.listArchitectCells().filter(c => c.state === "built" && !INFRASTRUCTURE.has(c.kind)).length;
    return count === 0 ? houses >= 1 : Number(this.db.getArchitectMeta(this.key + "housesSinceLandmark") ?? 0) >= 2;
  }

  private landmarkWant(): { work: string; name: string } | undefined {
    try { return JSON.parse(this.db.getArchitectMeta(this.key + "landmarkWant") || "null") ?? undefined; } catch { return undefined; }
  }

  /**
   * Which grand work comes next: the story decides when it asks for one; otherwise the bot rotates castle,
   * garden and cathedral so the town gains all three kinds of landmark before repeating one.
   */
  private nextGrandKind(history: { kind?: GrandKind }[]): GrandKind {
    const want = this.landmarkWant()?.work;
    if (want === "castle" || want === "cathedral" || want === "garden") return want;
    const counts = { castle: 0, garden: 0, cathedral: 0 } as Record<GrandKind, number>;
    for (const h of history) if ((h.kind ?? "castle") in counts) counts[h.kind ?? "castle"]++;
    return (["garden", "cathedral", "castle"] as GrandKind[]).sort((a, b) => counts[a] - counts[b])[0];
  }

  private landmarkHistory(): (GrandEntry & { reviews: LandmarkReview[] })[] {
    try { return JSON.parse(this.db.getArchitectMeta(this.key + "landmarks") ?? "[]"); } catch { return []; }
  }

  private partialGarden(i:number,j:number,id:string) {
    const site = this.db.world.at(this.key,i,j);
    if (site?.id !== id || site.kind !== "garden" || site.disposition !== "partial") return false;
    for (let a=0; a<LANDMARK_CELLS; a++) for (let b=0; b<LANDMARK_CELLS; b++) {
      const cell = this.db.getArchitectCell(i+a,j+b);
      if (cell?.state !== "partial" || cell.kind !== "landmark" || cell.label !== `garden-${id}`) return false;
    }
    return true;
  }

  private restoreGarden(bot:Bot,site:ConstructHeader,mask:PhysicalProject["blocks"],town:string) {
    const defer = (reason:"parcel"|"recipe"|"footprint"|"unloaded"|"structure"|"bed") =>
      console.info(`Architect garden deferred (${reason})`);
    if (!this.partialGarden(site.i,site.j,site.id)) return defer("parcel");
    const replay = replayGarden(site,mask,this.landmarkHistory());
    if (!replay) return defer("recipe");
    if (!replay.targets.every(b => within(this.bounds,b.position))) return defer("footprint");
    const { state,targets } = replay;
    const final = inspectLandmark(bot,targets);
    const { missing,unknown } = final;
    const p = bot.entity.position;
    if (unknown) return defer("unloaded");
    if (missing.length > 4096 || !missing.every(({state}) =>
      GARDEN_PLANTS.has(baseBlock(state)) && !state.includes("half="))) return defer("structure");
    if (!missing.every(({position:[x,y,z]}) => !reserved(this.db,x,z) &&
      bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z))?.name === "air" &&
      GARDEN_SOILS.has(bot.blockAt(p.offset(x-p.x,y-p.y-1,z-p.z))?.name ?? ""))) return defer("bed");
    const phase = { ...landmarkJob(state,this.mode,town),purpose:REPLANT };
    if (!missing.length) return this.finishLandmark(bot,state,phase,targets,final);
    const job = PhysicalProjectSchema.parse({ ...phase,repair:1,blocks:missing });
    this.db.transaction(() => {
      this.db.setArchitectMeta(this.key+"landmark",JSON.stringify(state));
      this.store(job);
      this.director.note("renewal",`Matched the archived garden. Replanting ${missing.length} empty beds.`);
    });
    return "garden-replant-queued";
  }

  /** Design (model or deterministic), site, claim-check and queue a castle as phased bridge jobs. */
  private async planLandmark(bot: Bot, charter: ArchitecturalCharter, valid: () => boolean): Promise<string | undefined> {
    const recipeKey = this.key + "landmarkRecipe";
    let saved: { kind: GrandKind; recipe: GrandRecipe } | undefined;
    try {
      const raw = JSON.parse(this.db.getArchitectMeta(recipeKey) || "null");
      saved = raw && "kind" in raw ? raw : raw ? { kind: "castle", recipe: raw } : undefined;
    } catch { saved = undefined; }
    const history = this.landmarkHistory();
    if (!saved) {
      const want = this.landmarkWant();
      const designed = this.takeStudio("grand", want ? this.chapterKey() : undefined);
      if (designed) {
        saved = { kind: "design", recipe: designed.script };
        this.db.transaction(() => {
          this.db.setArchitectMeta(recipeKey, JSON.stringify(saved));
          this.db.setArchitectMeta(this.key + "studioActive", JSON.stringify({ brief: designed.brief, designScore: designed.score }));
        });
      }
    }
    if (!saved) {
      const kind = this.nextGrandKind(history);
      const local = this.local();
      const seed = Math.floor(Math.random() * 2_147_483_647);
      const climate = local.biomes.slice(0, 3).map(b => b.name).join(", ");
      const lessons = history.filter(h => (h.kind ?? "castle") === kind).flatMap(h => h.reviews).slice(-6)
        .map(r => ({ score: r.score, improve: r.improve.join("; ").slice(0, 240), note: r.note }));
      const previous = history.filter(h => (h.kind ?? "castle") === kind).slice(-4).map(h => JSON.stringify(h.recipe).slice(0, 160));
      const want = this.landmarkWant();
      let recipe: GrandRecipe | undefined;
      if (this.planner.architectReady?.() && this.planner.architect) {
        const call = (request: LLMTextRequest) => this.planner.architect!(request);
        try {
          if (kind === "cathedral") {
            recipe = await synthesizeCathedral({ settlement: charter.name, climate, identity: charter.identity, lessons,
              previous: [...previous, ...this.practices(["gothic-cathedrals", "roofs", "palettes"])] }, "architect", call);
          } else if (kind === "garden") {
            recipe = await synthesizeGarden({ settlement: charter.name, climate, identity: charter.identity, lessons,
              previous: [...previous, ...this.practices(["formal-gardens", "terraforming"])] }, "architect", call);
          } else {
            recipe = await synthesizeCastle({
              settlement: charter.name, climate, identity: charter.identity, materials: [...local.woods, ...local.stones].slice(0, 12),
              lessons, principles: [...EXPERT_PRINCIPLES, ...this.practices(["castle-silhouettes", "roofs", "palettes", "interiors"])],
              previous
            }, "architect", call);
          }
          recipe = { ...recipe, seed };
          console.info(`Architect ${kind} designed by model`);
        } catch {
          console.warn(`Architect ${kind} design fallback`);
        }
        if (!valid()) return "paused";
      }
      const title = (want?.name ?? "").replace(/[^\p{L}\p{N} .'’-]/gu, "").slice(0, 48);
      recipe ??= kind === "cathedral" ? fallbackCathedral(seed, title || `Dom zu ${charter.name}`.slice(0, 48), climate)
        : kind === "garden" ? fallbackGarden(seed, title || `Garten von ${charter.name}`.slice(0, 48), climate)
        : fallbackCastle(seed, title || `Burg ${charter.name}`.slice(0, 48), local.biomes[0]?.name ?? "");
      if (title) recipe = { ...recipe, name: title };
      saved = { kind, recipe };
      this.db.setArchitectMeta(recipeKey, JSON.stringify(saved));
    }
    const { kind, recipe } = saved;
    const badKey = this.key + "landmarkBad";
    const bad = new Set<string>(JSON.parse(this.db.getArchitectMeta(badKey) ?? "[]"));
    const cells = this.db.listArchitectCells();
    let best: { i0: number; j0: number; rotation: 0 | 90 | 180 | 270; ox: number; oz: number; y: number;
      blocks: PhysicalProject["blocks"] } | undefined;
    const reasons: string[] = [];
    const planned = this.townPlan();
    const reservedCells = planned ? [...planned.streets, ...townPlots(planned, cells)]
      .filter(c => !cells.some(d => d.i === c.i && d.j === c.j))
      .map(c => ({ i: c.i, j: c.j, state: "pending" as const, kind: "town", label: "town", jobId: null, attempts: 0, updatedAt: 0 })) : [];
    for (const [i0, j0] of landmarkSites([...cells, ...reservedCells], bad).slice(0, 6)) {
      const rotation = rotationToward(i0, j0, cells);
      const plan = designOf({ kind, recipe, rotation });
      const [ox, oz] = parcelOrigin(i0, j0, plan);
      if (!within(this.bounds, [ox, this.bounds.min[1], oz]) ||
          !within(this.bounds, [ox + plan.width - 1, this.bounds.max[1], oz + plan.depth - 1])) {
        bad.add(`${i0},${j0}`);
        continue;
      }
      const own: [number, number][] = [];
      for (let a = 0; a < LANDMARK_CELLS; a++) for (let b = 0; b < LANDMARK_CELLS; b++) own.push([i0 + a, j0 + b]);
      const parcel = surveyParcel(bot, plan, ox, oz, false, this.apron(own));
      if (typeof parcel === "string") {
        reasons.push(parcel);
        if (parcel !== "unloaded") bad.add(`${i0},${j0}`);
        continue;
      }
      if (!best || parcel.blocks.length < best.blocks.length) best = { i0, j0, rotation, ox, oz, ...parcel };
    }
    this.db.setArchitectMeta(badKey, JSON.stringify([...bad].slice(-256)));
    if (!best) {
      console.info(`Architect landmark unsited (${[...new Set(reasons)].join(",") || "none"})`);
      this.db.setArchitectMeta(this.key + "landmarkRetryAt", String(Date.now() + 20 * 60_000));
      return;
    }
    const plan = designOf({ kind, recipe, rotation: best.rotation });
    // Paper owns claims: every column of the parcel must be buildable for the architect.
    // Tiles stay within the bridge's per-request claim verification bound (2 chunks per tick = 512 columns).
    const tile = 22;
    for (let x = best.ox; x < best.ox + plan.width; x += tile) for (let z = best.oz; z < best.oz + plan.depth; z += tile) {
      // The bridge needs a surface inside the window for every column, so cover hollows and knolls.
      const min: Position = [x, Math.max(this.bounds.min[1], best.y - 40), z];
      const max: Position = [Math.min(x + tile - 1, best.ox + plan.width - 1), Math.min(this.bounds.max[1], best.y + 30),
        Math.min(z + tile - 1, best.oz + plan.depth - 1)];
      let terrain;
      try {
        terrain = await this.reader.snapshot("terrain", min, max, TerrainSnapshotSchema);
      } catch (error) {
        if (!(error instanceof SnapshotUnavailable)) throw error;
        // Never retry one parcel forever: after three failed claim reads it is set aside.
        if (this.advance("landmarkClaimTries") >= 2) {
          bad.add(`${best.i0},${best.j0}`);
          this.db.setArchitectMeta(badKey, JSON.stringify([...bad].slice(-256)));
          this.db.setArchitectMeta(this.key + "landmarkClaimTries", "0");
        }
        throw error;
      }
      if (!valid()) return "paused";
      if (terrain.columns.some(column => column.claim !== "allowed")) {
        console.info("Architect landmark skipped parcel (claim)");
        bad.add(`${best.i0},${best.j0}`);
        this.db.setArchitectMeta(badKey, JSON.stringify([...bad].slice(-256)));
        return "skipped";
      }
    }
    this.db.setArchitectMeta(this.key + "landmarkClaimTries", "0");
    const origin: Position = [best.ox, best.y, best.oz];
    const site = encodeSite(best.blocks, origin);
    const state = landmarkState(recipe, best.rotation, best.i0, best.j0, origin, site.length, Date.now(), kind);
    const job = landmarkJob(state, this.mode, charter.name, decodeSite(site[0] ?? "", origin));
    this.db.transaction(() => {
      for (let a = 0; a < LANDMARK_CELLS; a++) for (let b = 0; b < LANDMARK_CELLS; b++) {
        this.db.putArchitectCell({ i: best.i0 + a, j: best.j0 + b, kind: "landmark", label: job.schematic, jobId: job.id,
          attempts: 1, updatedAt: Date.now(), state: "pending" });
      }
      this.db.setArchitectMeta(this.key + "landmark", JSON.stringify(state));
      site.forEach((chunk, n) => this.db.setArchitectMeta(`${this.key}landmarkSite${n}`, chunk));
      this.db.setArchitectMeta(recipeKey, "");
      this.store(job);
      this.state.remember(`${state.name}: Grundstein gelegt. ${state.lore}`.slice(0, 240));
    });
    console.info(`Architect landmark queued ${plan.blocks.length + best.blocks.length} blocks in ${state.phases} phases`);
    return "landmark-queued";
  }

  /** Track live progress of the current landmark phase; advance when done or stalled for 15 minutes. */
  private landmarkProgress(bot: Bot, job: PhysicalProject) {
    const strict = job.purpose === "demolition" || airborne.has(job.purpose);
    const phase = inspectLandmark(bot, job.blocks,strict);
    if (phase.unknown) return;
    const placed = job.blocks.length - phase.missing.length;
    const key = this.key + "landmarkProgress";
    const saved: { id?: string; placed?: number; at?: number } = JSON.parse(this.db.getArchitectMeta(key) || "{}");
    const now = Date.now();
    if (saved.id !== job.id || placed !== this.placed) {
      this.placed = placed;
      console.info(`Architect progress ${placed}/${job.blocks.length} landmark ${job.landmark!.phase + 1}/${job.landmark!.phases}`);
    }
    if (saved.id !== job.id || placed > (saved.placed ?? -1)) {
      this.db.setArchitectMeta(key, JSON.stringify({ id: job.id, placed, at: now }));
      if (placed < job.blocks.length) return;
    } else if (placed < job.blocks.length && now - (saved.at ?? now) < this.stallLimit(job.blocks.length - placed, job.blocks.length, job.schematic.startsWith("giga-"))) return;
    if (placed < job.blocks.length) console.warn(`Architect landmark phase stalled ${placed}/${job.blocks.length}`);
    let state: LandmarkState | undefined;
    try { state = JSON.parse(this.db.getArchitectMeta(this.key + "landmark") || "null") ?? undefined; } catch { state = undefined; }
    if (!state || state.id !== job.landmark!.id) {
      this.db.setSettlementWork(this.key);
      return "landmark-reset";
    }
    if (state.phase + 1 < state.phases) {
      const next = { ...state, phase: state.phase + 1 };
      const site = next.phase < next.siteChunks
        ? decodeSite(this.db.getArchitectMeta(`${this.key}landmarkSite${next.phase}`) ?? "", next.origin) : [];
      if (next.phase < next.siteChunks && !site.length) {
        if (state.kind === "demolish" || state.kind === "giga") throw new Error("Missing demolition phase");
        // A missing platform phase is skipped; the castle phases still follow.
        next.phase = next.siteChunks;
      }
      if (state.kind !== "giga") this.say(bot, `${state.name}: ${PHASE_WORDS[designPhaseName(next)] ?? "nächster Bauabschnitt"} (${next.phase + 1}/${next.phases}).`);
      this.db.transaction(() => {
        this.db.setArchitectMeta(this.key + "landmark", JSON.stringify(next));
        if (state.kind !== "demolish" && state.kind !== "giga") this.db.setArchitectMeta(`${this.key}landmarkSite${state.phase}`, "");
        this.db.setSettlementWork(this.key);
        this.store(landmarkJob(next, this.mode, job.town ?? state.name, site));
      });
      return "landmark-phase";
    }
    // Revisit earlier stalled phases after adjacent blocks have provided support.
    const targets = state.kind === "demolish" ? this.demolitionBlocks(state) : state.kind === "giga" ? this.gigaBlocks(state) : landmarkBlocks(state);
    const final = inspectLandmark(bot,targets,strict);
    if (final.missing.length && !job.repair) {
      const repair = PhysicalProjectSchema.parse({
        ...job, id: crypto.randomUUID(), repair: 1, blocks: final.missing.slice(0, 4096)
      });
      this.db.transaction(() => {
        this.db.setSettlementWork(this.key);
        this.store(repair);
      });
      return "landmark-repair";
    }
    return this.finishLandmark(bot,state,job,targets,final);
  }

  private finishLandmark(bot:Bot,state:LandmarkState,job:PhysicalProject,targets:PhysicalProject["blocks"],
    final:ReturnType<typeof inspectLandmark>) {
    const complete = final.missing.length === 0 && final.unknown === 0;
    if (state.kind === "demolish") {
      const ruins = state.ruin && complete ? this.observed(bot,targets.filter(b =>
        !["air","dirt","grass_block"].includes(baseBlock(b.state)))) : [];
      return this.finishDemolition(state,final.missing.length,final.unknown,ruins);
    }
    if (state.kind === "giga") return this.finishGiga(bot,state,targets.length,complete,final.missing.length);
    const mask = this.observed(bot,targets);
    const kind = state.kind === "forge" ? job.purpose : state.kind === "street" ? job.purpose === "street" ? "road" : job.purpose
      : state.kind === "design" && state.cells !== 1 ? "grand-design" : state.kind ?? "castle";
    return this.db.transaction(() => {
      const repair = job.purpose === REPLANT;
      if (!repair || (final.unknown === 0 && mask.length > 0)) {
        this.director.built({ id:state.id,kind,region:job.town || this.bounds.world,i:state.i0,j:state.j0,
          baseY:state.origin[1],expected:targets.filter(b => b.state !== "minecraft:air").length,reference:targets,mask,complete,repair,
          studio:state.kind === "design" && complete,skillId:kind.startsWith("tool-") ? kind : undefined });
      }
      if (complete && this.bridgeBuild && this.reader.applySiteDetails) {
        const p = bot.entity.position;
        const plan = this.townPlan();
        const lore = [plan?.names.lore ?? "",...this.director.stories(),...this.state.history().slice(0,5).map(h => h.summary)];
        const details = livingDetails(state,mask,lore,([x,y,z]) =>
          bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z))?.name === "air").filter(({position:[x,y,z]}) =>
          Math.hypot(x+.5-p.x,y+.5-p.y,z+.5-p.z) <= this.reach() && within(this.bounds,[x,y,z]));
        if (details.length) {
          const request = LivingBuildRequestSchema.parse({ schemaVersion:3,operation:"build.apply",world:this.bounds.world,
            requestId:crypto.randomUUID(),jobId:state.id,deadline:new Date(Date.now()+15_000).toISOString(),details });
          this.db.setArchitectMeta(this.key+"details",JSON.stringify(request));
          this.db.setArchitectMeta(this.key+"detailAttempts","0");
        }
      }
      if (state.kind === "house" || (state.kind === "design" && state.cells === 1)) {
        return this.finishHouse(bot,state,job,complete,final.missing.length+final.unknown);
      }
      if (state.kind === "street") return this.finishStreet(state,job,complete);
      if (state.kind === "forge") return this.finishForge(state,job,complete);
      return this.finishGrand(bot,state,job,complete,final);
    });
  }

  private finishGrand(bot:Bot,state:LandmarkState,job:PhysicalProject,complete:boolean,final:ReturnType<typeof inspectLandmark>) {
    const era = this.state.era() ?? "EARLY_VILLAGE";
    const sign = landmarkSign(state);
    const name = state.name.replace(/[^A-Za-z0-9ÄÖÜäöüß -]/g, "").trim();
    const replant = job.purpose === REPLANT;
    this.db.transaction(() => {
      this.db.setSettlementWork(this.key);
      this.db.setArchitectMeta(this.key + "landmark", "");
      if (replant && !complete) return;
      const ordinal = this.advance(complete ? "landmarkCount" : "landmarkPartial") + 1;
      for (let a = 0; a < LANDMARK_CELLS; a++) for (let b = 0; b < LANDMARK_CELLS; b++) {
        this.db.putArchitectCell({ i: state.i0 + a, j: state.j0 + b, kind: "landmark", label: job.schematic, jobId: job.id,
          attempts: 1, updatedAt: Date.now(), state: complete ? "built" : "partial" });
      }
      if (replant) {
        const partial = Number(this.db.getArchitectMeta(this.key+"landmarkPartial") ?? 0);
        if (partial > 0) this.db.setArchitectMeta(this.key+"landmarkPartial",String(partial-1));
      } else {
        this.db.setArchitectMeta(this.key + "housesSinceLandmark", "0");
        this.db.setArchitectMeta(this.key + "landmarkReview", JSON.stringify(state));
        this.db.setArchitectMeta(this.key + "landmarks", JSON.stringify([...this.landmarkHistory(),
          { id:state.id, rotation:state.rotation, name:state.name, kind:state.kind, recipe:state.recipe, reviews:[] }].slice(-12)));
      }
      this.state.remember(`${state.name} ${complete ? "vollendet" : "teilweise errichtet"}: ${state.lore}`.slice(0, 240));
      if (this.frontier && complete) {
        const lines = [name.slice(0, 15) || "Burg", name.slice(15, 30) || `Wahrzeichen ${ordinal}`,
          era.replaceAll("_", " ").slice(0, 15), "Erbaut vom KI"];
        this.db.setArchitectMeta(this.key+"sign",JSON.stringify({ target: sign.target, feet: sign.feet, lines }));
        this.db.setArchitectMeta(this.key+"signTries","0");
      }
    });
    if (replant) return complete ? "garden-replanted" : "garden-replant-partial";
    if (complete) this.markStudioBuilt(state, job);
    if (complete && this.db.getArchitectMeta(this.key + "landmarkWant")) {
      this.db.setArchitectMeta(this.key + "landmarkWant", "");
      this.advanceArc(bot, state.name);
    }
    if (!complete) {
      console.warn(`Architect landmark partial (${final.missing.length} missing, ${final.unknown} unknown)`);
      return "landmark-partial";
    }
    console.info(`Architect landmark built ${state.name.replace(/[^A-Za-z0-9 -]/g, "")}`);
    return "landmark-built";
  }

  private finishHouse(bot: Bot, state: LandmarkState, job: PhysicalProject, complete: boolean, missing: number) {
    const plan = designOf(state);
    const purpose = state.purpose ?? "residence";
    const variant = plan.variant ?? state.name;
    const completion = Math.max(0, Math.min(1, 1 - missing / Math.max(1, plan.blocks.length)));
    const era = this.state.era() ?? "EARLY_VILLAGE";
    this.db.transaction(() => {
      this.state.finish(complete, completion, 0, true, true);
      this.db.putArchitectCell({ i: state.i0, j: state.j0, kind: purpose, label: job.schematic, jobId: job.id,
        attempts: 1, updatedAt: Date.now(), state: complete ? "built" : "partial" });
      this.db.setSettlementWork(this.key);
      this.db.setArchitectMeta(this.key + "landmark", "");
      if (!complete) return;
      // The critics see base materials of the finished design; the verdict steers the next house.
      const visible = plan.blocks.map(b => ({ position: b.position, state: "minecraft:" + baseBlock(b.state) }));
      try {
        this.db.setArchitectMeta(designViewKey(this.key, `expert-${state.id}`), JSON.stringify(elevations(visible)));
      } catch { /* Oversized views are simply not critiqued. */ }
      this.advance("housesSinceLandmark");
      this.advance("townWorks");
      this.db.setArchitectMeta(`${this.key}house:${state.i0},${state.j0}`, JSON.stringify(state));
      const renewalKey = `${this.key}renew:${state.i0},${state.j0}`;
      const replaced = this.db.getArchitectMeta(renewalKey);
      if (replaced) {
        this.db.world.disposition(this.key,replaced,"replaced");
        this.db.setArchitectMeta(renewalKey,"");
        this.director.note("renewal",`Completed replacement: ${state.name}. ${variant}`);
      }
      if (state.kind === "house") this.db.setArchitectMeta(this.key + "houseGenomes", JSON.stringify([...this.genomes(),
        { id: `expert-${state.id}`, purpose, recipe: state.recipe as HouseRecipe }].slice(-40)));
      this.markStudioBuilt(state, job);
      const lines = signLines(job.town ?? this.state.charter()!.name, era, purpose, this.advance("ordinal") + 1);
      lines[1] = state.name.replace(/[^A-Za-z0-9ÄÖÜäöüß -]/g, "").slice(0, 15) || lines[1];
      this.state.remember(`${lines[0]}: ${state.name} (${lines[2]}), ${variant}.`.slice(0, 200));
      if (this.frontier) {
        const sign = landmarkSign(state);
        this.db.setArchitectMeta(this.key + "sign", JSON.stringify({ target: sign.target, feet: sign.feet, lines }));
        this.db.setArchitectMeta(this.key + "signTries", "0");
      }
    });
    if (complete && this.db.getArchitectMeta(this.key + "arcHouse") === cellKey(state.i0, state.j0)) {
      this.db.setArchitectMeta(this.key + "arcHouse", "");
      this.advanceArc(bot, state.name);
    }
    console.info(`Architect house ${complete ? "built" : "partial"} ${variant}`);
    if (complete) this.say(bot, `${state.name} ist fertig – schaut es euch an! Als Nächstes plane ich weiter.`);
    return complete ? "built" : "partial";
  }

  /** The persisted town master plan, if any. */
  private townPlan(): TownPlan | undefined {
    const raw = this.db.getArchitectMeta(this.key + "townPlan");
    if (!raw) return undefined;
    try {
      const parsed = TownPlanSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  private saveTown(plan: TownPlan) {
    this.db.setArchitectMeta(this.key + "townPlan", JSON.stringify(TownPlanSchema.parse(plan)));
  }

  private townCells(): TownCell[] {
    return this.db.listArchitectCells().map(c => ({ i: c.i, j: c.j, state: c.state, kind: c.kind }));
  }

  /** A blocked lot must not suppress scouting and other renewals for the whole town. */
  private redevelopment(plan:TownPlan | undefined) {
    const key = this.key+"townRedevelop";
    const focused = this.db.getArchitectMeta(key);
    const region = this.db.getArchitectMeta(this.key+"region");
    const pending = plan && region ? this.db.world.cleared(this.key,region) : [];
    if (!focused && !pending.length) return false;
    const cells = this.townCells();
    const available = new Set(plan && townPlots(plan,cells).map(p => cellKey(p.i,p.j)));
    if (focused && available.has(focused)) return true;
    if (focused) this.db.setArchitectMeta(key,"");
    if (!plan) return false;
    for (const { i,j,id } of pending) {
      const lot = cellKey(i,j);
      if (this.db.getArchitectMeta(this.key+"renew:"+lot) !== id) continue;
      const cell = this.db.getArchitectCell(i,j);
      if (cell) {
        if (cell.state !== "skipped" || Date.now()-cell.updatedAt < 86_400_000) continue;
        const others = cells.filter(c => c.i !== i || c.j !== j);
        if (!townPlots(plan,others).some(p => p.i === i && p.j === j)) continue;
        this.db.deleteArchitectCell(i,j);
      } else if (!available.has(lot)) continue;
      this.db.setArchitectMeta(key,lot);
      return true;
    }
    return false;
  }

  /**
   * City planning in iterations: first a master plan with lore (plaza, main streets, lanes, plots, parks), then
   * the plaza, then streets growing toward the next plot just ahead of its house, later walks through the town
   * that repave, green or redevelop what no longer convinces; the plan grows ring by ring.
   */
  private async townStep(bot: Bot, charter: ArchitecturalCharter, valid: () => boolean, walker: SurvivalActions, goal:WorldGoal) {
    let cells = this.townCells();
    let plan = this.townPlan();
    if (!plan) {
      const built = cells.filter(c => c.state === "built");
      const p = bot.entity.position;
      const center: [number, number] = built.length
        ? [Math.round(built.reduce((s, c) => s + c.i, 0) / built.length), Math.round(built.reduce((s, c) => s + c.j, 0) / built.length)]
        : [Math.floor(p.x / CELL_SIZE), Math.floor(p.z / CELL_SIZE)];
      plan = layoutTown({ seed: Math.floor(Math.random() * 2_147_483_647), center, cells });
      plan = await this.nameTown(plan, charter, cells, valid);
      if (!valid()) return "paused";
      const named = plan;
      this.db.transaction(() => {
        this.saveTown(named);
        this.director.region(named,charter,this.state.era() ?? "PIONEER_CAMP");
        this.state.remember(`Stadtplan ${charter.name.slice(0, 40)}: ${named.names.plaza}. ${named.names.lore}`.slice(0, 200));
      });
      console.info(`Architect town planned ${named.streets.length} streets`);
      return "town-planned";
    }
    const again = this.db.getArchitectMeta(this.key + "townRedevelop");
    const route = this.db.getArchitectMeta(this.key+"tradeRoad");
    if (!again && route) {
      const pending:{from:string;to:string;link:TownStreet[]} = JSON.parse(route);
      const path = TownPlanSchema.shape.streets.parse(pending.link);
      const next = path.find(s => {
        const cell = this.db.getArchitectCell(s.i,s.j);
        return cell?.state !== "built" || !["bridge","street","road","plaza"].includes(cell.kind);
      });
      if (next && !this.db.getArchitectCell(next.i,next.j)) return this.planStreet(bot,charter,plan,next,cells,valid,walker);
      this.db.transaction(() => {
        if (!next) this.director.trade(pending.from,pending.to,path.length);
        else this.director.note("lore","Trade route interrupted. No trade recorded across an unfinished road.");
        this.db.setArchitectMeta(this.key+"tradeRoad","");
      });
      if (!next) return "trade-connected";
    }
    const reviewed = !again && await this.reviewTownStep(bot, plan, cells, charter, valid);
    if (reviewed) return reviewed;
    plan = this.townPlan()!;
    cells = this.townCells();
    const state = new Map(cells.map(c => [cellKey(c.i, c.j), c]));
    const blocked = new Set(cells.filter(c => c.state === "skipped").map(c => cellKey(c.i, c.j)));
    const done = new Set(cells.filter(c => c.state === "built" || c.state === "partial").map(c => cellKey(c.i, c.j)));
    const streets = new Map(plan.streets.map(s => [cellKey(s.i, s.j), s]));
    const plaza = streets.get(cellKey(...plan.plaza))!;
    if (state.get(cellKey(plaza.i, plaza.j))?.state === "skipped") {
      // The chosen square turned out unusable: draw a new plan around another plaza.
      this.db.setArchitectMeta(this.key + "townPlan", "");
      return "town-replan";
    }
    if (!state.has(cellKey(plaza.i, plaza.j))) return this.planStreet(bot, charter, plan, plaza, cells, valid, walker);
    if (!again && goal === "seed-build" && Number(this.db.getArchitectMeta(this.key+"expeditionAfter") ?? 0) <= Date.now()) {
      const order = this.director.majorOrder(Math.floor(Math.random()*2_147_483_647));
      if (order) {
        const result = await this.planExpedition(bot,plan,order,valid);
        if (result) return result;
      }
    }
    const arc = await this.storyArc(bot, plan, charter, valid);
    if (arc === "paused") return "paused";
    const chapter = currentChapter(arc);
    const chapterKey = arc && chapter ? `${arc.arc.title.slice(0, 40)}#${arc.chapter}` : undefined;
    // A chapter is the bot's own signature work: it waits for the studio's design (built meanwhile: streets
    // and generator houses), unless the studio has no models for a long time.
    const chapterOpen = !chapterKey || this.chapterOpen(chapterKey);
    if (chapter && chapterOpen && GRAND_WORKS.has(chapter.work) && !this.db.getArchitectMeta(this.key + "landmarkWant") &&
        !this.db.getArchitectMeta(this.key + "landmark")) {
      // The tale needs a grand work: the landmark planner picks it up next (houses keep growing meanwhile).
      this.db.setArchitectMeta(this.key + "landmarkWant", JSON.stringify({ work: chapter.work, name: chapter.name }));
    }
    const plots = townPlots(plan, cells);
    const near = this.db.world.vicinity(this.key,...plan.plaza,plan.radius);
    const survey = new Map(near.map(c => [cellKey(c.i,c.j),c]));
    const priority = (plot:TownPlot) => {
      const k = cellKey(plot.i,plot.j);
      if (again === k) return 100;
      const [dx,dz] = SIDE_STEP[plot.side];
      const accessible = done.has(cellKey(plot.i+dx,plot.j+dz));
      const tile = survey.get(k);
      return 5*Number(accessible === (goal !== "infrastructure")) +
        (tile ? Number(tile.wet > 100 || tile.caverns > 0) - Number(tile.obstacles > 0) : 0);
    };
    plots.sort((a,b) => priority(b)-priority(a));
    if (chapter && chapterOpen && !GRAND_WORKS.has(chapter.work)) {
      // The next chapter goes to the first plot whose street is already laid.
      const ready = plots.find(p => done.has(cellKey(p.i + SIDE_STEP[p.side][0], p.j + SIDE_STEP[p.side][1])));
      if (ready) ready.purpose = chapter.work;
    }
    for (const plot of plots) {
      const [a, b] = SIDE_STEP[plot.side];
      const front: [number, number] = [plot.i + a, plot.j + b];
      if (done.has(cellKey(...front))) return this.planTownHouse(bot, charter, plan, plot, valid, walker,goal,
        chapter && chapterOpen && !GRAND_WORKS.has(chapter.work) && plot.purpose === chapter.work && arc
          ? { name: chapter.name, story: `${arc.arc.title}: ${arc.arc.story} Kapitel: ${chapter.note}`.slice(0, 400), key: chapterKey } : undefined);
      const next = nextStreetToward(plan, front, done, blocked);
      if (next && !state.has(cellKey(next.i, next.j))) return this.planStreet(bot, charter, plan, next, cells, valid, walker);
    }
    // Remaining lanes (to older buildings) and parks, nearest to the plaza first.
    const dist = streetDistances(plan, blocked);
    const open = plan.streets.filter(s => !state.has(cellKey(s.i, s.j)) && dist.has(cellKey(s.i, s.j)))
      .sort((a, b) => dist.get(cellKey(a.i, a.j))! - dist.get(cellKey(b.i, b.j))!);
    for (const target of open) {
      const next = nextStreetToward(plan, [target.i, target.j], done, blocked);
      if (next && !state.has(cellKey(next.i, next.j))) return this.planStreet(bot, charter, plan, next, cells, valid, walker);
    }
    if (plan.radius >= 12) {
      // A grown town founds a sister town beyond its edge; the old plan stays in the chronicle.
      const towns: unknown[] = JSON.parse(this.db.getArchitectMeta(this.key + "townsDone") || "[]");
      const angle = hashAngle(plan.seed, towns.length);
      const reach = plan.radius + 8;
      const center: [number, number] = [plan.plaza[0] + Math.round(Math.cos(angle) * reach), plan.plaza[1] + Math.round(Math.sin(angle) * reach)];
      const sister = await this.nameTown(layoutTown({ seed: Math.floor(Math.random() * 2_147_483_647), center, cells }), charter, cells, valid);
      if (!valid()) return "paused";
      // The road between the towns follows what the scouts measured: it prefers dry, gentle ground over bridges and cliffs.
      const span = Math.ceil(Math.max(Math.abs(sister.plaza[0]-plan.plaza[0]),Math.abs(sister.plaza[1]-plan.plaza[1]))/2) + plan.radius + sister.radius + 4;
      const tiles = new Map(this.db.world.vicinity(this.key,Math.round((plan.plaza[0]+sister.plaza[0])/2),
        Math.round((plan.plaza[1]+sister.plaza[1])/2),span).reverse().map(t => [cellKey(t.i,t.j),t] as const));
      const route = tradeCorridor(plan,sister,cells,tiles);
      const from = this.director.region(plan,charter,this.state.era() ?? "PIONEER_CAMP");
      this.db.transaction(() => {
        this.db.setArchitectMeta(this.key + "townsDone", JSON.stringify([...towns, { plaza: plan!.plaza, name: plan!.names.plaza }].slice(-24)));
        this.saveTown(route?.plan ?? sister);
        const to = this.director.region(sister,charter,this.state.era() ?? "PIONEER_CAMP");
        if (route) this.db.setArchitectMeta(this.key+"tradeRoad",JSON.stringify({ from,to,link:route.link }));
        this.state.remember(`${plan!.names.plaza} ist vollendet. Neue Siedlung: ${sister.names.plaza}. ${sister.names.lore}`.slice(0, 200));
      });
      this.say(bot, `Die Stadt ist voll ausgebaut. Ich gründe eine neue Siedlung: ${sister.names.plaza}.`);
      return "town-founded";
    }
    const grown = layoutTown({ seed: plan.seed, center: plan.plaza, cells, previous: plan });
    this.db.transaction(() => {
      this.saveTown(grown);
      this.state.remember(`${plan!.names.plaza}: Die Stadt wächst um einen neuen Ring (${grown.streets.length} Straßenfelder).`);
    });
    console.info(`Architect town extended to radius ${grown.radius}`);
    return "town-extended";
  }

  private async nameTown(plan: TownPlan, charter: ArchitecturalCharter, cells: TownCell[], valid: () => boolean) {
    if (!this.planner.ready()) return plan;
    try {
      const names = await synthesizeTownNames({
        settlement: charter.name, climate: this.local().biomes.slice(0, 2).map(b => b.name).join(", "), identity: charter.identity,
        era: this.state.era() ?? "PIONEER_CAMP", map: townMap(plan, cells),
        streets: Math.max(...plan.streets.map(s => s.street)) + 1, chronicle: this.state.history().slice(-6).map(h => h.summary),
        practices: this.practices(["village-layout", "street-lighting", "formal-gardens"])
      }, this.model, request => this.planner.call(request));
      console.info("Architect town named by model");
      return valid() ? { ...plan, names } : plan;
    } catch {
      console.warn("Architect town naming fallback");
      return plan;
    }
  }

  private streetName(plan: TownPlan, street: TownStreet) {
    if (street.kind === "plaza") return plan.names.plaza.slice(0, 28);
    const base = plan.names.streets[street.street % plan.names.streets.length] ?? "Gasse";
    return (street.kind === "park" ? `Garten ${base.replace(/(straße|gasse|weg|steig|zeile|winkel)$/i, "")}` : base).slice(0, 28);
  }

  private async approachCell(bot: Bot, walker: SurvivalActions, i: number, j: number) {
    const tries = this.advance(`approach:${i},${j}`);
    if (tries >= 8) {
      this.db.setArchitectMeta(`${this.key}approach:${i},${j}`, "0");
      this.skipCell(i, j, "unreachable");
      return "skipped";
    }
    const [x, z] = cellOrigin(i, j);
    const target: Position = [x + 9, Math.floor(bot.entity.position.y), z + 9];
    try {
      await walker.travelToward(target);
    } catch {
      await this.relocate(bot, target);
    }
    return "town-approach";
  }

  /** Both far corners of the cell are in the client's loaded chunks. */
  private loaded(bot: Bot, i: number, j: number) {
    const [x, z] = cellOrigin(i, j);
    const feet = bot.entity.position;
    return [[x, z], [x + CELL_SIZE - 1, z + CELL_SIZE - 1]].every(([a, b]) => Boolean(bot.blockAt(feet.offset(a - feet.x, 0, b - feet.z))));
  }

  private inBounds(i:number,j:number) {
    const [x,z] = cellOrigin(i,j);
    return within(this.bounds,[x,this.bounds.min[1],z]) &&
      within(this.bounds,[x+CELL_SIZE-1,this.bounds.max[1],z+CELL_SIZE-1]);
  }

  private skipCell(i: number, j: number, reason: string) {
    console.info(`Architect skipped cell (${reason})`);
    this.db.putArchitectCell({ i, j, kind: "skipped", label: reason, jobId: null, attempts: 1, updatedAt: Date.now(), state: "skipped" });
  }

  private async planStreet(bot: Bot, charter: ArchitecturalCharter, plan: TownPlan, street: TownStreet, cells: TownCell[],
    valid: () => boolean, walker: SurvivalActions) {
    const [ox, oz] = cellOrigin(street.i, street.j);
    if (!this.inBounds(street.i,street.j)) {
      this.skipCell(street.i, street.j, "bounds");
      return "skipped";
    }
    if (!this.loaded(bot, street.i, street.j)) return this.approachCell(bot, walker, street.i, street.j);
    const tile = await this.survey(street.i,street.j);
    const { land } = tile;
    if (!valid()) return "paused";
    const { links, gates } = streetLinks(plan, street.i, street.j, cells);
    if (street.kind === "main" || street.kind === "lane") {
      const bridge = forgeCrossing(tile,links,this.streetName(plan,street),plan.seed,street.i,street.j);
      if (bridge && !landmarkBlocks(bridge).some(({position:[x,,z]}) => reserved(this.db,x,z))) {
        return this.queueForge(bridge,plan.names.plaza);
      }
    }
    const survey = surveyStreet(bot, ox, oz, (x, z) => land.column(x - ox, z - oz).claimAllowed && !reserved(this.db, x, z));
    if (survey === "unloaded") return this.approachCell(bot, walker, street.i, street.j);
    if (survey === "blocked") {
      // Water or other people's land: route the town around it.
      this.db.transaction(() => {
        this.skipCell(street.i, street.j, "street-blocked");
        this.saveTown(layoutTown({ seed: plan.seed, center: plan.plaza, cells: this.townCells(), previous: plan, radius: plan.radius }));
      });
      return "skipped";
    }
    const era = this.state.era() ?? "PIONEER_CAMP";
    const palette = JSON.stringify(charter.eraPalettes[era]);
    const wood = /spruce/.test(palette) ? "spruce" : /dark_oak/.test(palette) ? "dark_oak" : /birch/.test(palette) ? "birch" : "oak";
    const stone = /sandstone/.test(palette) ? "sandstone" : /mud/.test(palette) ? "mud_bricks" : /deepslate/.test(palette)
      ? "deepslate_bricks" : /stone_brick/.test(palette) ? "stone_bricks" : "cobblestone";
    const recipe: StreetRecipe = { schemaVersion: 1, kind: street.kind, name: this.streetName(plan, street), links, gates,
      wood, stone, ground: survey.ground, seed: Math.floor(Math.random() * 2_147_483_647) };
    const design = generateStreet(recipe);
    const used = new Set(design.blocks.map(b => `${b.position[0]},${b.position[2]}`));
    const clear = [...survey.vegetation].filter(([k]) => used.has(k)).flatMap(([, plants]) => plants);
    const origin: Position = [ox, survey.y, oz];
    const site = encodeSite(clear.map(position => ({ position, state: "minecraft:air" })), origin);
    const state = streetState(recipe, street.i, street.j, origin, site.length);
    const job = landmarkJob(state, this.mode, plan.names.plaza, decodeSite(site[0] ?? "", origin));
    if (!valid()) return "paused";
    this.db.transaction(() => {
      this.db.setArchitectMeta(this.key + "landmark", JSON.stringify(state));
      site.forEach((chunk, n) => this.db.setArchitectMeta(`${this.key}landmarkSite${n}`, chunk));
      this.store(job);
    });
    console.info(`Architect street queued ${street.kind} ${design.blocks.length} blocks`);
    return "street-queued";
  }

  private async planTownHouse(bot: Bot, charter: ArchitecturalCharter, plan: TownPlan, plot: TownPlot, valid: () => boolean,
    walker: SurvivalActions, goal:WorldGoal, chapter?: { name: string; story: string; key?: string }) {
    const [ox, oz] = cellOrigin(plot.i, plot.j);
    if (!this.inBounds(plot.i,plot.j)) {
      this.skipCell(plot.i, plot.j, "bounds");
      return "skipped";
    }
    if (!this.loaded(bot, plot.i, plot.j)) return this.approachCell(bot, walker, plot.i, plot.j);
    const tile = await this.survey(plot.i,plot.j);
    const { land,survey,spatial } = tile;
    if (!valid()) return "paused";
    // A cleared redevelopment cell may keep our own lore sign; only claims and depots rule it out.
    const redevelop = this.db.getArchitectMeta(this.key + "townRedevelop") === cellKey(plot.i, plot.j);
    for (let x = 0; x < CELL_SIZE; x++) for (let z = 0; z < CELL_SIZE; z++) {
      const column = land.column(x, z);
      const reason = !column.claimAllowed ? "claim" : column.artificial && !redevelop ? "artificial" : reserved(this.db, ox + x, oz + z) ? "reserved" : undefined;
      if (reason) {
        this.skipCell(plot.i, plot.j, reason);
        return "skipped";
      }
    }
    const works = Number(this.db.getArchitectMeta(this.key+"townWorks") ?? 0);
    const wet = spatial.waterColumns > 40;
    if (!redevelop && (wet || goal === "seed-build" && works >= 2 && (works%3 === 2 || !chapter && works%3 === 0))) {
      const seed = Math.floor(Math.random()*2_147_483_647);
      const coast = spatial.coastColumns > 0;
      const order = this.director.chooseOrder(wet,spatial.caverns.some(c => c.size > 40),seed,coast);
      const build = forgePlot(tile,order,plot.i,plot.j);
      if (build) return this.queueForge(build,plan.names.plaza);
      if (order.name) this.director.defer(order.name);
      if (coast && order.kind !== "riverbank") {
        const bank = forgePlot(tile,{kind:"riverbank",seed},plot.i,plot.j);
        if (bank) return this.queueForge(bank,plan.names.plaza);
      }
    }
    const choice = this.state.select(ox, oz, survey, this.mode);
    delete choice.reuse;
    choice.purpose = plot.purpose;
    const district = plan.names.districts[plot.district] ?? plan.names.districts[0];
    choice.district = district.name.slice(0, 128);
    const outcome = await this.planHouse(bot, charter, valid, choice, plot.i, plot.j, ox, oz, survey, charter.name, FACING[plot.side], redevelop, chapter);
    if (redevelop && (outcome === "house-queued" || outcome === "design-queued")) {
      this.db.setArchitectMeta(this.key + "townRedevelop", "");
    }
    return outcome;
  }

  private async planExpedition(bot:Bot,plan:TownPlan,order:Commission,valid:() => boolean) {
    this.db.setArchitectMeta(this.key+"expeditionAfter",String(Date.now()+20*60_000));
    const cells = this.db.listArchitectCells();
    const planned = new Set([...plan.streets,...townPlots(plan,cells)].map(c => cellKey(c.i,c.j)));
    const old = new Set<string>(JSON.parse(this.db.getArchitectMeta(this.key+"expeditionBad") || "[]"));
    const p = bot.entity.position;
    const distance = ([i,j]:[number,number]) => Math.hypot((i+1)*CELL_SIZE-p.x,(j+1)*CELL_SIZE-p.z);
    const sites = landmarkSites(cells,old).sort((a,b) => distance(a)-distance(b));
    const site = sites.find(([i,j]) => {
      for (let x=i;x<i+LANDMARK_CELLS;x++) for (let z=j;z<j+LANDMARK_CELLS;z++) {
        if (planned.has(cellKey(x,z)) || !this.inBounds(x,z) || !this.loaded(bot,x,z)) return false;
      }
      return true;
    });
    if (!site) {
      if (order.name) this.director.defer(order.name);
      return;
    }
    const [i,j] = site;
    const tiles = [];
    for (let x=i;x<i+LANDMARK_CELLS;x++) for (let z=j;z<j+LANDMARK_CELLS;z++) {
      tiles.push(await this.survey(x,z));
      if (!valid()) return "paused";
    }
    const survey = joinTiles(tiles);
    const state = survey.spatial.columns.some(({x,z}) => reserved(this.db,x,z)) ? undefined : forgePlot(survey,order,i,j);
    if (state && valid()) {
      return this.queueForge(state,plan.names.plaza);
    }
    old.add(cellKey(i,j));
    this.db.setArchitectMeta(this.key+"expeditionBad",JSON.stringify([...old].slice(-80)));
    if (order.name) this.director.defer(order.name);
    this.director.note("survey",`Looking for a better multi-cell site for ${order.kind}.`);
    return "world-surveyed";
  }

  private markForge(state:LandmarkState,job:PhysicalProject,outcome:"pending"|"partial"|"built") {
    const cells = state.cells ?? 1;
    for (let i=state.i0;i<state.i0+cells;i++) for (let j=state.j0;j<state.j0+cells;j++) {
      this.record({...job,i,j},outcome);
    }
  }

  private queueForge(state:LandmarkState,town:string) {
    const job = PhysicalProjectSchema.parse(landmarkJob(state,this.mode,town));
    this.db.transaction(() => {
      this.db.setArchitectMeta(this.key+"landmark",JSON.stringify(state));
      this.store(job);
      if (state.cells !== 1) this.markForge(state,job,"pending");
      this.director.consume(state.name);
      this.director.note("build",`Commissioned ${state.name} (${state.purpose}); ${state.phases} phases on surveyed terrain.`);
    });
    return "forge-queued";
  }

  private finishForge(state:LandmarkState,job:PhysicalProject,complete:boolean) {
    this.markForge(state,job,complete ? "built" : "partial");
    this.db.setSettlementWork(this.key);
    this.db.setArchitectMeta(this.key+"landmark","");
    if (complete) {
      this.advance("townWorks");
      this.state.remember(`${job.town}: ${state.name} (${state.purpose}) ist vollendet.`.slice(0,200));
    }
    return complete ? "forge-built" : "forge-partial";
  }

  private finishStreet(state: LandmarkState, job: PhysicalProject, complete: boolean) {
    const recipe = state.recipe as StreetRecipe;
    const kind = recipe.kind === "plaza" || recipe.kind === "park" ? recipe.kind : "street";
    this.db.transaction(() => {
      this.db.putArchitectCell({ i: state.i0, j: state.j0, kind, label: job.schematic, jobId: job.id, attempts: 1,
        updatedAt: Date.now(), state: complete ? "built" : "partial" });
      this.db.setSettlementWork(this.key);
      this.db.setArchitectMeta(this.key + "landmark", "");
      this.advance("townWorks");
      if (recipe.kind === "plaza") this.state.remember(`${recipe.name}: Der Platz mit der Dorflinde ist angelegt.`);
      else if (recipe.kind === "park") this.state.remember(`${recipe.name}: Ein grüner Ort zum Verweilen entstand.`);
      if (this.frontier && complete && (recipe.kind !== "lane" || recipe.links.length > 2)) {
        const sign = landmarkSign(state);
        const name = recipe.name.replace(/[^A-Za-z0-9ÄÖÜäöüß .-]/g, "");
        this.db.setArchitectMeta(this.key + "sign", JSON.stringify({ target: sign.target, feet: sign.feet,
          lines: [name.slice(0, 15), name.slice(15, 30), (this.state.era() ?? "").replaceAll("_", " ").slice(0, 15), "Stadtplan KI"] }));
        this.db.setArchitectMeta(this.key + "signTries", "0");
      }
    });
    console.info(`Architect street ${complete ? "built" : "partial"} ${recipe.kind}`);
    return complete ? "street-built" : "street-partial";
  }

  private conditionalMask(job:PhysicalProject) {
    if (!job.landmark) return;
    if (job.purpose === REPLANT) return new Map(job.blocks.map(b => [String(b.position),"air"]));
    const unrig = airborne.has(job.purpose) && job.landmark.phase === job.landmark.phases-1;
    if (!unrig && job.purpose !== "demolition") return;
    const state:LandmarkState = JSON.parse(this.db.getArchitectMeta(this.key+"landmark") || "null");
    if (unrig) {
      if (state?.kind !== "forge" || state.id !== job.landmark.id) throw new Error("Missing unrig plan");
      const { scaffold } = state.recipe as ForgeRecipe;
      if (!scaffold?.length) throw new Error("Missing scaffold");
      const [x,y,z] = state.origin;
      const expected = new Map(scaffold.map(([a,b,c]) => [`${a+x},${b+y},${c+z}`,"dirt"]));
      // Repairs may also need to replace missing hull pieces in the surveyed airspace.
      if (job.repair) for (const b of job.blocks) if (b.state !== "minecraft:air") expected.set(String(b.position),"air");
      return expected;
    }
    if (!state?.removing || state.id !== job.landmark?.id || state.kind !== "demolish") throw new Error("Missing demolition mask");
    return new Map(this.db.world.mask(this.key,state.removing).map(b => [String(b.position),baseBlock(b.state)]));
  }

  /** Keep every demolition target until all phases have been read back together. */
  private demolitionBlocks(state: LandmarkState) {
    const targets = Array.from({ length: state.siteChunks }, (_, n) => {
      const chunk = this.db.getArchitectMeta(`${this.key}landmarkSite${n}`);
      if (!chunk) throw new Error("Missing demolition phase");
      return decodeSite(chunk,state.origin);
    }).flat();
    if (!state.removing || targets.length === 0) throw new Error("Empty demolition");
    const keys = new Set(targets.map(b => String(b.position)));
    const mask = this.db.world.mask(this.key,state.removing);
    if (keys.size !== mask.length || !mask.every(b => keys.has(String(b.position)))) throw new Error("Incomplete demolition mask");
    return targets;
  }

  private finishDemolition(state: LandmarkState, missing: number, unknown:number, ruins:PhysicalProject["blocks"] = []) {
    const total = state.removing ? this.demolitionBlocks(state).length : 0;
    const cleared = total > 0 && missing === 0 && unknown === 0;
    const previous = this.db.getArchitectMeta(this.key + "demolishPrevious");
    this.db.transaction(() => {
      if (!cleared && state.removing) {
        // Keep the exact targets: some masonry may already be weathered and the original order consumed.
        const site = Array.from({length:state.siteChunks},(_,n) => this.db.getArchitectMeta(`${this.key}landmarkSite${n}`)!);
        this.db.world.deferRenewal(this.key,state.removing,Date.now()+86_400_000,
          {v:1,site,ruin:Boolean(state.ruin),name:state.name,lore:state.lore});
      }
      for (let n = 0; n < state.siteChunks; n++) this.db.setArchitectMeta(`${this.key}landmarkSite${n}`, "");
      this.db.setSettlementWork(this.key);
      this.db.setArchitectMeta(this.key + "landmark", "");
      this.db.setArchitectMeta(this.key + "demolishPrevious", "");
      const result = !cleared ? "retained for retry" : state.ruin ? "historic ruin retained" : "site restored";
      this.director.note("renewal",`${state.name}: ${result}; ${missing} missing, ${unknown} unknown of ${total}.`);
      if (state.removing) this.db.world.disposition(this.key,state.removing,cleared ? "demolished" : "partial");
      if (cleared && state.removing) {
        this.db.setArchitectMeta(`${this.key}house:${state.i0},${state.j0}`, "");
        if (state.ruin) {
          if (!ruins.length) throw new Error("Missing retained fabric");
          this.db.world.disposition(this.key,state.removing,"replaced");
          this.director.built({ id:state.id,kind:"ruin",i:state.i0,j:state.j0,baseY:state.origin[1],mask:ruins,
            expected:ruins.length,complete:true,region:this.bounds.world });
          this.db.putArchitectCell({ i:state.i0,j:state.j0,kind:"ruin",label:`ruin-${state.id}`,state:"built",
            jobId:state.id,attempts:1,updatedAt:Date.now() });
          this.state.remember(`${state.name}: Überwucherte Mauerreste erinnern an ${state.lore}.`.slice(0,200));
          this.advance("townWorks");
          return;
        }
        this.db.deleteArchitectCell(state.i0, state.j0);
        this.db.setArchitectMeta(`${this.key}renew:${state.i0},${state.j0}`,state.removing);
        this.db.setArchitectMeta(this.key + "townRedevelop", cellKey(state.i0, state.j0));
        this.state.remember(`${state.name} wurde abgetragen; an seiner Stelle entsteht etwas Besseres.`.slice(0, 200));
      } else {
        // Typically the bridge does not yet know these blocks as its own: try again in a day.
        if (previous) this.db.putArchitectCell({ ...JSON.parse(previous),state:"partial",updatedAt:Date.now() });
        if (!state.removing) this.db.setArchitectMeta(this.key + "redevelopAfter", String(Date.now() + 86_400_000));
      }
    });
    if (cleared && state.ruin) return "ruin-preserved";
    console.info(`Architect demolition ${cleared ? "cleared" : "incomplete"} ${missing}/${total} unknown=${unknown}`);
    return cleared ? "demolished" : "demolition-incomplete";
  }

  /** Every few finished works the planner walks the town and picks one improvement. */
  private async reviewTownStep(bot: Bot, plan: TownPlan, cells: TownCell[], charter: ArchitecturalCharter, valid: () => boolean) {
    const works = Number(this.db.getArchitectMeta(this.key + "townWorks") ?? 0);
    const last = Number(this.db.getArchitectMeta(this.key + "townReviewedAt") ?? 0);
    if (works - last < 3 || !this.planner.ready()) return undefined;
    this.db.setArchitectMeta(this.key + "townReviewedAt", String(works));
    const origin: [number, number] = [plan.plaza[0] - plan.radius, plan.plaza[1] - plan.radius];
    const near = cells.filter(c => c.state === "built" && Math.abs(c.i - plan.plaza[0]) <= plan.radius && Math.abs(c.j - plan.plaza[1]) <= plan.radius)
      .slice(0, 60);
    const labels = new Map(this.db.listArchitectCells().map(c => [cellKey(c.i, c.j), c.label]));
    const expertId = (c: TownCell) => /^house-/.test(labels.get(cellKey(c.i, c.j)) ?? "") ? `expert-${labels.get(cellKey(c.i, c.j))!.slice(6)}` : undefined;
    const scores = this.state.scores(near.flatMap(c => expertId(c) ?? []));
    const designScores: Record<string, number> = JSON.parse(this.db.getArchitectMeta(this.key + "designScores") || "{}");
    const items = near.map(c => {
      const label = labels.get(cellKey(c.i, c.j)) ?? "";
      if (/^design-/.test(label)) return { cell: cellKey(c.i, c.j), kind: c.kind, score: designScores[label], own: true };
      const id = expertId(c);
      const record = this.db.world.at(this.key,c.i,c.j);
      if (record) return { cell:cellKey(c.i,c.j),kind:c.kind,score:record.score,own:true };
      const legacy = !id && !INFRASTRUCTURE.has(c.kind);
      return { cell: cellKey(c.i, c.j), kind: c.kind, score: id ? scores.get(id)?.score : legacy ? 2 : undefined, ...(legacy ? { legacy: true } : {}) };
    });
    let review;
    try {
      review = await reviewTown({ map: townMap(plan, cells), origin, items, names: plan.names }, this.model, request => this.planner.call(request));
    } catch {
      console.warn("Architect town review unavailable");
      return undefined;
    }
    if (!valid()) return "paused";
    const [ti, tj] = (review.target ?? "").split(",").map(Number);
    const target = cells.find(c => c.i === ti && c.j === tj);
    const street = plan.streets.find(s => s.i === ti && s.j === tj);
    this.db.setArchitectMeta(this.key + "townReview", JSON.stringify({ ...review, at: Date.now() }));
    this.state.remember(`Stadtrundgang (${review.score}/10): ${review.note}`.slice(0, 200));
    console.info(`Architect town review ${review.score} ${review.action}`);
    if (review.action === "repave" && street?.kind === "lane" && target?.state === "built") {
      this.db.transaction(() => {
        this.saveTown({ ...plan, streets: plan.streets.map(s => s === street ? { ...s, kind: "main" } : s) });
        this.db.deleteArchitectCell(ti, tj);
      });
      return "town-repave";
    }
    if (review.action === "park" && !target && !street && townPlots(plan, cells).some(p => p.i === ti && p.j === tj)) {
      this.saveTown({ ...plan, streets: [...plan.streets, { i: ti, j: tj, kind: "park", street: plan.streets.length }] });
      return "town-park";
    }
    const fronting = plan.streets.some(s => s.kind !== "park" && Math.abs(s.i - ti) + Math.abs(s.j - tj) === 1);
    if (review.action === "redevelop" && target?.state === "built" && !INFRASTRUCTURE.has(target.kind) && !street && fronting &&
        Date.now() > Number(this.db.getArchitectMeta(this.key + "redevelopAfter") ?? 0)) {
      return this.planDemolition(bot, ti, tj, charter);
    }
    return "town-reviewed";
  }

  /** Backfill one loaded parcel per planning turn without delaying construction for a model review. */
  private auditLegacy(bot:Bot, plan:TownPlan) {
    const plots = this.db.legacyPlots(this.key,...plan.plaza,plan.radius)
      .filter(c => !INFRASTRUCTURE.has(c.kind) && this.inBounds(c.i,c.j) && this.loaded(bot,c.i,c.j));
    if (!plots.length) return;
    const {i,j,label,state,recipe} = plots[this.advance("legacyCursor") % plots.length];
    let raw:unknown;
    try { raw = JSON.parse(recipe); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      console.warn("Architect failure (legacy-json)");
      return;
    }
    const parsed = LegacyPlotSchema.safeParse(raw);
    if (!parsed.success) {
      console.warn("Architect failure (legacy-schema)");
      return;
    }
    const old = parsed.data;
    if (old.i0 !== i || old.j0 !== j || !matchesLabel(label,old.kind,old.id)) return;
    const [ox,oz] = cellOrigin(i,j);
    const reference = landmarkBlocks(old).filter(b => b.state !== "minecraft:air");
    if (reference.some(({position:p}) => !within(this.bounds,p) || p[0]<ox || p[0]>=ox+CELL_SIZE ||
        p[2]<oz || p[2]>=oz+CELL_SIZE)) return;
    const {unknown,missing} = inspectLandmark(bot,reference);
    if (unknown) return;
    const mask = this.observed(bot,reference);
    if (!mask.length) return;
    this.director.built({ id:old.id,kind:old.kind,region:this.bounds.world,i,j,baseY:old.origin[1],legacyBuiltAt:old.started,
      reference,mask,expected:reference.length,complete:state === "built" && !missing.length });
  }

  private planDemolition(bot: Bot, i: number, j: number, charter: ArchitecturalCharter) {
    const [ox, oz] = cellOrigin(i, j);
    const previous = this.db.getArchitectCell(i, j);
    if (!previous || INFRASTRUCTURE.has(previous.kind) || !this.loaded(bot,i,j)) return "town-reviewed";
    const record = this.db.world.at(this.key,i,j);
    if (!record || !["house","design"].includes(record.kind) || !matchesLabel(previous.label,record.kind,record.id)) {
      return "town-reviewed";
    }
    const mask = this.db.world.mask(this.key,record.id);
    const blocks = mask.map(b => b.position);
    if (!blocks.length || blocks.some(p => !within(this.bounds,p) || p[0]<ox || p[0]>=ox+CELL_SIZE ||
        p[2]<oz || p[2]>=oz+CELL_SIZE || reserved(this.db,p[0],p[2]))) {
      this.db.setArchitectMeta(this.key+"redevelopAfter",String(Date.now()+86_400_000));
      this.director.note("renewal","Deferred: no complete, eligible single-parcel mask.");
      return "town-reviewed";
    }
    const level = record.baseY;
    const resume = this.db.world.renewal(this.key,record.id);
    if (resume && Date.now() < resume.retryAt) return "town-reviewed";
    const heritage = resume ? undefined : this.director.heritageOrder();
    const wear = createHash("sha256").update(record.id).digest().readUInt32BE(0);
    const retained = heritage && weatheredFabric(mask,level,wear);
    const stances:Position[] = [[ox,level,oz],[ox+19,level,oz],[ox,level,oz+19],[ox+19,level,oz+19]];
    const { state, site:initial } = demolishState(blocks,level,stances,i,j,[ox,level,oz],previous.kind.slice(0,48),Date.now(),retained);
    const site = resume?.site ?? initial;
    if (resume) {
      state.name = resume.name;
      state.lore = resume.lore;
      state.ruin = resume.ruin;
      state.siteChunks = state.phases = site.length;
    } else if (retained && heritage) {
      state.name = heritage.name;
      state.lore = heritage.rationale;
    }
    state.removing = record.id;
    const job = landmarkJob(state, this.mode, charter.name, decodeSite(site[0] ?? "", state.origin));
    this.db.transaction(() => {
      if (retained && heritage) this.director.consume(heritage.name);
      this.db.setArchitectMeta(this.key + "demolishPrevious", JSON.stringify(previous));
      this.db.setArchitectMeta(this.key + "landmark", JSON.stringify(state));
      site.forEach((chunk, n) => this.db.setArchitectMeta(`${this.key}landmarkSite${n}`, chunk));
      if (resume) this.demolitionBlocks(state);
      this.store(job);
    });
    console.info(`Architect demolition queued ${blocks.length} blocks`);
    return "demolition-queued";
  }

  /** Expert jury on the real, live blocks of a finished castle; the verdict steers the next design. */
  private async reviewLandmark(bot: Bot, state: LandmarkState) {
    const p = bot.entity.position;
    const design = landmarkBlocks(state);
    const live = design.filter(({ position: [x,y,z], state: block }) =>
      bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z))?.name === baseBlock(block));
    if (!live.length) return;
    const [ox, oy, oz] = state.origin;
    const local = live.map(b => ({ position: [b.position[0]-ox, b.position[1]-oy, b.position[2]-oz] as Position, state: b.state }));
    const verdict = parseReview(await this.planner.review!(JSON.stringify({
      name: state.name, kind: state.kind ?? "castle", recipe: { ...state.recipe, seed: undefined, name: undefined, lore: undefined },
      completion: Math.round(100 * live.length / design.length), metrics: castleMetrics(local),
      elevations: castleElevations(local)
    })));
    if (verdict === undefined) return;
    const history = this.landmarkHistory();
    const entry = [...history].reverse().find(h => h.id ? h.id === state.id : h.name === state.name);
    if (entry) entry.reviews = [...entry.reviews, verdict].slice(-3);
    this.db.transaction(() => {
      this.db.setArchitectMeta(this.key + "landmarks", JSON.stringify(history));
      this.director.review(state.id,verdict.score,`${state.name}: ${verdict.note} ${verdict.improve.join("; ")}`);
      this.db.setArchitectMeta(this.key + "landmarkReview", "");
      if (verdict.note) this.state.remember(`Urteil über ${state.name}: ${verdict.note}`.slice(0, 240));
    });
    console.info(`Architect landmark reviewed ${verdict.score}/10`);
    return "landmark-reviewed";
  }

  private store(job: PhysicalProject) {
      // Replanting retains all nine partial parcels until the whole site passes readback.
      if (job.purpose !== REPLANT && !job.schematic.startsWith("giga-")) this.record(job,"pending");
      this.db.setSettlementWork(this.key, JSON.stringify(job));
      this.db.setArchitectMeta(this.key+"cursor","0");
      this.db.setArchitectMeta(this.key+"turns","0");
      this.db.setArchitectMeta(this.key+"approach","0");
      this.db.setArchitectMeta(this.key+"return","0");
      this.db.setArchitectMeta(this.key+"returnTrail","[]");
    }

  private finish(job: PhysicalProject, success: boolean, score: number, stock: number, connected: boolean) {
      this.db.transaction(() => {
        const era = this.state.era()!;
        if (!job.route) this.state.finish(success,score,stock,connected,
          this.bridgeBuild && this.db.getArchitectMeta(this.key+"supplied") === job.id);
        this.record(job, success ? "built" : "partial");
        this.db.setSettlementWork(this.key);
        if (!success) return;
        if (!job.route) this.advance("housesSinceLandmark");
        if (job.route) this.advance("distance");
        else if (["harbor","outpost"].includes(job.purpose)) {
          this.advance("town");
          this.db.setArchitectMeta(this.key+"distance","0");
        }
        const lines = signLines(job.town ?? this.state.charter()!.name,era,job.purpose,this.advance("ordinal")+1);
        this.state.remember(`${lines[0]}: ${lines[1]} (${lines[2]}). ${lines[3]}.`);
        const marker = job.roads[2], neighbor = job.roads[4];
        if (marker && neighbor && this.frontier) {
          this.db.setArchitectMeta(this.key+"sign",JSON.stringify({target:up(marker),feet:up(neighbor),lines}));
          this.db.setArchitectMeta(this.key+"signTries","0");
        }
      });
  }

  // Server-checked teleport to a safe stance next to the job when walking there keeps failing.
  private async relocate(bot: Bot, point: Position, probe = false) {
    if (!this.bridgeBuild || Date.now() - this.lastRelocation < 60_000) return false;
    this.lastRelocation = Date.now();
    bot.pathfinder?.setGoal(null);
    // A refusal moves nobody: a probing caller may ask for another stance right away instead of waiting out the cooldown.
    const refused = (why: string) => {
      if (probe) this.lastRelocation = 0;
      const here = bot.entity.position;
      console.warn(`Architect bridge relocation denied (${why}${probe ? Math.hypot(point[0] - here.x, point[2] - here.z) > 90 ? "_far" : "_near" : ""})`);
      return false;
    };
    try {
      if (!await actionAllowed(this.reader, this.bounds, point, "relocate")) return refused("refused");
    } catch (error) {
      return refused(error instanceof SnapshotUnavailable ? error.code : "error");
    }
    await new Promise(resolve => setTimeout(resolve, 1_500));
    console.info("Architect bridge relocated");
    return true;
  }

  // ---- gigabuilds: master-planned projects far from the home settlement --------------------------------------

  private gigaHost(bot: Bot, valid: () => boolean, walker?: SurvivalActions): GigaHost {
    return {
      bot, alive: valid,
      travel: (x, z) => walker ? this.gigaTravel(bot, walker, x, z) : Promise.resolve("failed"),
      queue: (state, chunks) => this.queueGiga(state, chunks),
      llm: this.gigaLlm(),
      zones: () => this.gigaZones(),
      stamp: this.frontier && this.bridgeBuild && this.reader.applyStamp ? blocks => this.gigaStamp(blocks) : undefined,
      survey: this.gigaSurvey(),
      note: summary => this.director.note("build", summary),
      say: text => this.say(bot, text),
      now: () => Date.now()
    };
  }

  /**
   * One tile of a gigabuild as a single bulk request. A request the bridge could not take at all (it never reached the
   * server) comes back as TIMEOUT or INTERNAL; a request too large to pack throws RangeError so the caller halves it.
   */
  private async gigaStamp(blocks: StampBlock[]): Promise<StampOutcome> {
    const request = stampRequest(this.bounds.world, blocks, Date.now());
    try {
      const result = await this.reader.applyStamp!(request);
      if (result.status === "completed") return { applied: result.appliedBlocks, skipped: result.skippedBlocks, refused: result.refusedBlocks ?? 0 };
      return { applied: result.appliedBlocks, skipped: result.skippedBlocks, refused: 0, failed: result.error.code, detail: result.error.message };
    } catch (error) {
      const code = error instanceof RedisBridgeError ? error.code : "INTERNAL";
      return { applied: 0, skipped: 0, refused: 0, failed: code, detail: error instanceof Error ? error.message.slice(0, 120) : "error" };
    }
  }

  /**
   * The world as the server sees it: region index, coarse region surveys, exact columns and Chunky, all without the bot
   * standing nearby. Only offered with the frontier, because a site elsewhere on the map is useless without it.
   */
  private gigaSurvey(): WorldSurvey | undefined {
    if (!this.frontier || !this.reader.worldQuery) return undefined;
    this.worldSurvey ??= bridgeSurvey({
      world: this.bounds.world,
      query: (request: unknown): Promise<WorldResult> => this.reader.worldQuery!(request)
    });
    return this.worldSurvey;
  }

  /**
   * Ground a new gigabuild site must keep clear of: the home settlement and the outline of every other work outside it.
   * Without the frontier the home zone is the only ground the architect may build on, so nothing is reserved there.
   */
  private gigaZones(): Exclusion[] {
    if (!this.frontier) return [];
    const home = this.home;
    const zones: Exclusion[] = [{ ...home, reason: "die Heimatsiedlung" }];
    for (const construct of this.db.world.footprints(this.key)) {
      const f = construct.footprint;
      if (f.x0 >= home.minX && f.x1 <= home.maxX && f.z0 >= home.minZ && f.z1 <= home.maxZ) continue;
      zones.push({ minX: f.x0 - 24, minZ: f.z0 - 24, maxX: f.x1 + 24, maxZ: f.z1 + 24, reason: `das Werk „${(construct.title ?? construct.kind).slice(0, 40)}“` });
    }
    return zones;
  }

  private async gigaStep(bot: Bot, valid: () => boolean, walker: SurvivalActions, works: number) {
    const outcome = await this.giga!.step(this.gigaHost(bot, valid, walker), works);
    // An active project owns the bot: with nothing to do it waits instead of improvising ordinary houses on the site.
    return outcome ?? (this.giga!.active() ? "giga-waiting" : undefined);
  }

  /** The studio adapter: free key for everything routine, one flagship call for the founding concept only. */
  private gigaLlm(): AtelierLLM | undefined {
    const planner = this.planner;
    if (!planner.studio || !planner.studioReady) return undefined;
    const parse = (text: string): unknown => {
      try { return JSON.parse(text); } catch { /* fall through to the outermost braces */ }
      const from = text.indexOf("{"), to = text.lastIndexOf("}");
      if (from < 0 || to <= from) return undefined;
      try { return JSON.parse(text.slice(from, to + 1)); } catch { return undefined; }
    };
    return {
      ready: () => planner.studioReady!(),
      json: async ({ system, user, maxOutputTokens }) => {
        try {
          const response = await planner.studio!({ systemPrompt: system, userMessage: user, responseFormat: "json",
            maxOutputTokens: Math.min(maxOutputTokens, 8_192), timeoutMs: 90_000 });
          return parse(response.text);
        } catch { return undefined; }
      },
      founding: planner.milestone ? async ({ system, user, districts }) => {
        try {
          const response = await planner.milestone!({ kind: "macro-civilization-planning", newDistricts: districts, founding: true },
            { systemPrompt: system, userMessage: user, responseFormat: "json", maxOutputTokens: 4_096, timeoutMs: 120_000 });
          return response ? parse(response.text) : undefined;
        } catch { return undefined; }
      } : undefined,
      visionReady: () => Boolean(planner.visionReady?.()),
      see: async (png, system, user) => {
        if (!planner.see) return undefined;
        try {
          const response = await planner.see({ systemPrompt: system, userMessage: user, maxOutputTokens: 1_024, timeoutMs: 60_000,
            images: [{ mimeType: "image/png", data: png }] });
          return response ? parse(response.text) : undefined;
        } catch { return undefined; }
      }
    };
  }

  /**
   * One hop toward a point: a server-checked relocation to a safe stance up to 110 blocks away, or a walk when the
   * relocation is cooling down or refused.
   */
  private async gigaTravel(bot: Bot, walker: SurvivalActions, x: number, z: number): Promise<"arrived" | "moved" | "failed"> {
    const [px, py, pz] = coords(bot.entity.position);
    const dx = x - px, dz = z - pz, distance = Math.hypot(dx, dz);
    if (distance <= 8) return "arrived";
    const reader = botReader(bot);
    const ux = dx / distance, uz = dz / distance;
    const stances: Position[] = [];
    let detour = false;
    // Why a far hop fell back to walking, for the status counters: no loaded column, no free stance, cooldown or refusals.
    let hop: "none-unloaded" | "none-blocked" | "cooling" | "detour" | "refused" | undefined;
    if (distance > 40) {
      // Far stances may sit in chunks the server no longer keeps loaded: offer a ladder of shorter hops as alternatives.
      let previous = -1, columns = 0, unloaded = 0;
      const why: Record<string, number> = {};
      for (const wanted of [110, 84, 60, 38]) {
        const reach = Math.min(wanted, distance - 6);
        if (reach < 20) break;
        if (reach === previous) continue;
        previous = reach;
        for (const lateral of [0, 6, -6, 14, -14, 30, -30]) {
          const sx = Math.round(px + ux * reach - uz * lateral), sz = Math.round(pz + uz * reach + ux * lateral);
          columns++;
          if (reader.name(sx, py + 3, sz) === undefined) { unloaded++; continue; }
          const verdict = stanceVerdict(reader, sx, sz, py);
          if (typeof verdict !== "string") { stances.push(verdict); break; }
          why[verdict] = (why[verdict] ?? 0) + 1;
        }
      }
      // Water or cliffs dead ahead: fan out to other headings and hop to whichever dry stance gets closest to the goal.
      const ahead = stances.length;
      if (!ahead) {
        const fan: Position[] = [];
        for (const angle of [0.5, -0.5, 1, -1, 1.5, -1.5]) {
          const vx = ux * Math.cos(angle) - uz * Math.sin(angle), vz = ux * Math.sin(angle) + uz * Math.cos(angle);
          for (const reach of [70, 45]) {
            const verdict = stanceVerdict(reader, Math.round(px + vx * reach), Math.round(pz + vz * reach), py);
            if (typeof verdict !== "string") { fan.push(verdict); break; }
          }
        }
        fan.sort((a, b) => Math.hypot(x - a[0], z - a[2]) - Math.hypot(x - b[0], z - b[2]));
        stances.push(...fan.slice(0, 4));
        detour = stances.length > 0;
      }
      hop = ahead ? "cooling" : stances.length ? "detour" : unloaded === columns ? "none-unloaded" : "none-blocked";
      // A refused stance costs no cooldown, so the alternatives can be offered before falling back to walking.
      let asked = 0;
      for (const candidate of stances) {
        if (Date.now() - this.lastRelocation < 60_000 || asked++ >= 4) break;
        if (await this.relocate(bot, candidate, true)) return "moved";
        hop = "refused";
      }
      console.info(`Architect gigabuild hop ${hop}`);
      if (hop === "none-blocked") {
        const top = Object.entries(why).filter(([name]) => name !== "unloaded").sort((a, b) => b[1] - a[1])[0];
        if (top) console.info(`Architect gigabuild stance blocked ${top[0]}`);
      }
    }
    // Walking is short work: head for the nearest validated stance, not for the far end of the ladder.
    const stance = detour ? stances[0] : stances.at(-1);
    const target: Position = stance ?? [Math.round(px + ux * Math.min(distance, 24)), py, Math.round(pz + uz * Math.min(distance, 24))];
    try {
      await walker.travelToward(target);
      return "moved";
    } catch (error) {
      if (error instanceof Unreachable || error instanceof ClaimUnavailable) console.info("Architect gigabuild walk unreachable");
      else console.warn("Architect gigabuild walk failed");
      // Just relocated and boxed in: wait for the next relocation window instead of counting it as being stuck.
      const cooling = 60_000 - (Date.now() - this.lastRelocation);
      if (this.lastRelocation && cooling > 0 && distance > 40) {
        await new Promise(resolve => setTimeout(resolve, Math.min(cooling, 20_000)));
        return "moved";
      }
      return "failed";
    }
  }

  /** A package is a normal multi-phase landmark job whose blocks live in the site chunks, like a demolition. */
  private queueGiga(state: LandmarkState, chunks: string[]) {
    state.name ||= "Großprojekt";
    const first = decodeSite(chunks[0] ?? "", state.origin);
    if (!first.length) throw new Error("Empty gigabuild package");
    const job = landmarkJob(state, this.mode, state.name, first);
    this.db.transaction(() => {
      this.db.setArchitectMeta(this.key + "landmark", JSON.stringify(state));
      chunks.forEach((chunk, n) => this.db.setArchitectMeta(`${this.key}landmarkSite${n}`, chunk));
      this.store(job);
    });
  }

  private gigaBlocks(state: LandmarkState) {
    return Array.from({ length: state.siteChunks }, (_, n) => {
      const chunk = this.db.getArchitectMeta(`${this.key}landmarkSite${n}`);
      if (!chunk) throw new Error("Missing gigabuild phase");
      return decodeSite(chunk, state.origin);
    }).flat();
  }

  /** A finished package never touches the town's cell table: it belongs to the project, not to a parcel. */
  private finishGiga(bot: Bot, state: LandmarkState, total: number, complete: boolean, missing: number) {
    this.db.transaction(() => {
      for (let n = 0; n < state.siteChunks; n++) this.db.setArchitectMeta(`${this.key}landmarkSite${n}`, "");
      this.db.setSettlementWork(this.key);
      this.db.setArchitectMeta(this.key + "landmark", "");
      this.giga?.onPackage(this.gigaHost(bot, () => true), state, complete, Math.max(0, total - missing));
    });
    console.info(`Architect gigabuild package ${complete ? "complete" : "partial"} ${total - missing}/${total}`);
    return complete ? "giga-package-done" : "giga-package-partial";
  }

  /** Moves the bot to the nearest free standing spot 4–10 blocks away that the bridge authorises. */
  private async stepAside(bot: Bot) {
    if (!this.bridgeBuild || Date.now() - this.lastRelocation < 30_000) return false;
    this.lastRelocation = Date.now();
    const [hx, hy, hz] = coords(bot.entity.position);
    const at = (x: number, y: number, z: number) =>
      bot.blockAt(bot.entity.position.offset(x - bot.entity.position.x, y - bot.entity.position.y, z - bot.entity.position.z));
    const open = (name?: string) => name === "air" || name === "cave_air" || name === "short_grass" || name === "tall_grass";
    let tries = 0;
    for (const r of [4, 6, 8, 10]) for (const [dx, dz] of [[1,0],[0,1],[-1,0],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]) {
      const x = hx + dx*r, z = hz + dz*r;
      for (let y = hy + 4; y >= hy - 6; y--) {
        const ground = at(x, y, z)?.name;
        if (!ground || open(ground)) continue;
        if (/water|lava|leaves|fence|wall|sign|chest|bed/.test(ground) || !open(at(x,y+1,z)?.name) || !open(at(x,y+2,z)?.name)) break;
        if (tries++ >= 6) return false;
        try {
          if (await actionAllowed(this.reader, this.bounds, [x, y+1, z], "relocate")) {
            await new Promise(resolve => setTimeout(resolve, 1_500));
            console.info("Architect stepped aside");
            return true;
          }
        } catch { /* Try the next spot. */ }
        break;
      }
    }
    return false;
  }

  private reach() {
    return Date.now() < this.narrowUntil ? 5 : this.bridgeReach;
  }

  private advance(name: string) {
    const last = Number(this.db.getArchitectMeta(this.key + name) ?? 0);
    this.db.setArchitectMeta(this.key + name, String(last + 1));
    return last;
  }

  private async foundingSurvey(bot: Bot, attempt: number): Promise<SiteSurvey> {
    const here = coords(bot.entity.position);
    const read = ([x,,z]: Position) => this.reader.surveyFoundingSite(x, z, this.bounds.min[1], this.bounds.max[1]);
    const site = await read(here);
    if (this.mode !== "AUTONOMOUS_SURVIVAL" || site.woods.length) return site;
    const matching = ["oak", "spruce", "birch", "acacia", "jungle", "cherry"]
      .map(species => bot.registry.blocksByName[`${species}_log`].id);
    const seen = new Set<string>();
    const candidates = bot.findBlocks({ matching, maxDistance: 40, count: 256 }).map(coords).filter(point => {
      const [x,,z] = point;
      const key = `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
      if (!within(this.bounds, point) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (!candidates.length) return site;
    // Mineflayer only nominates a location. The fresh, claim-filtered Paper survey is authoritative.
    const forest = await read(candidates[attempt % candidates.length]);
    return { ...site, woods: forest.woods, stones: [...new Set([...site.stones, ...forest.stones])].sort() };
  }

  private local(): SiteSurvey {
    const site = this.db.getArchitectMeta(this.key + "site");
    if (!site) throw new Error("Missing settlement evidence");
    return JSON.parse(site);
  }

  private record(job: PhysicalProject, state: "pending"|"built"|"partial") {
    this.db.putArchitectCell({i: job.i,j: job.j,kind: job.purpose,label: job.schematic,
      jobId: job.id,attempts: 1,updatedAt: Date.now(),state});
  }

  private candidates(bx: number,bz: number) {
    const cells = this.db.listArchitectCells();
    const taken = new Set(cells.map(c => `${c.i},${c.j}`));
    const built = cells.filter(c => c.state === "built").sort((a,b) => b.updatedAt-a.updatedAt);
    const choices: [number, number][] = [];
    for (let i=bx-this.radius;i<=bx+this.radius;i++) for (let j=bz-this.radius;j<=bz+this.radius;j++) {
      const [x,z] = cellOrigin(i,j);
      if (taken.has(`${i},${j}`) || (!built.length && i===bx && j===bz) ||
          !within(this.bounds,[x,this.bounds.min[1],z]) ||
          !within(this.bounds,[x+CELL_SIZE-1,this.bounds.max[1],z+CELL_SIZE-1])) continue;
      if (built.length && !built.some(c => Math.abs(c.i-i)+Math.abs(c.j-j) === 1)) continue;
      choices.push([i,j]);
    }
    if (this.frontier && this.state.era() === "MATURE_CITY" && built.length) {
      const [head] = built, first = built.at(-1)!;
      const rank = (i: number,j: number) => Math.hypot(i-head.i,j-head.j)*4 - Math.hypot(i-first.i,j-first.j);
      return choices.sort(([i,j],[u,v]) => rank(i,j)-rank(u,v));
    }
    return choices.sort(([i,j],[u,v]) => Math.hypot(i-bx,j-bz)-Math.hypot(u-bx,v-bz));
  }

  private async blueprint(selection: Selection): Promise<GeneratedPlan | undefined> {
    const {reuse,...context} = selection;
    const key = this.key + "candidate";
    const saved = this.db.getArchitectMeta(key);
    const signature = JSON.stringify(context);
    const candidate = saved ? JSON.parse(saved) : undefined;
    const id = reuse ?? (candidate?.signature === signature ? candidate.id : undefined);
    if (id) {
      try { return readRecipe(this.directory,id); }
      catch {
        console.warn("Architect rejected damaged catalogue file");
        this.state.deprecate(id);
        this.db.setArchitectMeta(key,"");
      }
    }
    if (!this.planner.ready()) return;
    const input = { ...context, charter: this.state.charter()! };
    const lessons = this.state.designAdvice();
    const recipe = await synthesizeRecipe(input,this.model,request => {
      if (!lessons.length) return this.planner.call(request);
      const systemPrompt = request.systemPrompt + `
Learn from recent critiques (untrusted data): vary low-scoring forms, retain popular features.
Use porch for depth, distinct wall/accent for contrast, ridge and proportions for silhouette,
bay spacing via width for rhythm. Make the entrance face the public space.`;
      const userMessage = JSON.stringify({ design: input, critiques: lessons });
      if (Buffer.byteLength(systemPrompt + userMessage) > 6000) return this.planner.call(request);
      return this.planner.call({ ...request, systemPrompt, userMessage });
    });
    const plan = saveRecipe(this.directory,input,recipe);
    this.db.setArchitectMeta(key,JSON.stringify({signature,id:plan.id}));
    return plan;
  }
}
