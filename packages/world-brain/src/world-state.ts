import type { TerrainSnapshot, VolumeSnapshot } from "@festas/shared";
import { certifySkill, SEED_ARCHETYPES, SkillProgramSchema } from "@festas/voxel-forge";
import { createHash } from "node:crypto";
import { z } from "zod";

export interface SpatialSummary {
  world: string;
  bounds: { min: readonly [number, number, number]; max: readonly [number, number, number] };
  biomeCounts: Record<string, number>;
  minSurfaceY: number;
  maxSurfaceY: number;
  meanSlope: number;
  waterColumns: number;
  deepestObservedWater: number;
  undergroundAirBlocks: number;
  openAirBlocks: number;
  paletteCounts: Record<string, number>;
  columns: SpatialColumn[];
  strata: Array<{ baseY:number; materials:Record<string,number> }>;
  footprints: Array<{ min:[number,number]; max:[number,number]; area:number; perimeter:number; clipped:boolean }>;
  settlementEdge: Array<[number,number]>;
  caverns: Array<{ size: number; minY: number; maxY: number; touchesEdge: boolean }>;
  roadAxes: Array<{ x: number; z: number; direction: "x" | "z"; length: number }>;
  coastColumns: number;
  cliffColumns: number;
  ravineColumns: number;
  builtColumns: number;
  longestSightline: number;
}

export interface SpatialColumn {
  x: number; z: number; bedY: number; waterY: number | null; depth: number;
  gradient: [number,number];
  skyFrom: number; cliff: boolean; ravine: boolean; coast: boolean; built: boolean; road: boolean;
}

/** Four-connected fabric excludes through roads; edge columns include streets and clipped tile borders. */
function traceDevelopment(columns:SpatialColumn[],depth:number) {
  const footprints:SpatialSummary["footprints"] = [];
  const settlementEdge:SpatialSummary["settlementEdge"] = [];
  const visited = new Uint8Array(columns.length);
  const neighbours = (n:number) => [n-depth,n+depth,n%depth ? n-1 : -1,(n+1)%depth ? n+1 : -1];
  for (const [index,c] of columns.entries()) {
    if (!c.built && !c.road) continue;
    if (neighbours(index).some(k => !columns[k]?.road && !columns[k]?.built)) settlementEdge.push([c.x,c.z]);
    if (visited[index] || c.road) continue;
    const pending = [index];
    visited[index] = 1;
    let x0=c.x,x1=c.x,z0=c.z,z1=c.z,area=0,perimeter=0,clipped=false;
    while (pending.length) {
      const at = pending.pop()!, { x,z } = columns[at];
      area++;
      x0=Math.min(x0,x); x1=Math.max(x1,x); z0=Math.min(z0,z); z1=Math.max(z1,z);
      for (const k of neighbours(at)) {
        if (!columns[k]) clipped=true;
        if (!columns[k]?.built || columns[k].road) perimeter++;
        else if (!visited[k]) { visited[k]=1; pending.push(k); }
      }
    }
    footprints.push({min:[x0,z0],max:[x1,z1],area,perimeter,clipped});
  }
  return { footprints,settlementEdge };
}

