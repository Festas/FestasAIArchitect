import { randomUUID } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import type { Bot } from "mineflayer";
import {
  fitPlan, gateKits, Heightfield, kitFit, MasterPlanSchema, planBounds, PlanRaster, reviewPlan, revisePlan, scoreSite, siteShares, describeShares,
  type Bounds, type FitReport, type MasterPlan, type V2
} from "@festas/masterplan";
import type { Position } from "@festas/shared";
import type { ConstructFootprint } from "@festas/world-brain";
import type { BotDatabase } from "../database.js";
import { encodeSite, type GigaRecipe, type LandmarkState } from "../landmark.js";
import { CELL_SIZE } from "../architect-city.js";
import { conceive, GOOD_ENOUGH, MAX_ROUNDS, MIN_ROUNDS, reviseRound, seeRound, type AtelierLLM, type Experience } from "./atelier.js";
import { buildPackage, makeTiles, pickTile, setTile, splitRect, tally, tileCenter, tileRect } from "./packages.js";
import { botReader, scanArea } from "./read.js";
import { findRoute, routeBlocker } from "./route.js";
import { SEEK_DEFAULTS, SiteSeeker, type SeekConfig, type SeekResult } from "./seek.js";
import { denialSlug, STAMP_SOFT_MAX, stampTile, tileSettled, type StampOutcome } from "./stamp.js";
import { RegionCache, type WorldSurvey } from "./survey.js";
import { emptyLessons, emptyMeta, parseMeta, TILE, type GigaLessons, type GigaMeta } from "./types.js";
import { around, corridor, rectGap, touching, type Exclusion } from "./zones.js";
import type { StampBlock } from "@festas/shared";

export interface GigaConfig {
  /** Settlement works that must exist before the first gigabuild is founded. */
  minWorks: number;
  /** Rest between two projects. */
  cooldownMs: number;
  /** How far from where it stands the architect looks for a site (the physical tour; the world map reaches `macroReach`). */
  minDistance: number;
  maxDistance: number;
  /** Half-width of the surveyed square around a site; plans never exceed it. */
  scanRadius: number;
  /** How far from home the world map may place a site. */
  macroReach: number;
  /** Overrides for the world-map site search (the number of places it weighs, the size of its slices). */
  seek?: Partial<SeekConfig>;
}
export const GIGA_DEFAULTS: GigaConfig = {
  minWorks: 6, cooldownMs: 3 * 3_600_000, minDistance: 380, maxDistance: 900, scanRadius: 270, macroReach: SEEK_DEFAULTS.reach
};

/** Side of a build tile when the bridge stamps whole tiles at once; the walking builder keeps the smaller TILE. */
export const STAMP_TILE = 64;
/** A step builds tiles until it has used this much time or built this many. */
const STAMP_STEP_MS = 30_000;
const STAMP_STEP_TILES = 3;

export interface GigaHost {
  bot: Bot;
  alive(): boolean;
  /** Move toward a point in the world (walking or a server-checked hop). */
  travel(x: number, z: number): Promise<"arrived" | "moved" | "failed">;
  /** Make a prepared package the current physical job. */
  queue(state: LandmarkState, chunks: string[]): void;
  /** Bulk writer: the bridge applies the blocks in the given order without the bot standing near. Absent when the bridge cannot stamp. */
  stamp?(blocks: StampBlock[]): Promise<StampOutcome>;
  /** The server's survey of the whole world (map, columns, chunk pre-generation). Absent when the bridge cannot answer it. */
  survey?: WorldSurvey;
  llm?: AtelierLLM;
  /** Ground that belongs to something else (the home settlement, works built elsewhere): sites keep clear of it. */
  zones?(): Exclusion[];
  note(summary: string): void;
  say(text: string): void;
  now(): number;
}

interface Loaded { hf?: Heightfield; plan?: MasterPlan; raster?: PlanRaster; stamp: number }

const pack = (text: string) => deflateSync(Buffer.from(text), { level: 6 }).toString("base64");
const unpack = (text: string) => inflateSync(Buffer.from(text, "base64")).toString("utf8");
export const packPlan = (plan: MasterPlan) => pack(JSON.stringify(plan));
export const unpackPlan = (text: string) => MasterPlanSchema.parse(JSON.parse(unpack(text)));

const planarDistance = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);
/** Bearings (radians off the straight line to the goal) a road stretch tries first, and the further ones it falls back on. */
const LEG_FAN = [0, 0.35, -0.35, 0.7, -0.7] as const;
const LEG_SIDE_FAN = [1.05, -1.05, 1.4, -1.4] as const;
/** A stretch that needs the fallback must end at least this many blocks closer to the goal than it starts. */
export const LEG_PROGRESS = 10;
/** Longest open water a last-resort stretch bridges in one go, in blocks; beyond that the road is given up. */
export const LEG_VIADUCT = 120;
/**
 * Version of the road router: 1 before the viaduct, 2 with it. Raise it when the router learns to get past something it
 * could not before; a stretch that gave up unplanned under an older version is then tried once more (see `resume`).
 */
export const ROUTER_VERSION = 2;

/** Points `reach` blocks from `from`, each `turn` radians off the straight line to `to`. */
export function legEnds(from: V2, to: V2, turns: readonly number[], reaches: readonly number[]): V2[] {
  const bearing = Math.atan2(to[1] - from[1], to[0] - from[0]);
  return reaches.flatMap(reach => turns.map(turn => [Math.round(from[0] + Math.cos(bearing + turn) * reach), Math.round(from[1] + Math.sin(bearing + turn) * reach)] as V2));
}

/** The points among `ends` that bring a road from `from` at least LEG_PROGRESS closer to `to`, the nearest to `to` first. */
function towardHome(from: V2, to: V2, ends: V2[]): V2[] {
  const togo = planarDistance(from, to);
  return ends.map(end => ({ end, left: planarDistance(end, to) })).filter(c => c.left <= togo - LEG_PROGRESS).sort((a, b) => a.left - b.left).map(c => c.end);
}

/**
 * Where a road stretch may end when none of the direct bearings can be routed: further to the sides, or nearer than
 * the full reach. Only points that bring the road at least LEG_PROGRESS closer to `to` count, so a road never turns
 * back on itself; the point nearest to `to` comes first. The direct bearings at full reach are not repeated.
 */
export function legFallbackEnds(from: V2, to: V2, reach: number): V2[] {
  return towardHome(from, to, [...legEnds(from, to, LEG_SIDE_FAN, [reach]), ...legEnds(from, to, [...LEG_FAN, ...LEG_SIDE_FAN], [reach * 0.65, reach * 0.4])]);
}

/** Where a viaduct may land: straight ahead and slightly aside, at the full reach and a fifth shorter, so the far shore of a wide water is among them. */
export function legViaductEnds(from: V2, to: V2, reach: number): V2[] {
  return towardHome(from, to, legEnds(from, to, LEG_FAN, [reach, reach * 0.8]));
}
const LESSONS = "gigaLessons";
const NEXT = "gigaNext";
/** Survey refusals that pass: a busy server, a restart, a pause. A road stretch waits them out instead of walking to its start. */
const LEG_HOLD_CODES: ReadonlySet<string> = new Set(["LIMIT", "TIMEOUT", "UNLOADED", "PAUSED"]);
const LEG_HOLD_MS = 60_000;
/** Holds in a row after which a stretch the server keeps refusing is given up (about half an hour). */
const LEG_HOLD_LIMIT = 30;

/** German one-liners for the chronicle; the measured codes come from the plan critic. */
const WORDS: Record<string, string> = {
  orthogonal: "zu rechtwinklig", monotone: "zu gleichförmig", isolated: "Gebäude ohne Weg", overlap: "Überschneidungen",
  wet_plot: "Bauplätze im Wasser", steep_plot: "Bauplätze am Steilhang", no_focus: "kein Mittelpunkt", dead_end: "Sackgassen",
  sparse: "zu lückenhaft", earthworks: "zu viel Erdbewegung"
};
const words = (codes: string[]) => codes.map(c => WORDS[c] ?? c).join(", ");

/** The bridge's refusal code of a failed world.* request, in the fixed form the status counters read. */
const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Z_]{3,16}$/.test(code) ? code : "INTERNAL";
};

export class GigaBuilder {
  private readonly loaded = new Map<string, Loaded>();
  /** Finished projects and abandoned road stretches already looked at for a second pass in this run. */
  private readonly mendChecked = new Set<string>();
  private readonly seeker: SiteSeeker;
  /** The bridge could not answer a survey or a stamp: the physical way is used until then. */
  private surveyDownUntil = 0;
  private stampDownUntil = 0;
  private stampErrors = 0;

  constructor(private readonly db: BotDatabase, private readonly scope: string, private readonly cfg: GigaConfig = GIGA_DEFAULTS) {
    this.seeker = new SiteSeeker(new RegionCache({ get: key => db.getArchitectMeta(key), set: (key, value) => db.setArchitectMeta(key, value) }, scope + "macro:"),
      { ...SEEK_DEFAULTS, scanRadius: cfg.scanRadius, planRadius: cfg.scanRadius - 20, reach: cfg.macroReach, minDistance: Math.max(cfg.minDistance, 450), ...cfg.seek });
  }

