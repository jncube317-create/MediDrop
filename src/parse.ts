// Reads a search typed in one message ("pre-loved fridge, budget $100") and pulls out what it can,
// so the bot doesn't ask again. Pure and rule-based (no AI): a word list per category, plus
// patterns for budget, timing and town. Anything it can't work out stays undefined and is asked.

import type { WhenKey } from "./data";

/** Words and short phrases that point to a category. Phrases count double. */
const WORDS: Record<string, string[]> = {
  // items
  cars: ["motorbike", "motorcycle", "bike", "bicycle", "fuel saver", "fuel savers", "fuelsaver", "fuelsavers", "fuel-saver", "small car", "vitz", "toyota vitz", "aqua", "demio", "mazda demio", "ex jap", "ex-jap", "toyota aqua", "toyota wish", "honda fit", "fit hybrid", "nissan note", "nissan march", "toyota ist", "sienta", "noah", "voxy", "hiace", "raum", "passo", "belta", "spacio", "auris", "harrier", "forester", "golf", "polo", "car", "cars", "vehicle", "vitz", "honda fit", "toyota", "nissan", "mazda", "bmw", "mercedes", "benz", "hilux", "ranger", "bakkie", "pickup", "sedan", "suv", "hatchback", "corolla", "isuzu", "kombi", "quantum", "truck", "single cab", "double cab", "np300", "navara", "prado", "rav4", "demio", "axio", "allion", "premio"],
  groceries: ["cooking oil", "mealie meal", "maize meal", "roller meal", "sugar", "rice", "flour", "bread", "milk", "soap", "salt", "tea", "coffee", "margarine", "peanut butter", "cremora", "beans", "pasta", "macaroni", "spaghetti", "eggs", "kapenta", "matemba", "washing powder", "dishwashing liquid", "toilet paper", "nappies", "diapers", "groceries", "grocery", "olivine", "pure drop", "gold leaf", "red seal", "huletts", "lobels", "mazoe", "baked beans", "chicken pieces", "soya chunks", "yoghurt", "juice", "candles", "matches", "detergent", "toothpaste", "lotion", "vaseline"],
  carparts: ["brake pads", "brake pad", "oil filter", "air filter", "fuel filter", "spark plug", "spark plugs", "clutch kit", "cv joint", "fan belt", "engine oil", "shock absorber", "shock absorbers", "wiper blades", "battery terminal", "radiator cap", "timing belt", "bearing", "bearings", "tyre", "tyres", "tire", "tires", "rims", "gearbox", "bumper", "headlight", "headlights", "spares", "spare parts", "car parts", "exhaust", "radiator", "shocks", "side mirror", "brake pads", "alternator", "car battery"],
  appliances: ["defy", "hisense", "kic", "capri", "univa", "sinotec", "telefunken", "bosch", "kenwood", "russell hobbs", "dvd player", "dvd", "decoder", "home theatre", "fridge", "fridges", "refrigerator", "freezer", "deep freezer", "stove", "microwave", "washing machine", "kettle", "tv", "television", "aircon", "air conditioner", "heater", "geyser", "iron", "blender", "toaster", "dishwasher", "gas stove", "hot plate"],
  furniture: ["plates", "cups", "pots", "cutlery", "crockery", "dinner set", "glasses", "ottoman", "recliner", "sofa", "couch", "lounge suite", "bed", "mattress", "table", "chair", "chairs", "wardrobe", "desk", "cabinet", "dining", "dining set", "bunk bed", "headboard", "dressing table", "bookshelf", "curtains", "carpet"],
  building: ["roof", "jojo", "jojo tank", "water tank", "door", "doors", "window", "windows", "cement", "bricks", "roofing", "roofing sheets", "tiles", "timber", "gate", "steel door", "sand", "river sand", "pit sand", "quarry", "ibr", "zinc", "paint tin", "wall tiles", "hardware", "wheelbarrow", "pvc pipe", "door frame", "brickforce", "rhinoboard",
    // hardware price list (Zolile, 3 Dec)
    "cement blocks", "lintel", "y12", "steel bar", "rebar", "chromadek", "roof ridge", "roofing nails", "roofing timber", "flush door", "window frame",
    "hdpe pipe", "toilet set", "cable roll", "twin and earth", "led bulb", "plug socket", "circuit breaker", "pva paint", "enamel paint", "paint roller",
    "floor tiles", "tile adhesive", "shovel", "badza", "hoe", "wire nails", "padlock", "barbed wire", "mesh fence", "diamond mesh", "quarry stone", "ppc", "surebuild", "portland cement"],
  // mining (Zolile, 2 Dec). English only (Zolile: no Shona/Ndebele words here).
  mining: [
    "mining", "mining equipment", "mining supplies", "mining tools", "gold mining", "small scale mining", "small-scale mining",
    "stamp mill", "stamp mills", "ball mill", "ball mills", "hammer mill", "hammermill", "jaw crusher", "rock crusher", "ore crusher",
    "jackhammer", "jackhammers", "jack hammer", "rock drill", "drill steel", "drill steels", "mining compressor",
    "sluice", "sluice box", "shaking table", "gold concentrator", "gold detector", "gold detectors", "metal detector", "metal detectors",
    "gold panning", "panning dish", "gold pan", "ore", "gold ore", "headgear", "mining hoist", "shaft sinking", "mining claim",
    "hard hat", "mining helmet", "cap lamp", "mining boots", "assay", "assaying", "elution", "carbon in leach",
  ],
  phones: ["cable", "huawei", "tecno", "infinix", "itel", "xiaomi", "redmi", "oppo", "nokia", "hp", "dell", "lenovo", "acer", "asus", "macbook", "apple", "sony", "jbl", "phone", "phones", "iphone", "samsung", "laptop", "laptops", "tablet", "ipad", "smartphone", "charger", "airpods", "computer", "ps5", "ps4", "playstation", "xbox", "earphones", "speaker", "router", "camera", "smartwatch"],
  fashion: ["polo shirt", "nike", "adidas", "puma", "jordan", "jordans", "air force", "converse", "vans", "reebok", "new balance", "timberland", "crocs", "gucci", "zara", "shoe", "sneaker", "shoes", "sneakers", "dress", "dresses", "clothes", "jacket", "sandals", "handbag", "jeans", "shirt", "suit", "uniform", "uniforms", "heels", "boots", "skirt", "trousers", "hoodie", "tracksuit"],
  property: ["boarding house", "room to rent", "rooms to rent", "house", "room", "rooms", "flat", "apartment", "cottage", "stand", "land", "plot", "rent", "rental", "to rent", "lodge", "bedroom", "bedroomed", "office space", "shop space", "boarding", "accommodation", "garden flat", "townhouse"],
  // services
  carpentry: ["carpenter", "carpentry", "cupboards", "kitchen units", "built in", "built-in", "fitted wardrobe"],
  mechanic: ["mechanic", "car service", "service my car", "car repair", "panel beater", "panel beating", "auto electrician", "car won't start", "brakes", "wheel alignment"],
  plumbing: ["plumber", "plumbing", "leak", "leaking", "blocked drain", "drain", "toilet", "burst pipe", "geyser repair"],
  electrical: ["electrician", "electrical", "wiring", "solar", "solar system", "inverter", "panels", "rewiring", "dstv installation", "cctv"],
  painting: ["painter", "painting", "builder", "builders", "plaster", "plastering", "tiler", "tiling", "bricklayer", "renovation", "renovations", "roofing contractor", "build a house"],
  beauty: ["hair", "braids", "makeup", "make up", "nails", "barber", "salon", "lashes", "wig", "hairdresser", "dreadlocks", "facial", "massage"],
  events: [
    // catering and hire (Zolile, 3 Dec): hiring for an event lands here; buying for home goes to furniture
    "catering services", "caterers", "plates for hire", "hire plates", "plate hire", "chair hire", "chairs for hire", "hire chairs", "table hire", "tables for hire",
    "tent hire", "tents for hire", "hire tents", "cutlery hire", "crockery hire", "hire cutlery", "hire crockery", "catering equipment", "chafing dishes", "linen hire", "decor hire", "for hire for an event",
    "venue", "wedding", "decor", "catering", "caterer", "dj", "mc", "party", "event", "tent", "photographer", "videographer", "birthday", "conference room", "chairs hire"],
  printing: ["printing", "print", "banner", "banners", "stickers", "vinyl", "flyers", "branding", "t-shirt printing", "business cards", "signage", "embroidery"],
  moving: ["moving", "movers", "removals", "truck hire", "transport", "delivery", "lorry", "relocate", "move house"],
  // Zolile, 6 Dec (Ruth): accountants were landing in "Something else"
  accounting: [
    "accountant", "accountants", "accounting", "accounts", "bookkeeping", "bookkeeper", "book keeping", "books of accounts", "financial statements",
    "tax return", "tax returns", "tax consultant", "zimra", "paye", "vat returns", "payroll", "audit", "auditor", "auditing", "budgeting",
    "company registration", "register a company", "company secretary", "management accounts", "cashbook", "reconciliation",
  ],
  borehole: [
    "borehole", "boreholes", "bore hole", "bore-hole", "borhole", "bohole", "borehol",
    "borehole drilling", "drill a borehole", "drill borehole", "water drilling", "drilling",
    "siting", "borehole siting", "water survey", "geological survey", "hydro survey", "hydrogeological survey",
    "flushing", "borehole flushing", "deepening", "borehole casing", "borehole pump", "submersible pump",
    "solar pump", "solar borehole", "borehole repair", "tank stand", "water well", "well digging", "dig a well",
    // Shona
    "chibhorani", "bhorani", "chibhorani chemvura", "kuchera chibhorani", "tsime", "kuchera tsime", "pombi yemvura",
    // Ndebele
    "ibhorehole", "iborehole", "ibhoreholi", "umthombo", "ukugebha umthombo", "ukugebha umgodi", "gebha umgodi", "ukugebhelwa umgodi", "umgodi wamanzi", // Zolile, 3 Dec: "ukugebha umgodi" = borehole (not a mine) "ukumba umthombo", "impompi yamanzi",
  ],
  other: ["tutor", "tutoring", "lessons", "cleaner", "cleaning", "gardener", "garden", "maid", "nanny", "security guard", "driver", "laundry", "pest control", "fumigation", "web design", "graphic design"],
};

