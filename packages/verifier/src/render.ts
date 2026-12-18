import { deflateSync } from "node:zlib";

/**
 * Deterministic isometric voxel renderer for design review. Pure function of its input:
 * block list in, PNG bytes out. No I/O, no dependencies beyond node:zlib.
 */
export type RenderView = "ne" | "sw" | "nw" | "se";
export interface RenderBlock { position: readonly [number, number, number]; state: string }
export interface RenderOptions { views?: RenderView[]; maxSize?: number }

type RGB = readonly [number, number, number];
interface Look { rgb: RGB; alpha: number; glow: boolean }
/** Box in cell-local view coordinates: x0, y0, z0, x1, y1, z1 within [0, 1]. */
type Box = readonly [number, number, number, number, number, number];

const MAX_BLOCKS = 200_000;
const MAX_DIMENSION = 4096;
const MARGIN = 12;
const FULL: Box = [0, 0, 0, 1, 1, 1];

const DYES: Record<string, RGB> = {
  white: [234, 236, 237], orange: [241, 118, 20], magenta: [190, 69, 180], light_blue: [58, 175, 217],
  yellow: [249, 198, 40], lime: [112, 185, 26], pink: [238, 141, 172], gray: [63, 68, 72],
  light_gray: [142, 142, 135], cyan: [21, 138, 145], purple: [122, 42, 173], blue: [53, 57, 157],
  brown: [114, 72, 41], green: [85, 110, 28], red: [161, 39, 35], black: [21, 21, 26]
};
const TERRACOTTA: Record<string, RGB> = {
  white: [210, 178, 161], orange: [162, 84, 38], magenta: [150, 88, 109], light_blue: [113, 109, 138],
  yellow: [186, 133, 35], lime: [104, 118, 53], pink: [162, 78, 79], gray: [58, 42, 36],
  light_gray: [135, 107, 98], cyan: [87, 91, 91], purple: [118, 70, 86], blue: [74, 60, 91],
  brown: [77, 51, 36], green: [76, 83, 42], red: [143, 61, 47], black: [37, 23, 16]
};
const DYE_NAMES = Object.keys(DYES).sort((a, b) => b.length - a.length);
/** Planks, bark, leaves per wood species. */
const WOODS: Record<string, [RGB, RGB, RGB]> = {
  pale_oak: [[228, 218, 214], [87, 80, 76], [160, 165, 150]],
  dark_oak: [[66, 43, 20], [60, 46, 26], [40, 100, 30]],
  oak: [[162, 130, 78], [109, 85, 50], [60, 120, 40]],
  spruce: [[115, 85, 49], [58, 37, 16], [50, 90, 55]],
  birch: [[192, 175, 121], [216, 215, 210], [100, 140, 60]],
  jungle: [[160, 115, 80], [85, 67, 25], [50, 130, 30]],
  acacia: [[168, 90, 50], [103, 96, 86], [80, 120, 30]],
  mangrove: [[117, 54, 48], [84, 66, 36], [70, 120, 40]],
  cherry: [[226, 178, 172], [54, 33, 44], [240, 170, 200]],
  bamboo: [[194, 173, 80], [120, 140, 50], [110, 150, 50]],
  crimson: [[101, 48, 70], [92, 25, 29], [130, 30, 30]],
  warped: [[43, 104, 99], [58, 58, 77], [22, 120, 120]]
};
const WOOD_NAMES = Object.keys(WOODS);
/** Exact names first, then ordered keyword rules (first match wins). */
const EXACT: Record<string, RGB> = {
  stone: [125, 125, 125], cobblestone: [115, 115, 115], smooth_stone: [160, 160, 160], andesite: [136, 136, 137],
  diorite: [188, 188, 188], granite: [149, 103, 86], calcite: [223, 224, 220], tuff: [108, 109, 102],
  deepslate: [80, 80, 82], bricks: [150, 97, 83], terracotta: [152, 94, 67], dirt: [134, 96, 67],
  grass_block: [95, 159, 53], dirt_path: [148, 122, 65], gravel: [131, 127, 126], sand: [219, 207, 163],
  red_sand: [190, 103, 33], coarse_dirt: [119, 85, 59], podzol: [91, 63, 24], mud: [60, 57, 61],
  rooted_dirt: [144, 103, 76], moss_block: [89, 109, 45], moss_carpet: [89, 109, 45], clay: [160, 166, 179],
  snow: [249, 254, 254], snow_block: [249, 254, 254], powder_snow: [248, 253, 253], hay_block: [166, 136, 38],
  bookshelf: [117, 94, 59], chiseled_bookshelf: [117, 94, 59], crafting_table: [120, 73, 42],
  barrel: [135, 100, 58], composter: [112, 80, 40], obsidian: [15, 10, 24], crying_obsidian: [32, 10, 60],
  iron_bars: [110, 110, 110], chain: [60, 64, 74], anvil: [70, 70, 70], cauldron: [70, 70, 72],
  gold_block: [246, 208, 61], iron_block: [220, 220, 220], bell: [250, 210, 80], lectern: [150, 115, 70],
  smoker: [90, 85, 80], furnace: [110, 110, 110], blast_furnace: [100, 100, 105], loom: [140, 115, 90],
  grindstone: [140, 140, 140], stonecutter: [120, 120, 120], cartography_table: [100, 75, 55],
  fletching_table: [190, 170, 120], smithing_table: [60, 60, 70], brewing_stand: [120, 110, 90],
  flower_pot: [124, 68, 53], decorated_pot: [140, 80, 60], scaffolding: [190, 160, 90], ladder: [125, 95, 55],
  basalt: [80, 81, 86], polished_basalt: [99, 99, 101], smooth_basalt: [72, 72, 78], blackstone: [42, 36, 41],
  quartz_block: [235, 229, 222], end_stone: [219, 222, 158], prismarine: [99, 156, 151],
  dark_prismarine: [51, 91, 75], netherrack: [97, 38, 38], soul_sand: [81, 62, 50], amethyst_block: [134, 98, 191],
  water: [63, 118, 228], ice: [145, 183, 253], packed_ice: [141, 180, 250], blue_ice: [116, 167, 253],
  lily_pad: [32, 128, 48], sugar_cane: [148, 192, 101], cactus: [85, 127, 43], pumpkin: [198, 118, 24],
  carved_pumpkin: [198, 118, 24], jack_o_lantern: [230, 160, 40], melon: [111, 145, 30],
  campfire: [130, 90, 50], soul_campfire: [80, 150, 160], target: [226, 170, 157], note_block: [88, 58, 40],
  jukebox: [93, 64, 47], tnt: [180, 60, 40], sponge: [195, 192, 74], dried_kelp_block: [50, 58, 38],
  copper_block: [192, 107, 79], mossy_cobblestone: [100, 120, 90], mud_bricks: [137, 103, 79],
  packed_mud: [142, 106, 79], glass: [200, 225, 235], glass_pane: [200, 225, 235], tinted_glass: [44, 38, 46]
};
const RULES: [RegExp, RGB][] = [
  [/oxidized/, [82, 162, 132]], [/weathered/, [108, 153, 110]], [/exposed/, [161, 125, 103]], [/copper/, [192, 107, 79]],
  [/deepslate_tile/, [54, 54, 55]], [/deepslate_brick/, [70, 70, 72]], [/polished_deepslate/, [72, 72, 73]],
  [/chiseled_deepslate/, [54, 54, 55]], [/cobbled_deepslate/, [77, 77, 80]], [/deepslate/, [80, 80, 82]],
  [/tuff_brick/, [98, 100, 92]], [/polished_tuff|chiseled_tuff/, [97, 104, 99]], [/tuff/, [108, 109, 102]],
  [/mossy_stone_brick|mossy_cobble/, [100, 118, 90]], [/cracked_stone_brick/, [118, 117, 118]],
  [/chiseled_stone_brick/, [120, 120, 120]], [/stone_brick/, [122, 121, 122]], [/smooth_stone/, [160, 160, 160]],
  [/cobblestone/, [115, 115, 115]], [/polished_andesite/, [132, 135, 134]], [/andesite/, [136, 136, 137]],
  [/polished_diorite|diorite/, [190, 190, 190]], [/polished_granite|granite/, [152, 105, 88]],
  [/polished_blackstone_brick/, [48, 42, 50]], [/blackstone/, [45, 40, 47]],
  [/mud_brick/, [137, 103, 79]], [/red_nether_brick/, [70, 7, 9]], [/nether_brick/, [44, 21, 26]],
  [/brick/, [150, 97, 83]], [/cut_red_sandstone|smooth_red_sandstone|red_sandstone/, [186, 99, 29]],
  [/sandstone/, [216, 203, 155]], [/quartz/, [235, 229, 222]], [/purpur/, [169, 125, 169]],
  [/dark_prismarine/, [51, 91, 75]], [/prismarine/, [99, 156, 151]], [/end_stone/, [219, 222, 158]],
  [/resin/, [217, 99, 25]], [/calcite/, [223, 224, 220]], [/amethyst/, [134, 98, 191]],
  [/stone/, [125, 125, 125]], [/terracotta/, [152, 94, 67]], [/glazed/, [152, 94, 67]],
  [/iron/, [200, 200, 200]], [/gold/, [246, 208, 61]], [/hay/, [166, 136, 38]],
  [/vine|moss/, [70, 110, 40]], [/fern|grass|bush|sapling|kelp|seagrass|dripleaf|sprouts|roots/, [90, 140, 50]],
  [/mushroom/, [150, 70, 60]], [/rail/, [120, 110, 100]], [/button|pressure_plate/, [150, 130, 100]]
];
const FLOWERS: [RegExp, RGB][] = [
  [/poppy|red_tulip|rose/, [200, 30, 30]], [/dandelion|sunflower/, [240, 220, 40]], [/cornflower/, [70, 90, 220]],
  [/blue_orchid/, [40, 160, 230]], [/allium/, [180, 100, 220]], [/azure_bluet|oxeye_daisy|lily_of_the_valley|white_tulip/, [238, 238, 238]],
  [/orange_tulip|torchflower/, [240, 130, 40]], [/pink_tulip|peony|pink_petals|wildflowers/, [240, 160, 200]],
  [/lilac/, [200, 150, 210]], [/wither_rose/, [40, 40, 30]], [/spore_blossom|azalea/, [200, 120, 190]],
  [/berry/, [60, 100, 50]], [/flower/, [230, 200, 80]]
];
const GLOW: [RegExp, RGB][] = [
  [/soul_lantern|soul_torch/, [120, 220, 230]], [/sea_lantern/, [200, 230, 225]], [/lantern/, [255, 200, 90]],
  [/torch/, [255, 210, 100]], [/glowstone/, [250, 215, 120]], [/shroomlight/, [240, 150, 75]],
  [/froglight/, [245, 235, 190]], [/redstone_lamp/, [230, 160, 90]], [/end_rod/, [240, 235, 225]],
  [/candle/, [240, 220, 170]], [/campfire/, [255, 160, 60]]
];