  lessons(): GigaLessons {
    try {
      const parsed = JSON.parse(this.db.getArchitectMeta(this.scope + LESSONS) ?? "null") as GigaLessons | null;
      return parsed?.v === 1 ? parsed : emptyLessons();
    } catch { return emptyLessons(); }
  }
  private saveLessons(lessons: GigaLessons) {
    const trimmed: GigaLessons = { ...lessons, history: lessons.history.slice(-24), notes: lessons.notes.slice(-12) };
    this.db.setArchitectMeta(this.scope + LESSONS, JSON.stringify(trimmed).slice(0, 60_000));
  }

  private head() {
    return this.db.listGiga(this.scope).find(r => r.status === "scouting" || r.status === "planning" || r.status === "building");
  }
  projects() { return this.db.listGiga(this.scope).map(r => ({ ...r, meta: (() => { try { return parseMeta(r.meta); } catch { return undefined; } })() })); }
  active() { const h = this.head(); return h ? { id: h.id, status: h.status, name: h.name } : undefined; }
  /** True while a project is designing: concept, revision rounds and the look from above all live on the free key's calls. */
  designing() { return this.db.hasGiga(this.scope, "planning"); }

  /**
   * Map outlines for the atlas: a ring around each planned site and a line along each Fernweg. While a project is still
   * searching, its best candidates show as "Entwurf" rings, and once a site is chosen the planned site does until the first block.
   */
  footprints(): ConstructFootprint[] {
    const out: ConstructFootprint[] = [];
    const ring = (cx: number, cz: number, r: number) => Array.from({ length: 16 }, (_, k) =>
      [Math.round(cx + Math.cos(k / 16 * Math.PI * 2) * r), Math.round(cz + Math.sin(k / 16 * Math.PI * 2) * r)] as [number, number]);
    for (const row of this.projects()) {
      const m = row.meta;
      if (!m || row.status === "abandoned") continue;
      if (m.stage === "scout") {
        const field = m.macro?.field ?? [];
        field.slice(0, 4).forEach((pick, k) => {
          const [px, pz] = pick.at ?? [pick.x, pick.z], r = Math.max(40, Math.min(m.radius, 260));
          const story = [`Runde ${m.macro?.round ?? 1} der Standortsuche.`, ...pick.notes.slice(0, 2), pick.archetype ? `Passende Bauart: ${pick.archetype}.` : ""].filter(Boolean).join(" ");
          out.push({ scope: this.scope, id: `${m.id}:c${k}`, regionId: `giga:${m.id}:c${k}`, i: Math.floor(px / CELL_SIZE), j: Math.floor(pz / CELL_SIZE), baseY: 64,
            version: "masterplan-1", builtAt: row.createdAt, score: Math.max(0, Math.min(10, pick.total * 10)), disposition: "partial",
            kind: "design", title: `Kandidat ${k + 1}: ${pick.biome.replace(/^minecraft:/, "").replace(/_/g, " ")}`.slice(0, 60), story,
            footprint: { y0: 62, y1: 90, blocks: 0, materials: [], x0: Math.round(px - r), x1: Math.round(px + r), z0: Math.round(pz - r), z1: Math.round(pz + r), hull: ring(px, pz, r), centre: [] } });
        });
        continue;
      }
      const planning = m.stage !== "build" && m.stage !== "done";
      const y = m.y ?? 64, [cx, cz] = m.center;
      const header = {
        scope: this.scope, id: m.id, regionId: `giga:${m.id}`, i: Math.floor(cx / CELL_SIZE), j: Math.floor(cz / CELL_SIZE), baseY: y,
        version: "masterplan-1", builtAt: row.createdAt, score: Math.max(0, Math.min(10, m.approvedScore ?? m.atelier.bestScore)),
        disposition: row.status === "complete" ? "active" as const : "partial" as const
      };
      const common = { y0: y - 2, y1: y + 24, blocks: m.stats.blocks, materials: [] as [string, number][] };
      if (m.leg) {
        if (planning) continue;
        const [ex, ez] = m.leg.end ?? m.leg.to;
        const half = 2;
        out.push({ ...header, kind: "fernweg", title: m.name, story: "Ein Weg, den der Architekt zwischen zwei Orten angelegt hat.",
          footprint: { ...common, x0: Math.min(cx, ex), x1: Math.max(cx, ex), z0: Math.min(cz, ez), z1: Math.max(cz, ez),
            hull: [[cx - half, cz - half], [ex + half, ez - half], [ex + half, ez + half], [cx - half, cz + half]],
            centre: [[Math.round(cx), y, Math.round(cz)], [Math.round(ex), y, Math.round(ez)]] } });
        continue;
      }
      const r = Math.max(30, m.radius);
      const hull = ring(cx, cz, r);
      if (planning) {
        out.push({ ...header, kind: "design", title: m.name, story: `Gewählter Platz. ${m.concept ?? ""} Entwurfsrunde ${Math.max(1, m.atelier.round - 1)}.`.trim(),
          footprint: { ...common, x0: Math.round(cx - r), x1: Math.round(cx + r), z0: Math.round(cz - r), z1: Math.round(cz + r), hull, centre: [] } });
        continue;
      }
      const t = m.tiles ? tally(m.tiles) : undefined;
      const story = [m.concept ?? "", t ? `${t.done + t.partial} von ${t.total - t.skipped} Abschnitten stehen.` : "", m.lesson ?? ""].filter(Boolean).join(" ");
      out.push({ ...header, kind: "giga", title: m.name, story,
        footprint: { ...common, x0: Math.round(cx - r), x1: Math.round(cx + r), z0: Math.round(cz - r), z1: Math.round(cz + r), hull, centre: [] } });
    }
    return out;
  }

  /**
   * What the director needs to know before it picks a goal. An active project always keeps the goal, even while it
   * waits for the free quota: the bot stands still instead of improvising ordinary houses on the project site.
   * `stamping` tells whether the bridge can stamp; only then are a finished project's turned-away tiles reopened and a road
   * stretch that gave up unplanned tried again.
   */
  want(info: { works: number; now: number; stamping?: boolean }) {
    if (info.stamping && info.now >= this.stampDownUntil && !this.head()) {
      if (!this.reopen(info.now)) this.resume(info.now);
    }
    const h = this.head();
    if (!h) {
      const next = Number(this.db.getArchitectMeta(this.scope + NEXT) ?? 0);
      return { active: false, ready: info.works >= this.cfg.minWorks && info.now >= next, planning: false };
    }
    return { active: true, ready: true, planning: h.status === "planning" };
  }

  /**
   * Gives a finished project a second pass over the tiles that were left partial, once. Tiles the bridge turned away as a
   * whole (a block in them its allowlist did not know) were skipped without a trace; a stamp is idempotent, so laying them
   * again is safe, and the project then closes quietly: no new Fernweg, no new cooldown, no second chronicle entry.
   * Only a project whose style fits its ground is finished (the test of the overlap check), and each is looked at once.
   */
  private reopen(now: number): boolean {
    for (const row of this.db.listGiga(this.scope)) {
      if (row.status !== "complete" || this.mendChecked.has(row.id)) continue;
      let meta: GigaMeta;
      try { meta = parseMeta(row.meta); } catch { continue; }
      if (meta.leg || meta.mended || !meta.tiles?.state.includes("p")) continue;
      this.mendChecked.add(row.id);
      const loaded = this.load(row.id);
      if (!loaded?.hf || !loaded.plan || !loaded.raster) continue;
      const shares = meta.kit ? siteShares(loaded.hf, meta.center, Math.max(30, meta.radius), 12) : undefined;
      if (shares && kitFit(meta.kit!, shares) === 0) continue;
      meta.mended = now;
      meta.tiles = { ...meta.tiles, state: meta.tiles.state.replace(/p/g, ".") };
      meta.stats.partial = 0;
      meta.stage = "build"; meta.current = undefined; meta.failures = 0; meta.hops = 0;
      this.saveMeta(meta, now);
      return true;
    }
    return false;
  }

  /**
   * Gives a road stretch that gave up before it was ever planned one more try, once per router version. A refusal of the
   * server used to send the bot walking to a start far beyond its loaded chunks, which ended the whole road for good, and
   * water or a cliff across the way used to end it too; such a stretch never got a route, so nothing stands there to be
   * undone. A stretch that was planned, or has had its try with the current router, stays as it is. A second try made
   * before routers were versioned counts as version 1.
   */
  private resume(now: number): boolean {
    for (const row of this.db.listGiga(this.scope)) {
      if (row.status !== "abandoned" || this.mendChecked.has(row.id)) continue;
      let meta: GigaMeta;
      try { meta = parseMeta(row.meta); } catch { continue; }
      this.mendChecked.add(row.id);
      if (!meta.leg || meta.leg.end || (meta.leg.retried && (meta.leg.router ?? 1) >= ROUTER_VERSION)) continue;
      meta.leg.retried = now;
      meta.leg.router = ROUTER_VERSION;
      meta.stage = "scout"; meta.failures = 0; meta.hops = 0; meta.scout.stuck = 0; meta.atelier.waitUntil = 0;
      this.saveMeta(meta, now);
      return true;
    }
    return false;
  }

