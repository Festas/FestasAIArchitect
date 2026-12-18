import type { DoorStyleName, FeatureName, MassKind, RoofName, W, WallName, WindowName, YardName } from "./genome.js";

/** How one role is built: its size, storeys, ground plans, roofs and extras; kits can override any part. */
export interface RoleDef {
  about: string;
  /** Overall plan (all volumes together), in blocks. */
  w: readonly [number, number];
  d: readonly [number, number];
  floors: readonly [number, number];
  masses: W<MassKind>;
  civic?: boolean;
  fh?: readonly [number, number];
  vaulted?: boolean;
  roofs?: W<RoofName>;
  walls?: W<WallName>;
  windows?: W<WindowName>;
  doors?: W<DoorStyleName>;
  features: W<FeatureName>;
  fcount: readonly [number, number];
  yards?: W<YardName>;
  /** Overall plan is longer along its front (gable ends at the sides). */
  wide?: boolean;
  /** Smallest plot side this role can be squeezed into. */
  min?: number;
  /** Overrides applied when the kit matches. */
  byKit?: Record<string, Partial<Omit<RoleDef, "about" | "byKit">>>;
}

const house: RoleDef = {
  about: "ordinary family house, 1-2 storeys, often with a wing, chimney and garden",
  w: [6, 10], d: [6, 9], floors: [1, 2], masses: [["single", 3], ["ell", 3], ["tee", 1.5], ["back_wing", 2], ["lean_to", 2], ["tower_side", 0.4], ["skew", 0.5], ["twin", 0.6], ["stepped", 0.4]],
  features: [["chimney", 4], ["porch", 2], ["flower_boxes", 2], ["dormer", 1.5], ["weathervane", 0.7], ["balcony", 0.6], ["awning", 0.3], ["lantern_post", 0.5], ["well", 0.5], ["crates", 0.3]],
  fcount: [1, 4], yards: [["garden", 3], ["fenced", 2], ["none", 2], ["orchard", 0.8]], min: 5
};

