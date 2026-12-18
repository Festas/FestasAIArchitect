import { z } from "zod";

const uuid = z.uuid().refine((value) => value === value.toLowerCase());
const timestamp = z.iso.datetime({ offset: true });
const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const color = z.string().regex(/^#[0-9a-f]{6}$/);
const coordinate = z.int().min(-30_000_000).max(30_000_000);
const height = z.int().min(-2048).max(2048);

/** Plain text only; the Paper side escapes it before it reaches the map's HTML. No angle brackets, ampersands or quotes. */
const label = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N} .,:;!?'()_+/-]+$/u);
const line = z.string().trim().min(1).max(200).regex(/^[^\p{C}<>]+$/u);
const detail = z.strictObject({
  title: label,
  rows: z.array(z.tuple([z.string().trim().min(1).max(32).regex(/^[\p{L}\p{N} .:/-]+$/u), line])).max(12),
  body: z.string().trim().min(1).max(1_200).regex(/^[^\p{Cc}<>]+$/u).optional()
});

const poi = z.strictObject({
  type: z.literal("poi"),
  id: slug,
  label,
  position: z.tuple([coordinate, height, coordinate]),
  icon: z.enum(["civilization", "landmark", "chronicle", "ruin"]),
  detail: detail.optional()
});

const area = z.strictObject({
  type: z.literal("area"),
  id: slug,
  label,
  points: z.array(z.tuple([coordinate, coordinate])).min(3).max(48),
  minY: height,
  maxY: height,
  color,
  opacity: z.number().min(0.05).max(0.9),
  /** A flat outline at minY, or a full volume between minY and maxY. */
  extrude: z.boolean(),
  detail: detail.optional()
}).refine(item => item.minY <= item.maxY, "Area minimum exceeds its maximum");

const path = z.strictObject({
  type: z.literal("line"),
  id: slug,
  label,
  points: z.array(z.tuple([coordinate, height, coordinate])).min(2).max(64),
  color,
  width: z.int().min(1).max(8),
  detail: detail.optional()
});

export const AtlasMarkerSchema = z.discriminatedUnion("type", [poi, area, path]);
export const AtlasSetSchema = z.strictObject({
  id: slug,
  label: z.string().trim().min(1).max(48).regex(/^[\p{L}\p{N} .,:;!?'()_+/-]+$/u),
  defaultHidden: z.boolean(),
  sorting: z.int().min(0).max(1_000),
  markers: z.array(AtlasMarkerSchema).max(600)
});

export const MAX_ATLAS_MARKERS = 2_000;

const atlasBody = {
  schemaVersion: z.literal(1),
  world: z.string().min(1).max(128),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  sets: z.array(AtlasSetSchema).max(8)
};

function validateAtlas(document: { sets: Array<{ id: string; markers: Array<{ id: string }> }> }, context: z.RefinementCtx) {
  const sets = new Set<string>();
  let total = 0;
  document.sets.forEach((set, index) => {
    if (sets.has(set.id)) context.addIssue({ code: "custom", message: "Duplicate atlas set", path: ["sets", index, "id"] });
    sets.add(set.id);
    const markers = new Set<string>();
    set.markers.forEach((marker, position) => {
      if (markers.has(marker.id)) {
        context.addIssue({ code: "custom", message: "Duplicate atlas marker", path: ["sets", index, "markers", position, "id"] });
      }
      markers.add(marker.id);
    });
    total += set.markers.length;
  });
  if (total > MAX_ATLAS_MARKERS) context.addIssue({ code: "custom", message: "Too many atlas markers" });
}

/** The state a persisted document holds; it carries no request identity. */
export const AtlasDocumentSchema = z.strictObject(atlasBody).superRefine(validateAtlas);

/** A display-only publication for the live map. It never changes a block. */
export const AtlasPublishRequestSchema = z.strictObject({
  ...atlasBody,
  requestId: uuid,
  deadline: timestamp,
  operation: z.literal("atlas.publish")
}).superRefine(validateAtlas);

export const AtlasResultSchema = z.discriminatedUnion("status", [
  z.strictObject({
    schemaVersion: z.literal(1),
    requestId: uuid,
    status: z.literal("ok"),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    /** "absent" means the document was stored and will appear as soon as BlueMap is loaded. */
    bluemap: z.enum(["active", "absent"]),
    sets: z.int().min(0).max(8),
    markers: z.int().min(0).max(MAX_ATLAS_MARKERS),
    maps: z.int().min(0).max(32),
    error: z.null()
  }),
  z.strictObject({
    schemaVersion: z.literal(1),
    requestId: uuid,
    status: z.literal("error"),
    revision: z.null(),
    error: z.strictObject({
      code: z.enum(["PAUSED", "BOUNDS", "LIMIT", "TIMEOUT", "INTERNAL"]),
      message: z.string().max(512)
    })
  })
]);

export type AtlasMarker = z.infer<typeof AtlasMarkerSchema>;
export type AtlasSet = z.infer<typeof AtlasSetSchema>;
export type AtlasDocument = z.infer<typeof AtlasDocumentSchema>;
export type AtlasPublishRequest = z.infer<typeof AtlasPublishRequestSchema>;
export type AtlasResult = z.infer<typeof AtlasResultSchema>;
