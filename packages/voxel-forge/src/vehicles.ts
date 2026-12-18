import { catenary, VoxelBuilder } from "./geometry.js";
import type { SeedParameters } from "./seeds.js";

type Palette = Required<NonNullable<SeedParameters["palette"]>>;
const timber = "minecraft:spruce_planks", sail = "minecraft:white_wool", stripe = "minecraft:red_wool";
const frame = "minecraft:polished_andesite", shell = "minecraft:smooth_quartz", lamp = "minecraft:sea_lantern";

export function buildCraft(b: VoxelBuilder, input: SeedParameters, w: number, d: number, h: number, p: Palette) {
  const { kind } = input;
  const r = Math.floor(w/2), bow = -Math.floor(d/2), stern = bow+d-1;
  if (kind === "boat" || kind === "ship") {
    const water = input.waterlineY ?? 0, ship = kind === "ship";
    const masts = input.masts ?? (ship ? 2 : 1);
    if (!Number.isInteger(water) || !Number.isInteger(masts) || masts < 1 || masts > 4 ||
        d < masts * 4 + (ship ? 7 : 1) || ship && (r < 3 || h < 9)) throw new RangeError("Invalid hull or rigging dimensions");
    const draft = ship ? Math.ceil(r*.6) : 1, deck = water+1;
    for (let z = bow; z <= stern; z++) {
      const t = (z-bow)/(d-1);
      const breadth = Math.pow(Math.max(0,Math.sin(Math.PI*t)),.63) * (.83+.28*t);
      const beam = Math.min(r,Math.round(r*breadth)), keel = water - Math.max(1,Math.round(draft*breadth));
      // Solid ballast below the waterline displaces water even with no neighbour physics.
      for (let y = keel; y <= deck; y++) {
        const width = Math.round(beam*Math.sqrt(1-((deck-y)/(deck-keel))**2));
        b.line([-width,y,z],[width,y,z],y === keel ? "minecraft:dark_oak_planks" : timber);
      }
      for (const x of [-beam,beam]) {
        b.set([x,deck+1,z],p.roof);
        if (t < .12 || t > .9) b.set([x,deck+2,z],timber);
      }
    }
    if (ship) {
      const back = stern-3, front = back-Math.max(3,Math.floor(d*.14)), half = Math.max(1,Math.floor(r*.45));
      b.shell([-half,deck+1,front],[half,deck+3,back],p.wall);
      for (const x of [-half,half]) b.line([x,deck+2,front+1],[x,deck+2,back-1],p.glass);
      b.carve([0,deck+1,front]).carve([0,deck+2,front]);
      b.box([-half-1,deck+4,front-1],[half+1,deck+4,back+1],p.roof);
      b.set([0,deck+5,back],p.light);
    }
    for (let i = 0; i < masts; i++) {
      const z = bow + Math.round(d*(.17+.56*(i+.5)/masts));
      const top = deck + Math.round(h*(i === 0 ? 1 : .83));
      b.line([0,deck,z],[0,top,z],p.detail);
      const spread = Math.max(1,r-1);
      for (const side of [-1,1]) {
        b.line([0,top-1,z],[side*spread,deck+1,z],"minecraft:chain[axis=y]");
      }
      const foot = deck + (ship ? 4 : 2);
      for (let y = foot; y < top; y++) {
        const f = (y-foot)/Math.max(1,top-foot-1);
        const half = Math.max(1,Math.round(spread*(1-.27*f)));
        const swell = Math.round(Math.sin(Math.PI*f)*Math.min(2,d/16));
        if (y === top-1 || y === foot) b.line([-spread,y,z],[spread,y,z],"minecraft:spruce_log[axis=x]");
        for (let x = -half; x <= half; x++) {
          const billow = Math.round(swell*(1-(x/half)**2));
          b.set([x,y,z-1-billow],y === foot+1 ? stripe : sail);
          if (billow) b.set([x,y,z-billow],sail);
        }
      }
      b.line([0,top,z],[0,top,z+2],stripe);
    }
    return;
  }
  if (kind === "balloon") {
    const neck = Math.max(2,Math.floor(r*.4));
    const profile = Array.from({ length: h+1 }, (_, k) => {
      const t = k/h;
      return k === 0 ? neck : Math.round(r*Math.sqrt(Math.max(0,1-((t-.57)/.57)**2))*(1-t**9));
    });
    b.revolve([0,6,0],profile,(y,a) => y < 2 ? p.roof : (Math.floor(a*6/Math.PI)+Math.floor(y/7))%2 ? stripe : sail);
    b.box([-1,0,-1],[1,0,1],timber);
    for (const x of [-1,1]) for (const z of [-1,1]) {
      b.set([x,1,z],p.wall).line([x,2,z],[x,5,z],"minecraft:chain[axis=y]");
      b.line([x,5,z],[x*neck,6,0],p.roof);
    }
    for (const [x,z] of [[0,-1],[0,1],[-1,0],[1,0]]) b.set([x,1,z],"minecraft:spruce_slab[type=bottom]");
    b.line([-1,5,0],[1,5,0],p.detail).set([0,5,0],"minecraft:shroomlight");
    return;
  }
  const plane = kind === "aircraft", airship = kind === "airship";
  const ry = plane ? Math.max(1,Math.floor(h*.22)) : Math.max(2,Math.floor(h*.39));
  const rx = plane ? Math.max(1,Math.floor(w*.09)) : Math.max(2,Math.floor(r*.7));
  const y = ry + (airship ? 6 : 0);
  const sections = Array.from({ length: d }, (_, k) => {
    const t = k/(d-1);
    const radius = Math.pow(Math.max(0,Math.sin(Math.PI*t)),plane || airship ? .55 : .34);
    return { y, rx: Math.max(1,Math.round(rx*radius)), ry: Math.max(1,Math.round(ry*radius)) };
  });
  b.loft(bow,sections,airship ? sail : shell);
  if (airship) {
    for (let k = 4; k < d-3; k += 6) {
      const s = sections[k];
      for (let x = -s.rx; x <= s.rx; x++) {
        const rim = Math.floor(s.ry*Math.sqrt(1-(x/s.rx)**2));
        b.set([x,y+rim,k+bow],stripe).set([x,y-rim,k+bow],stripe);
      }
    }
    const cabin = Math.max(2,Math.floor(d/6));
    b.shell([-2,0,-cabin],[2,3,cabin],timber);
    for (const x of [-2,2]) {
      b.line([x,2,-cabin+1],[x,2,cabin-1],p.glass);
      for (const z of [-cabin+1,cabin-1]) b.line([x,3,z],[x,y,z],"minecraft:chain[axis=y]");
      b.spline(catenary([x,5,-cabin],[x,5,cabin],1,cabin*2),"minecraft:chain[axis=z]");
    }
    b.line([0,3,0],[0,y,0],p.detail);
  } else {
    const front = bow+Math.max(2,Math.floor(d*.23));
    const canopy = Math.min(2,Math.max(1,rx-1));
    b.ellipsoid([0,y+sections[front-bow].ry,front],[canopy,1,Math.max(1,Math.floor(d/9))],p.glass,false);
    if (!plane) {
      const half = Math.max(1,Math.floor(rx*.5));
      const top = Math.max(1,ry-1);
      for (let z = stern-Math.floor(d*.33); z <= stern; z++) {
        b.line([-half-1,y-1,z],[half+1,y-1,z],frame);
        b.line([-half-1,y+top,z],[half+1,y+top,z],shell);
        for (const x of [-half-1,half+1]) b.line([x,y-1,z],[x,y+top,z],z%4 ? frame : lamp);
        for (let x = -half; x <= half; x++) for (let j = 0; j < top; j++) b.carve([x,y+j,z]);
      }
      for (let k = 3; k < d*.6; k += 3) for (const s of [-1,1]) {
        b.line([s*sections[k].rx,y,bow+k],[s*(sections[k].rx+1),y+1,bow+k],k%2 ? frame : lamp);
      }
    }
  }
  for (const side of [-1,1]) {
    const wingSpan = airship ? Math.min(r,rx+2) : r;
    for (let k = 1; k <= wingSpan; k++) {
      const sweep = Math.round(k/wingSpan*d*.17);
      const chord = Math.max(1,Math.floor((1-k/wingSpan*.68)*d*.22));
      if (!airship) {
        const z = sweep-Math.round(d*.13);
        b.line([k*side,y,z],[k*side,y,z+chord],k === wingSpan ? stripe : shell);
      }
      if (k <= wingSpan*.55) b.line([k*side,y,stern-3],[k*side,y,stern-1],plane ? shell : stripe);
    }
    const engine = side*Math.max(2,Math.floor(wingSpan*.72)), end = airship ? 5 : plane ? 3 : stern-1;
    const level = airship ? y-ry+1 : y;
    const inner = !plane && !airship ? side*(Math.floor(rx*.5)+1) : 0;
    b.line([inner,level,end-2],[engine,level,end-2],frame);
    b.box([engine-1,level-1,end-4],[engine+1,level+1,end],frame);
    b.set([engine,level,end],lamp).set([engine,level,end+1],"minecraft:tinted_glass");
  }
  for (let j = 0; j <= Math.max(2,Math.floor(h*.5)); j++) {
    b.line([0,y+j,stern-3+Math.min(j,2)],[0,y+j,stern-1],j%3 ? shell : stripe);
  }
}
