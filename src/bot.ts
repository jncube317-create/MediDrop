import { randomBytes } from "node:crypto";
// Scoutly conversation logic.
//
// Buyers post what they're looking for (a "need"): budget, when, where.
//   • Items (cars, fridges, doors, shoes…): matching listings come back at once as swipeable picture
//     cards, new and pre-loved side by side, cheapest first. "I'm interested" asks the seller.
//   • Services (painters, mechanics…): the post goes to matching providers, they reply with a quote,
//     and the buyer compares quotes before swapping numbers.
// Sellers list items or services once, with photos, and buyers come to them.
// Numbers are swapped only when both sides say yes. Each side uses credits for a swap.
// Sponsored cards (self-serve, admin-approved) show last in results and are paid per tap.
//
// State is kept in memory (fine for the demo; v1 stores it in a database).

import { env } from "./env";
import * as wa from "./wa";
import {
  AD_TAP_COST,
  BUNDLES,
  HARDWARE_ITEMS,
  CATEGORIES,
  ADMIN_TEST_BUNDLE,
  CARDS_PER_RESULT,
  CITIES,
  CONDITION_LABEL,
  LEADS_PER_NEED,
  MAX_ACTIVE_LISTINGS,
  MAX_CONNECTIONS_PER_NEED,
  SAMPLE_ADS,
  SAMPLE_LISTINGS,
  SAMPLE_SELLERS,
  WELCOME_CREDITS,
  weekKey,
  wantedBy,
  WHEN_LABEL,
  bannedWord,
  categoriesOf,
  fit,
  getBundle,
  getCategory,
  getCity,
  parseDollars,
  type Condition,
  type Kind,
  type WhenKey,
  blockedReason,
  medicineWord,
} from "./data";
import { Ledger, type Entry } from "./credits";
import { LEVEL_ICON, eligible, level, overlap, profileScore, quoteCents, rankItems, rankProviders, sellerStats } from "./match";
import { chatLink, isOpen, isStale, moveLead, prettyPhone, type Lead } from "./leads";
import { formatUsd } from "./money";
import { checkPayment, startPayment } from "./pay";
import { formatLocalNumber, networkMatches, normalizeZwMobile, toLocalNumber } from "./paystatus";
import { track } from "./analytics";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { demoPhoto, savePhoto, downloadMedia } from "./media";
import { dbEnabled, loadTable, upsert, type CreditRow, type Row } from "./store";
import { readMessage, aiUsage, pickExact, type AiCategory, type AiRead } from "./ai";
import { understand, subjectOf, guessCategory, alsoCategories, setExtraWords, extraWords, wordsFor, cleanWord, categoriesWithWord, tidyWaName, isFreshRequest } from "./parse";
import { parseTownPrices, priceForTown, type TownPrice } from "./townprice";
import { type Product, searchProducts, livePrices, ageLabel, parsePriceLine, applyPrices, productCategory, bestProduct, sizeHint, cleanProductName, marketPage } from "./catalog";
import { readPriceSheet } from "./sheet";
import type { CarouselCard } from "./limits";

export type Incoming = (
  | { from: string; kind: "text"; text: string }
  | { from: string; kind: "reply"; id: string }
  | { from: string; kind: "image"; mediaId: string; caption?: string }
  | { from: string; kind: "document"; mediaId: string; filename: string; mime: string }
  | { from: string; kind: "other" }
) & { waName?: string }; // the person's WhatsApp profile name (from the webhook's contacts), if they set one

type Mode = "find" | "sell" | "ad";

type Step =
  | "OFFER_CHECK" | "OFFER_CAT" | "QL_TEXT" | "QL_PRICE" | "QL_PHOTO" | "QL_CONFIRM"
  | "ASK_CONSENT" | "ASK_NAME" | "ASK_CITY" | "ASK_ROLE"
  | "PROF_NAME" | "PROF_ABOUT" | "PROF_PHOTO" | "PROF_CONFIRM"
  | "MENU"
  | "CAT_KIND" | "CAT_PICK"
  | "FIND_TEXT" | "FIND_BUDGET" | "QUICK_BUDGET" | "SHOP_OFFER" | "SVC_PRICES" | "FIND_WHEN" | "FIND_DATE" | "FIND_WHERE" | "FIND_CONFIRM"
  | "SELL_TITLE" | "SELL_MILEAGE" | "SELL_DESC" | "SELL_COND" | "SELL_PRICE" | "SELL_PHOTOS" | "SELL_COVER" | "SELL_CONFIRM"
  | "QUOTE_TEXT" | "PHARM_DETAILS" | "SUPPORT_MSG" | "STILL_PRICE" | "SHOP_DETAILS" | "SHOP_KIND" | "SHOP_HOURS" | "SHOP_AREA" | "SHOP_PHOTO" | "SHOP_PRICES"
  | "AD_TEXT" | "AD_PHOTO" | "AD_WHERE" | "AD_CONFIRM"
  | "BUY_PAYER" | "BUY_OTHER_NUMBER" | "BUY_WAIT";

interface Draft {
  listingId?: string; // "still available?" → new price
  mode?: Mode;
  kind?: Kind;
  category?: string;
  text?: string;
  title?: string;
  budgetText?: string | null;
  budgetCents?: number | null;
  when?: WhenKey;
  whenText?: string | null;
  anywhere?: boolean;
  city?: string; // town named in the search, if different from the user's own
  condition?: Condition | null;
  priceCents?: number | null;
  priceText?: string | null;
  townPrices?: TownPrice[] | null; // services: a price per town, typed in one message
  mileageKm?: number | null;
  photos?: string[];
  nationwide?: boolean;
  bundle?: string;
  profile?: Partial<Profile>;
  next?: "find" | "sell" | "menu"; // where to go after the profile is saved
  firstProfile?: boolean; // their first profile (kept early, before the photo step)
  editing?: string; // need being changed from the results (closed and re-run)
  budgetAsked?: boolean; // the one quick budget question was already asked for this search
  understood?: boolean;
  quick?: boolean; // one-message listing (Zolile, 3 Dec)
  replaceId?: string; // they already list this service: "Update mine" changes that listing instead of adding a second
}

/** What buyers see about a seller or service provider. */
interface Profile {
  name: string; // business or trading name
  about: string; // what they sell or offer
  photo: string; // logo, shop front or a clear photo of them or their work
}

interface User {
  aiReplies?: { day: string; n: number }; // AI answers today (capped per person)
  shopInvitedAt?: number; // Haiku thought their listing looks like a shop; invited once
  offerHint?: { category: string | null; about: string | null; text: string; at: number }; // from "I do catering": Haiku's category and profile line, used once while they list
  phone: string;
  name: string | null;
  profile: Profile | null;
  city: string | null;
  verified: boolean;
  pharmacy?: { details: string; approvedAt: number } | null; // licensed pharmacy, approved by admin
  pharmacyApplication?: string | null;
  shop?: { name: string; details: string; area?: ShopArea; kind?: ShopKind; photo?: string; approvedAt: number } | null; // approved shop: sends prices
  shopApplication?: string | null; // shop name while applying
  shopHours?: string | null; // opening hours while applying
  shopKind?: ShopKind | null; // grocery or spares shop, while applying
  heldPrices?: { name: string; cents: number; at: number }[]; // prices for products not on the list yet
  shopArea?: ShopArea | null; // area picked while applying (no street address is ever stored)
  shopPhoto?: string | null; // shop front or logo sent while applying (required)
  shopReminded?: string; // week of the last "update your prices" reminder
  lastIn?: number; // when they last messaged us (WhatsApp only allows free-form replies for 24h)
  held?: { payload: Record<string, unknown>; at: number }[]; // messages waiting until they're back in the 24-hour window
  heldTemplateAt?: number; // when we last sent the "update waiting" template
  banned?: boolean; // blocked by the admin
  supportToday?: { day: string; n: number }; // help requests sent today (max 5)
  bannedToldAt?: number;
  lastWeekly?: string; // week the free top-up was last checked
  step: Step;
  draft: Draft;
  changingCity: boolean;
  pendingLeadId: string | null; // provider/seller waiting for a top-up
  pendingConnId: string | null; // buyer swap waiting for a top-up
  pendingCard: { listingId: string; needId: string | null } | null; // buyer interest waiting for a top-up
  pendingShop?: { shop: string; needId: string | null } | null; // shop number waiting for a top-up
  waName?: string | null; // tidied WhatsApp profile name, used at sign-up instead of asking for a name
  firstAsk?: string | null; // a new person's first message ("looking for an iPhone 13"), acted on right after sign-up
  moreAsks?: string[]; // other requests sent before "I agree" (Ruth: an offer, then a search), done after sign-up
  firstAskIsOffer?: boolean; // "I'm the one offering them": their first message is an offer, whatever it looked like
  consentShown?: boolean; // the full welcome was sent once; later messages get a short reminder
  offerNeedId?: string | null; // shop typing its reply to this buyer request
  quoteLeadId: string | null;
  purchaseId: string | null;
  updatedAt: number;
  reprompt: (() => Promise<unknown>) | null;
}

interface Need {
  id: string;
  owner: string;
  kind: Kind;
  category: string;
  city: string;
  anywhere: boolean;
  text: string;
  budgetText: string | null;
  budgetCents: number | null;
  when: WhenKey;
  whenText: string | null;
  alert: boolean;
  createdAt: number;
  status: "OPEN" | "CLOSED" | "EXPIRED";
  connections: number;
  understood?: boolean; // false = the bot had to ask for the category (words to add to the list)
  also?: string[]; // other categories (same kind) whose providers also get it: a word both use, e.g. "geyser"
  noMatchAlerted?: boolean; // the admin was told nobody matched (once per post)
  priceAlerted?: string[]; // products this search was already alerted about
  shopAsks?: ShopAsk[]; // "Ask all shops": which shops got this request and what they replied
}

/** One shop's copy of a buyer's "Ask all shops" request. */
interface ShopAsk {
  shop: string;
  status: "ASKED" | "REPLIED" | "NO";
  reply: string | null;
  at: number;
}

interface Listing {
  aiChecked?: boolean; // Haiku has checked its category once
  id: string;
  owner: string;
  kind: Kind;
  category: string;
  city: string;
  nationwide: boolean;
  title: string;
  text: string;
  priceCents: number | null;
  priceText: string | null;
  townPrices?: TownPrice[] | null; // services: a price per town; customers see their own town's
  condition: Condition | null;
  mileageKm?: number | null; // cars only
  photos: string[];
  active: boolean;
  sold: boolean;
  ratingSum: number;
  ratingCount: number;
  jobs: number;
  strikes: number;
  sample: boolean;
  sampleQuote: string | null;
  createdAt: number;
  adminPaused?: boolean; // hidden by the admin (PAUSE O-512 or BAN); only the admin can bring it back
  confirmedAt?: number; // seller last said "still for sale" (or listed it)
  stillAskedAt?: number | null; // when we asked "still available?" and are waiting for an answer
  autoPaused?: boolean; // paused because they didn't answer "still available?"
}

interface Ad {
  id: string;
  owner: string;
  category: string;
  city: string | null; // null = anywhere
  text: string;
  photo: string | null;
  status: "PENDING" | "LIVE" | "REJECTED" | "PAUSED";
  views: number;
  taps: number;
  createdAt: number;
}

interface Purchase {
  id: string;
  phone: string;
  credits: number;
  cents: number;
  status: "PENDING" | "PAID" | "FAILED";
  pollUrl: string | null;
  simulated: boolean;
  startedAt: number;
}

const users = new Map<string, User>();
const needs = new Map<string, Need>();
const listings = new Map<string, Listing>();
const products = new Map<string, Product>(); // Scoutly's product list for shop price comparison
const leads = new Map<string, Lead>();
const ads = new Map<string, Ad>();
const purchases = new Map<string, Purchase>();
const ledger = new Ledger();
let needSeq = 1000;
let listingSeq = 500;
let leadSeq = 0;
let adSeq = 10;
let purchaseSeq = 100;
let productSeq = 0;

const DRAFT_TIMEOUT_MS = 30 * 60 * 1000;
const NEED_TTL_DAYS = 30; // posts stay open a month: "sign up now, get matched later"
const NEED_TTL_MS = NEED_TTL_DAYS * 24 * 60 * 60 * 1000;
const PAYMENT_TIMEOUT_MS = 10 * 60 * 1000;
const NOT_DRAFT: Step[] = ["ASK_CONSENT", "ASK_NAME", "ASK_CITY", "ASK_ROLE", "MENU", "BUY_WAIT"];
const LIABILITY = `⚖️ ${env.APP_NAME} only connects you. We aren't part of any deal and aren't responsible for it.`;

// ---------------------------------------------------------------- demo data

function newUser(phone: string): User {
  return {
    phone, name: null, profile: null, city: null, verified: false, step: "ASK_CONSENT", draft: {}, changingCity: false,
    pendingLeadId: null, pendingConnId: null, pendingCard: null, quoteLeadId: null, purchaseId: null,
    updatedAt: Date.now(), reprompt: null,
  };
}

function seedSamples(): void {
  if (!env.SAMPLE_PROVIDERS) return;
  for (const s of SAMPLE_SELLERS) {
    users.set(s.phone, { ...newUser(s.phone), name: s.name, city: "byo", verified: s.verified, step: "MENU" });
    ledger.grant(s.phone, 10_000, `sample:${s.phone}`);
  }
  for (const s of SAMPLE_LISTINGS) {
    const id = `O-${++listingSeq}`;
    listings.set(id, {
      id, owner: s.seller, kind: s.kind, category: s.category, city: "byo", nationwide: s.nationwide,
      title: s.title, text: s.text, priceCents: s.priceCents, priceText: s.priceText, condition: s.condition,
      photos: s.photo ? [demoPhoto(s.photo)] : [], active: true, sold: false,
      ratingSum: s.ratingSum, ratingCount: s.ratingCount, jobs: s.jobs, strikes: 0, sample: true, sampleQuote: s.quote, createdAt: Date.now(),
    });
  }
  for (const a of SAMPLE_ADS) {
    const id = `AD-${++adSeq}`;
    ads.set(id, { id, owner: a.owner, category: a.category, city: null, text: a.text, photo: demoPhoto(a.photo), status: "LIVE", views: 0, taps: 0, createdAt: Date.now() });
  }
  console.log(`[DEMO] ${SAMPLE_LISTINGS.length} sample listings and ${SAMPLE_ADS.length} sample ads loaded (test mode only)`);
}
// ---------------------------------------------------------------- saving to Supabase

type Table = "users" | "needs" | "listings" | "leads" | "ads" | "purchases" | "products";
const TABLES: { name: Table; map: Map<string, object>; skip: (v: any) => boolean }[] = [
  { name: "users", map: users, skip: (u: User) => isSample(u.phone) },
  { name: "needs", map: needs, skip: (n: Need) => isSample(n.owner) },
  { name: "listings", map: listings, skip: (l: Listing) => Boolean(l.sample) || isSample(l.owner) },
  { name: "leads", map: leads, skip: (l: Lead) => isSample(l.provider) || isSample(l.customer) },
  { name: "ads", map: ads, skip: (a: Ad) => isSample(a.owner) },
  { name: "purchases", map: purchases, skip: () => false },
  { name: "products", map: products, skip: () => false },
];
const savedJson = new Map<string, string>();
let savedEntries = 0;
let savedSeq = "";
let flushing = false;

/** WhatsApp messages sent this month (Meta gives 1,000 free service messages a month per number). */
let msgMonth = "";
let msgCount = 0;
let tplCount = 0;
let msgWarned = 0; // last warning level sent to the admin this month (800, 1000)
const seqs = () => ({ needSeq, listingSeq, leadSeq, adSeq, purchaseSeq, productSeq, msgMonth, msgCount, tplCount, msgWarned, tplMode, freeSwaps, words: extraWords() });
const maxNum = (ids: Iterable<string>) => Math.max(0, ...[...ids].map((id) => Number(id.replace(/\D/g, "")) || 0));

/** Loads saved data (if Supabase is set), then adds the demo samples. Call once before serving. */
export async function initState(): Promise<void> {
  if (dbEnabled()) {
    for (const t of TABLES) {
      const rows = await loadTable<Row>(t.name, "id,data");
      for (const r of rows) {
        const v = r.data as Record<string, unknown>;
        if (t.name === "users") v.reprompt = null; // functions aren't saved
        t.map.set(r.id, v);
        savedJson.set(`${t.name}:${r.id}`, JSON.stringify(v));
      }
    }
    const entries = await loadTable<CreditRow>("credit_entries", "key,phone,delta,kind,at");
    ledger.load(entries.map((e) => ({ key: e.key, phone: e.phone, delta: e.delta, kind: e.kind as Entry["kind"], at: Date.parse(e.at) })));
    savedEntries = ledger.all().length;
    const meta = await loadTable<{ key: string; value: Partial<ReturnType<typeof seqs>> }>("meta", "key,value");
    const saved = meta.find((m) => m.key === "seq")?.value ?? {};
    needSeq = Math.max(needSeq, saved.needSeq ?? 0, maxNum(needs.keys()));
    listingSeq = Math.max(listingSeq, saved.listingSeq ?? 0, maxNum(listings.keys()));
    leadSeq = Math.max(leadSeq, saved.leadSeq ?? 0, maxNum(leads.keys()));
    adSeq = Math.max(adSeq, saved.adSeq ?? 0, maxNum(ads.keys()));
    purchaseSeq = Math.max(purchaseSeq, saved.purchaseSeq ?? 0, maxNum(purchases.keys()));
    productSeq = Math.max(productSeq, saved.productSeq ?? 0, maxNum(products.keys()));
    msgMonth = saved.msgMonth ?? "";
    msgCount = saved.msgCount ?? 0;
    tplCount = saved.tplCount ?? 0;
    msgWarned = saved.msgWarned ?? 0;
    tplMode = saved.tplMode ?? "off";
    freeSwaps = saved.freeSwaps ?? true;
    setExtraWords(saved.words);
    tidyShopData();
    recategoriseListings();
    withdrawUnrelatedLeads();
    void closeMercuryPost();
    void listWallace();
    void fuelSaverFix();
    ruthAccountingFix();
    ruthTidy();
    void checkOldListings();
    console.log(`[DB] Loaded ${users.size} users, ${needs.size} posts, ${listings.size} listings, ${leads.size} leads, ${savedEntries} credit entries.`);
    setInterval(() => void flushState(), 2000).unref();
    // Keep the free Supabase project awake: it pauses after a quiet week. A tiny write every 6 hours.
    const beat = () => void upsert("meta", [{ key: "heartbeat", value: { at: new Date().toISOString() } }]).catch((e) => console.error("[DB] heartbeat failed:", e instanceof Error ? e.message : e));
    beat();
    setInterval(beat, 6 * 3600_000).unref();
  } else {
    console.warn("⚠️ No SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY: data lives in memory and is wiped on every redeploy.");
  }
  seedHardware(); // after saved products load, so existing ones are reused (runs with or without a database)
  seedSamples();
}

/** Saves anything that changed since the last save. Runs every 2 seconds and on shutdown. */
export async function flushState(): Promise<void> {
  if (!dbEnabled() || flushing) return;
  flushing = true;
  try {
    for (const t of TABLES) {
      const changed: { id: string; data: unknown; updated_at: string; json: string }[] = [];
      for (const [id, v] of t.map) {
        if (t.skip(v)) continue;
        const json = JSON.stringify(v);
        if (savedJson.get(`${t.name}:${id}`) !== json) changed.push({ id, data: JSON.parse(json), updated_at: new Date().toISOString(), json });
      }
      if (!changed.length) continue;
      await upsert(t.name, changed.map(({ json: _json, ...row }) => row));
      for (const c of changed) savedJson.set(`${t.name}:${c.id}`, c.json);
    }
    const all = ledger.all();
    if (all.length > savedEntries) {
      const fresh = all.slice(savedEntries).filter((e) => !isSample(e.phone));
      if (fresh.length) await upsert("credit_entries", fresh.map((e) => ({ key: e.key, phone: e.phone, delta: e.delta, kind: e.kind, at: new Date(e.at).toISOString() })), true);
      savedEntries = all.length;
    }
    const seq = JSON.stringify(seqs());
    if (seq !== savedSeq) {
      await upsert("meta", [{ key: "seq", value: seqs() }]);
      savedSeq = seq;
    }
  } catch (err) {
    console.error("[DB] save failed, will retry:", err instanceof Error ? err.message : err);
  } finally {
    flushing = false;
  }
}

// ---------------------------------------------------------------- helpers

function user(phone: string): { u: User; timedOut: boolean } {
  let u = users.get(phone);
  if (!u) {
    u = newUser(phone);
    users.set(phone, u);
  }
  const timedOut = !NOT_DRAFT.includes(u.step) && Date.now() - u.updatedAt > DRAFT_TIMEOUT_MS;
  u.updatedAt = Date.now();
  return { u, timedOut };
}

const textOf = (m: Incoming) => (m.kind === "text" ? m.text.trim() : "");
const replyId = (m: Incoming) => (m.kind === "reply" ? m.id : "");
const nameOf = (phone: string) => users.get(phone)?.profile?.name ?? users.get(phone)?.name ?? "Someone";
const cityName = (key: string | null) => (key ? getCity(key)?.name ?? key : "your town");
const catName = (key: string) => getCategory(key)?.name ?? key;
const costOf = (category: string) => (freeSwaps ? 0 : getCategory(category)?.swapCost ?? 1);
/** Holds credits for a swap, or nothing at all while swaps are free. */
const holdCredits = (phone: string, key: string, amount: number) => (freeSwaps || amount <= 0 ? true : ledger.hold(phone, key, amount));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const credits = (n: number) => plural(n, "credit");
const isSample = (phone: string) => phone.startsWith("26300");
const isAdmin = (phone: string) => Boolean(env.ADMIN_PHONE) && phone === env.ADMIN_PHONE;
/**
 * A short link (https://<our domain>/c/AbC12xYz9q) that opens the same WhatsApp chat with the same
 * pre-typed hello. The code is random and unguessable; the full wa.me link is kept on the lead.
 */
/** Pre-typed first message on every chat link: short, so the wa.me link stays short, and the other side sees it came from Scoutly. */
const SCOUTLY_HELLO = "Hi from Scoutly";

/** Where a short chat link points, or null. */
export function resolveChat(code: string): string | null {
  if (!/^[A-Za-z0-9]{10}$/.test(code)) return null;
  for (const l of leads.values()) if (l.chat?.[code]) return l.chat[code] ?? null;
  return null;
}

/** Hi, hie, hey, hello, helo, howzit, good morning, sawubona, mhoro… all mean "show me the menu". */
const GREETING = /^\s*(menu|start|hi+e*|hy|hey+|hai|hallo|hello+|helo+|howzit|hw|yo|sup|morning|afternoon|evening|good\s+(morning|afternoon|evening|day)|sawubona|salibonani|lotshani|mhoro|makadii|mangwanani|masikati|manheru)[\s!.,]*(scoutly)?[\s!.]*$/i;

const clean = (t: string, max: number) => t.replace(/\s+/g, " ").trim().slice(0, max);

async function prompt(u: User, fn: () => Promise<unknown>): Promise<void> {
  u.reprompt = fn;
  await fn();
}

async function didntGetThat(u: User): Promise<void> {
  await wa.sendText(u.phone, "Sorry, I didn't get that. Type MENU to start over.");
  if (u.reprompt) await u.reprompt();
}

/** Never message the fake sample numbers. */
async function tell(phone: string, body: string): Promise<void> {
  if (isSample(phone)) return;
  await wa.sendText(phone, body);
}

/** 550000 → "$5,500"; 52050 → "$520.50". */
/** "$100" from the saved cents (so a typed "100" still shows as money), else the typed text. */
function budgetOf(n: { budgetCents?: number | null; budgetText?: string | null }): string | null {
  if (typeof n.budgetCents === "number") return dollars(n.budgetCents);
  return n.budgetText ?? null;
}

function dollars(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

/** "Bulawayo $1,200–1,800 · Gwanda $1,500–2,200". */
function townPriceLine(prices: TownPrice[]): string {
  if (prices.some((p) => p.text.includes(" · "))) return prices.map((p) => `\n📍 *${cityName(p.city)}:* ${p.text}`).join(""); // full price lists: one town per line
  return prices.map((p) => `${cityName(p.city)} ${p.text}`).join(" · ");
}

/** What a customer in this town sees for a service: their town's price, else the home price with a travel note. */
function serviceTownPrice(l: Listing, city: string | null): string | null {
  const own = l.townPrices?.find((p) => p.city === city);
  if (own) return `In ${cityName(own.city)}: ${own.text}`;
  if (l.townPrices?.length && city && city !== l.city) {
    const home = priceForTown(l.townPrices, l.city, l.city);
    return home ? `${cityName(home.city)} ${home.text} (travel may cost extra)` : l.priceText;
  }
  return l.priceText;
}

function priceLabel(l: Listing): string {
  if (l.priceCents !== null) return dollars(l.priceCents);
  return l.priceText ?? "Ask for price";
}

/** About the SELLER, never the item, so "new" can't be mistaken for the item's condition. */
function badges(l: Listing): string {
  const st = sellerStats(l.owner, listings.values()); // the seller's whole profile, not just this listing
  const avg = st.avg;
  const lv = level(st.jobs, avg);
  const owner = users.get(l.owner);
  const who = lv === "New" ? "Seller: 🆕 new on Scoutly" : `Seller: ${LEVEL_ICON[lv]} ${lv}`;
  const stars = st.ratingCount ? `⭐ ${avg.toFixed(1)} (${st.ratingCount})` : "no ratings yet";
  const tick = owner?.pharmacy ? " · 💊 Licensed" : owner?.verified ? " · ✅ Verified" : "";
  return `${who} · ${stars}${tick}`;
}

/** Shortens at a word boundary: "Fuel saver available for…" not "…immediate purc…". */
function fitWords(t: string, max: number): string {
  const s = t.replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.5 ? cut.slice(0, at) : cut).replace(/[\s,.;:-]+$/, "")}…`;
}

function kmLabel(km: number): string {
  return `${km.toLocaleString("en-US")} km`;
}

/** Fits a carousel card: max 160 characters and 2 line breaks. */
function cardText(l: Listing): string {
  const cond = l.condition ? (l.condition === "new" ? "New" : "Pre-loved") : catName(l.category);
  const where = `📍 ${cityName(l.city)}${l.nationwide ? " · delivers anywhere" : ""}`;
  const head = l.mileageKm ? `${fitWords(l.title, 30)} · ${kmLabel(l.mileageKm)}` : fitWords(l.title, 44);
  // fit() would squash the line breaks, so each line is shortened on its own.
  return `${head}\n${fit(`${priceLabel(l)} · ${cond} · ${where}`, 56)}\n${fit(badges(l), 58)}`;
}

/** The listing's own photo, or a tidy Scoutly card for its category (never a big empty box). */
function cardImage(l: Listing): string {
  return l.photos[0] ?? demoPhoto(`ph-${getCategory(l.category) ? l.category : "other"}.jpg`);
}

/** Cars, houses and land must have at least one photo: buyers won't trust them without one. */
const PHOTO_REQUIRED = new Set(["cars", "property"]);

/** Confirms an action and stops. No "anything else?" question after every step. */
async function anythingElse(to: string, body: string): Promise<void> {
  const users_ = users.get(to);
  if (users_) users_.step = "MENU";
  await wa.sendText(to, `${body.replace(/\s*(\n\n)?Anything else[^?]*\?\s*$/i, "").trim()}\n\n_Type MENU any time._`);
}

function leadsFor(needId: string): Lead[] {
  return [...leads.values()].filter((l) => l.needId === needId);
}

function activeListingsOf(phone: string): Listing[] {
  return [...listings.values()].filter((l) => l.owner === phone && l.active && !l.sold);
}

/** Refuses illegal posts and tells the admin. True if refused. */
async function refusedAsBanned(u: User, text: string): Promise<boolean> {
  const word = bannedWord(text);
  if (!word) return false;
  u.draft = {};
  u.step = "MENU";
  track("post_refused", u.phone, { reason: "banned_word" });
  await wa.sendText(u.phone, `Sorry, we can't post that. ${env.APP_NAME} doesn't allow illegal goods or services. Type TERMS to see the rules.`);
  if (env.ADMIN_PHONE) await wa.sendText(env.ADMIN_PHONE, `🚫 *Post blocked* (word: "${word}")\nFrom: ${u.name ?? "?"} ${prettyPhone(u.phone)}\n"${fit(text, 200)}"`);
  return true;
}

// ---------------------------------------------------------------- entry point

/** When each number last wrote to us, including people who don't have a record yet (first message). */
const lastSeen = new Map<string, number>();

export async function handleIncoming(m: Incoming): Promise<void> {
  lastSeen.set(m.from, Date.now());
  const me = users.get(m.from);
  if (me) me.lastIn = Date.now();
  if (me?.banned && !isAdmin(m.from)) {
    if (!me.bannedToldAt || Date.now() - me.bannedToldAt > 24 * 3600_000) {
      me.bannedToldAt = Date.now();
      await wa.sendText(m.from, `Your ${env.APP_NAME} account has been suspended for breaking the rules, so we can't help with this. If you think this is a mistake, contact the ${env.APP_NAME} team.`);
    }
    return;
  }
  const delivered = me?.held?.length ? await deliverHeld(me) : 0;
  // The template's "Show me" button: the held updates are the answer. Nothing held (already seen) → the menu.
  if (m.kind === "reply" && m.id === "held:show") return delivered ? undefined : void (me ? await showMenu(me, "You're all caught up ✅") : undefined);
  if (isAdmin(m.from) && /^(stats|lookup|grant|verify|ads|products|add\s+\S|pharmacy\s+\+?\d|unpharmacy\s+\+?\d|shop\s+\+?\d|unshop\s+\+?\d|ban\s+\+?\d|unban\s+\+?\d|pause\s+o-\d|resume\s+o-\d|reply\s+\+?\d|prices?\s+\+?\d|move\s+[on0]-\d|templates\b|free\b|words?\b|unword\b)/i.test(textOf(m))) return adminCommand(m.from, textOf(m));
  if (isAdmin(m.from) && m.kind === "image" && /^\s*(add|photo)\b/i.test(m.caption ?? "")) return adminProductPhoto(m.from, m.mediaId, m.caption ?? "");
  if (isAdmin(m.from) && m.kind === "reply" && /^shop:(ok|no):\d+$/.test(m.id)) {
    const [, verdict, phone] = m.id.split(":");
    return reviewShop(m.from, phone ?? "", verdict === "ok");
  }
  if (isAdmin(m.from) && m.kind === "reply" && /^pharm:(ok|no):\d+$/.test(m.id)) {
    const [, verdict, phone] = m.id.split(":");
    return reviewPharmacy(m.from, phone ?? "", verdict === "ok");
  }
  if (m.kind === "text" && (await refusedInput(m.from, m.text))) return;
  return conversation(m);
}

/** Every typed message is checked first: no links, no code or JSON, no illegal goods, no medicines. */
async function refusedInput(phone: string, text: string): Promise<boolean> {
  const why = blockedReason(text);
  if (!why) return false;
  track("input_refused", phone, { reason: why.kind });
  const u = users.get(phone);
  switch (why.kind) {
    case "link":
      await wa.sendText(phone, `For everyone's safety, ${env.APP_NAME} doesn't accept links or web addresses. Please describe it in words instead.`);
      return true;
    case "contact":
      await wa.sendText(phone, `Please don't type phone numbers or emails here. ${env.APP_NAME} swaps numbers for you once both of you agree, so nobody sees your number before that.`);
      return true;
    case "code":
      await wa.sendText(phone, "Sorry, I can only read normal text. Please type your message in plain words.");
      return true;
    case "medicine": {
      // Searching for medicine is fine (we only show licensed pharmacies). Selling it is pharmacies only.
      const selling = u ? /^(SELL_|AD_|PROF_)/.test(u.step) || u.draft.mode === "sell" || u.draft.mode === "ad" : false;
      if (!selling || u?.pharmacy) return false;
      u!.draft = {};
      u!.step = "MENU";
      await wa.sendText(phone, `Only *licensed pharmacies* can sell medicines on ${env.APP_NAME}. If you're a pharmacy, type PHARMACY to apply.\n\nLooking for medicine? Type MENU and search for it, and we'll show you licensed pharmacies.`);
      if (env.ADMIN_PHONE) await wa.sendText(env.ADMIN_PHONE, `💊 *Medicine listing blocked* (word: "${why.word}")\nFrom: ${u?.name ?? "?"} ${prettyPhone(phone)}\n"${fit(text, 200)}"`);
      return true;
    }
    case "banned":
      if (u) { u.draft = {}; u.step = u.step.startsWith("ASK_") ? u.step : "MENU"; }
      await wa.sendText(phone, `Sorry, we can't accept that. ${env.APP_NAME} doesn't allow illegal goods or services. Type TERMS to see the rules.`);
      if (env.ADMIN_PHONE) await wa.sendText(env.ADMIN_PHONE, `🚫 *Blocked* (word: "${why.word}")\nFrom: ${u?.name ?? "?"} ${prettyPhone(phone)}\n"${fit(text, 200)}"`);
      return true;
  }
}