export const ROLE_DEFS: Record<string, RoleDef> = {
  house,
  cottage: {
    about: "small low cottage with steep roof, flower boxes and a tiny garden", w: [5, 7], d: [5, 7], floors: [1, 1], masses: [["single", 4], ["lean_to", 2], ["ell", 1], ["cluster", 0.3], ["skew", 0.4]],
    features: [["chimney", 5], ["flower_boxes", 3], ["well", 1], ["porch", 1], ["weathervane", 0.5], ["dormer", 1]], fcount: [1, 3], yards: [["garden", 4], ["fenced", 2], ["orchard", 1]], min: 4
  },
  longhouse: {
    about: "long single-room hall house with a vaulted timber roof, smoke vents and a lean-to", w: [14, 22], d: [6, 8], floors: [1, 1], masses: [["single", 4], ["lean_to", 2], ["back_wing", 0.5]], vaulted: true, wide: true,
    features: [["chimney", 3], ["hay", 1], ["crates", 1], ["sign", 0.4], ["weathervane", 0.8], ["porch", 1], ["well", 0.5]], fcount: [1, 3], yards: [["fenced", 2], ["garden", 1.5], ["none", 2]], min: 9
  },
  townhouse: {
    about: "tall narrow 3-4 storey town house with jetties, shopfront awning and steep roof", w: [6, 9], d: [7, 10], floors: [3, 4], masses: [["single", 4], ["back_wing", 2], ["tower_side", 0.5], ["lean_to", 0.6], ["stepped", 0.5]],
    features: [["balcony", 2], ["flower_boxes", 2], ["awning", 1.5], ["chimney", 3], ["sign", 1], ["dormer", 2], ["lantern_post", 0.6]], fcount: [1, 4], yards: [["none", 5], ["paved", 1]], min: 5
  },
  rowhouse: {
    about: "terrace of 2-4 joined narrow houses with different heights, colours and gabled fronts", w: [10, 18], d: [6, 9], floors: [2, 3], masses: [["row", 1]], features: [["chimney", 4], ["flower_boxes", 2], ["dormer", 1], ["awning", 1], ["sign", 0.5], ["balcony", 0.7]],
    fcount: [1, 4], yards: [["none", 6], ["paved", 1]], min: 8
  },
  villa: {
    about: "wealthy 2-storey villa with a hip roof, porch or colonnade, wings and a garden court", w: [10, 15], d: [8, 12], floors: [2, 2], masses: [["single", 2], ["ell", 2], ["courtyard", 1.2], ["tower_side", 1], ["centre_dome", 0.5], ["tee", 1], ["stepped", 0.5]],
    roofs: [["hip", 4], ["half_hip", 2], ["gable", 1.5], ["flat", 0.5]], features: [["porch", 3], ["colonnade", 1.5], ["balcony", 2], ["chimney", 2], ["lantern_post", 2], ["pergola", 1], ["arch", 0.8], ["flower_boxes", 1.5], ["weathervane", 0.6]],
    fcount: [2, 5], yards: [["garden", 4], ["court", 2], ["fenced", 1.5], ["orchard", 1]], min: 8
  },
  manor: {
    about: "stately manor house with wings, towers, many chimneys, banners and a walled yard", w: [12, 18], d: [9, 14], floors: [2, 3], masses: [["ell", 2], ["courtyard", 1.5], ["hall_towers", 1.5], ["tee", 1.5], ["tower_side", 2], ["twin", 1]], civic: true,
    features: [["chimney", 4], ["porch", 2], ["banner", 1.5], ["lantern_post", 2], ["dormer", 2], ["balcony", 1], ["weathervane", 1], ["colonnade", 0.6], ["cupola", 0.6]],
    fcount: [3, 6], yards: [["garden", 3], ["orchard", 2], ["paved", 2], ["court", 1.5], ["fenced", 1]], min: 10
  },
  farmhouse: {
    about: "farm dwelling with a lean-to, hay, a well and crop fields or an orchard", w: [8, 12], d: [6, 9], floors: [1, 2], masses: [["ell", 3], ["back_wing", 2], ["lean_to", 2], ["single", 2], ["tee", 0.6]],
    features: [["chimney", 4], ["hay", 2], ["cart", 1.5], ["well", 1.5], ["porch", 2], ["crates", 1], ["weathervane", 0.8], ["flower_boxes", 1]], fcount: [2, 5],
    yards: [["crops", 3], ["fenced", 2.5], ["orchard", 2], ["garden", 1.5]], min: 6
  },
  barn: {
    about: "big vaulted barn with double doors, hay, a hoist and cupola, often with lean-tos", w: [9, 14], d: [12, 18], floors: [1, 1], fh: [6, 8], masses: [["single", 4], ["lean_to", 2.5], ["twin", 0.5]], vaulted: true,
    roofs: [["gable", 6], ["gambrel", 4], ["half_hip", 1], ["barrel", 0.5]], walls: [["vertical", 5], ["plain", 1], ["log", 2], ["timber_frame", 1.5]], windows: [["slit", 3], ["small", 2], ["none", 1]], doors: [["double", 6], ["portal", 1]],
    features: [["hay", 3], ["hoist", 2], ["cart", 2], ["weathervane", 1.5], ["crates", 1.5], ["cupola", 1], ["lantern_post", 0.5]], fcount: [2, 5], yards: [["fenced", 3], ["stable", 2], ["none", 2], ["crops", 1]], min: 8
  },
  granary: {
    about: "small raised grain store on stilts with a steep roof and hay or crates beside it", w: [5, 7], d: [5, 7], floors: [1, 2], fh: [4, 5], masses: [["single", 4], ["lean_to", 1]], roofs: [["gable", 4], ["hip", 2], ["half_hip", 1]],
    walls: [["vertical", 4], ["log", 3], ["plain", 1]], windows: [["slit", 3], ["none", 2], ["small", 1]], features: [["stilts", 3], ["hay", 2], ["crates", 2], ["stairs", 2], ["cart", 1], ["weathervane", 0.5]], fcount: [2, 4], yards: [["none", 3], ["fenced", 2], ["crops", 1]], min: 4
  },
  stable: {
    about: "long low stable with half-open gable, hay, troughs and a paddock fence", w: [11, 15], d: [6, 8], floors: [1, 1], fh: [5, 5], masses: [["single", 4], ["lean_to", 2], ["ell", 1]], vaulted: true, wide: true,
    roofs: [["gable", 5], ["shed", 2], ["hip", 1], ["half_hip", 1]], walls: [["vertical", 4], ["timber_frame", 2], ["log", 2], ["plain", 1]], windows: [["slit", 2], ["shutters", 2], ["small", 2]], doors: [["double", 4], ["single", 1]],
    features: [["hay", 3], ["crates", 1.5], ["well", 1], ["weathervane", 1], ["cart", 1], ["lantern_post", 1]], fcount: [2, 4], yards: [["stable", 4], ["fenced", 3]], min: 8
  },
  windmill: {
    about: "tall tapering tower mill with a cone cap, four sail arms and a small annex", w: [7, 9], d: [7, 9], floors: [4, 5], masses: [["mill", 1]], civic: false,
    features: [["sails", 1], ["balcony", 1], ["crates", 1], ["hay", 0.7], ["cart", 0.6], ["stairs", 0.6]], fcount: [1, 3], yards: [["none", 2], ["crops", 2], ["fenced", 1]], min: 6
  },
  watermill: {
    about: "two-storey mill house on a stream with a big water wheel and a loading hoist", w: [9, 12], d: [8, 10], floors: [2, 3], masses: [["single", 3], ["ell", 2], ["lean_to", 2], ["back_wing", 1]],
    features: [["wheel", 1], ["hoist", 1.5], ["chimney", 2], ["crates", 1.5], ["porch", 1], ["weathervane", 0.5], ["balcony", 0.7]], fcount: [2, 4], yards: [["none", 3], ["fenced", 1]], min: 8
  },
  bakery: {
    about: "bakery with a big chimney stack, awning, bread crates and a sign", w: [6, 9], d: [6, 9], floors: [1, 2], masses: [["single", 3], ["lean_to", 2], ["ell", 2], ["back_wing", 1.5]],
    features: [["chimney", 4], ["stack", 1.5], ["awning", 3], ["sign", 2], ["crates", 2], ["flower_boxes", 1], ["lantern_post", 0.7]], fcount: [2, 4], yards: [["none", 4], ["paved", 1], ["garden", 1]], min: 5
  },
  smithy: {
    about: "smithy with an open forge lean-to, anvil, a tall stack and sooty stone walls", w: [7, 10], d: [6, 9], floors: [1, 1], fh: [5, 5], masses: [["lean_to", 3], ["single", 2], ["ell", 1.5], ["back_wing", 1]],
    walls: [["rusticated", 3], ["plain", 2], ["banded", 1], ["timber_frame", 1]], features: [["stack", 3], ["chimney", 2], ["crates", 2], ["sign", 1.5], ["awning", 1], ["hoist", 0.5], ["chain_lamp", 1], ["tank", 0.4]],
    fcount: [2, 4], yards: [["none", 3], ["paved", 2], ["fenced", 1]], min: 5
  },
  shop: {
    about: "two-storey shop with a striped awning, display crates, hanging sign and flower boxes", w: [6, 9], d: [6, 9], floors: [1, 2], masses: [["single", 4], ["back_wing", 2], ["ell", 1.5], ["lean_to", 1]],
    features: [["awning", 4], ["sign", 3], ["crates", 2], ["flower_boxes", 2], ["chimney", 2], ["balcony", 1], ["banner", 1], ["lantern_post", 0.8]], fcount: [2, 4], yards: [["none", 5], ["paved", 1], ["market", 0.5]], min: 5
  },
  market_hall: {
    about: "open timber-post market hall with a big roof, stalls and a paved forecourt", w: [11, 15], d: [8, 11], floors: [1, 1], fh: [6, 6], masses: [["single", 4], ["lean_to", 1], ["twin", 0.5]], civic: true, vaulted: true, wide: true,
    walls: [["open", 5], ["arcade", 2]], windows: [["none", 1]], roofs: [["gable", 4], ["hip", 3], ["half_hip", 2]], doors: [["none", 1]],
    features: [["banner", 2], ["lantern_post", 3], ["crates", 2], ["awning", 2], ["cupola", 1], ["well", 0.5], ["sign", 0.5]], fcount: [2, 5], yards: [["market", 4], ["paved", 3]], min: 8,
    byKit: { sunlit_sandstone: { roofs: [["flat", 5], ["hip", 1]] }, terracotta_mesa: { roofs: [["flat", 5], ["shed", 1]] } }
  },
  inn: {
    about: "large inn with 2-3 storeys, courtyard wing, hanging sign, chimneys and a stable yard", w: [10, 14], d: [8, 11], floors: [2, 3], masses: [["ell", 3], ["courtyard", 1.5], ["tee", 2], ["back_wing", 2], ["single", 1.5], ["twin", 1]],
    features: [["sign", 3], ["chimney", 4], ["balcony", 2], ["lantern_post", 2], ["porch", 1.5], ["hoist", 0.8], ["flower_boxes", 1.5], ["awning", 0.8], ["dormer", 1.5], ["weathervane", 0.5]], fcount: [3, 6],
    yards: [["paved", 3], ["stable", 1.5], ["market", 1], ["none", 2], ["fenced", 1]], min: 8
  },
  tavern: {
    about: "cosy tavern with a jettied upper floor, hanging sign, lantern and crates by the door", w: [8, 11], d: [7, 9], floors: [2, 2], masses: [["single", 3], ["ell", 3], ["back_wing", 2], ["tee", 1], ["lean_to", 1]],
    features: [["sign", 3], ["chimney", 4], ["awning", 1.5], ["lantern_post", 2], ["crates", 2], ["flower_boxes", 1.5], ["balcony", 1], ["porch", 1]], fcount: [2, 5], yards: [["none", 4], ["paved", 2], ["garden", 1]], min: 6
  },
  guildhall: {
    about: "grand guildhall with a stepped gable or tower, banners, arcade and a paved forecourt", w: [10, 15], d: [9, 13], floors: [2, 3], masses: [["tee", 2], ["hall_towers", 2], ["ell", 1.5], ["tower_center", 2], ["tower_side", 1.5], ["single", 1], ["courtyard", 0.8]], civic: true,
    features: [["banner", 3], ["balcony", 1.5], ["cupola", 1.5], ["colonnade", 1], ["chimney", 2], ["lantern_post", 2], ["gargoyles", 0.6], ["weathervane", 1], ["arch", 0.5]], fcount: [3, 6],
    yards: [["paved", 4], ["court", 2], ["none", 1]], min: 9
  },
  townhall: {
    about: "town hall with a central clock or bell tower, arcade, balcony, banners and a square", w: [12, 17], d: [9, 13], floors: [2, 3], masses: [["tower_center", 4], ["hall_towers", 2], ["tower_side", 2], ["tee", 1.5], ["centre_dome", 1]], civic: true,
    features: [["banner", 3], ["colonnade", 2], ["cupola", 2], ["bell", 1.5], ["balcony", 2], ["arch", 1], ["lantern_post", 3], ["weathervane", 1]], fcount: [3, 6], yards: [["paved", 5], ["court", 2]], min: 10
  },
  library: {
    about: "library with tall windows, a domed or turreted reading room, garden court and banners", w: [9, 13], d: [8, 12], floors: [2, 3], masses: [["tower_side", 2], ["centre_dome", 1.5], ["tee", 1.5], ["ell", 1.5], ["single", 1.5], ["tower_center", 1.5]], civic: true,
    features: [["banner", 2], ["colonnade", 1.5], ["cupola", 1.5], ["lantern_post", 2], ["balcony", 1], ["flower_boxes", 1], ["weathervane", 1], ["chimney", 1]], fcount: [2, 5], yards: [["garden", 3], ["court", 3], ["paved", 1]], min: 8
  },
  school: {
    about: "schoolhouse with a bell cupola, many windows, banner and a fenced yard", w: [10, 14], d: [7, 10], floors: [1, 2], masses: [["single", 3], ["ell", 3], ["tee", 2], ["tower_center", 1.2], ["lean_to", 0.8]], civic: true, wide: true,
    features: [["bell", 3], ["cupola", 1], ["banner", 2], ["chimney", 3], ["porch", 2], ["flower_boxes", 1], ["weathervane", 1], ["lantern_post", 1]], fcount: [2, 5], yards: [["fenced", 3], ["garden", 2], ["paved", 2]], min: 8
  },
  chapel: {
    about: "small stone chapel with a steep nave, tiny bell tower, lancet windows and a graveyard", w: [6, 9], d: [10, 15], floors: [1, 1], fh: [6, 7], masses: [["nave", 4], ["single", 2], ["tower_side", 1.5], ["apse", 1.5]], civic: true, vaulted: true,
    roofs: [["gable", 7], ["hip", 1], ["half_hip", 1]], walls: [["plain", 4], ["rusticated", 2], ["buttressed", 2], ["timber_frame", 1]], windows: [["lancet", 4], ["arched", 3], ["tall", 2]], doors: [["double", 3], ["arched", 3], ["portal", 1]],
    features: [["bell", 2], ["buttresses", 1.5], ["weathervane", 1.5], ["lantern_post", 1.5], ["banner", 1], ["flower_boxes", 0.6], ["tower_cap", 1]], fcount: [1, 4], yards: [["graveyard", 3], ["garden", 3], ["none", 2], ["fenced", 1]], min: 7,
    byKit: { sakura_shrine: { masses: [["pagoda", 3], ["single", 2]], windows: [["lattice", 1]] }, nordic: { walls: [["vertical", 4], ["log", 3]], windows: [["slit", 2], ["small", 2]] } }
  },
  church: {
    about: "parish church with long nave, transept, a front tower with spire, buttresses and graveyard", w: [9, 15], d: [16, 22], floors: [1, 1], fh: [7, 8], masses: [["nave", 6], ["tower_side", 1], ["apse", 1]], civic: true, vaulted: true,
    roofs: [["gable", 7], ["half_hip", 1]], walls: [["buttressed", 4], ["plain", 3], ["rusticated", 1.5]], windows: [["lancet", 5], ["arched", 2], ["tall", 1]], doors: [["portal", 3], ["double", 3], ["arched", 2]],
    features: [["buttresses", 3], ["gargoyles", 1.5], ["bell", 1.5], ["weathervane", 1.5], ["banner", 1], ["lantern_post", 1.5], ["tower_cap", 1]], fcount: [2, 5], yards: [["graveyard", 4], ["garden", 2], ["paved", 1], ["none", 1]], min: 12,
    byKit: { sakura_shrine: { masses: [["pagoda", 3], ["nave", 1]] }, sunlit_sandstone: { masses: [["centre_dome", 3], ["nave", 2]], walls: [["plain", 3], ["arcade", 2]], windows: [["arched", 4]] }, royal_marble: { masses: [["centre_dome", 3], ["nave", 2]] } }
  },
  cathedral: {
    about: "huge cathedral with nave, aisles, transept, twin towers, spires, flying buttresses and gargoyles", w: [16, 24], d: [26, 36], floors: [1, 1], fh: [9, 10], masses: [["nave", 1]], civic: true, vaulted: true,
    roofs: [["gable", 8]], walls: [["buttressed", 5], ["plain", 2]], windows: [["lancet", 8], ["arched", 1]], doors: [["portal", 5], ["double", 1]],
    features: [["buttresses", 4], ["gargoyles", 3], ["tower_cap", 2], ["bell", 1], ["banner", 2], ["weathervane", 1], ["lantern_post", 2]], fcount: [3, 6], yards: [["graveyard", 2], ["paved", 3], ["garden", 1], ["none", 1]], min: 18
  },
  abbey: {
    about: "abbey: a church with a cloister court of low ranges, a tower and orchards or herb garden", w: [16, 24], d: [14, 22], floors: [1, 2], fh: [5, 6], masses: [["courtyard", 4], ["nave", 2], ["hall_towers", 1]], civic: true,
    features: [["bell", 2], ["buttresses", 1.5], ["weathervane", 1], ["chimney", 2], ["arch", 1.5], ["lantern_post", 2], ["banner", 1], ["pergola", 1]], fcount: [3, 6], yards: [["garden", 3], ["orchard", 3], ["court", 2], ["crops", 1]], min: 14
  },
  temple_small: {
    about: "small temple: columned hall on a stylobate with pediment, dome, pagoda tier or carved stone, per culture", w: [8, 12], d: [9, 14], floors: [1, 1], fh: [6, 7], masses: [["single", 3], ["nave", 1.5], ["centre_dome", 1.5], ["stepped", 1]], civic: true, vaulted: true,
    walls: [["arcade", 4], ["plain", 3], ["open", 1.5], ["rusticated", 1]], windows: [["arched", 3], ["tall", 2], ["lattice", 1]], doors: [["double", 3], ["portal", 2], ["arched", 2]],
    features: [["colonnade", 4], ["banner", 2], ["lantern_post", 3], ["arch", 1.5], ["torii", 0.6], ["pergola", 0.5], ["gargoyles", 0.5], ["cupola", 0.7]], fcount: [2, 5], yards: [["court", 3], ["garden", 3], ["paved", 2]], min: 8,
    byKit: {
      sakura_shrine: { masses: [["pagoda", 4], ["single", 2], ["ell", 1]], walls: [["plain", 3], ["open", 2], ["stucco", 1]], windows: [["lattice", 4]], features: [["torii", 3], ["lantern_post", 4], ["porch", 3], ["banner", 1]] },
      bamboo_grove: { masses: [["pagoda", 3], ["single", 2]], walls: [["open", 3], ["vertical", 2]], windows: [["lattice", 3]] },
      deep_dwarven: { masses: [["single", 3], ["stepped", 2]], walls: [["rusticated", 3], ["banded", 2]], windows: [["slit", 4]] }
    }
  },
  shrine: {
    about: "tiny roadside or garden shrine: a small hall or pavilion with a lantern, torii, banner or altar niche", w: [3, 6], d: [3, 6], floors: [1, 1], fh: [4, 5], masses: [["single", 4], ["round", 2], ["pagoda", 1]], civic: true,
    roofs: [["hip", 3], ["gable", 2], ["cone", 1.5], ["pagoda", 1], ["dome", 0.5]], walls: [["open", 3], ["plain", 2], ["rusticated", 1.5], ["stucco", 1]], windows: [["none", 3], ["lattice", 1], ["small", 1]], doors: [["arched", 2], ["single", 2], ["none", 1]],
    features: [["lantern_post", 3], ["torii", 1.5], ["banner", 1.5], ["flower_boxes", 1], ["arch", 1], ["pergola", 0.4]], fcount: [1, 3], yards: [["garden", 3], ["none", 3], ["court", 1.5]], min: 3
  },
  pagoda_house: {
    about: "multi-tier pagoda tower with flared curved eaves on every storey and a finial", w: [7, 11], d: [7, 11], floors: [3, 5], masses: [["pagoda", 1]], civic: true, roofs: [["pagoda", 1]],
    features: [["lantern_post", 3], ["banner", 1.5], ["torii", 1], ["flower_boxes", 0.5], ["tower_cap", 2], ["arch", 0.5]], fcount: [1, 3], yards: [["garden", 4], ["court", 2], ["none", 1]], min: 6
  },
  watchtower: {
    about: "slender watchtower, round or square, with a crenellated or conical top, banner and stairs", w: [4, 7], d: [4, 7], floors: [3, 6], fh: [4, 5], masses: [["tower", 1]], civic: true,
    features: [["banner", 2], ["tower_cap", 2], ["balcony", 1], ["stairs", 0.8], ["chain_lamp", 1.5], ["weathervane", 1], ["stilts", 0.3]], fcount: [1, 3], yards: [["none", 5], ["fenced", 1]], min: 4
  },
  tower_house: {
    about: "narrow fortified town tower house, 3-5 storeys, with a corner turret and a steep roof", w: [6, 9], d: [6, 9], floors: [3, 5], masses: [["single", 3], ["tower_side", 3], ["round", 1], ["stepped", 1]], civic: true,
    features: [["balcony", 1.5], ["chimney", 2], ["banner", 1.5], ["flower_boxes", 1], ["gargoyles", 0.7], ["weathervane", 1], ["lantern_post", 1], ["tower_cap", 0.8]], fcount: [1, 4], yards: [["none", 5], ["paved", 1]], min: 5
  },
  gatehouse_small: {
    about: "small gatehouse: portal arch between two towers with battlements, banners and chain lamps", w: [9, 13], d: [6, 8], floors: [2, 3], masses: [["gatehouse", 1]], civic: true, wide: true,
    features: [["banner", 3], ["chain_lamp", 3], ["arch", 1], ["gargoyles", 1], ["lantern_post", 1.5], ["hoist", 0.5]], fcount: [1, 4], yards: [["none", 4], ["paved", 2]], min: 8
  },
  barracks: {
    about: "long two-storey barracks with plain walls, banners, chimneys and a drill yard", w: [14, 20], d: [7, 9], floors: [2, 2], masses: [["single", 4], ["ell", 2], ["hall_towers", 1], ["twin", 1]], civic: true, wide: true,
    walls: [["plain", 4], ["banded", 2], ["rusticated", 1.5]], windows: [["small", 3], ["slit", 2], ["tall", 1]], features: [["banner", 3], ["chimney", 3], ["crates", 1.5], ["hay", 0.7], ["lantern_post", 2], ["chain_lamp", 1.5], ["weathervane", 0.6]],
    fcount: [2, 5], yards: [["paved", 4], ["fenced", 2], ["none", 1]], min: 10
  },
  warehouse: {
    about: "big gabled warehouse with a loading hoist, stacked crates, wide doors and few windows", w: [12, 18], d: [9, 13], floors: [2, 2], fh: [5, 5], masses: [["single", 4], ["twin", 2], ["lean_to", 2], ["ell", 1]], civic: false,
    walls: [["plain", 4], ["banded", 3], ["timber_frame", 1], ["vertical", 1]], windows: [["slit", 3], ["small", 2], ["grid", 1]], doors: [["double", 5], ["portal", 1]], roofs: [["gable", 7], ["gambrel", 1.5], ["hip", 0.8]],
    features: [["hoist", 4], ["crates", 4], ["cart", 2], ["sign", 1], ["chain_lamp", 1.5], ["chimney", 1], ["weathervane", 0.5]], fcount: [2, 5], yards: [["paved", 4], ["none", 3]], min: 8
  },
  boathouse: {
    about: "boathouse on stilts with a wide gable end, hoist, crates and a lantern", w: [6, 9], d: [10, 14], floors: [1, 1], fh: [5, 6], masses: [["single", 4], ["lean_to", 1.5]], vaulted: true,
    roofs: [["gable", 6], ["half_hip", 1.5], ["shed", 1]], walls: [["vertical", 4], ["log", 2], ["plain", 1.5]], windows: [["slit", 3], ["small", 2]], doors: [["double", 4], ["single", 1]],
    features: [["stilts", 3], ["hoist", 2], ["crates", 2], ["sign", 1], ["lantern_post", 1.5], ["chain_lamp", 1.5], ["stairs", 1]], fcount: [2, 4], yards: [["none", 5]], min: 7
  },
  lighthouse_hut: {
    about: "lighthouse: tall round white tower with a lantern room and cap, beside a small keeper's hut", w: [7, 11], d: [7, 10], floors: [5, 8], fh: [4, 5], masses: [["tower", 1]], civic: false,
    features: [["cupola", 3], ["balcony", 1.5], ["stairs", 1], ["weathervane", 1], ["chain_lamp", 1.5], ["banner", 0.5]], fcount: [1, 3], yards: [["none", 3], ["fenced", 1], ["garden", 1]], min: 5
  },
  fisher_hut: {
    about: "tiny fisher shack on stilts with a lean-to roof, crates, nets (cobweb) and a lantern", w: [4, 6], d: [4, 6], floors: [1, 1], masses: [["single", 4], ["lean_to", 2]], roofs: [["shed", 3], ["gable", 3], ["hip", 1]],
    walls: [["vertical", 4], ["log", 3], ["plain", 1]], windows: [["small", 2], ["none", 2], ["slit", 1]], features: [["stilts", 3], ["crates", 2.5], ["stairs", 1.5], ["hay", 0.6], ["lantern_post", 1.5], ["sign", 0.3]], fcount: [1, 3], yards: [["none", 5]], min: 3
  },
  hut: {
    about: "simple hut: one small room, round or square, with a hip, cone or shed roof", w: [3, 5], d: [3, 5], floors: [1, 1], masses: [["single", 4], ["round", 2], ["lean_to", 1]], roofs: [["hip", 3], ["cone", 2], ["shed", 2], ["gable", 2]],
    walls: [["log", 3], ["adobe", 2], ["plain", 2], ["vertical", 2], ["stucco", 1]], windows: [["small", 2], ["none", 2], ["slit", 1]], features: [["chimney", 1.5], ["crates", 1.5], ["hay", 1], ["well", 0.4], ["flower_boxes", 0.5]], fcount: [0, 2],
    yards: [["none", 4], ["garden", 1], ["fenced", 1]], min: 3
  },
  tent_pavilion: {
    about: "open festival pavilion with posts, a wide conical or hip canopy, banner and lanterns", w: [5, 9], d: [5, 9], floors: [1, 1], fh: [5, 6], masses: [["round", 3], ["single", 3]], civic: true, vaulted: true,
    roofs: [["cone", 4], ["hip", 3], ["pagoda", 1], ["dome", 0.5]], walls: [["open", 1]], windows: [["none", 1]], doors: [["none", 1]], features: [["banner", 3], ["lantern_post", 3], ["awning", 1.5], ["crates", 1], ["flower_boxes", 0.6], ["tower_cap", 0.5]], fcount: [1, 4],
    yards: [["market", 3], ["none", 3], ["paved", 1]], min: 4
  },
  workshop: {
    about: "craft workshop with a high roof, stack, tanks or hoist, crates and sign", w: [8, 11], d: [6, 9], floors: [1, 2], masses: [["single", 3], ["lean_to", 2.5], ["ell", 2], ["back_wing", 1.5]],
    features: [["stack", 2.5], ["chimney", 3], ["hoist", 1.5], ["crates", 2.5], ["sign", 1.5], ["tank", 1], ["awning", 1], ["chain_lamp", 1], ["cart", 1]], fcount: [2, 5], yards: [["paved", 3], ["none", 3], ["fenced", 1]], min: 6
  },
  alchemist_tower: {
    about: "crooked alchemist tower: round or square, 3-5 storeys, onion or cone roof, balcony, chimney and tanks", w: [5, 8], d: [5, 8], floors: [3, 5], masses: [["tower", 3], ["tower_side", 2], ["round", 2], ["single", 1], ["stepped", 1]], civic: true,
    features: [["balcony", 2], ["chimney", 2.5], ["weathervane", 1.5], ["tank", 1], ["flower_boxes", 1], ["chain_lamp", 1.5], ["gargoyles", 0.7], ["stack", 0.8], ["tower_cap", 1]], fcount: [2, 5], yards: [["garden", 3], ["fenced", 2], ["none", 2]], min: 5
  },
  observatory: {
    about: "observatory with a domed or onion-capped drum on a stone base, balcony and cupola", w: [7, 11], d: [7, 11], floors: [2, 4], masses: [["centre_dome", 3], ["tower", 2], ["round", 2], ["tower_center", 1]], civic: true,
    features: [["balcony", 2], ["cupola", 2], ["banner", 1], ["lantern_post", 1.5], ["weathervane", 1], ["stairs", 0.8], ["chain_lamp", 1]], fcount: [1, 4], yards: [["garden", 2], ["none", 3], ["court", 1.5]], min: 6
  },
  bathhouse: {
    about: "bathhouse: low wide hall with a domed or hipped roof, tall steam stack and a garden court", w: [10, 14], d: [8, 12], floors: [1, 1], fh: [5, 6], masses: [["single", 3], ["centre_dome", 2], ["ell", 2], ["courtyard", 1], ["back_wing", 1.5]], civic: true,
    features: [["stack", 2], ["chimney", 2], ["colonnade", 1.5], ["lantern_post", 2], ["pergola", 1], ["banner", 1], ["flower_boxes", 1], ["arch", 0.7]], fcount: [2, 4], yards: [["garden", 3], ["court", 3], ["paved", 1]], min: 8
  },
  theatre_small: {
    about: "small theatre: tall rectangular hall with a semicircular apse stage, banners and a pillared porch", w: [12, 16], d: [11, 16], floors: [2, 2], fh: [6, 6], masses: [["apse", 4], ["single", 1], ["tee", 1.5]], civic: true, vaulted: true,
    features: [["banner", 3], ["colonnade", 2], ["arch", 1.5], ["lantern_post", 2.5], ["cupola", 0.8], ["chain_lamp", 1]], fcount: [2, 5], yards: [["paved", 4], ["court", 2]], min: 10
  },
  mine_entrance: {
    about: "mine entrance: a timbered or stone portal in a hillside with a lantern row, cart, crates and a hoist", w: [6, 9], d: [5, 8], floors: [1, 1], fh: [5, 6], masses: [["single", 3], ["lean_to", 2], ["stepped", 1]], vaulted: true,
    roofs: [["shed", 3], ["flat", 3], ["gable", 2]], walls: [["rusticated", 5], ["log", 2], ["plain", 1]], windows: [["none", 4], ["slit", 1]], doors: [["portal", 4], ["double", 2], ["arched", 2]],
    features: [["hoist", 3], ["cart", 3], ["crates", 2.5], ["chain_lamp", 3], ["lantern_post", 2], ["arch", 1.5], ["stairs", 1]], fcount: [2, 5], yards: [["none", 6], ["paved", 1]], min: 5
  },
  ruin: {
    about: "weathered ruin of another building: missing wall chunks, collapsed roof, moss, vines and leaf litter", w: [6, 14], d: [6, 14], floors: [1, 3], masses: [["single", 1]],
    features: [["flower_boxes", 0.3]], fcount: [0, 2], yards: [["none", 1]], min: 4
  }
};

