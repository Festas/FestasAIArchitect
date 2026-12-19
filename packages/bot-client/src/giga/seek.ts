import {
  fitPlan, frontierSpots, Heightfield, MACRO_CELL, MacroMap, rankArchetypes, rankMacroSites, scoreSite, siteShares, describeShares,
  type MacroCandidate, type MacroRegionData, type V2
} from "@festas/masterplan";
import { conceive, type Experience } from "./atelier.js";
import type { RegionCache, RegionEntry, WorldIndex, WorldSurvey } from "./survey.js";
import type { GigaMeta, MacroPick, MacroState } from "./types.js";
import type { Exclusion } from "./zones.js";

export interface SeekConfig {
  /** Half-width of the square surveyed around the chosen site. */
  scanRadius: number;
  /** Largest radius a plan may take at the site. */
  planRadius: number;
  minDistance: number;
  /** How far from home the search may reach; the whole generated map when large. */
  reach: number;
  /** Places that reach the finer rounds, and how many survive the terrain profile into the trial round. */
  field: number;
  finalists: number;
  /** Full-resolution slices fetched per step, and the side of one slice in blocks (at most 128: 16 384 columns per request). */
  slicesPerStep: number;
  slice: number;
}

export const SEEK_DEFAULTS: SeekConfig = {
  scanRadius: 270, planRadius: 250, minDistance: 450, reach: 4_500, field: 6, finalists: 3, slicesPerStep: 4, slice: 128
};

export interface SeekHost {
  survey: WorldSurvey;
  now(): number;
  note(text: string): void;
  /** Ground the site must keep clear of (home settlement, finished projects, roads). */
  exclusions(): Exclusion[];
}

export type SeekResult =
  | { kind: "working"; outcome: string }
  | { kind: "chosen"; outcome: string; hf: Heightfield; center: V2 }
  | { kind: "none"; reason: string };

const MAX_REGIONS = 320;
const REGIONS_PER_STEP = 6;
const MIN_MACRO = 0.3;
const MAX_COARSE = 4;
/** A site may lack this share of its columns before the server is asked to generate the rest. */
const MAX_UNKNOWN = 0.03;
const PREGEN_WAIT_MS = 25 * 60_000;
const PREGEN_POLL_MS = 75_000;
/** Cells the server may leave unreached (deadline) in a region that is still kept for later searches. */
const UNREACHED_OK = 8;

const clamp01 = (v: number) => v < 0 ? 0 : v > 1 ? 1 : v;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
const keyOf = (r: RegionEntry) => `${r.rx},${r.rz}`;
const REGION_BLOCKS = MACRO_CELL * 16;
const unreached = (region: MacroRegionData) => { let n = 0; for (let k = 0; k < region.gen.length; k++) if (region.gen[k] === 2) n++; return n; };

/**
 * A region as the server sees it. Cells the server did not get to before its deadline are asked for once more (the chunks
 * it already read are still warm); a region that stays incomplete is used now but not stored for later searches.
 */
async function fetchRegion(host: SeekHost, entry: RegionEntry): Promise<{ region: MacroRegionData; complete: boolean }> {
  let best = await host.survey.macro(entry.rx, entry.rz);
  let missed = unreached(best);
  if (missed > UNREACHED_OK) {
    const again = await host.survey.macro(entry.rx, entry.rz);
    if (unreached(again) < missed) { best = again; missed = unreached(again); }
  }
  return { region: { ...best, stamp: entry.stamp }, complete: missed <= UNREACHED_OK };
}

function regionGap(r: RegionEntry, x: number, z: number) {
  const x0 = r.rx * REGION_BLOCKS, z0 = r.rz * REGION_BLOCKS;
  return Math.hypot(Math.max(x0 - x, 0, x - (x0 + REGION_BLOCKS - 1)), Math.max(z0 - z, 0, z - (z0 + REGION_BLOCKS - 1)));
}