const REPAIR = /\b(fix|fixing|repair|repairs|repairing|service|servicing|install|installation|installing|maintenance)\b/i;
const SERVICE_KEYS = new Set(["carpentry", "mechanic", "plumbing", "electrical", "painting", "beauty", "events", "printing", "moving", "borehole", "accounting", "other"]);

export interface Understood {
  category?: string; // best guess, or undefined if unclear / tied
  budgetCents?: number;
  budgetText?: string;
  when?: WhenKey;
  whenText?: string;
  anywhere?: boolean;
  city?: string; // a town named in the message ("in Harare")
}

const norm = (t: string) => ` ${t.toLowerCase().replace(/[^a-z0-9$ ]/g, " ").replace(/\s+/g, " ").trim()} `;

/** Category with the most hits. Undefined when nothing matches or two categories tie. */
/** Plural and singular count as the same word: "shoes" = "shoe". */
const stemWord = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

/** Typos up to 1 letter (2 for long words): "niker" → "nike", "samsang" → "samsung", "fridg" → "fridge". */
function closeEnough(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  const max = Math.min(a.length, b.length) >= 7 ? 2 : 1;
  if (Math.abs(a.length - b.length) > max) return false;
  // Damerau-Levenshtein (adjacent swaps count as one mistake)
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  return d[a.length]![b.length]! <= max;
}