  private load(id: string): Loaded | undefined {
    const row = this.db.getGiga(id);
    if (!row) return undefined;
    const cached = this.loaded.get(id);
    if (cached && cached.stamp === row.updatedAt) return cached;
    const next: Loaded = { stamp: row.updatedAt };
    try {
      if (row.terrain) next.hf = Heightfield.deserialize(row.terrain);
      if (row.plan) next.plan = unpackPlan(row.plan);
      if (row.raster) next.raster = PlanRaster.deserialize(row.raster);
    } catch { return undefined; }
    this.loaded.clear();
    this.loaded.set(id, next);
    return next;
  }

  private status(meta: GigaMeta) {
    return meta.stage === "scout" ? "scouting" : meta.stage === "build" ? "building" : meta.stage === "done" ? "complete" : "planning";
  }

  private saveMeta(meta: GigaMeta, now: number, status = this.status(meta)) {
    this.db.setGigaMeta(meta.id, status, JSON.stringify(meta), now);
    const cached = this.loaded.get(meta.id);
    if (cached) cached.stamp = now;
  }

  private saveAll(meta: GigaMeta, now: number, blobs: { hf?: Heightfield; plan?: MasterPlan; raster?: PlanRaster }, status = this.status(meta)) {
    const before = this.db.getGiga(meta.id)!;
    this.db.putGiga({
      ...before, name: meta.name.slice(0, 80), status, meta: JSON.stringify(meta), updatedAt: now,
      terrain: blobs.hf ? blobs.hf.serialize() : before.terrain,
      plan: blobs.plan ? packPlan(blobs.plan) : before.plan,
      raster: blobs.raster ? blobs.raster.serialize() : before.raster
    });
    const cached = this.loaded.get(meta.id);
    if (cached) {
      cached.stamp = now;
      if (blobs.hf) cached.hf = blobs.hf;
      if (blobs.plan) cached.plan = blobs.plan;
      if (blobs.raster) cached.raster = blobs.raster;
    }
  }

