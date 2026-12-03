// Pure checks on what Claude Haiku returns (no settings needed, so it's unit-tested directly).

export type AiIntent = "find" | "offer" | "question" | "greeting" | "vague" | "unclear";

export type AiWhen = "today" | "week" | "flexible";

export interface AiRead {
  intent: AiIntent;
  category: string | null;
  item: string | null;
  budgetCents: number | null; // a budget they gave, in US cents
  city: string | null; // a town key they named
  when: AiWhen | null;
  reply: string | null; // a short answer in their language (questions, greetings, vague, unclear only)
  about: string | null; // offers only: a suggested one-line profile description, from what they said
  shop: boolean; // they describe a shop, store or wholesaler selling many different products
  condition: "new" | "good" | "used" | null; // offers of items: new, pre-loved good, pre-loved used
}

export const INTENTS: AiIntent[] = ["find", "offer", "question", "greeting", "vague", "unclear"];

/** Only trust what fits: a known intent, a real category and town, a sane budget, a short safe reply. */
export function cleanRead(input: Record<string, unknown>, keys: string[], townKeys: string[] = [], allowReply = false): AiRead | null {
  const intent = String(input.intent ?? "") as AiIntent;
  if (!INTENTS.includes(intent)) return null;
  const category = typeof input.category === "string" && keys.includes(input.category) ? input.category : null;
  const raw = typeof input.item === "string" ? input.item.replace(/[^\p{L}\p{N} '&/-]/gu, " ").replace(/\s+/g, " ").trim() : "";
  const item = raw && raw.length <= 60 && !/\d{6,}/.test(raw.replace(/\s/g, "")) ? raw : null; // never pass on a phone number
  const b = Number(input.budget_usd);
  const budgetCents = Number.isFinite(b) && b > 0 && b < 1_000_000 ? Math.round(b * 100) : null;
  const city = typeof input.town === "string" && townKeys.includes(input.town) ? input.town : null;
  const when = input.when === "today" || input.when === "week" ? input.when : input.when === "flexible" ? "flexible" : null;
  let reply: string | null = null;
  if (allowReply && ["question", "greeting", "vague", "unclear"].includes(intent) && typeof input.reply === "string") {
    const r = input.reply.replace(/\s+\n/g, "\n").trim();
    const unsafe = /https?:|www\.|wa\.me|@\w+\.|\d{6,}/i.test(r.replace(/[\s-]/g, ""));
    if (r && r.length <= 400 && !unsafe) reply = r;
  }
  let about: string | null = null;
  if (intent === "offer" && typeof input.about === "string") {
    const a = input.about.replace(/\s+/g, " ").trim();
    if (a.length >= 15 && a.length <= 160 && !/https?:|www\.|wa\.me|@\w+\.|\d{6,}/i.test(a.replace(/[\s-]/g, ""))) about = a;
  }
  const condition = input.condition === "new" || input.condition === "good" || input.condition === "used" ? input.condition : null;
  return { intent, category, item, budgetCents, city, when, reply, about, shop: input.shop === true, condition };
}