/** Same word, allowing plural/singular and a small typo (used by shop price matching too). */
export function wordsClose(a: string, b: string): boolean {
  const x = stemWord(a);
  const y = stemWord(b);
  if (x === y) return true;
  if (NOT_TYPOS.has(x) || NOT_TYPOS.has(y)) return false;
  return closeEnough(x, y);
}

/** Everyday words that must never be "corrected" into a product (like → nike, bake → bike). */
const NOT_TYPOS = new Set([
  "like", "look", "looking", "need", "want", "have", "with", "from", "this", "that", "some", "cheap", "good", "used", "near", "town", "week", "today", "please", "anyone",
  "selling", "buying", "price", "budget", "under", "around", "about", "make", "made", "more", "less", "best", "nice", "very", "much", "time", "home", "house", "work",
  "deal", "deals", "dear", "bell", "sell", "tell", "well", "pump", "item", "items", "acre", "acres", "song", "cross", "gold", "hand", "band", "roof", "cable", "boost", "pole", "bake", "cake", "mike", "lake", "hike", "pike", "fine", "fire", "wire", "tire", "hire", "mine", "line", "mind", "kind", "find", "door", "bare", "care", "core",
]);

/**
 * Words the admin adds from WhatsApp (WORD electrical geyser). Saved by the bot and loaded at start-up.
 * They count exactly like the built-in words.
 */