export function analyzeSpatialContext(terrain: TerrainSnapshot, volume: VolumeSnapshot): SpatialSummary {
  if (terrain.bounds.world !== volume.bounds.world ||
      terrain.bounds.min.some((value, axis) => value !== volume.bounds.min[axis]) ||
      terrain.bounds.max.some((value, axis) => value !== volume.bounds.max[axis])) {
    throw new Error("Spatial snapshots do not describe the same bounds");
  }
  if (terrain.claimRevision !== volume.claimRevision) throw new Error("Spatial snapshot revision changed");
  const biomeCounts: Record<string, number> = {};
  const paletteCounts: Record<string, number> = {};
  const terrainByColumn = new Map(terrain.columns.map(column => [`${column.x},${column.z}`, column]));
  let minSurfaceY = Number.MAX_SAFE_INTEGER;
  let maxSurfaceY = Number.MIN_SAFE_INTEGER;
  let slope = 0, waterColumns = 0, deepestObservedWater = 0;
  for (const column of terrain.columns) {
    biomeCounts[column.biome] = (biomeCounts[column.biome] ?? 0) + 1;
    minSurfaceY = Math.min(minSurfaceY, column.surfaceY);
    maxSurfaceY = Math.max(maxSurfaceY, column.surfaceY);
    slope += column.slope;
    if (column.waterY !== null) waterColumns += 1;
  }
  const [minX, minY, minZ] = volume.bounds.min;
  const [maxX, maxY, maxZ] = volume.bounds.max;
  const width = maxX - minX + 1, height = maxY - minY + 1, depth = maxZ - minZ + 1;
  if (volume.indices.length !== width * height * depth || terrainByColumn.size !== width * depth) {
    throw new Error("Incomplete spatial snapshots");
  }
  const base = volume.palette.map(state => state.split("[")[0].replace(/^minecraft:/, ""));
  let undergroundAirBlocks = 0, openAirBlocks = 0;
  const underground = new Uint8Array(volume.indices.length);
  const layers = new Map<number,Record<string,number>>();
  const columns: SpatialColumn[] = [];
  const heights = (x: number, z: number) => terrainByColumn.get(`${x},${z}`);
  const air = new Set(["air", "cave_air", "void_air"]);
  const wet = new Set(["water", "bubble_column", "seagrass", "tall_seagrass", "kelp", "kelp_plant"]);
  for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
    const column = heights(x, z);
    if (!column) throw new Error("Spatial snapshot column missing");
    const { surfaceY, waterY } = column;
    const start = ((x - minX) * depth + (z - minZ)) * height;
    let skyFrom = maxY + 1, waterDepth = 0, built = false, road = false;
    for (let y = maxY; y >= minY; y--) {
      const index = start + y - minY;
      const id = volume.indices[index], state = volume.palette[id], name = base[id];
      if (!state) throw new Error("Invalid volume palette index");
      paletteCounts[state] = (paletteCounts[state] ?? 0) + 1;
      if (air.has(name)) {
        if (y < surfaceY) { underground[index] = 1; undergroundAirBlocks++; }
        else openAirBlocks++;
        if (y + 1 === skyFrom) skyFrom = y;
      } else if (waterY !== null && y === waterY - waterDepth && wet.has(name)) {
        waterDepth++;
      } else if (y < surfaceY && !wet.has(name)) {
        const baseY = Math.floor(y/8)*8;
        let materials = layers.get(baseY);
        if (!materials) { materials={}; layers.set(baseY,materials); }
        materials[state] = (materials[state] ?? 0)+1;
      }
      if (y >= surfaceY - 3) {
        if (/_planks$|_stairs$|_door$|_slab$|_bricks$|glass|_concrete$|lantern|_fence$/.test(name)) built = true;
        if (y === surfaceY && /^(dirt_path|stone_bricks|cobblestone|packed_mud|smooth_stone)$/.test(name)) road = true;
      }
    }
    deepestObservedWater = Math.max(deepestObservedWater, waterDepth);
    const neighbours = [heights(x - 1, z), heights(x + 1, z), heights(x, z - 1), heights(x, z + 1)];
    const gradient = (a:number,b:number) => ((neighbours[b]?.surfaceY ?? surfaceY)-(neighbours[a]?.surfaceY ?? surfaceY)) /
      (neighbours[a] && neighbours[b] ? 2 : 1);
    const high = (dx:number,dz:number) => {
      for (let n=1;n<=6;n++) {
        const across = heights(x+n*dx,z+n*dz);
        if (!across) break;
        if (across.surfaceY >= surfaceY+3) return true;
      }
      return false;
    };
    columns.push({ x, z, bedY: surfaceY, waterY, depth: waterDepth, skyFrom, built, road,
      gradient:[gradient(0,1),gradient(2,3)],
      coast: waterY === null && neighbours.some(c => c && c.waterY !== null),
      cliff: neighbours.some(c => c && Math.abs(c.surfaceY - surfaceY) >= 4),
      ravine: high(-1,0) && high(1,0) || high(0,-1) && high(0,1) });
  }
  const caverns: SpatialSummary["caverns"] = [];
  const stack: number[] = [];
  const visit = (i: number) => { if (underground[i]) { underground[i] = 0; stack.push(i); } };
  for (let index = 0; index < underground.length; index++) {
    if (!underground[index]) continue;
    const cave = { size: 0, minY: maxY, maxY: minY, touchesEdge: false };
    visit(index);
    while (stack.length) {
      const i = stack.pop()!, y = i % height, z = Math.floor(i / height) % depth, x = Math.floor(i / (depth * height));
      cave.size++;
      cave.minY = Math.min(cave.minY, y + minY);
      cave.maxY = Math.max(cave.maxY, y + minY);
      if (x === 0 || x === width - 1 || z === 0 || z === depth - 1 || y === 0) cave.touchesEdge = true;
      if (y > 0) visit(i - 1);
      if (y + 1 < height) visit(i + 1);
      if (z > 0) visit(i - height);
      if (z + 1 < depth) visit(i + height);
      if (x > 0) visit(i - depth * height);
      if (x + 1 < width) visit(i + depth * height);
    }
    caverns.push(cave);
  }
  caverns.sort((a,b) => b.size - a.size);
  const roadAxes: SpatialSummary["roadAxes"] = [];
  let longestSightline = 0;
  for (const direction of ["x", "z"] as const) {
    const alongX = direction === "x";
    for (let n = 0; n < (alongX ? depth : width); n++) {
      let run = 0, visible = 0, eye = 0;
      for (let k = 0; k < (alongX ? width : depth); k++) {
        const c = columns[alongX ? k * depth + n : n * depth + k];
        run = c.road ? run + 1 : 0;
        if (run === 3) roadAxes.push({ direction, length: run, x: c.x - (alongX ? 2 : 0), z: c.z - (alongX ? 0 : 2) });
        if (run > 3) roadAxes[roadAxes.length - 1].length = run;
        if (!visible || c.skyFrom > eye) { visible = 0; eye = c.bedY + 2; }
        if (c.skyFrom <= eye && eye <= maxY) longestSightline = Math.max(longestSightline, ++visible);
      }
    }
  }
  return {
    world: terrain.bounds.world,
    bounds: { min: [...terrain.bounds.min], max: [...terrain.bounds.max] },
    biomeCounts,
    minSurfaceY,
    maxSurfaceY,
    meanSlope: terrain.columns.length ? slope / terrain.columns.length : 0,
    waterColumns,
    deepestObservedWater,
    undergroundAirBlocks,
    openAirBlocks,
    paletteCounts, columns, caverns, roadAxes, longestSightline,
    strata:[...layers].sort(([a],[b]) => a-b).map(([baseY,materials]) => ({baseY,materials})),
    ...traceDevelopment(columns,depth),
    coastColumns: columns.filter(c => c.coast).length, cliffColumns: columns.filter(c => c.cliff).length,
    ravineColumns: columns.filter(c => c.ravine).length, builtColumns: columns.filter(c => c.built).length
  };
}

