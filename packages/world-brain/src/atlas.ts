import { createHash } from "node:crypto";
import { AtlasDocumentSchema, MAX_ATLAS_MARKERS, type AtlasDocument, type AtlasMarker, type AtlasSet } from "@festas/shared";
import { convexHull, simplifyRing, stackSize, MAX_HULL } from "./footprint.js";
import type { ConstructFootprint } from "./archive.js";
import type { ChronicleEntry, LoreRegion } from "./world-state.js";

export interface AtlasInput {
  world: string;
  settlement: string;
  constructs: ConstructFootprint[];
  regions: LoreRegion[];
  chronicle: ChronicleEntry[];
}

const KINDS: Record<string, { label: string; color: string; route?: boolean }> = {
  house: { label: "Wohnhaus", color: "#c98f4b" }, design: { label: "Entwurf", color: "#c98f4b" },
  shop: { label: "Werkstatt", color: "#b9773a" }, church: { label: "Kirche", color: "#9a8cc9" },
  cathedral: { label: "Kathedrale", color: "#9a8cc9" }, castle: { label: "Burg", color: "#8e8e9e" },
  garden: { label: "Garten", color: "#4f9d4f" }, park: { label: "Park", color: "#4f9d4f" },
  plaza: { label: "Platz", color: "#b0b0b0" }, street: { label: "Straße", color: "#9a9a9a", route: true },
  road: { label: "Straße", color: "#9a9a9a", route: true }, main: { label: "Hauptstraße", color: "#9a9a9a", route: true },
  bridge: { label: "Brücke", color: "#c9b458", route: true }, tunnel: { label: "Tunnel", color: "#6e5a4a", route: true },
  mine: { label: "Bergwerk", color: "#6e5a4a", route: true }, cavern: { label: "Kaverne", color: "#6e5a4a" },
  farm: { label: "Hof", color: "#d6c64b" }, forest: { label: "Wald", color: "#2f7a3f" }, tree: { label: "Baum", color: "#2f7a3f" },
  boat: { label: "Boot", color: "#3f7fbf" }, ship: { label: "Schiff", color: "#3f7fbf" },
  balloon: { label: "Ballon", color: "#7bc8e8" }, airship: { label: "Luftschiff", color: "#7bc8e8" },
  aircraft: { label: "Flugzeug", color: "#7bc8e8" }, spaceship: { label: "Raumschiff", color: "#7bc8e8" },
  mountain: { label: "Berg", color: "#8a8a6a" }, grader: { label: "Terrasse", color: "#8a8a6a" },
  riverbank: { label: "Ufer", color: "#5f9ea0" }, ruin: { label: "Ruine", color: "#808080" },
  schematic: { label: "Importierter Bau", color: "#d9a066" },
  giga: { label: "Großprojekt", color: "#e3a21a" }, fernweg: { label: "Fernweg", color: "#c9a45a", route: true }
};

const EVENTS: Partial<Record<ChronicleEntry["event"], string>> = {
  survey: "Erkundung", goal: "Entscheidung", build: "Bau", critique: "Kritik", renewal: "Erneuerung", lore: "Legende"
};

const PALETTE = ["#d9534f", "#5bc0de", "#f0ad4e", "#5cb85c", "#9b59b6", "#e67e9a", "#3498db", "#16a085"];
const STATUS: Record<string, string> = { active: "Bestand", partial: "Im Bau oder beschädigt", ruin: "Ruine" };

