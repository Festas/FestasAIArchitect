import type { DoorStyleName, FeatureName, MassKind, PitchName, RoofName, W, WallName, WindowName, YardName } from "./genome.js";

/** What a style kit does to architecture: which roofs, walls, windows, masses and extras its builders reach for. */
export interface KitStyle {
  roofs: W<RoofName>;
  civicRoofs: W<RoofName>;
  towerRoofs: W<RoofName>;
  pitch: W<PitchName>;
  overhang: W<number>;
  walls: W<WallName>;
  civicWalls: W<WallName>;
  windows: W<WindowName>;
  civicWindows: W<WindowName>;
  doors: W<DoorStyleName>;
  fh: readonly [number, number];
  /** Added to the storey count of every building. */
  floors: number;
  jetty: number;
  features: W<FeatureName>;
  yards: W<YardName>;
  /** Multipliers on the weight of a mass template. */
  masses: Partial<Record<MassKind, number>>;
  towerShapes: W<"rect" | "ngon">;
  plinth: readonly [number, number];
  /** Chance that an ordinary building is partly ruined. */
  ruin: number;
  /** Chance of turning a gable ridge to face the street. */
  gableFront: number;
  skew: number;
  timbers: readonly string[];
}

const base: KitStyle = {
  roofs: [["gable", 6], ["hip", 2], ["half_hip", 1.5], ["gambrel", 1], ["mansard", 0.4]],
  civicRoofs: [["gable", 5], ["hip", 3], ["half_hip", 1], ["mansard", 0.6]],
  towerRoofs: [["hip", 3], ["cone", 3], ["spire", 2], ["crenellated", 1]],
  pitch: [["mid", 4], ["steep", 2], ["low", 1]],
  overhang: [[0, 0.5], [1, 4], [2, 1]],
  walls: [["timber_frame", 5], ["plain", 2], ["stucco", 1.5], ["rusticated", 0.5], ["banded", 0.5]],
  civicWalls: [["plain", 4], ["banded", 2], ["rusticated", 1], ["timber_frame", 1]],
  windows: [["small", 5], ["shutters", 3], ["tall", 1], ["grid", 0.5]],
  civicWindows: [["tall", 4], ["arched", 2], ["small", 1]],
  doors: [["single", 6], ["double", 1.5], ["arched", 1]],
  fh: [4, 4],
  floors: 0,
  jetty: 0.25,
  features: [["chimney", 4], ["flower_boxes", 2], ["dormer", 1.5], ["porch", 2], ["weathervane", 0.6], ["balcony", 0.5], ["awning", 0.4], ["lantern_post", 0.5]],
  yards: [["garden", 3], ["fenced", 2], ["none", 2], ["orchard", 1]],
  masses: {},
  towerShapes: [["rect", 3], ["ngon", 1]],
  plinth: [1, 1],
  ruin: 0,
  gableFront: 0.25,
  skew: 0.08,
  timbers: ["oak", "spruce", "dark_oak", "birch"]
};

const kit = (o: Partial<KitStyle>): KitStyle => ({ ...base, ...o });