const shade = (rgb: RGB, f: number): RGB => [rgb[0] * f, rgb[1] * f, rgb[2] * f];

function lookFor(name: string): Look | undefined {
  if (/^(air|cave_air|void_air|light|barrier|structure_void)$/.test(name)) return undefined;
  const glassy = /glass/.test(name) && name !== "tinted_glass";
  const alpha = glassy ? (/pane/.test(name) ? 0.55 : 0.45) : /^water$|ice$/.test(name) ? 0.6 : 1;
  for (const [pattern, rgb] of GLOW) if (pattern.test(name)) {
    if (/candle/.test(name)) break;
    return { rgb, alpha: 1, glow: true };
  }
  const dye = DYE_NAMES.find(d => name.startsWith(d + "_"));
  if (dye) {
    if (/terracotta/.test(name) && !/glazed/.test(name)) return { rgb: TERRACOTTA[dye], alpha, glow: false };
    if (/wool|carpet|concrete|glass|banner|candle|bed|shulker|glazed|dye/.test(name)) {
      return { rgb: glassy ? DYES[dye].map(c => c * 0.8 + 40) as unknown as RGB : DYES[dye], alpha, glow: false };
    }
  }
  const exact = EXACT[name];
  if (exact) return { rgb: exact, alpha, glow: false };
  if (glassy) return { rgb: [200, 225, 235], alpha, glow: false };
  if (/potted_/.test(name)) return lookFor(name.slice(name.indexOf("potted_") + 7)) ?? { rgb: EXACT.flower_pot, alpha: 1, glow: false };
  for (const [pattern, rgb] of FLOWERS) if (pattern.test(name)) return { rgb, alpha: 1, glow: false };
  const wood = WOOD_NAMES.find(w => name.includes(w));
  if (wood) {
    const [planks, bark, leaves] = WOODS[wood];
    if (/leaves/.test(name)) return { rgb: leaves, alpha: 1, glow: false };
    if (/(log|wood|stem|hyphae|bamboo_block)$/.test(name) && !/stripped/.test(name)) return { rgb: bark, alpha: 1, glow: false };
    return { rgb: planks, alpha: 1, glow: false };
  }
  for (const [pattern, rgb] of RULES) if (pattern.test(name)) return { rgb, alpha: 1, glow: false };
  if (/leaves/.test(name)) return { rgb: [60, 120, 40], alpha: 1, glow: false };
  if (/log|wood|plank|door|fence|sign/.test(name)) return { rgb: WOODS.oak[0], alpha: 1, glow: false };
  if (/candle/.test(name)) return { rgb: [240, 220, 170], alpha: 1, glow: true };
  return { rgb: [176, 160, 140], alpha: 1, glow: false };
}

