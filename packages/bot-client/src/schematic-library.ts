import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { importSchematic, SchematicError, DEFAULT_SCHEMATIC_LIMITS, type Rotation } from "@festas/voxel-forge";
import { CELL_SIZE } from "./architect-city.js";

export interface SchematicSummary {
  id: string;
  name: string;
  width: number;
  height: number;
  length: number;
}

export interface SchematicSource {
  name: string;
  /** The gzipped Sponge file, base64. Stored inside the recipe so a replay never depends on the library directory. */
  data: string;
  rotation: Rotation;
}

const MAX_FILES = 64;
const MAX_HEIGHT = 96;
const RESCAN_MS = 300_000;
const slug = (file: string) => file.replace(/\.(schem|litematic)$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);

/**
 * Human-made builds the operator drops into `<data>/schematics/` as `*.schem` (Sponge v1-v3, e.g. WorldEdit) or
 * `*.litematic` (Litematica v5-v7, every region). Only files that parse, keep at least one placeable block and fit a single parcel are offered.
 * The library ships empty.
 */
export class SchematicLibrary {
  private scanned = Number.NEGATIVE_INFINITY;
  private entries = new Map<string, SchematicSummary & { file: string }>();

  constructor(private readonly directory?: string, private readonly now: () => number = Date.now) {}

  list(): SchematicSummary[] {
    if (!this.directory) return [];
    if (this.now() - this.scanned >= RESCAN_MS) this.scan(this.directory);
    return [...this.entries.values()].map(({ file: _file, ...summary }) => summary);
  }

  has(id: string) {
    this.list();
    return this.entries.has(id);
  }

  /** A deterministic choice by seed, or nothing when the library is empty. */
  pick(seed: number): SchematicSummary | undefined {
    const all = this.list();
    return all.length ? all[Math.abs(seed) % all.length] : undefined;
  }

  /** Re-reads and re-validates the file, so an edited or removed file can never reach a recipe unchecked. */
  prepare(id: string, rotation: Rotation): SchematicSource | undefined {
    if (!this.directory || !this.has(id)) return;
    const entry = this.entries.get(id)!;
    try {
      const bytes = readFileSync(join(this.directory, entry.file));
      importSchematic(bytes, { id });
      return { name: entry.name, data: bytes.toString("base64"), rotation };
    } catch {
      this.entries.delete(id);
    }
  }

  private scan(directory: string) {
    this.scanned = this.now();
    this.entries = new Map();
    let files: string[];
    try {
      files = readdirSync(directory).filter(file => /^[A-Za-z0-9][A-Za-z0-9 _.()-]{0,100}\.(schem|litematic)$/i.test(file)).sort().slice(0, MAX_FILES);
    } catch {
      return;
    }
    for (const file of files) {
      const id = slug(file);
      if (!id || this.entries.has(id)) continue;
      try {
        const stat = lstatSync(join(directory, file));
        if (!stat.isFile() || stat.size > DEFAULT_SCHEMATIC_LIMITS.maxCompressedBytes) continue;
        const { info, plan } = importSchematic(readFileSync(join(directory, file)), { id });
        const { x, y, z } = plan.dimensions;
        if (x > CELL_SIZE || z > CELL_SIZE || y > MAX_HEIGHT) continue;
        const name = (info.name ?? file.replace(/\.(schem|litematic)$/i, "")).normalize("NFC").replace(/[^\p{L}\p{N} .'-]/gu, " ")
          .replace(/\s+/g, " ").trim().slice(0, 40) || id;
        this.entries.set(id, { id, name, width: x, height: y, length: z, file });
      } catch (error) {
        if (!(error instanceof SchematicError)) continue;
      }
    }
  }
}
