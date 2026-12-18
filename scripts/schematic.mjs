#!/usr/bin/env node
// Vet a Sponge (.schem) or Litematica (.litematic) file before it goes into the architect's library, or export a seed archetype.
//   npm run schematic -- inspect build.litematic
//   npm run schematic -- export church church.schem      (or church.litematic)
import { readFileSync, writeFileSync } from "node:fs";
import { exportLitematic, exportSchematic, generateSeed, importSchematic, SchematicError, SEED_ARCHETYPES, skippedSummary } from "../packages/voxel-forge/dist/index.js";

const [command, first, second] = process.argv.slice(2);
const PARCEL = 20;

try {
  if (command === "inspect" && first) {
    const { info, plan, skipped, adapted } = importSchematic(readFileSync(first));
    const { x, y, z } = plan.dimensions;
    const lost = Object.values(skipped).reduce((sum, count) => sum + count, 0);
    console.log(`format: ${info.format === "litematic" ? "Litematica" : "Sponge"} v${info.version}${info.dataVersion ? `, data version ${info.dataVersion}` : ""}`);
    console.log(`declared size: ${info.width} x ${info.height} x ${info.length}`);
    console.log(`placeable blocks: ${plan.blocks.length} in a ${x} x ${y} x ${z} body (${adapted} adapted)`);
    console.log(`dropped: ${lost}${lost ? ` (${skippedSummary(skipped).join(", ")})` : ""}`);
    const fits = x <= PARCEL && z <= PARCEL && y <= 96;
    console.log(fits ? "verdict: fits one parcel, ready for <data>/schematics" : `verdict: too large for one ${PARCEL}x${PARCEL} parcel; the library will ignore it`);
    process.exit(fits ? 0 : 2);
  } else if (command === "export" && first && second) {
    if (!SEED_ARCHETYPES.some(seed => seed.kind === first)) throw new SchematicError(`Unknown archetype; choose one of ${SEED_ARCHETYPES.map(seed => seed.kind).join(", ")}`);
    const plan = generateSeed({ id: `export-${first}`, kind: first, ...(first === "bridge" ? { supportFloors: [-12, -9] } : {}), ...(first === "ship" || first === "boat" ? { waterlineY: 0 } : {}) });
    writeFileSync(second, (/\.litematic$/i.test(second) ? exportLitematic : exportSchematic)(plan.blocks, { name: first }));
    console.log(`wrote ${second} (${plan.blocks.length} blocks)`);
  } else {
    console.error("usage: npm run schematic -- inspect <file.schem|file.litematic> | export <archetype> <file.schem|file.litematic>");
    process.exit(64);
  }
} catch (error) {
  console.error(error instanceof SchematicError ? error.message : "Could not read that file");
  process.exit(1);
}