  /** One unit of work; undefined means there was nothing to do. */
  async step(host: GigaHost, works: number): Promise<string | undefined> {
    const now = host.now();
    const head = this.head();
    if (!head) {
      if (!this.want({ works, now }).ready) return undefined;
      return this.found(host);
    }
    let meta: GigaMeta;
    try { meta = parseMeta(head.meta); } catch {
      this.db.setGigaMeta(head.id, "abandoned", head.meta, now);
      return "giga-corrupt";
    }
    if (!meta.leg && !meta.mended) {
      const clash = this.clash(host, meta);
      if (clash) return this.abandon(host, meta, clash, "clash");
    }
    if (meta.stage !== "build" && meta.stage !== "scout" && meta.atelier.waitUntil > now) return "giga-waiting";
    try {
      if (meta.leg) return await this.legStep(host, meta);
      switch (meta.stage) {
        case "scout": return await this.scout(host, meta);
        case "concept": return await this.concept(host, meta);
        case "revise": return await this.revise(host, meta);
        case "verify": return await this.verify(host, meta);
        case "fit": return await this.fit(host, meta);
        case "build": return await this.build(host, meta);
        default: return undefined;
      }
    } catch (error) {
      meta.failures++;
      console.warn(`Architect gigabuild step failed (${meta.stage}): ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
      if (meta.failures >= 8) return this.abandon(host, meta, "Die Arbeit hakt immer wieder; ich lasse das Projekt ruhen.", "errors");
      this.saveMeta(meta, now);
      return "giga-error";
    }
  }

  /** `why` is the reason as one fixed word for the logs; `reason` is the German sentence for the chronicle. */
  private abandon(host: GigaHost, meta: GigaMeta, reason: string, why: "clash" | "errors" | "search" | "tour" | "leg-start" | "leg-route") {
    const now = host.now();
    // A fruitless search for a site is retried sooner than a project that broke down while building.
    const wait = meta.stage === "scout" && !meta.leg ? Math.min(this.cfg.cooldownMs / 3, 20 * 60_000) : Math.max(this.cfg.cooldownMs / 3, 30 * 60_000);
    meta.stage = "done";
    this.saveMeta(meta, now, "abandoned");
    this.db.setArchitectMeta(this.scope + NEXT, String(now + wait));
    console.info(`Architect gigabuild abandoned (${wait < 30 * 60_000 ? "no-site" : "failed"})`);
    console.info(`Architect gigabuild abandon reason (${why})`);
    host.note(`Projekt „${meta.name}“ aufgegeben: ${reason}`);
    return "giga-abandoned";
  }

  private found(host: GigaHost) {
    const p = host.bot.entity.position;
    const now = host.now();
    const meta = emptyMeta(randomUUID(), [Math.round(p.x), Math.round(p.z)], Math.floor(Math.random() * 2_147_483_647));
    this.db.putGiga({ id: meta.id, scope: this.scope, status: "scouting", name: meta.name, meta: JSON.stringify(meta), plan: "", terrain: "", raster: "",
      createdAt: now, updatedAt: now });
    host.note("Ich will etwas Großes bauen und suche dafür einen neuen Platz.");
    host.say("Ich breche zu einem neuen Großprojekt auf. Zuerst suche ich mir einen guten Platz.");
    return "giga-founded";
  }

  // ---- scouting ------------------------------------------------------------------------------------------------

  /** Everything a site must keep clear of: what the host reports plus every project that stands or has begun to stand. */
  exclusions(host: GigaHost, except?: string): Exclusion[] {
    const out = [...(host.zones?.() ?? [])];
    for (const project of this.projects()) {
      const m = project.meta;
      if (!m || project.id === except) continue;
      const stands = m.stats.blocks > 0 || m.stage === "build" || project.status === "complete";
      if (!stands) continue;
      if (m.leg) out.push(...corridor(m.center, m.leg.end ?? m.leg.to, 22, `der Fernweg „${m.name}“`));
      else out.push(around(m.center, Math.max(60, m.radius) + 60, `das Projekt „${m.name}“`));
    }
    return out;
  }

  /**
   * Why a project may not go on: its site reaches ground that belongs to something else (the home settlement, a finished
   * project, a road), or a kit from another climate is already being built there. Undefined when all is well.
   */
  private clash(host: GigaHost, meta: GigaMeta): string | undefined {
    if (meta.stage === "scout" && !meta.scout.waypoints.length) return undefined;
    try {
      const radius = meta.stage === "scout" ? this.cfg.scanRadius - 20 : Math.max(30, meta.radius);
      const zone = touching(this.exclusions(host, meta.id), meta.center[0], meta.center[1], radius, 10);
      if (zone) return `Der Platz überschneidet ${zone.reason}.`;
      if (meta.stage === "build" && meta.kit && meta.stats.blocks > 0) {
        const hf = this.load(meta.id)?.hf;
        const shares = hf ? siteShares(hf, meta.center, Math.max(30, meta.radius), 12) : undefined;
        if (shares && kitFit(meta.kit, shares) === 0) return `Der Baustil passt nicht zum Biom (${describeShares(shares)}).`;
      }
    } catch (error) {
      console.warn(`Architect gigabuild site check failed: ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
    }
    return undefined;
  }

  private candidate(host: GigaHost, meta: GigaMeta): V2 | undefined {
    const zones = this.exclusions(host, meta.id);
    const need = this.cfg.scanRadius + 70;
    const others: V2[] = [meta.home, ...meta.scout.rejected];
    for (const project of this.projects()) {
      if (!project.meta || project.id === meta.id) continue;
      others.push(project.meta.center, ...project.meta.scout.rejected);
    }
    const rng = (n: number) => { const x = Math.sin((meta.seed + meta.scout.tries * 131 + n * 17.17) * 12.9898) * 43758.5453; return x - Math.floor(x); };
    // Every failed try, and every ring without a free spot, looks farther out, so a crowded home area never traps the search.
    for (let widen = 0; widen < 4; widen++) {
      const reach = 1 + 0.4 * meta.scout.tries + 0.6 * widen;
      let best: { p: V2; clearance: number } | undefined;
      for (let n = 0; n < 96; n++) {
        const angle = rng(n + widen * 7) * Math.PI * 2, d = (this.cfg.minDistance + rng(n + 100 + widen * 7) * (this.cfg.maxDistance - this.cfg.minDistance)) * reach;
        const p: V2 = [Math.round(meta.home[0] + Math.cos(angle) * d), Math.round(meta.home[1] + Math.sin(angle) * d)];
        if (zones.some(z => rectGap(p[0], p[1], z) < need)) continue;
        const clearance = Math.min(...others.map(o => planarDistance(o, p)));
        if (clearance >= 420) return p;
        if (!best || clearance > best.clearance) best = { p, clearance };
      }
      if (best) return best.p;
    }
    return undefined;
  }

  /** Viewpoints for a terrain survey: the centre first, then a hexagonal lattice around it, nearest first. */
  tour(center: V2, radius: number, spacing = 110): V2[] {
    const points: V2[] = [];
    const rows = Math.ceil(radius / (spacing * 0.866));
    for (let r = -rows; r <= rows; r++) {
      for (let c = -rows - 1; c <= rows + 1; c++) {
        const p: V2 = [center[0] + (c + (Math.abs(r) % 2) * 0.5) * spacing, center[1] + r * spacing * 0.866];
        if (planarDistance(p, center) <= radius + spacing * 0.35 && !(r === 0 && c === 0)) points.push([Math.round(p[0]), Math.round(p[1])]);
      }
    }
    const order: V2[] = [];
    let at: V2 = center;
    const rest = [...points];
    while (rest.length) {
      rest.sort((a, b) => planarDistance(a, at) - planarDistance(b, at));
      at = rest.shift()!;
      order.push(at);
    }
    return [[Math.round(center[0]), Math.round(center[1])], ...order];
  }

  /**
   * One step of the site search from the world map (see SiteSeeker). Undefined when the bridge cannot answer survey requests
   * yet; the physical tour takes over for a while then.
   */
  private async seek(host: GigaHost, meta: GigaMeta): Promise<string | undefined> {
    const now = host.now();
    const seekHost = { survey: host.survey!, now: () => host.now(), note: (text: string) => host.note(text), exclusions: () => this.exclusions(host, meta.id) };
    let result: SeekResult;
    try {
      result = await this.seeker.step(seekHost, meta, this.experience());
    } catch (error) {
      const m = meta.macro;
      if (m && !(m.phase === "survey" && m.loaded === 0)) throw error;
      // Nothing was learned yet: the bridge does not know this kind of request (an older plugin) or is restarting.
      meta.macro = undefined;
      this.surveyDownUntil = now + 15 * 60_000;
      console.warn(`Architect gigabuild survey unavailable (${codeOf(error)}): ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
      return undefined;
    }
    if (result.kind === "none") return this.abandon(host, meta, result.reason, "search");
    if (result.kind === "chosen") {
      meta.center = result.center;
      return this.finishScout(host, meta, result.hf);
    }
    this.saveMeta(meta, now);
    return result.outcome;
  }

  private async scout(host: GigaHost, meta: GigaMeta): Promise<string> {
    const now = host.now();
    const bot = host.bot;
    if (!meta.scout.waypoints.length && host.survey && (meta.macro || now >= this.surveyDownUntil)) {
      const outcome = await this.seek(host, meta);
      if (outcome !== undefined) return outcome;
    }
    if (!meta.scout.waypoints.length) {
      const pick = this.candidate(host, meta);
      if (!pick || meta.scout.tries >= 6) return this.abandon(host, meta, "Ich finde keinen geeigneten Platz in Reichweite.", "tour");
      meta.center = pick;
      meta.scout.waypoints = this.tour(pick, this.cfg.scanRadius - 20);
      meta.scout.next = 0; meta.scout.stuck = 0;
      const r = this.cfg.scanRadius;
      const hf = new Heightfield(pick[0] - r, pick[1] - r, 2 * r + 1, 2 * r + 1);
      const row = this.db.getGiga(meta.id)!;
      this.db.putGiga({ ...row, terrain: hf.serialize(), meta: JSON.stringify(meta), updatedAt: now });
      host.note(`Ich erkunde einen möglichen Bauplatz bei x ${pick[0]}, z ${pick[1]}.`);
      return "giga-site-chosen";
    }
    const loaded = this.load(meta.id);
    const hf = loaded?.hf;
    if (!hf) throw new Error("Missing terrain");
    const waypoint = meta.scout.waypoints[meta.scout.next];
    if (!waypoint) return this.finishScout(host, meta, hf);
    const p = bot.entity.position;
    if (planarDistance([p.x, p.z], waypoint) > 14) {
      const result = await host.travel(waypoint[0], waypoint[1]);
      if (result === "failed") meta.scout.stuck++; else if (result === "moved") meta.scout.stuck = 0;
      meta.hops++;
      if (meta.scout.stuck >= 8 || meta.hops > 70) {
        if (meta.scout.next === 0) return this.rejectSite(host, meta, "Ich komme dort nicht hin.", "unreachable");
        meta.scout.next++; meta.scout.stuck = 0; meta.hops = 0;
      }
      this.saveMeta(meta, now);
      return "giga-scout-travel";
    }
    meta.hops = 0;
    const area: Bounds = { minX: waypoint[0] - 92, minZ: waypoint[1] - 92, maxX: waypoint[0] + 92, maxZ: waypoint[1] + 92 };
    const outcome = await scanArea(botReader(bot), hf, area, { hint: Math.round(p.y), alive: () => host.alive() });
    if (outcome.aborted) return "paused";
    // Right after a hop the chunks around the bot are still arriving: look again before judging the place.
    if (outcome.missing > outcome.measured && (meta.scout.loads ?? 0) < 4) {
      meta.scout.loads = (meta.scout.loads ?? 0) + 1;
      this.saveMeta(meta, now);
      return "giga-scout-loading";
    }
    meta.scout.loads = 0;
    meta.scout.next++; meta.scout.stuck = 0;
    if (meta.scout.next === 1) {
      const quick = hf.stats({ minX: meta.center[0] - 110, minZ: meta.center[1] - 110, maxX: meta.center[0] + 110, maxZ: meta.center[1] + 110 }, 3);
      console.info(`Architect gigabuild site quick wet ${Math.round(quick.wet * 100)} steep ${Math.round(quick.steep * 100)} samples ${quick.samples}`);
      if (quick.samples < 400 || quick.wet > 0.6 || quick.steep > 0.35) {
        return quick.wet > 0.6 ? this.rejectSite(host, meta, "Zu viel Wasser.", "wet")
          : quick.steep > 0.35 ? this.rejectSite(host, meta, "Zu steil.", "steep")
          : this.rejectSite(host, meta, "Zu wenig zu sehen.", "unseen");
      }
    }
    // Mid-tour verdict: when the known part is already hopeless there is no point in scanning the rest of the ring.
    if (meta.scout.next >= 5 && meta.scout.next < meta.scout.waypoints.length) {
      const early = scoreSite(hf, meta.center, 150);
      const known = early.metrics.known ?? 0;
      if (known >= 0.25 && early.score / (0.25 + 0.75 * known) < 0.2) {
        console.info(`Architect gigabuild site early steep ${Math.round((early.metrics.steep ?? 0) * 100)} wet ${Math.round((early.metrics.wet ?? 0) * 100)} known ${Math.round(known * 100)}`);
        return this.rejectSite(host, meta, `Gelände ungeeignet (${early.notes.slice(0, 2).join(", ") || "Wertung niedrig"}).`, "unsuitable");
      }
    }
    this.saveAll(meta, now, { hf });
    return "giga-scanned";
  }

  private rejectSite(host: GigaHost, meta: GigaMeta, why: string, code: "unreachable" | "wet" | "steep" | "unseen" | "unsuitable") {
    console.info(`Architect gigabuild site rejected (${code})`);
    if (meta.macro) {
      // The world-map search moves on to the next place of its field and keeps its own record of what it dropped.
      this.seeker.reject(meta, why, { survey: host.survey!, now: () => host.now(), note: text => host.note(text), exclusions: () => this.exclusions(host, meta.id) });
      this.saveMeta(meta, host.now());
      return "giga-site-rejected";
    }
    meta.scout.rejected.push(meta.center);
    meta.scout.waypoints = []; meta.scout.next = 0; meta.scout.tries++; meta.scout.stuck = 0; meta.hops = 0;
    host.note(`Platz bei x ${meta.center[0]}, z ${meta.center[1]} verworfen: ${why}`);
    this.saveMeta(meta, host.now());
    return "giga-site-rejected";
  }

  private finishScout(host: GigaHost, meta: GigaMeta, hf: Heightfield) {
    const area = { minX: meta.center[0] - 150, minZ: meta.center[1] - 150, maxX: meta.center[0] + 150, maxZ: meta.center[1] + 150 };
    const stats = hf.stats(area, 4);
    if (stats.samples < 2000) return this.rejectSite(host, meta, "Zu wenig Gelände erfasst.", "unseen");
    const site = scoreSite(hf, meta.center, 150);
    console.info(`Architect gigabuild site score ${Math.round(site.score * 100)} wet ${Math.round(stats.wet * 100)} steep ${Math.round((site.metrics.steep ?? 0) * 100)} flat ${Math.round((site.metrics.flat ?? 0) * 100)} samples ${stats.samples}`);
    if (site.score < 0.28) return this.rejectSite(host, meta, `Gelände ungeeignet (${site.notes.slice(0, 2).join(", ") || "Wertung niedrig"}).`, "unsuitable");
    hf.fillUnknown();
    meta.y = Math.round(hf.groundAt(meta.center[0], meta.center[1]));
    meta.stage = "concept";
    host.note(`Gelände vermessen: ${Math.round(stats.wet * 100)}% Wasser, Höhen ${stats.min}–${stats.max}. Jetzt entwerfe ich.`);
    this.saveAll(meta, host.now(), { hf });
    return "giga-surveyed";
  }

  // ---- atelier -------------------------------------------------------------------------------------------------

  private experience(): Experience {
    const lessons = this.lessons();
    return { archetypes: lessons.history.map(h => h.archetype), kits: lessons.history.map(h => h.kit), signatures: lessons.history.map(h => `${h.archetype}/${h.kit}`), lessons };
  }

  /** Quota pacing: wait a little for the free key before falling back to the deterministic architect (which needs no waiting at all). */
  private llmGate(host: GigaHost, meta: GigaMeta, needsModel: boolean): boolean {
    if (!needsModel || !host.llm || host.llm.ready() || meta.atelier.waits >= 12) return true;
    meta.atelier.waits++;
    meta.atelier.waitUntil = host.now() + 150_000;
    this.saveMeta(meta, host.now());
    return false;
  }

  private async concept(host: GigaHost, meta: GigaMeta): Promise<string> {
    if (!this.llmGate(host, meta, true)) return "giga-waiting";
    const hf = this.load(meta.id)?.hf;
    if (!hf) throw new Error("Missing terrain");
    const exp = this.experience();
    const result = await conceive({ hf, center: meta.center, maxRadius: this.cfg.scanRadius - 20, seed: meta.seed, llm: host.llm, exp });
    const best = result.drafts[0];
    if (!best) throw new Error("No layout engine produced a plan");
    meta.atelier.llmCalls += result.calls; meta.atelier.paid ||= result.paid;
    meta.atelier.waitUntil = 0;
    meta.name = best.plan.name; meta.archetype = best.plan.archetype; meta.kit = best.plan.kit; meta.concept = best.plan.concept;
    meta.radius = best.plan.radius; meta.atelier.knobs = best.concept.knobs;
    meta.atelier.avoid = exp.signatures.slice(-8);
    meta.atelier.rounds.push({ n: 0, archetype: best.plan.archetype, score: best.review.score, note: `Entwurf aus ${result.drafts.length} Ideen gewählt (${result.source}).` });
    meta.atelier.thoughts.push(`Ich habe ${result.drafts.length} Ideen verglichen und „${best.plan.name}“ gewählt: ${best.concept.why || best.plan.concept.slice(0, 120)}`);
    meta.atelier.round = 1; meta.atelier.bestScore = best.review.score; meta.stage = "revise";
    this.saveAll(meta, host.now(), { plan: best.plan });
    host.note(`Idee: „${best.plan.name}“ – ${best.plan.concept.slice(0, 200)}`);
    host.say(`Neues Großprojekt: ${best.plan.name}. ${best.plan.concept.slice(0, 160)}`);
    return "giga-concept";
  }

  private async revise(host: GigaHost, meta: GigaMeta): Promise<string> {
    const loaded = this.load(meta.id);
    if (!loaded?.hf || !loaded.plan) throw new Error("Missing plan");
    if (!this.llmGate(host, meta, meta.atelier.round <= 3)) return "giga-waiting";
    const review = reviewPlan(loaded.plan, loaded.hf);
    const result = await reviseRound({ plan: loaded.plan, review, hf: loaded.hf, meta, llm: host.llm, center: meta.center,
      maxRadius: this.cfg.scanRadius - 20, avoid: meta.atelier.avoid });
    meta.atelier.llmCalls += result.calls;
    meta.atelier.waitUntil = 0;
    meta.atelier.knobs = result.knobs;
    meta.atelier.rounds.push({ n: meta.atelier.round, archetype: result.plan.archetype, score: result.review.score, note: result.note });
    meta.atelier.thoughts.push(`Runde ${meta.atelier.round}: ${result.review.score.toFixed(1)}/10. ${result.note}`.slice(0, 280));
    meta.atelier.bestScore = Math.max(meta.atelier.bestScore, result.review.score);
    meta.atelier.round++;
    meta.name = result.plan.name; meta.kit = result.plan.kit; meta.radius = result.plan.radius;
    // A plan is reconsidered at least MIN_ROUNDS times before it may be approved: the builder spends its time here, not on the site.
    const reconsidered = meta.atelier.round - 1;
    const done = meta.atelier.round > MAX_ROUNDS || (reconsidered >= MIN_ROUNDS && (result.settled || result.review.score >= GOOD_ENOUGH + 1));
    if (done) meta.stage = "verify";
    this.saveAll(meta, host.now(), result.adopted ? { plan: result.plan } : {});
    host.note(`Entwurf „${result.plan.name}“, Runde ${meta.atelier.round - 1}: ${result.review.score.toFixed(1)}/10. ${result.note}`);
    return done ? "giga-revised-final" : "giga-revised";
  }

  private async verify(host: GigaHost, meta: GigaMeta): Promise<string> {
    const loaded = this.load(meta.id);
    if (!loaded?.hf || !loaded.plan) throw new Error("Missing plan");
    const llm = host.llm;
    if (llm && meta.atelier.step !== "vision" && !llm.visionReady() && meta.atelier.waits < 12) {
      meta.atelier.waits++; meta.atelier.waitUntil = host.now() + 150_000;
      this.saveMeta(meta, host.now());
      return "giga-waiting";
    }
    meta.atelier.waitUntil = 0;
    if (llm && llm.visionReady() && meta.atelier.step !== "vision") {
      meta.atelier.step = "vision";
      const seen = await seeRound(llm, loaded.plan, loaded.hf).catch(() => undefined);
      if (seen) {
        meta.atelier.llmCalls++;
        meta.atelier.thoughts.push(`Blick von oben: ${seen.score}/10. ${seen.note || seen.issues[0] || ""}`.slice(0, 280));
        host.note(`Der Grundriss von oben gesehen: ${seen.score}/10. ${seen.note || seen.issues.join("; ")}`.slice(0, 300));
        if (seen.score <= 5) {
          const review = reviewPlan(loaded.plan, loaded.hf);
          const synthetic = { ...review, defects: [...seen.issues.map(i => ({ code: "vision", severity: 2, detail: i })), ...review.defects].slice(0, 24) };
          try {
            const next = revisePlan(loaded.plan, synthetic, loaded.hf, meta.atelier.round + 3);
            const after = reviewPlan(next, loaded.hf);
            if (after.score >= review.score - 0.1) {
              meta.atelier.rounds.push({ n: meta.atelier.round, archetype: next.archetype, score: after.score, note: "Nach dem Blick von oben nachgebessert." });
              meta.stage = "fit";
              this.saveAll(meta, host.now(), { plan: next });
              return "giga-verified-revised";
            }
          } catch { /* keep the current plan */ }
        }
      }
    }
    meta.stage = "fit";
    this.saveMeta(meta, host.now());
    return "giga-verified";
  }

  private evaluateFit(plan: MasterPlan, report: FitReport) {
    const dropRate = report.dropped.length / Math.max(1, plan.elements.length);
    const perColumn = report.earthworks / Math.max(1, report.gradedColumns);
    return { dropRate, perColumn, poor: dropRate > 0.12 || perColumn > 6 };
  }

  private async fit(host: GigaHost, meta: GigaMeta): Promise<string> {
    const loaded = this.load(meta.id);
    if (!loaded?.hf || !loaded.plan) throw new Error("Missing plan");
    let plan = loaded.plan;
    let result = fitPlan(plan, loaded.hf);
    let verdict = this.evaluateFit(result.plan, result.report);
    // Second thoughts: if the land fights the plan, repair once and fit again before a single block is placed.
    if (verdict.poor && meta.atelier.round < MAX_ROUNDS + 3) {
      const review = reviewPlan(plan, loaded.hf);
      try {
        const next = revisePlan(plan, review, loaded.hf, meta.atelier.round + 5);
        const again = fitPlan(next, loaded.hf);
        const better = this.evaluateFit(again.plan, again.report);
        if (better.dropRate <= verdict.dropRate && better.perColumn <= verdict.perColumn * 1.05) {
          plan = next; result = again; verdict = better;
          meta.atelier.rounds.push({ n: meta.atelier.round, archetype: next.archetype, score: reviewPlan(next, loaded.hf).score, note: "Gelände angepasst, Plan neu eingepasst." });
          meta.atelier.round++;
        }
      } catch { /* keep the first fit */ }
    }
    // Last guard before the first block: a kit the biomes forbid never reaches the world, whatever the earlier rounds decided.
    const shares = siteShares(loaded.hf, meta.center, Math.max(30, result.plan.radius), 10);
    const fitted = gateKits(result.plan, shares);
    if (fitted.kit !== result.plan.kit) {
      meta.kit = fitted.kit;
      meta.atelier.thoughts.push(`Der Stil „${result.plan.kit}“ passt nicht zum Biom (${describeShares(shares)}); ich baue in „${fitted.kit}“.`.slice(0, 280));
      host.note(`Stilwechsel: „${result.plan.kit}“ passt nicht zum Gelände (${describeShares(shares)}), gebaut wird in „${fitted.kit}“.`);
    }
    const review = reviewPlan(fitted, loaded.hf);
    const tiles = { ...makeTiles(result.raster, this.stamping(host) ? STAMP_TILE : TILE), order: [] as number[] };
    const stats = tally(tiles);
    meta.tiles = tiles;
    meta.approvedScore = review.score;
    meta.stage = "build";
    meta.timing = { planned: host.now() };
    meta.failures = 0;
    meta.stats.tiles = stats.total - stats.skipped;
    meta.atelier.thoughts.push(`Zweite Prüfung: ${result.report.dropped.length} Elemente musste ich verschieben oder streichen, ${Math.round(result.report.earthworks / 1000)}k Blöcke Erdarbeiten.`);
    this.saveAll(meta, host.now(), { plan: fitted, raster: result.raster });
    host.note(`Der Plan steht (${review.score.toFixed(1)}/10, ${fitted.elements.length} Elemente, ${stats.total - stats.skipped} Bauabschnitte). Ich beginne mit dem Bau.`);
    host.say(`„${fitted.name}“ ist durchgeplant: ${fitted.elements.length} Elemente auf ${Math.round(fitted.radius * 2)} Blöcken. Ich fange im Zentrum an.`);
    return "giga-planned";
  }

  // ---- building --------------------------------------------------------------------------------------------------

  /** Whether the bridge writes whole tiles at once: the bot then needs neither to stand at the site nor to place a block itself. */
  private stamping(host: GigaHost) { return Boolean(host.stamp) && host.now() >= this.stampDownUntil; }

  private async build(host: GigaHost, meta: GigaMeta): Promise<string> {
    // A package already queued for the walking builder is finished that way; everything after it is stamped.
    if (this.stamping(host) && !(meta.current?.queued && this.hasJob(meta))) return this.buildStamped(host, meta);
    const loaded = this.load(meta.id);
    if (!loaded?.hf || !loaded.plan || !loaded.raster || !meta.tiles) throw new Error("Missing plan");
    const now = host.now();
    let tiles = meta.tiles;
    const p = host.bot.entity.position;
    if (meta.current?.queued && !this.hasJob(meta)) meta.current = undefined;
    const index = meta.current?.tile ?? pickTile(tiles, [p.x, p.z], meta.center);
    if (index === undefined) return this.finished(host, meta, loaded.plan);
    const parts = meta.current?.parts ?? [tileRect(tiles, index)];
    const rect = parts[0]!;
    const cx = (rect.minX + rect.maxX + 1) / 2, cz = (rect.minZ + rect.maxZ + 1) / 2;
    if (!meta.current) meta.current = { tile: index, startedAt: now, blocks: 0, parts, queued: false };
    if (planarDistance([p.x, p.z], [cx, cz]) > 24) {
      const result = await host.travel(cx, cz);
      if (result === "failed") meta.failures++; else if (result === "moved") meta.failures = 0;
      meta.hops++;
      if (meta.failures >= 7 || meta.hops > 90) {
        tiles = setTile(tiles, index, "p"); meta.tiles = tiles; meta.current = undefined; meta.failures = 0; meta.hops = 0; meta.stats.partial++;
        host.note(`Abschnitt ${index + 1} ist unerreichbar; ich lasse ihn vorerst aus.`);
      }
      this.saveMeta(meta, now);
      return "giga-travel";
    }
    meta.hops = 0;
    const outcome = buildPackage({ plan: loaded.plan, raster: loaded.raster, hf: loaded.hf, rect, reader: botReader(host.bot) });
    if (outcome.kind === "unloaded") {
      meta.failures++;
      if (meta.failures >= 6) {
        tiles = setTile(tiles, index, "p"); meta.tiles = tiles; meta.current = undefined; meta.failures = 0; meta.stats.partial++;
        host.note(`Abschnitt ${index + 1}: Gelände nicht geladen, ich überspringe ihn.`);
      }
      this.saveMeta(meta, now);
      return "giga-unloaded";
    }
    if (outcome.kind === "empty") return this.advanceTile(host, meta, index, parts, rect, "d", 0);
    const chunks = encodeSite(outcome.blocks, outcome.origin);
    if (chunks.length > 60 || outcome.blocks.length > 180_000) {
      const [a, b] = splitRect(rect);
      meta.current = { tile: index, startedAt: now, blocks: 0, parts: [a, b, ...parts.slice(1)], queued: false, partial: meta.current.partial };
      this.saveMeta(meta, now);
      return "giga-split";
    }
    const origin = outcome.origin;
    const stances = (outcome.stances.length ? outcome.stances : [origin]).map(([x, y, z]) => [x - origin[0], y - origin[1], z - origin[2]] as Position);
    const label = `Abschnitt ${tally(tiles).done + tally(tiles).partial + 1}/${meta.stats.tiles}`;
    const state: LandmarkState = {
      id: randomUUID(), kind: "giga", name: meta.name.slice(0, 48), lore: label, purpose: "giga", cells: 1,
      recipe: { stances, project: meta.id, tile: index } satisfies GigaRecipe, rotation: 0,
      i0: Math.floor(cx / CELL_SIZE), j0: Math.floor(cz / CELL_SIZE), origin, siteChunks: chunks.length, phase: 0, phases: chunks.length, started: now
    };
    host.queue(state, chunks);
    meta.current = { tile: index, startedAt: now, blocks: outcome.blocks.length, parts, queued: true, partial: meta.current.partial };
    meta.failures = 0;
    this.saveMeta(meta, now);
    console.info(`Architect gigabuild package ${label}: ${outcome.blocks.length} blocks in ${chunks.length} phases (${outcome.skipped} skipped, ${outcome.wet} wet columns)`);
    return "giga-package-queued";
  }

  /**
   * Builds by stamping: each step compiles a few tiles against the surveyed terrain and hands them to the bridge, which
   * applies them in order from the server side. The bot does not walk, look at chunks or place a block, so a tile takes
   * seconds instead of minutes. A tile that the server refused in more than a trickle of blocks stays "partial".
   */
  private async buildStamped(host: GigaHost, meta: GigaMeta): Promise<string> {
    const loaded = this.load(meta.id);
    if (!loaded?.hf || !loaded.plan || !loaded.raster || !meta.tiles) throw new Error("Missing plan");
    const started = host.now();
    if (meta.current?.retryAt && meta.current.retryAt > started) return "giga-stamp-wait";
    let stamped = 0;
    for (let n = 0; n < STAMP_STEP_TILES && host.now() - started < STAMP_STEP_MS; n++) {
      if (!host.alive()) { this.saveMeta(meta, host.now()); return "paused"; }
      const index = meta.current?.tile ?? pickTile(meta.tiles!, meta.center, meta.center);
      if (index === undefined) {
        this.saveMeta(meta, host.now());
        return this.finished(host, meta, loaded.plan);
      }
      const rect = tileRect(meta.tiles!, index);
      if (!meta.current) meta.current = { tile: index, startedAt: host.now(), blocks: 0, parts: [rect], queued: false };
      const tile = stampTile({ plan: loaded.plan, raster: loaded.raster, hf: loaded.hf, rect });
      if (tile.kind === "empty") { this.finishTile(host, meta, index, "d"); continue; }
      const outcome = await this.sendTile(host, tile.blocks);
      meta.stats.blocks += outcome.applied;
      meta.stats.refused = (meta.stats.refused ?? 0) + outcome.refused;
      if (outcome.failed) {
        const verdict = this.stampFailure(host, meta, index, outcome);
        if (verdict) { this.saveMeta(meta, host.now()); return verdict; }
        continue;
      }
      const settled = tileSettled(outcome, tile.blocks.length);
      this.finishTile(host, meta, index, settled ? "d" : "p");
      stamped++;
      console.info(`Architect gigabuild stamp ${tally(meta.tiles!).done + tally(meta.tiles!).partial}/${meta.stats.tiles}: ${outcome.applied} placed, ${outcome.skipped} unchanged, ${outcome.refused} refused (${tile.wet} wet columns)`);
    }
    this.saveMeta(meta, host.now());
    return stamped ? "giga-stamped" : "giga-stamp-wait";
  }

  /** The blocks of one tile in slices the bridge accepts; a slice that cannot be packed is halved. Stops at the first failure. */
  private async sendTile(host: GigaHost, blocks: StampBlock[]): Promise<StampOutcome> {
    const total: StampOutcome = { applied: 0, skipped: 0, refused: 0 };
    const queue: StampBlock[][] = [];
    for (let at = 0; at < blocks.length; at += STAMP_SOFT_MAX) queue.push(blocks.slice(at, at + STAMP_SOFT_MAX));
    while (queue.length) {
      const slice = queue.shift()!;
      let outcome: StampOutcome;
      try { outcome = await host.stamp!(slice); } catch (error) {
        if (error instanceof RangeError && slice.length > 2_000) {
          const half = Math.ceil(slice.length / 2);
          queue.unshift(slice.slice(0, half), slice.slice(half));
          continue;
        }
        return { ...total, failed: "INTERNAL", detail: error instanceof Error ? error.message.slice(0, 120) : "error" };
      }
      total.applied += outcome.applied; total.skipped += outcome.skipped; total.refused += outcome.refused;
      if (outcome.failed) return { ...total, failed: outcome.failed, detail: outcome.detail };
    }
    return total;
  }

  private finishTile(host: GigaHost, meta: GigaMeta, index: number, mark: "d" | "p") {
    meta.tiles = setTile(meta.tiles!, index, mark);
    if (mark === "p") meta.stats.partial++;
    meta.current = undefined; meta.failures = 0; this.stampErrors = 0;
    const t = tally(meta.tiles);
    if (!meta.mended && (t.done + t.partial) % 8 === 0) host.say(`„${meta.name}“: ${t.done + t.partial} von ${t.total - t.skipped} Abschnitten stehen.`);
  }

  /**
   * What a failed stamp means for the tile. Returns the step outcome when the step must end (the tile waits), or undefined
   * when the tile was given up and the step goes on with the next one.
   */
  private stampFailure(host: GigaHost, meta: GigaMeta, index: number, outcome: StampOutcome): string | undefined {
    const now = host.now();
    const code = outcome.failed!;
    const hold = (ms: number) => { meta.current = { ...meta.current!, retryAt: now + ms }; };
    console.info(`Architect gigabuild stamp failed (${code})`);
    if (code === "DENIED") console.info(`Architect gigabuild stamp denied (${denialSlug(outcome.detail)})`);
    if (code === "PAUSED" || code === "TPS" || code === "LIMIT" || code === "PLAYER_PRESENT" || code === "CONFLICT" || code === "JOURNAL") {
      hold(code === "LIMIT" ? 60_000 : 20_000);
      return "giga-stamp-wait";
    }
    if (code === "UNLOADED" || code === "TIMEOUT") {
      if (++meta.failures < 4) { hold(10_000); return "giga-stamp-wait"; }
      host.note(`Abschnitt ${index + 1}: Der Server konnte ihn nicht bearbeiten (${code}); ich lasse ihn vorerst aus.`);
      this.finishTile(host, meta, index, "p");
      return undefined;
    }
    if (code === "INTERNAL") {
      // Twice in a row means the bridge does not know the request (an older plugin): build by hand until it is updated.
      if (++this.stampErrors >= 2) {
        this.stampDownUntil = now + 15 * 60_000; this.stampErrors = 0;
        console.warn(`Architect gigabuild stamping unavailable (INTERNAL): ${(outcome.detail ?? "").slice(0, 120)}`);
        host.note("Der Server nimmt keine Stempel an; ich baue vorerst Abschnitt für Abschnitt von Hand weiter.");
        meta.current = undefined;
        return "giga-stamp-unsupported";
      }
      hold(5_000);
      return "giga-stamp-wait";
    }
    host.note(`Abschnitt ${index + 1} wurde vom Server abgelehnt (${code}); ich lasse ihn aus.${outcome.detail ? ` Grund: ${outcome.detail.slice(0, 120)}` : ""}`);
    this.finishTile(host, meta, index, "p");
    return undefined;
  }

  private legBuilt(host: GigaHost, meta: GigaMeta) {
    meta.stage = "done";
    this.saveMeta(meta, host.now(), "complete");
    this.afterLeg(host, meta);
    return "giga-leg-built";
  }

  /** No tile is left: a road leg hands over to the next one, a project in its second pass closes quietly, any other one is completed. */
  private finished(host: GigaHost, meta: GigaMeta, plan: MasterPlan) {
    if (meta.leg) return this.legBuilt(host, meta);
    return meta.mended ? this.mended(host, meta) : this.complete(host, meta, plan);
  }

  private mended(host: GigaHost, meta: GigaMeta) {
    const t = tally(meta.tiles!);
    meta.stage = "done";
    this.saveMeta(meta, host.now(), "complete");
    host.note(`„${meta.name}“ ist nachgebessert: ${t.done} Abschnitte stehen${t.partial ? `, ${t.partial} bleiben unvollständig` : ""}.`);
    return "giga-mended";
  }

  private hasJob(meta: GigaMeta) {
    const state = this.db.getArchitectMeta(this.scope + "landmark");
    if (!state) return false;
    try { const s = JSON.parse(state) as LandmarkState; return s.kind === "giga" && (s.recipe as GigaRecipe).project === meta.id; } catch { return false; }
  }

  private advanceTile(host: GigaHost, meta: GigaMeta, index: number, parts: Bounds[], rect: Bounds, mark: "d" | "p", blocks: number) {
    const rest = parts.filter(r => r !== rect && !(r.minX === rect.minX && r.minZ === rect.minZ && r.maxX === rect.maxX && r.maxZ === rect.maxZ));
    meta.stats.blocks += blocks;
    if (rest.length) {
      meta.current = { tile: index, startedAt: host.now(), blocks: 0, parts: rest, queued: false, partial: mark === "p" || meta.current?.partial === true };
    } else {
      const partial = mark === "p" || meta.current?.partial === true;
      meta.tiles = setTile(meta.tiles!, index, partial ? "p" : "d");
      if (partial) meta.stats.partial++;
      meta.current = undefined;
    }
    this.saveMeta(meta, host.now());
    return "giga-tile-done";
  }

  /** The finished (or partly finished) package of the current tile; called by the settlement loop. */
  onPackage(host: GigaHost, state: LandmarkState, complete: boolean, built: number): void {
    const recipe = state.recipe as GigaRecipe;
    const row = recipe.project ? this.db.getGiga(recipe.project) : undefined;
    if (!row) return;
    let meta: GigaMeta;
    try { meta = parseMeta(row.meta); } catch { return; }
    if (!meta.tiles || meta.current === undefined || meta.current.tile !== recipe.tile) return;
    const rect = meta.current.parts[0]!;
    this.advanceTile(host, meta, meta.current.tile, meta.current.parts, rect, complete ? "d" : "p", built);
    const t = tally(meta.tiles!);
    if (!meta.mended && (t.done + t.partial) % 8 === 0) host.say(`„${meta.name}“: ${t.done + t.partial} von ${t.total - t.skipped} Abschnitten stehen.`);
  }

  private complete(host: GigaHost, meta: GigaMeta, plan: MasterPlan) {
    const now = host.now();
    const t = tally(meta.tiles!);
    const hf = this.load(meta.id)?.hf;
    const review = hf ? reviewPlan(plan, hf) : undefined;
    const lessons = this.lessons();
    lessons.history.push({ archetype: plan.archetype, kit: plan.kit, score: meta.approvedScore ?? review?.score ?? 0, name: plan.name, at: now });
    for (const d of review?.defects ?? []) lessons.defects[d.code] = (lessons.defects[d.code] ?? 0) + 1;
    const note = `${plan.archetype}/${plan.kit}: ${(meta.approvedScore ?? 0).toFixed(1)}/10 nach ${meta.atelier.round - 1} Runden${review?.defects.length ? `; offen: ${words(review.defects.slice(0, 3).map(d => d.code))}` : ""}; ${t.partial} Abschnitte unvollständig.`;
    lessons.notes.push(note);
    const previous = lessons.best[plan.archetype];
    if (!previous || previous.score <= (meta.approvedScore ?? 0)) lessons.best[plan.archetype] = { score: meta.approvedScore ?? 0, knobs: meta.atelier.knobs };
    this.saveLessons(lessons);
    meta.lesson = note;
    meta.stage = "done";
    meta.timing = { ...meta.timing, done: now };
    meta.link = { to: meta.home, built: false };
    this.saveMeta(meta, now, "complete");
    this.db.setArchitectMeta(this.scope + NEXT, String(now + this.cfg.cooldownMs));
    host.note(`„${plan.name}“ ist vollendet (${t.done} Abschnitte, ${t.partial} unvollständig). Gelernt: ${note}`);
    host.say(`„${plan.name}“ ist fertig! ${t.done + t.partial} Abschnitte, ${meta.stats.blocks} Blöcke gesetzt.`);
    this.startLeg(host, meta, plan);
    return "giga-complete";
  }

  // ---- long-distance roads ----------------------------------------------------------------------------------------

  /** Begin the road that links a finished site with the place the architect came from; planned leg by leg on the way. */
  private startLeg(host: GigaHost, parent: GigaMeta, plan: MasterPlan) {
    const gate = [...plan.gates].sort((a, b) => planarDistance(a.at, parent.home) - planarDistance(b.at, parent.home))[0];
    const from: V2 = gate ? [Math.round(gate.at[0]), Math.round(gate.at[1])] : [Math.round(parent.center[0]), Math.round(parent.center[1])];
    this.createLeg(host, parent, from, parent.home, 1);
  }

  private createLeg(host: GigaHost, parent: GigaMeta, from: V2, to: V2, ordinal: number) {
    const now = host.now();
    const meta = emptyMeta(randomUUID(), parent.home, Math.floor(Math.random() * 2_147_483_647));
    meta.name = `Fernweg ${ordinal} von ${parent.name}`.slice(0, 48);
    meta.center = from; meta.kit = parent.kit; meta.archetype = "fernweg";
    meta.leg = { to, parent: parent.id, ordinal, kit: parent.kit ?? "timber_town" };
    this.db.putGiga({ id: meta.id, scope: this.scope, status: "scouting", name: meta.name, meta: JSON.stringify(meta), plan: "", terrain: "", raster: "",
      createdAt: now, updatedAt: now });
  }

  private async legStep(host: GigaHost, meta: GigaMeta): Promise<string> {
    const leg = meta.leg!;
    const now = host.now();
    const bot = host.bot;
    if (meta.stage === "build") return this.build(host, meta);
    const p = bot.entity.position;
    const remaining = planarDistance(meta.center, leg.to);
    if (remaining <= 45) return this.finishLeg(host, meta);
    // A busy server holds the stretch for a moment: its start lies far beyond the chunks the bot keeps loaded, so walking there fails.
    if (host.survey && meta.atelier.waitUntil > now) return "giga-leg-wait";
    // With the server's survey the corridor is read from afar: the bot neither walks to each stretch nor waits for chunks.
    const remote = Boolean(host.survey) && now >= this.surveyDownUntil;
    if (!remote && planarDistance([p.x, p.z], meta.center) > 14) {
      const result = await host.travel(meta.center[0], meta.center[1]);
      if (result === "failed" && ++meta.scout.stuck >= 6) return this.abandon(host, meta, "Der Weg zum Startpunkt ist versperrt.", "leg-start");
      this.saveMeta(meta, now);
      return "giga-leg-travel";
    }
    // Scan the corridor ahead, then route to the farthest point the surveyed ground allows.
    const reach = Math.min(remote ? 150 : 105, remaining);
    const margin = 46;
    const from: V2 = [Math.round(meta.center[0]), Math.round(meta.center[1])];
    /** The surveyed ground around the start and the given ends, or the step outcome when it could not be read. */
    const surveyed = async (ends: V2[]): Promise<Heightfield | string> => {
      const minX = Math.floor(Math.min(meta.center[0], ...ends.map(e => e[0])) - margin), maxX = Math.ceil(Math.max(meta.center[0], ...ends.map(e => e[0])) + margin);
      const minZ = Math.floor(Math.min(meta.center[1], ...ends.map(e => e[1])) - margin), maxZ = Math.ceil(Math.max(meta.center[1], ...ends.map(e => e[1])) + margin);
      const hf = new Heightfield(minX, minZ, maxX - minX + 1, maxZ - minZ + 1);
      if (remote) {
        try { await host.survey!.columns(hf, { minX, minZ, maxX, maxZ }, 1); } catch (error) {
          const code = codeOf(error);
          if (LEG_HOLD_CODES.has(code)) {
            if (++meta.hops > LEG_HOLD_LIMIT) return this.abandon(host, meta, "Der Server beantwortet die Vermessung seit einer halben Stunde nicht.", "errors");
            meta.atelier.waitUntil = now + LEG_HOLD_MS;
            this.saveMeta(meta, now);
            console.info(`Architect gigabuild leg survey busy (${code})`);
            return "giga-leg-wait";
          }
          this.surveyDownUntil = now + 15 * 60_000;
          console.warn(`Architect gigabuild survey unavailable (${code}): ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
          return "giga-leg-survey-failed";
        }
      } else {
        const scanned = await scanArea(botReader(bot), hf, { minX, minZ, maxX, maxZ }, { hint: Math.round(p.y), alive: () => host.alive() });
        if (scanned.aborted) return "paused";
      }
      hf.fillUnknown();
      return hf;
    };
    const routeTo = (hf: Heightfield, ends: V2[], dryOnly: boolean, relaxed: { maxSpan?: number } = {}) => {
      for (const candidate of ends) {
        if (dryOnly && hf.wetAt(candidate[0], candidate[1])) continue;
        const found = findRoute(hf, from, candidate, { margin: 30, ...relaxed });
        if (found && found.length >= 2) return { route: found, end: candidate };
      }
      return undefined;
    };
    const direct = legEnds(from, leg.to, LEG_FAN, [reach]);
    const ahead = await surveyed(direct);
    if (typeof ahead === "string") return ahead;
    let hf = ahead, way = routeTo(ahead, direct, false), how: "direct" | "viaduct" | "around" = "direct";
    if (!way && remote) {
      // Water too wide for the usual bridge: one long viaduct to dry land beyond it, rather than a road that stops at the shore.
      way = routeTo(ahead, legViaductEnds(from, leg.to, reach), true, { maxSpan: LEG_VIADUCT });
      if (way) how = "viaduct";
      else {
        // A cliff or a bay across the way: look to the sides and nearer, and take what gets closest to home.
        // The detour ends on dry ground, so no stretch stops on a pier in the open water.
        const fallback = legFallbackEnds(from, leg.to, reach);
        if (fallback.length) {
          const sideways = await surveyed(fallback);
          if (typeof sideways === "string") return sideways;
          hf = sideways;
          way = routeTo(sideways, fallback, true);
          if (way) how = "around";
        }
      }
    }
    if (!way) {
      // Say what stopped it, so a road that dies can be told from one that was never possible.
      leg.why = routeBlocker(ahead, from, direct, { margin: 30 });
      leg.wet = ahead.wetAt(from[0], from[1]);
      console.info(`Architect gigabuild leg blocked (${leg.why})`);
      return this.abandon(host, meta, "Kein gangbarer Weg durch dieses Gelände.", "leg-route");
    }
    const { route, end } = way;
    console.info(`Architect gigabuild leg route (${how})`);
    meta.y = Math.round(hf.groundAt(meta.center[0], meta.center[1]));
    const path = route.map(([x, z]) => [Math.round(x), Math.round(z)] as V2);
    const plan = legPlan(meta, path, leg.kit);
    const fitted = fitPlan(plan, hf);
    meta.tiles = { ...makeTiles(fitted.raster, this.stamping(host) ? STAMP_TILE : TILE), order: [] };
    meta.stats.tiles = tally(meta.tiles).total - tally(meta.tiles).skipped;
    meta.stage = "build";
    meta.hops = 0;
    leg.end = end;
    leg.why = undefined; leg.wet = undefined;
    meta.radius = plan.radius;
    this.saveAll(meta, now, { hf, plan: fitted.plan, raster: fitted.raster });
    host.note(`Fernweg: ${Math.round(planarDistance(meta.center, end))} Blöcke Weg Richtung Heimat geplant.`);
    return "giga-leg-planned";
  }

