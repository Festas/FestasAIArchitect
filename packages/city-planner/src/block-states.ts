import minecraftData from "minecraft-data";
import {
  blockNameSchema, blockStateSchema, blueprintProtocolVersion, containsVoxel, facingSchema, voxelIndex, voxelPosition,
  type Facing, type Position, type VoxelModel,
} from "@festas/shared";
import { z } from "zod";

const registry = minecraftData(blueprintProtocolVersion);
const forbidden = new Set([
  "tnt", "tnt_minecart", "lava", "lava_cauldron", "lava_bucket", "fire", "soul_fire", "flint_and_steel", "fire_charge",
  "command_block", "repeating_command_block", "chain_command_block", "command_block_minecart", "end_crystal",
  "structure_block", "structure_void", "jigsaw", "barrier", "light", "bedrock", "spawner", "trial_spawner",
  "reinforced_deepslate", "end_portal", "end_portal_frame", "end_gateway", "nether_portal", "respawn_anchor",
  "campfire", "soul_campfire", "magma_block", "wither_rose", "powder_snow", "powder_snow_cauldron",
]);
const air = new Set(["air", "cave_air", "void_air"]);
export const airState = "minecraft:air";
export const nameMapSchema = z.record(blockNameSchema, blockNameSchema).refine(map => Object.keys(map).length <= 256);
export type NameMap = z.infer<typeof nameMapSchema>;
export const directions = facingSchema.options;
export const horizontal: Record<Facing, Position> = {
  north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0],
};
export const down: Position = [0, -1, 0];
export const up: Position = [0, 1, 0];
export const add = ([x, y, z]: Position, [dx, dy, dz]: Position): Position => [x + dx, y + dy, z + dz];
export const opposite = (facing: Facing): Facing => directions[(directions.indexOf(facing) + 2) % 4];

type Properties = Record<string, string>;
type BlockState = { name: string; properties: Properties };
export type ValidatedState = BlockState & { stateId: number };

function parseState(state: string): BlockState {
  blockStateSchema.parse(state);
  const [name, raw] = state.split("[");
  const properties: Properties = Object.create(null);
  for (const pair of raw?.slice(0, -1).split(",") ?? []) {
    const [key, value] = pair.split("=");
    if (Object.hasOwn(properties, key)) throw new Error(`Duplicate block property ${key}`);
    properties[key] = value;
  }
  return { name, properties };
}

export function formatState({ name, properties }: BlockState): string {
  const keys = Object.keys(properties).sort();
  return keys.length ? `${name}[${keys.map(key => `${key}=${properties[key]}`).join(",")}]` : name;
}

function localName(name: string): string {
  return name.startsWith("minecraft:") ? name.slice("minecraft:".length) : "";
}

function lookup(name: string) {
  const local = localName(name);
  return Object.hasOwn(registry.blocksByName, local) ? registry.blocksByName[local] : undefined;
}

export function assertAllowed(name: string): void {
  if (forbidden.has(localName(name))) throw new Error(`Forbidden block ${name}`);
}

export function validateState(input: string, fallback: NameMap = {}, swaps: NameMap = {}): ValidatedState {
  const { name: original, properties } = parseState(input);
  assertAllowed(original);
  const name = Object.hasOwn(swaps, original) ? swaps[original]
    : !lookup(original) && Object.hasOwn(fallback, original) ? fallback[original] : original;
  assertAllowed(name);
  const block = lookup(name);
  if (!block) throw new Error(`Unknown block ${original}${original === name ? "" : ` (mapped to ${name})`} for ${blueprintProtocolVersion}`);
  if (air.has(block.name)) {
    if (Object.keys(properties).length) throw new Error(`Unexpected properties for ${name}`);
    return { name: airState, properties, stateId: block.minStateId };
  }
  const remaining = new Set(Object.keys(properties));
  const states = block.states ?? [];
  let stateId = 0;
  let stride = 1;
  for (const property of [...states].reverse()) {
    const values = property.type === "bool" ? ["true", "false"] : property.values?.map(String);
    if (!values || values.length !== property.num_values) throw new Error(`Unsupported property ${property.name} for ${name}`);
    const value = properties[property.name] ?? values[Math.floor((block.defaultState - block.minStateId) / stride) % values.length];
    const index = values.indexOf(value);
    if (index < 0) throw new Error(`Invalid property ${property.name}=${value} for ${name}`);
    properties[property.name] = value;
    remaining.delete(property.name);
    stateId += index * stride;
    stride *= values.length;
  }
  if (remaining.size) throw new Error(`Unknown property ${[...remaining][0]} for ${name}`);
  return { name, properties, stateId: block.minStateId + stateId };
}