const lookCache = new Map<string, Look | undefined>();
const blockName = (state: string) => state.replace(/^minecraft:/, "").replace(/\[.*$/, "").trim().toLowerCase();

/** Base colour of a block state (undefined for air-like blocks). Exposed for diagnostics and tests. */
export function blockColor(state: string): { rgb: [number, number, number]; alpha: number } | undefined {
  const look = cachedLook(blockName(state));
  return look && { rgb: [...look.rgb].map(Math.round) as [number, number, number], alpha: look.alpha };
}
function cachedLook(name: string): Look | undefined {
  if (!lookCache.has(name)) {
    if (lookCache.size > 4096) lookCache.clear();
    lookCache.set(name, lookFor(name));
  }
  return lookCache.get(name);
}

function properties(state: string): Record<string, string> {
  const result: Record<string, string> = {};
  const match = /\[(.*)\]$/.exec(state);
  if (match) for (const pair of match[1].split(",")) {
    const [key, value] = pair.split("=");
    if (key && value) result[key.trim()] = value.trim();
  }
  return result;
}

/** World (x, z) → view (x, z) so that the camera always sits at view +x/+z. */
const ROTATIONS: Record<RenderView, (x: number, z: number) => [number, number]> = {
  se: (x, z) => [x, z],
  sw: (x, z) => [z, -x],
  ne: (x, z) => [-z, x],
  nw: (x, z) => [-x, -z]
};
const FACINGS: Record<string, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

/** Sub-box on the side of a cell given by a view direction, `depth` thick, spanning y0..y1. */
function side(dir: [number, number], depth: number, y0: number, y1: number, inset = 0): Box {
  const [dx, dz] = dir;
  const lo = inset, hi = 1 - inset;
  if (dx > 0) return [1 - depth, y0, lo, 1, y1, hi];
  if (dx < 0) return [0, y0, lo, depth, y1, hi];
  if (dz > 0) return [lo, y0, 1 - depth, hi, y1, 1];
  return [lo, y0, 0, hi, y1, depth];
}
const centre = (half: number, y0: number, y1: number): Box => [0.5 - half, y0, 0.5 - half, 0.5 + half, y1, 0.5 + half];
/** Arm from the centre post towards a view direction. */
function arm(dir: [number, number], half: number, y0: number, y1: number): Box {
  const [dx, dz] = dir;
  if (dx > 0) return [0.5, y0, 0.5 - half, 1, y1, 0.5 + half];
  if (dx < 0) return [0, y0, 0.5 - half, 0.5, y1, 0.5 + half];
  if (dz > 0) return [0.5 - half, y0, 0.5, 0.5 + half, y1, 1];
  return [0.5 - half, y0, 0, 0.5 + half, y1, 0.5];
}

const VIEW_DIRS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Reduced geometry for thin blocks so detail survives small block sizes. */
function shapeOf(name: string, props: Record<string, string>, rotate: (x: number, z: number) => [number, number],
  connected: (dir: [number, number]) => boolean): Box[] {
  const facing = (): [number, number] => {
    const world = FACINGS[props.facing ?? "north"] ?? FACINGS.north;
    const [x, z] = rotate(world[0], world[1]);
    return [Math.sign(Math.round(x)), Math.sign(Math.round(z))];
  };
  const opposite = (): [number, number] => { const [x, z] = facing(); return [-x, -z]; };
  if (/_slab$/.test(name)) {
    if (props.type === "double") return [FULL];
    return [props.type === "top" ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1]];
  }
  if (/_stairs$/.test(name)) {
    const top = props.half === "top";
    return [top ? [0, 0.5, 0, 1, 1, 1] : [0, 0, 0, 1, 0.5, 1], side(facing(), 0.5, top ? 0 : 0.5, top ? 0.5 : 1)];
  }
  if (/_carpet$|^moss_carpet$|pressure_plate|rail$|pink_petals|wildflowers|leaf_litter/.test(name)) return [[0, 0, 0, 1, 0.0625, 1]];
  if (name === "snow") {
    const layers = Math.min(8, Math.max(1, Number(props.layers ?? 1) || 1));
    return [[0, 0, 0, 1, layers / 8, 1]];
  }
  if (/trapdoor$/.test(name)) {
    if (props.open === "true") return [side(opposite(), 0.1875, 0, 1)];
    return [props.half === "top" ? [0, 0.8125, 0, 1, 1, 1] : [0, 0, 0, 1, 0.1875, 1]];
  }
  if (/_door$/.test(name)) return [side(opposite(), 0.1875, 0, 1)];
  if (/^ladder$|wall_banner$|wall_sign$|wall_hanging_sign$|^vine$|glow_lichen/.test(name)) return [side(opposite(), 0.1, 0.05, 0.95, 0.05)];
  if (/pane$|^iron_bars$/.test(name)) {
    const arms = VIEW_DIRS.filter(connected);
    const boxes: Box[] = [centre(0.0625, 0, 1)];
    for (const dir of arms.length ? arms : [[1, 0], [-1, 0]] as [number, number][]) boxes.push(arm(dir, 0.0625, 0, 1));
    return boxes;
  }
  if (/_fence$/.test(name)) {
    const boxes: Box[] = [centre(0.125, 0, 1)];
    for (const dir of VIEW_DIRS.filter(connected)) boxes.push(arm(dir, 0.0625, 0.375, 0.9375));
    return boxes;
  }
  if (/_wall$/.test(name)) {
    const boxes: Box[] = [centre(0.25, 0, 1)];
    for (const dir of VIEW_DIRS.filter(connected)) boxes.push(arm(dir, 0.1875, 0, 0.8125));
    return boxes;
  }
  if (/fence_gate$/.test(name)) {
    const [dx] = facing();
    return [dx !== 0 ? [0.4375, 0.3125, 0, 0.5625, 1, 1] : [0, 0.3125, 0.4375, 1, 1, 0.5625]];
  }
  if (/lantern$/.test(name)) {
    return props.hanging === "true"
      ? [centre(0.19, 0.06, 0.56), centre(0.04, 0.56, 1)]
      : [centre(0.19, 0, 0.5)];
  }
  if (/^chain$|end_rod$|lightning_rod$/.test(name)) return [centre(0.0625, 0, 1)];
  if (/wall_torch$/.test(name)) return [side(opposite(), 0.2, 0.2, 0.8, 0.4)];
  if (/torch$/.test(name)) return [centre(0.0625, 0, 0.625)];
  if (/candle$/.test(name)) return [centre(0.0625, 0, 0.4)];
  if (/^flower_pot$|^potted_/.test(name)) return [centre(0.19, 0, 0.375), ...(name === "flower_pot" ? [] : [centre(0.12, 0.375, 0.8)])];
  if (/banner$/.test(name)) return [centre(0.05, 0, 1), [0.1, 0.25, 0.45, 0.9, 1, 0.55]];
  if (/_sign$|hanging_sign$/.test(name)) return [[0, 0.3, 0.45, 1, 0.9, 0.55]];
  if (/button$/.test(name)) return [centre(0.1, 0, 0.12)];
  if (/campfire$/.test(name)) return [[0, 0, 0, 1, 0.44, 1]];
  if (/^bell$/.test(name)) return [centre(0.25, 0.25, 0.8)];
  if (/^lily_pad$/.test(name)) return [[0, 0, 0, 1, 0.03, 1]];
  if (/sapling|^short_grass$|^grass$|^fern$|bush$|sprouts|roots$|^dead_bush$|seagrass|sugar_cane|kelp/.test(name)) return [centre(0.3, 0, 0.8)];
  if (/^tall_grass$|^large_fern$|sunflower|lilac|rose_bush|peony/.test(name)) return [centre(0.32, 0, 1)];
  if (FLOWERS.some(([pattern]) => pattern.test(name)) || /mushroom$|tulip|orchid|bluet|daisy|torchflower/.test(name)) {
    return [centre(0.18, 0.2, 0.65), centre(0.04, 0, 0.2)];
  }
  return [FULL];
}

