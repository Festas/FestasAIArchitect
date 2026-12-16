import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { blockNameSchema, type BlueprintPackage } from "@festas/shared";
import { nameMapSchema } from "./block-states.js";
import { assertBridgePaletteState, importSchematic, MAX_SCHEM_BYTES } from "./schematic.js";

const outputs = ["blueprint.json", "voxels.json", "provenance.json"];
const MAX_IMPORTS = 128;
const missing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT";
const sourceSchema = z.string().max(2048).url().refine(value => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
        !value.includes("?") && !value.includes("#") && url.href === value;
    } catch {
      return false;
    }
  });
const configSchema = z.strictObject({
  blockAllowlist: z.array(blockNameSchema).min(1).max(4096),
  sourceAllowlist: z.array(sourceSchema).min(1).max(1024),
  blockFallbackMap: nameMapSchema.optional(),
});
const provenanceSchema = z.strictObject({
  schemaVersion: z.literal(1),
  license: z.enum(["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0", "MIT"]),
  author: z.string().min(1).max(256).refine(value => value.trim() === value && !/[\x00-\x1f\x7f]/.test(value)),
  source: sourceSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
type Provenance = z.infer<typeof provenanceSchema>;
type CompileConfig = z.infer<typeof configSchema>;

async function readBounded(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > limit) throw new Error(`Not a regular file within the ${limit}-byte limit`);
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await file.read(buffer, length, buffer.length - length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > limit) throw new Error(`File exceeds ${limit} bytes`);
    return buffer.subarray(0, length);
  } finally {
    await file.close();
  }
}

async function publish(catalog: string, { blueprint, model }: BlueprintPackage, provenance: Provenance) {
  const target = join(catalog, blueprint.id);
  const temp = await mkdtemp(join(catalog, ".compile-"));
  const next = join(temp, "next");
  const previous = join(temp, "previous");
  try {
    await mkdir(next);
    await writeFile(join(next, outputs[0]), `${JSON.stringify(blueprint, null, 2)}\n`);
    await writeFile(join(next, outputs[1]), `${JSON.stringify(model)}\n`);
    await writeFile(join(next, outputs[2]), `${JSON.stringify(provenance, null, 2)}\n`);
    let replaced = false;
    let previousFiles: string[] = [];
    try {
      if (!(await lstat(target)).isDirectory()) throw new Error("Catalog target is not a directory");
      const files = await readdir(target, { withFileTypes: true });
      if ((files.length !== 2 && files.length !== outputs.length) ||
        !outputs.slice(0, 2).every(name => files.some(file => file.name === name)) ||
        files.some(file => !file.isFile() || !outputs.includes(file.name))) {
        throw new Error("Catalog target contains unexpected files");
      }
      previousFiles = files.map(file => file.name);
      await rename(target, previous);
      replaced = true;
    } catch (error) {
      if (!missing(error)) throw error;
    }
    try {
      await rename(next, target);
    } catch (error) {
      if (replaced) await rename(previous, target);
      throw error;
    }
    if (replaced) {
      for (const file of previousFiles) await unlink(join(previous, file));
      await rmdir(previous);
    }
  } finally {
    await rm(next, { force: true, recursive: true });
    // Keep an old package recoverable if rolling back the rename failed.
    if (!(await readdir(temp)).length) await rmdir(temp);
  }
}

export async function compileCatalog(raw: string, catalog: string, options: CompileConfig): Promise<string[]> {
  const config = configSchema.parse(options);
  const allowed = new Set(config.blockAllowlist);
  const allowedSources = new Set(config.sourceAllowlist);
  const files = (await readdir(raw)).filter(name => name.endsWith(".schem")).sort();
  if (!files.length || files.length > MAX_IMPORTS) throw new Error(`Expected 1 to ${MAX_IMPORTS} .schem files in raw_imports`);
  await mkdir(catalog, { recursive: true });
  if (!(await lstat(catalog)).isDirectory()) throw new Error("Catalog is not a directory");
  const compiled: string[] = [];
  for (const name of files) {
    try {
      const id = name.slice(0, -".schem".length);
      const provenance = provenanceSchema.parse(JSON.parse((await readBounded(join(raw, `${name}.meta.json`), 16_384)).toString("utf8")));
      if (!allowedSources.has(provenance.source)) throw new Error("Source not in configured allowlist");
      const input = await readBounded(join(raw, name), MAX_SCHEM_BYTES);
      if (createHash("sha256").update(input).digest("hex") !== provenance.sha256) throw new Error("Schematic SHA256 mismatch");
      const pack = await importSchematic(input, id, config.blockFallbackMap, allowed, assertBridgePaletteState);
      await publish(catalog, pack, provenance);
      compiled.push(id);
    } catch (error) {
      throw new Error(`${JSON.stringify(name)}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  return compiled;
}

async function main() {
  const { values } = parseArgs({ options: { config: { type: "string" } } });
  if (values.config === undefined) throw new Error("--config with explicit blockAllowlist and sourceAllowlist is required");
  const config = configSchema.parse(JSON.parse((await readBounded(values.config, 65_536)).toString("utf8")));
  const base = fileURLToPath(new URL("../blueprints", import.meta.url));
  const compiled = await compileCatalog(join(base, "raw_imports"), join(base, "catalog"), config);
  console.log(`Compiled ${compiled.length} blueprint package(s): ${compiled.join(", ")}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`Blueprint compilation failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
