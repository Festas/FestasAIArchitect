export { importSchematic } from "./schematic.js";
export { BuildingRecipeSchema, synthesizeRecipe, saveRecipe, readRecipe } from "./recipe.js";
export type { BuildingRecipe, RecipeContext, GeneratedPlan } from "./recipe.js";
export { importLicensedSchematic } from "./licensed-schematic.js";
export type { LicensedSchematicPolicy, SchematicProvenance } from "./licensed-schematic.js";
export { generateTemplate } from "./generator.js";
export type { GeneratedTemplate, GeneratorOptions, TemplateKind } from "./generator.js";
export { TemplateRegistry } from "./template-registry.js";
export type { RegisteredTemplate } from "./template-registry.js";
export { BlockStateRotator, PaletteSwapper } from "./blueprint-transforms.js";
export { validateState, formatState, collision, type ValidatedState } from "./block-states.js";
export { Grid, finalize, pruneFloating, noise2, hash } from "./voxel-kit.js";
export { BuildOrderPlanner } from "./build-order.js";
export { surveySite, inventCharter, nextSettlementEra, chooseCatalogueEntry } from "./settlement.js";
export type { SiteSurvey } from "./settlement.js";
export { planCrafting } from "./crafting.js";
export {
  CastleRecipeSchema, generateCastle, normalizeCastle, castleElevations, castleMetrics, synthesizeCastle, fallbackCastle,
  EXPERT_PRINCIPLES, CASTLE_MARGIN
} from "./castle.js";
export type { CastleRecipe, CastlePlan, CastleBlock, CastleContext } from "./castle.js";
export {
  HouseRecipeSchema, generateHouse, normalizeHouse, synthesizeHouse, fallbackHouse, mutateHouse, HOUSE_PLOT, HOUSE_PRINCIPLES
} from "./house.js";
export type { HouseRecipe, HousePlan, HouseContext } from "./house.js";
export { INTERIOR_MATERIALS } from "./interior.js";
export {
  GardenRecipeSchema, generateGarden, normalizeGarden, synthesizeGarden, fallbackGarden, plantTree, GARDEN_PRINCIPLES, GARDEN_MATERIALS,
  GARDEN_WATER_MATERIALS, GARDEN_PLANTS, GARDEN_SOILS
} from "./garden.js";
export type { GardenRecipe, GardenPlan, GardenOptions, GardenContext, TreeKind } from "./garden.js";
export {
  CathedralRecipeSchema, generateCathedral, normalizeCathedral, synthesizeCathedral, fallbackCathedral, CATHEDRAL_PRINCIPLES,
  CATHEDRAL_MATERIALS, CATHEDRAL_STAINED_MATERIALS
} from "./cathedral.js";
export type { CathedralRecipe, CathedralPlan, CathedralOptions, CathedralContext } from "./cathedral.js";
export { Evolution, type Selection } from "./evolution.js";
export { CityPlanner } from "./planner.js";
export type { PlannerOptions, PlannerStore, PlannerTickInput, PlannerTickResult } from "./planner.js";
export { PlannerStore as PlannerSqliteStore } from "./planner-store.js";
export type { ProjectBinding, ExecutorConfirmation, ExecutorConfirmationSource, PlannerProject, ChronicleEntry } from "./planner-store.js";
export * from "./town.js";
export * from "./street.js";
export * from "./story.js";
export {
  DesignScriptSchema, DESIGN_LANGUAGE, DESIGN_MATERIALS, DESIGN_PALETTE_CHOICES, DESIGN_PRINCIPLES, compileDesign, designDigest,
  synthesizeDesign, reviseDesign, fallbackDesign
} from "./design.js";
export type { DesignScript, DesignPlan, DesignContext } from "./design.js";
export { STONE_FAMILIES, ROOF_FAMILIES, WOODS, woodFamily, type Family, type WoodKey } from "./design-schema.js";
