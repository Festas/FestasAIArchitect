import { isDeepStrictEqual } from "node:util";
import { isIP } from "node:net";
import { z } from "zod";
import { blueprintPackageSchema, type BlueprintPackage } from "@festas/shared";
import { formatState, normalizeModel, validateState } from "./block-states.js";
import type { SchematicProvenance } from "./licensed-schematic.js";
import type { PlannerOptions } from "./planner.js";
import { generateTemplate, type GeneratedTemplate } from "./generator.js";
import { assertBridgePaletteState, isSafeBridgeMaterial } from "./schematic.js";

type PlannerTemplate = PlannerOptions["templates"][number];
export type RegisteredTemplate = PlannerTemplate & {
  metadata: { id: string; footprint: [number, number]; tags: string[]; style: GeneratedTemplate["metadata"]["style"] | "unclassified"; license: string };
  provenance?: SchematicProvenance;
};
const MAX_TEMPLATES = 32;
const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const metadataSchema = z.strictObject({
  schemaVersion: z.literal(1),
  author: z.string().min(1).max(200).refine(value => !!value.trim() && !/[\u0000-\u001f\u007f]/.test(value)),
  source: z.string().max(2048),
  license: z.enum(["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0", "MIT"]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

/** In-memory, offline registry; callers still must supply snapshots and use CityPlanner's verifier. */
export class TemplateRegistry {
  private readonly entries = new Map<string, RegisteredTemplate>();

  register(template: GeneratedTemplate): void {
    const canonical = generateTemplate(template.options);
    if (!isDeepStrictEqual(template, canonical)) throw new Error("Invalid generated template");
    this.add(canonical.blueprint, canonical.metadata);
  }

  /**
   * Accept only a trusted operator's importLicensedSchematic result and allowlists.
   * The original source hash cannot be independently rechecked from a decoded package.
   */
  registerImported(imported: { package: BlueprintPackage; provenance: SchematicProvenance }, policy: {
    allowedHosts: readonly string[]; allowedBlocks: readonly string[];
  }): void {
    const provenance = metadataSchema.parse(imported.provenance);
    const url = new URL(provenance.source);
    if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash
      || url.href !== provenance.source || !hostPattern.test(url.hostname) || isIP(url.hostname)
      || !Array.isArray(policy.allowedHosts) || policy.allowedHosts.length < 1 || policy.allowedHosts.length > 128
      || policy.allowedHosts.some(host => typeof host !== "string" || !hostPattern.test(host) || !!isIP(host))
      || !policy.allowedHosts.includes(url.hostname)
      || !Array.isArray(policy.allowedBlocks) || policy.allowedBlocks.length < 1 || policy.allowedBlocks.length > 256) {
      throw new Error("Invalid imported template policy");
    }
    const allowed = new Set(policy.allowedBlocks);
    if (allowed.size !== policy.allowedBlocks.length || policy.allowedBlocks.some(block =>
      typeof block !== "string" || !isSafeBridgeMaterial(block))) {
      throw new Error("Invalid imported material allowlist");
    }
    const pack = blueprintPackageSchema.parse(imported.package);
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(pack.blueprint.id)) throw new Error("Invalid planner template ID");
    const states = pack.model.voxels.map(voxel => {
      const state = validateState(voxel.state);
      assertBridgePaletteState(state.name, formatState(state));
      if (formatState(state) !== voxel.state || (state.name !== "minecraft:air" && !allowed.has(state.name))) {
        throw new Error("Invalid imported block");
      }
      return state;
    });
    const normalized = normalizeModel(pack.model.size, states);
    if (!isDeepStrictEqual(normalized.model, pack.model) || !isDeepStrictEqual(normalized.billOfMaterials, pack.blueprint.billOfMaterials)) {
      throw new Error("Invalid imported model or materials");
    }
    this.add(pack, {
      id: pack.blueprint.id, footprint: [pack.model.size[0], pack.model.size[2]],
      tags: ["imported"], style: "unclassified", license: provenance.license,
    }, provenance);
  }

  private add(blueprint: BlueprintPackage, metadata: RegisteredTemplate["metadata"], provenance?: SchematicProvenance): void {
    const { id } = metadata;
    if (this.entries.has(id) || this.entries.size >= MAX_TEMPLATES) throw new Error("Duplicate ID or registry full");
    const bytes = {
      blueprint: new TextEncoder().encode(`${JSON.stringify(blueprint.blueprint, null, 2)}\n`),
      model: new TextEncoder().encode(`${JSON.stringify(blueprint.model)}\n`),
    };
    if (bytes.blueprint.byteLength + bytes.model.byteLength > 2 * 1024 * 1024) throw new Error("Template bytes exceed verifier limit");
    this.entries.set(id, structuredClone({ id, blueprint, templateBytes: bytes, rotations: [0, 90, 180, 270] as const, metadata, ...(provenance && { provenance }) }));
  }

  get(id: string): RegisteredTemplate | undefined {
    const entry = this.entries.get(id);
    return entry && structuredClone(entry);
  }

  list(): RegisteredTemplate[] {
    return [...this.entries.values()].map(entry => structuredClone(entry));
  }

  plannerTemplates(): PlannerOptions["templates"] {
    return this.list().map(({ id, blueprint, templateBytes, rotations }) => ({ id, blueprint, templateBytes, rotations }));
  }
}
