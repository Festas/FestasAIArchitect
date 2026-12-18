import { z } from "zod";
import { VoxelBuilder } from "./geometry.js";
import { inspectVoxelPlan } from "./inspect.js";

const scalar = z.int().min(-24).max(24);
const point = z.tuple([scalar,scalar,scalar]);
const length = z.int().min(1).max(25);
const materials = ["stone_bricks","mossy_stone_bricks","polished_andesite","smooth_sandstone","dark_oak_planks",
  "spruce_planks","quartz_block","glass","red_wool","white_wool","sea_lantern","deepslate_bricks","oak_leaves"] as const;

// There are no expressions, imports, callbacks or global coordinates in this instruction set.
export const SkillProgramSchema = z.strictObject({
  version: z.literal(1), id: z.string().regex(/^[a-z][a-z0-9_-]{2,31}$/),
  description: z.string().trim().min(4).max(160),
  parts: z.array(z.strictObject({
    shape: z.enum(["box","shell","arch","ellipsoid","spire","dome","beam"]),
    material: z.enum(materials),
    at: point,
    size: z.tuple([length,length,length]),
    step: point.optional(),
    repeat: z.int().min(1).max(12).optional(),
    mirror: z.enum(["x","z"]).optional(),
    grow: z.enum(["x","y","z"]).optional()
  })).min(2).max(32)
});
export type SkillProgram = z.infer<typeof SkillProgramSchema>;

export const SKILL_EXAMPLES: SkillProgram[] = [
  { version: 1, id: "cloister", description: "A rhythm of vaulted bays derived from the cathedral nave.", parts: [
    { shape: "box", at: [-6,0,-3], size: [13,1,7], material: "stone_bricks" },
    { shape: "arch", at: [-6,1,-3], size: [5,6,1], step: [4,0,0], repeat: 3, mirror: "z", grow: "y", material: "smooth_sandstone" },
    { shape: "beam", at: [-6,1,-2], size: [1,4,1], mirror: "x", material: "sea_lantern" }
  ] },
  { version: 1, id: "wind-shrine", description: "A lantern court beneath a rotational balloon dome.", parts: [
    { shape: "box", at: [-4,0,-4], size: [9,1,9], material: "polished_andesite" },
    { shape: "box", at: [-3,1,-3], size: [1,5,1], mirror: "x", repeat: 2, step: [0,0,6], material: "quartz_block" },
    { shape: "box", at: [-4,6,-4], size: [9,1,9], material: "dark_oak_planks" },
    { shape: "dome", at: [-4,7,-4], size: [9,4,9], grow: "y", material: "glass" },
    { shape: "box", at: [0,5,0], size: [1,1,1], material: "sea_lantern" }
  ] }
];

export const SKILL_LANGUAGE = `Return only one JSON generator, never code or world actions. v1: id lower-case slug,
version 1, description 4..160 characters, parts array 2..32. Part: shape box|shell|arch|ellipsoid|spire|dome|beam,
at [x,y,z] minimum corner relative to ground y=0, size [width,height,depth] positive, material one of ${materials.join("|")}.
Optional mirror x|z across local zero; repeat 1..12 with step [dx,dy,dz]. Add grow x|y|z to at least one part:
that size grows one block per scale. Every piece grounded or connected for scale 1 and 2. Make it fit a 19x19 plot.
Arch is open on Z. Lathed domes and spires use odd square bases. Examples: ${JSON.stringify(SKILL_EXAMPLES)}`;

export function executeSkill(input: unknown, scale: number) {
  const program = SkillProgramSchema.parse(input);
  if (!Number.isInteger(scale) || scale < 1 || scale > 8) throw new RangeError("Invalid skill scale");
  const b = new VoxelBuilder(program.id,"skill");
  let remaining = 240_000;
  for (const part of program.parts) {
    const [w,h,d] = part.size.map((n,i) => n + ("xyz"[i] === part.grow ? scale-1 : 0));
    const state = `minecraft:${part.material}` + (part.material === "oak_leaves" ? "[persistent=true]" : "");
    const n = part.repeat ?? 1;
    remaining -= w*h*d*n*(part.mirror ? 2 : 1);
    if (remaining < 0) throw new RangeError("Skill expansion budget exceeded");
    for (let k = 0; k < n; k++) for (const reflection of part.mirror ? [false,true] : [false]) {
      const [x,y,z] = part.at.map((a,i) => {
        const lo = a + k*(part.step?.[i] ?? 0);
        return reflection && part.mirror === "xyz"[i] ? -lo-[w,h,d][i]+1 : lo;
      });
      const max: [number,number,number] = [x+w-1,y+h-1,z+d-1];
      if (part.shape === "box" || part.shape === "shell") b[part.shape]([x,y,z],max,state);
      else if (part.shape === "beam") b.line([x,y,z],max,state);
      else if (part.shape === "arch") {
        if (w < 3 || h < 3) throw new RangeError("Empty arch opening");
        for (let i = 0; i < w; i++) {
          const crown = Math.round((h-2)*.55*Math.sqrt(1-(i*2/(w-1)-1)**2));
          const low = i === 0 || i === w-1 ? y : y+Math.floor((h-2)*.45)+crown;
          b.box([x+i,low,z],[x+i,max[1],max[2]],state);
        }
      } else if (part.shape === "ellipsoid") {
        if (![w,h,d].every(n => n > 1 && n%2)) throw new RangeError("Ellipsoid needs odd dimensions");
        const a = (w-1)/2, c = (h-1)/2, e = (d-1)/2;
        b.ellipsoid([x+a,y+c,z+e],[a,c,e],state,false);
      } else {
        if (w !== d || w%2 === 0 || h < 2) throw new RangeError("Invalid rotational profile");
        const r = (w-1)/2;
        b.revolve([x+r,y,z+r],Array.from({ length: h }, (_, j) => {
          const t = j/(h-1);
          return Math.round(r*(part.shape === "spire" ? 1-t : Math.sqrt(1-t*t)));
        }), () => state);
      }
    }
  }
  return b.finish();
}

export function certifySkill(input: unknown) {
  const program = SkillProgramSchema.parse(input);
  const trials = [1,2].map(scale => executeSkill(program,scale));
  for (const trial of trials) {
    const { x,y,z } = trial.dimensions;
    if (trial.blocks.length < 60 || x > 19 || z > 19 || y > 30 || trial.blocks.some(b => b.position[1] < 0) ||
        !inspectVoxelPlan(trial,{ requireGroundContact: true }).passed) {
      throw new Error("Generator failed structural trial");
    }
  }
  if (JSON.stringify(trials[0]) === JSON.stringify(trials[1])) throw new Error("Generator lacks variation");
  return program;
}