/** Everything beyond the world border, grown inwards by the size of a site, as ground that may not be built on. */
export function borderExclusions(border: number, margin: number): Exclusion[] {
  const limit = border - margin;
  if (!(border > 0) || !(limit > 0)) return [];
  const far = 10_000_000, reason = "die Weltgrenze";
  return [
    { minX: limit, maxX: far, minZ: -far, maxZ: far, reason }, { minX: -far, maxX: -limit, minZ: -far, maxZ: far, reason },
    { minX: -far, maxX: far, minZ: limit, maxZ: far, reason }, { minX: -far, maxX: far, minZ: -far, maxZ: -limit, reason }
  ];
}

export const newMacro = (): MacroState => ({ phase: "survey", round: 1, field: [], cursor: 0, slice: 0, loaded: 0, wanted: 0, pregens: 0, restarts: 0 });

const spot = (p: { x: number; z: number } | readonly [number, number]) =>
  "x" in p ? `x ${Math.round(p.x)}, z ${Math.round(p.z)}` : `x ${Math.round(p[0])}, z ${Math.round(p[1])}`;

/**
 * Chooses where a gigabuild goes by looking at the whole world, the way a person would study a map before breaking
 * ground: the coarse survey of every region first, then the terrain of the most promising places, then a trial plan
 * on each of the best, and finally an exact survey of the winner. Each step does one small piece of that and the state
 * lives in `meta.macro`, so a restart resumes where it stopped.
 */
export class SiteSeeker {
  private readonly map = new MacroMap();
  private readonly regionStamps = new Map<string, number>();
  private readonly regionFailures = new Map<string, number>();
  private known?: { at: number; index: WorldIndex };
  private readonly coarse = new Map<string, Heightfield>();
  private fine?: { key: string; hf: Heightfield };
  /** The map lives in memory only; after a restart a persisted "rank" phase first reloads it (from the region cache, cheaply). */
  private mapReady = false;

  constructor(private readonly cache: RegionCache | undefined, private readonly cfg: SeekConfig = SEEK_DEFAULTS) {}

  /** The macro map as far as it is loaded (for pictures and the chronicle). */
  macroMap() { return this.map; }

  async step(host: SeekHost, meta: GigaMeta, exp: Experience): Promise<SeekResult> {
    const m = (meta.macro ??= newMacro());
    switch (m.phase) {
      case "survey": return this.loadRegions(host, meta, m);
      case "rank": return this.mapReady ? this.rankMap(host, meta, m) : this.loadRegions(host, meta, m);
      case "refine": return this.refine(host, meta, m);
      case "trial": return this.trial(host, meta, m, exp);
      case "detail": return this.detail(host, meta, m);
      case "pregen": return this.pregen(host, meta, m);
    }
  }

  /** The exact survey of the winner is unusable (wet, steep, unreachable): drop it and look at the next place in the field. */
  reject(meta: GigaMeta, why: string, host: SeekHost) {
    const m = meta.macro;
    if (!m) return;
    const gone = m.field.shift();
    if (gone) {
      meta.scout.rejected.push(gone.at ?? [gone.x, gone.z]);
      host.note(`Ort bei ${spot(gone.at ?? gone)} verworfen: ${why}`);
    }
    this.fine = undefined;
    m.slice = 0;
    m.pregen = undefined;
    meta.scout.tries++;
    if (m.field.length) {
      m.phase = "detail"; m.round = 4;
      const next = m.field[0]!;
      meta.center = next.at ?? [next.x, next.z];
    } else {
      m.phase = "rank"; m.round = 1; m.restarts++;
    }
  }

  // ---- survey of the world map --------------------------------------------------------------------------------------

  private async index(host: SeekHost, fresh = false): Promise<WorldIndex> {
    const now = host.now();
    if (!fresh && this.known && now - this.known.at < 10 * 60_000) return this.known.index;
    const index = await host.survey.index();
    this.known = { at: now, index };
    return index;
  }

