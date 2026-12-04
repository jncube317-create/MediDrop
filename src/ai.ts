// Claude Haiku reads messages the word lists can't place (Zolile, 2 Dec 2026).
// It only SORTS a message: what the person wants, which category, the item in plain English.
// It never writes replies to people, never invents sellers or prices, and never gives advice.
// No key, the daily cap reached, slow or down: returns null and Scoutly works exactly as before.

import { env } from "./env";
import { cleanRead, INTENTS, type AiRead } from "./aisort";

export type { AiRead } from "./aisort";

export interface AiCategory {
  key: string;
  name: string;
  kind: string;
  example: string;
}

const TIMEOUT_MS = 3500;

let day = "";
let used = 0;
let failed = 0;

/** How many AI reads today, and the cap. */
export function aiUsage(): { today: number; failed: number; cap: number; on: boolean } {
  rollDay();
  return { today: used, failed, cap: env.AI_DAILY_MAX, on: Boolean(env.ANTHROPIC_API_KEY) };
}

function rollDay(): void {
  const d = new Date().toISOString().slice(0, 10);
  if (d !== day) {
    day = d;
    used = 0;
    failed = 0;
  }
}

export interface AiTown {
  key: string;
  name: string;
}

function systemPrompt(categories: AiCategory[], towns: AiTown[], facts: string): string {
  return [
    "You sort messages people send to Scoutly, a WhatsApp marketplace in Zimbabwe that connects people looking for something with people and shops that sell or offer it.",
    "Messages may be in English, Shona, Ndebele, slang or misspelt. Read them as a local would.",
    "Choose the intent:",
    "- find: they want to buy, rent or hire something, or find someone to do a job.",
    "- offer: they sell something or offer a service themselves (e.g. 'I do carpentry', 'ndinogadzira mota', 'selling my couch').",
    "- question: they ask about Scoutly itself (how it works, cost, safety, how to sell).",
    "- greeting: hello, thanks, ok, or a single word that isn't a thing to find ('photo', 'menu').",
    "- vague: they want to find something but didn't say what (e.g. 'looking for stuff', 'groceries' with no items).",
    "- unclear: none of the above, or you're not sure.",
    "For find, offer and vague, pick the best category key from the list, or none if nothing fits. Use 'other' only for a real request that fits nothing else.",
    "item: what they want or offer, in plain English, at most 6 words (e.g. 'second-hand fridge', 'borehole drilling'), or empty.",
    "Context decides the category, not single words: 'my geyser is leaking' is plumbing, 'mbheda' is a bed (furniture), 'foni' is a phone.",
    "'ukugebha umgodi' (Ndebele: digging a hole for water) always means borehole drilling, not mining.",
    "In Zimbabwe a 'fuel saver' is a small, fuel-efficient car (e.g. Honda Fit, Toyota Vitz, Aqua, Mazda Demio): cars, not a device.",
    "budget_usd: a budget or price they gave, as a number in US dollars (e.g. '$150', 'madhora 150', '150 bucks'), or 0 if none. For offer, it's their asking price.",
    "For offer, item is the listing title: what it is with brand, model and size if given, at most 8 words (e.g. 'Defy fridge 250L', '2-seater couch').",
    "condition (offers of items only): new, good (pre-loved, good condition), used (pre-loved, worn), or unknown.",
    "town: the key of a town they named, or none. when: today, week (this week / soon), or flexible.",
    "reply: ONLY for question, greeting, vague and unclear. A short, friendly reply (at most 2 sentences) in the same language and style the person wrote in (English, Shona, Ndebele or a mix).",
    "- Use ONLY the Scoutly facts below. Never invent sellers, prices, people, places or features.",
    "- Never give medical, legal or financial advice. For those, say a professional or pharmacist can help.",
    "- If you can't help, say they can type SUPPORT to reach a person. Never include phone numbers or links.",
    "- For vague, ask which items exactly. For greeting and unclear, invite them to say what they're looking for or offering.",
    "For find and offer, leave reply empty.",
    "about: ONLY for offer. One short sentence for their profile, in English, using only what they said (what they do or sell, and their town if given), e.g. 'Catering for weddings and parties in Bulawayo.' Never add experience, prices or claims they didn't make. Otherwise empty.",
    "If they ask what Scoutly costs or how much it is, answer ONLY from the facts below. If the facts say it is free right now, say it is free. Otherwise say they get 3 free credits when they join, and give the credit prices from the facts.",
    "shop: true only if they describe a shop, store, supermarket, wholesaler or a business selling many different products (not one item, not a service). Otherwise false.",
    "Hiring plates, chairs, tables, tents or cutlery for an event, and catering, is events. Buying plates, cups or pots for home is furniture.",
    "Towns (key: name): " + towns.map((t) => `${t.key}: ${t.name}`).join(", "),
    "Scoutly facts:",
    facts,
    "Categories (key: name, kind, example):",
    ...categories.map((c) => `${c.key}: ${c.name} (${c.kind}), e.g. ${c.example}`),
    "Never answer the person. Only call the tool.",
  ].join("\n");
}

