/**
 * Service prices per town, typed in one message: "Bulawayo 1200-1800, Gwanda 1500-2200, Plumtree 1600".
 * Pure functions, no I/O, fully tested.
 */

export interface TownPrice {
  city: string; // town key, e.g. "gwanda"
  text: string; // how it's shown, e.g. "$1,500–2,200"
}

interface Town {
  key: string;
  name: string;
}

const money = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

/** "$1,500" → 1500 inside text, so thousands commas don't split prices. */
const joinThousands = (t: string) => t.replace(/(\d),(\d{3})\b/g, "$1$2");

/** The price in one town's part of the message: a range, "from 1500", or one amount. */
function priceIn(segment: string): string | null {
  const s = joinThousands(segment).toLowerCase();
  const range = s.match(/\$?\s*(\d+(?:\.\d{1,2})?)\s*(k)?\s*(?:-|–|—|to)\s*\$?\s*(\d+(?:\.\d{1,2})?)\s*(k)?/);
  if (range) {
    const lo = Number(range[1]) * (range[2] ? 1000 : 1);
    const hi = Number(range[3]) * (range[4] || range[2] ? 1000 : 1);
    if (lo > 0 && hi > lo) return `${money(lo)}–${hi.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  }
  const one = s.match(/(from\s+)?\$?\s*(\d+(?:\.\d{1,2})?)\s*(k)?\b/);
  if (!one) return null;
  const n = Number(one[2]) * (one[3] ? 1000 : 1);
  if (!(n > 0)) return null;
  return one[1] ? `From ${money(n)}` : money(n);
}

/**
 * Reads town prices from one message. Empty when no town is named (then it's an ordinary single price).
 * Each town takes the price written after its name, up to the next town. Towns without a price are dropped.
 */
export function parseTownPrices(input: string, towns: Town[]): TownPrice[] {
  const text = input.replace(/\n/g, ", ");
  const lower = text.toLowerCase();
  const hits: { key: string; at: number; end: number }[] = [];
  for (const t of towns) {
    if (t.key === "other") continue;
    const re = new RegExp(`\\b${t.name.toLowerCase().replace(/\s+/g, "\\s+")}\\b`, "g");
    for (const m of lower.matchAll(re)) hits.push({ key: t.key, at: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  }
  hits.sort((a, b) => a.at - b.at);
  const out: TownPrice[] = [];
  hits.forEach((h, i) => {
    if (out.some((o) => o.city === h.key)) return;
    const segment = text.slice(h.end, hits[i + 1]?.at ?? text.length);
    const price = priceIn(segment);
    if (price) out.push({ city: h.key, text: price });
  });
  return out;
}

/** The price a customer in this town sees: their town's, else the provider's home-town price. */
export function priceForTown(prices: TownPrice[] | null | undefined, city: string | null, home: string | null): TownPrice | null {
  if (!prices?.length) return null;
  return prices.find((p) => p.city === city) ?? prices.find((p) => p.city === home) ?? null;
}