export const tallPlants = new Set(["sunflower", "lilac", "rose_bush", "peony", "tall_grass", "large_fern", "pitcher_plant",
  "small_dripleaf", "tall_seagrass"]);
export const isDoor = (name: string): boolean => name.endsWith("_door");
export const isBed = (name: string): boolean => name.endsWith("_bed");
export const isTallPlant = (name: string): boolean => tallPlants.has(localName(name));
export const isSign = (name: string): boolean => /(?<!_hanging)_sign$/.test(name);

function itemFor({ name, properties }: ValidatedState): [string, number] {
  const block = localName(name);
  let item = block.replace(/_wall_(sign|hanging_sign|banner|head|skull)$/, "_$1")
    .replace(/^(wall_torch|soul_wall_torch|redstone_wall_torch)$/, match => match.replace("wall_", ""));
  if (block === "redstone_wire") item = "redstone";
  if (block === "tripwire") item = "string";
  if (!Object.hasOwn(registry.itemsByName, item) || forbidden.has(item)) throw new Error(`No supported inventory item for ${name}`);
  const stacked = properties.candles ?? properties.eggs ?? properties.pickles ?? properties.flower_amount
    ?? (block === "snow" ? properties.layers : undefined);
  const count = stacked !== undefined ? Number(stacked) : properties.type === "double" && block.endsWith("_slab") ? 2 : 1;
  return [`minecraft:${item}`, count];
}

export function at<T>(position: Position, operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)} at (${position.join(",")})`, { cause: error });
  }
}

export function normalizeModel(size: Position, states: ValidatedState[]) {
  const materials = new Map<string, number>();
  const voxels: VoxelModel["voxels"] = states.map((block, index) => {
    const state = formatState(block);
    if (state === airState) return { state };
    const position = voxelPosition(size, index);
    return at(position, () => {
      const { name, properties } = block;
      const vertical = isDoor(name) || isTallPlant(name);
      const bed = isBed(name);
      const property = bed ? "part" : "half";
      const secondary = properties[property] === (bed ? "head" : "upper");
      if (vertical || bed) {
        const facing = bed && facingSchema.parse(properties.facing);
        const offset = facing ? horizontal[secondary ? opposite(facing) : facing] : secondary ? down : up;
        const counterpartPosition = add(position, offset);
        const counterpart = containsVoxel(size, counterpartPosition) && states[voxelIndex(size, counterpartPosition)];
        const expectedPart = bed ? (secondary ? "foot" : "head") : (secondary ? "lower" : "upper");
        if (!counterpart || counterpart.name !== name || counterpart.properties[property] !== expectedPart
          || Object.keys(properties).some(key => key !== property && properties[key] !== counterpart.properties[key])) {
          throw new Error(`Missing or inconsistent counterpart for ${state}`);
        }
        if (secondary) return { state, autoGeneratedPart: true };
      }
      const [item, count] = itemFor(block);
      materials.set(item, (materials.get(item) ?? 0) + count);
      return { state };
    });
  });
  return {
    model: { schemaVersion: 1 as const, size, voxels },
    billOfMaterials: Object.fromEntries([...materials].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)),
  };
}

export function collision(block: ValidatedState) {
  const name = localName(block.name);
  const shapes = registry.blockCollisionShapes.blocks[name];
  const shape = Array.isArray(shapes) ? shapes[block.stateId - (lookup(block.name)?.minStateId ?? 0)] : shapes;
  return registry.blockCollisionShapes.shapes[shape] ?? [];
}
