import test from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { MACRO_REGION_CELLS, MacroMap, type Exclusion, type MacroRegionData } from "./macro.js";
import { renderMacroPng, type MacroViewOptions } from "./macro-view.js";

interface Cell { gen: number; ground: number; wet: number; depth: number; rough: number; tree: number; built: number; biome: string; claim: number }
type RGB = [number, number, number];

const PLAINS: Cell = { gen: 1, ground: 70, wet: 0, depth: 0, rough: 1, tree: 5, built: 0, biome: "minecraft:plains", claim: 0 };

function regionOf(rx: number, rz: number, cellAt: (cx: number, cz: number) => Partial<Cell>): MacroRegionData {
  const palette: string[] = [], a = { gen: [] as number[], ground: [] as number[], wet: [] as number[], depth: [] as number[], rough: [] as number[], tree: [] as number[], built: [] as number[], biome: [] as number[], claim: [] as number[] };
  for (let k = 0; k < MACRO_REGION_CELLS * MACRO_REGION_CELLS; k++) {
    const c = { ...PLAINS, ...cellAt(rx * MACRO_REGION_CELLS + (k % MACRO_REGION_CELLS), rz * MACRO_REGION_CELLS + Math.floor(k / MACRO_REGION_CELLS)) };
    let b = palette.indexOf(c.biome);
    if (b < 0) b = palette.push(c.biome) - 1;
    a.gen.push(c.gen); a.ground.push(c.ground); a.wet.push(c.wet); a.depth.push(c.depth); a.rough.push(c.rough); a.tree.push(c.tree); a.built.push(c.built); a.biome.push(b); a.claim.push(c.claim);
  }
  return { rx, rz, stamp: 1, palette, ...a };
}

/** Ocean in the west, plains with a town block, ungenerated chunks in the north and a desert in the east. */
function world(cx: number, cz: number): Partial<Cell> {
  if (cx < 4) return { ground: 50, wet: 100, depth: 30, tree: 0, biome: "minecraft:ocean" };
  if (cx >= 12 && cx <= 13 && cz <= 3) return { gen: 0 };
  if (cx >= 16) return { ground: 80, tree: 0, biome: "minecraft:desert" };
  if (cx >= 8 && cx <= 11 && cz >= 8 && cz <= 11) return { built: 80, tree: 2 };
  return {};
}

// Regions (0,0), (1,0) and (0,1): the south-east quarter of the picture lies outside the survey.
const MAP = new MacroMap();
for (const [rx, rz] of [[0, 0], [1, 0], [0, 1]] as const) MAP.addRegion(regionOf(rx, rz, world));

/** The whole 1024 x 1024 block square of those regions at four blocks per pixel: pixel (x, y) shows the block (4x + 2, 4y + 2). */
const VIEW: MacroViewOptions = { centre: [512, 512], halfSize: 512, pixels: 256 };
const EXCLUSION: Exclusion = { minX: 160, minZ: 200, maxX: 220, maxZ: 260, reason: "Bestandsstadt" };

interface Image { width: number; height: number; rgb: Uint8Array; at(x: number, y: number): RGB }

