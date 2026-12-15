import { gunzipSync } from "node:zlib";
import nbt from "prismarine-nbt";
import {
  MAX_BLUEPRINT_VOXELS, blueprintIdSchema, blueprintPackageSchema, blueprintProtocolVersion, containsVoxel, facingSchema,
  positionSchema, voxelIndex, voxelPosition, type BlueprintPackage, type Position,
} from "@festas/shared";
import {
  add, airState, assertAllowed, at, directions, horizontal, isDoor, isSign, nameMapSchema, normalizeModel, opposite, validateState,
  type NameMap, type ValidatedState,
} from "./block-states.js";

export const MAX_SCHEM_BYTES = 2 * 1024 * 1024;
const MAX_NBT_BYTES = 8 * 1024 * 1024;
const qualify = (id: string) => id.split("[", 1)[0].includes(":") ? id : `minecraft:${id}`;
type Tag = nbt.Tags[nbt.TagType];
type Tags = nbt.Compound["value"];
type TagList = nbt.List<nbt.TagType>["value"];

function isCompoundList(list: TagList): list is nbt.List<nbt.TagType.Compound>["value"] {
  return list.type === "compound";
}

function tag(tags: Tags, name: string) {
  return Object.hasOwn(tags, name) ? tags[name] : undefined;
}

function read<T extends nbt.TagType>(tags: Tags, name: string, type: `${T}`): nbt.Tags[T]["value"] {
  const field = tag(tags, name);
  if (field?.type !== type) throw new Error(`Expected NBT ${type} tag ${name}`);
  return field.value;
}

function decodeIndices(data: number[], count: number): number[] {
  const indices = [];
  let cursor = 0;
  for (let index = 0; index < count; index++) {
    let value = 0;
    for (let group = 0; ; group++) {
      if (cursor >= data.length) throw new Error(`Truncated BlockData at voxel ${index}`);
      const byte = data[cursor++] & 0xff;
      if (group === 4 && byte > 7) throw new Error(`Invalid palette VarInt at voxel ${index}`);
      value += (byte & 0x7f) * 2 ** (7 * group);
      if (byte < 128) break;
    }
    indices.push(value);
  }
  if (cursor !== data.length) throw new Error("Trailing bytes in BlockData");
  return indices;
}

function literalText(component: unknown, depth = 0): string {
  if (depth > 16) throw new Error("Sign text nesting limit exceeded");
  if (typeof component === "string") return component;
  if (Array.isArray(component)) return component.map(child => literalText(child, depth + 1)).join("");
  if (component && typeof component === "object") {
    const text = "text" in component && typeof component.text === "string" ? component.text : "";
    return text + ("extra" in component && Array.isArray(component.extra) ? literalText(component.extra, depth + 1) : "");
  }
  return "";
}

function nbtText(component: Tag | undefined, depth = 0): string {
  if (depth > 16) throw new Error("Sign text nesting limit exceeded");
  if (component?.type === "string") return component.value;
  if (component?.type === "compound") {
    return nbtText(tag(component.value, "text"), depth + 1) + nbtText(tag(component.value, "extra"), depth + 1);
  }
  if (component?.type === "list") {
    const list = component.value;
    if (isCompoundList(list)) return list.value.map(child => nbtText({ type: "compound", value: child }, depth + 1)).join("");
    if (list.type === "string") return list.value.filter(child => typeof child === "string").join("");
  }
  return "";
}

function signString(value: string) {
  if (value.length > 2048) throw new Error("Sign text exceeds 2048 characters");
  let component: unknown;
  try {
    component = JSON.parse(value);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // Modern NBT also stores literal components as plain strings.
    return value;
  }
  return literalText(component);
}

function signLines(data: Tags): string[] {
  const front = tag(data, "front_text");
  if (!front) {
    return ["Text1", "Text2", "Text3", "Text4"].flatMap(key => {
      const field = tag(data, key);
      return field ? [signString(read(data, key, "string"))] : [];
    });
  }
  if (front.type !== "compound") throw new Error("Invalid sign front_text");
  const list = read(front.value, "messages", "list");
  if (list.value.length > 4) throw new Error("Sign has more than four lines");
  if (!list.value.length) return [];
  if (isCompoundList(list)) {
    return list.value.map(child => {
      const text = nbtText({ type: "compound", value: child });
      if (text.length > 2048) throw new Error("Sign text exceeds 2048 characters");
      return text;
    });
  }
  if (list.type === "string") return list.value.filter(child => typeof child === "string").map(signString);
  throw new Error("Unsupported sign message");
}

