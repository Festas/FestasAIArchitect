/** Persistent state of a gigabuild project. The heavy blobs (plan, terrain, raster) live in their own table columns. */
import type { Bounds } from "@festas/masterplan";
export const TILE = 40;
export type GigaStatus = "scouting" | "planning" | "building" | "complete" | "abandoned";
export type GigaStage = "scout" | "concept" | "layout" | "revise" | "verify" | "fit" | "build" | "done";

export interface Round {
  n: number;
  archetype: string;
  score: number;
  /** What the critic found and what was changed; shown in the architect's chronicle. */
  note: string;
}

export interface Tiles {
  minX: number;
  minZ: number;
  cols: number;
  rows: number;
  /** One char per tile, row-major: "." todo, "d" done, "p" partial, "s" skipped (nothing to build). */
  state: string;
  /** Build order (tile indices). */
  order: number[];
  size: number;
}

export interface GigaMeta {
  v: 1;
  id: string;
  name: string;
  stage: GigaStage;
  /** Where the bot stood when it decided to found the project. */
  home: [number, number];
  center: [number, number];
  /** Ground height at the centre, for the map. */
  y?: number;
  radius: number;
  seed: number;
  kit?: string;
  archetype?: string;
  concept?: string;
  scout: {
    /** Viewpoints still to visit for the terrain survey, in order. */
    waypoints: [number, number][];
    next: number;
    /** Candidate sites already examined and rejected. */
    rejected: [number, number][];
    tries: number;
    /** Consecutive failures to reach the current waypoint. */
    stuck: number;
    /** Scans of the current viewpoint that found mostly unloaded chunks (they stream in after a teleport). */
    loads?: number;
  };
  atelier: {
    round: number;
    rounds: Round[];
    bestScore: number;
    /** Index of the LLM-assisted step done last, so a restart resumes where it left off. */
    step: "idea" | "reflect" | "vision" | "settle";
    llmCalls: number;
    paid: boolean;
    /** Earliest time at which the next LLM step may run (free-quota pacing); 0 when ready. */
    waitUntil: number;
    /** Quota waits survived; after enough, the deterministic path continues alone. */
    waits: number;
    knobs: Record<string, number | string | boolean>;
    avoid: string[];
    thoughts: string[];
  };
  tiles?: Tiles;
  /** Tile being built right now: its rectangles still to build (a crowded tile is split), and whether a package is queued. */
  current?: { tile: number; startedAt: number; blocks: number; parts: Bounds[]; queued: boolean; partial?: boolean };
  /** Consecutive packages that could not be created (unloaded, blocked); the project is abandoned past a limit. */
  failures: number;
  /** Travel steps taken toward the current waypoint or tile; a runaway count skips the target. */
  hops: number;
  /** Present on road legs: the Fernweg built piece by piece toward `to`. */
  leg?: { to: [number, number]; parent: string; ordinal: number; kit: string; end?: [number, number] };
  stats: { blocks: number; tiles: number; partial: number; roads: number };
  /** Plan quality at approval and the post-mortem written at completion. */
  approvedScore?: number;
  lesson?: string;
  link?: { to: [number, number]; built: boolean };
}

export const emptyMeta = (id: string, home: [number, number], seed: number): GigaMeta => ({
  v: 1, id, name: "Neues Großprojekt", stage: "scout", home, center: home, radius: 150, seed,
  scout: { waypoints: [], next: 0, rejected: [], tries: 0, stuck: 0 },
  atelier: { round: 0, rounds: [], bestScore: 0, step: "idea", llmCalls: 0, paid: false, waitUntil: 0, waits: 0, knobs: {}, avoid: [], thoughts: [] },
  failures: 0, hops: 0, stats: { blocks: 0, tiles: 0, partial: 0, roads: 0 }
});

export function parseMeta(text: string): GigaMeta {
  const meta = JSON.parse(text) as GigaMeta;
  if (meta?.v !== 1 || typeof meta.id !== "string" || !Array.isArray(meta.center) || !meta.scout || !meta.atelier) {
    throw new Error("Gigabuild state is corrupt");
  }
  return meta;
}

/** Lessons carried from project to project (what worked, what the critic complained about). */
export interface GigaLessons {
  v: 1;
  /** Archetype ids with their final scores, newest last. */
  history: { archetype: string; kit: string; score: number; name: string; at: number }[];
  /** Defect codes seen most often, with counts. */
  defects: Record<string, number>;
  /** Free-text insights, newest last (kept short). */
  notes: string[];
  /** Knob values of the best plan per archetype. */
  best: Record<string, { score: number; knobs: Record<string, number | string | boolean> }>;
}
export const emptyLessons = (): GigaLessons => ({ v: 1, history: [], defects: {}, notes: [], best: {} });