const EXTRA: Record<string, string[]> = {};
export function setExtraWords(map: Record<string, string[]> | undefined): void {
  for (const k of Object.keys(EXTRA)) delete EXTRA[k];
  for (const [k, v] of Object.entries(map ?? {})) EXTRA[k] = [...v];
}
export function extraWords(): Record<string, string[]> {
  return Object.fromEntries(Object.entries(EXTRA).map(([k, v]) => [k, [...v]]));
}
/** All words for a category: built-in first, then the admin's. */
export function wordsFor(category: string): { builtIn: string[]; added: string[] } {
  return { builtIn: [...(WORDS[category] ?? [])], added: [...(EXTRA[category] ?? [])] };
}
/** Normalised form a word is stored in ("Geyser " → "geyser"). */
export function cleanWord(w: string): string {
  return norm(w).trim();
}
/** Other categories that already use this word (built-in or added). */
export function categoriesWithWord(word: string): string[] {
  const w = cleanWord(word);
  const keys = new Set([...Object.keys(WORDS), ...Object.keys(EXTRA)]);
  return [...keys].filter((k) => [...(WORDS[k] ?? []), ...(EXTRA[k] ?? [])].some((x) => cleanWord(x) === w));
}

function categoryScores(text: string): [string, number][] {
  const t = norm(text);
  const tokens = t.trim().split(" ").filter(Boolean).map(stemWord);
  const scores = new Map<string, number>();
  const keys = new Set([...Object.keys(WORDS), ...Object.keys(EXTRA)]);
  for (const key of keys) {
    const words = [...(WORDS[key] ?? []), ...(EXTRA[key] ?? [])];
    let s = 0;
    for (const w of words) {
      const word = w.replace(/-/g, " ");
      if (word.includes(" ")) {
        if (t.includes(` ${word} `)) s += 2; // phrases: exact
        continue;
      }
      const target = stemWord(word);
      if (tokens.includes(target)) s += 1;
      else if (tokens.some((tok) => !NOT_TYPOS.has(tok) && closeEnough(tok, target))) s += 0.75; // a typo counts, a bit less
    }
    if (s) scores.set(key, s);
  }
  // "hire plates and chairs": hiring for an event is the events service, not buying furniture (Zolile, 3 Dec).
  if (/\b(?:hire|hiring|for hire|to hire)\b/i.test(text) && scores.has("events")) scores.delete("furniture");
  // "fix my fridge", "install solar": a repair word turns an item into a job.
  if (REPAIR.test(text)) {
    for (const key of [...scores.keys()]) if (!SERVICE_KEYS.has(key)) scores.delete(key);
    if (!scores.size) scores.set("other", 0.5);
  }
  return [...scores.entries()].sort((a, b) => b[1] - a[1]);
}

/**
 * Every category tied at the top. A word shared by two categories of the same kind ("geyser" for plumbers
 * and electricians) means the post goes to both (Zolile, 2 Dec); item vs service ties still ask.
 */
export function topCategories(text: string): string[] {
  const ranked = categoryScores(text);
  if (!ranked.length) return [];
  return ranked.filter(([, s]) => s === ranked[0]![1]).map(([k]) => k);
}

/** The other categories (same kind) a post also goes to. */
export function alsoCategories(text: string, main: string): string[] {
  const top = topCategories(text);
  if (!top.includes(main)) return [];
  const service = SERVICE_KEYS.has(main);
  return top.filter((k) => k !== main && k !== "other" && SERVICE_KEYS.has(k) === service);
}

/** Category with the most hits. Undefined when nothing matches, or when an item and a service category tie. */
export function guessCategory(text: string): string | undefined {
  const top = topCategories(text);
  if (!top.length) return undefined;
  if (top.length === 1) return top[0];
  const mixed = top.some((k) => SERVICE_KEYS.has(k)) && top.some((k) => !SERVICE_KEYS.has(k));
  if (mixed || top.includes("other")) return undefined; // ask
  return top[0];
}

/** "$100", "budget 100", "under 5000", "max 300", "5k", "100 dollars", "usd 250". Not "250l" or "3 bedroom". */
export function findBudget(text: string): { cents: number; text: string } | undefined {
  const t = text.toLowerCase().replace(/,/g, "");
  const pats = [
    /(?:us)?\$\s*(\d+(?:\.\d{1,2})?)\s*(k)?\b/,
    /\b(?:budget|under|below|max|maximum|up to|upto|less than|around|about|not more than)\s*(?:of\s*)?(?:is\s*)?(?:us)?\$?\s*(\d+(?:\.\d{1,2})?)\s*(k)?\b/,
    /\b(\d+(?:\.\d{1,2})?)\s*(k)?\s*(?:usd|us dollars|dollars|bucks)\b/,
    /\busd\s*(\d+(?:\.\d{1,2})?)\s*(k)?\b/,
  ];
  for (const p of pats) {
    const m = t.match(p);
    if (!m?.[1]) continue;
    const dollars = Number(m[1]) * (m[2] ? 1000 : 1);
    if (!Number.isFinite(dollars) || dollars <= 0 || dollars > 5_000_000) continue;
    const cents = Math.round(dollars * 100);
    return { cents, text: `$${dollars.toLocaleString("en-US", { maximumFractionDigits: 2 })}` };
  }
  return undefined;
}