export const BUILDING_ROLES: readonly string[] = Object.keys(ROLE_DEFS);

/** One line per role for LLM prompts and docs. */
export function describeRoles(): string[] {
  return BUILDING_ROLES.map(r => `${r}: ${ROLE_DEFS[r]!.about}`);
}

/** Plain roles a ruin can be made from. */
export const RUIN_BASES = ["house", "cottage", "chapel", "church", "tower_house", "watchtower", "villa", "temple_small", "barn", "longhouse", "townhouse", "manor", "abbey", "windmill", "guildhall", "gatehouse_small"];

const ALIASES: Record<string, string> = {
  cabin: "cottage", home: "house", dwelling: "house", mill: "windmill", farm: "farmhouse", tower: "watchtower", castle: "manor", keep: "tower_house", gate: "gatehouse_small",
  gatehouse: "gatehouse_small", temple: "temple_small", pagoda: "pagoda_house", market: "market_hall", hall: "guildhall", shed: "hut", tent: "tent_pavilion", pavilion: "tent_pavilion",
  lighthouse: "lighthouse_hut", boat_house: "boathouse", fisher: "fisher_hut", fisherman: "fisher_hut", mine: "mine_entrance", theater: "theatre_small", theatre: "theatre_small",
  bath: "bathhouse", baths: "bathhouse", alchemist: "alchemist_tower", wizard_tower: "alchemist_tower", apothecary: "alchemist_tower", forge: "smithy", blacksmith: "smithy",
  store: "shop", stall: "shop", pub: "tavern", hostel: "inn", cathedral_nave: "cathedral", monastery: "abbey", convent: "abbey", hospital: "guildhall", court: "townhall", palace: "manor",
  mansion: "manor", terrace: "rowhouse", row: "rowhouse", workhouse: "workshop", factory: "workshop", stables: "stable", silo: "granary", storehouse: "warehouse", depot: "warehouse",
  academy: "school", university: "library", archive: "library", ruins: "ruin", tomb: "shrine", altar: "shrine", chapel_small: "chapel", lodge: "longhouse", hall_house: "longhouse"
};

/** The role definition for any role string; unknown names fall back to an ordinary house. */
export function roleOf(role: string): { name: string; def: RoleDef } {
  const key = role.toLowerCase().replace(/[^a-z0-9_]+/g, "_");
  const name = ROLE_DEFS[key] ? key : ALIASES[key] ?? "house";
  return { name, def: ROLE_DEFS[name]! };
}
