/** Persistent state of a gigabuild project. The heavy blobs (plan, terrain, raster) live in their own table columns. */
import type { Bounds } from "@festas/masterplan";
import type { RouteBlocker } from "./route.js";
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

/** One place in the running for the next project, with what each round of the site search found out about it. */
export interface MacroPick {
  x: number;
  z: number;
  /** Verdict of the map round (0..1). */
  macro: number;
  family: string;
  biome: string;
  notes: string[];
  /** Round 2: the best centre found near the pick by the terrain profile, and the site score there. */
  at?: [number, number];
  site?: number;
  archetype?: string;
  /** Round 3: how a rule-drawn trial plan fared on this ground (0..1). */
  trial?: number;
  /** Running verdict, the field is ordered by it. */
  total: number;
}

/**
 * State of the macro site search, which replaces the physical scouting tour: the world map first, then ever finer looks
 * at fewer places, and only then a plan. `phase` names the work of the next step; `round` is the number the chronicle shows.
 */
export interface MacroState {
  phase: "survey" | "rank" | "refine" | "trial" | "detail" | "pregen";
  round: number;
  field: MacroPick[];
  /** Candidate the refine and trial rounds work on next (index into `field`). */
  cursor: number;
  /** Slices of the full-resolution survey of the winner done so far. */
  slice: number;
  /** Regions of the world map loaded, and how many the search wants. */
  loaded: number;
  wanted: number;
  /** Chunk pre-generations requested for this project. */
  pregens: number;
  pregen?: { x: number; z: number; radius: number; asked: number; next: number; until: number; then: "rank" | "detail" };
  /** Times the whole search came up empty and started over with more ground excluded. */
  restarts: number;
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
  /** Present while the site is chosen from the world map; absent for the physical tour. */
  macro?: MacroState;
  tiles?: Tiles;
  /**
   * Tile being built right now: its rectangles still to build (a crowded tile is split), and whether a package is queued.
   * `retryAt` holds a stamped tile back while the server is busy.
   */
  current?: { tile: number; startedAt: number; blocks: number; parts: Bounds[]; queued: boolean; partial?: boolean; retryAt?: number };
  /** Consecutive packages that could not be created (unloaded, blocked); the project is abandoned past a limit. */
  failures: number;
  /** Travel steps taken toward the current waypoint or tile; a runaway count skips the target. */
  hops: number;
  /** Present on road legs: the Fernweg built piece by piece toward `to`; `retried` is when a stretch that gave up unplanned was given another try, `router` the router version of that try (absent: 1), `why` what kept it from its goal and `wet` that it started in water. */
  leg?: { to: [number, number]; parent: string; ordinal: number; kit: string; end?: [number, number]; retried?: number; router?: number; why?: RouteBlocker; wet?: boolean };
  stats: { blocks: number; tiles: number; partial: number; roads: number; refused?: number };
  /** Plan quality at approval and the post-mortem written at completion. */
  approvedScore?: number;
  lesson?: string;
  link?: { to: [number, number]; built: boolean };
  /** When the tiles the bridge had turned away were reopened for a second pass (done at most once per project). */
  mended?: number;
  /** Milliseconds: when the plan was approved and the first block was next, and when the last tile was placed. The founding is the row's `createdAt`. */
  timing?: { planned?: number; done?: number };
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