  private async loadRegions(host: SeekHost, meta: GigaMeta, m: MacroState): Promise<SeekResult> {
    const index = await this.index(host);
    const reach = this.cfg.reach + this.cfg.scanRadius + 300;
    const [hx, hz] = meta.home;
    const wanted = index.regions.filter(r => regionGap(r, hx, hz) <= reach).sort((a, b) => regionGap(a, hx, hz) - regionGap(b, hx, hz)).slice(0, MAX_REGIONS);
    m.wanted = wanted.length;
    const stale = wanted.filter(r => this.regionStamps.get(keyOf(r)) !== r.stamp);
    const batch = stale.slice(0, REGIONS_PER_STEP);
    let failed = 0;
    for (let i = 0; i < batch.length; i += 2) {
      await Promise.all(batch.slice(i, i + 2).map(async entry => {
        try {
          let region = this.cache?.get(entry.rx, entry.rz, entry.stamp);
          if (!region) {
            const fetched = await fetchRegion(host, entry);
            region = fetched.region;
            if (fetched.complete) this.cache?.put(region);
          }
          this.map.addRegion(region);
          this.regionStamps.set(keyOf(entry), entry.stamp);
        } catch (error) {
          failed++;
          // A region that cannot be read twice is left out instead of holding up the whole survey.
          const tries = (this.regionFailures.get(keyOf(entry)) ?? 0) + 1;
          this.regionFailures.set(keyOf(entry), tries);
          if (tries >= 2) this.regionStamps.set(keyOf(entry), entry.stamp);
          if (failed >= batch.length && tries < 2) throw error;
        }
      }));
    }
    m.loaded = this.map.regionCount;
    if (stale.length > batch.length || failed > 0) return { kind: "working", outcome: "giga-macro-survey" };
    m.phase = "rank";
    this.mapReady = true;
    return { kind: "working", outcome: "giga-macro-survey" };
  }

  // ---- round 1: the map ---------------------------------------------------------------------------------------------

  private exclusions(host: SeekHost, index: WorldIndex): Exclusion[] {
    return [...host.exclusions(), ...borderExclusions(index.border, this.cfg.scanRadius + 150)];
  }

  private pick(c: MacroCandidate): MacroPick {
    return { x: c.x, z: c.z, macro: round3(c.score), family: c.family, biome: c.biome.replace(/^minecraft:/, ""), notes: c.notes.slice(0, 3), total: round3(c.score) };
  }

  private async rankMap(host: SeekHost, meta: GigaMeta, m: MacroState): Promise<SeekResult> {
    if (meta.scout.tries >= 8) return { kind: "none", reason: "Ich habe zu viele Plätze verworfen." };
    const index = await this.index(host);
    const now = host.now();
    const exclusions = this.exclusions(host, index);
    const seed = (meta.seed + m.restarts * 977) >>> 0;
    const ranked = rankMacroSites(this.map, {
      home: meta.home, radius: this.cfg.planRadius, minDistance: this.cfg.minDistance, maxDistance: this.cfg.reach, exclusions,
      rejected: meta.scout.rejected, seed, count: this.cfg.field * 2
    });
    const field = ranked.filter(c => c.score >= MIN_MACRO).slice(0, this.cfg.field).map(c => this.pick(c));
    if (!field.length) {
      const waiting = m.pregen && now < m.pregen.until;
      if (!waiting && index.chunky && m.pregens < 2) {
        const spots = frontierSpots(this.map, { home: meta.home, radius: this.cfg.scanRadius + 120, exclusions, count: 3, maxDistance: this.cfg.reach, seed });
        const best = spots[0];
        if (best) {
          m.pregen = { x: best.x, z: best.z, radius: best.radius, asked: 0, next: now, until: now + PREGEN_WAIT_MS, then: "rank" };
          m.phase = "pregen";
          host.note(`Auf der Karte ist nichts Passendes. Ich lasse neues Gelände erzeugen: ${best.why}.`);
          return { kind: "working", outcome: "giga-macro-frontier" };
        }
      }
      if (waiting) { m.phase = "pregen"; return { kind: "working", outcome: "giga-macro-pregen-wait" }; }
      return { kind: "none", reason: `Die Weltkarte zeigt keinen geeigneten Platz (${this.map.regionCount} Regionen geprüft).` };
    }
    m.field = field; m.cursor = 0; m.phase = "refine"; m.round = 2; m.pregen = undefined;
    const list = field.slice(0, 4).map(f => `${f.family} bei ${spot(f)} (${Math.round(f.macro * 100)})`).join("; ");
    host.note(`Runde 1, Blick auf die Weltkarte: ${m.loaded} Regionen gelesen, ${field.length} Orte in der engeren Wahl: ${list}.`);
    return { kind: "working", outcome: "giga-macro-ranked" };
  }