  private finishLeg(host: GigaHost, meta: GigaMeta) {
    const leg = meta.leg!;
    meta.stage = "done";
    this.saveMeta(meta, host.now(), "complete");
    const parent = this.db.getGiga(leg.parent);
    if (parent) {
      try {
        const p = parseMeta(parent.meta);
        p.stats.roads++; p.link = { to: p.home, built: true };
        this.db.setGigaMeta(parent.id, parent.status, JSON.stringify(p), host.now());
      } catch { /* the leg stands on its own */ }
    }
    host.note("Der Fernweg ist vollendet: Wanderer finden nun zwischen den Orten.");
    return "giga-leg-complete";
  }

  /** Called when the last tile of a leg is placed: the next leg starts where this one ended. */
  afterLeg(host: GigaHost, meta: GigaMeta) {
    const leg = meta.leg!;
    if (!leg.end) return;
    const parent = this.db.getGiga(leg.parent);
    if (!parent) return;
    this.createLeg(host, parseMeta(parent.meta), leg.end, leg.to, leg.ordinal + 1);
  }
}

/** One lane through the countryside, drawn along the surveyed route. */
export function legPlan(meta: GigaMeta, path: V2[], kit: string): MasterPlan {
  const xs = path.map(p => p[0]), zs = path.map(p => p[1]);
  const center: V2 = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2];
  const radius = Math.max(20, Math.min(400, Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 2 + 10));
  return MasterPlanSchema.parse({
    version: 1, id: `leg-${meta.id.slice(0, 8)}`, name: meta.name.replace(/[^\p{L}\p{N} .,-]/gu, " ").slice(0, 48) || "Fernweg",
    archetype: "fernweg", concept: "Ein Weg verbindet zwei Orte.", seed: meta.seed % 2_147_483_647, revision: 0, center, radius, kit, districts: [],
    elements: [{ type: "road", id: "weg", kind: "lane", path, closed: false, width: 3, lamps: "sparse", curb: false, smooth: 0.5, priority: 50 }],
    gates: [], chronicle: []
  });
}

export { planBounds };
