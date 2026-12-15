import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { type BlueprintPackage } from "@festas/shared";
import { nameMapSchema, type NameMap } from "./block-states.js";
import { importSchematic, MAX_SCHEM_BYTES } from "./schematic.js";

const outputs = ["blueprint.json", "voxels.json"];
const MAX_IMPORTS = 128;
const missing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT";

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

async function publish(catalog: string, { blueprint, model }: BlueprintPackage) {
  const target = join(catalog, blueprint.id);
  const temp = await mkdtemp(join(catalog, ".compile-"));
  const next = join(temp, "next");
  const previous = join(temp, "previous");
  try {
    await mkdir(next);
    await writeFile(join(next, outputs[0]), `${JSON.stringify(blueprint, null, 2)}\n`);
    await writeFile(join(next, outputs[1]), `${JSON.stringify(model)}\n`);
    let replaced = false;
    try {
      if (!(await lstat(target)).isDirectory()) throw new Error("Catalog target is not a directory");
      const files = await readdir(target, { withFileTypes: true });
      if (files.length !== outputs.length || files.some(file => !file.isFile() || !outputs.includes(file.name))) {
        throw new Error("Catalog target contains unexpected files");
      }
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
      for (const file of outputs) await unlink(join(previous, file));
      await rmdir(previous);
    }
  } finally {
    await rm(next, { force: true, recursive: true });
    // Keep an old package recoverable if rolling back the rename failed.
    if (!(await readdir(temp)).length) await rmdir(temp);
  }
}

export async function compileCatalog(raw: string, catalog: string, fallback: NameMap = {}): Promise<string[]> {
  const files = (await readdir(raw)).filter(name => name.endsWith(".schem")).sort();
  if (!files.length || files.length > MAX_IMPORTS) throw new Error(`Expected 1 to ${MAX_IMPORTS} .schem files in raw_imports`);
  await mkdir(catalog, { recursive: true });
  if (!(await lstat(catalog)).isDirectory()) throw new Error("Catalog is not a directory");
  const compiled: string[] = [];
  for (const name of files) {
    try {
      const id = name.slice(0, -".schem".length);
      const pack = await importSchematic(await readBounded(join(raw, name), MAX_SCHEM_BYTES), id, fallback);
      await publish(catalog, pack);
      compiled.push(id);
    } catch (error) {
      throw new Error(`${JSON.stringify(name)}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }
  return compiled;
}

async function main() {
  const { values } = parseArgs({ options: { config: { type: "string" } } });
  const config = values.config === undefined ? {} : z.strictObject({ blockFallbackMap: nameMapSchema.optional() })
    .parse(JSON.parse((await readBounded(values.config, 65_536)).toString("utf8")));
  const base = fileURLToPath(new URL("../blueprints", import.meta.url));
  const compiled = await compileCatalog(join(base, "raw_imports"), join(base, "catalog"), config.blockFallbackMap);
  console.log(`Compiled ${compiled.length} blueprint package(s): ${compiled.join(", ")}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(`Blueprint compilation failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
