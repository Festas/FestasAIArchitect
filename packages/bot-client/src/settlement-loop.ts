import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import type { Bot } from "mineflayer";
import {
  castleElevations, castleMetrics, EXPERT_PRINCIPLES, fallbackCastle, fallbackHouse, generateCastle, generateHouse,
  HOUSE_PLOT, inventCharter, synthesizeHouse, type HouseRecipe, readRecipe, saveRecipe,
  synthesizeCastle, synthesizeRecipe, type CastleRecipe, type GeneratedPlan, type Selection, type SiteSurvey
} from "@festas/city-planner";
import {
  baseBlock, PhysicalProjectSchema, TerrainSnapshotSchema, type ArchitecturalCharter, type PhysicalProject,
  type SnapshotBounds, type LLMTextRequest, type Position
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
import { inspectBatch, nearbyBatch, projectBatchRequest } from "./project-batch.js";
import {
  decodeSite, designOf, encodeSite, houseState, inspectLandmark, LANDMARK_CELLS, landmarkBlocks, landmarkJob, landmarkSign, landmarkSites, landmarkState, parcelOrigin,
  rotationToward, surveyParcel, type LandmarkState
} from "./landmark.js";

interface Planner {
  ready(): boolean;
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

export function designViewKey(scope: string, schematic: string) {
  return createHash("sha256").update(JSON.stringify(["view-v1", scope, schematic])).digest("hex");
}

export class SettlementLoop {
  private readonly bounds: SnapshotBounds;
  private readonly state;
  private readonly key: string;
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
  private placed = -1;

  constructor(private readonly db: BotDatabase, private readonly reader: Pick<CityArchitect, "snapshot" | "surveyFoundingSite"> &
    Partial<Pick<CityArchitect, "applyProjectBatch">>, cfg: ArchitectConfig,
    path: string, private readonly model: string, private readonly planner: Planner,
    private readonly publish?: (payload: string) => Promise<void>) {
    const { minX, maxX, minZ, maxZ } = cfg.zone;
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
  hasJob() { return Boolean(this.db.settlementWork(this.key)); }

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
      if (physical && lease.expiresAtMs - now <= 10_000 && lease.expiresAtMs < started + maxPhysicalTurn) {
        const renewed = this.db.renewExecutorLease(lease, now, Math.min(leaseTtl, started + maxPhysicalTurn - now));
        if (!renewed) return false;
        lease = renewed;
        console.info("Architect physical lease renewed");
        return true;
      }
      return this.db.isExecutorLeaseValid(lease, now);
    };
    try {
      const work = this.db.settlementWork(this.key);
      physical = Boolean(work);
      if (this.publish && Date.now()-this.lastPublication > 60_000) {
        this.lastPublication = Date.now();
        await this.publish(JSON.stringify({ schemaVersion: 1, updatedAt: new Date().toISOString(),
          state: work ? "building" : "planning", project: this.state.era() ?? "survey",
          chronicle: this.state.history() })).catch(() => console.warn("Architect public status unavailable"));
      }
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
          const blocks = job.blocks.filter(b => batch.positions.includes(String(b.position)));
          if (batch.project !== job.id || blocks.length !== batch.positions.length || !blocks.length) {
            this.db.setArchitectMeta(batchKey, "");
            return "bridge-review";
          }
          if (Date.now() < batch.deadline) return "bridge-review";
          const before = batch.positions.map((key,i) => batch.before?.[i]);
          const ordered = batch.positions.map(key => blocks.find(b => String(b.position) === key)!);
          // An unloaded or unavailable readback counts as unknown, so the batch expires instead of looping.
          const outcome = await inspectBatch(this.reader, this.bounds.world, ordered, batch.deadline, before)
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
          if (outcome === "confirmed") {
            this.db.setArchitectMeta(this.key + "supplied", job.id);
            this.db.setArchitectMeta(this.key + "bridgeCursor", "0");
            console.info(`Architect bridge confirmed ${blocks.length}`);
            return "bridge-confirmed";
          }
          if (outcome === "unchanged") console.warn("Architect bridge readback unchanged");
        } else if (job.landmark && !executor) {
          const outcome = this.landmarkProgress(bot, job);
          if (outcome) return outcome;
        }
        if (!pending && this.bridgeBuild && !executor && this.reader.applyProjectBatch && valid()) {
          const cursor = this.key + "bridgeCursor";
          const deniedKey = this.key + "bridgeDenied";
          const saved: { project?: string; retry?: Record<string, number> } =
            JSON.parse(this.db.getArchitectMeta(deniedKey) || "{}");
          const denied = Object.entries(saved.project === job.id ? saved.retry ?? {} : {})
            .filter(([, at]) => at > Date.now());
          const blocks = nearbyBatch(bot, job.blocks, this.advance("bridgeCursor"), p, this.reach(),
            Date.now() < this.singleUntil ? 1 : job.landmark ? 48 : 16, new Set(denied.map(([key]) => key)));
          if (blocks.length) {
            const request = projectBatchRequest(this.bounds.world, job.id, blocks);
            const before = blocks.map(({position: [x,y,z]}) => bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z))?.name)
              .map(name => name === undefined ? undefined : "minecraft:" + name);
            this.db.setArchitectMeta(batchKey, JSON.stringify({
              project: job.id, positions: blocks.map(b => String(b.position)), deadline: Date.parse(request.deadline), before
            }));
            const result = await this.reader.applyProjectBatch(request);
            if (!valid()) return "paused";
            if (result.status === "completed") {
              // The bridge reports completion after the last tick, so the readback may run on the next step.
              this.db.setArchitectMeta(batchKey, JSON.stringify({ project: job.id, positions: blocks.map(b => String(b.position)),
                deadline: Date.now(), before }));
              return "bridge-written";
            }
            console.warn(`Architect build ${result.worldState === "unchanged" ? "deferred" : "partial"} (${result.error.code})`);
            // An older bridge without build.reach rejects distant targets; fall back to arm's length.
            if (result.error.code === "BOUNDS" && this.reach() > 5) this.narrowUntil = Date.now() + 10 * 60_000;
            if (result.error.code === "DENIED" || result.error.code === "CONFLICT") {
              console.warn(`Architect build denied ${result.error.message.toLowerCase().replace(/[^a-z]+/g, "-")
                .replace(/^-+|-+$/g, "").slice(0, 48)}`);
              // Isolate the offending block: retry singly, then park it while its neighbours get built.
              if (blocks.length > 1) this.singleUntil = Date.now() + 5 * 60_000;
              else if (result.worldState === "unchanged" && denied.length < 4096) {
                this.db.setArchitectMeta(deniedKey, JSON.stringify({ project: job.id,
                  retry: Object.fromEntries([...denied, [String(blocks[0].position), Date.now() + 3 * 60_000]]) }));
              }
            }
            if (result.worldState !== "unchanged") return "bridge-review";
            this.db.setArchitectMeta(batchKey, "");
            if (result.error.code === "PAUSED") return "paused";
          } else if (this.db.getArchitectMeta(cursor) !== "0") this.db.setArchitectMeta(cursor, "0");
        }
        const distance = (a: Position, b: Position) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
        const stances = () => job.roads.flatMap(road => {
          const point = walker.roadStance(road);
          return point ? [point] : [];
        })
          .filter(point => distance(point, coords(bot.entity.position)) <= 48);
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
          const positions = [...stances(), ...walker.approachStances(job.origin)];
          const closest = job.blocks.filter(({position: [x,y,z]}) =>
            bot.blockAt(p.offset(x-p.x,y-p.y,z-p.z))?.name === "air")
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
              p.offset(point[0] + .5 - p.x, point[1] - p.y, point[2] + .5 - p.z), this.reach()).length }))
            .filter(candidate => candidate.count > 0)
            .sort((a,b) => b.count - a.count || distance(a.point, here) - distance(b.point, here));
          if (candidates.length) {
            const attempt = this.advance("bridgeTravel");
            if (attempt % 2 === 0) {
              const point = candidates[Math.floor(attempt / 2) % candidates.length].point;
              const arrived = await approach(point) || (distance(point, here) > 8 && await approach(point, false, true));
              if (arrived) return "bridge-approach-arrived";
              console.info("Architect step bridge-approach-unavailable");
              if (await this.relocate(bot, candidates[0].point)) return "bridge-relocated";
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
        if (job.landmark) return "landmark-building";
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
        const site = await inspectSite(this.reader, this.bounds, job.i, job.j, this.local(), true);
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
        this.finish(job, success, score, queue.stock, connected);
        return success ? "built" : "partial";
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

      const pendingReview = this.db.getArchitectMeta(this.key + "landmarkReview");
      if (pendingReview && this.planner.review) {
        const reviewed = await this.reviewLandmark(bot, JSON.parse(pendingReview) as LandmarkState).catch(() => {
          console.warn("Architect landmark review unavailable");
          return undefined;
        });
        if (!valid()) return "paused";
        if (reviewed) return reviewed;
      }
      if (this.bridgeBuild && this.landmarkDue()) {
        const outcome = await this.planLandmark(bot, charter, valid);
        if (outcome) return outcome;
      }
      if (this.bridgeBuild && this.planner.critiqueReady?.() && this.planner.critique) {
        const target = this.state.reviewTarget();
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
              return "reviewed";
            }
          } catch {
            console.warn("Architect step critique-unavailable");
            if (!valid()) return "paused";
          }
        }
      }
      const candidates = this.candidates(Math.round(p.x/CELL_SIZE), Math.round(p.z/CELL_SIZE));
      if (!candidates.length) return "idle";
      const [i,j] = candidates[this.advance("cursor") % candidates.length];
      const local = this.local();
      const {land,survey} = await inspectSite(this.reader,this.bounds,i,j,local);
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
      const plan = await this.blueprint(choice);
      if (!plan) return "deferred";
      const job = siteProject(land, plan, choice, charter, this.mode,i,j,
        reason => console.info(`Architect skipped cell (${reason})`),
        this.bridgeBuild ? advice[0]?.setting ?? "lanterns" : undefined);
      if (!job || !valid()) return "skipped";
      this.db.transaction(() => {
        this.state.start(choice, plan.id, plan.variant, land.originX,land.originZ);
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
    i: number, j: number, ox: number, oz: number, survey: SiteSurvey, town: string): Promise<string> {
    const cells = this.db.listArchitectCells();
    const rotation = rotationToward(i, j, cells, 1);
    const seed = Math.floor(Math.random() * 2_147_483_647);
    const climate = survey.biomes.slice(0, 2).map(b => b.name).join(", ");
    let recipe: HouseRecipe | undefined;
    if (this.planner.ready()) {
      const neighbours = cells.filter(c => c.state === "built" && Math.abs(c.i - i) + Math.abs(c.j - j) <= 2)
        .map(c => c.label).slice(0, 6);
      try {
        recipe = await synthesizeHouse({ settlement: charter.name, climate, identity: charter.identity,
          purpose: choice.purpose, era: choice.era, district: choice.district,
          lessons: this.state.designAdvice().map(a => ({ variant: a.variant, purpose: a.purpose, score: a.score,
            improve: a.improve })), neighbours }, this.model, request => this.planner.call(request));
        recipe = { ...recipe, seed };
        console.info("Architect house designed by model");
      } catch {
        console.warn("Architect house design fallback");
      }
      if (!valid()) return "paused";
    }
    recipe ??= fallbackHouse(seed, choice.purpose, climate, `${charter.name.slice(0, 24)} Haus`);
    const plan = generateHouse(recipe, rotation, choice.purpose);
    const offset = Math.floor((CELL_SIZE - HOUSE_PLOT) / 2);
    const parcel = surveyParcel(bot, plan, ox + offset, oz + offset);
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
    });
    console.info(`Architect house queued ${plan.blocks.length + parcel.blocks.length} blocks`);
    return "house-queued";
  }

  private landmarkDue() {
    if (this.db.getArchitectMeta(this.key + "landmark")) return false;
    if (Number(this.db.getArchitectMeta(this.key + "landmarkRetryAt") ?? 0) > Date.now()) return false;
    const count = Number(this.db.getArchitectMeta(this.key + "landmarkCount") ?? 0) +
      Number(this.db.getArchitectMeta(this.key + "landmarkPartial") ?? 0);
    const houses = this.db.listArchitectCells().filter(c => c.state === "built" && c.kind !== "landmark").length;
    return count === 0 ? houses >= 1 : Number(this.db.getArchitectMeta(this.key + "housesSinceLandmark") ?? 0) >= 3;
  }

  private landmarkHistory(): { name: string; recipe: CastleRecipe; reviews: LandmarkReview[] }[] {
    try { return JSON.parse(this.db.getArchitectMeta(this.key + "landmarks") ?? "[]"); } catch { return []; }
  }

  /** Design (model or deterministic), site, claim-check and queue a castle as phased bridge jobs. */
  private async planLandmark(bot: Bot, charter: ArchitecturalCharter, valid: () => boolean): Promise<string | undefined> {
    const recipeKey = this.key + "landmarkRecipe";
    let recipe: CastleRecipe | undefined;
    try { recipe = JSON.parse(this.db.getArchitectMeta(recipeKey) || "null") ?? undefined; } catch { recipe = undefined; }
    const history = this.landmarkHistory();
    if (!recipe) {
      const local = this.local();
      const seed = Math.floor(Math.random() * 2_147_483_647);
      if (this.planner.architectReady?.() && this.planner.architect) {
        try {
          recipe = await synthesizeCastle({
            settlement: charter.name, climate: local.biomes.slice(0, 3).map(b => b.name).join(", "),
            identity: charter.identity, materials: [...local.woods, ...local.stones].slice(0, 12),
            lessons: history.flatMap(h => h.reviews).slice(-6)
              .map(r => ({ score: r.score, improve: r.improve.join("; ").slice(0, 240), note: r.note })),
            principles: EXPERT_PRINCIPLES,
            previous: history.slice(-4).map(h => `${h.recipe.palette}/${h.recipe.roof}/${h.recipe.towerShape}/${h.recipe.towerRoof}/${h.recipe.keep.roof}`)
          }, "architect", request => this.planner.architect!(request));
          recipe = { ...recipe, seed };
          console.info("Architect landmark designed by model");
        } catch {
          console.warn("Architect landmark design fallback");
        }
        if (!valid()) return "paused";
      }
      recipe ??= fallbackCastle(seed, `Burg ${charter.name}`.slice(0, 48), local.biomes[0]?.name ?? "");
      this.db.setArchitectMeta(recipeKey, JSON.stringify(recipe));
    }
    const badKey = this.key + "landmarkBad";
    const bad = new Set<string>(JSON.parse(this.db.getArchitectMeta(badKey) ?? "[]"));
    const cells = this.db.listArchitectCells();
    let best: { i0: number; j0: number; rotation: 0 | 90 | 180 | 270; ox: number; oz: number; y: number;
      blocks: PhysicalProject["blocks"] } | undefined;
    const reasons: string[] = [];
    for (const [i0, j0] of landmarkSites(cells, bad).slice(0, 6)) {
      const rotation = rotationToward(i0, j0, cells);
      const plan = generateCastle(recipe, rotation);
      const [ox, oz] = parcelOrigin(i0, j0, plan);
      if (!within(this.bounds, [ox, this.bounds.min[1], oz]) ||
          !within(this.bounds, [ox + plan.width - 1, this.bounds.max[1], oz + plan.depth - 1])) {
        bad.add(`${i0},${j0}`);
        continue;
      }
      const parcel = surveyParcel(bot, plan, ox, oz);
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
    const plan = generateCastle(recipe, best.rotation);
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
    const state = landmarkState(recipe, best.rotation, best.i0, best.j0, origin, site.length);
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
    const phase = inspectLandmark(bot, job.blocks);
    if (phase.unknown) return;
    const placed = job.blocks.length - phase.missing.length;
    const key = this.key + "landmarkProgress";
    const saved: { id?: string; placed?: number; at?: number } = JSON.parse(this.db.getArchitectMeta(key) || "{}");
    const now = Date.now();
    if (saved.id !== job.id || placed > (saved.placed ?? -1)) {
      this.db.setArchitectMeta(key, JSON.stringify({ id: job.id, placed, at: now }));
      if (placed !== this.placed) {
        this.placed = placed;
        console.info(`Architect progress ${placed}/${job.blocks.length} landmark ${job.landmark!.phase + 1}/${job.landmark!.phases}`);
      }
      if (placed < job.blocks.length) return;
    } else if (placed < job.blocks.length && now - (saved.at ?? now) < 15 * 60_000) return;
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
        // A missing platform phase is skipped; the castle phases still follow.
        next.phase = next.siteChunks;
      }
      this.db.transaction(() => {
        this.db.setArchitectMeta(this.key + "landmark", JSON.stringify(next));
        this.db.setArchitectMeta(`${this.key}landmarkSite${state.phase}`, "");
        this.db.setSettlementWork(this.key);
        this.store(landmarkJob(next, this.mode, job.town ?? state.name, site));
      });
      return "landmark-phase";
    }
    // Revisit earlier stalled phases after adjacent blocks have provided support.
    const final = inspectLandmark(bot, landmarkBlocks(state));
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
    const complete = final.missing.length === 0 && final.unknown === 0;
    if (state.kind === "house") return this.finishHouse(state, job, complete, final.missing.length);
    const era = this.state.era() ?? "EARLY_VILLAGE";
    const sign = landmarkSign(state);
    const name = state.name.replace(/[^A-Za-z0-9ÄÖÜäöüß -]/g, "").trim();
    this.db.transaction(() => {
      const ordinal = this.advance(complete ? "landmarkCount" : "landmarkPartial") + 1;
      for (let a = 0; a < LANDMARK_CELLS; a++) for (let b = 0; b < LANDMARK_CELLS; b++) {
        this.db.putArchitectCell({ i: state.i0 + a, j: state.j0 + b, kind: "landmark", label: job.schematic, jobId: job.id,
          attempts: 1, updatedAt: Date.now(), state: complete ? "built" : "partial" });
      }
      this.db.setSettlementWork(this.key);
      this.db.setArchitectMeta(this.key + "landmark", "");
      this.db.setArchitectMeta(this.key + "housesSinceLandmark", "0");
      this.db.setArchitectMeta(this.key + "landmarkReview", JSON.stringify(state));
      this.db.setArchitectMeta(this.key + "landmarks", JSON.stringify([...this.landmarkHistory(),
        { name: state.name, recipe: state.recipe, reviews: [] }].slice(-12)));
      this.state.remember(`${state.name} ${complete ? "vollendet" : "teilweise errichtet"}: ${state.lore}`.slice(0, 240));
      if (this.frontier && complete) {
        const lines = [name.slice(0, 15) || "Burg", name.slice(15, 30) || `Wahrzeichen ${ordinal}`,
          era.replaceAll("_", " ").slice(0, 15), "Erbaut vom KI"];
        this.db.setArchitectMeta(this.key+"sign",JSON.stringify({ target: sign.target, feet: sign.feet, lines }));
        this.db.setArchitectMeta(this.key+"signTries","0");
      }
    });
    if (!complete) {
      console.warn(`Architect landmark partial (${final.missing.length} missing, ${final.unknown} unknown)`);
      return "landmark-partial";
    }
    console.info(`Architect landmark built ${state.name.replace(/[^A-Za-z0-9 -]/g, "")}`);
    return "landmark-built";
  }

  private finishHouse(state: LandmarkState, job: PhysicalProject, complete: boolean, missing: number) {
    const plan = designOf(state);
    const purpose = state.purpose ?? "residence";
    const variant = "variant" in plan ? plan.variant : state.name;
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
      const lines = signLines(job.town ?? this.state.charter()!.name, era, purpose, this.advance("ordinal") + 1);
      lines[1] = state.name.replace(/[^A-Za-z0-9ÄÖÜäöüß -]/g, "").slice(0, 15) || lines[1];
      this.state.remember(`${lines[0]}: ${state.name} (${lines[2]}), ${variant}.`.slice(0, 200));
      if (this.frontier) {
        const sign = landmarkSign(state);
        this.db.setArchitectMeta(this.key + "sign", JSON.stringify({ target: sign.target, feet: sign.feet, lines }));
        this.db.setArchitectMeta(this.key + "signTries", "0");
      }
    });
    console.info(`Architect house ${complete ? "built" : "partial"} ${variant}`);
    return complete ? "built" : "partial";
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
      name: state.name, recipe: { ...state.recipe, seed: undefined, name: undefined, lore: undefined },
      completion: Math.round(100 * live.length / design.length), metrics: castleMetrics(local),
      elevations: castleElevations(local)
    })));
    if (verdict === undefined) return;
    const history = this.landmarkHistory();
    const entry = [...history].reverse().find(h => h.name === state.name);
    if (entry) entry.reviews = [...entry.reviews, verdict].slice(-3);
    this.db.transaction(() => {
      this.db.setArchitectMeta(this.key + "landmarks", JSON.stringify(history));
      this.db.setArchitectMeta(this.key + "landmarkReview", "");
      if (verdict.note) this.state.remember(`Urteil über ${state.name}: ${verdict.note}`.slice(0, 240));
    });
    console.info(`Architect landmark reviewed ${verdict.score}/10`);
    return "landmark-reviewed";
  }

  private store(job: PhysicalProject) {
      this.record(job,"pending");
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
  private async relocate(bot: Bot, point: Position) {
    if (!this.bridgeBuild || Date.now() - this.lastRelocation < 60_000) return false;
    this.lastRelocation = Date.now();
    bot.pathfinder?.setGoal(null);
    try {
      if (!await actionAllowed(this.reader, this.bounds, point, "relocate")) return false;
    } catch {
      console.warn("Architect bridge relocation denied");
      return false;
    }
    await new Promise(resolve => setTimeout(resolve, 1_500));
    console.info("Architect bridge relocated");
    return true;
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