/** Thin shapes do not hide their neighbours' faces. */
const isOpaqueFull = (look: Look, shapes: Box[]) => look.alpha === 1 && shapes.length === 1 && shapes[0] === FULL;

let crcTable: Int32Array | undefined;
function crc32(bytes: Uint8Array, start: number, end: number): number {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let crc = -1;
  for (let i = start; i < end; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

/** Minimal PNG encoder: 8-bit RGB, per-row adaptive filter (None/Sub/Up), zlib via node:zlib. */
export function encodePng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      rgb.length !== width * height * 3) throw new Error("Invalid image");
  const stride = width * 3;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride, out = y * (stride + 1);
    let sumSub = 0, sumUp = 0, sumNone = 0;
    for (let i = 0; i < stride; i++) {
      const v = rgb[row + i];
      const sub = (v - (i >= 3 ? rgb[row + i - 3] : 0)) & 0xff;
      const up = (v - (y > 0 ? rgb[row + i - stride] : 0)) & 0xff;
      sumNone += v < 128 ? v : 256 - v;
      sumSub += sub < 128 ? sub : 256 - sub;
      sumUp += up < 128 ? up : 256 - up;
    }
    const filter = sumUp <= sumSub && sumUp <= sumNone ? 2 : sumSub <= sumNone ? 1 : 0;
    raw[out] = filter;
    for (let i = 0; i < stride; i++) {
      const v = rgb[row + i];
      raw[out + 1 + i] = filter === 0 ? v : filter === 1 ? v - (i >= 3 ? rgb[row + i - 3] : 0) : v - (y > 0 ? rgb[row + i - stride] : 0);
    }
  }
  const idat = deflateSync(raw, { level: 9 });
  const chunks: [string, Uint8Array][] = [["IHDR", new Uint8Array(13)], ["IDAT", idat], ["IEND", new Uint8Array(0)]];
  const ihdr = new DataView(chunks[0][1].buffer);
  ihdr.setUint32(0, width);
  ihdr.setUint32(4, height);
  chunks[0][1].set([8, 2, 0, 0, 0], 8);
  const png = new Uint8Array(8 + chunks.reduce((sum, [, data]) => sum + 12 + data.length, 0));
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(png.buffer);
  let offset = 8;
  for (const [type, data] of chunks) {
    view.setUint32(offset, data.length);
    for (let i = 0; i < 4; i++) png[offset + 4 + i] = type.charCodeAt(i);
    png.set(data, offset + 8);
    view.setUint32(offset + 8 + data.length, crc32(png, offset + 4, offset + 8 + data.length));
    offset += 12 + data.length;
  }
  return png;
}