/** Everything that reaches the map is a conservative plain-text subset; the Paper side escapes it once more. */
export function plain(text: string, limit: number, fallback = "Unbenannt"): string {
  const cleaned = text.normalize("NFC").replace(/[^\p{L}\p{N} .,:;!?'()_+/-]/gu, " ").replace(/\s+/g, " ").trim();
  return (cleaned || fallback).slice(0, limit).trim() || fallback;
}

const body = (text: string, limit: number) => text.normalize("NFC").replace(/[\p{C}<>]/gu, " ").replace(/\s+/g, " ").trim().slice(0, limit);
const slug = (prefix: string, id: string) => `${prefix}-${createHash("sha1").update(id).digest("hex").slice(0, 14)}`;
const day = (time: number) => new Date(time).toISOString().slice(0, 10);
const pick = (id: string) => PALETTE[createHash("sha1").update(id).digest()[0]! % PALETTE.length]!;
const style = (kind: string) => KINDS[kind] ?? { label: plain(kind, 24, "Bauwerk"), color: pick(kind) };

function quality(score: number) {
  return score < 4 ? "#d9534f" : score < 6 ? "#f0ad4e" : score < 8 ? "#e0d050" : "#5cb85c";
}

const centre = (item: ConstructFootprint) => [(item.footprint.x0+item.footprint.x1+1)/2, (item.footprint.z0+item.footprint.z1+1)/2] as const;

function detail(title: string, rows: Array<[string, string]>, text?: string) {
  const cleaned = text ? body(text, 1_200) : "";
  const key = (text: string) => text.normalize("NFC").replace(/[^\p{L}\p{N} .:/-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 32) || "Info";
  return { title: plain(title, 80), rows: rows.slice(0, 12).map(([k, v]) => [key(k), body(v, 200) || "-"] as [string, string]),
    ...(cleaned ? { body: cleaned } : {}) };
}

function outline(item: ConstructFootprint) {
  const { hull, x0, x1, z0, z1 } = item.footprint;
  return (hull.length >= 3 ? hull : [[x0, z0], [x1+1, z0], [x1+1, z1+1], [x0, z1+1]]).map(([x, z]) => [Math.round(x), Math.round(z)] as [number, number]);
}

const titled = (name: string) => name.replace(/_/g, " ").replace(/\b\p{L}/gu, letter => letter.toUpperCase());

/** "412 Oak Planks (6 St. + 28)": what a builder carries, in stacks and left-overs. */
export function shoppingList(materials: Array<[string, number]>) {
  return materials.map(([name, count]) => {
    const size = stackSize(name), stacks = Math.floor(count/size), rest = count%size;
    return `${count} ${titled(name)}${stacks ? ` (${stacks} St.${rest ? ` + ${rest}` : ""})` : ""}`;
  }).join(", ");
}

function constructs(input: AtlasInput) {
  const markers: AtlasMarker[] = [];
  for (const item of input.constructs) {
    const { footprint: f } = item, look = style(item.kind);
    const label = plain(item.title ?? `${look.label} ${item.id.slice(0, 6)}`, 80);
    const rows: Array<[string, string]> = [
      ["Art", look.label], ["Status", STATUS[item.disposition] ?? item.disposition],
      ["Bewertung", `${item.score.toFixed(1)} von 10`], ["Gebaut", day(item.builtAt)],
      ["Blöcke", String(f.blocks)], ...(f.materials.length ? [["Baustoffe", shoppingList(f.materials)] as [string, string]] : []),
      ["Höhe", `${f.y0} bis ${f.y1}`], ["Verfahren", item.version]
    ];
    const ruin = item.disposition === "ruin";
    const color = ruin ? "#808080" : item.disposition === "partial" ? "#d9534f" : look.color;
    if (look.route && f.centre.length >= 2) {
      markers.push({ type: "line", id: slug("c", item.id), label, points: f.centre.map(([x, y, z]) => [x, y+1, z] as [number, number, number]),
        color, width: item.kind === "bridge" ? 5 : 4, detail: detail(label, rows, item.story) });
    } else {
      markers.push({ type: "area", id: slug("c", item.id), label, points: outline(item), minY: f.y0, maxY: f.y1+1, color,
        opacity: item.disposition === "active" ? 0.35 : 0.22, extrude: true, detail: detail(label, rows, item.story) });
    }
  }
  return markers.slice(0, 500);
}

function heat(input: AtlasInput) {
  return input.constructs.slice(0, 400).map<AtlasMarker>(item => ({
    type: "area", id: slug("q", item.id), label: plain(`${style(item.kind).label} ${item.score.toFixed(1)}`, 80),
    points: outline(item), minY: item.footprint.y1+1, maxY: item.footprint.y1+1, color: quality(item.score),
    opacity: 0.6, extrude: false,
    detail: detail(`${style(item.kind).label} ${item.id.slice(0, 6)}`, [["Bewertung", `${item.score.toFixed(1)} von 10`], ["Gebaut", day(item.builtAt)]])
  }));
}

function territories(input: AtlasInput) {
  const markers: AtlasMarker[] = [], routes: AtlasMarker[] = [];
  const homes = new Map<string, { x: number; y: number; z: number }>();
  for (const region of input.regions) {
    const owned = input.constructs.filter(c => c.regionId === region.id);
    if (!owned.length) continue;
    const ring = simplifyRing(convexHull(owned.flatMap(c => outline(c).map(([x, z]) => [x, z] as const))), MAX_HULL);
    if (ring.length < 3) continue;
    const x = Math.round(owned.reduce((n, c) => n+centre(c)[0], 0)/owned.length);
    const z = Math.round(owned.reduce((n, c) => n+centre(c)[1], 0)/owned.length);
    const y = Math.max(...owned.map(c => c.footprint.y1))+3;
    homes.set(region.id, { x, y, z });
    const color = pick(region.id), civ = region.civilization;
    const rows: Array<[string, string]> = [["Kultur", region.culture], ["Epoche", region.era], ["Bauten", String(owned.length)]];
    if (civ) rows.push(["Exportgut", civ.export], ["Stil", civ.style], ["Diplomatie", civ.diplomacy === "alliance" ? "Bündnis" : "Rivalität"]);
    const text = [region.aesthetic, civ?.story, civ?.treaty, civ?.factions.map(f => `${f.name}: ${f.motive}`).join(" | ")]
      .filter(Boolean).join(" ");
    const hullPoints = ring.map(([a, b]) => [Math.round(a), Math.round(b)] as [number, number]);
    markers.push({ type: "area", id: slug("r", region.id), label: plain(region.name, 80), points: hullPoints, minY: y-3, maxY: y-3,
      color, opacity: 0.15, extrude: false, detail: detail(region.name, rows, text) });
    markers.push({ type: "poi", id: slug("p", region.id), label: plain(region.name, 80), position: [x, y, z], icon: "civilization",
      detail: detail(region.name, rows, text) });
  }
  const seen = new Set<string>();
  for (const region of input.regions) {
    for (const relation of region.relations) {
      const a = homes.get(region.id), b = homes.get(relation.regionId);
      const key = [region.id, relation.regionId].sort().join("|") + relation.kind;
      if (!a || !b || seen.has(key)) continue;
      seen.add(key);
      const kinds = { trade: ["Handelsroute", "#f0c040", 4], alliance: ["Bündnis", "#5cb85c", 3], rivalry: ["Rivalität", "#d9534f", 3],
        history: ["Geschichte", "#9b9b9b", 2] } as const;
      const [name, color, width] = kinds[relation.kind];
      const other = input.regions.find(r => r.id === relation.regionId)?.name ?? "";
      routes.push({ type: "line", id: slug("t", key), label: plain(`${name} ${region.name} und ${other}`, 80),
        points: [[a.x, a.y, a.z], [Math.round((a.x+b.x)/2), Math.round((a.y+b.y)/2)+6, Math.round((a.z+b.z)/2)], [b.x, b.y, b.z]],
        color, width, detail: detail(name, [["Von", region.name], ["Nach", other]], relation.note) });
    }
  }
  return { areas: markers, routes: routes.slice(0, 100) };
}

function chronicle(input: AtlasInput) {
  const markers: AtlasMarker[] = [];
  if (input.constructs.length) {
    const sorted = [...input.constructs].sort((a, b) => a.id < b.id ? -1 : 1);
    const x = Math.round(sorted.reduce((n, c) => n+centre(c)[0], 0)/sorted.length);
    const z = Math.round(sorted.reduce((n, c) => n+centre(c)[1], 0)/sorted.length);
    const y = Math.max(...sorted.map(c => c.footprint.y1))+8;
    const entries = input.chronicle.filter(e => EVENTS[e.event]).slice(-10).reverse();
    markers.push({ type: "poi", id: "chronik", label: plain(`Chronik von ${input.settlement}`, 80), position: [x, y, z], icon: "chronicle",
      detail: detail(`Chronik von ${input.settlement}`, [["Bauten", String(sorted.length)] as [string, string],
        ...entries.map(e => [`${day(e.at)} ${EVENTS[e.event]}`, e.summary] as [string, string])]) });
  }
  for (const item of input.constructs.filter(c => c.disposition === "ruin").slice(0, 100)) {
    const [x, z] = centre(item);
    markers.push({ type: "poi", id: slug("x", item.id), label: plain(`Ruine ${item.id.slice(0, 6)}`, 80),
      position: [Math.round(x), item.footprint.y1+2, Math.round(z)], icon: "ruin",
      detail: detail("Ruine", [["Gebaut", day(item.builtAt)], ["Blöcke", String(item.footprint.blocks)]]) });
  }
  return markers;
}

/** A pure, deterministic projection of the world memory into marker sets. The revision ignores wall-clock time. */
export function buildAtlas(input: AtlasInput): AtlasDocument {
  const ordered = { ...input, constructs: [...input.constructs].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) };
  const { areas, routes } = territories(ordered);
  const sets: AtlasSet[] = [
    { id: "regions", label: "Zivilisationen", defaultHidden: false, sorting: 10, markers: areas },
    { id: "constructs", label: "Bauten des Architekten", defaultHidden: false, sorting: 20, markers: constructs(ordered) },
    { id: "routes", label: "Handel und Diplomatie", defaultHidden: false, sorting: 30, markers: routes },
    { id: "chronicle", label: "Chronik und Ruinen", defaultHidden: false, sorting: 40, markers: chronicle(ordered) },
    { id: "quality", label: "Kritik der Bauten", defaultHidden: true, sorting: 50, markers: heat(ordered) }
  ].filter(set => set.markers.length);
  let budget = MAX_ATLAS_MARKERS;
  for (const set of sets) {
    set.markers = set.markers.slice(0, Math.max(0, budget));
    budget -= set.markers.length;
  }
  const revision = createHash("sha256").update(JSON.stringify({ world: input.world, sets })).digest("hex");
  return AtlasDocumentSchema.parse({ schemaVersion: 1, world: input.world, revision, sets });
}