  // ---- round 2: the terrain of each place ----------------------------------------------------------------------------

  private async coarseField(host: SeekHost, x: number, z: number): Promise<Heightfield> {
    const key = `${x},${z}`;
    const hit = this.coarse.get(key);
    if (hit) { this.coarse.delete(key); this.coarse.set(key, hit); return hit; }
    const r = this.cfg.scanRadius;
    const hf = new Heightfield(Math.round(x) - r, Math.round(z) - r, 2 * r + 1, 2 * r + 1);
    await host.survey.columns(hf, hf.bounds, 4);
    hf.fillUnknown();
    this.coarse.set(key, hf);
    while (this.coarse.size > MAX_COARSE) this.coarse.delete(this.coarse.keys().next().value as string);
    return hf;
  }

  /** The best centre within reach of `at`: the profile is scored on the place itself and on a ring of shifted discs. */
  private bestCentre(hf: Heightfield, at: V2) {
    const reach = Math.max(0, Math.min(120, this.cfg.scanRadius - 150));
    const offsets: V2[] = [[0, 0]];
    for (const d of reach > 0 ? [reach / 2, reach] : []) {
      for (let k = 0; k < 8; k++) offsets.push([Math.round(Math.cos(k * Math.PI / 4) * d), Math.round(Math.sin(k * Math.PI / 4) * d)]);
    }
    let best = { center: at, ...scoreSite(hf, at, 150) };
    for (const [dx, dz] of offsets.slice(1)) {
      const center: V2 = [at[0] + dx, at[1] + dz];
      const site = scoreSite(hf, center, 150);
      // A shifted disc must be clearly better to move the pick: the map already liked the original spot.
      if (site.score > best.score + 0.03) best = { center, ...site };
    }
    return best;
  }

  private async refine(host: SeekHost, meta: GigaMeta, m: MacroState): Promise<SeekResult> {
    const pick = m.field[m.cursor];
    if (!pick) {
      m.field.sort((a, b) => b.total - a.total);
      const finalists = m.field.slice(0, this.cfg.finalists);
      const dropped = m.field.length - finalists.length;
      m.field = finalists; m.cursor = 0; m.phase = "trial"; m.round = 3;
      host.note(`Runde 2, Geländeprofil: ${finalists.map(f => `${spot(f.at ?? f)} (${Math.round(f.total * 100)})`).join("; ")} bleiben${dropped > 0 ? `, ${dropped} fallen heraus` : ""}.`);
      return { kind: "working", outcome: "giga-macro-refined" };
    }
    const hf = await this.coarseField(host, pick.x, pick.z);
    const best = this.bestCentre(hf, [pick.x, pick.z]);
    const ranks = rankArchetypes(hf, best.center, this.cfg.planRadius);
    const suit = ranks[0]?.suitability ?? 0;
    pick.at = best.center; pick.site = round3(best.score); pick.archetype = ranks[0]?.id;
    pick.total = round3(0.4 * pick.macro + 0.45 * best.score + 0.15 * suit);
    m.cursor++;
    host.note(`Runde 2, Gelände bei ${spot(best.center)}: ${best.notes[0] ?? "ohne Besonderheit"}; Wertung ${Math.round(best.score * 100)}${pick.archetype ? `, am ehesten „${pick.archetype}“` : ""}.`);
    return { kind: "working", outcome: "giga-macro-profile" };
  }

