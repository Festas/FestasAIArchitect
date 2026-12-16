import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { BlueprintPackage } from "@festas/shared";
import { assertBridgePaletteState, importSchematic, isSafeBridgeMaterial, MAX_SCHEM_BYTES } from "./schematic.js";

export interface SchematicProvenance {
  schemaVersion: 1;
  author: string;
  source: string;
  license: string;
  sha256: string;
}

export interface LicensedSchematicPolicy {
  allowedHosts: readonly string[];
  allowedBlocks: readonly string[];
  maxBytes: number;
  timeoutMs: number;
}

/** Dependencies are trusted infrastructure; never supply them from a template or chat. */
export interface LicensedSchematicDependencies {
  resolve: (hostname: string) => Promise<readonly { address: string; family: number }[]>;
  request: typeof httpsRequest;
}

const defaults: LicensedSchematicDependencies = {
  resolve: hostname => lookup(hostname, { all: true, verbatim: true }),
  request: httpsRequest,
};
const licenses = new Set(["CC0-1.0", "CC-BY-4.0", "CC-BY-SA-4.0", "MIT"]);
const hostPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function publicIPv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b] = address.split(".").map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && [0, 31, 52, 88, 168, 175].includes(b))
    || (a === 198 && (b === 18 || b === 19 || b === 51))
    || (a === 203 && b === 0));
}

function validateInput(meta: SchematicProvenance, policy: LicensedSchematicPolicy): URL {
  if (meta.schemaVersion !== 1 || typeof meta.author !== "string" || !meta.author.trim()
    || meta.author !== meta.author.trim() || meta.author.length > 256
    || /[\u0000-\u001f\u007f]/.test(meta.author) || !licenses.has(meta.license)
    || !/^[a-f0-9]{64}$/.test(meta.sha256)) throw new Error();
  if (typeof meta.source !== "string" || meta.source.length > 2048) throw new Error();
  const url = new URL(meta.source);
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash
    || !hostPattern.test(url.hostname) || isIP(url.hostname)
    || url.href !== meta.source) throw new Error();
  if (!Array.isArray(policy.allowedHosts) || policy.allowedHosts.length < 1 || policy.allowedHosts.length > 128
    || policy.allowedHosts.some(host => typeof host !== "string" || !hostPattern.test(host) || isIP(host))
    || !policy.allowedHosts.includes(url.hostname)
    || !Array.isArray(policy.allowedBlocks) || policy.allowedBlocks.length < 1 || policy.allowedBlocks.length > 256
    || policy.allowedBlocks.some(material => !isSafeBridgeMaterial(material))
    || !Number.isSafeInteger(policy.maxBytes) || policy.maxBytes < 1 || policy.maxBytes > MAX_SCHEM_BYTES
    || !Number.isSafeInteger(policy.timeoutMs) || policy.timeoutMs < 1 || policy.timeoutMs > 30_000) throw new Error();
  return url;
}

async function download(url: URL, policy: LicensedSchematicPolicy, deps: LicensedSchematicDependencies): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), policy.timeoutMs);
  try {
    const addresses = await Promise.race([
      deps.resolve(url.hostname),
      new Promise<never>((_, reject) => controller.signal.addEventListener("abort", () => reject(new Error()), { once: true })),
    ]);
    if (addresses.length < 1 || addresses.length > 32
      || addresses.some(entry => entry.family !== 4 || !publicIPv4(entry.address))) throw new Error();
    const address = addresses[0].address;
    return await new Promise<Buffer>((resolve, reject) => {
      if (controller.signal.aborted) { reject(new Error()); return; }
      const req = deps.request({
        protocol: "https:", hostname: url.hostname, port: 443, path: url.pathname,
        method: "GET", agent: false, family: 4, servername: url.hostname,
        signal: controller.signal, maxHeaderSize: 16_384,
        lookup: (_hostname, _options, callback) => callback(null, address, 4),
        headers: { accept: "application/octet-stream", "accept-encoding": "identity" },
      }, response => {
        if (response.statusCode !== 200 || (response.headers["content-encoding"]
          && response.headers["content-encoding"] !== "identity")) {
          response.destroy();
          reject(new Error());
          return;
        }
        const length = response.headers["content-length"];
        if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > policy.maxBytes)) {
          response.destroy();
          reject(new Error());
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        response.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > policy.maxBytes) {
            response.destroy();
            req.destroy();
            reject(new Error());
          } else chunks.push(chunk);
        });
        response.on("end", () => {
          if (length !== undefined && total !== Number(length)) reject(new Error());
          else resolve(Buffer.concat(chunks, total));
        });
        response.on("error", () => reject(new Error()));
        response.on("aborted", () => reject(new Error()));
      });
      controller.signal.addEventListener("abort", () => { req.destroy(); reject(new Error()); }, { once: true });
      req.on("error", () => reject(new Error()));
      req.end();
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Import only a hash-pinned, openly licensed source. Policy and provenance must come from a trusted operator.
 * The result is not a build approval; preserve provenance alongside the package when storing it.
 */
export async function importLicensedSchematic(
  id: string, provenance: SchematicProvenance, policy: LicensedSchematicPolicy,
  dependencies: LicensedSchematicDependencies = defaults,
): Promise<{ package: BlueprintPackage; provenance: SchematicProvenance }> {
  try {
    const meta: SchematicProvenance = {
      schemaVersion: provenance.schemaVersion, author: provenance.author, source: provenance.source,
      license: provenance.license, sha256: provenance.sha256,
    };
    const config = { ...policy, allowedHosts: [...policy.allowedHosts], allowedBlocks: [...policy.allowedBlocks] };
    const url = validateInput(meta, config);
    const bytes = await download(url, config, dependencies);
    if (createHash("sha256").update(bytes).digest("hex") !== meta.sha256) throw new Error();
    const pack = await importSchematic(bytes, id, {}, new Set([
      ...config.allowedBlocks, "minecraft:air", "minecraft:cave_air", "minecraft:void_air",
    ]), assertBridgePaletteState);
    return { package: pack, provenance: meta };
  } catch {
    throw new Error("Licensed schematic import rejected");
  }
}