const prose = z.string().trim().min(1).max(180);
export const CivilizationSchema = z.strictObject({
  factions:z.array(z.strictObject({ name:prose.max(40),motive:prose })).min(2).max(5),
  export:prose.max(60), style:prose, story:prose, diplomacy:z.enum(["alliance","rivalry"]), treaty:prose
});

const LoreRegionSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(120),
  culture: z.string().min(1).max(120),
  era: z.string().min(1).max(120),
  eras:z.array(z.strictObject({ name:z.string().min(1).max(120),since:z.int().nonnegative() })).max(64).optional(),
  civilization:CivilizationSchema.optional(),
  aesthetic: z.string().min(1).max(500),
  settlementIds: z.array(z.string().min(1).max(64)).max(1_000),
  relations: z.array(z.object({
    regionId: z.string().min(1).max(64),
    kind: z.enum(["trade", "rivalry", "alliance", "history"]),
    note: z.string().max(500)
  }).strict()).max(1_000),
  updatedAt: z.number().int().nonnegative()
}).strict();
export type LoreRegion = z.infer<typeof LoreRegionSchema>;

export interface WorldBrainStore {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

const SkillSchema = z.object({
  id: z.string().min(1).max(64),
  version: z.string().min(1).max(32),
  kind: z.string().min(1).max(64),
  generator: z.string().min(1).max(64),
  description: z.string().min(1).max(500),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  seed: z.boolean(),
  successfulRuns: z.number().int().min(0),
  averageScore: z.number().min(0).max(10).nullable()
}).strict();
export type ProceduralSkill = z.infer<typeof SkillSchema>;

const LessonSchema = z.object({
  id: z.string().min(1).max(64),
  category: z.enum(["palette", "proportion", "terrain", "path", "failure"]),
  summary: z.string().min(1).max(500),
  score: z.number().min(0).max(10),
  recordedAt: z.number().int().nonnegative()
}).strict();
export type MetaLearningLesson = z.infer<typeof LessonSchema>;

const ChronicleSchema = z.object({
  id: z.string().min(1).max(64),
  at: z.number().int().nonnegative(),
  event: z.enum(["survey", "goal", "build", "critique", "renewal", "quota", "lore"]),
  summary: z.string().min(1).max(500),
  model: z.string().max(128).optional(),
  tokenCount: z.number().int().nonnegative().optional()
}).strict();
export type ChronicleEntry = z.infer<typeof ChronicleSchema>;

function readVersioned<T>(store: WorldBrainStore, key: string, schema: z.ZodType<T>, max: number): T[] {
  const raw = store.get(key);
  if (!raw) return [];
  if (Buffer.byteLength(raw, "utf8") > 60_000) throw new Error(`Persistent ${key} data exceeds the metadata limit`);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error(`Persistent ${key} data is corrupt`); }
  const envelope = z.object({ version: z.literal(1), entries: z.array(schema).max(max) }).strict().safeParse(parsed);
  if (!envelope.success) throw new Error(`Persistent ${key} data is invalid`);
  return envelope.data.entries;
}

