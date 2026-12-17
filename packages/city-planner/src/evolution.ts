import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ArchitecturalCharterSchema, type ArchitecturalCharter, type SettlementEra } from "@festas/shared";
import { collision, validateState } from "./block-states.js";
import {
  chooseCatalogueEntry, nextSettlementEra, type CatalogueCandidate, type SettlementMilestones, type SiteSurvey
} from "./settlement.js";

const critique = z.strictObject({
  schemaVersion: z.literal(1), score: z.int().min(1).max(10),
  improve: z.enum(["depth", "contrast", "silhouette", "rhythm", "variety"]),
  setting: z.enum(["lanterns", "courtyard", "avenue"])
});

export interface Selection {
  era: SettlementEra;
  district: string;
  purpose: string;
  palette: string[];
  avoid: string[];
  reuse?: string;
}

function districtFor(era: SettlementEra, site: SiteSurvey): string {
  if (era === "PIONEER_CAMP") return "Camp: founding and supplies";
  const biome = site.biomes[0]?.name.replace("minecraft:", "").replaceAll("_", " ") ?? "inland";
  if (site.waterPercent >= 15) return `${biome} waterfront: trade and storage`;
  if (site.elevation.max - site.elevation.min >= 5) return `${biome} terraces: workshops and stonecraft`;
  if (site.woods.length) return `${biome} grove: homes and woodworking`;
  return `${biome} commons: housing and civic services`;
}

function purposeFor(era: SettlementEra, milestones: SettlementMilestones, site: SiteSurvey): string {
  if (!milestones.hasDepot) return "starter_depot";
  const steep = site.elevation.max - site.elevation.min >= 5;
  if (!milestones.hasWorkshop && (steep || era !== "PIONEER_CAMP")) return "workshop";
  if (era === "GROWING_TOWN" && !milestones.hasCivicBuilding && (!steep || milestones.completedBuildings >= 15)) return "civic";
  if (site.waterPercent >= 15) return "warehouse";
  if (steep || (!site.woods.length && site.stones.length)) return "workshop";
  return "residence";
}

function localPreference(name: string, site: SiteSurvey): number {
  if (site.waterPercent >= 15) return name.endsWith("_log") ? 2 : name.endsWith(":cobblestone") ? 1 : 0;
  if (site.elevation.max - site.elevation.min >= 5) return /_log|_planks/.test(name) ? 0 : 2;
  if (site.woods.includes(name.replace(/_planks$/, "_log"))) return 2;
  return site.stones.includes(name) ? 1 : 0;
}

function fullCube(name: string) {
  const shape = collision(validateState(name));
  return shape.length === 1 && shape[0].join(",") === "0,0,0,1,1,1";
}