function extractMarkers(size: Position, states: ValidatedState[], blocks: Tags, version: number) {
  const connectors: BlueprintPackage["blueprint"]["connectors"] = [];
  const functionalAnchors: BlueprintPackage["blueprint"]["functionalAnchors"] = [];
  if (!tag(blocks, "BlockEntities")) return { connectors, functionalAnchors };
  const entities = read(blocks, "BlockEntities", "list");
  if (!entities.value.length) return { connectors, functionalAnchors };
  if (entities.value.length > states.length || !isCompoundList(entities)) {
    throw new Error("Invalid BlockEntities list");
  }
  const seen = new Set<number>();
  const markers = new Map<number, string>();
  for (const entity of entities.value) {
    const position = positionSchema.parse(read(entity, "Pos", "intArray"));
    if (!containsVoxel(size, position)) throw new Error("BlockEntity outside schematic bounds");
    const index = voxelIndex(size, position);
    if (seen.has(index)) throw new Error("Duplicate BlockEntity position");
    seen.add(index);
    if (!isSign(states[index].name)) continue;
    at(position, () => {
      const data = version === 3 ? (tag(entity, "Data") ? read(entity, "Data", "compound") : {}) : entity;
      const codes = new Set(signLines(data).flatMap(line => [...line.matchAll(/\[AI:([^\]\r\n]*)\]/g)].map(match => match[1])));
      if (codes.size > 1) throw new Error("Conflicting AI markers on sign");
      if (codes.size) markers.set(index, [...codes][0]);
    });
  }
  for (const [index, code] of [...markers].sort(([a], [b]) => a - b)) {
    const position = voxelPosition(size, index);
    const { properties } = states[index];
    at(position, () => {
      const wall = properties.facing !== undefined;
      // The standing-sign rotation starts at south, then advances towards west.
      const facing = wall ? facingSchema.parse(properties.facing) : directions[(Math.floor((Number(properties.rotation) + 2) / 4) + 2) % 4];
      if (code === "DOOR") {
        const offsets = [horizontal[opposite(facing)], ...(!wall ? Object.values(horizontal).filter(offset => offset !== horizontal[opposite(facing)]) : [])];
        const columns: Position[] = [position, ...offsets.map(offset => add(position, offset))];
        const thresholds = columns.flatMap(([x, y, z]) => [y - 2, y - 1, y].filter(level => {
          const candidate: Position = [x, level, z];
          if (!containsVoxel(size, candidate)) return false;
          const door = states[voxelIndex(size, candidate)];
          return isDoor(door.name) && door.properties.half === "lower";
        }));
        if (thresholds.length !== 1) throw new Error("[AI:DOOR] must identify exactly one nearby door threshold");
        connectors.push({ type: "entrance", position, facing, groundOffsetY: thresholds[0] });
      } else if (code === "PATH") {
        connectors.push({ type: "road_socket", position, facing });
      } else if (code === "DEPOT" || code === "IDLE") {
        functionalAnchors.push({ position, role: code === "DEPOT" ? "storage_chest" : "workstation_idle" });
      }
    });
    states[index] = validateState(airState);
  }
  return { connectors, functionalAnchors };
}

export async function importSchematic(input: Buffer, id: string, blockFallbackMap: NameMap = {}): Promise<BlueprintPackage> {
  blueprintIdSchema.parse(id);
  const fallback = nameMapSchema.parse(blockFallbackMap);
  if (input.length > MAX_SCHEM_BYTES) throw new Error("Schematic file exceeds 2 MiB");
  const data = input[0] === 0x1f && input[1] === 0x8b ? gunzipSync(input, { maxOutputLength: MAX_NBT_BYTES }) : input;
  const { parsed, metadata } = await nbt.parse(data, "big");
  if (metadata.size !== data.length || data.at(-1) !== 0 || parsed.type !== "compound") throw new Error("Invalid schematic NBT root");
  const wrapped = tag(parsed.value, "Schematic");
  const root = wrapped ? read(parsed.value, "Schematic", "compound") : parsed.value;
  const version = read(root, "Version", "int");
  if (version !== 2 && version !== 3) throw new Error(`Unsupported Sponge schematic version ${version}`);
  if (read(root, "DataVersion", "int") < 1) throw new Error("Invalid schematic DataVersion");
  const size: Position = [
    read(root, "Width", "short") & 0xffff, read(root, "Height", "short") & 0xffff, read(root, "Length", "short") & 0xffff,
  ];
  const count = size[0] * size[1] * size[2];
  if (size.some(dimension => dimension < 1) || count > MAX_BLUEPRINT_VOXELS) throw new Error("Schematic dimensions exceed voxel limit");
  if (tag(root, "Entities")) {
    const entities = read(root, "Entities", "list");
    if (entities.value.length) {
      if (!isCompoundList(entities) || entities.value.length > MAX_BLUEPRINT_VOXELS) throw new Error("Invalid Entities list");
      for (const entity of entities.value) assertAllowed(qualify(read(entity, "Id", "string")));
    }
  }
  const blocks = version === 3 ? read(root, "Blocks", "compound") : root;
  // Sponge v3 renamed the block palette to BlockPalette; common writers (e.g. WorldEdit) still emit Palette.
  const paletteKeys = version === 3 ? ["BlockPalette", "Palette"].filter(key => tag(blocks, key)) : ["Palette"];
  if (paletteKeys.length !== 1) throw new Error("Schematic must contain exactly one block palette");
  const palette = new Map<number, string>();
  for (const [state, entry] of Object.entries(read(blocks, paletteKeys[0], "compound"))) {
    if (entry?.type !== "int" || entry.value < 0 || palette.has(entry.value)) throw new Error("Invalid or duplicate palette ID");
    palette.set(entry.value, qualify(state));
  }
  if (palette.size > MAX_BLUEPRINT_VOXELS) throw new Error("Palette exceeds voxel limit");
  const validated = new Map<number, ValidatedState>();
  const states = decodeIndices(read(blocks, version === 3 ? "Data" : "BlockData", "byteArray"), count).map((index, i) => {
    const cached = validated.get(index);
    if (cached) return cached;
    return at(voxelPosition(size, i), () => {
      const state = palette.get(index);
      if (!state) throw new Error(`Missing palette ID ${index}`);
      const block = validateState(state, fallback);
      validated.set(index, block);
      return block;
    });
  });
  for (const [index, state] of palette) {
    if (!validated.has(index)) validateState(state, fallback);
  }
  const markers = extractMarkers(size, states, blocks, version);
  const { model, billOfMaterials } = normalizeModel(size, states);
  return blueprintPackageSchema.parse({
    blueprint: { schemaVersion: 1, id, protocolVersion: blueprintProtocolVersion, ...markers, billOfMaterials }, model,
  });
}
