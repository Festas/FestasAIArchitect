import type { DatabaseSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { blockStateSchema, positionSchema, type PhysicalProject } from "@festas/shared";
import { z } from "zod";
import type { SpatialSummary } from "./world-state.js";

const header = z.strictObject({
  scope: z.string().min(1), id: z.string().min(1), regionId: z.string().min(1), kind: z.string().min(1),
  i: z.int(), j: z.int(), baseY: z.int(), version: z.string().min(1), builtAt: z.int().nonnegative(),
  score: z.number().min(0).max(10),
  disposition: z.enum(["active","partial","ruin","demolished","replaced"])
});
export type ConstructHeader = z.infer<typeof header>;
export type ConstructRecord = ConstructHeader & { mask: PhysicalProject["blocks"] };
const columns = "scope,id,regionId,kind,i,j,baseY,version,builtAt,score,disposition";
const maskV1 = z.strictObject({
  v: z.literal(1), palette: z.array(blockStateSchema), blocks: z.array(z.tuple([positionSchema,z.int().nonnegative()]))
});
const renewalV1 = z.strictObject({
  v:z.literal(1), name:z.string().min(1).max(48), lore:z.string().max(500), ruin:z.boolean(),
  site:z.array(z.string().min(1).max(65_536)).min(1)
});
const pack = (data: unknown) => deflateRawSync(JSON.stringify(data),{ level: 1 });

function packMask(mask: ConstructRecord["mask"]) {
  const palette = new Map<string,number>();
  const blocks = mask.map(({ position,state }) => {
    if (!palette.has(state)) palette.set(blockStateSchema.parse(state),palette.size);
    return [position,palette.get(state)];
  });
  return pack({ v:1, palette:[...palette.keys()],blocks });
}

/** SQL indexes hold only the headers. Survey tiles and exact as-built masks never enter architect_meta. */
export class WorldArchive {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS world_constructs (
        scope TEXT NOT NULL, id TEXT NOT NULL, regionId TEXT NOT NULL, kind TEXT NOT NULL,
        i INTEGER NOT NULL, j INTEGER NOT NULL, baseY INTEGER NOT NULL, version TEXT NOT NULL,
        builtAt INTEGER NOT NULL, score REAL NOT NULL CHECK(score BETWEEN 0 AND 10),
        disposition TEXT NOT NULL, auditedAt INTEGER NOT NULL, auditedVersion TEXT NOT NULL,
        integrity REAL NOT NULL, visual REAL,
        mask BLOB NOT NULL, PRIMARY KEY(scope,id)
      );
      CREATE INDEX IF NOT EXISTS world_construct_cell ON world_constructs(scope,i,j,builtAt);
      CREATE INDEX IF NOT EXISTS world_construct_due ON world_constructs(scope,disposition,auditedAt);
      CREATE TABLE IF NOT EXISTS world_renewals (
        scope TEXT NOT NULL, id TEXT NOT NULL, retryAt INTEGER NOT NULL, plan BLOB NOT NULL,
        PRIMARY KEY(scope,id), FOREIGN KEY(scope,id) REFERENCES world_constructs(scope,id)
      );
      CREATE TABLE IF NOT EXISTS world_surveys (
        scope TEXT NOT NULL, i INTEGER NOT NULL, j INTEGER NOT NULL, at INTEGER NOT NULL,
        slope REAL NOT NULL, wet INTEGER NOT NULL, caverns INTEGER NOT NULL, obstacles INTEGER NOT NULL,
        coast INTEGER NOT NULL, ravines INTEGER NOT NULL, roads INTEGER NOT NULL, footprints INTEGER NOT NULL,
        sightline INTEGER NOT NULL, tile BLOB NOT NULL, PRIMARY KEY(scope,i,j)
      );
    `);
  }

  record({ mask, ...input }: ConstructRecord) {
    const h = header.parse(input);
    const result = this.db.prepare(`INSERT INTO world_constructs(${columns},auditedAt,auditedVersion,integrity,mask)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(scope,id) DO NOTHING`).run(
        h.scope,h.id,h.regionId,h.kind,h.i,h.j,h.baseY,h.version,h.builtAt,h.score,h.disposition,h.builtAt,h.version,
        h.score,packMask(mask));
    return result.changes === 1;
  }

  /** Refresh a reread partial site in place. Its original date, region and visual verdict survive. */
  repair({ mask, ...input }: ConstructRecord, at: number) {
    const h = header.parse(input);
    if (!mask.length || !["partial","active"].includes(h.disposition)) throw new Error("Invalid repair result");
    const result = this.db.prepare(`UPDATE world_constructs SET mask=?,version=?,auditedAt=?,auditedVersion=?,
      integrity=?,score=MIN(?,COALESCE(visual,10)),disposition=?
      WHERE scope=? AND id=? AND kind=? AND i=? AND j=? AND baseY=? AND disposition='partial'`).run(
        packMask(mask),h.version,at,h.version,h.score,h.score,h.disposition,h.scope,h.id,h.kind,h.i,h.j,h.baseY);
    if (result.changes !== 1) throw new Error("Partial site changed before repair");
  }

  mask(scope: string, id: string): ConstructRecord["mask"] {
    const row = this.db.prepare("SELECT mask FROM world_constructs WHERE scope=? AND id=?").get(scope,id);
    if (!(row?.mask instanceof Uint8Array)) throw new Error("Missing construct mask");
    const { blocks,palette } = maskV1.parse(JSON.parse(inflateRawSync(row.mask,{ maxOutputLength: 64*1024*1024 }).toString()));
    return blocks.map(([position,n]) => {
      const state = palette[n];
      if (!state) throw new Error("Invalid construct palette index");
      return { position,state };
    });
  }

  at(scope: string, i: number, j: number) {
    const row = this.db.prepare(`SELECT ${columns} FROM world_constructs WHERE scope=? AND i=? AND j=?
      AND disposition IN ('active','partial','ruin') ORDER BY builtAt DESC LIMIT 1`).get(scope,i,j);
    return row && header.parse(row);
  }

  due(scope: string, now: number, version: string) {
    const row = this.db.prepare(`SELECT ${columns} FROM world_constructs WHERE scope=? AND disposition IN ('active','partial')
      AND (auditedAt<=? OR auditedVersion<>?) ORDER BY auditedAt,score LIMIT 1`).get(scope,now-86_400_000,version);
    return row && header.parse(row);
  }

  dueNearby(scope:string,now:number,version:string,i:number,j:number) {
    return this.db.prepare(`SELECT ${columns} FROM world_constructs WHERE scope=? AND disposition IN ('active','partial')
      AND (auditedAt<=? OR auditedVersion<>?) AND i BETWEEN ? AND ? AND j BETWEEN ? AND ?
      ORDER BY auditedAt,score`).all(scope,now-86_400_000,version,i-8,i+8,j-8,j+8).map(row => header.parse(row));
  }

  weak(scope: string, threshold: number, before: number, regionId?:string, now = Date.now()) {
    return this.db.prepare(`SELECT ${columns} FROM world_constructs LEFT JOIN world_renewals USING(scope,id)
      WHERE scope=? AND disposition IN ('active','partial') AND kind IN ('house','design')
      AND ((retryAt IS NULL AND builtAt<? AND score<?) OR retryAt<=?) AND (? IS NULL OR regionId=?)
      ORDER BY retryAt IS NULL,score,builtAt`)
      .all(scope,before,threshold,now,regionId ?? null,regionId ?? null).map(row => header.parse(row));
  }

  cleared(scope:string,regionId:string) {
    return this.db.prepare(`SELECT ${columns} FROM world_constructs WHERE scope=? AND regionId=?
      AND disposition='demolished' ORDER BY builtAt`).all(scope,regionId).map(row => header.parse(row));
  }

  deferRenewal(scope:string,id:string,retryAt:number,plan:z.infer<typeof renewalV1>) {
    this.db.prepare("INSERT OR REPLACE INTO world_renewals VALUES (?,?,?,?)")
      .run(scope,id,retryAt,pack(renewalV1.parse(plan)));
  }

  renewal(scope:string,id:string) {
    const row = this.db.prepare("SELECT retryAt,plan FROM world_renewals WHERE scope=? AND id=?").get(scope,id);
    if (!row) return;
    if (!(row.plan instanceof Uint8Array)) throw new Error("Invalid renewal plan");
    const plan = renewalV1.parse(JSON.parse(inflateRawSync(row.plan,{maxOutputLength:64*1024*1024}).toString()));
    return { retryAt:Number(row.retryAt), ...plan };
  }

  review(scope: string, id: string, score: number, at: number, version: string, source:"cpu"|"visual" = "visual") {
    const checked = header.shape.score.parse(score);
    if (source === "cpu") {
      this.db.prepare(`UPDATE world_constructs SET integrity=?,score=MIN(?,COALESCE(visual,10)),auditedAt=?,auditedVersion=?
        WHERE scope=? AND id=?`).run(checked,checked,at,version,scope,id);
    } else {
      this.db.prepare(`UPDATE world_constructs SET visual=?,score=MIN(?,integrity) WHERE scope=? AND id=?`).run(checked,checked,scope,id);
    }
  }

  disposition(scope: string, id: string, state: ConstructHeader["disposition"]) {
    this.db.prepare("UPDATE world_constructs SET disposition=? WHERE scope=? AND id=?")
      .run(header.shape.disposition.parse(state),scope,id);
    if (state === "demolished" || state === "replaced") {
      this.db.prepare("DELETE FROM world_renewals WHERE scope=? AND id=?").run(scope,id);
    }
  }

  survey(scope: string, i: number, j: number, data: SpatialSummary) {
    this.db.prepare("INSERT OR REPLACE INTO world_surveys VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(scope,i,j,Date.now(),data.meanSlope,data.waterColumns,data.caverns.length,data.builtColumns,
        data.coastColumns,data.ravineColumns,data.roadAxes.length,data.footprints.length,data.longestSightline,pack(data));
  }

  vicinity(scope: string, i: number, j: number, radius: number) {
    return this.db.prepare(`SELECT i,j,at,slope,wet,caverns,obstacles,coast,ravines,roads,footprints,sightline FROM world_surveys
      WHERE scope=? AND i BETWEEN ? AND ? AND j BETWEEN ? AND ? ORDER BY at DESC`)
      .all(scope,i-radius,i+radius,j-radius,j+radius).map(r => ({
        i:Number(r.i),j:Number(r.j),at:Number(r.at),slope:Number(r.slope),wet:Number(r.wet),
        caverns:Number(r.caverns),obstacles:Number(r.obstacles),coast:Number(r.coast),ravines:Number(r.ravines),
        roads:Number(r.roads),footprints:Number(r.footprints),sightline:Number(r.sightline)
      }));
  }
}