  // ---- round 3: a trial plan on each finalist -------------------------------------------------------------------------

  private async trial(host: SeekHost, meta: GigaMeta, m: MacroState, exp: Experience): Promise<SeekResult> {
    const pick = m.field[m.cursor];
    if (!pick) {
      m.field.sort((a, b) => b.total - a.total);
      const winner = m.field[0]!;
      meta.center = winner.at ?? [winner.x, winner.z];
      m.cursor = 0; m.slice = 0; m.phase = "detail"; m.round = 4;
      this.fine = undefined;
      host.note(`Runde 3, Probeentwürfe: Der Platz bei ${spot(meta.center)} (${winner.family}, ${winner.biome}) gewinnt mit ${Math.round(winner.total * 100)}.`);
      return { kind: "working", outcome: "giga-macro-trial" };
    }
    const center = pick.at ?? [pick.x, pick.z];
    const hf = await this.coarseField(host, pick.x, pick.z);
    let trial = 0, line = "kein Entwurf möglich";
    const result = await conceive({ hf, center, maxRadius: this.cfg.planRadius, seed: (meta.seed + m.cursor * 131) % 2_147_483_647, exp });
    const best = result.drafts[0];
    if (best) {
      const fitted = fitPlan(best.plan, hf);
      const perColumn = fitted.report.earthworks / Math.max(1, fitted.report.gradedColumns);
      const dropRate = fitted.report.dropped.length / Math.max(1, best.plan.elements.length);
      trial = clamp01(0.55 * best.review.score / 10 + 0.25 * (1 - Math.min(1, perColumn / 8)) + 0.2 * (1 - Math.min(1, dropRate / 0.2)));
      line = `„${best.plan.archetype}“ ${best.review.score.toFixed(1)}/10, ${perColumn.toFixed(1)} Blöcke Erdarbeit je bearbeiteter Spalte, ${fitted.report.dropped.length} Elemente ohne Platz`;
    }
    pick.trial = round3(trial);
    pick.total = round3(0.5 * pick.total + 0.5 * trial);
    m.cursor++;
    host.note(`Runde 3, Probeentwurf bei ${spot(center)}: ${line}. Gesamtwertung ${Math.round(pick.total * 100)}.`);
    return { kind: "working", outcome: "giga-macro-draft" };
  }

  // ---- round 4: the exact survey of the winner ------------------------------------------------------------------------

  private slices(centre: V2) {
    const r = this.cfg.scanRadius, side = Math.min(128, this.cfg.slice);
    const out: { minX: number; minZ: number; maxX: number; maxZ: number }[] = [];
    for (let z = centre[1] - r; z <= centre[1] + r; z += side) {
      for (let x = centre[0] - r; x <= centre[0] + r; x += side) {
        out.push({ minX: x, minZ: z, maxX: Math.min(x + side - 1, centre[0] + r), maxZ: Math.min(z + side - 1, centre[1] + r) });
      }
    }
    return out;
  }