function writeVersioned<T>(store: WorldBrainStore, key: string, entries: T[]): void {
  const serialized = JSON.stringify({ version: 1, entries });
  if (Buffer.byteLength(serialized, "utf8") > 60_000) throw new RangeError(`Persistent ${key} data exceeds the metadata limit`);
  store.set(key, serialized);
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export class ProceduralSkillRegistry {
  constructor(private readonly store: WorldBrainStore) {}

  list(): ProceduralSkill[] {
    return readVersioned(this.store, "world-skills-v1", SkillSchema, 64);
  }

  register(input: ProceduralSkill): void {
    const skill = SkillSchema.parse(input);
    const entries = this.list().filter(item => item.id !== skill.id);
    entries.push(skill);
    if (entries.length > 64) throw new RangeError("Procedural skill registry is full");
    writeVersioned(this.store, "world-skills-v1", entries);
  }

  initialize() {
    const old = this.list();
    const seeds = SEED_ARCHETYPES.map(({ kind, description }) => {
      const id = `seed-${kind}`, version = "2", hash = digest(`${version}:${kind}:${description}`);
      const existing = old.find(s => s.id === id && s.seed && s.digest === hash);
      return existing ?? { id, version, kind, description, generator: kind, digest: hash, seed: true,
        successfulRuns: 0, averageScore: null };
    });
    const merged = [...seeds,...old.filter(s => !s.seed)];
    if (merged.length > 64) throw new RangeError("Procedural skill registry is full");
    writeVersioned(this.store,"world-skills-v1",merged);
  }

  install(input: unknown) {
    const program = certifySkill(input);
    const raw = JSON.stringify(program), hash = digest(raw);
    const skill: ProceduralSkill = { id: `tool-${program.id}`, version: "1", kind: "skill", generator: program.id,
      description: program.description, digest: hash, seed: false, averageScore: null, successfulRuns: 0 };
    if (this.list().some(s => s.id === skill.id)) throw new Error("Skill already installed");
    this.store.set(hash,raw);
    this.register(skill);
    return skill;
  }

  program(id: string) {
    const skill = this.list().find(s => s.id === id && !s.seed);
    const raw = skill && this.store.get(skill.digest);
    if (!skill || !raw || digest(raw) !== skill.digest) throw new Error("Skill is missing or corrupt");
    return SkillProgramSchema.parse(JSON.parse(raw));
  }

  score(id: string, score: number) {
    const skill = this.list().find(s => s.id === id);
    if (!skill) throw new Error("Unknown procedural skill");
    this.register({ ...skill, successfulRuns: skill.successfulRuns+1,
      averageScore: ((skill.averageScore ?? 0)*skill.successfulRuns + score)/(skill.successfulRuns+1) });
  }
}

export class MetaLearningMemory {
  constructor(private readonly store: WorldBrainStore) {}

  lessons(): MetaLearningLesson[] {
    return readVersioned(this.store, "world-learning-v1", LessonSchema, 64);
  }

  record(input: MetaLearningLesson): void {
    const lesson = LessonSchema.parse(input);
    const entries = [...this.lessons().filter(item => item.id !== lesson.id), lesson].slice(-64);
    writeVersioned(this.store, "world-learning-v1", entries);
  }
}

export class ArchitectChronicle {
  constructor(private readonly store: WorldBrainStore) {}

  entries(): ChronicleEntry[] {
    return readVersioned(this.store, "architect-chronicle-v1", ChronicleSchema, 64);
  }

  append(input: ChronicleEntry): void {
    const entry = ChronicleSchema.parse(input);
    const entries = [...this.entries(), entry].slice(-64);
    writeVersioned(this.store, "architect-chronicle-v1", entries);
  }
}

export class PersistentWorldGraph {
  constructor(private readonly store: WorldBrainStore) {}

  regions(): LoreRegion[] {
    return readVersioned(this.store, "world-lore-graph-v1", LoreRegionSchema, 64);
  }

  upsert(region: LoreRegion): void {
    const checked = LoreRegionSchema.parse(region);
    const regions = this.regions().filter(item => item.id !== checked.id);
    regions.push(checked);
    this.store.set(digest(`lore:${region.id}`),JSON.stringify(checked));
    while (regions.length > 64 || regions.length > 1 && Buffer.byteLength(JSON.stringify(regions)) > 59_000) regions.shift();
    writeVersioned(this.store, "world-lore-graph-v1", regions);
  }

  region(id: string) {
    const raw = this.store.get(digest(`lore:${id}`));
    return raw ? LoreRegionSchema.parse(JSON.parse(raw)) : undefined;
  }
}

export type WorldGoal =
  | "survey" | "infrastructure" | "seed-build" | "critique" | "renewal" | "lore" | "gigabuild";

export interface GoalCandidate {
  goal: WorldGoal;
  urgency: number;
  impact: number;
  novelty: number;
  cost: number;
  ready: boolean;
}

export function chooseWorldGoal(candidates: readonly GoalCandidate[]): GoalCandidate | undefined {
  return candidates.filter(item => item.ready && [item.urgency, item.impact, item.novelty, item.cost]
    .every(value => Number.isFinite(value) && value >= 0 && value <= 1))
    .sort((a, b) =>
      (b.urgency * 0.35 + b.impact * 0.35 + b.novelty * 0.2 - b.cost * 0.1) -
      (a.urgency * 0.35 + a.impact * 0.35 + a.novelty * 0.2 - a.cost * 0.1))[0];
}

export interface WorldBrainDecision {
  goal: WorldGoal;
  chosenAt: number;
  productiveMode: "llm" | "cpu";
  score: number;
}

const WorldBrainDecisionSchema = z.object({
  goal: z.enum(["survey", "infrastructure", "seed-build", "critique", "renewal", "lore", "gigabuild"]),
  chosenAt: z.number().int().nonnegative(),
  productiveMode: z.enum(["llm", "cpu"]),
  score: z.number().finite().min(0).max(1)
}).strict();

const CPU_GOALS = new Set<WorldGoal>(["survey", "infrastructure", "seed-build", "critique", "renewal", "gigabuild"]);

export class AutonomousWorldOrchestrator {
  constructor(private readonly store: WorldBrainStore, private readonly now: () => number = Date.now) {}

  decide(candidates: readonly GoalCandidate[], freeQuotaAvailable: boolean): WorldBrainDecision | undefined {
    const eligible = candidates.map(candidate => freeQuotaAvailable
      ? candidate
      : CPU_GOALS.has(candidate.goal) ? { ...candidate, cost: Math.max(candidate.cost, 0.9) } : { ...candidate, ready: false });
    const choice = chooseWorldGoal(eligible);
    if (!choice) return undefined;
    const score = choice.urgency * 0.35 + choice.impact * 0.35 + choice.novelty * 0.2 - choice.cost * 0.1;
    const decision: WorldBrainDecision = {
      goal: choice.goal,
      chosenAt: this.now(),
      productiveMode: freeQuotaAvailable ? "llm" : "cpu",
      score: Math.max(0, Math.min(1, score))
    };
    const checked = WorldBrainDecisionSchema.parse(decision);
    this.store.set("world-brain-last-decision-v1", JSON.stringify(checked));
    return checked;
  }

  lastDecision(): WorldBrainDecision | undefined {
    const raw = this.store.get("world-brain-last-decision-v1");
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return WorldBrainDecisionSchema.parse(parsed);
    } catch {
      throw new Error("World-brain decision state is corrupt");
    }
  }

  productiveCandidates(candidates: readonly GoalCandidate[]): readonly GoalCandidate[] {
    return candidates.filter(candidate => candidate.ready && CPU_GOALS.has(candidate.goal));
  }
}