/** Timing words. Default is undefined (the caller uses "flexible"). */
export function findWhen(text: string): { when: WhenKey; text?: string } | undefined {
  const t = text.toLowerCase();
  if (/\b(today|tonight|urgent|urgently|asap|now|right away)\b/.test(t)) return { when: "today" };
  if (/\b(this week|tomorrow|this weekend|by friday|in a few days)\b/.test(t)) return { when: "week" };
  const date = t.match(/\b(?:on\s+)?((?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\s+)?(\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)\b/);
  if (date) return { when: "date", text: date[0].replace(/^on\s+/, "") };
  return undefined;
}

/**
 * The thing itself, for repeating back: "Looking for a fuel saver budget 4000" → "a fuel saver".
 * Drops "I'm looking for", "I need", budget and timing words.
 */
export function subjectOf(text: string): string {
  let t = ` ${text.trim()} `;
  t = t.replace(/^\s*(hi|hello|hey|please|pls)\b[,!. ]*/i, " ");
  t = t.replace(/^\s*(i\s*'?\s*a?m\s+|i\s+am\s+)?(looking|searching|hunting)\s+for\s+/i, " ");
  t = t.replace(/^\s*(i\s+)?(need|want|would like|am after|'m after)\s+(to\s+(buy|find|get)\s+)?/i, " ");
  t = t.replace(/^\s*(where can i (get|buy|find)|anyone (selling|with|who has))\s+/i, " ");
  t = t.replace(/[,;]?\s*\b(with\s+)?(a\s+)?(budget|under|below|max|maximum|up to|upto|less than|around|not more than)\b.*$/i, " ");
  t = t.replace(/[,;]?\s*(us)?\$\s*\d[\d,.]*\s*k?\b.*$/i, " ");
  t = t.replace(/[,;]?\s*\b(today|tonight|urgently|urgent|asap|this week|tomorrow|anywhere in zim\w*)\b.*$/i, " ");
  t = t.replace(/\s+/g, " ").replace(/[\s,.;:!?-]+$/g, "").trim();
  return t || text.trim();
}

/** Reads one typed search. `cities` lets it spot "in Harare" or "anywhere". */
export function understand(text: string, cities: { key: string; name: string }[]): Understood {
  const out: Understood = {};
  const cat = guessCategory(text);
  if (cat) out.category = cat;
  const b = findBudget(text);
  if (b) {
    out.budgetCents = b.cents;
    out.budgetText = b.text;
  }
  const w = findWhen(text);
  if (w) {
    out.when = w.when;
    if (w.text) out.whenText = w.text;
  }
  const t = text.toLowerCase();
  if (/\b(anywhere|any town|any city|nationwide|countrywide|whole country|all of zim|anywhere in zim)/.test(t)) out.anywhere = true;
  for (const c of cities) {
    if (c.key === "other") continue;
    if (new RegExp(`\\b(in|from|around|near)\\s+${c.name.toLowerCase()}\\b`).test(t) || new RegExp(`\\b${c.name.toLowerCase()}\\b`).test(t)) {
      out.city = c.key;
      break;
    }
  }
  return out;
}

/** WhatsApp profile name → a first name we can use ("~ Tino M. 🇿🇼" → "Tino M"). Null if nothing usable. */
export function tidyWaName(raw?: string | null): string | null {
  if (!raw) return null;
  const words = raw.normalize("NFKC").replace(/[^\p{L}\p{M}' -]/gu, " ").split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w));
  const name = words.slice(0, 2).join(" ");
  return name.length >= 2 && name.length <= 30 && !/scoutly/i.test(name) ? name : null;
}

/** "I'm looking for…", "who sells…", "selling my…", "ndiri kutsvaga…": clearly a new request, not an answer. */
export function isFreshRequest(text: string): boolean {
  if (text.trim().split(/\s+/).length < 3) return false;
  return /\b(?:i'?m|i am|im)\s+(?:looking|searching)\s+for\b|\blook(?:ing|in)\s+(?:for|4)\b|\bwho\s+(?:sells|has)\b|\bwhere\s+can\s+i\s+(?:get|buy|find)\b|\bi\s+(?:want|need)\s+to\s+buy\b|\b(?:i'?m|i am|im)\s+selling\b|\bselling\s+(?:my|a|an)\b|\bfor\s+sale\b|\bndiri\s+ku(?:tsvaga|tengesa)\b|\bngi(?:ya)?thengisa\b|\bngidinga\b|\bngifuna\b/i.test(text);
}
