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

function systemPrompt(categories: AiCategory[]): string {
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
    "Categories (key: name, kind, example):",
    ...categories.map((c) => `${c.key}: ${c.name} (${c.kind}), e.g. ${c.example}`),
    "Never answer the person. Only call the tool.",
  ].join("\n");
}

/** Ask Haiku what a message means. Null = don't know (no key, cap reached, slow, error): fall back to the old way. */
export async function readMessage(text: string, categories: AiCategory[]): Promise<AiRead | null> {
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
        max_tokens: 200,
        system: systemPrompt(categories),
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
              },
              required: ["intent", "category", "item"],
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
    return input ? cleanRead(input, keys) : null;
  } catch (e) {
    failed += 1;
    console.log(`[AI] ${(e as Error).name === "AbortError" ? "timed out" : "failed"}`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