/** Decodes the 8-bit RGB PNGs of the verifier's encoder (filters None, Sub and Up). */
function decodePng(png: Uint8Array): Image {
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength), idat: Uint8Array[] = [];
  let width = 0, height = 0, off = 8, first = true, ended = false;
  while (off < png.length) {
    const len = view.getUint32(off), type = String.fromCharCode(...png.subarray(off + 4, off + 8)), data = png.subarray(off + 8, off + 8 + len);
    if (first) {
      assert.equal(type, "IHDR");
      assert.equal(len, 13);
      width = view.getUint32(off + 8); height = view.getUint32(off + 12);
      assert.deepEqual([...data.subarray(8, 13)], [8, 2, 0, 0, 0]); // 8 bit, RGB, deflate, adaptive filtering, no interlace
      first = false;
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") ended = true;
    off += 12 + len;
  }
  assert.ok(ended && off === png.length, "IEND must close the file");
  const raw = inflateSync(Buffer.concat(idat)), stride = width * 3, rgb = new Uint8Array(stride * height);
  assert.equal(raw.length, (stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    assert.ok(filter <= 2, `unexpected PNG filter ${filter}`);
    for (let i = 0; i < stride; i++) {
      const v = raw[y * (stride + 1) + 1 + i]!, left = i >= 3 ? rgb[y * stride + i - 3]! : 0, up = y > 0 ? rgb[(y - 1) * stride + i]! : 0;
      rgb[y * stride + i] = (v + (filter === 1 ? left : filter === 2 ? up : 0)) & 0xff;
    }
  }
  return { width, height, rgb, at: (x, y) => [rgb[(y * width + x) * 3]!, rgb[(y * width + x) * 3 + 1]!, rgb[(y * width + x) * 3 + 2]!] };
}

const render = (extra: Partial<MacroViewOptions> = {}, map = MAP) => decodePng(renderMacroPng(map, { ...VIEW, ...extra }));
const isYellow = ([r, g, b]: RGB) => r > 220 && g > 170 && b < 90;
const isRed = ([r, g, b]: RGB) => r - g > 100 && r - b > 100;
const isWhite = ([r, g, b]: RGB) => r > 235 && g > 235 && b > 235;
const isInk = ([r, g, b]: RGB) => r < 40 && g < 40 && b < 40;
const luminance = ([r, g, b]: RGB) => r + g + b;

/** Number and centroid of the pixels matching `pred` inside the pixel rectangle. */
function count(img: Image, pred: (c: RGB) => boolean, x0 = 0, y0 = 0, x1 = img.width - 1, y1 = img.height - 1) {
  let n = 0, sx = 0, sy = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (pred(img.at(x, y))) { n++; sx += x; sy += y; }
  return { n, x: sx / n, y: sy / n };
}

test("renderMacroPng writes a valid RGB PNG of the requested size", () => {
  const png = renderMacroPng(MAP, VIEW), img = decodePng(png);
  assert.deepEqual([img.width, img.height], [256, 256]);
  assert.deepEqual(renderMacroPng(MAP, VIEW), png, "rendering is deterministic");
  const small = decodePng(renderMacroPng(MAP, { ...VIEW, pixels: 10 }));
  assert.deepEqual([small.width, small.height], [64, 64], "tiny pictures are enlarged to 64 pixels");
  const dflt = decodePng(renderMacroPng(MAP, { centre: [512, 512], halfSize: 512 }));
  assert.deepEqual([dflt.width, dflt.height], [768, 768]);

  const empty = render({}, new MacroMap());
  assert.ok(empty.rgb.every(v => v === 0), "an empty survey is all black");
  assert.ok(count(render({ exclusions: [EXCLUSION] }, new MacroMap()), isRed).n > 0, "exclusions show up even on unexplored ground");
});

test("cells are coloured by what they hold: water, biome family, built, unexplored", () => {
  const img = render();
  const [or, og, ob] = img.at(10, 100);
  assert.ok(ob > or + 60 && ob > og + 40, "ocean should be blue");
  const [pr, pg, pb] = img.at(60, 20);
  assert.ok(pg > pr + 30 && pg > pb + 60, "plains should be green");
  const [dr, dg, db] = img.at(200, 20);
  assert.ok(dr > dg && dg > db + 40, "desert should be sandy");
  const [tr, tg, tb] = img.at(80, 80);
  assert.ok(Math.abs(tr - tg) < 15 && Math.abs(tg - tb) < 15 && tr > 120, "the town should be grey");
  assert.deepEqual(img.at(200, 200), [0, 0, 0], "region (1,1) is missing");
  assert.deepEqual(img.at(100, 10), [0, 0, 0], "chunks that were not generated stay black");
  assert.deepEqual(img.at(250, 5), [dr, dg, db], "flat ground has one colour");
});

test("water gets darker with depth and slopes are shaded from the north-west", () => {
  const view = { centre: [256, 256] as [number, number], halfSize: 256, pixels: 128 };
  const single = (cellAt: (cx: number, cz: number) => Partial<Cell>) => { const m = new MacroMap(); m.addRegion(regionOf(0, 0, cellAt)); return render(view, m); };

  const sea = single(cx => ({ wet: 100, ground: 40, depth: cx < 8 ? 2 : 40, tree: 0, biome: "minecraft:ocean" })), shallow = sea.at(20, 64), deep = sea.at(100, 64);
  assert.ok(shallow[0] > deep[0] && shallow[1] > deep[1] && shallow[2] > deep[2], "shallow water is lighter");
  assert.ok(deep[2] > deep[0] + 40, "and still blue");

  // ground rising to the south-east faces the light, ground falling to the south-east turns away from it
  const tilt = (k: number) => luminance(single((cx, cz) => ({ ground: 100 + k * (cx + cz), tree: 0 })).at(64, 64));
  assert.ok(tilt(2) > tilt(0) && tilt(0) > tilt(-2), `${tilt(2)} > ${tilt(0)} > ${tilt(-2)}`);
});

test("exclusions are drawn red-hatched and nothing else is red", () => {
  const img = render({ exclusions: [EXCLUSION] });
  const inside = count(img, isRed, 40, 50, 55, 65);
  assert.ok(inside.n > 40 && inside.n < 200, `${inside.n} red pixels inside the exclusion`);
  assert.equal(count(img, isRed).n, inside.n, "red must stay inside the rectangle");
  assert.equal(count(render(), isRed).n, 0);
  assert.ok(count(img, c => !isRed(c), 42, 52, 53, 63).n > 20, "hatching leaves gaps so the ground stays visible");
});

test("markers are numbered yellow dots, north is up and east is right", () => {
  const at = (x: number, z: number, label: number) => render({ markers: [{ x, z, label }] });
  const window = (label: number) => at(300, 100, label);
  const one = window(7), dot = count(one, isYellow, 55, 5, 95, 45);
  assert.ok(dot.n > 40 && dot.n < 400, `${dot.n} yellow pixels`);
  assert.equal(count(one, isYellow).n, dot.n, "only one dot expected");
  assert.ok(count(one, isInk, 55, 5, 95, 45).n >= 12, "outline and digit are drawn in dark ink");
  assert.ok(Math.abs(dot.x - 75) < 2 && Math.abs(dot.y - 25) < 2, `dot centre ${dot.x},${dot.y}`);

  const south = count(at(300, 400, 7), isYellow), east = count(at(500, 100, 7), isYellow);
  assert.ok(Math.abs(south.x - 75) < 2 && Math.abs(south.y - 100) < 2, `larger z is down: ${south.x},${south.y}`);
  assert.ok(Math.abs(east.x - 125) < 2 && Math.abs(east.y - 25) < 2, `larger x is right: ${east.x},${east.y}`);

  assert.ok(count(window(12), isYellow).n > count(window(1), isYellow).n, "two digits need a bigger dot");
  const glyphs = new Set<string>();
  for (let d = 0; d < 10; d++) {
    const img = window(d);
    let bits = "";
    for (let y = 15; y <= 35; y++) for (let x = 65; x <= 85; x++) bits += isInk(img.at(x, y)) ? "1" : "0";
    glyphs.add(bits);
  }
  assert.equal(glyphs.size, 10, "every digit looks different");
});

test("a marker radius draws a ring; markers outside the picture or without a position are ignored", () => {
  assert.equal(count(render({ markers: [{ x: 300, z: 100, label: 3 }] }), isWhite).n, 0);
  assert.ok(count(render({ markers: [{ x: 300, z: 100, label: 3, radius: 120 }] }), isWhite).n > 60);
  const plain = renderMacroPng(MAP, VIEW);
  const ignored = [{ x: 5000, z: 5000, label: 1, radius: 50 }, { x: 300, z: 100, label: Number.NaN }, { x: Number.NaN, z: 1, label: 2 }];
  assert.deepEqual(renderMacroPng(MAP, { ...VIEW, markers: ignored }), plain);
});

test("renderMacroPng refuses nonsense views", () => {
  assert.throws(() => renderMacroPng(MAP, { ...VIEW, halfSize: 0 }), RangeError);
  assert.throws(() => renderMacroPng(MAP, { ...VIEW, halfSize: Number.POSITIVE_INFINITY }), RangeError);
  assert.throws(() => renderMacroPng(MAP, { ...VIEW, centre: [Number.NaN, 0] }), RangeError);
  assert.throws(() => renderMacroPng(MAP, { ...VIEW, halfSize: 1e9 }), RangeError);
});
