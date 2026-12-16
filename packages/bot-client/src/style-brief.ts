import type { LLMTextRequest } from "@festas/shared";
import { BudgetGateway } from "./llm-gateway.js";

export const STYLE_BRIEF_CATEGORIES = ["civic", "garden", "market", "residential", "workshop"] as const;
export const STYLE_BRIEF_NAMES = ["community-hall", "garden-pavilion", "market-hall", "row-house", "craft-workshop"] as const;
export const STYLE_BRIEF_PALETTES = ["warm-stone", "timber-and-stone", "light-plaster", "red-brick", "cool-stone"] as const;
export const STYLE_BRIEF_PROPORTIONS = ["compact", "balanced", "wide", "tall"] as const;
export const STYLE_BRIEF_ROOF_SHAPES = ["flat", "gable", "hip", "mansard", "curved"] as const;
export const STYLE_BRIEF_DETAILS = [
  "arched-entrance",
  "timber-framing",
  "dormer-windows",
  "stone-trim",
  "balcony",
  "courtyard",
  "chimney",
  "columned-portico"
] as const;

export type StyleBriefCategory = typeof STYLE_BRIEF_CATEGORIES[number];
export type StyleBriefName = typeof STYLE_BRIEF_NAMES[number];
export type StyleBriefPalette = typeof STYLE_BRIEF_PALETTES[number];
export type StyleBriefProportions = typeof STYLE_BRIEF_PROPORTIONS[number];
export type StyleBriefRoofShape = typeof STYLE_BRIEF_ROOF_SHAPES[number];
export type StyleBriefDetail = typeof STYLE_BRIEF_DETAILS[number];

export interface StyleBrief {
  readonly schemaVersion: 1;
  readonly name: StyleBriefName;
  readonly palette: StyleBriefPalette;
  readonly proportions: StyleBriefProportions;
  readonly roofShape: StyleBriefRoofShape;
  readonly details: readonly StyleBriefDetail[];
}

/**
 * Web retrieval and grounding are intentionally disabled: the available text gateway has no
 * verified retrieval or source-validation capability.
 */
export const STYLE_BRIEF_GROUNDING = Object.freeze({
  available: false,
  reason: "The text-only BudgetGateway has no verified web retrieval or source-validation capability."
} as const);

const STYLE_BRIEF_MODEL_LIMITS = Object.freeze({
  maxOutputTokens: 128,
  maxResponseBytes: 2_048,
  timeoutMs: 5_000
});

const SYSTEM_PROMPT = `Erzeuge einen unverbindlichen Stilvorschlag, niemals einen Bauauftrag.
Antworte ausschließlich mit einem JSON-Objekt der Form:
{"schemaVersion":1,"name":"...","palette":"...","proportions":"...","roofShape":"...","details":["..."]}
Verwende nur die vorgegebenen Werte. Keine weiteren Felder, Texte, Koordinaten, Blocklisten,
Materialmengen, Befehle oder Aktionen. Vorschläge sind keine Freigabe und werden nie ausgeführt.
name: ${STYLE_BRIEF_NAMES.join(", ")}
palette: ${STYLE_BRIEF_PALETTES.join(", ")}
proportions: ${STYLE_BRIEF_PROPORTIONS.join(", ")}
roofShape: ${STYLE_BRIEF_ROOF_SHAPES.join(", ")}
details (0 bis 4 verschiedene Werte): ${STYLE_BRIEF_DETAILS.join(", ")}`;

const isOneOf = <T extends string>(value: unknown, choices: readonly T[]): value is T =>
  typeof value === "string" && (choices as readonly string[]).includes(value);

function isSafeModelName(model: unknown): model is string {
  return typeof model === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model);
}

function parseStyleBrief(text: string): StyleBrief {
  if (Buffer.byteLength(text, "utf8") > STYLE_BRIEF_MODEL_LIMITS.maxResponseBytes) {
    throw new Error("Invalid style-brief response");
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Invalid style-brief response");
  }

  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid style-brief response");
  }
  const record = value as Record<string, unknown>;
  const expectedKeys = ["schemaVersion", "name", "palette", "proportions", "roofShape", "details"];
  if (Object.keys(record).length !== expectedKeys.length ||
      expectedKeys.some((key) => !Object.hasOwn(record, key)) ||
      record.schemaVersion !== 1 ||
      !isOneOf(record.name, STYLE_BRIEF_NAMES) ||
      !isOneOf(record.palette, STYLE_BRIEF_PALETTES) ||
      !isOneOf(record.proportions, STYLE_BRIEF_PROPORTIONS) ||
      !isOneOf(record.roofShape, STYLE_BRIEF_ROOF_SHAPES) ||
      !Array.isArray(record.details) ||
      record.details.length > 4 ||
      !record.details.every((detail) => isOneOf(detail, STYLE_BRIEF_DETAILS)) ||
      new Set(record.details).size !== record.details.length) {
    throw new Error("Invalid style-brief response");
  }

  return Object.freeze({
    schemaVersion: 1,
    name: record.name,
    palette: record.palette,
    proportions: record.proportions,
    roofShape: record.roofShape,
    details: Object.freeze([...record.details])
  });
}

/**
 * Requests a non-binding, coordinate-free style brief through the existing budget gateway.
 * The gateway must be configured for `model`; only the bounded category enum is sent as input.
 */
export async function generateStyleBrief(
  gateway: BudgetGateway,
  model: string,
  category: StyleBriefCategory
): Promise<StyleBrief> {
  if (!(gateway instanceof BudgetGateway) || !isSafeModelName(model) ||
      !isOneOf(category, STYLE_BRIEF_CATEGORIES)) {
    throw new Error("Invalid style-brief request");
  }

  const request: LLMTextRequest = {
    model,
    systemPrompt: SYSTEM_PROMPT,
    userMessage: `Gebäudekategorie: ${category}`,
    maxOutputTokens: STYLE_BRIEF_MODEL_LIMITS.maxOutputTokens,
    timeoutMs: STYLE_BRIEF_MODEL_LIMITS.timeoutMs
  };

  let response;
  try {
    response = await gateway.call(request);
  } catch {
    throw new Error("Style-brief gateway call failed");
  }
  if (!response || typeof response.text !== "string") {
    throw new Error("Invalid style-brief response");
  }
  return parseStyleBrief(response.text);
}