interface Prepared { x: number; y: number; z: number; look: Look; boxes: Box[]; noise: number }
interface Prism { key: number; cell: Prepared; box: Box }

function hashNoise(x: number, y: number, z: number): number {
  let h = Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791);
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return 0.95 + ((h ^ (h >>> 15)) & 0xff) / 255 * 0.1;
}

const pack = (x: number, y: number, z: number) => ((x + 32768) * 65536 + (z + 32768)) * 4096 + (y + 2048);

/**
 * Renders the given blocks as isometric views placed side by side (default: front-left "sw"
 * and back-right "ne") into a PNG. Deterministic for identical input.
 */
export function renderIso(blocks: readonly RenderBlock[], options: RenderOptions = {}): Uint8Array {
  const views = options.views ?? ["sw", "ne"];
  const maxSize = options.maxSize ?? 768;
  if (!Array.isArray(blocks) || blocks.length > MAX_BLOCKS || !Array.isArray(views) || views.length < 1 || views.length > 4 ||
      views.some(v => !(v in ROTATIONS)) || !Number.isSafeInteger(maxSize) || maxSize < 64 || maxSize > MAX_DIMENSION) {
    throw new Error("Invalid render request");
  }
  const solid: { x: number; y: number; z: number; state: string; name: string; look: Look }[] = [];
  for (const block of blocks) {
    const p = block?.position;
    if (!Array.isArray(p) || p.length !== 3 || typeof block.state !== "string" || block.state.length > 512 ||
        !Number.isSafeInteger(p[0]) || !Number.isSafeInteger(p[1]) || !Number.isSafeInteger(p[2]) ||
        Math.abs(p[0]) > 30_000 || Math.abs(p[2]) > 30_000 || Math.abs(p[1]) > 2000) throw new Error("Invalid render block");
    const name = blockName(block.state);
    const look = cachedLook(name);
    if (look) solid.push({ x: p[0], y: p[1], z: p[2], state: block.state, name, look });
  }
  if (!solid.length) {
    const width = Math.min(maxSize, 256), height = Math.min(maxSize, 128);
    return encodePng(width, height, background(width, height));
  }
  const occupied = new Set<number>();
  for (const b of solid) occupied.add(pack(b.x, b.y, b.z));
  let minY = Infinity, maxY = -Infinity;
  for (const b of solid) { minY = Math.min(minY, b.y); maxY = Math.max(maxY, b.y); }

  const scenes = views.map(view => {
    const rotate = ROTATIONS[view];
    const cells: Prepared[] = [];
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const b of solid) {
      const [rx, rz] = rotate(b.x + 0.5, b.z + 0.5);
      const x = Math.round(rx - 0.5), z = Math.round(rz - 0.5);
      const props = properties(b.state);
      const boxes = shapeOf(b.name, props, rotate, ([dx, dz]) => {
        // dir is in view space; map back to world for the neighbour lookup.
        const inverse = rotateBack(view, dx, dz);
        return occupied.has(pack(b.x + inverse[0], b.y, b.z + inverse[1]));
      });
      cells.push({ x, y: b.y, z, look: b.look, boxes, noise: hashNoise(b.x, b.y, b.z) });
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    return { cells, minX, minZ, w: maxX - minX + 1, d: maxZ - minZ + 1 };
  });
  const h = maxY - minY + 1;
  const span = scenes.reduce((sum, s) => sum + s.w + s.d, 0);
  const tallest = Math.max(...scenes.map(s => (s.w + s.d) / 2 + h));
  const fit = Math.min((maxSize - MARGIN * (views.length + 1)) / span, (maxSize - 2 * MARGIN) / tallest);
  const size = Math.max(3, Math.min(32, Math.floor(fit)));
  const width = Math.ceil(span * size + MARGIN * (views.length + 1));
  const height = Math.ceil(tallest * size + 2 * MARGIN);
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) throw new Error("Render too large");
  const image = background(width, height);
  let left = MARGIN;
  for (const scene of scenes) {
    drawScene(image, width, height, scene, minY, h, size, left);
    left += (scene.w + scene.d) * size + MARGIN;
  }
  return encodePng(width, height, image);
}