async function conversation(m: Incoming): Promise<void> {
  const to = m.from;
  const { u, timedOut } = user(to);
  const text = textOf(m);
  const id = replyId(m);

  if (timedOut) {
    u.step = "MENU";
    u.draft = {};
    await wa.sendText(to, "Your unfinished post timed out, so we've cleared it.");
  }

  // Free credits: only the welcome credits at sign-up (no weekly top-up since 28 Nov 2026).

  // ---- first contact: consent → name → city
  if (u.step === "ASK_CONSENT" && !u.waName) u.waName = tidyWaName(m.waName);
  if (u.step === "ASK_CONSENT") {
    if (id === "consent:yes") {
      console.log(`[CONSENT] ...${to.slice(-4)} agreed at ${new Date().toISOString()} (text v3: no-liability + no illegal goods)`);
      // A town named in their first message ("fridge in Bulawayo") isn't asked again.
      const town = u.firstAsk ? typedCity(u.firstAsk) : undefined;
      if (town) u.city = town.key;
      // Their WhatsApp name stands in for typing a name; we only ask when WhatsApp gives none.
      if (u.waName) {
        u.name = u.waName;
        return u.city ? finishSignup(u) : askCity(u);
      }
      u.step = "ASK_NAME";
      await wa.sendText(to, u.city ? "Thank you 🙏 What's your *first name*?" : "Thank you 🙏 What's your *first name and town*? e.g. _Sizwe, Bulawayo_");
      return;
    }
    if (id === "consent:no") return void (await wa.sendText(to, "No problem. We need this to connect you with people, so we can't continue without it. Type HI if you change your mind."));
    if (id === "terms") return showTerms(to);
    // Remember what they came for, so it happens straight after sign-up. Nothing is acted on before "I agree".
    if (!id && text) {
      if (u.firstAsk && /\b(?:(?:i'?m|i am|im)\s+(?:the one\s+)?(?:offering|selling|providing)|i offer|i sell|i provide|offering them|i do (?:it|this|them))\b/i.test(text)) u.firstAskIsOffer = true;
      else if (firstIntent(text)) {
        if (!u.firstAsk) u.firstAsk = clean(text, 300);
        else if ((u.moreAsks ?? []).length < 3 && clean(text, 300) !== u.firstAsk) u.moreAsks = [...(u.moreAsks ?? []), clean(text, 300)];
      }
    }
    if (u.consentShown && !id) {
      // Ruth, 6 Dec: don't repeat the whole welcome; say we've got it and point at the button.
      return void (await wa.sendButtons(to, `Got it 👍 We'll do that as soon as you tap *I agree*. (Our rules are in the message above.)`, [
        { id: "consent:yes", title: "I agree" },
        { id: "terms", title: "Read the rules" },
      ]));
    }
    u.consentShown = true;
    return askConsent(to, u.firstAsk ?? null, u.firstAskIsOffer);
  }
  if (u.step === "ASK_NAME") {
    if (!text) return void (await wa.sendText(to, "Please type your first name and town, e.g. _Sizwe, Bulawayo_."));
    const town = typedCity(text);
    u.name = clean(nameWithoutTown(text, town?.name ?? null), 30) || clean(text, 30);
    if (town) u.city = town.key;
    if (!u.city) return askCity(u);
    return finishSignup(u);
  }
  if (u.step === "ASK_CITY") {
    if (id.startsWith("citypage:")) return askCity(u, Number(id.slice(9)) || 0);
    const city = id.startsWith("city:") ? getCity(id.slice(5)) : text ? typedCity(text) : undefined;
    if (!city) return didntGetThat(u);
    const first = u.city === null;
    u.city = city.key;
    if (u.changingCity && u.draft.mode === "find") {
      u.changingCity = false;
      return findSummary(u);
    }
    u.changingCity = false;
    if (first) return finishSignup(u);
    return showMenu(u, `📍 Your town is now ${city.name}.`);
  }

  if (u.step === "ASK_ROLE" && id === "role:shop") {
    track("role_chosen", to, { role: "shop" });
    return askShopDetails(u);
  }
  if (u.step === "ASK_ROLE") {
    if (id === "role:sell") {
      track("role_chosen", to, { role: "seller" });
      return askQuickListing(u);
    }
    const next = id === "role:buy" ? "find" : id === "role:sell" ? "sell" : id === "role:both" ? "menu" : null;
    if (next === "find") {
      track("role_chosen", to, { role: "buyer" });
      u.draft = { mode: "find" };
      return askFindText(u);
    }
    if (next) {
      track("role_chosen", to, { role: next === "sell" ? "seller" : "both" });
      return startProfile(
        u,
        "Great 👍 First, a quick profile, so buyers know who they're dealing with before swapping numbers. It takes 1 minute.",
        next,
      );
    }
    if (GREETING.test(text)) return showMenu(u, `Hi ${u.name} 👋`);
    // Typed what they want instead of tapping a button: just do it.
    if (text && firstIntent(text) && firstIntent(text) !== "shop") {
      if (await refusedAsBanned(u, text)) return;
      u.step = "MENU";
      return quickFind(u, text);
    }
    return didntGetThat(u);
  }

  // ---- words that work anywhere (any capitals)
  if (GREETING.test(text)) {
    if (u.step === "BUY_WAIT") return waitingForPayment(to);
    return showMenu(u, `Hi ${u.name} 👋`);
  }
  if (/^help$/i.test(text)) return showHelp(u);
  if (/^(support|talk to (a )?(person|human|someone)|agent)$/i.test(text)) return askSupport(u);
  if (/^terms$/i.test(text)) return showTerms(to);
  if (/^credits?$/i.test(text)) return showCredits(u);
  if (/^stop$/i.test(text)) return stopAlerts(u);
  if (/^pharmacy$/i.test(text)) return askPharmacyDetails(u);
  if (/^shop$/i.test(text)) return askShopDetails(u);
  if (/^(market|marketplace|browse)$/i.test(text)) return showMarket(u, false);
  if (/^prices?$/i.test(text) && u.shop) return askShopPrices(u);
  if (/^prices?\b/i.test(text) && !u.shop && serviceListingsOf(u.phone).length) {
    const rest = text.replace(/^prices?\b[:\s]*/i, "").trim();
    if (!rest) return askTownPrices(u);
    if (parseTownPrices(rest, CITIES).length) return saveTownPrices(u, rest); // "prices of cement" stays a search
  }
  // An approved shop pasting several "product price" lines = a price update, wherever they are.
  if (sendsPrices(u) && u.step !== "SHOP_OFFER" && m.kind === "text" && (text.split(/\n/).filter((l) => parsePriceLine(l)).length >= 2 || text.split(/\n/).filter((l) => /=/.test(l)).length >= 2))
    return updateShopPrices(u, text.split(/\n/));
  if (m.kind === "document") {
    if (sendsPrices(u)) return updateShopPricesFromFile(u, m.mediaId, m.filename, m.mime);
    return void (await wa.sendText(to, "Thanks! Files are only used for shop price lists. Type SHOP if you'd like to list your shop's prices."));
  }

  // ---- a new request typed in the middle of something else ("looking for a generator" while we
  // wait for a budget or a button tap): act on it straight away instead of "didn't get that".
  if (m.kind === "text" && INTERRUPTIBLE.includes(u.step) && isFreshRequest(text)) {
    if (await refusedAsBanned(u, text)) return;
    track("fresh_request_midflow", to, { from: u.step });
    u.draft = {};
    u.step = "MENU";
    return quickFind(u, text);
  }

  // ---- photos
  if (m.kind === "image") {
    if (u.step === "PROF_PHOTO") return addProfilePhoto(u, m.mediaId);
    if (u.step === "SHOP_PHOTO") return addShopPhoto(u, m.mediaId);
    if (u.step === "SELL_PHOTOS") return addListingPhoto(u, m.mediaId);
    if (u.step === "AD_PHOTO") return addAdPhoto(u, m.mediaId);
    if (u.step === "QL_PHOTO") return quickPhoto(u, m.mediaId);
    if (u.city && u.name) return photoToListing(u, m.mediaId, m.caption ?? "");
    return void (await wa.sendText(to, "Nice photo! To show it to buyers, list your item: type MENU → Sell or offer."));
  }

  // ---- taps on cards and leads work from anywhere: those messages stay in the chat
  const [kind, a, b] = id.split(":");
  switch (kind) {
    case "int":
      return buyerInterested(u, a ?? "", b && b !== "-" ? b : null);
    case "sell":
      return sellerResponds(to, b ?? "", a === "yes");
    case "lead":
      return providerResponds(u, b ?? "", a === "yes");
    case "conn":
      return customerResponds(to, b ?? "", a === "yes");
    case "q":
      return showQuote(to, a ?? "");
    case "report":
      return reportLead(to, a ?? "");
    case "found":
      return foundIt(u, b ?? "", a === "yes");
    case "alert":
      return setAlert(u, b ?? "", a === "on");
    case "adtap":
      return adTapped(u, a ?? "");
    case "shopc":
      return showShopCard(u, a ?? "", b && b !== "-" ? b : null);
    case "shopget":
      return getShopNumber(u, a ?? "", b && b !== "-" ? b : null);
    case "askshops":
      return askAllShops(u, a ?? "");
    case "sreq":
      return shopRequestAnswer(u, b ?? "", a === "yes");
    case "ad":
      if (a === "ok" || a === "no") return reviewAd(to, b ?? "", a === "ok");
      break;
    case "ratepick":
      return askRatingFor(u, a ?? "");
    case "rating":
      return saveRating(u, a ?? "", Number(b));
    case "post":
      return showPost(u, a ?? "", b ?? "");
    case "rate":
      return pickWhoToRate(u, a ?? "");
    case "close":
      return closeMyNeed(u, a ?? "");
    case "sold":
      return markSold(u, a ?? "");
    case "pause":
    case "resume":
      return toggleListing(u, a ?? "", kind === "resume");
  }

  if (u.step === "BUY_WAIT") return waitingForPayment(to);

  if (id.startsWith("buy:")) return startBuy(u, id.slice(4));
  if (id.startsWith("edit:menu:")) return editMenu(u, id.slice(10));
  if (id.startsWith("shopkind:") && u.step === "SHOP_KIND" && SHOP_KINDS[id.slice(9) as ShopKind]) {
    u.shopKind = id.slice(9) as ShopKind;
    u.step = "SHOP_HOURS";
    return void (await prompt(u, () => wa.sendText(u.phone, `*Step 3 of 5:* What are *${u.shopApplication ?? "your shop"}*'s opening hours?\n\nFor example: _Mon to Sat 7am to 8pm, Sun 8am to 1pm_`)));
  }
  if (id.startsWith("shoparea:") && u.step === "SHOP_AREA" && SHOP_AREAS[id.slice(9) as ShopArea]) {
    u.shopArea = id.slice(9) as ShopArea;
    return askShopPhoto(u);
  }
  if (id === "support:new") return askSupport(u);
  if (id.startsWith("askrate:pick:")) return pickRatingRequest(u, id.slice(13));
  if (id.startsWith("askrate:")) return requestRating(u, id.slice(8));
  {
    const m = id.match(/^still:(yes|price|sold):(O-\d+)$/);
    if (m) return stillAnswer(u, m[2]!, m[1] as "yes" | "price" | "sold");
  }
  if (id === "mkt:any" || id === "mkt:town") return showMarket(u, id === "mkt:any");
  {
    const m = id.match(/^mkt:c:([a-z]+):([at]):(\d+)$/);
    if (m) return showMarketPage(u, m[1]!, m[2] === "a", Number(m[3]));
  }
  if (id.startsWith("cmp:p:")) return showProductPrices(u, id.slice(6));
  if (id.startsWith("cmp:shops:")) return listProductShops(u, id.slice(10));
  if (id.startsWith("cmp:shop:")) return showShopCard(u, id.slice(9), null); // number costs 1 credit, like every shop
  if (id === "cmp:post") return u.draft.text ? (u.draft.category ? createNeed(u) : askAnyCategory(u)) : showMenu(u, "Type what you're looking for.");
  {
    const m = id.match(/^edit:(budget|cat|any|here):(N-\d+)$/);
    if (m) return editSearch(u, m[2]!, m[1]!);
  }
  if (id === "prof:redo") return startProfile(u, "Okay, let's update your profile.");
  if (id === "offer:yes" || id === "offer:no") {
    const said = u.draft.text ?? "";
    track(id === "offer:yes" ? "offer_yes" : "offer_no", u.phone, {});
    if (id === "offer:yes") {
      u.draft = {};
      return startSell(u);
    }
    if (!said) return showMenu(u, "Type what you're looking for.");
    u.draft = {};
    u.offerHint = undefined;
    return quickFind(u, said, { skipChecks: true });
  }
  if (id === "adnew") return askKind(u, "ad");
  if (id.startsWith("menu:")) {
    u.draft = {};
    switch (id) {
      case "menu:main":
        return showMenu(u, "Main menu");
      case "menu:find":
        u.draft = { mode: "find" };
        return askFindText(u);
      case "menu:market":
        return showMarket(u, false);
      case "menu:sell":
        return askQuickListing(u);
      case "menu:posts":
        return showPosts(u);
      case "menu:profile":
        return showProfile(u);
      case "menu:credits":
        return showCredits(u);
      case "menu:ads":
        return showAdvertise(u);
      case "menu:city":
        u.changingCity = true;
        return askCity(u);
      case "menu:support":
        return askSupport(u);
      case "menu:help":
        return showHelp(u);
    }
  }

  switch (u.step) {
    case "MENU": {
      // Typing straight away = "I'm looking for this".
      if (text.length >= 3) {
        if (await refusedAsBanned(u, text)) return;
        return quickFind(u, text);
      }
      return didntGetThat(u);
    }

    // ---- shops
    case "SUPPORT_MSG": {
      if (!text) return void (await wa.sendText(to, "Please type your question as a message."));
      return sendSupport(u, text);
    }
    case "STILL_PRICE": {
      const l = listings.get(u.draft.listingId ?? "");
      const cents = parseDollars(text);
      if (!l || l.owner !== u.phone) return showMenu(u, "Main menu");
      if (cents === null) return void (await wa.sendText(to, "Type the new price in US dollars, e.g. *250*."));
      l.priceCents = cents;
      l.priceText = null;
      confirmStill(l);
      return anythingElse(to, `✅ New price saved: *${fit(l.title, 40)}* is now ${priceLabel(l)}. It stays live for another 14 days.`);
    }
    case "SHOP_DETAILS": {
      const name = clean(text, 40);
      if (name.length < 3) return void (await wa.sendText(to, "What's your shop called? Just the name, e.g. _Tino's Superette_."));
      u.shopApplication = name;
      u.step = "SHOP_KIND";
      return void (await askShopKind(u));
    }
    case "SHOP_KIND": {
      return void (await askShopKind(u));
    }
    case "SHOP_HOURS": {
      if (text.length < 3) return void (await wa.sendText(to, "Please send your opening hours, e.g. _Mon to Sat 7am to 8pm_."));
      u.shopHours = clean(text, 120);
      u.step = "SHOP_AREA";
      return void (await askShopArea(u));
    }
    case "SHOP_AREA": {
      return void (await askShopArea(u));
    }
    case "SHOP_PHOTO": {
      return void (await wa.sendText(to, "Please send a *photo* of your shop front or logo (tap 📎 or 📷). We need it before we can check your shop. Type MENU to do it later."));
    }
    case "SHOP_PRICES": {
      return updateShopPrices(u, text.split(/\n/));
    }

    // ---- pharmacy application
    case "PHARM_DETAILS": {
      if (text.length < 25) return void (await wa.sendText(to, "Please send all the details in one message: pharmacy name, physical address, MCAZ premises licence number, and the responsible pharmacist's name."));
      u.pharmacyApplication = clean(text, 400);
      u.step = "MENU";
      track("pharmacy_applied", to, {});
      await wa.sendText(to, "Thank you 🙏 We'll check your licence and reply here, usually within 1–2 working days.");
      if (env.ADMIN_PHONE)
        await wa.sendButtons(env.ADMIN_PHONE, `💊 *Pharmacy application*\nFrom: ${nameOf(to)} ${prettyPhone(to)}\n\n"${u.pharmacyApplication}"\n\nCheck the licence with MCAZ before approving.`, [
          { id: `pharm:ok:${to}`, title: "Approve" },
          { id: `pharm:no:${to}`, title: "Reject" },
        ]);
      return;
    }

    // ---- seller profile
    case "PROF_NAME": {
      const name = id === "prof:usename" ? u.name ?? "" : text;
      if (name.length < 2) return didntGetThat(u);
      if (await refusedAsBanned(u, name)) return;
      u.draft.profile = { ...u.draft.profile, name: clean(name, 40) };
      setDisplayName(u, clean(name, 40)); // listings show the new name straight away (Ruth, 6 Dec)
      return askProfileAbout(u);
    }
    case "PROF_ABOUT": {
      const suggest = freshOfferHint(u)?.about;
      if (id === "prof:aboutai" && suggest) {
        track("ai_about_used", u.phone, {});
        u.draft.profile = { ...u.draft.profile, about: suggest };
        keepProfileSoFar(u);
        return askProfilePhoto(u);
      }
      if (text.length < 15) return void (await wa.sendText(to, "Please write a bit more (at least one full sentence), so buyers know what you do."));
      if (await refusedAsBanned(u, text)) return;
      u.draft.profile = { ...u.draft.profile, about: clean(text, 200) };
      keepProfileSoFar(u);
      return askProfilePhoto(u);
    }
    case "PROF_PHOTO": {
      if (id === "prof:skipphoto") {
        track("profile_photo_skipped", to, {});
        return saveProfile(u);
      }
      if (text && /\b(?:redo|back|change|edit|go back)\b/i.test(text) && text.length < 60) return askProfileAbout(u);
      if (text.length >= 15) {
        // They typed a better description here: keep it (Ruth typed hers at the photo step).
        if (await refusedAsBanned(u, text)) return;
        u.draft.profile = { ...u.draft.profile, about: clean(text.replace(/\s*use this instead\s*$/i, ""), 300) };
        keepProfileSoFar(u);
        return prompt(u, () =>
          wa.sendButtons(to, `✅ Description updated:\n_${fit(u.draft.profile?.about ?? "", 300)}_\n\nNow send a photo, or skip it for now.`, [{ id: "prof:skipphoto", title: "Skip photo" }]),
        );
      }
      return prompt(u, () => wa.sendButtons(to, "Send a *photo* (tap 📎 or 📷), or skip it for now.", [{ id: "prof:skipphoto", title: "Skip photo" }]));
    }
    case "PROF_CONFIRM": {
      if (id === "prof:ok") return saveProfile(u);
      if (id === "prof:photo") return askProfilePhoto(u);
      if (id === "prof:edit") return startProfile(u, "Okay, let's go through it again.");
      return didntGetThat(u);
    }

    case "CAT_KIND": {
      if (id !== "kind:item" && id !== "kind:service") return didntGetThat(u);
      u.draft.kind = id === "kind:item" ? "item" : "service";
      return askCategory(u);
    }

    case "CAT_PICK": {
      if (id === "cat:more" || id.startsWith("cat:more:")) return askAnyCategory(u, true, Number(id.split(":")[2] ?? 0) || 0);
      if (id.startsWith("catpage:")) return askCategory(u, Number(id.slice(8)) || 0);
      const cat = id.startsWith("cat:") ? getCategory(id.slice(4)) : undefined;
      if (!cat) return didntGetThat(u);
      if (cat.pharmacyOnly && (u.draft.mode === "sell" || u.draft.mode === "ad") && !u.pharmacy) {
        u.draft = {};
        u.step = "MENU";
        return void (await wa.sendText(to, `Only *licensed pharmacies* can list medicines on ${env.APP_NAME}. If you're a pharmacy, type PHARMACY to apply. Type MENU to do something else.`));
      }
      u.draft.category = cat.key;
      u.draft.kind = cat.kind;
      if (u.draft.mode === "sell") return cat.kind === "item" ? askSellTitle(u) : askSellDesc(u);
      if (u.draft.mode === "ad") return askAdText(u);
      return u.draft.text ? createNeed(u) : askFindText(u);
    }

    // ---- find
    // ---- one-message listing
    case "QL_TEXT": {
      if (id === "qlsteps") return startSell(u);
      if (text.length < 3) return didntGetThat(u);
      if (await refusedAsBanned(u, text)) return;
      const photos = u.draft.photos ?? [];
      const read = await readMessage(text, aiCategories(), CITIES);
      if (read && (await startQuickListing(u, text, read, photos[0]))) return;
      await wa.sendText(to, "Let's do it step by step.");
      return startSell(u);
    }
    case "QL_PRICE": {
      const cents = parseDollars(text);
      if (cents === null) return void (await wa.sendText(to, "Type the price in US dollars, e.g. *120*."));
      u.draft.priceCents = cents;
      return quickNext(u);
    }
    case "QL_PHOTO": {
      if (id === "ql:nophoto" && !PHOTO_REQUIRED.has(u.draft.category ?? "")) return quickPreview(u);
      return void (await wa.sendText(to, "📷 Send one photo (tap 📎 or 📷)."));
    }
    case "QL_CONFIRM": {
      if (id === "ql:post") {
        u.draft.nationwide = u.draft.nationwide ?? false;
        const hadProfile = Boolean(u.profile);
        const hint = u.offerHint;
        await createListing(u);
        if (!hadProfile && hint) u.offerHint = { ...hint, at: Date.now() }; // so "My profile" can suggest their about line
        if (!hadProfile || !u.profile?.photo)
          await wa.sendButtons(to, `🪪 *One more thing (optional):* add your photo and a line about you. Buyers trust sellers with a face, so you get more replies.`, [{ id: "menu:profile", title: "🪪 Add my profile" }]);
        return;
      }
      if (id === "ql:update" && u.draft.replaceId) {
        const l = listings.get(u.draft.replaceId);
        if (l && l.owner === u.phone) {
          if (u.draft.text) l.text = u.draft.text;
          if (u.draft.priceText) l.priceText = u.draft.priceText;
          if (u.draft.photos?.length) l.photos = u.draft.photos;
          l.confirmedAt = Date.now();
          track("listing_updated", to, { id: l.id, via: "quick" });
          return showMenu(u, `✅ Updated your listing (${l.id}). Matching jobs keep coming to you here.`);
        }
      }
      if (id === "ql:edit") {
        track("quick_listing_edit", to, {});
        return u.draft.kind === "item" ? askSellTitle(u) : askSellDesc(u);
      }
      if (id === "ql:cancel") return showMenu(u, "Okay, nothing was listed.");
      return didntGetThat(u);
    }
    case "OFFER_CAT": {
      if (id === "offcat:yes" && u.draft.category) {
        track("offer_category_confirmed", u.phone, { category: u.draft.category });
        return u.draft.kind === "item" ? askSellTitle(u) : askSellDesc(u);
      }
      if (id === "offcat:change") {
        if (u.offerHint) u.offerHint.category = null;
        u.draft = {};
        return askKind(u, "sell");
      }
      return didntGetThat(u);
    }
    case "OFFER_CHECK": {
      // Typed instead of tapping: treat it as a fresh message.
      if (text.length >= 3) {
        if (await refusedAsBanned(u, text)) return;
        u.draft = {};
        return quickFind(u, text);
      }
      return didntGetThat(u);
    }
    case "FIND_TEXT": {
      if (text.length < 3) return void (await wa.sendText(to, "Please describe it in a few words."));
      if (await refusedAsBanned(u, text)) return;
      return quickFind(u, text);
    }
    case "FIND_BUDGET": {
      if (id === "budget:skip") {
        u.draft.budgetText = null;
        u.draft.budgetCents = null;
      } else if (text) {
        u.draft.budgetText = clean(text, 40);
        u.draft.budgetCents = parseDollars(text);
      } else return didntGetThat(u);
      if (u.draft.editing) return createNeed(u);
      return askWhen(u);
    }
    case "QUICK_BUDGET": {
      const picked: Record<string, number | null> = { "qb:100": 10_000, "qb:300": 30_000, "qb:more": null, "qb:skip": null };
      if (id in picked) {
        u.draft.budgetCents = picked[id] ?? null;
        u.draft.budgetText = u.draft.budgetCents === null ? null : dollars(u.draft.budgetCents);
      } else {
        const cents = parseDollars(text);
        if (cents === null) return didntGetThat(u);
        u.draft.budgetCents = cents;
        u.draft.budgetText = dollars(cents);
      }
      return createNeed(u);
    }
    case "SVC_PRICES": {
      if (!text) return didntGetThat(u);
      return saveTownPrices(u, text);
    }
    case "SHOP_OFFER": {
      if (text.length < 3) return void (await wa.sendText(to, "Please type what you have and the price in one message, e.g. _Samsung A15 128GB, new, $150_."));
      if (await refusedAsBanned(u, text)) return;
      return sendShopOffer(u, clean(text, 200));
    }
    case "FIND_WHEN": {
      const when = id.startsWith("when:") ? (id.slice(5) as WhenKey) : null;
      if (!when || !(when in WHEN_LABEL)) return didntGetThat(u);
      u.draft.when = when;
      u.draft.whenText = null;
      if (when === "date") {
        u.step = "FIND_DATE";
        return prompt(u, () => wa.sendText(to, "Type the date and time, e.g. _Sat 20 Dec, 2pm_"));
      }
      return askWhere(u);
    }
    case "FIND_DATE": {
      if (!text) return didntGetThat(u);
      u.draft.whenText = clean(text, 40);
      return askWhere(u);
    }
    case "FIND_WHERE": {
      if (id !== "where:city" && id !== "where:any") return didntGetThat(u);
      u.draft.anywhere = id === "where:any";
      return findSummary(u);
    }
    case "FIND_CONFIRM": {
      if (id === "need:post") return createNeed(u);
      if (id === "need:cancel") return showMenu(u, "Okay, nothing was posted.");
      return didntGetThat(u);
    }

    // ---- sell
    case "SELL_TITLE": {
      if (text.length < 3) return void (await wa.sendText(to, "Please name it in a few words."));
      if (await refusedAsBanned(u, text)) return;
      if (u.draft.category === "cars" && !/\b(19[5-9]\d|20[0-4]\d)\b/.test(text))
        return void (await wa.sendText(to, "Please include the *year*, e.g. _2014 Honda Fit_ or _Toyota Vitz 2010_. Car buyers compare by year first."));
      u.draft.title = clean(text, 60);
      if (u.draft.category === "cars") return askMileage(u);
      return askSellDesc(u);
    }
    case "SELL_MILEAGE": {
      if (id === "km:skip") u.draft.mileageKm = null;
      else {
        const m = text.toLowerCase().replace(/[, ]/g, "").match(/^(\d+(?:\.\d+)?)(k)?(km|kms)?$/);
        if (!m) return void (await wa.sendText(to, "Type the mileage as a number, e.g. *98000* or *98k*."));
        const km = Math.round(Number(m[1]) * (m[2] ? 1000 : 1));
        if (!Number.isFinite(km) || km < 0 || km > 2_000_000) return void (await wa.sendText(to, "That mileage doesn't look right. Type it like *98000*."));
        u.draft.mileageKm = km;
      }
      return askSellDesc(u);
    }
    case "SELL_DESC": {
      const suggest = freshOfferHint(u)?.about;
      if (id === "desc:ai" && suggest) u.draft.text = clean(suggest, 300);
      else if (id === "desc:skip" && u.draft.kind === "item") u.draft.text = "";
      else if (text.length >= 4) {
        if (await refusedAsBanned(u, text)) return;
        u.draft.text = clean(text, 300);
      } else return void (await wa.sendText(to, "Please describe it in a sentence or two."));
      return u.draft.kind === "item" ? askCondition(u) : askPrice(u);
    }
    case "SELL_COND": {
      const cond = id.startsWith("cond:") ? (id.slice(5) as Condition) : null;
      if (!cond || !(cond in CONDITION_LABEL)) return didntGetThat(u);
      u.draft.condition = cond;
      return askPrice(u);
    }
    case "SELL_PRICE": {
      if (u.draft.kind === "item") {
        const cents = parseDollars(text);
        if (cents === null) return void (await wa.sendText(to, "Type the price in US dollars, e.g. *520*."));
        u.draft.priceCents = cents;
        u.draft.priceText = null;
      } else if (id === "price:skip") {
        u.draft.priceText = null;
        u.draft.townPrices = null;
      } else if (text) {
        const towns = parseTownPrices(text, CITIES);
        u.draft.townPrices = towns.length ? towns : null;
        u.draft.priceText = towns.length ? (priceForTown(towns, u.city, u.city) ?? towns[0]!).text : clean(text, 40);
      } else return didntGetThat(u);
      return askPhotos(u);
    }
    case "SELL_PHOTOS": {
      if (id === "photos:done" || id === "photos:skip") {
        if (PHOTO_REQUIRED.has(u.draft.category ?? "") && !(u.draft.photos?.length ?? 0))
          return void (await wa.sendText(to, `📸 ${catName(u.draft.category ?? "")} need at least *1 photo*. Buyers don't trust these listings without one. Send a photo now (tap 📎 or 📷).`));
        return askCover(u);
      }
      return didntGetThat(u);
    }
    case "SELL_COVER": {
      if (id !== "cover:city" && id !== "cover:all") return didntGetThat(u);
      u.draft.nationwide = id === "cover:all";
      return sellSummary(u);
    }
    case "SELL_CONFIRM": {
      if (id === "list:post") return createListing(u);
      if (id === "list:cancel") return showMenu(u, "Okay, nothing was listed.");
      return didntGetThat(u);
    }

    // ---- quote
    case "QUOTE_TEXT": {
      if (id === "quote:skip") return submitQuote(u, null);
      if (text) return submitQuote(u, clean(text, 80));
      return didntGetThat(u);
    }

    // ---- advertise
    case "AD_TEXT": {
      if (text.length < 5) return void (await wa.sendText(to, "Please write your ad in a sentence."));
      if (await refusedAsBanned(u, text)) return;
      u.draft.text = clean(text, 120);
      u.draft.photos = [];
      u.step = "AD_PHOTO";
      return prompt(u, () =>
        wa.sendButtons(to, "Send one photo for your ad (your shop, product or logo). Ads with a photo get far more taps.", [{ id: "photos:skip", title: "No photo" }]),
      );
    }
    case "AD_PHOTO": {
      if (id === "photos:skip") return askAdWhere(u);
      return didntGetThat(u);
    }
    case "AD_WHERE": {
      if (id !== "where:city" && id !== "where:any") return didntGetThat(u);
      u.draft.anywhere = id === "where:any";
      return adSummary(u);
    }
    case "AD_CONFIRM": {
      if (id === "ad:submit") return submitAd(u);
      if (id === "ad:cancel") return showMenu(u, "Okay, no ad was created.");
      return didntGetThat(u);
    }

    // ---- buying credits
    case "BUY_PAYER": {
      if (id === "pay:self") {
        const own = toLocalNumber(to);
        if (!networkMatches(own, "ecocash")) return askOtherNumber(u, "This number isn't on EcoCash.");
        return beginPurchase(u, own);
      }
      if (id === "pay:other") return askOtherNumber(u);
      return didntGetThat(u);
    }
    case "BUY_OTHER_NUMBER": {
      const number = normalizeZwMobile(text);
      if (!number) return void (await wa.sendText(to, "That doesn't look like a Zimbabwe mobile number. Please type it like 0771 234 567."));
      if (!networkMatches(number, "ecocash")) return void (await wa.sendText(to, "EcoCash numbers start with 077 or 078. Please type an EcoCash number."));
      return beginPurchase(u, number);
    }
  }
  return didntGetThat(u);
}

// ---------------------------------------------------------------- onboarding & menu

async function askConsent(to: string, firstAsk: string | null = null, isOffer = false): Promise<void> {
  const intent = firstAsk ? (isOffer ? "sell" : firstIntent(firstAsk)) : null;
  const goal =
    intent === "find" ? `Let's find *${fit(subjectOf(firstAsk ?? ""), 50)}* for you. Tap *I agree* to see who has it.\n\n`
    : intent === "sell" ? `Let's get your *${fit(offerSubject(firstAsk ?? ""), 50)}* listed, in 2 quick steps. Tap *I agree* to start.\n\n`
    : intent === "shop" ? "Let's put your shop on Scoutly.\n\n"
    : "";
  // People who just said "Hi" see how to type a request, so the next message can do everything at once.
  const how = intent ? "" : `💡 *Say it all in one message*, e.g.\n• _Fridge in Bulawayo, under $200_\n• _Selling my Defy fridge, $120_\n\n`;
  await wa.sendButtons(
    to,
    `👋 Welcome to *${env.APP_NAME}*.\n\n${goal}Tell us what you're looking for and we'll show you who's selling it: cars, fridges, carpenters, mechanics and more. Or sell your own things and services.\n\n${how}By tapping *I agree* you agree that:\n• we store your name, town, profile and posts\n• we share your phone number with another person *only when you both agree* to swap numbers, and never before\n• no illegal goods or services are allowed\n• ${env.APP_NAME} only connects people. We aren't part of any deal and aren't responsible for it.`,
    [
      { id: "consent:yes", title: "I agree" },
      { id: "terms", title: "Read the rules" },
      { id: "consent:no", title: "No thanks" },
    ],
  );
}

/** The "How it works" message: what Scoutly does, how a swap works, and exactly how credits work. */
function HOW_IT_WORKS(): string {
  const bundles = BUNDLES.map((b) => `${formatUsd(b.cents).replace(".00", "")} = ${b.credits} credits`).join(" · ");
  return [
    `*How ${env.APP_NAME} works*`,
    `🔎 *Looking for something?* Type it in one message, e.g. _"pre-loved fridge under $100"_ or _"plumber this week"_. We show you who has it, cheapest first. For services, providers send you quotes to compare.`,
    `🏷️ *Selling or offering a service?* List it once with photos. People looking for it are sent to you. No more posting in groups and hoping.`,
    `🤝 *How a swap works*\n1. You tap *I'm interested* on something (or someone is interested in yours).\n2. The other person sees your name, town and what you're after. *Never your number.*\n3. Only if they say *yes* do you both get each other's number and a chat link.`,
    freeSwaps
      ? `💳 *It's free right now*\n• Searching, listing and swapping numbers are all *free*.\n• Numbers are only swapped when *both people agree*.`
      : `💳 *How credits work*\n• *1 credit = 1 number swap.* Both people use 1 credit each.\n• Searching, posting, listing and looking are *free*.\n• When you tap *I'm interested*, 1 credit goes *on hold*. It isn't spent yet.\n• It's only used if the swap happens. If they say no, don't reply in 48 hours, or it's already sold, *you get it back*.\n• *Free credits:* you get ${WELCOME_CREDITS} when you join, and they don't expire.\n• *Bought credits never expire* either, and we use your free ones first.\n• Need more? ${bundles}, paid with EcoCash or OneMoney.\n• Type *CREDITS* to see your balance.`,
    `🔒 *Your number:* by using ${env.APP_NAME} you agree that we share your phone number with another person *only when you both agree* to swap. Never before.`,
    `Type MENU, TERMS or STOP (alerts off) any time.`,
    LIABILITY,
  ].join("\n\n");
}

async function showTerms(to: string): Promise<void> {
  await wa.sendText(
    to,
    `*${env.APP_NAME} rules*\n\n1. ${env.APP_NAME} only connects buyers and sellers. We don't sell, deliver or guarantee anything, and we aren't responsible for any deal, payment or item.\n2. No illegal goods or services, e.g. drugs, weapons, stolen goods, fake documents, counterfeit goods or protected wildlife. Posts like these are blocked and accounts removed.\n3. Be honest about items and prices. Listings with 3 confirmed reports are paused.\n4. By using ${env.APP_NAME} you consent to us sharing your phone number with another user *only after you both agree* to swap numbers. We never show it in listings, searches or profiles before that.\n5. ${freeSwaps ? "Searching, listing and swapping numbers are free right now." : "A swap uses 1 credit from each side. Credits are only used when a swap actually happens; credits on hold come back if it doesn't. Searching, posting and listing are free."}\n6. Stay safe: meet in public, check the item or work, and never pay a deposit before you've seen it.\n\nType MENU to continue.`,
  );
}

/** Town list in pages of 9 plus "More towns" (a WhatsApp list holds 10 rows). Typing the town's name also works. */
async function askCity(u: User, page = 0): Promise<void> {
  u.step = "ASK_CITY";
  const all = CITIES.map((c) => ({ id: `city:${c.key}`, title: c.name }));
  const pages = all.length <= 10 ? 1 : Math.ceil(all.length / 9);
  const pg = Math.min(Math.max(0, page), pages - 1);
  const rows: { id: string; title: string; description?: string }[] = pages === 1 ? all : all.slice(pg * 9, pg * 9 + 9);
  if (pages > 1) rows.push({ id: `citypage:${(pg + 1) % pages}`, title: pg + 1 < pages ? "➕ More towns" : "↩️ Back to start", description: `Page ${pg + 1} of ${pages}` });
  await prompt(u, () =>
    wa.sendList(u.phone, "Which town are you in? We show you people nearby first. You can also type it.", "Pick town", rows, "Towns"),
  );
}

/** "gwanda", "I'm in Plumtree": a typed town name, so nobody has to page through the list. */
function typedCity(text: string): (typeof CITIES)[number] | undefined {
  const t = text.toLowerCase();
  return CITIES.find((c) => c.key !== "other" && new RegExp(`\\b${c.name.toLowerCase()}\\b`).test(t));
}

// ---------------------------------------------------------------- buyer or seller + seller profile

async function askRole(u: User): Promise<void> {
  u.step = "ASK_ROLE";
  await prompt(u, () =>
    wa.sendButtons(
      u.phone,
      `Welcome to ${env.APP_NAME}, ${u.name} 👋 ${freeSwaps ? "🎁 Everything is free right now." : `🎁 You have ${WELCOME_CREDITS} free credits.`}\n\nWhat brings you here?\n\n🔎 *Buying:* tell us what you need and see who's selling it.\n🏷️ *Selling:* list items or services once and buyers come to you.\n🏪 *Shop owner:* send your prices and shoppers comparing prices find you.\n\n${QUICK_HINT}`,
      [
        { id: "role:buy", title: "🔎 I'm buying" },
        { id: "role:sell", title: "🏷️ I'm selling" },
        { id: "role:shop", title: "🏪 I own a shop" },
      ],
    ),
  );
}

/** Steps that wait for a tap or a short answer (budget, price, yes/no). A clearly new request typed here is acted on. */
const INTERRUPTIBLE: Step[] = [
  "OFFER_CAT", "QL_PRICE", "QL_PHOTO", "QL_CONFIRM", "PROF_PHOTO", "PROF_CONFIRM", "CAT_KIND", "CAT_PICK",
  "FIND_BUDGET", "QUICK_BUDGET", "FIND_WHEN", "FIND_DATE", "FIND_WHERE", "FIND_CONFIRM",
  "SELL_MILEAGE", "SELL_COND", "SELL_PRICE", "SELL_PHOTOS", "SELL_COVER", "SELL_CONFIRM",
  "STILL_PRICE", "AD_WHERE", "AD_CONFIRM", "BUY_PAYER",
];

/** What a new person's first message is asking for. Greetings and one-word messages: nothing (they get the usual question). */
/** "I offer accounting services" → "accounting services"; "Selling my fridge, $120" → "fridge, $120". */
function offerSubject(text: string): string {
  const s = text
    .replace(/^(?:hi|hie|hello|hey|good (?:morning|afternoon|evening))?[\s,.!]*/i, "")
    .replace(/^(?:(?:i|we)\s+(?:do|offer|provide|sell|make|bake|cook|supply|rent out|hire out|speciali[sz]e in)|(?:i am|i'm|im)\s+(?:selling|offering)|selling|for sale:?)\s+/i, "")
    .replace(/^(?:my|our|a|an)\s+/i, "")
    .trim();
  return s || "listing";
}

function firstIntent(text: string): "find" | "sell" | "shop" | null {
  const t = text.trim();
  if (t.length < 3 || GREETING.test(t) || /^(hi|hie|hello|hey)\s+from\s+scoutly/i.test(t) || /^(ok|okay|yes|no|help|terms|menu)\W*$/i.test(t)) return null;
  if (/^shop$/i.test(t) || /\b(i own a shop|my shop|register (my )?shop)\b/i.test(t)) return "shop";
  if (/\b(sell|selling|for sale|ndiri kutengesa|ndinotengesa|ngiyathengisa|ngithengisa)\b/i.test(t) || OFFER_LIKE.test(t)) return "sell"; // "I offer accounting services" too
  return t.split(/\s+/).length >= 2 || understand(t, CITIES).category ? "find" : null;
}

/** "Sizwe, Bulawayo" / "I'm Sizwe from Gwanda" → "Sizwe". */
function nameWithoutTown(text: string, town: string | null): string {
  let t = text;
  if (town) t = t.replace(new RegExp(`\\b${town}\\b`, "i"), " ");
  t = t.replace(/\b(my name is|i am|i'm|im|this is|from|in|stay|staying|live|living|at)\b/gi, " ").replace(/[,;.!\-]+/g, " ");
  return t.trim().split(/\s+/).slice(0, 2).join(" ");
}

/** End of sign-up (consent, name, town done): free credits, then straight to what they came for. */
async function finishSignup(u: User): Promise<void> {
  ledger.welcome(u.phone, WELCOME_CREDITS);
  u.lastWeekly = weekKey(); // sign-up week is covered by the welcome credits
  track("signed_up", u.phone, { city: u.city ?? "", via: u.firstAsk ? "first_message" : "menu" });
  const ask = u.firstAsk ?? null;
  const intent = ask ? (u.firstAskIsOffer ? "sell" : firstIntent(ask)) : null;
  const more = u.moreAsks ?? [];
  u.firstAsk = null;
  u.moreAsks = [];
  // Searches first, the listing last, so its "Post it" preview is the last thing on screen.
  if (more.length) {
    await wa.sendText(u.phone, freeSwaps ? `🎁 Welcome, ${u.name}! Everything on ${env.APP_NAME} is free right now. Here's what you asked for 👇` : `🎁 Welcome, ${u.name}! You have ${WELCOME_CREDITS} free credits. Here's what you asked for 👇`);
    const all = [...(intent === "sell" ? [] : ask ? [ask] : []), ...more];
    for (const a of all) {
      if (await refusedAsBanned(u, a)) continue;
      u.step = "MENU";
      u.draft = {};
      await quickFind(u, a);
    }
    if (intent === "sell" && ask) {
      u.step = "MENU";
      u.draft = {};
      if (u.firstAskIsOffer && !OFFER_LIKE.test(ask)) return quickFind(u, `I offer ${ask}`);
      return quickFind(u, ask);
    }
    return;
  }
  const credit = freeSwaps
    ? `🎁 Welcome, ${u.name}! Everything on ${env.APP_NAME} is free right now: searching, listing and swapping numbers. Numbers are only swapped when both sides agree.`
    : `🎁 Welcome, ${u.name}! You have ${WELCOME_CREDITS} free credits. Searching and listing are free; a number swap uses 1 credit, only when both sides agree.`;
  if (intent === "find" && ask) {
    if (await refusedAsBanned(u, ask)) return;
    await wa.sendText(u.phone, `${credit}\n\nNow, your search 👇`);
    u.step = "MENU";
    return quickFind(u, ask);
  }
  if (intent === "sell" && ask) {
    track("role_chosen", u.phone, { role: "seller" });
    if (await refusedAsBanned(u, ask)) return;
    await wa.sendText(u.phone, `${credit}\n\nNow, your listing 👇`);
    u.step = "MENU";
    if (u.firstAskIsOffer && !OFFER_LIKE.test(ask)) return quickFind(u, `I offer ${ask}`);
    return quickFind(u, ask);
  }
  if (intent === "shop") {
    track("role_chosen", u.phone, { role: "shop" });
    await wa.sendText(u.phone, credit);
    return askShopDetails(u);
  }
  return askRole(u);
}

async function startProfile(u: User, intro: string, next: Draft["next"] = "menu"): Promise<void> {
  u.draft = { profile: {}, next };
  u.step = "PROF_NAME";
  const buttons = u.name ? [{ id: "prof:usename", title: fit(`Use "${u.name}"`, 20) }] : [];
  await wa.sendText(u.phone, intro);
  await prompt(u, () =>
    buttons.length
      ? wa.sendButtons(u.phone, "*Step 1 of 3:* What name should people see?\n\nType your business name (e.g. _Sipho Painters_) or tap below to use your own name.", buttons)
      : wa.sendText(u.phone, "*Step 1 of 3:* What name should people see? Type your business name or your own name."),
  );
}

async function askProfileAbout(u: User): Promise<void> {
  u.step = "PROF_ABOUT";
  const suggest = freshOfferHint(u)?.about;
  if (suggest)
    return prompt(u, () =>
      wa.sendButtons(u.phone, `*Step 2 of 3:* Tell people about yourself in one or two sentences.\n\nFrom what you told us, how about:\n_${suggest}_\n\nTap *Use this*, or type your own.`, [{ id: "prof:aboutai", title: "✅ Use this" }]),
    );
  await prompt(u, () =>
    wa.sendText(
      u.phone,
      "*Step 2 of 3:* Tell people about yourself in one or two sentences: what you do, or what you sell or offer.\n\nFor example: _Used cars and pickups, all papers in order. Based in Bulawayo, delivery anywhere in Zim._ or _Teacher in Bulawayo, buying for my family._",
    ),
  );
}

async function askProfilePhoto(u: User): Promise<void> {
  u.step = "PROF_PHOTO";
  await prompt(u, () =>
    wa.sendButtons(
      u.phone,
      "*Step 3 of 3 (optional):* Send a profile photo 📸\n\nA clear photo of you, your logo, your shop front or your work. People trust profiles with a real photo, so you get far more swaps.\n\nTap 📎 or 📷 to send it.",
      [{ id: "prof:skipphoto", title: "Skip photo" }],
    ),
  );
}

/** First profile: keep name and about as soon as they're typed, so leaving at the photo step loses nothing. */
function keepProfileSoFar(u: User): void {
  const p = u.draft.profile;
  if (!p?.name || !p.about) return;
  if (u.profile === null) u.draft.firstProfile = true;
  if (u.profile === null || u.draft.firstProfile) u.profile = { name: p.name, about: p.about, photo: u.profile?.photo ?? "" };
}

/** The name people see: on their profile and on their service listings ("ruththefirst · …" → "Ruth · …"). */
function setDisplayName(u: User, name: string): void {
  const old = u.name;
  if (!name || name === old) return;
  for (const l of listings.values()) if (l.owner === u.phone && old && l.title.startsWith(`${old} · `)) l.title = `${name} · ${l.title.slice(old.length + 3)}`;
  u.name = name;
}

async function addProfilePhoto(u: User, mediaId: string): Promise<void> {
  const link = await savePhoto(mediaId);
  if (!link) return void (await wa.sendText(u.phone, "Sorry, that photo didn't come through. Please send it again."));
  u.draft.profile = { ...u.draft.profile, photo: link };
  return previewProfile(u);
}

function profileCard(u: User, p: Profile): string {
  const st = sellerStats(u.phone, listings.values());
  const rating = st.ratingCount ? `⭐ ${st.avg.toFixed(1)} (${st.ratingCount}) · ${LEVEL_ICON[level(st.jobs, st.avg)]} ${level(st.jobs, st.avg)}` : "No ratings yet";
  return `*${p.name}*\n📍 ${cityName(u.city)} · ${u.pharmacy ? "💊 Licensed pharmacy" : u.verified ? "✅ Verified" : "🆕 New member"} · ${rating}\n\n${p.about}`;
}

async function previewProfile(u: User): Promise<void> {
  const p = u.draft.profile;
  if (!p?.name || !p.about) return startProfile(u, "Let's finish your profile.");
  u.step = "PROF_CONFIRM";
  const full: Profile = { name: p.name, about: p.about, photo: p.photo ?? "" };
  await prompt(u, () =>
    wa.sendButtons(u.phone, `This is what people will see:\n\n${profileCard(u, full)}`, [
      { id: "prof:ok", title: "✅ Looks good" },
      { id: "prof:photo", title: "Change photo" },
      { id: "prof:edit", title: "Edit details" },
    ], full.photo ? { imageUrl: full.photo } : {}),
  );
}

async function saveProfile(u: User): Promise<void> {
  const p = u.draft.profile;
  if (!p?.name || !p.about) return startProfile(u, "Let's finish your profile.");
  const first = u.profile === null || Boolean(u.draft.firstProfile);
  const next = u.draft.next ?? "menu";
  const keepText = u.draft.text;
  u.profile = { name: p.name, about: p.about, photo: p.photo ?? u.profile?.photo ?? "" };
  u.draft = {};
  track("profile_saved", u.phone, { first, photo: Boolean(u.profile.photo) });
  if (!first) return showMenu(u, "✅ Profile updated.");
  if (next === "sell") {
    await wa.sendText(u.phone, "✅ Your profile is ready. Now let's list your first item or service.");
    return startSell(u);
  }
  if (next === "find") {
    if (keepText) {
      await wa.sendText(u.phone, "✅ Your profile is ready. Here's what we found:");
      return quickFind(u, keepText, { skipChecks: true });
    }
    await wa.sendText(u.phone, "✅ Your profile is ready.");
    u.draft = { mode: "find" };
    return askFindText(u);
  }
  return showMenu(u, "✅ Your profile is ready.");
}

async function showProfile(u: User): Promise<void> {
  if (!u.profile) return startProfile(u, "You don't have a profile yet. Let's set one up. It takes 1 minute.");
  u.step = "MENU";
  await wa.sendButtons(u.phone, `Your profile:\n\n${profileCard(u, u.profile)}`, [
    { id: "menu:sell", title: "🏷️ List something" },
    { id: "prof:redo", title: "Edit profile" },
    { id: "menu:main", title: "Main menu" },
  ], { imageUrl: u.profile.photo });
}

// ---------------------------------------------------------------- pharmacies

async function findMedicine(u: User): Promise<void> {
  u.draft.mode = "find";
  u.draft.kind = "item";
  u.draft.category = "pharmacy";
  await wa.sendText(u.phone, `💊 We'll show you *licensed pharmacies* for this. For prescription medicines, take your prescription with you: the pharmacy must see it before selling.`);
  return createNeed(u);
}

async function askPharmacyDetails(u: User): Promise<void> {
  if (u.pharmacy) return showMenu(u, "💊 You're already approved as a licensed pharmacy. List medicines under *Sell or offer → Pharmacy & medicines*.");
  u.draft = {};
  u.step = "PHARM_DETAILS";
  await prompt(u, () =>
    wa.sendText(
      u.phone,
      "💊 *Apply as a licensed pharmacy*\n\nOnly licensed pharmacies can list medicines. Send these in *one message*:\n1. Pharmacy name\n2. Physical address\n3. MCAZ premises licence number\n4. Responsible pharmacist's name\n\nDon't include phone numbers; we already have yours.",
    ),
  );
}

async function reviewPharmacy(admin: string, phone: string, approve: boolean): Promise<void> {
  const p = users.get(phone);
  if (!p) return void (await wa.sendText(admin, "That person hasn't messaged the bot."));
  if (approve) {
    p.pharmacy = { details: p.pharmacyApplication ?? "approved by admin", approvedAt: Date.now() };
    p.verified = true;
    track("pharmacy_approved", phone, {});
    await wa.sendText(admin, `✅ ${nameOf(phone)} is now a licensed pharmacy.`);
    await tell(phone, `✅ You're approved as a *licensed pharmacy* on ${env.APP_NAME}. List medicines under *Sell or offer → Pharmacy & medicines*. Your listings show 💊 Licensed pharmacy.`);
  } else {
    p.pharmacy = null;
    await wa.sendText(admin, `Rejected ${nameOf(phone)}'s pharmacy application.`);
    await tell(phone, `Sorry, we couldn't approve your pharmacy application. Reply PHARMACY to apply again with your MCAZ licence details.`);
  }
  p.pharmacyApplication = null;
}

// ---------------------------------------------------------------- help desk ("Talk to a person")

const SUPPORT_PER_DAY = 5;

async function askSupport(u: User): Promise<void> {
  u.step = "SUPPORT_MSG";
  await prompt(u, () =>
    wa.sendText(u.phone, `💬 *Talk to a person*\n\nType your question in *one message*. Someone from the ${env.APP_NAME} team will reply here, usually within a few hours.\n\n_Type MENU to cancel._`),
  );
}

async function sendSupport(u: User, text: string): Promise<void> {
  u.step = "MENU";
  const day = weekKey() + new Date(Date.now() + 2 * 3600_000).getUTCDay();
  const today = u.supportToday?.day === day ? u.supportToday.n : 0;
  if (today >= SUPPORT_PER_DAY) return anythingElse(u.phone, "We've got your messages for today and will reply as soon as we can 🙏");
  u.supportToday = { day, n: today + 1 };
  track("support_asked", u.phone, {});
  if (!env.SUPPORT_PHONE) return anythingElse(u.phone, "Sorry, our help desk isn't set up yet. Please try again later.");
  await wa.sendText(
    env.SUPPORT_PHONE,
    `💬 *Help request* from ${nameOf(u.phone)} ${prettyPhone(u.phone)} (${cityName(u.city)}):\n\n"${fit(text, 800)}"\n\nAnswer with: *REPLY ${localPhone(u.phone)} your answer*`,
  );
  await anythingElse(u.phone, `✅ Sent to the ${env.APP_NAME} team. We'll reply here, usually within a few hours.`);
}

function localPhone(phone: string): string {
  return phone.startsWith("263") ? `0${phone.slice(3)}` : phone;
}

// ---------------------------------------------------------------- "Still available?" (keeps the Marketplace fresh)

const STILL_EVERY_MS = 14 * 24 * 3600_000;
const STILL_WAIT_MS = 3 * 24 * 3600_000;

function confirmStill(l: Listing): void {
  l.confirmedAt = Date.now();
  l.stillAskedAt = null;
}

/** Runs every minute: ask sellers about items listed/confirmed 14+ days ago; pause if no answer in 3 days. */
async function stillAvailableSweep(now: number): Promise<void> {
  for (const l of listings.values()) {
    if (l.kind !== "item" || !l.active || l.sold || l.sample) continue;
    if (l.stillAskedAt) {
      if (now - l.stillAskedAt > STILL_WAIT_MS) {
        l.active = false;
        l.autoPaused = true;
        l.stillAskedAt = null;
        track("listing_auto_paused", l.owner, { category: l.category });
        await wa.sendButtons(l.owner, `⏸ We paused *${fit(l.title, 50)}* (${l.id}) because we didn't hear back. Buyers won't see it.\n\nStill selling it? Tap *Resume*.`, [
          { id: `resume:${l.id}`, title: "▶️ Resume" },
          { id: "menu:main", title: "Main menu" },
        ]);
      }
      continue;
    }
    if (now - (l.confirmedAt ?? l.createdAt) < STILL_EVERY_MS) continue;
    l.stillAskedAt = now;
    track("still_available_asked", l.owner, { category: l.category });
    await wa.sendButtons(l.owner, `👋 Is your *${fit(l.title, 50)}* (${l.id}, ${priceLabel(l)}) still for sale?\n\nIf we don't hear back in 3 days, we'll pause it so buyers don't waste a trip.`, [
      { id: `still:yes:${l.id}`, title: "✅ Still for sale" },
      { id: `still:price:${l.id}`, title: "💲 New price" },
      { id: `still:sold:${l.id}`, title: "🏷️ It's sold" },
    ]);
  }
}

/** Simulator only (SAMPLE_PROVIDERS=true): pretend a listing is `days` older, then run the sweep. */
export async function testAgeListing(id: string, days: number): Promise<boolean> {
  if (!env.SAMPLE_PROVIDERS) return false;
  const l = listings.get(id);
  if (!l) return false;
  const shift = days * 24 * 3600_000;
  l.createdAt -= shift;
  if (l.confirmedAt) l.confirmedAt -= shift;
  if (l.stillAskedAt) l.stillAskedAt -= shift;
  await stillAvailableSweep(Date.now());
  return true;
}

async function stillAnswer(u: User, listingId: string, answer: "yes" | "price" | "sold"): Promise<void> {
  const l = listings.get(listingId);
  if (!l || l.owner !== u.phone) return didntGetThat(u);
  if (answer === "sold") return markSold(u, listingId);
  if (l.sold) return anythingElse(u.phone, `${l.id} is already marked as sold.`);
  if (l.adminPaused) return anythingElse(u.phone, `This listing was paused by the ${env.APP_NAME} team. Contact us if you think this is a mistake.`);
  if (answer === "price") {
    u.step = "STILL_PRICE";
    u.draft = { listingId };
    return void (await prompt(u, () => wa.sendText(u.phone, `What's the new price for *${fit(l.title, 50)}*? Type it in US dollars, e.g. *250*.`)));
  }
  confirmStill(l);
  if (!l.active && l.autoPaused) {
    l.active = true;
    l.autoPaused = false;
  }
  track("still_available_yes", u.phone, {});
  return anythingElse(u.phone, `✅ Thanks! *${fit(l.title, 40)}* stays live for another 14 days.`);
}

// ---------------------------------------------------------------- the 24-hour window: hold, notify, deliver

const WINDOW_MS = 23 * 3600_000; // a little under WhatsApp's 24 hours, to be safe
const HELD_MAX = 15;
const HELD_KEEP_MS = 7 * 24 * 3600_000;

function inWindow(phone: string): boolean {
  const u = users.get(phone);
  if (!u || isSample(phone)) return true; // not someone we track (e.g. demo numbers)
  const last = Math.max(u.lastIn ?? 0, lastSeen.get(phone) ?? 0);
  return Date.now() - last < WINDOW_MS;
}

/** Free-form message to someone outside the window: keep it, and send the approved template (at most once a day). */
/**
 * Paid "update waiting" template (Meta charges for it): ON = any held update, IMPORTANT = only updates where
 * someone is waiting on them (a buyer interested, a seller accepted, a quote, a shop reply), OFF = never.
 * Whenever the template isn't sent, the admin gets a free nudge link instead (ADMIN can message them from
 * Scoutly's second number; their "Hi" opens the 24 hours and the bot delivers the update for free).
 */
type TemplateMode = "on" | "important" | "off";
/** Zolile, 4 Dec 2026: swaps (and shop numbers) are free until further notice. Admin: FREE ON / FREE OFF. */
let freeSwaps = true;
/** Would this cost the person credits right now? */
const charged = (cost: number) => !freeSwaps && cost > 0;

let tplMode: TemplateMode = "off"; // Zolile, 2 Dec: no paid templates until Scoutly earns; admin nudges instead
const IMPORTANT_UPDATE = /is interested|sent a quote|replied to|accepted|swap numbers|numbers swapped|here's their number|got your shop's number|payment|credits added|wants to swap/i;

function heldText(payload: Record<string, unknown>): string {
  const p = payload as { text?: { body?: string }; interactive?: { body?: { text?: string } }; image?: { caption?: string } };
  return p.text?.body ?? p.interactive?.body?.text ?? p.image?.caption ?? "";
}

function holdIfAway(to: string, payload: Record<string, unknown>): boolean {
  if (inWindow(to)) return false;
  const u = users.get(to)!;
  u.held = [...(u.held ?? []), { payload, at: Date.now() }].slice(-HELD_MAX);
  if (u.heldTemplateAt && Date.now() - u.heldTemplateAt <= 20 * 3600_000) return true; // one nudge a day at most
  const important = IMPORTANT_UPDATE.test(heldText(payload));
  u.heldTemplateAt = Date.now();
  if (tplMode === "on" || (tplMode === "important" && important)) {
    track("update_template_sent", to, { important });
    void wa.sendUpdateTemplate(to, fit(u.profile?.name ?? u.name ?? "there", 30));
  } else {
    track("update_nudge_admin", to, { important });
    void nudgeAdmin(u, heldText(payload));
  }
  return true;
}

/** Free fallback: tell the admin who has an update waiting, with a ready-to-send WhatsApp link. */
async function nudgeAdmin(u: User, what: string): Promise<void> {
  if (!env.ADMIN_PHONE || u.phone === env.ADMIN_PHONE) return;
  const first = (u.profile?.name ?? u.name ?? "there").split(" ")[0];
  const note = `Hi ${first} 👋 You have an update waiting on Scoutly. Tap to see it: wa.me/${env.BOT_PHONE}?text=Hi`;
  await tell(
    env.ADMIN_PHONE,
    `📬 *${nameOf(u.phone)}* (${prettyPhone(u.phone)}) has an update waiting but is outside the 24 hours, so the bot can't send it for free.\n\nUpdate: "${fit(what.replace(/\s+/g, " "), 120)}"\n\nTap this link and press send. It goes from your own WhatsApp, so it's free:\nwa.me/${u.phone}?text=${encodeURIComponent(note)}\n\nWhen they reply Hi, the bot delivers the update for free. (Templates: ${tplMode.toUpperCase()}. Change with TEMPLATES ON / IMPORTANT / OFF.)`,
  );
}

/** Meta said a message failed because the 24-hour window had closed: hold it the same way. */
export function holdFailed(wamid: string): void {
  const sent = wa.sentMessage(wamid);
  if (!sent) return;
  const u = users.get(sent.to);
  if (!u) return;
  u.lastIn = 0; // they're clearly outside the window
  lastSeen.delete(sent.to);
  holdIfAway(sent.to, sent.payload);
}

async function deliverHeld(u: User): Promise<number> {
  const fresh = (u.held ?? []).filter((h) => Date.now() - h.at < HELD_KEEP_MS);
  u.held = [];
  u.heldTemplateAt = 0;
  if (!fresh.length) return 0;
  track("held_delivered", u.phone, { count: fresh.length });
  await wa.sendText(u.phone, `📬 *While you were away* (${fresh.length} update${fresh.length === 1 ? "" : "s"}):`);
  for (const h of fresh) await wa.resend(h.payload);
  return fresh.length;
}

function countSent(_to: string, payload: Record<string, unknown>): void {
  const month = new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 7); // Harare month
  if (month !== msgMonth) {
    msgMonth = month;
    msgCount = 0;
    tplCount = 0;
    msgWarned = 0;
  }
  if (payload.type === "template") tplCount += 1;
  else msgCount += 1;
  for (const level of [800, 1000]) {
    if (msgCount >= level && msgWarned < level && env.ADMIN_PHONE) {
      msgWarned = level;
      void wa.sendText(env.ADMIN_PHONE, level === 1000 ? `⚠️ *${env.APP_NAME} has used its 1,000 free WhatsApp messages this month.* Every reply from now on is charged to the card in WhatsApp Manager.` : `⚠️ ${env.APP_NAME} has used *800 of its 1,000 free* WhatsApp messages this month.`);
    }
  }
}

wa.setSendHooks({ hold: holdIfAway, sent: countSent });

// ---------------------------------------------------------------- Scoutly Marketplace (browse what's for sale)

const MARKET_PAGE = 9; // 9 listings + 1 "See more" card = one carousel message per page

/** Live items for sale (no services, no medicines), in the person's town or anywhere, newest first. */
function marketListings(u: User, anywhere: boolean, category?: string): Listing[] {
  const town = anywhere ? null : u.city;
  return [...listings.values()]
    .filter((l) => l.kind === "item" && l.active && !l.sold && l.category !== "pharmacy")
    .filter((l) => !town || l.city === town || l.nationwide)
    .filter((l) => !category || l.category === category)
    // Listings with real photos first (they sell better and make the market look alive), then newest first.
    .sort((a, b) => Number(b.photos.length > 0) - Number(a.photos.length > 0) || b.createdAt - a.createdAt);
}

async function showMarket(u: User, anywhere: boolean): Promise<void> {
  u.step = "MENU";
  const all = !u.city || anywhere;
  const where = all ? "anywhere in Zimbabwe" : cityName(u.city);
  const items = marketListings(u, all);
  track("market_opened", u.phone, { anywhere: all, count: items.length });
  if (!items.length) {
    const buttons = [
      ...(all ? [] : [{ id: "mkt:any", title: "🌍 Browse anywhere" }]),
      { id: "menu:sell", title: "🏷️ Sell something" },
      { id: "menu:main", title: "Main menu" },
    ];
    return void (await wa.sendButtons(u.phone, `🛍️ *Scoutly Marketplace*\n\nNothing is for sale ${all ? "on Scoutly" : `in ${where}`} yet. Be the first: list something and buyers come to you.`, buttons));
  }
  const counts = new Map<string, number>();
  for (const l of items) counts.set(l.category, (counts.get(l.category) ?? 0) + 1);
  const rows = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 9)
    .map(([cat, n]) => ({ id: `mkt:c:${cat}:${all ? "a" : "t"}:0`, title: fit(catName(cat), 24), description: `${n} for sale` }));
  rows.push(all && u.city ? { id: "mkt:town", title: `📍 Just ${fit(cityName(u.city), 15)}`, description: "Back to your own town" } : { id: "mkt:any", title: "🌍 Browse anywhere", description: "Every town in Zimbabwe" });
  if (!u.city) rows.pop();
  await wa.sendList(u.phone, `🛍️ Welcome to *Scoutly Marketplace*\n\nWhat would you like to browse ${all ? "anywhere in Zimbabwe" : `in *${where}*`}?`, "Categories", rows, "Scoutly Marketplace");
}

async function showMarketPage(u: User, category: string, anywhere: boolean, page: number): Promise<void> {
  const all = anywhere || !u.city;
  const items = marketListings(u, all, category);
  const where = all ? "anywhere in Zimbabwe" : `in ${cityName(u.city)}`;
  if (!items.length) return showMarket(u, all);
  const { start, end, left, next } = marketPage(items.length, page, MARKET_PAGE);
  const shown = items.slice(start, end);
  track("market_page", u.phone, { category, page, anywhere: all });
  const cards: CarouselCard[] = shown.map((l) => ({
    imageUrl: cardImage(l),
    text: cardText(l),
    buttons: [{ id: `int:${l.id}:-`, title: "I'm interested" }],
  }));
  const more = Math.min(left, MARKET_PAGE);
  if (next !== null)
    cards.push({
      imageUrl: demoPhoto(`ph-${getCategory(category) ? category : "other"}.jpg`),
      text: `➡️ ${left} more in ${catName(category)}\nSwipe through the next page.`,
      buttons: [{ id: `mkt:c:${category}:${all ? "a" : "t"}:${next}`, title: `See ${more} more` }],
    });
  const intro = `🛍️ *Scoutly Marketplace* · ${items.length} in ${catName(category)} ${where}${start ? ` (from #${start + 1})` : ""}, newest first.${cards.length > 1 ? " Swipe 👉" : ""}`;
  await sendCards(
    u.phone,
    intro,
    cards,
    cards.map((c) => ({ id: c.buttons[0]!.id, title: fit(c.text.split("\n")[0] ?? "", 24), description: fit(c.text.split("\n")[1] ?? "", 72) })),
  );
  if (next === null)
    await wa.sendButtons(u.phone, `That's everything in ${catName(category)} ${where}. Nothing you like?`, [
      ...(all ? [] : [{ id: "mkt:any", title: "🌍 Browse anywhere" }]),
      { id: all ? "mkt:any" : "mkt:town", title: "🛍️ Marketplace" },
      { id: "menu:main", title: "Main menu" },
    ]);
}

// ---------------------------------------------------------------- shops and price comparison

/** One-off clean-up of early test data: brackets in product names, opening hours typed into a shop name. */
/**
 * Job offers that no longer pass the matching rules (e.g. sent under an older, looser rule) are withdrawn
 * at start-up. Offered jobs hold no credits, so nothing needs refunding.
 */
function withdrawUnrelatedLeads(): void {
  for (const lead of leads.values()) {
    if (lead.status !== "OFFERED" || lead.origin !== "need") continue;
    const need = lead.needId ? needs.get(lead.needId) : undefined;
    const l = listings.get(lead.offerId);
    if (need && l && !eligible({ ...need, kind: getCategory(need.category)?.kind }, l)) {
      moveLead(lead, "EXPIRED");
      console.log(`[LEADS] ${lead.id} withdrawn: ${l.id} doesn't match ${need.id}`);
    }
  }
}

/** Listings that sat under "Something else" before their own category existed (e.g. borehole drillers) move to it. */
function recategoriseListings(): void {
  for (const l of listings.values()) {
    if (l.category !== "other" || !l.active) continue;
    const guess = guessCategory(`${l.title} ${l.text}`);
    if (guess === "borehole") {
      l.category = guess;
      console.log(`[LISTING] ${l.id} moved from Something else to ${guess}`);
    }
  }
}

/** Zolile, 2 Dec: N-1019 asked for mercury for gold mining. Close it once, politely, and give back any held credits. */
async function closeMercuryPost(): Promise<void> {
  const need = needs.get("N-1019");
  if (!need || need.status !== "OPEN" || !/mercury/i.test(need.text)) return;
  await closeNeed(need, "CLOSED");
  track("post_closed_by_admin", need.owner, { need: need.id, reason: "mercury" });
  console.log(`[POSTS] ${need.id} closed (mercury)`);
  await tell(need.owner, `Sorry, ${env.APP_NAME} can't help with mercury, so we've closed your post "${fit(need.text, 60)}". Nothing was charged.\n\nFor other mining equipment and supplies, try the new ⛏️ *Mining & equipment* category. Type MENU any time.`);
}

/**
 * Zolile, 2 Dec: Wallace Bongani signed up and posted "I do construction work and also specialize in Carpentry
 * works" (N-1026) as a request. He offers these services, so list him under Carpentry & furniture and
 * Building & painting, close the post, and tell him. Runs once (only while he has no listings).
 */
async function listWallace(): Promise<void> {
  const phone = "263772120326";
  const u = users.get(phone);
  const post = needs.get("N-1026");
  if (!u || !post || post.owner !== phone || post.status !== "OPEN") return;
  if ([...listings.values()].some((l) => l.owner === phone)) return;
  const made: string[] = [];
  for (const key of ["carpentry", "painting"]) {
    const cat = getCategory(key)!;
    const l: Listing = {
      id: `O-${++listingSeq}`, owner: phone, kind: "service", category: key, city: u.city ?? "byo", nationwide: false,
      title: `${u.name ?? "Wallace Bongani"} · ${cat.name}`, text: "Construction work and carpentry.",
      priceCents: null, priceText: null, townPrices: null, condition: null, mileageKm: null, photos: [],
      active: true, sold: false, ratingSum: 0, ratingCount: 0, jobs: 0, strikes: 0, sample: false, sampleQuote: null,
      createdAt: Date.now(), confirmedAt: Date.now(),
    };
    listings.set(l.id, l);
    made.push(`${l.id} ${cat.name}`);
    track("listing_created", phone, { category: key, kind: "service", byAdmin: true });
  }
  await closeNeed(post, "CLOSED");
  console.log(`[LISTING] Wallace listed: ${made.join(", ")}; ${post.id} closed`);
  await tell(phone, `Hi Wallace 👋 We've set you up on Scoutly as a provider of *Carpentry & furniture* and *Building & painting* in ${cityName(u.city ?? "byo")}.\n\nWhen someone posts a matching job, it comes to you here with their budget and timing. You only use a credit if you both agree to swap numbers. You have ${credits(ledger.balance(phone))}.\n\nTo get picked more often:\n• Type *MENU* → *🪪 My profile* to add a photo of your work\n• Type *PRICES* and your prices, e.g. _Bulawayo from $50_`);
  if (env.ADMIN_PHONE) await tell(env.ADMIN_PHONE, `✅ Wallace Bongani listed: ${made.join(" · ")}. Post N-1026 closed and he's been told.`);
}

function tidyShopData(): void {
  for (const p of products.values()) p.name = cleanProductName(p.name);
  for (const u of users.values()) {
    if (!u.shop) continue;
    const m = u.shop.name.match(/^(.*?)\s+((?:open\s+)?\d{1,2}(?:[.:]\d{2})?\s*(?:am|pm)\b.*)$/i);
    if (m?.[1] && m[2]) {
      u.shop.name = m[1].trim();
      if (!u.shop.details || u.shop.details.toLowerCase().startsWith(m[1].toLowerCase())) u.shop.details = m[2].trim();
    }
  }
}

/** Shops only say which area they're in. No street address is asked for, stored or shown. */
type ShopArea = "cbd" | "subs" | "out";
type ShopKind = "groceries" | "carparts" | "phones" | "hardware";
const SHOP_KINDS: Record<ShopKind, string> = { groceries: "Grocery shop", carparts: "Car spares shop", phones: "Phone shop", hardware: "Hardware shop" };

/**
 * Shops that don't send price lists. Buyers searching that category see them as one list (no
 * photos), pay 1 credit for a shop's number, and can send their request to all of them.
 * Kind → the listing category they serve.
 */
// Spares shops get requests too (Zolile, 4 Dec): like the busy spares WhatsApp groups, one message with the car,
// engine and parts goes to every spares shop, and they reply with a price or "Not available".
const REQUEST_KINDS: Partial<Record<ShopKind, string>> = { phones: "phones", hardware: "building", carparts: "carparts" };
/** Shops that send a price list, and the product category their list covers. Hardware does both (price list + requests). */
const PRICE_LIST_KINDS: Partial<Record<ShopKind, string>> = { groceries: "groceries", carparts: "carparts", hardware: "building" };
const SHOP_CONTACT_COST = 1; // buyer pays this once per shop; the shop pays nothing
const SHOP_ASK_MAX = 10; // shops one "Ask all shops" reaches
const PEOPLE_CARDS_WITH_SHOPS = 5; // fewer photos when a shop list follows

function sendsPrices(u: User): boolean {
  return Boolean(u.shop) && Boolean(PRICE_LIST_KINDS[u.shop?.kind ?? "groceries"]);
}

/** Approved shops that serve this category: the buyer's area first (Bulawayo CBD and suburbs, or outside). */
function shopsFor(category: string, city: string | null, buyer: string): User[] {
  const kinds = (Object.keys(REQUEST_KINDS) as ShopKind[]).filter((k) => REQUEST_KINDS[k] === category);
  if (!kinds.length) return [];
  const near = (s: User) => (city === null ? 0 : (city === "byo") === (s.shop?.area !== "out") ? 0 : 1);
  return [...users.values()]
    .filter((s) => s.shop && kinds.includes(s.shop.kind ?? "groceries") && !s.banned && s.phone !== buyer)
    .sort((a, b) => near(a) - near(b) || (a.shop!.name).localeCompare(b.shop!.name));
}
const SHOP_AREAS: Record<ShopArea, string> = { cbd: "Bulawayo CBD", subs: "Bulawayo suburbs", out: "Outside Bulawayo" };

function textOf_rest(t: string): string {
  return t.replace(/^\s*\S+\s*/, "").trim();
}

/** "Olivine cooking oil 2L" or "Brake pads front Hilux | carparts". Same name again = same product. */
function addProduct(raw: string, photo: string | null): Product | null {
  const [namePart, catPart] = raw.split("|").map((x) => x.trim());
  const name = cleanProductName(clean(namePart ?? "", 80));
  if (name.length < 3) return null;
  const existing = bestProduct(name, products.values(), 0.99);
  if (existing && existing.name.toLowerCase() === name.toLowerCase()) {
    if (photo) existing.photo = photo;
    return existing;
  }
  const cat = catPart && getCategory(catPart.toLowerCase()) ? catPart.toLowerCase() : productCategory(name);
  const p: Product = { id: `PR-${String(++productSeq).padStart(3, "0")}`, name, category: cat, photo, prices: {}, createdAt: Date.now() };
  products.set(p.id, p);
  return p;
}

/** A new product goes live with every price shops already sent for it; shops that left out the size are asked for it. */
/** People with "Alert me" on a grocery/spares search hear when a shop price for it goes live. */
async function priceAlerts(changed: Product[]): Promise<void> {
  for (const need of needs.values()) {
    if (!need.alert || need.status !== "OPEN") continue;
    for (const p of changed) {
      if (need.category !== p.category || need.priceAlerted?.includes(p.id)) continue;
      if (!searchProducts(need.text, [p]).length || !livePrices(p).length) continue;
      need.priceAlerted = [...(need.priceAlerted ?? []), p.id];
      const best = livePrices(p)[0]!;
      await wa.sendButtons(need.owner, `🔔 A shop just sent a price for *${p.name}*: from *${formatUsd(best.cents)}*.`, [{ id: `cmp:p:${p.id}`, title: "Compare prices" }]);
    }
  }
}

async function releaseHeldPrices(admin: string, p: Product): Promise<void> {
  let live = 0;
  for (const shop of users.values()) {
    if (!shop.shop || !shop.heldPrices?.length) continue;
    const keep: NonNullable<User["heldPrices"]> = [];
    for (const h of shop.heldPrices) {
      if (bestProduct(h.name, [p])) {
        p.prices[shop.phone] = { cents: h.cents, at: h.at };
        live += 1;
        await tell(shop.phone, `✅ *${p.name}* is now on Scoutly, so your price of *${formatUsd(h.cents)}* is live for shoppers.`);
      } else if (sizeHint(h.name, [p])) {
        await tell(shop.phone, `📏 *${p.name}* is now on Scoutly. Please send your price again *with the size*, e.g.\n_${p.name} ${(h.cents / 100).toFixed(2)}_`);
      } else keep.push(h);
    }
    shop.heldPrices = keep;
  }
  if (live) await priceAlerts([p]);
  if (live) await wa.sendText(admin, `${live} price${live === 1 ? "" : "s"} shops sent earlier for ${p.name} ${live === 1 ? "is" : "are"} now live.`);
}

async function adminProductPhoto(admin: string, mediaId: string, caption: string): Promise<void> {
  const link = await savePhoto(mediaId);
  if (!link) return void (await wa.sendText(admin, "That photo didn't come through. Please send it again."));
  const m = caption.match(/^\s*photo\s+((?:PR|HW)-\d+)/i);
  if (m) {
    const typed = m[1]!.toUpperCase();
    const p = products.get(typed) ?? products.get(typed.replace(/^HW-(\d)$/, "HW-0$1")); // "HW-9" = HW-09
    if (!p) return void (await wa.sendText(admin, `No product ${m[1]}. Type PRODUCTS to see the list.`));
    p.photo = link;
    return void (await wa.sendText(admin, `✅ New photo for *${p.id} · ${p.name}*.`));
  }
  const p = addProduct(caption.replace(/^\s*add\s*/i, ""), link);
  await wa.sendText(admin, p ? `✅ *${p.id} · ${p.name}* (${catName(p.category)}) is in the product list with your photo. Shops can now send prices for it.` : "Use the caption: ADD Mazoe orange crush 2L");
  if (p) await releaseHeldPrices(admin, p);
}

async function askShopKind(u: User): Promise<void> {
  await prompt(u, () =>
    wa.sendList(
      u.phone,
      "*Step 2 of 5:* What kind of shop is it?",
      "Choose",
      [
        { id: "shopkind:groceries", title: "🛒 Grocery shop", description: "You send prices; shoppers compare" },
        { id: "shopkind:carparts", title: "🔧 Car spares shop", description: "You send prices; drivers compare" },
        { id: "shopkind:phones", title: "📱 Phone shop", description: "Buyers' requests come to you" },
        { id: "shopkind:hardware", title: "🔨 Hardware shop", description: "You send prices; builders compare + requests" },
      ],
      "Shop type",
    ),
  );
}

async function askShopArea(u: User): Promise<void> {
  await prompt(u, () =>
    wa.sendButtons(u.phone, "*Step 4 of 5:* Where is your shop?", (Object.keys(SHOP_AREAS) as ShopArea[]).map((k) => ({ id: `shoparea:${k}`, title: SHOP_AREAS[k] }))),
  );
}

async function askShopPhoto(u: User): Promise<void> {
  u.step = "SHOP_PHOTO";
  await prompt(u, () =>
    wa.sendText(u.phone, `*Step 5 of 5:* Send a photo of *${u.shopApplication ?? "your shop"}*: the shop front or your logo (tap 📎 or 📷).\n\nBuyers see it when they tap your shop, so a clear photo builds trust.`),
  );
}

async function addShopPhoto(u: User, mediaId: string): Promise<void> {
  const link = await savePhoto(mediaId);
  if (!link) return void (await wa.sendText(u.phone, "Sorry, that photo didn't come through. Please send it again."));
  u.shopPhoto = link;
  return submitShop(u);
}

/** The application goes to the admin with the shop photo on top (and the owner's profile photo first, if they have one). */
async function submitShop(u: User): Promise<void> {
  const area = u.shopArea ?? "cbd";
  u.step = "MENU";
  track("shop_applied", u.phone, { area });
  await wa.sendText(u.phone, "Thank you 🙏 We'll check your shop and reply here, usually within a day.");
  if (!env.ADMIN_PHONE) return;
  if (u.profile?.photo) await wa.sendImageLink(env.ADMIN_PHONE, u.profile.photo, `👤 Owner's profile photo: ${u.profile.name} (${prettyPhone(u.phone)})`);
  // Haiku's second opinion for the admin: does this read like a real shop?
  const read = await readMessage(`Shop application: ${u.shopApplication ?? ""}. Type: ${SHOP_KINDS[u.shopKind ?? "groceries"]}. Hours: ${u.shopHours ?? ""}`.slice(0, 400), aiCategories(), CITIES);
  const aiNote = read && !read.shop ? "\n\n⚠️ AI: this looks more like an individual seller than a shop. Check before approving; you can reject and suggest *Sell or offer*." : "";
  await wa.sendButtons(
    env.ADMIN_PHONE,
    `🏪 *Shop application*\nFrom: ${nameOf(u.phone)} ${prettyPhone(u.phone)}\n🏪 ${u.shopApplication ?? ""} (${SHOP_KINDS[u.shopKind ?? "groceries"]})\n🕒 ${u.shopHours ?? ""}\n📍 ${SHOP_AREAS[area]}${u.shop ? `\n\nAlready a shop: ${u.shop.name} (${SHOP_KINDS[u.shop.kind ?? "groceries"]}). Approving switches it to this.` : ""}${aiNote}`,
    [
      { id: `shop:ok:${u.phone}`, title: "Approve" },
      { id: `shop:no:${u.phone}`, title: "Reject" },
    ],
    u.shopPhoto ? { imageUrl: u.shopPhoto } : {},
  );
}

async function askShopDetails(u: User): Promise<void> {
  u.draft = {};
  u.step = "SHOP_DETAILS";
  await prompt(u, () =>
    wa.sendText(
      u.phone,
      "🏪 *List your shop's prices on Scoutly*\n\nShoppers will see your shop name, area (e.g. Bulawayo CBD), opening hours and WhatsApp number. We never show a street address. Grocery, spares and hardware shops send prices; we supply the product photos. Phone and hardware shops also answer buyers' requests.\n\n_Only for shops with a physical store and stock. Selling your own items or offering a service? Type MENU and tap *Sell or offer* instead._\n\n*Step 1 of 5:* What's your shop called? Just the name.",
    ),
  );
}

async function reviewShop(admin: string, phone: string, approve: boolean): Promise<void> {
  const p = users.get(phone);
  if (!p) return void (await wa.sendText(admin, "That person hasn't messaged the bot."));
  if (approve) {
    const name = clean(p.shopApplication ?? p.shop?.name ?? p.profile?.name ?? p.name ?? "Shop", 40);
    const details = p.shopHours ?? p.shop?.details ?? "";
    const area = p.shopArea ?? p.shop?.area;
    const kind = p.shopKind ?? p.shop?.kind ?? "groceries";
    const photo = p.shopPhoto ?? p.shop?.photo;
    p.shop = { name, details, kind, ...(area ? { area } : {}), ...(photo ? { photo } : {}), approvedAt: Date.now() };
    track("shop_approved", phone, {});
    await wa.sendText(admin, `✅ ${name} is now a shop.`);
    await tell(phone, `✅ *${name}* is approved as a shop on ${env.APP_NAME}.`);
    if (REQUEST_KINDS[kind] && !PRICE_LIST_KINDS[kind]) {
      p.step = "MENU";
      await tell(
        phone,
        `📱 *How it works for ${SHOP_KINDS[kind].toLowerCase()}s*\n\n1. People searching for ${catName(REQUEST_KINDS[kind]!).toLowerCase()} see your shop's name, area and hours.\n2. When a buyer taps *Ask all shops*, their request comes here. Reply with what you have and the price.\n3. ${freeSwaps ? "Buyers get your number and message you directly." : `Buyers pay Scoutly ${credits(SHOP_CONTACT_COST)} to get your number, then message you directly.`}\n\nIt's free for you. Type MENU any time.`,
      );
    } else {
      if (REQUEST_KINDS[kind])
        await tell(phone, `${kind === "carparts" ? "🔧" : "🔨"} Two ways buyers find you:\n1. *Your price list* (next message): buyers searching for these items see your price next to other shops.\n2. *Requests:* for anything not on the list, buyers can tap *Ask all shops* and their request comes here. Reply with what you have and the price.\n\n${freeSwaps ? "" : `Buyers pay Scoutly ${credits(SHOP_CONTACT_COST)} to get your number. `}It's free for you.`);
      await sendPriceList(p);
    }
  } else {
    await wa.sendText(admin, `Rejected ${nameOf(phone)}'s shop application.`);
    await tell(phone, "Sorry, we couldn't approve your shop yet. Reply SHOP to apply again.");
  }
  p.shopApplication = null;
  p.shopHours = null;
  p.shopKind = null;
  p.shopArea = null;
  p.shopPhoto = null;
}

const PRICE_HELP =
  "📋 *How to send prices*\nType PRICES and we'll send your price list. Copy it, put your price after the = for what you sell, and send it back. Leave the rest blank.\n\nSelling something that's not on the list? Type it on its own line with the size and price:\n_Olivine cooking oil 2L 3.80_\n\nWe'll remind you every Monday.";

const LIST_CHUNK = 40; // products per message, so the list stays easy to copy on a phone

/** Products a shop prices: its kind's products, in a stable order (sorted by name). */
function listFor(shop: User): Product[] {
  const cat = PRICE_LIST_KINDS[shop.shop?.kind ?? "groceries"] ?? "groceries";
  const list = [...products.values()].filter((p) => p.category === cat);
  // Hardware keeps the agreed order (cement, sand, bricks…); the others are alphabetical.
  if (cat === "building") {
    const order = new Map(HARDWARE_ITEMS.map((h) => [h.name.toLowerCase(), h.no]));
    return list.sort((a, b) => (order.get(a.name.toLowerCase()) ?? 999) - (order.get(b.name.toLowerCase()) ?? 999) || a.name.localeCompare(b.name));
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Hardware price list (Zolile, 3 Dec): the 39 items exist as products once, with a photo where we have one.
 * Silent: nobody is messaged. Adding a photo later (public/demo/hw-NN.jpg) shows up on the next start-up.
 */
function seedHardware(): void {
  for (const h of HARDWARE_ITEMS) {
    const file = `hw-${String(h.no).padStart(2, "0")}.jpg`;
    const photo = existsSync(join(process.cwd(), "public", "demo", file)) ? demoPhoto(file) : null;
    const found = [...products.values()].find((p) => p.name.toLowerCase() === h.name.toLowerCase());
    if (found) {
      if (!found.photo && photo) found.photo = photo;
      continue;
    }
    // HW-01…HW-39 match the list numbers, so "PHOTO HW-09" adds a photo for item 9.
    const p: Product = { id: `HW-${String(h.no).padStart(2, "0")}`, name: h.name, category: "building", photo, prices: {}, createdAt: Date.now() };
    products.set(p.id, p);
  }
}

/** Sends the shop's price list: instructions, then the list on its own (easy to copy), last prices filled in. */
async function sendPriceList(u: User): Promise<void> {
  u.step = "SHOP_PRICES";
  const list = listFor(u);
  if (!list.length) return void (await wa.sendText(u.phone, `📋 Your price list is still being set up. We'll message you when it's ready.\n\nFor now you can type prices, one per line:\n_Olivine cooking oil 2L 3.80_`));
  await wa.sendText(
    u.phone,
    `📋 *Your price list* (${list.length} product${list.length === 1 ? "" : "s"})\n\n1. Press and hold the list below, then tap *Copy*.\n2. Paste it in a new message.\n3. Put your price after the *=* for what you sell. Leave the rest blank.\n4. Send it.\n\nYour last prices are already filled in, so just change what moved.`,
  );
  for (let i = 0; i < list.length; i += LIST_CHUNK) {
    const part = list.slice(i, i + LIST_CHUNK).map((p) => {
      const mine = p.prices[u.phone];
      return `${p.name} = ${mine ? (mine.cents / 100).toFixed(2) : ""}`.trimEnd();
    });
    await wa.sendText(u.phone, part.join("\n"));
  }
}

async function askShopPrices(u: User): Promise<void> {
  if (!sendsPrices(u)) return void (await wa.sendText(u.phone, `${SHOP_KINDS[u.shop?.kind ?? "phones"]}s don't send price lists. Buyers' requests come to you here: reply with what you have and the price.`));
  return sendPriceList(u);
}

async function updateShopPrices(u: User, lines: string[]): Promise<void> {
  if (!u.shop) return askShopDetails(u);
  // "Mazoe Orange Crush 2 litre =" with no price = they don't sell it: skip quietly.
  const rows = lines.map((l) => l.trim()).filter((l) => l && !/=\s*$/.test(l) && !/=\s*[-–x0]?\s*$/i.test(l)).map((l) => parsePriceLine(l));
  const good = rows.filter((r): r is { name: string; cents: number } => r !== null);
  if (!good.length) return void (await wa.sendText(u.phone, `I couldn't find any prices there. Put your price after the *=*, like _Mazoe Orange Crush 2 litre = 3.50_, then send it again.`));
  return reportPrices(u, applyPrices(u.phone, good, products.values()), rows.length - good.length);
}

async function updateShopPricesFromFile(u: User, mediaId: string, filename: string, mime: string): Promise<void> {
  if (!/\.(xlsx|csv)$/i.test(filename) && !/spreadsheet|csv|excel/.test(mime))
    return void (await wa.sendText(u.phone, "Please send an Excel (.xlsx) or CSV file, or type your prices: one product per line."));
  const file = await downloadMedia(mediaId);
  if (!file) return void (await wa.sendText(u.phone, "Sorry, that file didn't come through. Please send it again."));
  let rows: { name: string; cents: number }[] = [];
  try {
    rows = await readPriceSheet(file.bytes, filename, file.mime || mime);
  } catch (err) {
    console.error("[SHEET]", err instanceof Error ? err.message : err);
  }
  if (!rows.length) return void (await wa.sendText(u.phone, "I couldn't read any prices from that file. Put the product name in one column and the price in the next, then send it again."));
  return reportPrices(u, applyPrices(u.phone, rows, products.values()), 0);
}

async function reportPrices(u: User, r: ReturnType<typeof applyPrices>, unreadable: number): Promise<void> {
  u.step = "MENU";
  track("prices_updated", u.phone, { updated: r.updated.length, unknown: r.unknown.length });
  const now = Date.now();
  const held = (u.heldPrices ?? []).filter((h) => !r.unknownRows.some((x) => x.name.toLowerCase() === h.name.toLowerCase()));
  u.heldPrices = [...held, ...r.unknownRows.map((x) => ({ ...x, at: now }))].slice(-100);
  const lines = r.updated.slice(0, 12).map((x) => `• ${fit(x.product.name, 40)}: ${formatUsd(x.cents)}`);
  await wa.sendText(
    u.phone,
    [
      r.updated.length ? `✅ *${r.updated.length} price${r.updated.length === 1 ? "" : "s"} updated* for ${u.shop?.name ?? "your shop"}.` : "",
      r.updated.length ? lines.join("\n") + (r.updated.length > 12 ? `\n…and ${r.updated.length - 12} more` : "") : "",
      r.needsSize.length ? `📏 *Please add the size* and send these again:\n${r.needsSize.slice(0, 10).map((x) => `• _${x.example}_`).join("\n")}` : "",
      r.unknown.length ? `⏳ *Waiting for Scoutly to add these products.* Your prices go live automatically once they're added, no need to send them again:\n${r.unknown.slice(0, 10).map((x) => `• ${x}`).join("\n")}` : "",
      unreadable ? `${unreadable} line${unreadable === 1 ? "" : "s"} had no price and ${unreadable === 1 ? "was" : "were"} skipped.` : "",
      "_Type MENU any time._",
    ].filter(Boolean).join("\n\n"),
  );
  if (r.updated.length) await priceAlerts([...new Set(r.updated.map((x) => x.product))]);
  if (r.unknown.length && env.ADMIN_PHONE)
    await wa.sendText(env.ADMIN_PHONE, `🛒 *${u.shop?.name ?? nameOf(u.phone)}* sent prices for products not in the list:\n${r.unknown.slice(0, 15).map((x) => `• ${x}`).join("\n")}\n\nSend each one as a photo with a caption like:\n*ADD Mazoe orange crush 2L*\nThe shop's price goes live as soon as you add it.`);
}

function productImage(p: Product): string {
  return p.photo ?? demoPhoto(`ph-${getCategory(p.category) ? p.category : "other"}.jpg`);
}

function shopLine(phone: string, cents: number, at: number, stale: boolean): string {
  const s = users.get(phone)?.shop;
  return `*${formatUsd(cents)}* · ${fit(s?.name ?? nameOf(phone), 30)}${s?.area ? ` (${SHOP_AREAS[s.area]})` : ""} · ${ageLabel(at)}${stale ? " ⚠️" : ""}`;
}

/** Shop price comparison: one product shows its prices; several show as cards to pick from. */
async function showComparison(u: User, hits: Product[]): Promise<void> {
  track("prices_compared", u.phone, { products: hits.length });
  if (hits.length === 1) return showProductPrices(u, hits[0]!.id);
  const cards: CarouselCard[] = hits.slice(0, 9).map((p) => {
    const live = livePrices(p);
    const best = live[0]!;
    return {
      imageUrl: productImage(p),
      text: `${fit(p.name, 44)}\nFrom ${formatUsd(best.cents)} at ${fit(users.get(best.shop)?.shop?.name ?? "a shop", 28)}\n${live.length} shop${live.length === 1 ? "" : "s"} · ${ageLabel(best.at)}`,
      buttons: [{ id: `cmp:p:${p.id}`, title: "Compare prices" }],
    };
  });
  await sendCards(u.phone, `💲 ${hits.length} products for *${fit(subjectOf(u.draft.text ?? ""), 40)}*. Swipe, then tap *Compare prices* 👉`, cards, hits.map((p) => ({ id: `cmp:p:${p.id}`, title: fit(p.name, 24), description: `From ${formatUsd(livePrices(p)[0]!.cents)} · ${livePrices(p).length} shops` })));
  if (hits.every((p) => p.category === "groceries")) return;
  await wa.sendButtons(u.phone, "Not what you need? We can also ask sellers for you.", [
    { id: "cmp:post", title: "🔎 Ask sellers too" },
    { id: "menu:main", title: "Main menu" },
  ]);
}

async function showProductPrices(u: User, productId: string): Promise<void> {
  const p = products.get(productId);
  if (!p) return showMenu(u, "That product isn't listed any more. Type what you're looking for.");
  const live = livePrices(p);
  if (!live.length) return showMenu(u, `No shop has sent a price for ${p.name} in the last 30 days. Type what you're looking for to ask sellers.`);
  const top = live.slice(0, 6).map((x, i) => `${i === 0 ? "🥇" : `${i + 1}.`} ${shopLine(x.shop, x.cents, x.at, x.stale)}`);
  const saving = live.length > 1 ? `\n\n💡 Cheapest saves you *${formatUsd(live[live.length - 1]!.cents - live[0]!.cents)}* compared with the most expensive.` : "";
  await wa.sendButtons(
    u.phone,
    fit(`*${p.name}*\n\n${top.join("\n")}${saving}\n\n${live.some((x) => x.stale) ? "⚠️ = price older than 2 weeks. " : ""}Prices come from the shops; confirm in store.`, 1000),
    [
      { id: `cmp:shops:${p.id}`, title: "🏪 Shop details" },
      // Nobody privately sells one bottle of Mazoe, so groceries skip "Ask sellers too" (spares keep it).
      ...(p.category === "groceries" ? [] : [{ id: "cmp:post", title: "🔎 Ask sellers too" }]),
      { id: "menu:main", title: "Main menu" },
    ],
    { imageUrl: productImage(p) },
  );
}

async function listProductShops(u: User, productId: string): Promise<void> {
  const p = products.get(productId);
  if (!p) return showMenu(u, "That product isn't listed any more.");
  const live = livePrices(p);
  if (live.length === 1) return showShopCard(u, live[0]!.shop, null); // one shop: skip the list (saves a tap and a message)
  await wa.sendList(
    u.phone,
    `Shops with *${fit(p.name, 50)}*, cheapest first. Tap one to see its area and hours.${freeSwaps ? "" : ` A shop's number costs ${credits(SHOP_CONTACT_COST)}.`}`,
    "Shops",
    livePrices(p).slice(0, 10).map((x) => ({ id: `cmp:shop:${x.shop}`, title: fit(users.get(x.shop)?.shop?.name ?? nameOf(x.shop), 24), description: fit(`${formatUsd(x.cents)}${users.get(x.shop)?.shop?.area ? ` · ${SHOP_AREAS[users.get(x.shop)!.shop!.area!]}` : ""} · ${ageLabel(x.at)}`, 72) })),
    "Shops",
  );
}

async function showShop(u: User, phone: string): Promise<void> {
  const s = users.get(phone)?.shop;
  if (!s) return showMenu(u, "That shop isn't listed any more.");
  track("shop_viewed", u.phone, {});
  await wa.sendText(
    u.phone,
    `🏪 *${s.name}*${s.area ? `\n📍 ${SHOP_AREAS[s.area]}` : ""}\n🕒 ${s.details}\n\n📞 ${prettyPhone(phone)}\n💬 ${chatLink(phone, SCOUTLY_HELLO)}\n\nPrices come from the shop; confirm in store.\n\n_Type MENU any time._`,
  );
}

/** Carousel first; single picture cards if Meta refuses; a plain list as the last resort. */
async function sendCards(phone: string, intro: string, cards: CarouselCard[], rows: { id: string; title: string; description?: string }[]): Promise<void> {
  let sent = cards.length >= 2 ? await wa.sendCarousel(phone, intro, cards) : false;
  if (!sent) {
    await wa.sendText(phone, intro.replace(/ Swipe[^.]*👉/, ""));
    sent = true;
    for (const c of cards.slice(0, 5)) {
      if (!(await wa.sendButtons(phone, c.text, c.buttons, { imageUrl: c.imageUrl }))) {
        sent = false;
        break;
      }
    }
  }
  if (!sent) await wa.sendList(phone, "Tap one:", "See all", rows.slice(0, 10), "Results");
}

async function showMenu(u: User, greeting: string): Promise<void> {
  u.step = "MENU";
  u.draft = {};
  u.offerHint = undefined; // the "I do catering" shortcut only applies to the listing started from it
  await prompt(u, () =>
    wa.sendList(
      u.phone,
      `${greeting}\n\nWhat would you like to do? You can also just type what you're looking for.\n\n${QUICK_HINT}`,
      "Choose",
      [
        { id: "menu:find", title: "🔎 Find something", description: "Tell us what you need. We'll show you who has it." },
        { id: "menu:market", title: "🛍️ Scoutly Marketplace", description: "See what people are selling near you." },
        { id: "menu:sell", title: "🏷️ Sell or offer", description: "List an item or service once. Buyers come to you." },
        { id: "menu:posts", title: "My posts", description: "See, close or mark as sold. Rate people." },
        { id: "menu:profile", title: "🪪 My profile", description: u.profile ? `${fit(u.profile.name, 40)} · tap to view or edit` : "Set it up: name, photo, about you." },
        ...(freeSwaps ? [] : [{ id: "menu:credits", title: "My credits", description: `Balance: ${credits(ledger.balance(u.phone))}` }]),
        { id: "menu:ads", title: "📣 Advertise", description: "Show your business in search results." },
        { id: "menu:city", title: "Change my town", description: `Now: ${cityName(u.city)}` },
        { id: "menu:help", title: "How it works" },
        { id: "menu:support", title: "💬 Talk to a person", description: "Stuck or have a question? Our team replies here." },
      ],
      env.APP_NAME,
    ),
  );
}

async function showHelp(u: User): Promise<void> {
  await wa.sendText(
    u.phone,
    HOW_IT_WORKS(),
  );
}

// ---------------------------------------------------------------- picking a category

async function askKind(u: User, mode: Mode): Promise<void> {
  u.step = "CAT_KIND";
  u.draft.mode = mode;
  const body =
    mode === "find"
      ? u.draft.text
        ? `Got it: *${fit(subjectOf(u.draft.text), 60)}*. Is that something to buy, or a service (someone to do a job)?`
        : "What are you looking for: something to buy, or a service?"
      : mode === "sell"
        ? "What would you like to list?"
        : "What do your customers search for: items or services?";
  await prompt(u, () =>
    wa.sendButtons(u.phone, body, [
      { id: "kind:item", title: mode === "sell" ? "Sell an item" : mode === "find" ? "🛒 Something to buy" : "An item" },
      { id: "kind:service", title: mode === "sell" ? "Offer a service" : mode === "find" ? "🛠️ A service" : "A service" },
    ]),
  );
}

/** Items or services list. A WhatsApp list holds 10 rows, so longer lists come in pages of 9 plus "More". */
async function askCategory(u: User, page = 0): Promise<void> {
  u.step = "CAT_PICK";
  const kind = u.draft.kind ?? "item";
  const all = categoriesOf(kind).map((c) => ({ id: `cat:${c.key}`, title: c.name, description: fit(`e.g. ${c.example}`, 72) }));
  const pages = all.length <= 10 ? 1 : Math.ceil(all.length / 9);
  const pg = Math.min(Math.max(0, page), pages - 1);
  const rows = pages === 1 ? all : all.slice(pg * 9, pg * 9 + 9);
  if (pages > 1) rows.push({ id: `catpage:${(pg + 1) % pages}`, title: pg + 1 < pages ? "➕ More" : "↩️ Back to start", description: `Page ${pg + 1} of ${pages}` });
  await prompt(u, () =>
    wa.sendList(
      u.phone,
      kind === "item" ? "Pick the category. New and pre-loved are both welcome." : "Pick the closest service.",
      "Categories",
      rows,
      kind === "item" ? "Items" : "Services",
    ),
  );
}

// ---------------------------------------------------------------- finding something

async function askFindText(u: User): Promise<void> {
  u.step = "FIND_TEXT";
  const cat = getCategory(u.draft.category ?? "");
  await prompt(u, () =>
    wa.sendText(
      u.phone,
      cat
        ? `Describe what you're looking for in a few words.\n\nFor example: _${cat.example}_`
        : "What are you looking for? Say it all in *one message*: what, budget, and when if it matters.\n\nFor example:\n• _pre-loved fridge, budget $100_\n• _Toyota Vitz under $4,000_\n• _plumber for a leaking geyser today_",
    ),
  );
}

/**
 * One message in, results out: reads the item, budget, timing and town from the text and posts
 * straight away. Only asks for the category if it really can't tell.
 */
// ---------------------------------------------------------------- before posting: offers, questions, junk, vague, AI

/** "I do carpentry", "We sell tyres", "Selling my couch": they're offering, not looking. */
const OFFER_LIKE = /^(?:hi|hello|hey|good (?:morning|afternoon|evening))?[\s,.!]*(?:(?:i|we)\s+(?:do|offer|provide|fix|repair|install|build|sell|make|bake|cook|deliver|supply|rent out|hire out|speciali[sz]e)\b|(?:i am|i'm|im)\s+(?:a|an)\s+(?:carpenter|plumber|electrician|mechanic|builder|painter|hairdresser|barber|driver|tutor|photographer|welder|tailor|seller|supplier|dealer|caterer|cleaner|gardener|technician|contractor)\b|selling\b|for sale\b|i have (?:a |an )?\S+(?: \S+)? for sale)/i;
/** Questions about Scoutly itself (not "how much is a fridge?"). */
const ABOUT_SCOUTLY = /\b(?:how (?:does|do|can) (?:this|it|scoutly|you)(?: \w+)? work|how (?:does|do) (?:it|this) work|what is (?:this|scoutly)|how (?:do|can) i (?:use|sell|list|post|start|join|pay|buy credits|advertise)|who are you|what do you do|is (?:this|scoutly|it) (?:free|legit|real|safe)|new innovation)\b/i;
/** Not a request: one-word replies people send when they're unsure. */
const NOT_A_REQUEST = /^(?:photo|picture|pic|image|main menu|menu|stats?|statd|test|testing|ok|okay|yes|no|thanks|thank you|hi|hello|hey|start|help|\?+)[\s.!]*$/i;
/** "Groceries" alone is too broad to match anything. */
const TOO_VAGUE = /^(?:groceries|grocery|grocerys|food|shopping|stuff|things|items?|something|anything|products?|goods)$/i;

// ---------------------------------------------------------------- one-message listing (Zolile, 3 Dec)
// "Selling my Defy fridge 250L, good, $120" → Haiku reads it → price (if missing) → 1 photo → ✅ Post it.
// The profile comes after the first listing (optional), not before.

const QUICK_HINT = "💡 *Selling?* Just type it in one message, e.g. _Selling my 2-seater couch, $80_, and send a photo.";

async function askQuickListing(u: User): Promise<void> {
  if (activeListingsOf(u.phone).length >= MAX_ACTIVE_LISTINGS) return startSell(u); // explains the limit
  u.step = "QL_TEXT";
  u.draft = { mode: "sell", photos: u.draft.photos ?? [] };
  await prompt(u, () =>
    wa.sendButtons(
      u.phone,
      `🏷️ *What are you selling or offering?* Type it in one message:\n\n• _Selling my Defy fridge 250L, good condition, $120_\n• _I do plumbing in Bulawayo, from $20_\n\nWe'll set up the listing for you.`,
      [{ id: "qlsteps", title: "Step by step" }],
    ),
  );
}

/** Haiku read it as an offer: fill the listing in. False = couldn't (no category), so the old way carries on. */
async function startQuickListing(u: User, text: string, read: AiRead, photo?: string): Promise<boolean> {
  const cat = read.category ? getCategory(read.category) : undefined;
  if (!cat || (cat.key === "pharmacy" && !u.pharmacy) || !u.city) return false;
  if (activeListingsOf(u.phone).length >= MAX_ACTIVE_LISTINGS) {
    await startSell(u); // explains the limit
    return true;
  }
  const isItem = cat.kind === "item";
  u.offerHint = { category: cat.key, about: read.about, text, at: Date.now() }; // used if they add a profile next
  u.draft = {
    mode: "sell",
    quick: true,
    kind: cat.kind,
    category: cat.key,
    title: isItem ? fit(read.item ?? subjectOf(text), 60) : undefined,
    text: clean(isItem ? text : read.about ?? text, 300), // services: Haiku's plain one-liner reads better than "ngiphekela…"
    priceCents: isItem ? read.budgetCents ?? null : null,
    priceText: !isItem && read.budgetCents ? `From ${dollars(read.budgetCents)}` : null,
    condition: isItem ? read.condition ?? "good" : null,
    photos: photo ? [photo] : [],
    nationwide: false,
  };
  // Ruth, 6 Dec: a second listing of the same service is usually an update, not a new one.
  const same = !isItem ? activeListingsOf(u.phone).find((l) => l.kind === "service" && l.category === cat.key) : undefined;
  if (same) u.draft.replaceId = same.id;
  track("quick_listing_started", u.phone, { category: cat.key, kind: cat.kind, price: Boolean(u.draft.priceCents ?? read.budgetCents), photo: Boolean(photo) });
  await quickNext(u);
  return true;
}

async function quickNext(u: User): Promise<void> {
  const d = u.draft;
  if (d.kind === "item" && d.priceCents == null) {
    u.step = "QL_PRICE";
    return prompt(u, () => wa.sendText(u.phone, `💵 What's your price for the *${d.title}*, in US dollars? e.g. *120*`));
  }
  if (d.kind === "item" && !d.photos?.length) {
    u.step = "QL_PHOTO";
    const required = PHOTO_REQUIRED.has(d.category ?? "");
    return prompt(u, () =>
      required
        ? wa.sendText(u.phone, `📷 Send *one clear photo* of your ${d.title}: daylight, the whole item, plain background.`)
        : wa.sendButtons(u.phone, `📷 Send *one clear photo* of your ${d.title}: daylight, the whole item, plain background.\n\nListings with a photo get far more buyers.`, [{ id: "ql:nophoto", title: "No photo" }]),
    );
  }
  return quickPreview(u);
}

async function quickPhoto(u: User, mediaId: string): Promise<void> {
  const link = await savePhoto(mediaId);
  if (!link) return void (await wa.sendText(u.phone, "Sorry, that photo didn't come through. Please send it again."));
  u.draft.photos = [...(u.draft.photos ?? []), link].slice(0, 3);
  return quickPreview(u);
}

async function quickPreview(u: User): Promise<void> {
  u.step = "QL_CONFIRM";
  const d = u.draft;
  const isItem = d.kind === "item";
  const price = isItem ? dollars(d.priceCents ?? 0) : d.priceText ?? "Price on request";
  await prompt(u, () =>
    wa.sendButtons(
      u.phone,
      `${d.replaceId && listings.get(d.replaceId)?.active ? `You already list *${catName(d.category ?? "")}* (${d.replaceId}). Update it with this, or add a second listing?\n\n` : ""}*Your listing*\n\n${isItem ? `🏷️ *${d.title}*` : `👤 *${u.name}*`}\n💵 ${price}${isItem && d.condition ? ` · ${CONDITION_LABEL[d.condition]}` : ""}\n📂 ${catName(d.category ?? "")}\n📍 ${cityName(u.city)}${d.text ? `\n"${fit(d.text, 160)}"` : ""}\n\nPost it?`,
      d.replaceId && listings.get(d.replaceId)?.active
        ? [
            { id: "ql:update", title: "🔄 Update mine" },
            { id: "ql:post", title: "➕ Add as new" },
            { id: "ql:cancel", title: "Cancel" },
          ]
        : [
            { id: "ql:post", title: "✅ Post it" },
            { id: "ql:edit", title: "✏️ Change" },
            { id: "ql:cancel", title: "Cancel" },
          ],
      d.photos?.[0] ? { imageUrl: d.photos[0] } : {},
    ),
  );
}

/** A photo sent outside a flow: with a caption, it becomes a listing; without one, we ask what it is. */
async function photoToListing(u: User, mediaId: string, caption: string): Promise<void> {
  const link = await savePhoto(mediaId);
  if (!link) return void (await wa.sendText(u.phone, "Sorry, that photo didn't come through. Please send it again."));
  const words = clean(caption, 300);
  if (words.length >= 3) {
    if (await refusedAsBanned(u, words)) return;
    const read = await readMessage(`Selling: ${words}`, aiCategories(), CITIES);
    if (read && (await startQuickListing(u, words, read, link))) return;
  }
  u.step = "QL_TEXT";
  u.draft = { mode: "sell", photos: [link] };
  await wa.sendText(u.phone, `📸 Nice photo! What are you selling? Type it in one message, e.g. _2-seater couch, good condition, $80_.`);
}

async function askOffer(u: User, text: string, hint?: { category: string | null; about: string | null }): Promise<void> {
  u.step = "OFFER_CHECK";
  u.draft = { mode: "find", text };
  u.offerHint = { category: hint?.category ?? null, about: hint?.about ?? null, text, at: Date.now() };
  track("offer_check", u.phone, {});
  await prompt(u, () =>
    wa.sendButtons(
      u.phone,
      `Do you want to *offer* this on ${env.APP_NAME}? 💼\n\n"${fit(text, 120)}"\n\nIf yes, we'll set up your listing, and people looking for it are sent to you.`,
      [
        { id: "offer:yes", title: "💼 Yes, I offer it" },
        { id: "offer:no", title: "🔍 No, I'm looking" },
      ],
    ),
  );
}

async function explainScoutly(u: User): Promise<void> {
  track("question_answered", u.phone, {});
  u.step = "MENU";
  u.draft = {};
  await showHelp(u);
  await wa.sendButtons(u.phone, "What would you like to do?", [
    { id: "menu:find", title: "🔍 Find something" },
    { id: "menu:sell", title: "💼 Sell or offer" },
  ]);
}

async function notARequest(u: User): Promise<void> {
  track("not_a_request", u.phone, {});
  u.step = "MENU";
  u.draft = {};
  await wa.sendButtons(
    u.phone,
    `👋 Tell me what you're looking for in a few words, e.g. _2-plate stove under $50_ or _plumber in Nkulumane_, and I'll find who has it.\n\nSelling something or offering a service? Tap *Sell or offer*.`,
    [
      { id: "menu:find", title: "🔍 Find something" },
      { id: "menu:sell", title: "💼 Sell or offer" },
      { id: "menu:help", title: "❓ How it works" },
    ],
  );
}

async function askWhichItems(u: User, category: string | undefined, reply?: string): Promise<void> {
  track("asked_which_items", u.phone, { category: category ?? "unknown" });
  u.step = "FIND_TEXT";
  u.draft = { mode: "find", ...(category ? { category, kind: getCategory(category)?.kind } : {}) };
  const eg = getCategory(category ?? "")?.example;
  if (reply) countAiReply(u);
  await wa.sendText(u.phone, reply ? fit(reply, 600) : `Which ones exactly? Name the items, so we can find who has them.${eg ? `\ne.g. _${eg}_` : "\ne.g. _cooking oil 2L, rice 10kg_"}`);
}

const aiCategories = (): AiCategory[] => CATEGORIES.map((c) => ({ key: c.key, name: c.name, kind: c.kind, example: c.example }));

/** AI replies per person per day (questions, greetings): keeps costs and chatter small. */
const AI_REPLIES_PER_DAY = 5;
function canAiReply(u: User): boolean {
  const today = new Date().toISOString().slice(0, 10);
  return !u.aiReplies || u.aiReplies.day !== today || u.aiReplies.n < AI_REPLIES_PER_DAY;
}
function countAiReply(u: User): void {
  const today = new Date().toISOString().slice(0, 10);
  u.aiReplies = u.aiReplies?.day === today ? { day: today, n: u.aiReplies.n + 1 } : { day: today, n: 1 };
}
/** The only facts the AI may use when it answers: Scoutly's own help and rules text. */
const aiFacts = (): string =>
  [
    HOW_IT_WORKS(),
    freeSwaps
      ? "Price: everything on Scoutly is FREE right now (searching, listing and swapping numbers). If asked what it costs, say it's free right now. Don't mention credit prices."
      : `Price: new users get ${WELCOME_CREDITS} free credits when they join. If asked what it costs, always say that, and give the credit prices.`, `Rules: ${env.APP_NAME} only connects people and isn't responsible for any deal. No illegal goods. Medicines: anyone may search; only licensed pharmacies can sell. Typing SUPPORT reaches a person. Typing MENU shows the menu. To sell or offer a service: MENU, then Sell or offer something.`]
    .join("\n\n")
    .replace(/[*_]/g, "");

/** A short AI answer in their language, then the two things they can do. */
async function aiAnswer(u: User, reply: string): Promise<void> {
  countAiReply(u);
  track("ai_replied", u.phone, {});
  u.step = "MENU";
  u.draft = {};
  await wa.sendButtons(u.phone, fit(reply, 900), [
    { id: "menu:find", title: "🔍 Find something" },
    { id: "menu:sell", title: "💼 Sell or offer" },
    { id: "menu:support", title: "🙋 Talk to a person" },
  ]);
}

/** Without the AI (no key, slow, down): the free rules, then the word lists. */
async function rulesRoute(u: User, text: string): Promise<void> {
  if (ABOUT_SCOUTLY.test(text)) return explainScoutly(u);
  if (OFFER_LIKE.test(text)) return askOffer(u, text);
  if (TOO_VAGUE.test(subjectOf(text).trim())) return askWhichItems(u, guessCategory(text));
  return findNow(u, text);
}

async function quickFind(u: User, raw: string, opts: { skipChecks?: boolean } = {}): Promise<void> {
  const text = clean(raw, 300);
  const pickedFirst = Boolean(u.draft.category); // picked from the category list (or "which items?") before typing
  if (opts.skipChecks || pickedFirst || medicineWord(text)) return findNow(u, text); // medicines never go to the AI
  if (NOT_A_REQUEST.test(text)) return notARequest(u);
  // Claude Haiku reads every typed request, so context decides ("my geyser is leaking" = plumbing).
  const read = await readMessage(text, aiCategories(), CITIES, aiFacts(), canAiReply(u));
  track("ai_read", u.phone, { intent: read?.intent ?? "none", category: read?.category ?? "none" });
  if (!read) return rulesRoute(u, text);
  switch (read.intent) {
    case "question":
      return read.reply ? aiAnswer(u, read.reply) : explainScoutly(u);
    case "greeting":
      return read.reply ? aiAnswer(u, read.reply) : notARequest(u);
    case "offer":
      if (await startQuickListing(u, text, read)) return;
      return askOffer(u, text, { category: read.category, about: read.about });
    case "vague":
      return askWhichItems(u, read.category ?? undefined, read.reply ?? undefined);
    case "unclear":
      if (read.reply) return aiAnswer(u, read.reply);
      return rulesRoute(u, text);
    case "find": {
      if (read.category) u.draft.category = read.category;
      // Keep their words, add the plain-English item so sellers' words match ("mbheda" → "double bed").
      const words = read.item && !text.toLowerCase().includes(read.item.toLowerCase()) ? clean(`${text} (${read.item})`, 300) : text;
      return findNow(u, words, { budgetCents: read.budgetCents, city: read.city, when: read.when });
    }
  }
}

async function findNow(u: User, text: string, ai: { budgetCents?: number | null; city?: string | null; when?: "today" | "week" | "flexible" | null } = {}): Promise<void> {
  const got = understand(text, CITIES);
  // The AI fills what the word rules missed (rules win when both found something: they read the exact words).
  if (got.budgetCents === undefined && ai.budgetCents) {
    got.budgetCents = ai.budgetCents;
    got.budgetText = formatUsd(ai.budgetCents).replace(".00", "");
  }
  if (!got.city && ai.city) got.city = ai.city;
  if (!got.when && ai.when && ai.when !== "flexible") got.when = ai.when;
  const keepCategory = u.draft.category; // picked from the category list, or read by AI
  u.draft = {
    mode: "find",
    text,
    budgetCents: got.budgetCents ?? null,
    budgetText: got.budgetText ?? null,
    when: got.when ?? "flexible",
    whenText: got.whenText ?? null,
    anywhere: got.anywhere ?? false,
    ...(got.city && got.city !== u.city ? { city: got.city } : {}),
  };
  track("search_understood", u.phone, { category: got.category ?? keepCategory ?? "unknown", budget: got.budgetCents !== undefined, when: got.when ?? "none" });
  u.draft.understood = Boolean(got.category);
  if (medicineWord(text)) return findMedicine(u);
  // Only compare shop prices when the search is about that kind of product ("toyota hilux" is a car, not brake pads).
  const hits = searchProducts(text, products.values()).filter(
    (p) => livePrices(p).length > 0 && (!got.category || got.category === p.category || (p.category === "building" && got.category === "appliances")), // geysers are sold by hardware shops too
  );
  if (hits.length) {
    if (got.category && getCategory(got.category)) {
      u.draft.category = got.category;
      u.draft.kind = getCategory(got.category)!.kind;
    }
    return showComparison(u, hits);
  }
  const cat = getCategory(keepCategory ?? got.category ?? "");
  if (!cat) return askAnyCategory(u);
  u.draft.category = cat.key;
  u.draft.kind = cat.kind;
  return createNeed(u);
}

/**
 * When the bot can't tell what a search is, it asks ONE question: which category. No "item or
 * service?" step. The 9 most-used categories come first, the rest behind "More categories".
 */
const POPULAR = ["cars", "property", "appliances", "phones", "furniture", "building", "painting", "plumbing", "beauty"];

async function askAnyCategory(u: User, more = false, page = 0): Promise<void> {
  u.step = "CAT_PICK";
  u.draft.mode = u.draft.mode ?? "find";
  const toRow = (c: (typeof CATEGORIES)[number]) => ({ id: `cat:${c.key}`, title: c.name, description: fit(`e.g. ${c.example}`, 72) });
  let rows: { id: string; title: string; description: string }[];
  if (!more) {
    rows = POPULAR.map((k) => getCategory(k)).filter((c): c is (typeof CATEGORIES)[number] => Boolean(c)).slice(0, 9).map(toRow);
    rows.push({ id: "cat:more:0", title: "➕ More categories", description: "Groceries, car parts, clothes, mechanics, events, moving…" });
  } else {
    const rest = CATEGORIES.filter((c) => !POPULAR.includes(c.key));
    const pages = Math.max(1, Math.ceil(rest.length / 9));
    const pg = Math.min(Math.max(0, page), pages - 1);
    rows = rest.slice(pg * 9, pg * 9 + 9).map(toRow);
    if (pages > 1) rows.push({ id: `cat:more:${(pg + 1) % pages}`, title: pg + 1 < pages ? "➕ Even more" : "↩️ Back to start", description: `Page ${pg + 1} of ${pages}` });
  }
  const what = u.draft.text ? fit(subjectOf(u.draft.text), 60) : "";
  await prompt(u, () =>
    wa.sendList(u.phone, what ? `Which category is *${what}* in?` : "Which category?", "Categories", rows.slice(0, 10), more ? "More categories" : "Categories"),
  );
}

// ---------------------------------------------------------------- editing a search after the results

async function searchOptions(u: User, need: Need, intro: string): Promise<void> {
  const broke = ledger.balance(u.phone) < costOf(need.category);
  await wa.sendButtons(
    u.phone,
    intro,
    broke
      ? [
          { id: "menu:credits", title: "💳 Get credits" },
          { id: `alert:on:${need.id}`, title: "🔔 Alert me" },
          { id: `edit:menu:${need.id}`, title: "✏️ Edit search" },
        ]
      : [
          { id: `alert:on:${need.id}`, title: "🔔 Alert me" },
          { id: `edit:menu:${need.id}`, title: "✏️ Edit search" },
          ...(freeSwaps ? [] : [{ id: "menu:credits", title: "💳 My credits" }]),
        ],
  );
}

/** What to say under the results: how many, and (up front) if they can't swap yet. */
function resultsNote(u: User, count: number, cost: number): string {
  const have = ledger.balance(u.phone);
  const many = count === 1 ? "1 match so far. Tap *🔔 Alert me* and we'll send you new ones as they're listed." : `${count} matches, best first.`;
  if (have < cost)
    return `${many}\n\n⚠️ *You have ${credits(have)}*, so you can't swap numbers yet. Get ${credits(BUNDLES[0]?.credits ?? 2)} for ${formatUsd(BUNDLES[0]?.cents ?? 100).replace(".00", "")}.`;
  return `${many} Tap *I'm interested* on a card and we'll ask the seller. ${charged(cost) ? `Swapping numbers uses ${credits(cost)} (you have ${have}).` : "Swapping numbers is free."}`;
}

async function editMenu(u: User, needId: string): Promise<void> {
  const need = needs.get(needId);
  if (!need || need.owner !== u.phone || need.status !== "OPEN") return showMenu(u, "That search has closed. Type what you're looking for to start a new one.");
  const rows = [
    ...(need.kind === "item" ? [{ id: `edit:budget:${need.id}`, title: "💵 Change budget", description: budgetOf(need) ? `Now: ${budgetOf(need)}` : "Now: not set" }] : []),
    need.anywhere
      ? { id: `edit:here:${need.id}`, title: fit(`📍 Only ${cityName(need.city)}`, 24), description: "Now: anywhere in Zimbabwe" }
      : { id: `edit:any:${need.id}`, title: "📍 Search all of Zim", description: `Now: ${cityName(need.city)} only` },
    { id: `edit:cat:${need.id}`, title: "🏷️ Wrong category?", description: `Now: ${catName(need.category)}` },
    { id: "menu:find", title: "🔁 New search" },
    { id: "menu:main", title: "Main menu" },
  ];
  await wa.sendList(u.phone, `Change your search "${fit(need.text, 50)}":`, "Options", rows, "Edit search");
}

/** Closes the old search and runs it again with the change. Held credits on the old one come back. */
async function editSearch(u: User, needId: string, what: string): Promise<void> {
  const need = needs.get(needId);
  if (!need || need.owner !== u.phone || need.status !== "OPEN") return showMenu(u, "That search has closed. Type what you're looking for to start a new one.");
  const base: Draft = {
    mode: "find",
    kind: need.kind,
    category: need.category,
    text: need.text,
    budgetCents: need.budgetCents,
    budgetText: need.budgetText,
    when: need.when,
    whenText: need.whenText,
    anywhere: need.anywhere,
    ...(need.city !== u.city ? { city: need.city } : {}),
    editing: need.id,
  };
  track("search_edited", u.phone, { what });
  if (what === "budget") {
    u.draft = base;
    u.step = "FIND_BUDGET";
    return prompt(u, () => wa.sendButtons(u.phone, "Type your new budget, e.g. _$150_.", [{ id: "budget:skip", title: "No budget" }]));
  }
  if (what === "cat") {
    u.draft = { ...base, category: undefined };
    return askAnyCategory(u);
  }
  u.draft = { ...base, anywhere: what === "any" };
  return createNeed(u);
}

async function askBudget(u: User): Promise<void> {
  u.step = "FIND_BUDGET";
  await prompt(u, () =>
    wa.sendButtons(u.phone, "What's your budget? Type an amount, e.g. _$5_ or _$3,000_.\n\nA budget gets you better replies: sellers know you're serious.", [
      { id: "budget:skip", title: "Not sure yet" },
    ]),
  );
}

async function askWhen(u: User): Promise<void> {
  u.step = "FIND_WHEN";
  await prompt(u, () =>
    wa.sendList(
      u.phone,
      "When do you need it?",
      "Choose",
      [
        { id: "when:today", title: "Today" },
        { id: "when:week", title: "This week" },
        { id: "when:date", title: "Pick a date & time", description: "For bookings, events, appointments" },
        { id: "when:flexible", title: "Flexible" },
      ],
      "When",
    ),
  );
}

async function askWhere(u: User): Promise<void> {
  u.step = "FIND_WHERE";
  await prompt(u, () =>
    wa.sendButtons(u.phone, "Where should we look?", [
      { id: "where:city", title: fit(`In ${cityName(u.city)}`, 20) },
      { id: "where:any", title: "Anywhere in Zim" },
    ]),
  );
}

function whenLabel(d: { when?: WhenKey; whenText?: string | null }): string {
  return d.when === "date" && d.whenText ? d.whenText : WHEN_LABEL[d.when ?? "flexible"];
}

async function findSummary(u: User): Promise<void> {
  u.step = "FIND_CONFIRM";
  const d = u.draft;
  await prompt(u, () =>
    wa.sendButtons(
      u.phone,
      `*Check your post*\n\n🔎 "${d.text}"\n🏷️ ${catName(d.category ?? "")}\n💵 Budget: ${d.budgetText ?? "not sure yet"}\n⏱ ${whenLabel(d)}\n📍 ${d.anywhere ? "Anywhere in Zimbabwe" : cityName(u.city)}\n\nYour number stays private until you choose to swap.`,
      [
        { id: "need:post", title: "Post it" },
        { id: "need:cancel", title: "Cancel" },
      ],
    ),
  );
}

async function createNeed(u: User): Promise<void> {
  const d = u.draft;
  const cat = getCategory(d.category ?? "");
  if (!cat || !d.text || !u.city) return showMenu(u, "Something went missing. Let's start again.");
  // Categories with shops (phones): one quick budget question, so sellers and shops reply with the right thing.
  if (cat.kind === "item" && cat.key !== "carparts" && Object.values(REQUEST_KINDS).includes(cat.key) && d.budgetCents == null && !d.budgetText && !d.budgetAsked && !d.editing)
    return askQuickBudget(u);
  if (d.editing) {
    const old = needs.get(d.editing);
    if (old && old.owner === u.phone && old.status === "OPEN") await closeNeed(old, "CLOSED");
  }
  const need: Need = {
    id: `N-${++needSeq}`,
    owner: u.phone,
    kind: cat.kind,
    category: cat.key,
    city: d.city ?? u.city,
    anywhere: d.anywhere ?? false,
    text: d.text,
    budgetText: d.budgetText ?? null,
    budgetCents: d.budgetCents ?? null,
    when: d.when ?? "flexible",
    whenText: d.whenText ?? null,
    understood: d.understood ?? true,
    also: alsoCategories(d.text, cat.key),
    alert: false,
    createdAt: Date.now(),
    status: "OPEN",
    connections: 0,
  };
  needs.set(need.id, need);
  u.draft = {};
  u.step = "MENU";
  u.reprompt = null;
  console.log(`[NEED] ${need.id} posted (${need.category})`);
  track("post_created", u.phone, { category: need.category, kind: need.kind, has_budget: need.budgetCents !== null, anywhere: need.anywhere, dated: need.when === "date" });
  if (need.kind === "item") return showItemCards(u, need);
  return sendToProviders(u, need);
}

/** Only the listings that are exactly what was asked for (Haiku). AI off or no answer: the rule-based list as it is. */
async function exactOnly<T extends Listing>(request: string, list: T[]): Promise<T[]> {
  if (!list.length) return list;
  const ids = await pickExact(request, list.map((l) => ({ id: l.id, title: l.title, text: l.text })));
  if (ids === null) return list;
  const keep = new Set(ids);
  if (keep.size < list.length) track("ai_match_removed", "system", { removed: list.length - keep.size });
  return list.filter((l) => keep.has(l.id));
}

/** Picks one live sponsored card for this search, if any. Rotates by fewest views. */
function pickAd(category: string, city: string): Ad | null {
  const ad = [...ads.values()]
    .filter((a) => a.status === "LIVE" && a.category === category && (a.city === null || a.city === city) && ledger.balance(a.owner) >= AD_TAP_COST)
    .sort((x, y) => x.views - y.views)[0];
  if (ad) ad.views += 1;
  return ad ?? null;
}

async function showItemCards(u: User, need: Need): Promise<void> {
  const shops = shopsFor(need.category, need.anywhere ? null : need.city, u.phone);
  const limit = shops.length ? PEOPLE_CARDS_WITH_SHOPS : CARDS_PER_RESULT;
  // Rules pick the candidates; Haiku then drops any that aren't the actual thing (an iPhone search never shows a laptop).
  const found = (await exactOnly(need.text, rankItems({ ...need, kind: "item" }, [...listings.values()].filter((l) => l.kind === "item"), 15))).slice(0, limit);
  await showItemCardsNow(u, need, found, shops);
  // Cards shown, but none shares a word with the request (AI off): makers get it too.
  const makersCat = MADE_TO_ORDER[need.category];
  if (!makersCat || need.also?.includes(makersCat)) return;
  if (found.length && found.every((l) => overlap({ ...need, kind: "item" }, l) === 0)) await sendToMakers(u, need, true);
}

async function showItemCardsNow(u: User, need: Need, found: Listing[], shops: ReturnType<typeof shopsFor>): Promise<void> {
  const ad = pickAd(need.category, need.city);
  const cost = costOf(need.category);
  track(found.length || shops.length ? "cards_shown" : "post_no_match", u.phone, { category: need.category, count: found.length, shops: shops.length, sponsored: Boolean(ad) });

  if (found.length === 0 && shops.length && need.category === "carparts") {
    if (ad) await sendAdCard(u.phone, ad);
    track("spares_auto_asked", u.phone, { shops: shops.length });
    return askAllShops(u, need.id); // one message to the buyer: "Sent to N shops. Their replies will come here."
  }
  if (found.length === 0 && shops.length) {
    if (ad) await sendAdCard(u.phone, ad);
    await sendShopList(u, need, shops);
    return shopOptions(u, need, `🔎 ${searchLine(need)}\n\nNobody is selling this privately ${need.anywhere ? "on Scoutly" : `in ${cityName(need.city)}`} yet, but the shops above are. Tap *Ask all shops* and they'll reply here with what they have.`);
  }
  if (found.length === 0) {
    if (ad) await sendAdCard(u.phone, ad);
    // Nobody selling it: people who can MAKE it get it as a job ("mbheda" → carpenters). Zolile, 2 Dec.
    const makers = await sendToMakers(u, need);
    if (makers) return;
    void alertNoMatch(u, need);
    if (need.category === "groceries" || need.category === "carparts")
      return void (await wa.sendButtons(
        u.phone,
        `🔎 ${searchLine(need)}\n\nNo shop has sent a price for *${fit(subjectOf(need.text), 50)}* yet. Tap *Alert me* and we'll message you when one does.`,
        [
          { id: `alert:on:${need.id}`, title: "🔔 Alert me" },
          { id: `edit:menu:${need.id}`, title: "✏️ Edit search" },
        ],
      ));
    return searchOptions(
      u,
      need,
      `🔎 ${searchLine(need)}\n\nNobody is selling this ${need.anywhere ? "on Scoutly" : `in ${cityName(need.city)}`} yet. Tap *Alert me* and we'll message you as soon as someone lists it.`,
    );
  }

  const cards: CarouselCard[] = found.map((l) => ({
    imageUrl: cardImage(l),
    text: cardText(l),
    buttons: [{ id: `int:${l.id}:${need.id}`, title: "I'm interested" }],
  }));
  if (ad) cards.push({ imageUrl: ad.photo ?? demoPhoto("no-photo.jpg"), text: `Sponsored\n${fit(ad.text, 140)}`, buttons: [{ id: `adtap:${ad.id}`, title: "Contact them" }] });

  const intro = `${found.length === 1 ? "1 match" : `${found.length} matches`} for *${fit(subjectOf(need.text), 50)}*${found.length > 1 ? ", best first. Swipe to compare 👉" : "."}`;
  let sent = false;
  if (cards.length >= 2) sent = await wa.sendCarousel(u.phone, intro, cards);
  if (!sent) {
    // Backup: one picture card per listing (works everywhere). Max 5 to keep the chat tidy.
    if (cards.length >= 2) {
      console.warn("[WA] carousel refused, sending single picture cards instead");
      await wa.sendText(u.phone, intro.replace(" Swipe to compare 👉", ""));
    }
    sent = true;
    for (const c of cards.slice(0, 5)) {
      if (!(await wa.sendButtons(u.phone, c.text, c.buttons, { imageUrl: c.imageUrl }))) {
        sent = false;
        break;
      }
    }
  }
  if (!sent) {
    await wa.sendList(
      u.phone,
      intro.replace(" Swipe to compare 👉", " Tap one:"),
      "See matches",
      found.slice(0, 10).map((l) => ({ id: `int:${l.id}:${need.id}`, title: fit(l.title, 24), description: fit(`${priceLabel(l)} · ${l.condition ? CONDITION_LABEL[l.condition] : ""} · ${badges(l)}`, 72) })),
      "Matches",
    );
  }
  if (shops.length) {
    await sendShopList(u, need, shops);
    return shopOptions(u, need, `🔎 ${searchLine(need)}\n\n${resultsNote(u, found.length, cost)}`);
  }
  await searchOptions(
    u,
    need,
    `🔎 ${searchLine(need)}\n\n${resultsNote(u, found.length, cost)}`,
  );
}

/** One line showing what we understood, so people can spot a wrong guess: category · budget · town. */
function searchLine(need: Need): string {
  return [catName(need.category), budgetOf(need) ? `up to ${budgetOf(need)}` : null, need.when !== "flexible" ? whenLabel(need) : null, need.anywhere ? "anywhere in Zim" : cityName(need.city)]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Zolile, 2 Dec: hand-matching while sellers are few. When a real post finds nobody, the admin gets the request,
 * a link to forward to a possible seller (no customer details in it) and a ready REPLY for the customer.
 * Once per post; the admin's own posts are skipped.
 */
async function alertNoMatch(u: User, need: Need): Promise<void> {
  if (!env.ADMIN_PHONE || isAdmin(u.phone) || need.noMatchAlerted) return;
  need.noMatchAlerted = true;
  track("admin_no_match_alert", u.phone, { category: need.category, need: need.id });
  const what = fit(need.text.match(/\(([^()]{2,60})\)$/)?.[1] ?? subjectOf(need.text), 50); // the AI's plain-English item, if any
  const first = (u.profile?.name ?? u.name ?? "there").split(" ")[0];
  const town = need.anywhere ? "Zimbabwe" : cityName(need.city);
  const service = getCategory(need.category)?.kind === "service";
  const forSeller = need.category === "pharmacy"
    ? `Hi 👋 Someone in ${town} is looking for medicine on Scoutly. If you're a licensed pharmacy, join free and requests come straight to you: wa.me/${env.BOT_PHONE}?text=PHARMACY` // no medicine names to strangers
    : `Hi 👋 Someone in ${town} is looking for ${what}${budgetOf(need) ? ` (budget up to ${budgetOf(need)})` : ""}. ${service ? "If you do this work" : "If you have one"}, list it free on Scoutly and they'll be sent straight to you: wa.me/${env.BOT_PHONE}?text=Hi`;
  await tell(
    env.ADMIN_PHONE,
    `🙋 *Nobody found yet* (${need.id})\n${nameOf(u.phone)} (${prettyPhone(u.phone)}) wants:\n"${fit(need.text.replace(/\s+/g, " "), 160)}"\n${searchLine(need)}\n\nThe post stays open ${NEED_TTL_DAYS} days. Anyone who lists a match gets it automatically.\n\n*1. Find a seller:* tap to forward this to a contact or group (the customer's details aren't in it):\nhttps://wa.me/?text=${encodeURIComponent(forSeller)}\n\n*2. Tell the customer you're on it:*\nREPLY ${u.phone.replace(/^263/, "0")} Hi ${first} 👋 We're personally looking for ${service ? "someone" : "a seller"} for your request. We'll message you here as soon as we find one 🙏`,
  );
}

async function sendAdCard(to: string, ad: Ad): Promise<void> {
  await wa.sendButtons(to, `📣 *Sponsored*\n${ad.text}`, [{ id: `adtap:${ad.id}`, title: "Contact them" }], ad.photo ? { imageUrl: ad.photo } : {});
}

/** Item categories where a service provider can make the thing to order. */
const MADE_TO_ORDER: Record<string, string> = { furniture: "carpentry" };

/**
 * When nobody is selling an item, send the request to people who can make it, as a job with quotes.
 * Returns how many got it (0 = none listed, the normal "nobody yet" path carries on).
 */
async function sendToMakers(u: User, need: Need, afterCards = false): Promise<number> {
  const makersCat = MADE_TO_ORDER[need.category];
  if (!makersCat) return 0;
  const withMakers = { ...need, also: [...new Set([...(need.also ?? []), makersCat])] };
  const matches = rankProviders({ ...withMakers, kind: "service" }, [...listings.values()].filter((l) => l.kind === "service" && l.category === makersCat), new Set(), LEADS_PER_NEED);
  if (!matches.length) return 0;
  need.also = withMakers.also; // so the job stays valid when they reply
  const people = getCategory(makersCat)?.people ?? "makers";
  track("sent_to_makers", u.phone, { category: need.category, makers: makersCat, count: matches.length });
  await wa.sendText(
    u.phone,
    `${afterCards ? `🪚 Not quite what you want? We've also sent your request to ${plural(matches.length, "provider")} (${people}) who can *make* it for you.` : `🔎 ${searchLine(need)}\n\nNobody is selling one ${need.anywhere ? "on Scoutly" : `in ${cityName(need.city)}`} right now, so we've sent your request to ${plural(matches.length, "provider")} (${people}) who can *make* it for you.`}\n\nTheir quotes will arrive here, and you choose who to swap numbers with. Your number stays private until then.`,
  );
  for (const l of matches) await createProviderLead(need, l);
  return matches.length;
}

/**
 * Zolile, 3 Dec: people choose seller or shop themselves; Haiku then checks each new listing.
 * Wrong category (a fridge under Furniture) → moved, and the seller is told. Sounds like a shop → the seller is
 * invited to apply as a shop and the admin is told. Same kind only (an item stays an item); pharmacy never.
 */
async function checkListing(l: Listing, tellOwner: boolean): Promise<void> {
  if (l.aiChecked || l.category === "pharmacy" || l.sample) return;
  const owner = users.get(l.owner);
  const words = `${l.kind === "service" ? "" : `${l.title}. `}${l.text ?? ""}`.trim();
  if (!owner || words.length < 3) return;
  const cats = aiCategories().filter((c) => c.kind === l.kind && c.key !== "pharmacy");
  const read = await readMessage(`Listing ${l.kind === "item" ? "for sale" : "of a service offered"}: ${words}`.slice(0, 400), cats, CITIES);
  if (!read) return; // AI off or slow: try again next start-up
  l.aiChecked = true;
  const from = l.category;
  const to = read.category;
  const alreadyThere = [...listings.values()].some((x) => x.id !== l.id && x.owner === l.owner && x.active && x.category === to);
  if (to && to !== from && to !== "other" && getCategory(to)?.kind === l.kind && !alreadyThere) {
    l.category = to;
    if (l.kind === "service" && l.title.endsWith(` · ${catName(from)}`)) l.title = l.title.replace(` · ${catName(from)}`, ` · ${catName(to)}`);
    track("listing_auto_moved", l.owner, { id: l.id, from, to });
    console.log(`[LISTING] ${l.id} moved ${from} → ${to} (AI)`);
    if (tellOwner) await tell(l.owner, `📂 We've put your listing *${fit(l.title, 50)}* under *${catName(to)}* instead of ${catName(from)}, so the right people find it.\n\nWrong? Type SUPPORT and tell us.`);
    if (env.ADMIN_PHONE) await tell(env.ADMIN_PHONE, `📂 AI moved ${l.id} "${fit(l.title, 50)}" (${nameOf(l.owner)}) from ${catName(from)} to *${catName(to)}*. Undo: MOVE ${l.id} ${from}`);
  }
  if (read.shop && l.kind === "item" && !owner.shop && !owner.shopInvitedAt) {
    owner.shopInvitedAt = Date.now();
    track("shop_suggested", l.owner, { id: l.id });
    if (tellOwner)
      await tell(l.owner, `🏪 It sounds like you run a shop. Shops on ${env.APP_NAME} can send a price list, show up in price comparisons, and customers can get your number${freeSwaps ? "" : " for 1 credit"}.\n\nWant that? Type *SHOP* to apply (free; we check and approve). Or carry on as you are.`);
    if (env.ADMIN_PHONE) await tell(env.ADMIN_PHONE, `🏪 ${nameOf(l.owner)} (${prettyPhone(l.owner)}) looks like a shop (listing ${l.id} "${fit(l.title, 50)}"). ${tellOwner ? "They've been invited to type SHOP." : "Invite them, or approve with SHOP " + l.owner.replace(/^263/, "0")}`);
  }
}

/**
 * Zolile, 3 Dec: a "fuel saver" is a small car. The first AI check moved Courage's O-535 to Car parts; put it back
 * in Cars, silently (no message to the seller), and close the admin's mistyped "MOVE 0-535 cars" post (N-1034).
 */
async function fuelSaverFix(): Promise<void> {
  for (const l of listings.values()) {
    if (l.category === "carparts" && /fuel ?-?savers?/i.test(`${l.title} ${l.text ?? ""}`)) {
      l.category = "cars";
      l.aiChecked = true;
      console.log(`[LISTING] ${l.id} back to cars (fuel saver)`);
    }
  }
  const typo = needs.get("N-1034");
  if (typo && typo.status === "OPEN" && /^MOVE 0-535/i.test(typo.text)) await closeNeed(typo, "CLOSED");
}

/** Zolile, 6 Dec: Ruth has two accounting listings (the vague first one, then her full one) and the name "ruththefirst".
 * Hide the vague one and use the name she typed, "Ruth". Silent: nothing is sent to her. Runs once. */
function ruthTidy(): void {
  const phone = "263784408791";
  const u = users.get(phone);
  if (!u) return;
  const vague = listings.get("O-546");
  if (vague && vague.owner === phone && vague.active && listings.get("O-547")?.active) {
    vague.active = false;
    console.log("[LISTING] O-546 hidden (Ruth's duplicate)");
  }
  if (u.name === "ruththefirst") setDisplayName(u, "Ruth");
}

/** Zolile, 6 Dec: Ruth's accounting services went under "Something else" before Accounting & tax existed. Silent. */
function ruthAccountingFix(): void {
  const phone = "263784408791";
  for (const l of listings.values())
    if (l.owner === phone && l.category === "other" && /bookkeep|tax|payroll|account/i.test(l.text ?? "")) {
      l.category = "accounting";
      l.title = l.title.replace(" · Something else", " · Accounting & tax");
      console.log(`[LISTING] ${l.id} → accounting (Ruth)`);
    }
  const u = users.get(phone);
  if (u?.draft.quick && u.draft.category === "other") u.draft.category = "accounting"; // preview not posted yet
}

/** Once, at start-up: Haiku checks listings made before it was added (admin is told, sellers aren't). */
async function checkOldListings(): Promise<void> {
  for (const l of [...listings.values()].filter((x) => x.active && !x.aiChecked && !x.sample)) await checkListing(l, false);
}

async function sendToProviders(u: User, need: Need): Promise<void> {
  const matches = rankProviders({ ...need, kind: "service" }, [...listings.values()].filter((l) => l.kind === "service"), new Set(), LEADS_PER_NEED);
  const people = getCategory(need.category)?.people ?? "people";
  const ad = pickAd(need.category, need.city);
  track(matches.length ? "leads_sent" : "post_no_match", u.phone, { category: need.category, count: matches.length });
  if (matches.length === 0) {
    await wa.sendText(u.phone, `✅ Posted (${need.id}).\n\nNo ${people} ${need.anywhere ? "on Scoutly" : `in ${cityName(need.city)}`} are listed yet. Your post stays open for ${NEED_TTL_DAYS} days, and we'll send it to anyone who joins.`);
  } else {
    await wa.sendText(
      u.phone,
      `✅ Posted (${need.id}).\n\nWe've sent it to ${plural(matches.length, "provider")} (${people}). Their quotes will arrive here, and you choose who to swap numbers with. Your number stays private until then.`,
    );
  }
  if (ad) await sendAdCard(u.phone, ad);
  for (const l of matches) await createProviderLead(need, l);
  if (matches.length === 0) {
    await searchOptions(u, need, `🔎 ${searchLine(need)}\n\nTap *Alert me* to hear when someone joins, or *Edit search* if we got something wrong.`);
    void alertNoMatch(u, need);
  }
}

// ---------------------------------------------------------------- phone shops: list, paid number, Ask all shops

async function askQuickBudget(u: User): Promise<void> {
  u.step = "QUICK_BUDGET";
  u.draft.budgetAsked = true;
  await prompt(u, () =>
    wa.sendList(
      u.phone,
      `Quick question: what's your budget for *${fit(subjectOf(u.draft.text ?? ""), 50)}*?\n\nIt helps sellers and shops reply with the right thing. You can also type an amount, e.g. _$150_.`,
      "Choose budget",
      [
        { id: "qb:100", title: "Up to $100" },
        { id: "qb:300", title: "Up to $300" },
        { id: "qb:more", title: "More than $300" },
        { id: "qb:skip", title: "Skip", description: "Show me everything" },
      ],
      "Budget",
    ),
  );
}

function shopAreaLabel(s: NonNullable<User["shop"]>): string {
  return s.area ? SHOP_AREAS[s.area] : "Area not given";
}

/** All the shops in one list message: names, areas and hours. No photos, no numbers. */
async function sendShopList(u: User, need: Need, shops: User[]): Promise<void> {
  await wa.sendList(
    u.phone,
    `🏪 *Shops that sell ${catName(need.category).toLowerCase()}* (${shops.length}). Tap one to see it${freeSwaps ? " and get its number free" : `. A shop's number costs ${credits(SHOP_CONTACT_COST)}`}, or tap *Ask all shops* below and they'll reply here.`,
    "See shops",
    shops.slice(0, 10).map((s) => ({ id: `shopc:${s.phone}:${need.id}`, title: fit(s.shop!.name, 24), description: fit(`${shopAreaLabel(s.shop!)} · ${s.shop!.details}`, 72) })),
    "Shops",
  );
}

async function shopOptions(u: User, need: Need, intro: string): Promise<void> {
  await wa.sendButtons(u.phone, intro, [
    ...(need.shopAsks?.length ? [] : [{ id: `askshops:${need.id}`, title: "📣 Ask all shops" }]),
    { id: `alert:on:${need.id}`, title: "🔔 Alert me" },
    { id: `edit:menu:${need.id}`, title: "✏️ Edit search" },
  ]);
}

const shopKey = (buyer: string, shop: string) => `shop:${buyer}:${shop}`;

/** A shop from the list (or a shop's reply): name, area, hours, its reply if any. The number costs 1 credit. */
async function showShopCard(u: User, shopPhone: string, needId: string | null): Promise<void> {
  const s = users.get(shopPhone)?.shop;
  if (!s) return void (await wa.sendText(u.phone, "That shop isn't listed any more."));
  if (shopPhone === u.phone) return void (await wa.sendText(u.phone, "That's your own shop 🙂"));
  if (ledger.hasSpent(shopKey(u.phone, shopPhone))) return getShopNumber(u, shopPhone, needId);
  track("shop_viewed", u.phone, { kind: s.kind ?? "groceries" });
  const reply = needId ? needs.get(needId)?.shopAsks?.find((a) => a.shop === shopPhone && a.reply)?.reply : null;
  await wa.sendButtons(
    u.phone,
    `🏪 *${s.name}*\n📍 ${shopAreaLabel(s)}\n🕒 ${s.details}${reply ? `\n\n💬 They replied: "${reply}"` : ""}\n\n${freeSwaps ? "Get their WhatsApp number and chat link. It's free." : `Get their WhatsApp number and chat link for ${credits(SHOP_CONTACT_COST)} (you have ${ledger.balance(u.phone)}). You pay once; after that this shop's number is always free for you.`}`,
    [
      { id: `shopget:${shopPhone}:${needId ?? "-"}`, title: "📞 Get number" },
      { id: "menu:main", title: "Main menu" },
    ],
    s.photo ? { imageUrl: s.photo } : {},
  );
}

/** Spends 1 credit (once per buyer and shop, unique ledger key), then shows the number and tells the shop. */
async function getShopNumber(u: User, shopPhone: string, needId: string | null): Promise<void> {
  const s = users.get(shopPhone)?.shop;
  if (!s) return void (await wa.sendText(u.phone, "That shop isn't listed any more."));
  if (shopPhone === u.phone) return void (await wa.sendText(u.phone, "That's your own shop 🙂"));
  const key = shopKey(u.phone, shopPhone);
  const paidBefore = ledger.hasSpent(key);
  if (!paidBefore) {
    if (!freeSwaps && !ledger.spend(u.phone, SHOP_CONTACT_COST, key)) {
      u.pendingShop = { shop: shopPhone, needId };
      track("out_of_credits", u.phone, { role: "buyer", category: "shop" });
      return void (await wa.sendButtons(
        u.phone,
        `${s.name}'s number uses ${credits(SHOP_CONTACT_COST)}. You have ${credits(ledger.balance(u.phone))}.\n\nBuy credits from ${formatUsd(BUNDLES[0]?.cents ?? 100).replace(".00", "")} and *we'll send the number straight after you pay*.`,
        [
          { id: "menu:credits", title: "💳 Buy credits" },
          { id: "menu:main", title: "Main menu" },
        ],
      ));
    }
    track("shop_contacted", u.phone, { kind: s.kind ?? "groceries" });
  }
  const need = needId ? needs.get(needId) : undefined;
  await wa.sendText(
    u.phone,
    `✅ *${s.name}*\n📍 ${shopAreaLabel(s)}\n🕒 ${s.details}\n\n📞 ${prettyPhone(shopPhone)}\n💬 Tap to chat: ${chatLink(shopPhone, SCOUTLY_HELLO)}\n\nCheck the item in the shop before you pay, and ask for a receipt and the warranty.\n\n${freeSwaps ? "" : `${paidBefore ? "Already unlocked: no credit used." : `${credits(SHOP_CONTACT_COST)} used.`} Balance: ${credits(ledger.balance(u.phone))}.\n`}${LIABILITY}`,
  );
  if (!paidBefore)
    await tell(shopPhone, `📲 *${nameOf(u.phone)}* got your shop's number through Scoutly${need ? `, looking for "${fit(need.text, 60)}"` : ""}. They may message you on WhatsApp soon.`);
}

/** Sends the buyer's request to every matching shop (max 10), once per search. Replies come back to the buyer. */
async function askAllShops(u: User, needId: string): Promise<void> {
  const need = needs.get(needId);
  if (!need || need.owner !== u.phone || need.status !== "OPEN") return showMenu(u, "That search has closed. Type what you're looking for to start a new one.");
  if (need.shopAsks?.length) return void (await wa.sendText(u.phone, `We've already sent this to ${plural(need.shopAsks.length, "shop")}. Their replies will come here.`));
  const shops = shopsFor(need.category, need.anywhere ? null : need.city, u.phone).slice(0, SHOP_ASK_MAX);
  if (!shops.length) return void (await wa.sendText(u.phone, "No shops sell this on Scoutly yet. Tap *Alert me* on your search and we'll tell you when one joins."));
  need.shopAsks = shops.map((s) => ({ shop: s.phone, status: "ASKED", reply: null, at: Date.now() }));
  track("shops_asked", u.phone, { category: need.category, shops: shops.length });
  await wa.sendText(u.phone, `📣 Sent to ${plural(shops.length, "shop")}. Their replies will come here. ${freeSwaps ? "Getting a shop's number is free." : `Reading a reply is free; a shop's number uses ${credits(SHOP_CONTACT_COST)}.`}`);
  for (const s of shops)
    await wa.sendButtons(
      s.phone,
      `📣 *Buyer request · ${catName(need.category)}*\n\n"${need.text}"${budgetOf(need) ? `\n💵 Budget: up to ${budgetOf(need)}` : need.category === "carparts" ? "" : "\n💵 Budget: not given"}\n📍 ${cityName(need.city)}\n\nDo you have it? Tap *Reply with price* and type what you have and the price${need.category === "carparts" ? " (for several parts, a price for each)" : ""}. The buyer sees your shop's name and your reply. Free for you.`,
      [
        { id: `sreq:yes:${need.id}`, title: "💵 Reply with price" },
        { id: `sreq:no:${need.id}`, title: "❌ Not available" },
      ],
    );
}

async function shopRequestAnswer(u: User, needId: string, yes: boolean): Promise<void> {
  const need = needs.get(needId);
  const ask = need?.shopAsks?.find((a) => a.shop === u.phone);
  if (!need || !ask || !u.shop) return void (await wa.sendText(u.phone, "That request is no longer available."));
  if (need.status !== "OPEN") return void (await wa.sendText(u.phone, "Sorry, the buyer has already found one or closed this request."));
  if (ask.status === "REPLIED") return void (await wa.sendText(u.phone, "You've already replied to this one. If the buyer wants it, they'll message you."));
  if (!yes) {
    ask.status = "NO";
    return void (await wa.sendText(u.phone, "Okay, thanks. We'll send you the next one."));
  }
  u.offerNeedId = need.id;
  u.step = "SHOP_OFFER";
  await prompt(u, () =>
    wa.sendText(u.phone, `💬 Type what you have and the price in *one message*.\n\nFor example: _${need.category === "carparts" ? "Throttle body $45, wheel bearings $18 each, in stock" : need.category === "building" ? "Cement 50kg $11, 20 bags in stock" : "Samsung A15 128GB, new, $150, in stock"}_\n\nNo phone numbers or links: buyers get your number through Scoutly.`),
  );
}

async function sendShopOffer(u: User, reply: string): Promise<void> {
  const need = needs.get(u.offerNeedId ?? "");
  const ask = need?.shopAsks?.find((a) => a.shop === u.phone);
  u.offerNeedId = null;
  u.step = "MENU";
  u.reprompt = null;
  if (!need || !ask || !u.shop || need.status !== "OPEN") return void (await wa.sendText(u.phone, "Sorry, this request has closed."));
  if (ask.status === "REPLIED") return void (await wa.sendText(u.phone, "You've already replied to this one."));
  ask.status = "REPLIED";
  ask.reply = reply;
  ask.at = Date.now();
  track("shop_replied", u.phone, { category: need.category });
  await wa.sendText(u.phone, "👍 Sent to the buyer. If they want it, they'll get your number and message you.");
  await wa.sendButtons(
    need.owner,
    `🏪 *${u.shop.name}* (${shopAreaLabel(u.shop)}) replied to "${fit(need.text, 50)}":\n\n💬 "${reply}"\n\n${freeSwaps ? "Get their number free." : `Get their number for ${credits(SHOP_CONTACT_COST)} (you have ${ledger.balance(need.owner)}).`}`,
    [
      { id: `shopget:${u.phone}:${need.id}`, title: "📞 Get number" },
      { id: "menu:main", title: "Main menu" },
    ],
  );
}

// ---------------------------------------------------------------- selling something

async function startSell(u: User): Promise<void> {
  if (!u.profile) return startProfile(u, "Before you list, let's set up your profile. People see it before they swap numbers with you. It takes 1 minute.", "sell");
  if (activeListingsOf(u.phone).length >= MAX_ACTIVE_LISTINGS) {
    await wa.sendText(u.phone, `You already have ${MAX_ACTIVE_LISTINGS} active listings. Mark one as sold or pause it in *My posts* to add another.`);
    return showMenu(u, "Main menu");
  }
  const hint = freshOfferHint(u);
  const cat = hint?.category ? getCategory(hint.category) : undefined;
  if (cat && cat.key !== "other" && (cat.key !== "pharmacy" || u.pharmacy)) {
    u.step = "OFFER_CAT";
    u.draft = { mode: "sell", category: cat.key, kind: cat.kind };
    return prompt(u, () =>
      wa.sendButtons(u.phone, `We'll list ${cat.kind === "item" ? "it" : "you"} under *${cat.name}*, so people looking for ${cat.kind === "item" ? "it" : "this"} are sent to you. Is that right?`, [
        { id: "offcat:yes", title: "✅ Yes" },
        { id: "offcat:change", title: "Change category" },
      ]),
    );
  }
  return askKind(u, "sell");
}

/** Haiku's hint from "I do catering…", for an hour after they said it. */
function freshOfferHint(u: User): User["offerHint"] {
  if (!u.offerHint || Date.now() - u.offerHint.at > 3600_000) return undefined;
  return u.offerHint;
}

async function askSellTitle(u: User): Promise<void> {
  u.step = "SELL_TITLE";
  await prompt(u, () =>
    wa.sendText(
      u.phone,
      u.draft.category === "cars"
        ? "Which car is it? Type the *year, make and model*.\n\nFor example: _2014 Honda Fit_ or _Toyota Vitz 2010_"
        : `What are you selling? Name it in a few words.\n\nFor example: _${getCategory(u.draft.category ?? "")?.listTitle ?? "what it is, brand and size"}_`,
    ),
  );
}

async function askMileage(u: User): Promise<void> {
  u.step = "SELL_MILEAGE";
  await prompt(u, () => wa.sendButtons(u.phone, "What's the *mileage*? e.g. _98000_ or _98k_", [{ id: "km:skip", title: "Not sure" }]));
}

async function askSellDesc(u: User): Promise<void> {
  u.step = "SELL_DESC";
  const suggest = freshOfferHint(u)?.about ?? null;
  if (u.draft.kind === "service" && suggest) {
    return prompt(u, () =>
      wa.sendButtons(u.phone, `Describe your service in one or two lines. Buyers see this.\n\nHow about:\n_${suggest}_\n\nTap *Use this*, or type your own.`, [{ id: "desc:ai", title: "✅ Use this" }]),
    );
  }
  if (u.draft.kind === "service") {
    return prompt(u, () =>
      wa.sendText(u.phone, `Describe your service in one or two lines. Buyers see this.\n\nFor example: _${getCategory(u.draft.category ?? "")?.listDesc ?? "what you do and your experience"}_`),
    );
  }
  await prompt(u, () =>
    wa.sendButtons(u.phone, `Add a short description: size, model, condition, anything buyers should know.\n\nFor example: _${getCategory(u.draft.category ?? "")?.listDesc ?? "size, model and condition"}_`, [
      { id: "desc:skip", title: "Skip" },
    ]),
  );
}

async function askCondition(u: User): Promise<void> {
  u.step = "SELL_COND";
  await prompt(u, () =>
    wa.sendButtons(u.phone, "Is it new or pre-loved?", [
      { id: "cond:new", title: "New" },
      { id: "cond:good", title: "Pre-loved: good" },
      { id: "cond:used", title: "Pre-loved: used" },
    ]),
  );
}

async function askPrice(u: User): Promise<void> {
  u.step = "SELL_PRICE";
  if (u.draft.kind === "item") return prompt(u, () => wa.sendText(u.phone, "What's your price in US dollars? e.g. *520*"));
  await prompt(u, () =>
    wa.sendButtons(
      u.phone,
      "What do you charge? Type one price, e.g. _From $15 call-out_.\n\nOr a price per town in *one message*, e.g.\n_Bulawayo 1200-1800, Gwanda 1500-2200, Plumtree 1600_\n\nOr tap Skip.",
      [{ id: "price:skip", title: "Skip" }],
    ),
  );
}

function serviceListingsOf(phone: string): Listing[] {
  return [...listings.values()].filter((l) => l.owner === phone && l.kind === "service" && l.active && !l.sold);
}

async function askTownPrices(u: User): Promise<void> {
  u.step = "SVC_PRICES";
  const now = serviceListingsOf(u.phone).find((l) => l.townPrices?.length);
  await prompt(u, () =>
    wa.sendText(
      u.phone,
      `💲 Type your prices per town in *one message*, e.g.\n_Bulawayo 1200-1800, Gwanda 1500-2200, Plumtree 1600_${now?.townPrices ? `\n\nNow: ${townPriceLine(now.townPrices)}` : ""}\n\nCustomers only see the price for their own town. Type MENU to cancel.`,
    ),
  );
}

/** Sets the town prices on all of a provider's live services. Returns how many listings changed. */
function applyTownPrices(phone: string, towns: TownPrice[]): number {
  const mine = serviceListingsOf(phone);
  for (const l of mine) {
    l.townPrices = towns;
    l.priceText = (priceForTown(towns, l.city, l.city) ?? towns[0]!).text;
  }
  return mine.length;
}

/** One message sets the town prices on all of this provider's live services. */
async function saveTownPrices(u: User, text: string): Promise<void> {
  const towns = parseTownPrices(text, CITIES);
  if (!towns.length) {
    u.step = "SVC_PRICES";
    return void (await wa.sendText(u.phone, "I couldn't find a town with a price in that. Try like this:\n_Bulawayo 1200-1800, Gwanda 1500-2200_\n\nType MENU to cancel."));
  }
  const count = applyTownPrices(u.phone, towns);
  u.step = "MENU";
  u.reprompt = null;
  track("town_prices_set", u.phone, { towns: towns.length, listings: count });
  await anythingElse(u.phone, `✅ Prices saved:${townPriceLine(towns).startsWith("\n") ? "" : " "}${townPriceLine(towns)}\n\nCustomers see the price for their own town.`);
}

async function askPhotos(u: User): Promise<void> {
  u.step = "SELL_PHOTOS";
  u.draft.photos = u.draft.photos ?? [];
  const what = u.draft.kind === "item" ? "it" : "your past work";
  const required = PHOTO_REQUIRED.has(u.draft.category ?? "");
  await prompt(u, () =>
    required
      ? wa.sendText(u.phone, `📸 Send 1 to 3 photos of ${what} now. *At least 1 photo is needed* for ${catName(u.draft.category ?? "").toLowerCase()}.`)
      : wa.sendButtons(u.phone, `📸 Send up to 3 photos of ${what} now. Listings with photos get far more interest${u.draft.kind === "item" ? " and are shown first in Scoutly Marketplace" : ""}.\n\nTap *Done* when you've sent them.`, [
          { id: "photos:done", title: "Done" },
          { id: "photos:skip", title: "No photos" },
        ]),
  );
}

async function addListingPhoto(u: User, mediaId: string): Promise<void> {
  const photos = (u.draft.photos = u.draft.photos ?? []);
  if (photos.length >= 3) return askCover(u);
  const link = await savePhoto(mediaId);
  if (!link) return void (await wa.sendText(u.phone, "Sorry, that photo didn't come through. Please send it again."));
  photos.push(link);
  if (photos.length >= 3) {
    await wa.sendText(u.phone, "📸 3 photos saved.");
    return askCover(u);
  }
  await wa.sendButtons(u.phone, `📸 Photo ${photos.length} saved. Send another, or tap Done.`, [{ id: "photos:done", title: "Done" }]);
}

async function askCover(u: User): Promise<void> {
  u.step = "SELL_COVER";
  await prompt(u, () =>
    wa.sendButtons(u.phone, "Who can buy from you?", [
      { id: "cover:city", title: fit(`Only ${cityName(u.city)}`, 20) },
      { id: "cover:all", title: "All of Zimbabwe" },
    ]),
  );
}

async function sellSummary(u: User): Promise<void> {
  u.step = "SELL_CONFIRM";
  const d = u.draft;
  const isItem = d.kind === "item";
  const price = isItem ? dollars(d.priceCents ?? 0) : d.townPrices?.length ? townPriceLine(d.townPrices) : d.priceText ?? "No price shown";
  const score = profileScore({ photos: d.photos?.length ?? 0, text: d.text ?? "", hasPrice: isItem || Boolean(d.priceText), verified: u.verified });
  await prompt(u, () =>
    wa.sendButtons(
      u.phone,
      `*Check your listing*\n\n${isItem ? `🏷️ ${d.title}${d.mileageKm ? ` · ${kmLabel(d.mileageKm)}` : ""}` : `👤 ${u.name}`}\n${catName(d.category ?? "")}${d.condition ? ` · ${CONDITION_LABEL[d.condition]}` : ""}\n💵 ${price}\n📸 ${plural(d.photos?.length ?? 0, "photo")}\n📍 ${d.nationwide ? "All of Zimbabwe" : cityName(u.city)}${d.text ? `\n"${fit(d.text, 200)}"` : ""}\n\n📈 Listing score: ${score.score}%${score.tip ? `. ${score.tip}` : ""}`,
      [
        { id: "list:post", title: "List it" },
        { id: "list:cancel", title: "Cancel" },
      ],
      d.photos?.[0] ? { imageUrl: d.photos[0] } : {},
    ),
  );
}

async function createListing(u: User): Promise<void> {
  const d = u.draft;
  const cat = getCategory(d.category ?? "");
  if (!cat || !u.city || d.nationwide === undefined || (cat.kind === "item" && (!d.title || d.priceCents == null))) {
    return showMenu(u, "Something went missing. Let's start again.");
  }
  const l: Listing = {
    id: `O-${++listingSeq}`,
    owner: u.phone,
    kind: cat.kind,
    category: cat.key,
    city: u.city,
    nationwide: d.nationwide,
    title: cat.kind === "item" ? d.title ?? "" : `${u.name ?? "Provider"} · ${cat.name}`,
    text: d.text ?? "",
    priceCents: cat.kind === "item" ? d.priceCents ?? null : null,
    priceText: cat.kind === "service" ? d.priceText ?? null : null,
    townPrices: cat.kind === "service" ? d.townPrices ?? null : null,
    condition: d.condition ?? null,
    mileageKm: d.mileageKm ?? null,
    photos: d.photos ?? [],
    active: true,
    sold: false,
    ratingSum: 0,
    ratingCount: 0,
    jobs: 0,
    strikes: 0,
    sample: false,
    sampleQuote: null,
    createdAt: Date.now(),
  };
  listings.set(l.id, l);
  u.draft = {};
  u.step = "MENU";
  u.reprompt = null;
  console.log(`[LISTING] ${l.id} listed (${l.category})`);
  track("listing_created", u.phone, { category: l.category, kind: l.kind, condition: l.condition, photos: l.photos.length, nationwide: l.nationwide });
  u.offerHint = undefined; // used once
  await checkListing(l, true); // Haiku: right category? sounds like a shop?
  await wa.sendText(
    u.phone,
    `✅ *You're listed* (${l.id})\n\n${l.kind === "item" && l.category !== "pharmacy" ? "🛍️ Your item is live in *Scoutly Marketplace*, where anyone browsing can see it, and we'll match it to people searching for it. " : ""}When someone ${l.kind === "item" ? "looks for this" : "posts a matching job"}, it comes to you here. No more posting in groups and hoping.${l.townPrices?.length ? `\n\n💵 ${townPriceLine(l.townPrices)}\nCustomers see the price for their own town. To change it, type *PRICES* and your new prices.` : ""}${freeSwaps ? "\n\nSwapping numbers is free." : `\n\nYou have ${credits(ledger.balance(u.phone))}. A swap uses ${credits(cat.swapCost)}, only when you accept.`}`,
  );

  // Open posts from before this listing existed.
  const open = [...needs.values()]
    .filter((n) => n.status === "OPEN" && n.connections < MAX_CONNECTIONS_PER_NEED && eligible({ ...n, kind: getCategory(n.category)?.kind }, l))
    .sort((x, y) => y.createdAt - x.createdAt)
    .slice(0, 5);
  if (l.kind === "item") {
    for (const n of open.filter((x) => x.alert)) {
      if (!(await exactOnly(n.text, [l])).length) continue; // Haiku: not the thing they asked for
      track("alert_sent", n.owner, { category: n.category });
      await wa.sendButtons(
        n.owner,
        `🔔 *New match* for your post "${fit(n.text, 40)}"\n\n${cardText(l)}`,
        [
          { id: `int:${l.id}:${n.id}`, title: "I'm interested" },
          { id: `alert:off:${n.id}`, title: "Stop alerts" },
        ],
        { imageUrl: cardImage(l) },
      );
    }
  } else {
    const waiting = open.filter((n) => !leadsFor(n.id).some((x) => x.offerId === l.id) && leadsFor(n.id).length < LEADS_PER_NEED + 2);
    if (waiting.length) await wa.sendText(u.phone, `📬 ${plural(waiting.length, "job")} already waiting for you:`);
    for (const n of waiting) await createProviderLead(n, l);
  }
}

// ---------------------------------------------------------------- items: buyer taps a card

async function buyerInterested(u: User, listingId: string, needId: string | null): Promise<void> {
  const l = listings.get(listingId);
  if (!l || !l.active || l.sold) return void (await wa.sendText(u.phone, "Sorry, that item is no longer available."));
  if (l.owner === u.phone) return void (await wa.sendText(u.phone, "That's your own listing 🙂"));
  const existing = [...leads.values()].find((x) => x.offerId === l.id && x.customer === u.phone && (isOpen(x) || x.status === "CONNECTED"));
  if (existing?.status === "CONNECTED") return void (await wa.sendText(u.phone, `You're already connected with ${nameOf(l.owner)}. Their number is in the chat above.`));
  if (existing) return void (await wa.sendText(u.phone, `We've already asked ${nameOf(l.owner)}. We'll tell you as soon as they reply.`));

  const cost = costOf(l.category);
  const leadId = `L${++leadSeq}`;
  if (!holdCredits(u.phone, `${leadId}:c`, cost)) {
    u.pendingCard = { listingId, needId };
    track("out_of_credits", u.phone, { role: "buyer", category: l.category });
    await wa.sendButtons(
      u.phone,
      `Swapping numbers for this uses ${credits(cost)}. You have ${credits(ledger.balance(u.phone))}.\n\nBuy credits from ${formatUsd(BUNDLES[0]?.cents ?? 100).replace(".00", "")} and *we'll ask the seller straight after you pay*.`,
      [
        { id: "menu:credits", title: "💳 Buy credits" },
        { id: "menu:main", title: "Main menu" },
      ],
    );
    return;
  }
  const lead: Lead = {
    id: leadId, needId, offerId: l.id, provider: l.owner, customer: u.phone, origin: "card", cost, quote: null,
    status: "OFFERED", createdAt: Date.now(), updatedAt: Date.now(), rated: false, reported: false,
  };
  leads.set(lead.id, lead);
  track("interest_sent", u.phone, { category: l.category, condition: l.condition });
  await wa.sendText(u.phone, `👍 We've asked ${nameOf(l.owner)} about the *${fit(l.title, 40)}*. ${charged(cost) ? `${credits(cost)} on hold, and they come back if they say no.` : "We'll tell you as soon as they reply."}`);
  if (l.sample) {
    setTimeout(() => void sellerResponds(l.owner, lead.id, true), env.SAMPLE_REPLY_SECONDS * 1000);
    return;
  }
  const need = needId ? needs.get(needId) : undefined;
  await wa.sendButtons(
    l.owner,
    `🙋 *${nameOf(u.phone)} is interested* in your ${fit(l.title, 40)} (${priceLabel(l)})\n💵 Their budget: ${(need && budgetOf(need)) ?? "not given"}\n⏱ ${need ? whenLabel(need) : "Not given"}\n📍 ${cityName(users.get(u.phone)?.city ?? null)}\n\nAccept to swap numbers.${charged(cost) ? ` Uses ${credits(cost)} (you have ${ledger.balance(l.owner)}).` : " It's free."}`,
    [
      { id: `sell:yes:${lead.id}`, title: "Accept" },
      { id: `sell:no:${lead.id}`, title: "Decline" },
      { id: `sold:${l.id}`, title: "It's sold" },
    ],
  );
}

async function sellerResponds(to: string, leadId: string, accept: boolean): Promise<void> {
  const lead = leads.get(leadId);
  if (!lead || lead.provider !== to || lead.origin !== "card") return void (await tell(to, "That request is no longer available."));
  if (lead.status !== "OFFERED") return void (await tell(to, lead.status === "CONNECTED" ? "You're already connected. Their number is above." : "That request has closed."));
  const l = listings.get(lead.offerId);
  if (!l) return;
  if (!accept) {
    moveLead(lead, "PASSED");
    const back = ledger.release(`${lead.id}:c`);
    await tell(to, "Okay, we've let them know.");
    await wa.sendText(lead.customer, `${nameOf(to)} can't help with the ${fit(l.title, 40)} this time.${back ? ` Your ${credits(lead.cost)} are back.` : ""}`);
    return;
  }
  if (!holdCredits(to, lead.id, lead.cost)) {
    const u = users.get(to);
    if (u) u.pendingLeadId = lead.id;
    track("out_of_credits", to, { role: "seller", category: l.category });
    await wa.sendButtons(to, `You need ${credits(lead.cost)} to swap numbers. You have ${credits(ledger.balance(to))}.\n\nBuy credits and we'll swap straight after payment.`, [
      { id: "menu:credits", title: "Buy credits" },
      { id: `sell:no:${lead.id}`, title: "Decline" },
    ]);
    return;
  }
  moveLead(lead, "INTERESTED");
  await connect(lead);
}

// ---------------------------------------------------------------- services: leads and quotes

async function createProviderLead(need: Need, l: Listing): Promise<void> {
  const lead: Lead = {
    id: `L${++leadSeq}`, needId: need.id, offerId: l.id, provider: l.owner, customer: need.owner, origin: "need",
    cost: costOf(need.category), quote: null, status: "OFFERED", createdAt: Date.now(), updatedAt: Date.now(), rated: false, reported: false,
  };
  leads.set(lead.id, lead);
  if (l.sample) {
    setTimeout(() => void sampleQuote(lead.id), env.SAMPLE_REPLY_SECONDS * 1000);
    return;
  }
  await wa.sendButtons(
    lead.provider,
    `📣 *New job · ${need.kind === "item" ? `${catName(l.category)} (made to order)` : catName(need.category)}*\n\n"${need.text}"\n💵 Budget: ${budgetOf(need) ?? "not given"}\n⏱ ${whenLabel(need)}\n📍 ${cityName(need.city)}\n\nSend a quote and we'll show them your profile. You use ${credits(lead.cost)} only if they accept.\nYour balance: ${credits(ledger.balance(lead.provider))}.`,
    [
      { id: `lead:yes:${lead.id}`, title: "Send a quote" },
      { id: `lead:no:${lead.id}`, title: "Not for me" },
    ],
  );
}

async function providerResponds(u: User, leadId: string, yes: boolean): Promise<void> {
  const to = u.phone;
  const lead = leads.get(leadId);
  if (!lead || lead.provider !== to || lead.origin !== "need") return void (await wa.sendText(to, "That job is no longer available."));
  if (lead.status === "INTERESTED") return void (await wa.sendText(to, "You've already sent a quote. We'll tell you when the customer replies."));
  if (lead.status !== "OFFERED") return void (await wa.sendText(to, "This job has closed."));
  const need = lead.needId ? needs.get(lead.needId) : undefined;
  if (!need || need.status !== "OPEN") {
    moveLead(lead, "EXPIRED");
    return void (await wa.sendText(to, "Sorry, the customer has already found someone or closed this post."));
  }
  const offer = listings.get(lead.offerId);
  if (offer && !eligible({ ...need, kind: getCategory(need.category)?.kind }, offer)) {
    moveLead(lead, "EXPIRED");
    return void (await wa.sendText(to, "Sorry, this job doesn't match your service, so it has been withdrawn. You haven't been charged."));
  }
  if (!yes) {
    moveLead(lead, "PASSED");
    return void (await wa.sendText(to, "Okay, we won't send that one again."));
  }
  if (charged(lead.cost) && ledger.balance(to) < lead.cost) {
    u.pendingLeadId = lead.id;
    track("out_of_credits", to, { role: "provider", category: need.category });
    await wa.sendButtons(to, `You need ${credits(lead.cost)} to quote. You have ${credits(ledger.balance(to))}.\n\nBuy credits and you can quote straight after payment.`, [
      { id: "menu:credits", title: "Buy credits" },
      { id: `lead:no:${lead.id}`, title: "Not for me" },
    ]);
    return;
  }
  u.quoteLeadId = lead.id;
  u.step = "QUOTE_TEXT";
  await prompt(u, () =>
    wa.sendButtons(to, "💬 Type your price and timing for this job.\n\nFor example: _$850, paint included, 4 days_", [{ id: "quote:skip", title: "No price yet" }]),
  );
}

async function submitQuote(u: User, quote: string | null): Promise<void> {
  const lead = leads.get(u.quoteLeadId ?? "");
  u.quoteLeadId = null;
  u.step = "MENU";
  u.reprompt = null;
  if (!lead || lead.status !== "OFFERED") return void (await wa.sendText(u.phone, "This job has closed."));
  if (!holdCredits(u.phone, lead.id, lead.cost)) {
    u.pendingLeadId = lead.id;
    return void (await wa.sendButtons(u.phone, `You need ${credits(lead.cost)} to quote.`, [{ id: "menu:credits", title: "Buy credits" }]));
  }
  lead.quote = quote;
  moveLead(lead, "INTERESTED");
  track("quote_sent", u.phone, { has_price: quote !== null });
  await wa.sendText(u.phone, `👍 Quote sent.${charged(lead.cost) ? ` ${credits(lead.cost)} on hold, and they come back if the customer says no.` : " We'll tell you when the customer replies."}`);
  await introduceProvider(lead);
}

async function sampleQuote(leadId: string): Promise<void> {
  const lead = leads.get(leadId);
  const need = lead?.needId ? needs.get(lead.needId) : undefined;
  const l = lead ? listings.get(lead.offerId) : undefined;
  if (!lead || !need || !l || lead.status !== "OFFERED" || need.status !== "OPEN") return;
  if (!holdCredits(lead.provider, lead.id, lead.cost)) return;
  lead.quote = l.sampleQuote;
  moveLead(lead, "INTERESTED");
  await introduceProvider(lead);
}

async function introduceProvider(lead: Lead, again = false): Promise<void> {
  const l = listings.get(lead.offerId);
  const need = lead.needId ? needs.get(lead.needId) : undefined;
  if (!l || !need) return;
  await wa.sendButtons(
    lead.customer,
    `🙋 *${nameOf(l.owner)}* ${again ? "" : "sent a quote "}for "${fit(need.text, 50)}"\n\n💵 *${lead.quote ?? "No price yet: ask when you chat"}*\n${badges(l)}\n🏷️ ${catName(l.category)}${serviceTownPrice(l, need.city) ? ` · ${serviceTownPrice(l, need.city)}` : ""}\n"${fit(l.text, 150)}"\n\nSwap numbers?${charged(lead.cost) ? ` Uses ${credits(lead.cost)} (you have ${ledger.balance(lead.customer)}).` : " It's free."}`,
    [
      { id: `conn:yes:${lead.id}`, title: "Swap numbers" },
      { id: `conn:no:${lead.id}`, title: "No thanks" },
      { id: `report:${lead.id}`, title: "Report" },
    ],
    { ...((l.photos[0] ?? users.get(l.owner)?.profile?.photo) ? { imageUrl: l.photos[0] ?? users.get(l.owner)?.profile?.photo } : {}), ...(l.sample ? { footer: "Sample provider for the demo" } : {}) },
  );
  if (again) return;
  const quotes = leadsFor(need.id).filter((x) => x.status === "INTERESTED" || x.status === "CONNECTED");
  if (quotes.length >= 2) {
    const sorted = [...quotes].sort((x, y) => quoteCents(x.quote) - quoteCents(y.quote));
    await wa.sendList(
      lead.customer,
      `📊 *${quotes.length} quotes so far*, cheapest first. Tap one to see it again.`,
      "Compare quotes",
      sorted.slice(0, 10).map((x) => {
        const p = listings.get(x.offerId);
        return { id: `q:${x.id}`, title: fit(nameOf(x.provider), 24), description: fit(`${x.quote ?? "No price yet"} · ${p ? badges(p) : ""}`, 72) };
      }),
      "Quotes",
    );
  }
}

async function showQuote(to: string, leadId: string): Promise<void> {
  const lead = leads.get(leadId);
  if (!lead || lead.customer !== to) return void (await wa.sendText(to, "That's no longer available."));
  if (lead.status === "CONNECTED") return void (await wa.sendText(to, `You're already connected with ${nameOf(lead.provider)}.`));
  if (lead.status !== "INTERESTED") return void (await wa.sendText(to, "That quote is no longer available."));
  await introduceProvider(lead, true);
}

async function customerResponds(to: string, leadId: string, accept: boolean): Promise<void> {
  const lead = leads.get(leadId);
  if (!lead || lead.customer !== to) return void (await wa.sendText(to, "That's no longer available."));
  if (lead.status === "CONNECTED") return void (await wa.sendText(to, "You're already connected. Their number is in the message above."));
  if (lead.status !== "INTERESTED") return void (await wa.sendText(to, "That's no longer available."));
  const need = lead.needId ? needs.get(lead.needId) : undefined;
  if (need && need.status !== "OPEN") return void (await wa.sendText(to, "This post is closed. Post again from the menu if you still need help."));

  if (!accept) {
    moveLead(lead, "DECLINED");
    const back = ledger.release(lead.id);
    await wa.sendText(to, `Okay. We won't share your number with ${nameOf(lead.provider)}.`);
    await tell(lead.provider, `The customer chose someone else this time.${back ? ` Your ${credits(lead.cost)} are back. Balance: ${credits(ledger.balance(lead.provider))}.` : ""}`);
    return;
  }
  if (!ledger.isHeld(`${lead.id}:c`) && !holdCredits(to, `${lead.id}:c`, lead.cost)) {
    const u = users.get(to);
    if (u) u.pendingConnId = lead.id;
    track("out_of_credits", to, { role: "buyer", category: need?.category ?? "" });
    await wa.sendButtons(to, `You need ${credits(lead.cost)} to swap numbers with ${nameOf(lead.provider)}. You have ${credits(ledger.balance(to))}.\n\nBuy credits and we'll swap straight after payment.`, [
      { id: "menu:credits", title: "Buy credits" },
      { id: `conn:no:${lead.id}`, title: "No thanks" },
    ]);
    return;
  }
  await connect(lead);
}

/** Both sides said yes: spend the held credits and send each the other's number. */
async function connect(lead: Lead): Promise<void> {
  if (!moveLead(lead, "CONNECTED")) return;
  // Free swaps: credits held before FREE ON go back instead of being spent.
  if (freeSwaps) {
    ledger.release(lead.id);
    ledger.release(`${lead.id}:c`);
  } else {
    ledger.capture(lead.id);
    ledger.capture(`${lead.id}:c`);
  }
  const l = listings.get(lead.offerId);
  const need = lead.needId ? needs.get(lead.needId) : undefined;
  if (l) l.jobs += 1;
  if (need) need.connections += 1;
  console.log(`[CONNECT] ${lead.id} (${lead.origin})`);
  track("numbers_swapped", lead.customer, { category: l?.category ?? "", origin: lead.origin, cost: lead.cost });
  const what = l ? (l.kind === "item" ? `the ${fit(l.title, 40)} (${priceLabel(l)})` : catName(l.category)) : "your post";
  const buyer = nameOf(lead.customer);
  const seller = nameOf(lead.provider);
  const wanted = need && need.when !== "flexible" ? whenLabel(need) : null;
  const budget = need ? budgetOf(need) : null;
  const town = cityName(need?.city ?? users.get(lead.customer)?.city ?? null);

  // The key facts, so neither side has to scroll back: what, price/budget, when, where.
  const deal = [
    `🛍️ ${l ? (l.kind === "item" ? fit(l.title, 60) : catName(l.category)) : "Your post"}${l?.priceCents ? ` · ${priceLabel(l)}` : ""}`,
    need ? `🔎 They asked for: "${fit(need.text, 80)}"` : null,
    budget ? `💵 Budget: ${budget}` : null,
    `⏱ Wanted: ${wanted ?? "flexible"}`,
    `📍 ${town}`,
  ].filter(Boolean).join("\n");


  await wa.sendText(
    lead.customer,
    `✅ *You're connected with ${seller}*\n\n${deal}\n\n📞 ${prettyPhone(lead.provider)}\n💬 Tap to chat: ${chatLink(lead.provider, SCOUTLY_HELLO)}\n\nAgree the price before anything changes hands. Meet in a public place, check the item or work, and never pay a deposit before you've seen it.${l?.category === "pharmacy" ? "\n💊 Prescription medicines: take your prescription. The pharmacy must see it before selling." : ""}\n\n${credits(lead.cost)} used. Balance: ${credits(ledger.balance(lead.customer))}.\n${LIABILITY}${l?.sample ? "\n\n(Sample seller for the demo: this number isn't real.)" : ""}`,
  );
  await tell(
    lead.provider,
    `✅ *New customer: ${buyer}* (via Scoutly)\n\n${deal}\n\n📞 ${prettyPhone(lead.customer)}\n💬 Tap to chat: ${chatLink(lead.customer, SCOUTLY_HELLO)}\n\n⭐ After the deal, ask them for a rating: *My posts → your listing → Ask for rating*. Good ratings bring more buyers.\n\n${credits(lead.cost)} used. Balance: ${credits(ledger.balance(lead.provider))}.\n${LIABILITY}`,
  );
  if (need) {
    if (need.connections >= MAX_CONNECTIONS_PER_NEED) {
      await closeNeed(need, "CLOSED");
      await wa.sendText(lead.customer, `You now have ${MAX_CONNECTIONS_PER_NEED} contacts for this post, so we've closed it to stop more messages. Type MENU to post something new.`);
      return;
    }
    await wa.sendButtons(lead.customer, `Did this find what you needed for "${fit(need.text, 40)}"?`, [
      { id: `found:yes:${need.id}`, title: "Yes, close my post" },
      { id: `found:no:${need.id}`, title: "Still looking" },
    ]);
  }
}

async function foundIt(u: User, needId: string, yes: boolean): Promise<void> {
  const need = needs.get(needId);
  if (!need || need.owner !== u.phone) return didntGetThat(u);
  if (!yes) return void (await wa.sendText(u.phone, "Okay, your post stays open. More replies will come here."));
  if (need.status === "OPEN") await closeNeed(need, "CLOSED");
  track("post_found", u.phone, { category: need.category });
  await anythingElse(u.phone, `🎉 Great! We've closed ${need.id}, so nobody else gets it. Rate them later in *My posts*.\n\nAnything else we can help you with?`);
}

/** Closes a need and ends its open leads, returning any held credits. */
async function closeNeed(need: Need, status: "CLOSED" | "EXPIRED"): Promise<void> {
  need.status = status;
  for (const lead of leadsFor(need.id)) {
    if (!isOpen(lead)) continue;
    const wasInterested = lead.status === "INTERESTED";
    moveLead(lead, "EXPIRED");
    ledger.release(`${lead.id}:c`);
    if (ledger.release(lead.id) && wasInterested) await tell(lead.provider, `The post "${fit(need.text, 50)}" has closed. Your held credits are back.`);
  }
}

async function setAlert(u: User, needId: string, on: boolean): Promise<void> {
  const need = needs.get(needId);
  if (!need || need.owner !== u.phone) return didntGetThat(u);
  need.alert = on && need.status === "OPEN";
  track(on ? "alert_opt_in" : "alert_opt_out", u.phone, { category: need.category });
  if (on) return anythingElse(u.phone, `🔔 Done. We'll message you when a new match for *${fit(subjectOf(need.text), 40)}* is listed. Type STOP any time to turn alerts off.\n\nAnything else?`);
  return anythingElse(u.phone, "Okay, no alerts for that post. Anything else?");
}

async function stopAlerts(u: User): Promise<void> {
  let n = 0;
  for (const need of needs.values()) {
    if (need.owner === u.phone && need.alert) {
      need.alert = false;
      n += 1;
    }
  }
  await wa.sendText(u.phone, n ? `🔕 Alerts are off for ${plural(n, "post")}. Type MENU to continue.` : "You have no alerts on. Type MENU to continue.");
}

async function reportLead(to: string, leadId: string): Promise<void> {
  const lead = leads.get(leadId);
  if (!lead || (lead.customer !== to && lead.provider !== to)) return void (await wa.sendText(to, "That's no longer available."));
  if (lead.reported) return void (await wa.sendText(to, "Thanks, this has already been reported."));
  lead.reported = true;
  const l = listings.get(lead.offerId);
  if (to === lead.customer && l) {
    l.strikes += 1;
    if (lead.status === "INTERESTED") {
      moveLead(lead, "DECLINED");
      ledger.release(lead.id);
      ledger.release(`${lead.id}:c`);
    }
    if (l.strikes >= 3 && l.active) {
      l.active = false;
      await tell(l.owner, `Your ${env.APP_NAME} listing "${fit(l.title, 40)}" has been paused after several reports. Reply here if you think this is a mistake.`);
    }
    await wa.sendText(to, `Thanks for telling us. We won't share your number with ${nameOf(lead.provider)}, and our team will look into it.`);
  } else {
    await wa.sendText(to, "Thanks for telling us. Our team will look into it.");
  }
  track("reported", to, { category: l?.category ?? "" });
  if (env.ADMIN_PHONE) {
    await wa.sendText(
      env.ADMIN_PHONE,
      `⚠️ *Report* on lead ${lead.id}\nBy: ${to === lead.customer ? "buyer" : "seller"} ${nameOf(to)} ${prettyPhone(to)}\nAbout: ${nameOf(lead.provider)} ${prettyPhone(lead.provider)} · ${l?.id ?? "?"} · strikes ${l?.strikes ?? 0}/3${l && !l.active ? " · PAUSED" : ""}`,
    );
  }
}

// ---------------------------------------------------------------- my posts & ratings

async function showPosts(u: User): Promise<void> {
  const mine = [...needs.values()].filter((n) => n.owner === u.phone).sort((a, b) => b.createdAt - a.createdAt).slice(0, 5);
  const mylist = [...listings.values()].filter((l) => l.owner === u.phone).sort((a, b) => b.createdAt - a.createdAt).slice(0, 5);
  if (!mine.length && !mylist.length) {
    await wa.sendText(u.phone, "You don't have any posts yet.");
    return anythingElse(u.phone, "✅ Done.");
  }
  const statusWord = { OPEN: "Open", CLOSED: "Closed", EXPIRED: "Expired" };
  await prompt(u, () =>
    wa.sendList(
      u.phone,
      "Your posts and listings. Tap one to see it, close it, mark it as sold or rate someone.",
      "My posts",
      [
        ...mine.map((n) => ({
          id: `post:need:${n.id}`,
          title: fit(`🔎 ${n.text}`, 24),
          description: fit(`${statusWord[n.status]} · ${plural(n.connections, "contact")} · ${catName(n.category)}`, 72),
        })),
        ...mylist.map((l) => ({
          id: `post:list:${l.id}`,
          title: fit(`🏷️ ${l.kind === "item" ? l.title : catName(l.category)}`, 24),
          description: fit(`${l.sold ? "Sold" : l.active ? "Live" : "Paused"} · ${priceLabel(l)} · ${badges(l)}`, 72),
        })),
      ],
      "Posts",
    ),
  );
}

async function showPost(u: User, type: string, postId: string): Promise<void> {
  if (type === "need") {
    const need = needs.get(postId);
    if (!need || need.owner !== u.phone) return didntGetThat(u);
    const connected = leadsFor(need.id).filter((l) => l.status === "CONNECTED");
    const unrated = connected.filter((l) => !l.rated);
    const buttons = [
      ...(unrated.length ? [{ id: `rate:${need.id}`, title: "Rate someone" }] : []),
      ...(need.status === "OPEN" ? [{ id: `close:${need.id}`, title: "Close post" }] : []),
      { id: "menu:main", title: "Main menu" },
    ];
    await wa.sendButtons(
      u.phone,
      `*${need.id}* · ${need.status === "OPEN" ? "Open" : need.status === "CLOSED" ? "Closed" : "Expired"}\n🔎 "${need.text}"\n🏷️ ${catName(need.category)} · 💵 ${budgetOf(need) ?? "no budget"}\n🔔 Alerts ${need.alert ? "on" : "off"}\n🤝 Contacts: ${connected.length ? connected.map((l) => nameOf(l.provider)).join(", ") : "none yet"}`,
      buttons,
    );
    return;
  }
  const l = listings.get(postId);
  if (!l || l.owner !== u.phone) return didntGetThat(u);
  const asked = [...leads.values()].filter((x) => x.offerId === l.id);
  const score = profileScore({ photos: l.photos.length, text: l.text, hasPrice: l.priceCents !== null || Boolean(l.priceText), verified: u.verified });
  const buttons = [
    ...(rateable(u.phone, l.id).length ? [{ id: `askrate:pick:${l.id}`, title: "⭐ Ask for rating" }] : []),
    ...(l.kind === "item" && !l.sold ? [{ id: `sold:${l.id}`, title: "Mark as sold" }] : []),
    ...(!l.sold ? [l.active ? { id: `pause:${l.id}`, title: "Pause" } : { id: `resume:${l.id}`, title: "Turn back on" }] : []),
    { id: "menu:main", title: "Main menu" },
  ].slice(0, 3);
  await wa.sendButtons(
    u.phone,
    `*${l.id}* · ${l.sold ? "Sold" : l.active ? "Live" : "Paused"}\n🏷️ ${l.kind === "item" ? l.title : catName(l.category)} · ${priceLabel(l)}\n${badges(l)}\n📬 ${plural(asked.length, "buyer")} interested · 🤝 ${plural(l.jobs, "swap")}\n📈 Listing score: ${score.score}%${score.tip ? `. ${score.tip}` : ""}`,
    buttons,
    l.photos[0] ? { imageUrl: l.photos[0] } : {},
  );
}

async function markSold(u: User, listingId: string): Promise<void> {
  const l = listings.get(listingId);
  if (!l || l.owner !== u.phone) return didntGetThat(u);
  if (l.sold) return void (await wa.sendText(u.phone, "That's already marked as sold."));
  l.sold = true;
  l.active = false;
  for (const lead of [...leads.values()].filter((x) => x.offerId === l.id && isOpen(x))) {
    moveLead(lead, "EXPIRED");
    ledger.release(lead.id);
    if (ledger.release(`${lead.id}:c`)) await wa.sendText(lead.customer, `Sorry, the ${fit(l.title, 40)} has just been sold. Your ${credits(lead.cost)} are back.`);
  }
  track("listing_sold", u.phone, { category: l.category });
  if (rateable(u.phone, l.id).length) {
    u.step = "MENU";
    return void (await wa.sendButtons(u.phone, `🎉 Marked as sold. Buyers won't see the ${fit(l.title, 40)} any more.\n\n⭐ Ask your buyer for a rating? Good ratings bring you more buyers next time.`, [
      { id: `askrate:pick:${l.id}`, title: "⭐ Ask for rating" },
      { id: "menu:main", title: "Main menu" },
    ]));
  }
  await anythingElse(u.phone, `🎉 Marked as sold. Buyers won't see the ${fit(l.title, 40)} any more.\n\nAnything else?`);
}

async function pickWhoToRate(u: User, needId: string): Promise<void> {
  const need = needs.get(needId);
  if (!need || need.owner !== u.phone) return didntGetThat(u);
  const unrated = leadsFor(need.id).filter((l) => l.status === "CONNECTED" && !l.rated);
  if (!unrated.length) return void (await wa.sendText(u.phone, "You've rated everyone for this post. Thank you!"));
  if (unrated.length === 1 && unrated[0]) return askRatingFor(u, unrated[0].id);
  await wa.sendList(u.phone, "Who do you want to rate?", "Choose", unrated.map((l) => ({ id: `ratepick:${l.id}`, title: fit(nameOf(l.provider), 24) })), "Contacts");
}

/** Swaps on this listing the seller can still ask a rating for (connected, not rated, not asked yet). */
function rateable(seller: string, listingId: string): Lead[] {
  return [...leads.values()].filter((x) => x.offerId === listingId && x.provider === seller && x.status === "CONNECTED" && !x.rated && !x.ratingAsked);
}

async function pickRatingRequest(u: User, listingId: string): Promise<void> {
  const l = listings.get(listingId);
  if (!l || l.owner !== u.phone) return didntGetThat(u);
  const open = rateable(u.phone, listingId);
  if (!open.length) return anythingElse(u.phone, "You've already asked everyone you swapped with on this listing. Each swap gets one rating request.");
  if (open.length === 1) return requestRating(u, open[0]!.id);
  await wa.sendList(u.phone, "Who would you like to ask for a rating?", "Choose", open.slice(0, 10).map((x) => ({ id: `askrate:${x.id}`, title: fit(nameOf(x.customer), 24) })), "Buyers");
}

/** The seller asks the buyer to rate them: one request per swap, only after a real swap. */
async function requestRating(u: User, leadId: string): Promise<void> {
  const lead = leads.get(leadId);
  if (!lead || lead.provider !== u.phone || lead.status !== "CONNECTED") return didntGetThat(u);
  if (lead.rated) return anythingElse(u.phone, `${nameOf(lead.customer)} has already rated you. Thank you!`);
  if (lead.ratingAsked) return anythingElse(u.phone, `You've already asked ${nameOf(lead.customer)}. Each swap gets one rating request.`);
  lead.ratingAsked = true;
  const l = listings.get(lead.offerId);
  const what = l ? (l.kind === "item" ? fit(l.title, 40) : catName(l.category).toLowerCase()) : "your deal";
  track("rating_requested", u.phone, {});
  await wa.sendList(
    lead.customer,
    `⭐ *${nameOf(u.phone)}* asks: how was your deal for *${what}*? Your stars help other buyers choose who to trust.`,
    "Rate",
    [5, 4, 3, 2, 1].map((n) => ({ id: `rating:${lead.id}:${n}`, title: `${"★".repeat(n)} ${["", "Bad", "Poor", "Okay", "Good", "Excellent"][n]}` })),
    "Rating",
  );
  await anythingElse(u.phone, `✅ We've asked ${nameOf(lead.customer)} to rate you. You'll get a message when they do.`);
}

async function askRatingFor(u: User, leadId: string): Promise<void> {
  const lead = leads.get(leadId);
  if (!lead || lead.customer !== u.phone || lead.status !== "CONNECTED") return didntGetThat(u);
  if (lead.rated) return void (await wa.sendText(u.phone, "You've already rated them. Thank you!"));
  await wa.sendList(
    u.phone,
    `How was ${nameOf(lead.provider)}? Your stars help others choose.`,
    "Rate",
    [5, 4, 3, 2, 1].map((n) => ({ id: `rating:${lead.id}:${n}`, title: `${"★".repeat(n)} ${["", "Bad", "Poor", "Okay", "Good", "Excellent"][n]}` })),
    "Rating",
  );
}

async function saveRating(u: User, leadId: string, stars: number): Promise<void> {
  const lead = leads.get(leadId);
  if (!lead || lead.customer !== u.phone || lead.status !== "CONNECTED" || !Number.isInteger(stars) || stars < 1 || stars > 5) return didntGetThat(u);
  if (lead.rated) return void (await wa.sendText(u.phone, "You've already rated them. Thank you!"));
  const l = listings.get(lead.offerId);
  if (!l) return;
  lead.rated = true;
  l.ratingSum += stars;
  l.ratingCount += 1;
  track("rated", u.phone, { stars, category: l.category, asked: Boolean(lead.ratingAsked) });
  // No thank-you to the buyer (saves a message); the seller hears straight away.
  const st = sellerStats(l.owner, listings.values());
  await tell(l.owner, `⭐ ${nameOf(u.phone)} rated you ${stars}/5. Your profile rating is now ${st.avg.toFixed(1)} from ${plural(st.ratingCount, "review")} · ${LEVEL_ICON[level(st.jobs, st.avg)]} ${level(st.jobs, st.avg)}.`);
}

async function closeMyNeed(u: User, needId: string): Promise<void> {
  const need = needs.get(needId);
  if (!need || need.owner !== u.phone) return didntGetThat(u);
  if (need.status !== "OPEN") return void (await wa.sendText(u.phone, "That post is already closed."));
  await closeNeed(need, "CLOSED");
  return showMenu(u, `Closed ${need.id}. You won't get more replies for it.`);
}

async function toggleListing(u: User, listingId: string, on: boolean): Promise<void> {
  const l = listings.get(listingId);
  if (!l || l.owner !== u.phone || l.sold) return didntGetThat(u);
  if (on && l.adminPaused) return void (await wa.sendText(u.phone, `This listing was paused by the ${env.APP_NAME} team. Contact us if you think this is a mistake.`));
  if (on && l.strikes >= 3) return void (await wa.sendText(u.phone, "This listing was paused after reports. Reply here and our team will review it."));
  if (on && !l.active && activeListingsOf(u.phone).length >= MAX_ACTIVE_LISTINGS) {
    return void (await wa.sendText(u.phone, `You already have ${MAX_ACTIVE_LISTINGS} live listings. Pause another one first.`));
  }
  l.active = on;
  if (on) {
    l.autoPaused = false;
    confirmStill(l);
  }
  return showMenu(u, on ? `✅ ${l.id} is live again.` : `⏸ ${l.id} is paused. Buyers won't see it.`);
}

// ---------------------------------------------------------------- sponsored ads

async function showAdvertise(u: User): Promise<void> {
  const mine = [...ads.values()].filter((a) => a.owner === u.phone);
  await wa.sendButtons(
    u.phone,
    `📣 *Advertise on ${env.APP_NAME}*\n\nYour ad shows as the last card when people search a category you choose. A paint shop can target "Building & painting", an insurer can target "Cars".\n\nYou pay ${credits(AD_TAP_COST)} only when someone taps to contact you. Every ad is checked before it goes live.${mine.length ? `\n\nYour ads: ${mine.map((a) => `${a.id} ${a.status.toLowerCase()} (${plural(a.taps, "tap")})`).join(", ")}` : ""}`,
    [
      { id: "adnew", title: "Create an ad" },
      { id: "menu:main", title: "Main menu" },
    ],
  );
}

async function askAdText(u: User): Promise<void> {
  u.step = "AD_TEXT";
  await prompt(u, () => wa.sendText(u.phone, "Write your ad in one line (max 120 characters).\n\nFor example: _Ace Paint Centre: Dulux 20L from $95, free delivery in town_"));
}

async function addAdPhoto(u: User, mediaId: string): Promise<void> {
  const link = await savePhoto(mediaId);
  if (!link) return void (await wa.sendText(u.phone, "Sorry, that photo didn't come through. Please send it again."));
  u.draft.photos = [link];
  await wa.sendText(u.phone, "📸 Photo saved.");
  return askAdWhere(u);
}

async function askAdWhere(u: User): Promise<void> {
  u.step = "AD_WHERE";
  await prompt(u, () =>
    wa.sendButtons(u.phone, "Where should your ad show?", [
      { id: "where:city", title: fit(`Only ${cityName(u.city)}`, 20) },
      { id: "where:any", title: "All of Zimbabwe" },
    ]),
  );
}

async function adSummary(u: User): Promise<void> {
  u.step = "AD_CONFIRM";
  const d = u.draft;
  await prompt(u, () =>
    wa.sendButtons(
      u.phone,
      `*Check your ad*\n\n📣 ${d.text}\n🎯 Shows to people searching: ${catName(d.category ?? "")}\n📍 ${d.anywhere ? "All of Zimbabwe" : cityName(u.city)}\n💳 ${credits(AD_TAP_COST)} per tap. Your balance: ${credits(ledger.balance(u.phone))}`,
      [
        { id: "ad:submit", title: "Submit ad" },
        { id: "ad:cancel", title: "Cancel" },
      ],
      d.photos?.[0] ? { imageUrl: d.photos[0] } : {},
    ),
  );
}

async function submitAd(u: User): Promise<void> {
  const d = u.draft;
  if (!d.category || !d.text) return showMenu(u, "Something went missing. Let's start again.");
  const autoLive = isAdmin(u.phone) || !env.ADMIN_PHONE;
  const ad: Ad = {
    id: `AD-${++adSeq}`, owner: u.phone, category: d.category, city: d.anywhere ? null : u.city, text: d.text,
    photo: d.photos?.[0] ?? null, status: autoLive ? "LIVE" : "PENDING", views: 0, taps: 0, createdAt: Date.now(),
  };
  ads.set(ad.id, ad);
  track("ad_created", u.phone, { category: ad.category, auto_live: autoLive });
  if (autoLive) return anythingElse(u.phone, `✅ Your ad ${ad.id} is live. Make sure you keep credits: each tap uses ${credits(AD_TAP_COST)}.\n\nAnything else?`);
  await anythingElse(u.phone, `📨 Thanks! Your ad ${ad.id} has been sent for approval. We'll message you when it's live.\n\nAnything else?`);
  if (env.ADMIN_PHONE) {
    await wa.sendButtons(
      env.ADMIN_PHONE,
      `📣 *New ad to approve* (${ad.id})\nFrom: ${nameOf(u.phone)} ${prettyPhone(u.phone)}\n🎯 ${catName(ad.category)} · 📍 ${ad.city ? cityName(ad.city) : "All of Zimbabwe"}\n\n"${ad.text}"`,
      [
        { id: `ad:ok:${ad.id}`, title: "Approve" },
        { id: `ad:no:${ad.id}`, title: "Reject" },
      ],
      ad.photo ? { imageUrl: ad.photo } : {},
    );
  }
}

async function reviewAd(to: string, adId: string, approve: boolean): Promise<void> {
  if (!isAdmin(to)) return void (await wa.sendText(to, "Sorry, I didn't get that. Type MENU to start over."));
  const ad = ads.get(adId);
  if (!ad) return void (await wa.sendText(to, "That ad doesn't exist."));
  if (ad.status !== "PENDING") return void (await wa.sendText(to, `${ad.id} is already ${ad.status.toLowerCase()}.`));
  ad.status = approve ? "LIVE" : "REJECTED";
  track(approve ? "ad_approved" : "ad_rejected", ad.owner, { category: ad.category });
  await wa.sendText(to, `${approve ? "✅ Approved" : "❌ Rejected"} ${ad.id}.`);
  await tell(
    ad.owner,
    approve
      ? `✅ Your ad ${ad.id} is live! It shows when people search ${catName(ad.category)}. Each tap uses ${credits(AD_TAP_COST)}; you have ${credits(ledger.balance(ad.owner))}.`
      : `Sorry, your ad ${ad.id} wasn't approved. Reply here if you'd like to know why.`,
  );
}

async function adTapped(u: User, adId: string): Promise<void> {
  const ad = ads.get(adId);
  if (!ad || ad.status !== "LIVE") return void (await wa.sendText(u.phone, "Sorry, this offer has ended."));
  if (ad.owner === u.phone) return void (await wa.sendText(u.phone, "That's your own ad 🙂"));
  const key = `adtap:${ad.id}:${u.phone}`;
  const firstTap = !ledger.hasSpent(key);
  if (firstTap && !ledger.spend(ad.owner, AD_TAP_COST, key)) {
    ad.status = "PAUSED";
    await tell(ad.owner, `⏸ Your ad ${ad.id} is paused because you're out of credits. Buy credits and reply here to turn it back on.`);
    return void (await wa.sendText(u.phone, "Sorry, this offer isn't available right now."));
  }
  if (firstTap) {
    ad.taps += 1;
    track("sponsored_tap", u.phone, { category: ad.category });
    await tell(ad.owner, `📣 ${nameOf(u.phone)} tapped your ad and has your number. ${credits(AD_TAP_COST)} used. Balance: ${credits(ledger.balance(ad.owner))}.`);
  }
  await wa.sendText(
    u.phone,
    `📣 *${nameOf(ad.owner)}*\n${ad.text}\n📞 ${prettyPhone(ad.owner)}\n💬 Chat now: ${chatLink(ad.owner, SCOUTLY_HELLO)}\n\n${LIABILITY}${isSample(ad.owner) ? "\n\n(Sample ad for the demo: this number isn't real.)" : ""}`,
  );
}

// ---------------------------------------------------------------- credits

async function waitingForPayment(to: string): Promise<void> {
  await wa.sendText(to, "We're still waiting for your payment. I'll message you as soon as it goes through.");
}

async function showCredits(u: User): Promise<void> {
  if (u.step === "BUY_WAIT") return waitingForPayment(u.phone);
  u.step = "MENU";
  await prompt(u, () =>
    wa.sendList(
      u.phone,
      `${freeSwaps ? `🎁 *Swapping numbers and shop numbers are free right now.* You don't need credits.\n\nCredits are only used for sponsored ads (${credits(AD_TAP_COST)} per tap).\n\n` : ""}💳 You have *${credits(ledger.balance(u.phone))}*${ledger.boughtLeft(u.phone) > 0 ? ` (${ledger.freeLeft(u.phone)} free + ${ledger.boughtLeft(u.phone)} bought)` : ""}.${freeSwaps ? "" : `\n\nA number swap uses 1 credit from each side. Held credits come back if a swap doesn't happen. Ads use ${credits(AD_TAP_COST)} per tap.`}\n\n🎁 Everyone gets ${WELCOME_CREDITS} free credits when they join. We use free credits before bought ones, and no credits expire.\n\nNeed more? Buy a bundle:`,
      "Buy credits",
      [
        ...BUNDLES.map((b) => ({ id: `buy:${b.key}`, title: `${credits(b.credits)} · ${formatUsd(b.cents)}`, description: `${formatUsd(Math.round(b.cents / b.credits))} per credit` })),
        ...(isAdmin(u.phone) ? [{ id: `buy:${ADMIN_TEST_BUNDLE.key}`, title: `🧪 1 credit · ${formatUsd(ADMIN_TEST_BUNDLE.cents)}`, description: "Admin only: test a real EcoCash payment" }] : []),
      ],
      "Bundles",
    ),
  );
}

/** Normal bundles for everyone; the 50c test bundle only for the admin phone. */
function bundleFor(u: User, key: string) {
  if (key === ADMIN_TEST_BUNDLE.key) return isAdmin(u.phone) ? ADMIN_TEST_BUNDLE : undefined;
  return getBundle(key);
}

async function startBuy(u: User, bundleKey: string): Promise<void> {
  const bundle = bundleFor(u, bundleKey);
  if (!bundle) return didntGetThat(u);
  u.draft = { bundle: bundle.key };
  u.step = "BUY_PAYER";
  const own = toLocalNumber(u.phone);
  if (!networkMatches(own, "ecocash")) return askOtherNumber(u);
  await prompt(u, () =>
    wa.sendButtons(u.phone, `Pay *${formatUsd(bundle.cents)}* for ${credits(bundle.credits)} with EcoCash from ${formatLocalNumber(own)}?`, [
      { id: "pay:self", title: "Yes, this number" },
      { id: "pay:other", title: "Another number" },
      { id: "menu:main", title: "Cancel" },
    ]),
  );
}

async function askOtherNumber(u: User, note = ""): Promise<void> {
  u.step = "BUY_OTHER_NUMBER";
  await prompt(u, () => wa.sendText(u.phone, `${note ? `${note} ` : ""}Type the EcoCash number to pay from (e.g. 0771 234 567).`));
}

async function beginPurchase(u: User, payer: string): Promise<void> {
  const bundle = bundleFor(u, u.draft.bundle ?? "");
  if (!bundle) return showMenu(u, "Something went missing. Let's start again.");
  const purchase: Purchase = {
    id: `P-${++purchaseSeq}`, phone: u.phone, credits: bundle.credits, cents: bundle.cents, status: "PENDING", pollUrl: null, simulated: false, startedAt: Date.now(),
  };
  const result = await startPayment(purchase.id, purchase.id, `${env.APP_NAME} ${bundle.credits} credits`, bundle.cents, payer, "ecocash");
  if (!result.ok) {
    await wa.sendText(u.phone, "Sorry, the payment couldn't start. Please try again in a minute.");
    return showCredits(u);
  }
  purchase.pollUrl = result.pollUrl;
  purchase.simulated = result.simulated;
  purchases.set(purchase.id, purchase);
  u.purchaseId = purchase.id;
  u.step = "BUY_WAIT";
  u.draft = {};
  const billed = env.PAYNOW_PAY_PHONE || payer;
  const instruction =
    billed === toLocalNumber(u.phone)
      ? `📲 Check your phone and enter your PIN to approve ${formatUsd(bundle.cents)}.`
      : `📲 We've sent a ${formatUsd(bundle.cents)} request to ${formatLocalNumber(billed)}. Ask them to enter their PIN.`;
  await wa.sendText(u.phone, `${instruction}${result.simulated ? "\n\n(Demo mode: this payment will confirm automatically.)" : ""}`);
  watchPurchase(purchase);
}

function watchPurchase(p: Purchase): void {
  const timer = setInterval(() => {
    if (p.status !== "PENDING") return clearInterval(timer);
    if (Date.now() - p.startedAt > PAYMENT_TIMEOUT_MS) {
      clearInterval(timer);
      void purchaseFailed(p, "The payment wasn't approved in time.");
      return;
    }
    void confirmPurchase(p.id);
  }, p.simulated ? 1000 : 5000);
}

/** Called by the poller and by Paynow's result URL. We always ask Paynow before adding credits. */
export async function confirmPurchase(purchaseId: string): Promise<void> {
  const p = purchases.get(purchaseId);
  if (!p || p.status !== "PENDING") return;
  const state = await checkPayment(p.pollUrl, p.simulated, p.startedAt);
  if (state === "paid") return purchasePaid(p);
  if (state === "failed") return purchaseFailed(p, "The payment was cancelled or didn't go through.");
}

async function purchasePaid(p: Purchase): Promise<void> {
  if (p.status !== "PENDING") return;
  p.status = "PAID";
  ledger.purchase(p.phone, p.credits, p.id);
  console.log(`[PAY] ${p.id} paid (${p.credits} credits)`);
  track("credits_bought", p.phone, { credits: p.credits, cents: p.cents });
  const u = users.get(p.phone);
  if (u) {
    u.step = "MENU";
    u.purchaseId = null;
    u.reprompt = null;
  }
  await wa.sendText(p.phone, `✅ Payment received. +${credits(p.credits)}.\nBalance: *${credits(ledger.balance(p.phone))}*.`);
  if (!u) return;
  // Carry on with whatever was waiting for credits.
  const lead = u.pendingLeadId ? leads.get(u.pendingLeadId) : undefined;
  u.pendingLeadId = null;
  if (lead?.status === "OFFERED") {
    if (lead.origin === "card") return sellerResponds(p.phone, lead.id, true);
    return providerResponds(u, lead.id, true);
  }
  const conn = u.pendingConnId;
  u.pendingConnId = null;
  if (conn && leads.get(conn)?.status === "INTERESTED") return customerResponds(p.phone, conn, true);
  const card = u.pendingCard;
  u.pendingCard = null;
  if (card) return buyerInterested(u, card.listingId, card.needId);
  const shop = u.pendingShop;
  u.pendingShop = null;
  if (shop) return getShopNumber(u, shop.shop, shop.needId);
}

async function purchaseFailed(p: Purchase, reason: string): Promise<void> {
  if (p.status !== "PENDING") return;
  p.status = "FAILED";
  const u = users.get(p.phone);
  if (u) {
    u.step = "MENU";
    u.purchaseId = null;
  }
  await wa.sendButtons(p.phone, `❌ ${reason} No money was taken.`, [
    { id: "menu:credits", title: "Try again" },
    { id: "menu:main", title: "Main menu" },
  ]);
}

// ---------------------------------------------------------------- admin

/** "0771234567" / "+263 77 123 4567" → "263771234567". */
function toIntl(input: string): string | null {
  const d = input.replace(/\D/g, "");
  if (/^2637\d{8}$/.test(d)) return d;
  if (/^07\d{8}$/.test(d)) return `263${d.slice(1)}`;
  return null;
}

/** A category from what the admin typed: its key ("electrical"), or the start of / a word in its name ("solar"). */
function findCategory(typed: string): (typeof CATEGORIES)[number] | undefined {
  const want = typed.trim().toLowerCase();
  if (!want) return undefined;
  return CATEGORIES.find((c) => c.key === want) ?? CATEGORIES.find((c) => c.name.toLowerCase().startsWith(want)) ?? CATEGORIES.find((c) => c.name.toLowerCase().includes(want));
}

async function adminCommand(to: string, text: string): Promise<void> {
  const [cmd = "", arg1 = "", arg2 = ""] = text.trim().split(/\s+/);
  switch (cmd.toLowerCase()) {
    case "stats":
      return sendStats(to);
    case "lookup":
      return lookup(to, arg1.toUpperCase());
    case "grant": {
      const phone = toIntl(arg1);
      const n = Number(arg2);
      if (!phone || !Number.isInteger(n) || n <= 0 || n > 1000) return void (await wa.sendText(to, "Use: GRANT 0771234567 5"));
      ledger.grant(phone, n, `admin:${Date.now()}:${phone}`);
      await wa.sendText(to, `✅ Gave ${credits(n)} to ${nameOf(phone)} ${prettyPhone(phone)}. Balance: ${ledger.balance(phone)}.`);
      await tell(phone, `🎁 You received ${credits(n)} from ${env.APP_NAME}. Balance: ${credits(ledger.balance(phone))}.`);
      return;
    }
    case "verify": {
      const phone = toIntl(arg1);
      const u = phone ? users.get(phone) : undefined;
      if (!phone || !u) return void (await wa.sendText(to, "Use: VERIFY 0771234567 (they must have messaged the bot first)."));
      u.verified = true;
      await wa.sendText(to, `✅ ${nameOf(phone)} is now verified.`);
      await tell(phone, `✅ You're now a verified seller on ${env.APP_NAME}. Your listings show the ✅ badge.`);
      return;
    }
    case "reply": {
      const phone = toIntl(arg1);
      const answer = text.trim().replace(/^reply\s+\S+\s*/i, "").trim();
      if (!phone || !users.get(phone) || !answer) return void (await wa.sendText(to, "Use: REPLY 0771234567 your answer"));
      await wa.sendButtons(phone, `💬 *${env.APP_NAME} team:*\n${fit(answer, 900)}`, [
        { id: "support:new", title: "💬 Reply to team" },
        { id: "menu:main", title: "Main menu" },
      ]);
      track("support_replied", phone, {});
      return void (await wa.sendText(to, `✅ Sent to ${nameOf(phone)} (${prettyPhone(phone)}).`));
    }
    case "prices": {
      // PRICES 0773239991 Bulawayo survey $100-$140 40m drilling $800 … : saves a provider's town prices for them
      const phone = toIntl(arg1);
      const list = text.trim().replace(/^prices?\s+\S+\s*/i, "").trim();
      const towns = list ? parseTownPrices(list, CITIES) : [];
      if (!phone || !users.get(phone) || !towns.length)
        return void (await wa.sendText(to, "Use: PRICES 0771234567 then their prices with town names, e.g.\nPRICES 0771234567 Bulawayo survey $100-140 drilling $800, Gwanda survey $150-180 drilling $850"));
      const n = applyTownPrices(phone, towns);
      if (!n) return void (await wa.sendText(to, `${nameOf(phone)} has no live service listing, so there's nothing to put prices on.`));
      track("town_prices_set", phone, { towns: towns.length, listings: n, byAdmin: true });
      await tell(phone, `💵 *Your prices are on Scoutly now:*${townPriceLine(towns).startsWith("\n") ? "" : " "}${townPriceLine(towns)}\n\nCustomers only see the price for their own town. To change them, type *PRICES* and your new prices.`);
      return void (await wa.sendText(to, `✅ Saved for ${nameOf(phone)} (${n} listing${n === 1 ? "" : "s"}):${townPriceLine(towns).startsWith("\n") ? "" : " "}${townPriceLine(towns)}`));
    }
    case "ban":
    case "unban": {
      const phone = toIntl(arg1);
      const target = phone ? users.get(phone) : undefined;
      if (!phone || !target) return void (await wa.sendText(to, "Use: BAN 0771234567 to block someone, UNBAN 0771234567 to undo."));
      if (isAdmin(phone)) return void (await wa.sendText(to, "You can't ban the admin number."));
      const banning = cmd.toLowerCase() === "ban";
      target.banned = banning;
      let n = 0;
      for (const l of listings.values()) {
        if (l.owner !== phone) continue;
        if (banning && l.active) {
          l.active = false;
          l.adminPaused = true;
          n += 1;
        } else if (!banning && l.adminPaused && !l.sold) {
          l.active = true;
          l.adminPaused = false;
          n += 1;
        }
      }
      if (banning && target.shop) {
        target.shop = null; // a banned shop's prices disappear too (SHOP 077… restores the shop; they resend prices)
        for (const p of products.values()) delete p.prices[phone];
      }
      track(banning ? "user_banned" : "user_unbanned", phone, {});
      return void (await wa.sendText(to, banning ? `🚫 ${nameOf(phone)} (${prettyPhone(phone)}) is banned. ${n} listing${n === 1 ? "" : "s"} hidden. UNBAN ${arg1} to undo.` : `✅ ${nameOf(phone)} is unbanned. ${n} listing${n === 1 ? "" : "s"} back on.`));
    }
    case "word":
    case "unword": {
      // WORD electrical geyser, zesa, lights not working · UNWORD electrical geyser
      const cat = findCategory(arg1);
      const list = text.trim().replace(/^\S+\s+\S+\s*/, "").split(",").map(cleanWord).filter(Boolean);
      if (!cat || !list.length)
        return void (await wa.sendText(to, `Use: WORD electrical geyser, zesa, lights not working\n(commas between words; a phrase stays together)\nUNWORD electrical geyser to remove one.\n\nCategories: ${CATEGORIES.filter((c) => c.key !== "other").map((c) => c.key).join(", ")}`));
      const now = extraWords();
      const mine = new Set(now[cat.key] ?? []);
      const lines: string[] = [];
      for (const w of list) {
        if (cmd.toLowerCase() === "unword") {
          if (mine.delete(w)) lines.push(`➖ "${w}" removed`);
          else lines.push(`"${w}" wasn't an added word${wordsFor(cat.key).builtIn.map(cleanWord).includes(w) ? " (it's built in, ask Claude to change it)" : ""}`);
          continue;
        }
        if (w.length < 3 || w.length > 40 || /\d{4,}/.test(w)) { lines.push(`"${w}" skipped (3–40 letters)`); continue; }
        if (bannedWord(w)) { lines.push(`"${w}" skipped (blocked word)`); continue; }
        if (mine.has(w) || wordsFor(cat.key).builtIn.map(cleanWord).includes(w)) { lines.push(`"${w}" is already there`); continue; }
        const others = categoriesWithWord(w).filter((k) => k !== cat.key);
        mine.add(w);
        const sameKind = others.filter((k) => getCategory(k)?.kind === cat.kind);
        const otherKind = others.filter((k) => getCategory(k)?.kind !== cat.kind);
        const notes = [
          sameKind.length ? `also in ${sameKind.map(catName).join(", ")}, so posts with it go to all of them` : "",
          otherKind.length ? `also in ${otherKind.map(catName).join(", ")} (${cat.kind === "service" ? "items" : "services"}), so the person is asked which they mean` : "",
        ].filter(Boolean);
        lines.push(`➕ "${w}"${notes.length ? `: ${notes.join("; ")}` : ""}`);
      }
      now[cat.key] = [...mine].slice(0, 100);
      if (!now[cat.key]!.length) delete now[cat.key];
      setExtraWords(now);
      track("words_changed", to, { category: cat.key, count: now[cat.key]?.length ?? 0 });
      return void (await wa.sendText(to, `*${cat.name}*\n${lines.join("\n")}\n\nWORDS ${cat.key} shows the full list.`));
    }
    case "words": {
      const cat = findCategory(arg1);
      if (!cat) {
        const added = Object.entries(extraWords()).map(([k, v]) => `*${catName(k)}*: ${v.join(", ")}`);
        return void (await wa.sendText(to, added.length ? `Words you've added:\n\n${added.join("\n")}\n\nWORDS electrical shows one category in full.` : "You haven't added any words yet. e.g. WORD electrical geyser, zesa"));
      }
      const w = wordsFor(cat.key);
      return void (await wa.sendText(to, fit(`*${cat.name}* words\n\nBuilt in: ${w.builtIn.join(", ") || "none"}\n\nYou added: ${w.added.join(", ") || "none"}`, 4000)));
    }
    case "move": {
      // MOVE O-531 appliances · MOVE N-1020 mining : put a listing or a post in the right category
      const id = arg1.toUpperCase().replace(/^0-/, "O-"); // "0-535" typed with a zero means O-535
      const thing = listings.get(id) ?? needs.get(id);
      const want = text.trim().replace(/^move\s+\S+\s*/i, "").trim().toLowerCase();
      const cat = findCategory(want);
      const choices = (k: string) => CATEGORIES.filter((c) => c.kind === k).map((c) => c.key).join(", ");
      if (!thing) return void (await wa.sendText(to, "Use: MOVE O-531 appliances (a listing) or MOVE N-1020 mining (a post)."));
      if (!cat || cat.kind !== thing.kind) return void (await wa.sendText(to, `Which category? For ${id} choose one of: ${choices(thing.kind)}\n\ne.g. MOVE ${id} ${CATEGORIES.find((c) => c.kind === thing.kind)?.key}`));
      if (cat.pharmacyOnly && "owner" in thing && listings.has(id) && !users.get(thing.owner)?.pharmacy) return void (await wa.sendText(to, "Only licensed pharmacies can be in Pharmacy & medicines."));
      const from = thing.category;
      thing.category = cat.key;
      track("category_moved", to, { id, from, to: cat.key });
      return void (await wa.sendText(to, `✅ ${id} moved from *${catName(from)}* to *${cat.name}*.`));
    }
    case "free": {
      const mode = arg1.toLowerCase();
      if (mode !== "on" && mode !== "off")
        return void (await wa.sendText(to, `Free swaps are *${freeSwaps ? "ON" : "OFF"}*.\n\nFREE ON: swapping numbers and shop numbers cost nothing, and nobody sees credits.\nFREE OFF: swaps use credits again (sponsored ads always do).`));
      freeSwaps = mode === "on";
      track("free_mode", to, { on: freeSwaps });
      return void (await wa.sendText(to, `✅ Free swaps: *${mode.toUpperCase()}*.${freeSwaps ? " Swaps and shop numbers are free; credits aren't mentioned." : " Swaps use credits again from now on."}`));
    }
    case "templates": {
      const mode = arg1.toLowerCase();
      if (mode !== "on" && mode !== "off" && mode !== "important")
        return void (await wa.sendText(to, `Templates are *${tplMode.toUpperCase()}*.\n\nTEMPLATES ON: send the paid "update waiting" message for any update.\nTEMPLATES IMPORTANT: only when someone is waiting on them (interest, quotes, swaps).\nTEMPLATES OFF: never; you get a free nudge link instead.`));
      tplMode = mode;
      track("template_mode", to, { mode });
      return void (await wa.sendText(to, `✅ Templates: *${mode.toUpperCase()}*.${mode === "on" ? "" : " When the paid message isn't sent, you'll get a free nudge link to message them yourself."}`));
    }
    case "pause":
    case "resume": {
      const l = listings.get(arg1.toUpperCase());
      if (!l) return void (await wa.sendText(to, "Use: PAUSE O-512 to hide a listing, RESUME O-512 to bring it back."));
      if (l.sold) return void (await wa.sendText(to, `${l.id} is already marked as sold, so nobody can see it.`));
      const pausing = cmd.toLowerCase() === "pause";
      l.active = !pausing && !l.sold;
      l.adminPaused = pausing;
      await tell(l.owner, pausing ? `⏸ Your listing *${fit(l.title, 50)}* (${l.id}) has been paused by the ${env.APP_NAME} team for review.` : `✅ Your listing *${fit(l.title, 50)}* (${l.id}) is live again.`);
      return void (await wa.sendText(to, `${pausing ? "⏸ Paused" : "✅ Resumed"} ${l.id} · ${fit(l.title, 40)} (${nameOf(l.owner)}).`));
    }
    case "products": {
      const list = [...products.values()];
      const lines = list.slice(-20).map((p) => `${p.id} · ${p.name}${p.photo ? "" : " (no photo)"} · ${livePrices(p).length} shops`);
      return void (await wa.sendText(to, `🛒 *Products* (${list.length})\n${lines.join("\n") || "none yet"}\n\nAdd: send a photo with the caption *ADD Olivine cooking oil 2L* (or type it without a photo).\nChange a photo: send a photo with the caption *PHOTO PR-001* (hardware: *PHOTO HW-09*).\nSpare parts: *ADD Brake pads front Toyota Hilux 2005-2015 | carparts*`));
    }
    case "add": {
      const p = addProduct(textOf_rest(text), null);
      await wa.sendText(to, p ? `✅ Added *${p.id} · ${p.name}* (${catName(p.category)}). Send a photo with the caption *PHOTO ${p.id}* to add its picture.` : "Use: ADD Mazoe orange crush 2L");
      if (p) await releaseHeldPrices(to, p);
      return;
    }
    case "shop":
    case "unshop": {
      const phone = toIntl(arg1);
      if (!phone || !users.get(phone)) return void (await wa.sendText(to, "Use: SHOP 0771234567 to approve, UNSHOP 0771234567 to remove."));
      if (cmd.toLowerCase() === "shop") return reviewShop(to, phone, true);
      users.get(phone)!.shop = null;
      for (const p of products.values()) delete p.prices[phone];
      return void (await wa.sendText(to, `Removed ${nameOf(phone)}'s shop status and their prices.`));
    }
    case "pharmacy":
    case "unpharmacy": {
      const phone = toIntl(arg1);
      if (!phone || !users.get(phone)) return void (await wa.sendText(to, "Use: PHARMACY 0771234567 to approve, UNPHARMACY 0771234567 to remove."));
      if (cmd.toLowerCase() === "pharmacy") return reviewPharmacy(to, phone, true);
      const p = users.get(phone)!;
      p.pharmacy = null;
      for (const l of listings.values()) if (l.owner === phone && l.category === "pharmacy") l.active = false;
      await wa.sendText(to, `Removed ${nameOf(phone)}'s pharmacy status and paused their medicine listings.`);
      return;
    }
    case "ads": {
      const pending = [...ads.values()].filter((a) => a.status === "PENDING");
      if (!pending.length) return void (await wa.sendText(to, "No ads waiting for approval."));
      for (const ad of pending) {
        await wa.sendButtons(to, `📣 ${ad.id} from ${nameOf(ad.owner)}\n🎯 ${catName(ad.category)}\n"${ad.text}"`, [
          { id: `ad:ok:${ad.id}`, title: "Approve" },
          { id: `ad:no:${ad.id}`, title: "Reject" },
        ], ad.photo ? { imageUrl: ad.photo } : {});
      }
    }
  }
}

async function lookup(to: string, id: string): Promise<void> {
  const person = (phone: string) => `${nameOf(phone)} ${prettyPhone(phone)}`;
  const need = needs.get(id);
  if (need) {
    const ls = leadsFor(need.id);
    return void (await wa.sendText(
      to,
      `🔎 *${need.id}* · ${need.status}\nBy: ${person(need.owner)}\n"${need.text}" · ${catName(need.category)} · 💵 ${need.budgetText ?? "-"}\n\n${ls.map((l) => `${l.id} ${l.status}: ${person(l.provider)}${l.quote ? ` · "${l.quote}"` : ""}`).join("\n") || "No leads yet"}`,
    ));
  }
  const l = listings.get(id);
  if (l) {
    const ls = [...leads.values()].filter((x) => x.offerId === l.id);
    return void (await wa.sendText(
      to,
      `🏷️ *${l.id}* · ${l.sold ? "SOLD" : l.active ? "LIVE" : "PAUSED"}\nBy: ${person(l.owner)}\n${l.title} · ${priceLabel(l)} · strikes ${l.strikes}\n\n${ls.map((x) => `${x.id} ${x.status}: ${person(x.customer)}`).join("\n") || "No buyers yet"}`,
    ));
  }
  const lead = leads.get(id);
  if (lead) return void (await wa.sendText(to, `🤝 *${lead.id}* · ${lead.status} (${lead.origin})\nBuyer: ${person(lead.customer)}\nSeller: ${person(lead.provider)}\nCost: ${credits(lead.cost)} each`));
  await wa.sendText(to, "Not found. Use a post (N-1001), listing (O-501) or lead (L1) number.");
}

async function sendStats(to: string): Promise<void> {
  const all = [...leads.values()];
  const count = (s: Lead["status"]) => all.filter((l) => l.status === s).length;
  const paid = [...purchases.values()].filter((p) => p.status === "PAID");
  const real = [...listings.values()].filter((l) => !l.sample);
  const top = new Map<string, number>();
  for (const n of needs.values()) top.set(n.category, (top.get(n.category) ?? 0) + 1);
  const topText = [...top.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${catName(k)} (${v})`).join(", ");
  await wa.sendText(
    to,
    `📊 *${env.APP_NAME} today*\n👥 People: ${[...users.keys()].filter((p) => !isSample(p)).length}\n🔎 Posts: ${needs.size} (${[...needs.values()].filter((n) => n.status === "OPEN").length} open)\n🔥 Top searches: ${topText || "none yet"}\n❓ Didn't understand: ${[...needs.values()].filter((n) => n.understood === false).slice(-6).map((n) => `"${fit(n.text, 30)}" → ${catName(n.category)}`).join(", ") || "none"}\n🏷️ Real listings: ${real.filter((l) => l.active && !l.sold).length} live, ${real.filter((l) => l.sold).length} sold\n📬 Leads: ${all.length} · 🙋 Waiting: ${count("OFFERED") + count("INTERESTED")} · 🤝 Swapped: ${count("CONNECTED")}\n📣 Ads: ${[...ads.values()].filter((a) => a.status === "LIVE").length} live, ${[...ads.values()].filter((a) => a.status === "PENDING").length} waiting, ${[...ads.values()].reduce((s, a) => s + a.taps, 0)} taps\n💳 Credits sold: ${paid.reduce((s, p) => s + p.credits, 0)} (${formatUsd(paid.reduce((s, p) => s + p.cents, 0))})\n📨 WhatsApp messages this month: ${msgMonth === new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 7) ? msgCount : 0} / 1,000 free · templates: ${tplCount}\n🤖 AI reads today: ${aiUsage().on ? `${aiUsage().today} / ${aiUsage().cap}${aiUsage().failed ? ` (⚠️ ${aiUsage().failed} failed)` : ""}` : "off (no key)"}\n🛒 Products: ${products.size} (${[...products.values()].filter((p) => !p.photo).length} without a photo) · 🏪 Shops: ${[...users.values()].filter((x) => x.shop).length}\n\nAdmin commands: STATS · WORD electrical geyser · WORDS · MOVE O-531 appliances · TEMPLATES OFF · PRICES 0771234567 Bulawayo $100 · LOOKUP N-1001 · GRANT 0771234567 5 · VERIFY 0771234567 · ADS · PHARMACY 0771234567 · SHOP 0771234567 · PRODUCTS · ADD Mazoe orange crush 2L · BAN 0771234567 · PAUSE O-512\n(\"Didn't understand\" shows words to add to the search list.)`,
  );
}

// ---------------------------------------------------------------- housekeeping

setInterval(() => {
  const now = Date.now();
  for (const lead of leads.values()) {
    if (!isStale(lead, now)) continue;
    moveLead(lead, "EXPIRED", now);
    if (ledger.release(`${lead.id}:c`)) void wa.sendText(lead.customer, "A seller didn't reply in 48 hours, so your held credits are back.");
    if (ledger.release(lead.id)) void tell(lead.provider, "A customer didn't reply in 48 hours, so your held credits are back.");
  }
  for (const need of needs.values()) {
    const by = need.status === "OPEN" ? wantedBy(need.when, need.createdAt) : null;
    if (by !== null && now > by) {
      void closeNeed(need, "EXPIRED").then(() =>
        wa.sendText(need.owner, `Your post "${fit(need.text, 50)}" was for ${need.when === "today" ? "today" : "this week"}, so we've closed it and any held credits are back. Still looking? Just type it again.`),
      );
      continue;
    }
    if (need.status === "OPEN" && now - need.createdAt > NEED_TTL_MS) {
      void closeNeed(need, "EXPIRED").then(() => wa.sendText(need.owner, `Your post "${fit(need.text, 50)}" has expired after ${NEED_TTL_DAYS} days. Type MENU to post it again.`));
    }
  }
  void stillAvailableSweep(now);
  // Monday price reminder for shops (from 8am Harare). Free-form messages only reach people who
  // messaged in the last 24 hours, so the others get it next time a template is approved.
  const harare = new Date(now + 2 * 3600_000);
  if (harare.getUTCDay() === 1 && harare.getUTCHours() >= 8) {
    const week = weekKey(now);
    for (const shop of users.values()) {
      if (!sendsPrices(shop) || shop.shopReminded === week) continue;
      shop.shopReminded = week;
      if (!shop.lastIn || now - shop.lastIn > 23 * 3600_000) continue;
      void tell(shop.phone, `🏪 Good morning ${shop.shop?.name ?? "there"}! Please update this week's prices so shoppers find you. Type PRICES to get your list.`);
    }
  }
}, 60 * 1000).unref();

