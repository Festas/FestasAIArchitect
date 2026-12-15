import {
  blueprintPackageSchema, facingSchema, voxelIndex, voxelPosition,
  type BlueprintPackage, type Facing, type Position, type Rotation,
} from "@festas/shared";
import { at, directions, formatState, nameMapSchema, normalizeModel, validateState, type NameMap, type ValidatedState } from "./block-states.js";

const rotateFacing = (facing: Facing, rotation: Rotation): Facing =>
  directions[(directions.indexOf(facing) + rotation / 90) % 4];

function rotatePosition([x, y, z]: Position, [width, , length]: Position, rotation: Rotation): Position {
  switch (rotation) {
    case 0: return [x, y, z];
    case 90: return [length - 1 - z, y, x];
    case 180: return [width - 1 - x, y, length - 1 - z];
    case 270: return [z, y, width - 1 - x];
    default: throw new Error(`Unsupported rotation ${rotation}`);
  }
}

const railShapes = ["north_south", "east_west", "south_east", "south_west", "north_west", "north_east"];

export class BlockStateRotator {
  rotateBlockState(state: string, rotation: Rotation): string {
    if (![0, 90, 180, 270].includes(rotation)) throw new Error(`Unsupported rotation ${rotation}`);
    const block = validateState(state);
    const { properties } = block;
    const rotated = { ...properties };
    for (const [key, value] of Object.entries(properties)) {
      const direction = facingSchema.safeParse(key);
      if (direction.success) rotated[rotateFacing(direction.data, rotation)] = value;
      else if (key === "facing") {
        const facing = facingSchema.safeParse(value);
        if (facing.success) rotated.facing = rotateFacing(facing.data, rotation);
      } else if (key === "axis" && value !== "y" && rotation % 180 !== 0) {
        rotated.axis = value === "x" ? "z" : "x";
      } else if (key === "rotation") {
        rotated.rotation = String((Number(value) + rotation / 90 * 4) % 16);
      } else if (key === "orientation" || key === "shape") {
        const parts = value.split("_").map(part => {
          const facing = facingSchema.safeParse(part);
          return facing.success ? rotateFacing(facing.data, rotation) : part;
        });
        const result = parts.join("_");
        // Stair shape and door hinge encode handedness, not a compass direction.
        rotated[key] = railShapes.includes(value) && !railShapes.includes(result) ? parts.reverse().join("_") : result;
      }
    }
    return formatState(validateState(formatState({ ...block, properties: rotated })));
  }

  rotate(input: BlueprintPackage, rotation: Rotation): BlueprintPackage {
    const { blueprint, model } = blueprintPackageSchema.parse(input);
    const [width, height, length] = model.size;
    const size: Position = rotation % 180 === 0 ? [width, height, length] : [length, height, width];
    const position = (point: Position) => rotatePosition(point, model.size, rotation);
    const states = new Array<ValidatedState>(model.voxels.length);
    const rotated = new Map<string, ValidatedState>();
    for (const [index, voxel] of model.voxels.entries()) {
      let block = rotated.get(voxel.state);
      if (!block) {
        block = at(voxelPosition(model.size, index), () => validateState(this.rotateBlockState(voxel.state, rotation)));
        rotated.set(voxel.state, block);
      }
      states[voxelIndex(size, position(voxelPosition(model.size, index)))] = block;
    }
    const normalized = normalizeModel(size, states);
    return blueprintPackageSchema.parse({
      blueprint: {
        ...blueprint,
        billOfMaterials: normalized.billOfMaterials,
        connectors: blueprint.connectors.map(connector => ({
          ...connector, position: position(connector.position), facing: rotateFacing(connector.facing, rotation),
        })),
        functionalAnchors: blueprint.functionalAnchors.map(anchor => ({ ...anchor, position: position(anchor.position) })),
      },
      model: normalized.model,
    });
  }
}

export class PaletteSwapper {
  swap(input: BlueprintPackage, swaps: NameMap): BlueprintPackage {
    const { blueprint, model } = blueprintPackageSchema.parse(input);
    const map = nameMapSchema.parse(swaps);
    const states = model.voxels.map(({ state }, index) => at(voxelPosition(model.size, index), () => {
      const source = validateState(state);
      return validateState(formatState(source), {}, map);
    }));
    const normalized = normalizeModel(model.size, states);
    return blueprintPackageSchema.parse({ blueprint: { ...blueprint, billOfMaterials: normalized.billOfMaterials }, model: normalized.model });
  }
}