/** Ask Haiku what a message means. Null = don't know (no key, cap reached, slow, error): fall back to the old way. */
export async function readMessage(text: string, categories: AiCategory[], towns: AiTown[] = [], facts = "", allowReply = false): Promise<AiRead | null> {
  if (!env.ANTHROPIC_API_KEY) return null;
  rollDay();
  if (used >= env.AI_DAILY_MAX) return null;
  used += 1;
  const keys = categories.map((c) => c.key);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: env.AI_MODEL,
        max_tokens: 300,
        system: systemPrompt(categories, towns, facts),
        tools: [
          {
            name: "sort_message",
            description: "Record what the message means.",
            input_schema: {
              type: "object",
              properties: {
                intent: { type: "string", enum: INTENTS },
                category: { type: "string", enum: [...keys, "none"], description: "Category key, or none" },
                item: { type: "string", description: "What they want or offer in plain English, at most 6 words; empty if unknown" },
                budget_usd: { type: "number", description: "Budget in US dollars, or 0 if none" },
                town: { type: "string", enum: [...towns.map((t) => t.key), "none"] },
                when: { type: "string", enum: ["today", "week", "flexible"] },
                reply: { type: "string", description: "Only for question, greeting, vague or unclear: a short reply in their language; otherwise empty" },
                about: { type: "string", description: "Only for offer: a one-sentence profile line from what they said; otherwise empty" },
                shop: { type: "boolean", description: "True only if they describe a shop or business selling many different products" },
                condition: { type: "string", enum: ["new", "good", "used", "unknown"] },
              },
              required: ["intent", "category", "item", "budget_usd", "town", "when", "reply", "about", "shop", "condition"],
            },
          },
        ],
        tool_choice: { type: "tool", name: "sort_message" },
        messages: [{ role: "user", content: text.slice(0, 500) }],
      }),
    });
    if (!res.ok) {
      failed += 1;
      console.log(`[AI] HTTP ${res.status}`); // never log the message itself
      return null;
    }
    const body = (await res.json()) as { content?: { type: string; input?: Record<string, unknown> }[] };
    const input = body.content?.find((c) => c.type === "tool_use")?.input;
    return input ? cleanRead(input, keys, towns.map((t) => t.key), allowReply) : null;
  } catch (e) {
    failed += 1;
    console.log(`[AI] ${(e as Error).name === "AbortError" ? "timed out" : "failed"}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface AiCandidate {
  id: string;
  title: string;
  text: string;
}

/**
 * Of these listings, which ones ARE what the person asked for? (Zolile, 4 Dec 2026: "only accurate matches".)
 * Haiku only removes wrong ones; it never adds a listing. Null = no answer (no key, cap, slow, error):
 * the caller keeps the rule-based list.
 */
export async function pickExact(request: string, candidates: AiCandidate[]): Promise<string[] | null> {
  if (!env.ANTHROPIC_API_KEY || !candidates.length) return null;
  rollDay();
  if (used >= env.AI_DAILY_MAX) return null;
  used += 1;
  const ids = candidates.map((c) => c.id);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: env.AI_MODEL,
        max_tokens: 200,
        system: [
          "You check matches for Scoutly, a WhatsApp marketplace in Zimbabwe. Someone is looking for something; you get listings from the same category.",
          "Pick ONLY the listings that are the thing they asked for. Be strict: a laptop is not a phone, a phone charger is not a phone, a tablet is not a phone, a freezer is not a stove.",
          "Brand or model given (e.g. iPhone, Toyota Hilux): only that brand or model, or listings that don't say a brand but are clearly that thing.",
          "General request (e.g. 'a phone', 'a car', 'a fridge'): any listing of that kind of thing, any brand.",
          "Ignore price, condition and town. Requests may be in English, Shona, Ndebele or misspelt. If none fit, return an empty list.",
          "Never answer the person. Only call the tool.",
        ].join("\n"),
        tools: [
          {
            name: "pick_matches",
            description: "Record which listings are the thing asked for.",
            input_schema: {
              type: "object",
              properties: { ids: { type: "array", items: { type: "string", enum: ids }, description: "IDs of the listings that are exactly what they asked for" } },
              required: ["ids"],
            },
          },
        ],
        tool_choice: { type: "tool", name: "pick_matches" },
        messages: [{
          role: "user",
          content: `Looking for: ${request.slice(0, 200)}\n\nListings:\n${candidates.map((c) => `${c.id}: ${c.title.slice(0, 80)} — ${c.text.slice(0, 120)}`).join("\n")}`,
        }],
      }),
    });
    if (!res.ok) {
      failed += 1;
      console.log(`[AI] pick HTTP ${res.status}`);
      return null;
    }
    const body = (await res.json()) as { content?: { type: string; input?: Record<string, unknown> }[] };
    const picked = body.content?.find((c) => c.type === "tool_use")?.input?.ids;
    if (!Array.isArray(picked)) return null;
    return picked.filter((x): x is string => typeof x === "string" && ids.includes(x));
  } catch (e) {
    failed += 1;
    console.log(`[AI] pick ${(e as Error).name === "AbortError" ? "timed out" : "failed"}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