export const KIT_STYLES: Record<string, KitStyle> = {
  timber_town: base,
  gothic_stone: kit({
    roofs: [["gable", 7], ["hip", 1], ["half_hip", 1], ["mansard", 0.5]], civicRoofs: [["gable", 6], ["hip", 1]], towerRoofs: [["spire", 5], ["cone", 2], ["crenellated", 1.5], ["hip", 1]],
    pitch: [["steep", 6], ["mid", 2]], overhang: [[0, 2.5], [1, 2]], walls: [["plain", 4], ["rusticated", 2], ["banded", 1.5], ["timber_frame", 1.5]], civicWalls: [["buttressed", 4], ["plain", 2], ["rusticated", 1]],
    windows: [["lancet", 5], ["tall", 2], ["small", 1], ["arched", 1]], civicWindows: [["lancet", 6], ["arched", 2], ["tall", 1]], fh: [4, 5], jetty: 0.12,
    features: [["chimney", 3], ["buttresses", 2], ["gargoyles", 1.5], ["dormer", 1], ["weathervane", 1], ["banner", 1], ["flower_boxes", 0.6]],
    masses: { tower_side: 2.5, tower_center: 1.5, nave: 1.5, hall_towers: 1.5 }, towerShapes: [["rect", 3], ["ngon", 2]], plinth: [1, 2], yards: [["garden", 3], ["none", 3], ["fenced", 1], ["paved", 1]]
  }),
  nordic: kit({
    roofs: [["gable", 9], ["hip", 1], ["shed", 0.5], ["half_hip", 1]], civicRoofs: [["gable", 8], ["half_hip", 1.5]], towerRoofs: [["spire", 3], ["hip", 2], ["cone", 2]], pitch: [["steep", 6], ["mid", 3]],
    overhang: [[1, 3], [2, 4]], walls: [["log", 4], ["vertical", 4], ["plain", 1], ["timber_frame", 1]], civicWalls: [["vertical", 4], ["log", 3], ["plain", 1]],
    windows: [["small", 3], ["slit", 3], ["shutters", 2]], civicWindows: [["small", 3], ["slit", 2], ["tall", 1]], jetty: 0.08,
    features: [["chimney", 2], ["hay", 1], ["weathervane", 1.5], ["stairs", 1], ["porch", 1.5], ["crates", 0.8], ["tower_cap", 0.5]],
    masses: { single: 1.5, lean_to: 2, back_wing: 1.2, cluster: 1.2, tower_side: 0.3 }, gableFront: 0.3, timbers: ["spruce", "dark_oak"], yards: [["fenced", 3], ["none", 2], ["garden", 1.5], ["crops", 1]]
  }),
  sunlit_sandstone: kit({
    roofs: [["flat", 8], ["dome", 0.8], ["shed", 1], ["stepped", 1]], civicRoofs: [["flat", 5], ["dome", 2], ["hip", 1]], towerRoofs: [["onion", 3], ["dome", 3], ["flat", 2], ["crenellated", 1]],
    pitch: [["flat", 6], ["low", 1]], overhang: [[0, 6], [1, 1]], walls: [["stucco", 4], ["plain", 3], ["arcade", 1.5], ["adobe", 1.5]], civicWalls: [["arcade", 3], ["plain", 3], ["stucco", 2]],
    windows: [["arched", 4], ["small", 2], ["lattice", 2], ["tall", 1]], civicWindows: [["arched", 5], ["lattice", 2], ["tall", 1]], doors: [["arched", 4], ["single", 3], ["double", 1]], jetty: 0.04, plinth: [0, 1],
    features: [["awning", 3], ["pergola", 2], ["arch", 1.5], ["balcony", 2], ["flower_boxes", 1], ["lantern_post", 1], ["stairs", 1.5]],
    masses: { courtyard: 3, stepped: 2.5, tower_side: 1.5, centre_dome: 1, cluster: 1.5, ell: 1.2, nave: 0.3 }, towerShapes: [["rect", 2], ["ngon", 3]], timbers: ["acacia", "jungle", "birch"],
    yards: [["court", 4], ["garden", 2], ["paved", 1], ["none", 2]], gableFront: 0, skew: 0.04
  }),
  terracotta_mesa: kit({
    roofs: [["flat", 8], ["stepped", 2], ["shed", 1]], civicRoofs: [["flat", 6], ["stepped", 2], ["dome", 0.5]], towerRoofs: [["flat", 4], ["stepped", 2], ["crenellated", 1], ["cone", 1]], pitch: [["flat", 6], ["low", 1]],
    overhang: [[0, 8], [1, 1]], walls: [["adobe", 6], ["plain", 1], ["stucco", 2], ["rusticated", 1]], civicWalls: [["adobe", 5], ["stucco", 2], ["banded", 1]],
    windows: [["small", 4], ["slit", 2], ["round", 1], ["shutters", 2]], civicWindows: [["small", 3], ["arched", 2], ["slit", 1]], jetty: 0, plinth: [0, 1],
    features: [["awning", 2], ["pergola", 1], ["stairs", 2.5], ["hay", 1], ["crates", 1], ["flower_boxes", 1], ["chimney", 1]],
    masses: { stepped: 4, cluster: 2.5, lean_to: 1.5, ell: 1.4, tee: 0.4, tower_side: 0.7, courtyard: 1.5 }, towerShapes: [["rect", 4], ["ngon", 1]], gableFront: 0, skew: 0.12,
    yards: [["none", 3], ["court", 2], ["garden", 1], ["crops", 1]], timbers: ["acacia", "jungle", "dark_oak"]
  }),
  sakura_shrine: kit({
    roofs: [["hip", 4], ["half_hip", 3], ["pagoda", 1.5], ["gable", 1]], civicRoofs: [["hip", 4], ["pagoda", 2], ["half_hip", 2]], towerRoofs: [["pagoda", 4], ["hip", 2], ["cone", 1]],
    pitch: [["mid", 5], ["steep", 1], ["low", 1]], overhang: [[2, 6], [1, 2]], walls: [["plain", 3], ["stucco", 3], ["timber_frame", 2], ["vertical", 1]], civicWalls: [["plain", 3], ["stucco", 2], ["open", 1]],
    windows: [["lattice", 4], ["grid", 2], ["small", 1]], civicWindows: [["lattice", 4], ["grid", 2]], doors: [["single", 3], ["double", 3]], jetty: 0.05, plinth: [1, 1],
    features: [["torii", 1.5], ["lantern_post", 3], ["flower_boxes", 1], ["porch", 3], ["sign", 0.5], ["awning", 0.8], ["pergola", 0.8], ["chain_lamp", 1]],
    masses: { single: 1.5, ell: 2, pagoda: 2, cluster: 1.2, tee: 0.6, tower_side: 0.5 }, towerShapes: [["rect", 3], ["ngon", 1]], gableFront: 0.05, timbers: ["cherry", "dark_oak", "bamboo"],
    yards: [["garden", 5], ["court", 1.5], ["none", 1]]
  }),
  bamboo_grove: kit({
    roofs: [["hip", 3], ["gable", 3], ["half_hip", 2], ["pagoda", 1], ["shed", 1], ["cone", 0.4]], civicRoofs: [["hip", 4], ["pagoda", 1.5], ["half_hip", 2]], towerRoofs: [["pagoda", 3], ["cone", 2], ["hip", 2]],
    pitch: [["mid", 4], ["steep", 2], ["low", 1]], overhang: [[2, 5], [1, 2]], walls: [["log", 3], ["vertical", 3], ["open", 1.2], ["plain", 1]], civicWalls: [["vertical", 3], ["open", 2], ["log", 2]],
    windows: [["lattice", 4], ["grid", 2], ["small", 2]], civicWindows: [["lattice", 3], ["grid", 2]], jetty: 0.05,
    features: [["stilts", 2], ["porch", 2], ["lantern_post", 2], ["pergola", 1], ["hay", 0.5], ["flower_boxes", 1], ["balcony", 1]],
    masses: { cluster: 2, lean_to: 2, single: 1.3, ell: 1.2, tee: 0.5 }, gableFront: 0.15, timbers: ["bamboo", "jungle"], yards: [["garden", 3], ["none", 2], ["fenced", 1.5], ["crops", 1]]
  }),
  jungle_ruin: kit({
    roofs: [["stepped", 3], ["flat", 3], ["hip", 1], ["gable", 1], ["cone", 0.5]], civicRoofs: [["stepped", 4], ["flat", 2], ["hip", 1]], towerRoofs: [["stepped", 3], ["cone", 2], ["flat", 2]], pitch: [["flat", 3], ["mid", 2], ["steep", 1]],
    overhang: [[0, 4], [1, 2]], walls: [["rusticated", 4], ["plain", 2], ["banded", 1], ["adobe", 1]], civicWalls: [["rusticated", 4], ["banded", 2], ["plain", 1]],
    windows: [["slit", 3], ["small", 2], ["arched", 2], ["none", 1]], civicWindows: [["slit", 3], ["arched", 2]], jetty: 0, plinth: [1, 2], ruin: 0.3,
    features: [["stairs", 3], ["arch", 2], ["pergola", 1], ["lantern_post", 1], ["stilts", 0.7], ["flower_boxes", 0.5]],
    masses: { stepped: 4, cluster: 2, single: 1.2, courtyard: 1 }, gableFront: 0.05, timbers: ["jungle", "mangrove", "dark_oak"], yards: [["none", 3], ["garden", 2], ["court", 1]]
  }),
  deep_dwarven: kit({
    roofs: [["flat", 4], ["barrel", 3], ["gable", 2], ["hip", 1]], civicRoofs: [["barrel", 3], ["flat", 3], ["gable", 2]], towerRoofs: [["flat", 3], ["crenellated", 2], ["cone", 1]], pitch: [["low", 6], ["mid", 1], ["flat", 2]],
    overhang: [[0, 6], [1, 1]], walls: [["rusticated", 5], ["banded", 3], ["plain", 1]], civicWalls: [["rusticated", 4], ["banded", 3], ["buttressed", 1]],
    windows: [["slit", 6], ["small", 1], ["none", 1]], civicWindows: [["slit", 5], ["small", 1]], doors: [["double", 3], ["arched", 3], ["portal", 2], ["single", 1]], fh: [5, 5], floors: -1, jetty: 0, plinth: [2, 2],
    features: [["stack", 3], ["chimney", 2], ["hoist", 1], ["arch", 1], ["chain_lamp", 3], ["banner", 1], ["crates", 1]],
    masses: { single: 2, twin: 2, stepped: 1, tower_side: 0.5, tee: 0.5, lean_to: 1 }, gableFront: 0.15, towerShapes: [["rect", 3], ["ngon", 1]], timbers: ["dark_oak", "spruce"],
    yards: [["none", 5], ["paved", 1.5], ["court", 1]]
  }),
  harbor_brick: kit({
    roofs: [["gable", 6], ["gambrel", 2], ["hip", 1], ["mansard", 1]], civicRoofs: [["gable", 5], ["hip", 2], ["mansard", 1.5]], towerRoofs: [["hip", 3], ["cone", 2], ["spire", 1]], pitch: [["mid", 4], ["steep", 3], ["low", 1]],
    overhang: [[0, 1], [1, 4], [2, 0.5]], walls: [["plain", 4], ["banded", 3], ["rusticated", 1], ["timber_frame", 1]], civicWalls: [["banded", 3], ["plain", 4], ["rusticated", 1]],
    windows: [["grid", 3], ["tall", 3], ["small", 2], ["arched", 1]], civicWindows: [["tall", 4], ["grid", 3], ["arched", 2]], fh: [4, 5], floors: 1, jetty: 0.1,
    features: [["hoist", 3], ["crates", 3], ["chimney", 3], ["sign", 1], ["awning", 1], ["balcony", 1], ["cart", 1], ["chain_lamp", 1]],
    masses: { single: 1.5, twin: 2, back_wing: 1.5, row: 2.5, lean_to: 1.2, tower_side: 0.4 }, gableFront: 0.4, yards: [["paved", 3], ["none", 3], ["market", 0.6]]
  }),
  steam_copper: kit({
    roofs: [["mansard", 2], ["gable", 3], ["flat", 2], ["hip", 1], ["barrel", 1], ["shed", 1]], civicRoofs: [["mansard", 3], ["gable", 2], ["hip", 1], ["barrel", 1]], towerRoofs: [["cone", 3], ["crenellated", 1], ["onion", 1], ["spire", 2]],
    pitch: [["mid", 4], ["low", 2], ["steep", 2]], overhang: [[0, 2], [1, 3]], walls: [["banded", 3], ["plain", 2], ["rusticated", 2], ["stucco", 1]], civicWalls: [["banded", 4], ["rusticated", 2], ["plain", 1]],
    windows: [["grid", 3], ["round", 3], ["tall", 2], ["arched", 1]], civicWindows: [["grid", 3], ["round", 2], ["tall", 3]], fh: [4, 5], floors: 0, jetty: 0.05,
    features: [["stack", 4], ["tank", 3], ["chimney", 4], ["hoist", 2], ["balcony", 1], ["chain_lamp", 2], ["cupola", 0.5], ["weathervane", 0.5], ["stairs", 1]],
    masses: { tower_side: 2, twin: 1.5, stepped: 1.2, round: 1, row: 1 }, towerShapes: [["rect", 2], ["ngon", 3]], yards: [["paved", 3], ["none", 3], ["court", 1]], gableFront: 0.25
  }),
  pale_elven: kit({
    roofs: [["hip", 3], ["cone", 1.5], ["spire", 1.5], ["pagoda", 1], ["gable", 1], ["half_hip", 1.5]], civicRoofs: [["hip", 3], ["spire", 2], ["pagoda", 1], ["cone", 1]], towerRoofs: [["cone", 4], ["spire", 4], ["onion", 1], ["pagoda", 1]],
    pitch: [["steep", 5], ["mid", 3]], overhang: [[1, 3], [2, 3]], walls: [["plain", 3], ["stucco", 3], ["timber_frame", 1]], civicWalls: [["plain", 4], ["stucco", 3], ["arcade", 1]],
    windows: [["lancet", 4], ["tall", 3], ["round", 1], ["arched", 2]], civicWindows: [["lancet", 5], ["tall", 3], ["arched", 1]], doors: [["arched", 4], ["single", 3], ["double", 1]], fh: [5, 5], floors: 0, jetty: 0.05,
    features: [["cupola", 2], ["weathervane", 2], ["balcony", 3], ["lantern_post", 3], ["pergola", 1], ["flower_boxes", 2], ["tower_cap", 1.5]],
    masses: { tower_side: 2.5, tower_center: 2, round: 2, single: 0.8, tee: 0.8, cluster: 1 }, towerShapes: [["ngon", 5], ["rect", 1]], gableFront: 0.1, timbers: ["birch", "cherry", "oak"], yards: [["garden", 5], ["none", 2], ["court", 1]]
  }),
  dark_fortress: kit({
    roofs: [["crenellated", 4], ["flat", 2], ["gable", 2], ["hip", 1], ["spire", 0.5]], civicRoofs: [["crenellated", 4], ["gable", 2], ["flat", 1]], towerRoofs: [["crenellated", 5], ["spire", 2], ["cone", 1]], pitch: [["steep", 4], ["mid", 2]],
    overhang: [[0, 6], [1, 1]], walls: [["rusticated", 4], ["banded", 3], ["plain", 2]], civicWalls: [["rusticated", 4], ["buttressed", 2], ["banded", 2]],
    windows: [["slit", 5], ["lancet", 2], ["small", 1], ["none", 1]], civicWindows: [["slit", 4], ["lancet", 3]], doors: [["double", 3], ["portal", 2], ["arched", 2]], fh: [5, 5], floors: 0, jetty: 0, plinth: [2, 2],
    features: [["gargoyles", 2], ["banner", 3], ["chain_lamp", 3], ["buttresses", 2], ["hoist", 0.5], ["arch", 1]],
    masses: { hall_towers: 3, tower_side: 3, courtyard: 1.5, round: 1, single: 1 }, towerShapes: [["rect", 3], ["ngon", 2]], gableFront: 0.1, timbers: ["dark_oak", "crimson"], yards: [["none", 5], ["paved", 2], ["court", 1]]
  }),
  prismarine_deep: kit({
    roofs: [["dome", 3], ["cone", 2], ["hip", 2], ["flat", 1], ["onion", 1]], civicRoofs: [["dome", 4], ["hip", 2], ["cone", 1]], towerRoofs: [["cone", 3], ["dome", 3], ["onion", 1]], pitch: [["mid", 3], ["steep", 2], ["low", 2]],
    overhang: [[0, 3], [1, 3]], walls: [["plain", 3], ["banded", 2], ["stucco", 2], ["rusticated", 1]], civicWalls: [["plain", 3], ["banded", 3], ["arcade", 1]],
    windows: [["round", 4], ["arched", 3], ["small", 1], ["tall", 1], ["lancet", 1]], civicWindows: [["round", 3], ["arched", 4], ["tall", 1]], jetty: 0,
    features: [["cupola", 2], ["lantern_post", 3], ["arch", 2], ["chain_lamp", 2], ["pergola", 1], ["tank", 1]],
    masses: { round: 3, centre_dome: 2, tower_side: 1.5, single: 1 }, towerShapes: [["ngon", 5], ["rect", 1]], gableFront: 0.05, timbers: ["warped", "dark_oak", "spruce"], yards: [["none", 4], ["garden", 2], ["court", 1]]
  }),
  royal_marble: kit({
    roofs: [["flat", 3], ["hip", 3], ["dome", 1.5], ["gable", 1]], civicRoofs: [["hip", 3], ["dome", 3], ["flat", 2], ["gable", 1]], towerRoofs: [["dome", 3], ["cone", 2], ["spire", 2], ["flat", 1]], pitch: [["low", 3], ["mid", 3], ["flat", 2]],
    overhang: [[0, 3], [1, 3]], walls: [["plain", 3], ["stucco", 3], ["arcade", 1], ["banded", 1]], civicWalls: [["arcade", 3], ["plain", 3], ["banded", 2]],
    windows: [["arched", 4], ["tall", 3], ["lattice", 1], ["lancet", 1]], civicWindows: [["arched", 5], ["tall", 3]], doors: [["double", 3], ["arched", 3], ["portal", 1], ["single", 1]], fh: [5, 5], jetty: 0.02,
    features: [["colonnade", 3], ["arch", 2], ["banner", 2], ["lantern_post", 3], ["balcony", 2], ["cupola", 1], ["pergola", 1]],
    masses: { centre_dome: 3, courtyard: 1.5, tower_side: 1.2, hall_towers: 1, nave: 0.5 }, gableFront: 0.05, timbers: ["birch", "oak"], yards: [["court", 3], ["garden", 3], ["paved", 2], ["none", 1]]
  })
};

export const styleOf = (id: string): KitStyle => KIT_STYLES[id] ?? base;
