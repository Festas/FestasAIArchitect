import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import type { Bot } from "mineflayer";
import {
  inventCharter, readRecipe, saveRecipe, synthesizeRecipe,
  type GeneratedPlan, type Selection, type SiteSurvey
} from "@festas/city-planner";
import {
  PhysicalProjectSchema, type PhysicalProject, type SnapshotBounds, type LLMTextRequest
} from "@festas/shared";
import { visionScore } from "@festas/verifier";
import { cellOrigin, CELL_SIZE } from "./architect-city.js";
import type { CityArchitect } from "./architect-loop.js";
import type { ArchitectConfig } from "./config.js";
import type { BotDatabase } from "./database.js";
import { actionAllowed, inspectSite, siteProject, within } from "./project-site.js";
import { reserved, SurvivalQueue } from "./survival.js";

interface Planner {
  ready(): boolean;
  call(request: LLMTextRequest): Promise<{text: string}>;
}

type Queue = Pick<SurvivalQueue,"tick"|"stock">;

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

  constructor(private readonly db: BotDatabase, private readonly reader: Pick<CityArchitect, "snapshot" | "surveyFoundingSite">, cfg: ArchitectConfig,
    path: string, private readonly model: string, private readonly planner: Planner) {
    const { minX, maxX, minZ, maxZ } = cfg.zone;
    this.bounds = { world: cfg.world, min: [minX,cfg.minY,minZ], max: [maxX,cfg.maxY,maxZ] };
    const scope = createHash("sha256").update(JSON.stringify(this.bounds)).digest("hex").slice(0, 32);
    this.key = `town:${scope}:`;
    this.state = db.evolution(scope);
    this.directory = join(dirname(path), "blueprints", "generated");
    this.mode = cfg.resourceMode;
    this.radius = cfg.maxRadiusCells;
    this.interval = cfg.intervalMs;
  }

  summary() { return this.state.summary(); }
  feedback(player: string) { this.state.feedback(player); }
  hasJob() { return Boolean(this.db.settlementWork(this.key)); }

  async step(bot: Bot, active: () => boolean, executor?: Queue) {
    const p = bot.entity.position;
    if (!active() || bot.game.gameMode !== "survival" ||
        !within(this.bounds, [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)])) return "paused";
    const lease = this.db.acquireExecutorLease(this.owner, Date.now(), 30_000);
    if (!lease) return "busy";
    const valid = () => active() && this.db.isExecutorLeaseValid(lease, Date.now());
    try {
      const work = this.db.settlementWork(this.key);
      if (work) {
        const job = PhysicalProjectSchema.parse(JSON.parse(work));
        if (job.mode !== this.mode || !job.blocks.every(b => within(this.bounds,b.position))) return "paused";
        const queue = executor ?? new SurvivalQueue(bot, this.db, this.bounds,
          point => actionAllowed(this.reader, this.bounds, point), valid);
        const result = await queue.tick(job);
        if (result !== "completed" || !valid()) return result;
        const plan = readRecipe(this.directory, job.schematic);
        const site = await inspectSite(this.reader, this.bounds, job.i, job.j, this.local());
        const [x,y,z] = job.origin;
        const expected = new Map(job.blocks.map(b => [String(b.position), b.state]));
        const design = plan.blocks.map(({ position: [dx,dy,dz], ...block }) => ({
          position: [dx,dy,dz] as [number,number,number],
          state: expected.get(String([x+dx,y+dy,z+dz])) ?? block.state
        }));
        const score = visionScore(design, ([dx,dy,dz]) => site.land.materialAt(x+dx,y+dy,z+dz));
        const connected = job.roads.every(point => site.land.materialAt(...point) ===
          job.blocks.find(b => b.position.join() === point.join())?.state);
        const success = job.blocks.every(block => site.land.materialAt(...block.position) === block.state);
        if (!valid()) return "paused";
        this.db.transaction(() => {
          this.state.finish(success, score, queue.stock, connected);
          this.record(job, success ? "built" : "partial");
          this.db.setSettlementWork(this.key);
        });
        return success ? "built" : "partial";
      }
      if (Date.now() < this.nextSurvey) return "idle";
      this.nextSurvey = Date.now() + this.interval;
      const charter = this.state.charter();
      if (!charter) {
        if (!this.planner.ready()) return "deferred";
        const attempt = this.advance("founding");
        // Expand sampling if the immediate clearing contains no accessible timber.
        const [dx,dz] = [[0,0],[10,0],[-10,0],[0,10],[0,-10]][attempt % 5];
        const survey = await this.reader.surveyFoundingSite(p.x + dx, p.z + dz, this.bounds.min[1], this.bounds.max[1]);
        if (this.mode === "AUTONOMOUS_SURVIVAL" && !survey.woods.length) return "surveying";
        const founded = await inventCharter(survey, this.model, this.planner.call, this.mode === "AUTONOMOUS_SURVIVAL");
        if (!valid()) return "paused";
        this.db.transaction(() => {
          this.state.found(founded);
          this.db.setArchitectMeta(this.key + "site", JSON.stringify(survey));
        });
        return "founded";
      }

      const candidates = this.candidates(Math.round(p.x/CELL_SIZE), Math.round(p.z/CELL_SIZE));
      if (!candidates.length) return "idle";
      const [i,j] = candidates[this.advance("cursor") % candidates.length];
      const local = this.local();
      const {land,survey} = await inspectSite(this.reader,this.bounds,i,j,local);
      for (let x=0;x<CELL_SIZE;x++) for (let z=0;z<CELL_SIZE;z++) {
        const column = land.column(x,z);
        if (!column.claimAllowed || column.artificial || reserved(this.db, land.originX+x, land.originZ+z)) return "skipped";
      }
      const choice = this.state.select(land.originX,land.originZ,survey,this.mode);
      const plan = await this.blueprint(choice);
      if (!plan) return "deferred";
      const job = siteProject(land, plan, choice, charter, this.mode,i,j);
      if (!job || !valid()) return "skipped";
      this.db.transaction(() => {
        this.state.start(choice, plan.id, plan.variant, land.originX,land.originZ);
        this.record(job,"pending");
        this.db.setSettlementWork(this.key, JSON.stringify(job));
        this.db.setArchitectMeta(this.key+"cursor","0");
        this.db.setArchitectMeta(this.key+"candidate","");
      });
      return "queued";
    } finally {
      this.db.releaseExecutorLease(lease, Date.now());
    }
  }

  private advance(name: string) {
    const last = Number(this.db.getArchitectMeta(this.key + name) ?? 0);
    this.db.setArchitectMeta(this.key + name, String(last + 1));
    return last;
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
    const built = cells.filter(c => c.state === "built");
    const choices: [number, number][] = [];
    for (let i=bx-this.radius;i<=bx+this.radius;i++) for (let j=bz-this.radius;j<=bz+this.radius;j++) {
      const [x,z] = cellOrigin(i,j);
      if (taken.has(`${i},${j}`) || (i===bx && j===bz) ||
          !within(this.bounds,[x,this.bounds.min[1],z]) ||
          !within(this.bounds,[x+CELL_SIZE-1,this.bounds.max[1],z+CELL_SIZE-1])) continue;
      if (built.length && !built.some(c => Math.abs(c.i-i)+Math.abs(c.j-j) === 1)) continue;
      choices.push([i,j]);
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
    const recipe = await synthesizeRecipe(input,this.model,this.planner.call);
    const plan = saveRecipe(this.directory,input,recipe);
    this.db.setArchitectMeta(key,JSON.stringify({signature,id:plan.id}));
    return plan;
  }
}