  private async detail(host: SeekHost, meta: GigaMeta, m: MacroState): Promise<SeekResult> {
    const pick = m.field[0];
    if (!pick) { m.phase = "rank"; return { kind: "working", outcome: "giga-macro-restart" }; }
    const at = pick.at ?? [pick.x, pick.z];
    const centre: V2 = [Math.round(at[0]), Math.round(at[1])];
    meta.center = centre;
    const r = this.cfg.scanRadius;
    const key = `${centre[0]},${centre[1]}`;
    if (!this.fine || this.fine.key !== key) {
      this.fine = { key, hf: new Heightfield(centre[0] - r, centre[1] - r, 2 * r + 1, 2 * r + 1) };
      m.slice = 0;
    }
    const slices = this.slices(centre);
    const upto = Math.min(slices.length, m.slice + this.cfg.slicesPerStep);
    for (let i = m.slice; i < upto; i++) await host.survey.columns(this.fine.hf, slices[i]!, 1);
    m.slice = upto;
    if (m.slice < slices.length) return { kind: "working", outcome: "giga-macro-detail" };
    const hf = this.fine.hf;
    const area = { minX: centre[0] - 150, minZ: centre[1] - 150, maxX: centre[0] + 150, maxZ: centre[1] + 150 };
    const stats = hf.stats(area, 4);
    const unknown = stats.unknown / Math.max(1, stats.samples + stats.unknown);
    if (unknown > MAX_UNKNOWN) {
      const now = host.now();
      if (!meta.macro?.pregen && m.pregens < 3) {
        m.pregen = { x: centre[0], z: centre[1], radius: r + 100, asked: 0, next: now, until: now + PREGEN_WAIT_MS, then: "detail" };
        m.phase = "pregen";
        host.note(`Runde 4: ${Math.round(unknown * 100)} % des Bauplatzes bei ${spot({ x: centre[0], z: centre[1] })} sind noch nicht erzeugt. Ich lasse sie mit Chunky vorladen.`);
        return { kind: "working", outcome: "giga-macro-frontier" };
      }
      this.reject(meta, "Das Gelände fehlt und lässt sich nicht erzeugen.", host);
      return { kind: "working", outcome: "giga-site-rejected" };
    }
    const shares = siteShares(hf, centre, 200, 10);
    host.note(`Runde 4, Feinvermessung abgeschlossen: ${Math.round(stats.wet * 100)} % Wasser, Höhen ${stats.min}–${stats.max}, Biom: ${describeShares(shares)}.`);
    return { kind: "chosen", outcome: "giga-site-chosen", hf, center: centre };
  }

  // ---- chunk pre-generation ---------------------------------------------------------------------------------------------

  private async pregen(host: SeekHost, meta: GigaMeta, m: MacroState): Promise<SeekResult> {
    const p = m.pregen;
    if (!p) { m.phase = "rank"; return { kind: "working", outcome: "giga-macro-restart" }; }
    const now = host.now();
    if (now < p.next) return { kind: "working", outcome: "giga-macro-pregen-wait" };
    if (now > p.until) {
      m.pregen = undefined;
      if (p.then === "detail") { this.reject(meta, "Die Gegend wurde nicht rechtzeitig erzeugt.", host); return { kind: "working", outcome: "giga-site-rejected" }; }
      return { kind: "none", reason: "Das neue Gelände wurde nicht rechtzeitig erzeugt." };
    }
    if (!p.asked) {
      const reply = await host.survey.pregen(p.x, p.z, p.radius);
      if (!reply.accepted) { p.next = now + Math.max(30, reply.retryInSeconds) * 1000; return { kind: "working", outcome: "giga-macro-pregen-wait" }; }
      p.asked = now; p.next = now + PREGEN_POLL_MS; m.pregens++;
      host.note(`Chunky erzeugt jetzt das Gelände um ${spot(p)} (Radius ${p.radius}). ${reply.detail}`.slice(0, 280));
      return { kind: "working", outcome: "giga-macro-pregen" };
    }
    p.next = now + PREGEN_POLL_MS;
    if (p.then === "rank") {
      // New chunks change the region files; reloading the index finds the regions that are worth another look.
      await this.index(host, true);
      m.phase = "survey";
      return { kind: "working", outcome: "giga-macro-pregen-poll" };
    }
    const r = this.cfg.scanRadius;
    const probe = new Heightfield(p.x - r, p.z - r, 2 * r + 1, 2 * r + 1);
    const seen = await host.survey.columns(probe, probe.bounds, 8);
    const missing = seen.missing / Math.max(1, seen.measured + seen.missing);
    if (missing <= MAX_UNKNOWN) {
      m.pregen = undefined; m.phase = "detail"; m.slice = 0; this.fine = undefined;
      host.note("Das Gelände ist erzeugt; ich vermesse den Bauplatz jetzt genau.");
    }
    return { kind: "working", outcome: "giga-macro-pregen-poll" };
  }
}