function rotateBack(view: RenderView, dx: number, dz: number): [number, number] {
  // Inverse of ROTATIONS for unit directions.
  switch (view) {
    case "se": return [dx, dz];
    case "sw": return [-dz, dx];
    case "ne": return [dz, -dx];
    case "nw": return [-dx, -dz];
  }
}

function background(width: number, height: number): Uint8Array {
  const image = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const t = height > 1 ? y / (height - 1) : 0;
    const r = Math.round(148 + 60 * t), g = Math.round(188 + 40 * t), b = Math.round(234 + 14 * t);
    for (let x = 0, i = y * width * 3; x < width; x++, i += 3) { image[i] = r; image[i + 1] = g; image[i + 2] = b; }
  }
  return image;
}

function drawScene(image: Uint8Array, width: number, height: number,
  scene: { cells: Prepared[]; minX: number; minZ: number; w: number; d: number }, minY: number, h: number, size: number, left: number) {
  const { cells, minX, minZ, d } = scene;
  const ox = left + d * size;
  // Centre each view vertically within the shared canvas height.
  const used = ((scene.w + scene.d) / 2 + h) * size;
  const oy = (height - used) / 2 + h * size;
  const solid = new Set<number>();
  for (const c of cells) if (isOpaqueFull(c.look, c.boxes)) solid.add(pack(c.x, c.y, c.z));
  const prisms: Prism[] = [];
  for (const c of cells) {
    const covered = solid.has(pack(c.x + 1, c.y, c.z)) && solid.has(pack(c.x, c.y + 1, c.z)) && solid.has(pack(c.x, c.y, c.z + 1));
    if (covered) continue;
    const sum = (c.x - minX) + (c.y - minY) + (c.z - minZ);
    for (const box of c.boxes) prisms.push({ key: sum * 4 + (box[0] + box[3] + box[1] + box[4] + box[2] + box[5]) / 2, cell: c, box });
  }
  prisms.sort((a, b) => a.key - b.key);
  const edges = size >= 5;
  for (const { cell, box } of prisms) {
    const x = cell.x - minX, y = cell.y - minY, z = cell.z - minZ;
    const [x0, y0, z0, x1, y1, z1] = [x + box[0], y + box[1], z + box[2], x + box[3], y + box[4], z + box[5]];
    const { look, noise } = cell;
    const px = (X: number, Z: number) => ox + (X - Z) * size;
    const py = (X: number, Y: number, Z: number) => oy + (X + Z) * size / 2 - Y * size;
    const lit = (f: number) => shade(look.rgb, (look.glow ? 0.92 + f * 0.08 : f) * noise);
    // Top face.
    if (!(box[4] === 1 && solid.has(pack(cell.x, cell.y + 1, cell.z)))) {
      fillFace(image, width, height, px(x0, z0), py(x0, y1, z0), (x1 - x0) * size, (x1 - x0) * size / 2,
        -(z1 - z0) * size, (z1 - z0) * size / 2, lit(1), look.alpha, edges);
    }
    // +z face (screen left).
    if (!(box[5] === 1 && solid.has(pack(cell.x, cell.y, cell.z + 1)))) {
      fillFace(image, width, height, px(x0, z1), py(x0, y0, z1), (x1 - x0) * size, (x1 - x0) * size / 2,
        0, -(y1 - y0) * size, lit(0.8), look.alpha, edges);
    }
    // +x face (screen right).
    if (!(box[3] === 1 && solid.has(pack(cell.x + 1, cell.y, cell.z)))) {
      fillFace(image, width, height, px(x1, z0), py(x1, y0, z0), -(z1 - z0) * size, (z1 - z0) * size / 2,
        0, -(y1 - y0) * size, lit(0.63), look.alpha, edges);
    }
  }
}