export class Evolution {
  constructor(private readonly db: DatabaseSync, private readonly scope: string) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS settlement_state (
        scope TEXT PRIMARY KEY, charter TEXT NOT NULL, era TEXT NOT NULL, milestones TEXT NOT NULL,
        active TEXT
      );
      CREATE TABLE IF NOT EXISTS settlement_lore (
        entry INTEGER PRIMARY KEY, scope TEXT NOT NULL, at TEXT NOT NULL, summary TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS lore_recent ON settlement_lore(scope, entry);
      CREATE TABLE IF NOT EXISTS districts (
        scope TEXT NOT NULL, era TEXT NOT NULL, district TEXT NOT NULL, palette TEXT NOT NULL,
        PRIMARY KEY(scope,era,district)
      );
      CREATE TABLE IF NOT EXISTS blueprint_metrics (
        scope TEXT NOT NULL, id TEXT NOT NULL, era TEXT NOT NULL, district TEXT NOT NULL,
        purpose TEXT NOT NULL, palette TEXT NOT NULL, variant TEXT NOT NULL, deprecated INTEGER NOT NULL DEFAULT 0,
        successful_builds INTEGER NOT NULL DEFAULT 0, failed_builds INTEGER NOT NULL DEFAULT 0,
        vision_score REAL NOT NULL DEFAULT 0, low_scores INTEGER NOT NULL DEFAULT 0,
        positive_feedback INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(scope,id)
      );
      CREATE TABLE IF NOT EXISTS city_chronicle (
        project INTEGER PRIMARY KEY, scope TEXT NOT NULL, id TEXT NOT NULL, x INTEGER NOT NULL, z INTEGER NOT NULL,
        success INTEGER NOT NULL, vision REAL NOT NULL, connected INTEGER NOT NULL, stock INTEGER NOT NULL, finished_at INTEGER NOT NULL,
        FOREIGN KEY(scope,id) REFERENCES blueprint_metrics(scope,id)
      );
      CREATE INDEX IF NOT EXISTS evolution_uses ON city_chronicle(scope,id);
      CREATE TABLE IF NOT EXISTS design_reviews (
        scope TEXT NOT NULL, id TEXT NOT NULL, reviewed_at INTEGER NOT NULL, verdict TEXT NOT NULL,
        PRIMARY KEY(scope,id), FOREIGN KEY(scope,id) REFERENCES blueprint_metrics(scope,id)
      );
      CREATE TABLE IF NOT EXISTS evolution_feedback (
        project INTEGER NOT NULL REFERENCES city_chronicle(project), player TEXT NOT NULL,
        PRIMARY KEY(project,player)
      );
    `);
  }

  private atomic(write: () => void) {
    this.db.exec("SAVEPOINT evolution_write");
    try {
      write();
      this.db.exec("RELEASE evolution_write");
    } catch (error) {
      this.db.exec("ROLLBACK TO evolution_write; RELEASE evolution_write");
      throw error;
    }
  }

  private state() {
    const row = this.db.prepare("SELECT * FROM settlement_state WHERE scope=?").get(this.scope);
    if (!row) return;
    return {
      charter: ArchitecturalCharterSchema.parse(JSON.parse(String(row.charter))),
      era: row.era as SettlementEra,
      active: row.active ? JSON.parse(String(row.active)) as { id: string; x: number; z: number; purpose: string; district: string } : undefined,
      milestones: JSON.parse(String(row.milestones)) as SettlementMilestones
    };
  }

  charter(): ArchitecturalCharter | undefined { return this.state()?.charter; }
  era() { return this.state()?.era; }

  remember(summary: string) {
    this.db.prepare("INSERT INTO settlement_lore(scope,at,summary) VALUES (?,?,?)")
      .run(this.scope, new Date().toISOString(), summary.slice(0, 200));
  }

  history() {
    return this.db.prepare("SELECT at,summary FROM settlement_lore WHERE scope=? ORDER BY entry DESC LIMIT 5")
      .all(this.scope).map(row => ({ at: String(row.at), summary: String(row.summary) }));
  }

  found(charter: ArchitecturalCharter): void {
    const milestones: SettlementMilestones = {
      completedBuildings: 0, connectedBuildings: 0, stockedMaterials: 0,
      hasDepot: false, hasWorkshop: false, hasCivicBuilding: false
    };
    this.db.prepare("INSERT INTO settlement_state(scope,charter,era,milestones) VALUES (?,?,'PIONEER_CAMP',?) ON CONFLICT(scope) DO NOTHING")
      .run(this.scope, JSON.stringify(ArchitecturalCharterSchema.parse(charter)), JSON.stringify(milestones));
  }

  summary(): string | undefined {
    const state = this.state();
    if (!state) return;
    const { charter, era, milestones } = state;
    const latest = state.active ?? this.db.prepare(`SELECT district,purpose FROM city_chronicle
      JOIN blueprint_metrics USING(scope,id) WHERE scope=? AND success=1
      ORDER BY project DESC LIMIT 1`).get(this.scope);
    const project = latest ? ` ${state.active ? "Building" : "Completed"}: ${latest.purpose} (${latest.district}).` : "";
    return `${charter.name} (${era}). ${charter.identity} ${charter.siteRationale} ` +
      `${milestones.completedBuildings} buildings, ${milestones.connectedBuildings} connected.${project}`;
  }

  reviewTarget() {
    const row = this.db.prepare(`SELECT m.id, purpose, variant, vision_score, positive_feedback
      FROM blueprint_metrics m LEFT JOIN design_reviews USING(scope,id)
      WHERE m.scope=? AND successful_builds>0 AND deprecated=0 AND (reviewed_at IS NULL OR reviewed_at<?)
      ORDER BY reviewed_at, positive_feedback DESC, m.rowid DESC LIMIT 1`).get(this.scope, Date.now()-7*86_400_000);
    if (row) return { id: String(row.id), purpose: String(row.purpose), variant: String(row.variant),
      fidelity: Number(row.vision_score), likes: Number(row.positive_feedback) };
  }

  review(id: string, verdict: unknown) {
    const checked = critique.parse(verdict);
    this.db.prepare(`INSERT INTO design_reviews VALUES (?,?,?,?) ON CONFLICT(scope,id)
      DO UPDATE SET reviewed_at=excluded.reviewed_at, verdict=excluded.verdict`)
      .run(this.scope, id, Date.now(), JSON.stringify(checked));
  }

  /** Critic score (1..10) and player likes per design id; unreviewed designs are absent. */
  scores(ids: readonly string[]) {
    const result = new Map<string, { score: number; likes: number }>();
    const query = this.db.prepare(`SELECT verdict, positive_feedback FROM design_reviews
      JOIN blueprint_metrics USING(scope,id) WHERE scope=? AND id=?`);
    for (const id of ids) {
      const row = query.get(this.scope, id);
      if (!row) continue;
      try {
        result.set(id, { score: critique.parse(JSON.parse(String(row.verdict))).score, likes: Number(row.positive_feedback) });
      } catch { /* A malformed verdict simply does not count. */ }
    }
    return result;
  }

  designAdvice() {
    return this.db.prepare(`SELECT variant, purpose, positive_feedback, verdict FROM design_reviews
      JOIN blueprint_metrics USING(scope,id) WHERE scope=? AND deprecated=0 ORDER BY reviewed_at DESC LIMIT 4`)
      .all(this.scope).map(row => ({ variant: String(row.variant), purpose: String(row.purpose),
        likes: Number(row.positive_feedback), ...critique.parse(JSON.parse(String(row.verdict))) }));
  }

  select(x: number, z: number, survey: SiteSurvey, mode: "HYBRID_DEPOT" | "AUTONOMOUS_SURVIVAL"): Selection {
    const state = this.state();
    if (!state) throw new Error("Settlement not founded");
    const { charter, era, milestones } = state;
    const district = districtFor(era, survey);
    const purpose = purposeFor(era, milestones, survey);
    const { primary, accent, road } = charter.eraPalettes[era];
    const early = mode === "AUTONOMOUS_SURVIVAL" && (era === "PIONEER_CAMP" || era === "EARLY_VILLAGE");
    const palette = [...new Set([...primary, ...accent, road])].filter(name =>
      fullCube(name) && (!early || /(?:_planks|_log|:cobblestone)$/.test(name)));
    if (!palette.length) throw new Error("No eligible full cubes in charter palette");
    if (era !== "PIONEER_CAMP") {
      const saved = this.db.prepare("SELECT palette FROM districts WHERE scope=? AND era=? AND district=?")
        .get(this.scope, era, district);
      if (saved) {
        const order: string[] = JSON.parse(String(saved.palette));
        palette.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      } else {
        palette.sort((a, b) => localPreference(b, survey) - localPreference(a, survey));
      }
    }

    const entries = this.db.prepare(`
      SELECT id, era, district AS districtId, purpose, palette, deprecated, variant,
        successful_builds AS successfulBuilds, failed_builds AS failedBuilds,
        vision_score AS visionScore, positive_feedback AS positiveFeedback, json_extract(verdict,'$.score') AS aesthetic,
        MIN((x-?)*(x-?)+(z-?)*(z-?)) AS distanceSquared
      FROM blueprint_metrics JOIN city_chronicle USING(scope,id) LEFT JOIN design_reviews USING(scope,id)
      WHERE scope=? GROUP BY id
      ORDER BY MAX(project) DESC`).all(x, x, z, z, this.scope);
    const avoidVariants = new Set(entries
      .filter(row => Number(row.distanceSquared) < 48 ** 2 || row.deprecated ||
        (row.aesthetic != null && Number(row.aesthetic) < 6 && !row.positiveFeedback))
      .map(row => String(row.variant)));
    const currentPalette = JSON.stringify(palette);
    const candidates: CatalogueCandidate[] = entries.filter(row =>
      row.palette === currentPalette && !avoidVariants.has(String(row.variant))
    ).map(row => ({
      id: String(row.id), era: row.era as SettlementEra, districtId: String(row.districtId), purpose: String(row.purpose),
      successfulBuilds: Number(row.successfulBuilds), failedBuilds: Number(row.failedBuilds), visionScore: Number(row.visionScore),
      positiveFeedback: Number(row.positiveFeedback), deprecated: Boolean(row.deprecated),
      nearestUseDistance: Math.sqrt(Number(row.distanceSquared))
    }));
    const choice = chooseCatalogueEntry(candidates, { era, districtId: district, purpose });
    const avoid = [...avoidVariants].slice(0, 12);
    return { era, district, purpose, palette, avoid, ...(choice.kind === "reuse" ? { reuse: choice.id } : {}) };
  }

  start(selection: Selection, id: string, variant: string, x: number, z: number): void {
    this.atomic(() => {
      const { era, district, purpose } = selection;
      const palette = JSON.stringify(selection.palette);
      const active = JSON.stringify({ id, x, z, purpose, district });
      const update = this.db.prepare("UPDATE settlement_state SET active=? WHERE scope=? AND era=? AND active IS NULL")
        .run(active, this.scope, era);
      if (!update.changes) throw new Error("Stale settlement era or active project");
      if (era !== "PIONEER_CAMP") {
        this.db.prepare("INSERT INTO districts VALUES (?,?,?,?) ON CONFLICT DO NOTHING")
          .run(this.scope, era, district, palette);
      }
      this.db.prepare(`INSERT INTO blueprint_metrics(scope,id,era,district,purpose,palette,variant)
        VALUES (?,?,?,?,?,?,?) ON CONFLICT(scope,id) DO NOTHING`).run(this.scope, id, era, district, purpose, palette, variant);
      const result = this.db.prepare(`SELECT 1 FROM blueprint_metrics
        WHERE scope=? AND id=? AND era=? AND district=? AND purpose=? AND palette=? AND variant=? AND deprecated=0`)
        .get(this.scope, id, era, district, purpose, palette, variant);
      if (!result) throw new Error("Incompatible or deprecated catalogue entry");
    });
  }

  finish(success: boolean, vision: number, stock: number, connected: boolean, suppliedByBridge = false): void {
    this.atomic(() => {
      const state = this.state();
      if (!state?.active) return;
      const { active, era, milestones } = state;
      if (!(vision >= 0 && vision <= 1) || !Number.isSafeInteger(stock) || stock < 0) throw new Error("Invalid project metrics");
      this.db.prepare(`INSERT INTO city_chronicle(scope,id,x,z,success,vision,stock,connected,finished_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(this.scope, active.id, active.x, active.z, Number(success), vision, stock,
          Number(success && connected), Date.now());
      this.db.prepare(`UPDATE blueprint_metrics SET
        vision_score=(vision_score*(successful_builds+failed_builds)+$vision)/(successful_builds+failed_builds+1),
        successful_builds=successful_builds+$success, failed_builds=failed_builds+$failed, low_scores=low_scores+$low,
        deprecated=deprecated OR failed_builds+$failed>=2 OR low_scores+$low>=2 WHERE scope=$scope AND id=$id`)
        .run({ vision, success: Number(success), failed: Number(!success), low: Number(vision < 0.8),
          scope: this.scope, id: active.id });
      if (!success) {
        this.db.prepare("UPDATE settlement_state SET active=NULL WHERE scope=?").run(this.scope);
        return;
      }
      milestones.completedBuildings++;
      if (connected) milestones.connectedBuildings++;
      milestones.stockedMaterials = stock;
      milestones.hasDepot ||= active.purpose === "starter_depot";
      milestones.hasWorkshop ||= active.purpose === "workshop";
      milestones.hasCivicBuilding ||= active.purpose === "civic";
      this.db.prepare("UPDATE settlement_state SET active=NULL,era=?,milestones=? WHERE scope=?")
        .run(nextSettlementEra(era, milestones, suppliedByBridge), JSON.stringify(milestones), this.scope);
    });
  }

  feedback(player: string): void {
    const name = player.trim().toLowerCase();
    if (!name) return;
    const key = createHash("sha256").update(JSON.stringify([this.scope, name])).digest("hex");
    this.atomic(() => {
      const row = this.db.prepare(`INSERT INTO evolution_feedback SELECT project,? FROM city_chronicle
        WHERE scope=? AND success=1 ORDER BY project DESC LIMIT 1 ON CONFLICT DO NOTHING RETURNING project`).get(key, this.scope);
      if (row) this.db.prepare(`UPDATE blueprint_metrics SET positive_feedback=positive_feedback+1
        WHERE scope=? AND id=(SELECT id FROM city_chronicle WHERE project=?)`).run(this.scope, row.project);
    });
  }

  deprecate(id: string): void {
    this.db.prepare("UPDATE blueprint_metrics SET deprecated=1 WHERE scope=? AND id=?").run(this.scope, id);
  }
}
