// Pure checks on what Claude Haiku returns (no settings needed, so it's unit-tested directly).

export type AiIntent = "find" | "offer" | "question" | "greeting" | "vague" | "unclear";

export interface AiRead {
  intent: AiIntent;
  category: string | null;
  item: string | null;
}

export const INTENTS: AiIntent[] = ["find", "offer", "question", "greeting", "vague", "unclear"];

/** Only trust what fits: a known intent, a real category key, a short item. */
export function cleanRead(input: Record<string, unknown>, keys: string[]): AiRead | null {
  const intent = String(input.intent ?? "") as AiIntent;
  if (!INTENTS.includes(intent)) return null;
  const category = typeof input.category === "string" && keys.includes(input.category) ? input.category : null;
  const raw = typeof input.item === "string" ? input.item.replace(/[^\p{L}\p{N} '&/-]/gu, " ").replace(/\s+/g, " ").trim() : "";
  const item = raw && raw.length <= 60 && !/\d{6,}/.test(raw.replace(/\s/g, "")) ? raw : null; // never pass on a phone number
  return { intent, category, item };
}