/** Fills the parallelogram origin + u·A + v·B (u, v ∈ [0, 1)) with optional block-edge darkening. */
function fillFace(image: Uint8Array, width: number, height: number, ox: number, oy: number,
  ax: number, ay: number, bx: number, by: number, rgb: RGB, alpha: number, edges: boolean) {
  const det = ax * by - ay * bx;
  if (Math.abs(det) < 1e-6) return;
  const xs = [ox, ox + ax, ox + bx, ox + ax + bx], ys = [oy, oy + ay, oy + by, oy + ay + by];
  const left = Math.max(0, Math.floor(Math.min(...xs))), right = Math.min(width - 1, Math.ceil(Math.max(...xs)));
  const top = Math.max(0, Math.floor(Math.min(...ys))), bottom = Math.min(height - 1, Math.ceil(Math.max(...ys)));
  const lenA = Math.hypot(ax, ay), lenB = Math.hypot(bx, by);
  const edgeU = edges && lenA >= 4 ? 0.75 / lenA : -1, edgeV = edges && lenB >= 4 ? 0.75 / lenB : -1;
  const r = rgb[0], g = rgb[1], b = rgb[2];
  for (let py = top; py <= bottom; py++) {
    const dy = py + 0.5 - oy;
    for (let px = left; px <= right; px++) {
      const dx = px + 0.5 - ox;
      const u = (dx * by - dy * bx) / det, v = (ax * dy - ay * dx) / det;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
      const edge = u < edgeU || u > 1 - edgeU || v < edgeV || v > 1 - edgeV ? 0.86 : 1;
      const i = (py * width + px) * 3;
      if (alpha >= 1) {
        image[i] = Math.min(255, r * edge); image[i + 1] = Math.min(255, g * edge); image[i + 2] = Math.min(255, b * edge);
      } else {
        image[i] = Math.min(255, image[i] * (1 - alpha) + r * edge * alpha);
        image[i + 1] = Math.min(255, image[i + 1] * (1 - alpha) + g * edge * alpha);
        image[i + 2] = Math.min(255, image[i + 2] * (1 - alpha) + b * edge * alpha);
      }
    }
  }
}
