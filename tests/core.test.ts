import { test } from "node:test";
import { understand, guessCategory, findBudget, subjectOf, setExtraWords, alsoCategories, topCategories, tidyWaName, isFreshRequest } from "../src/parse";
import assert from "node:assert/strict";
import { differentThing, eligible, keywords, level, profileScore, quoteCents, rankItems, rankProviders, type ListingLike, type NeedLike } from "../src/match";
import { Ledger } from "../src/credits";
import { canMove, isStale, moveLead, prettyPhone, chatLink, LEAD_TTL_MS, type Lead } from "../src/leads";
import {
  BUNDLES, CATEGORIES, blockedReason, weekKey, wantedBy, CITIES, SAMPLE_ADS, SAMPLE_LISTINGS, SAMPLE_SELLERS, bannedWord, categoriesOf, fit, getCategory, parseDollars,
} from "../src/data";
import { LIMITS } from "../src/limits";
import { existsSync } from "node:fs";

const listing = (o: Partial<ListingLike> & { id: string }): ListingLike => ({
  owner: `p-${o.id}`, category: "cars", city: "byo", nationwide: false, title: "Toyota Vitz", text: "clean car",
  active: true, sold: false, priceCents: 300000, ratingSum: 0, ratingCount: 0, ...o,
});
const need: NeedLike = { owner: "buyer", category: "cars", city: "byo", anywhere: false, text: "Toyota Vitz under 3000", budgetCents: 300000 };

// ---------------------------------------------------------------- matching

test("unrelated jobs never reach a provider (real case: a borehole driller got a garden-boy and a T-shirt job)", () => {
  const borehole = listing({
    id: "O-538", kind: "service", category: "other", title: "Hidliza · Something else",
    text: "All Borehole Services Survey Drilling Flushing Borehole solar installation",
  });
  const garden: NeedLike = { owner: "c1", kind: "service", category: "other", city: "byo", anywhere: false, text: "Looking for a garden boy", budgetCents: null };
  const tshirt: NeedLike = { owner: "c2", kind: "service", category: "printing", city: "byo", anywhere: false, text: "Im looking for tshirt printing services", budgetCents: null };
  assert.ok(!eligible(garden, borehole), "same catch-all category alone is not a match");
  assert.ok(!eligible(tshirt, borehole), "sharing only the word 'services' is not a match");
  const boreholeJob: NeedLike = { ...garden, text: "Need a borehole drilled at my house" };
  assert.ok(eligible(boreholeJob, borehole), "a real borehole job still reaches the driller");
  const gardener = listing({ id: "O-9", kind: "service", category: "other", title: "Gardener", text: "Lawn mowing and garden care" });
  assert.ok(eligible(garden, gardener), "a garden-boy job reaches a gardener (garden ≈ gardener)");
  const printer = listing({ id: "P-1", kind: "service", category: "printing", title: "T-shirt printing", text: "Branding and prints" });
  assert.ok(eligible(tshirt, printer), "same specific category still matches without shared words");
  const venue = listing({ id: "S-9", kind: "service", category: "events", title: "Hillside Event Garden", text: "Garden venue near town for up to 60 people." });
  assert.ok(!eligible(garden, venue), "a garden-boy job doesn't reach an event venue over one shared word");
});

test("towns near Bulawayo are understood in a search", () => {
  assert.equal(understand("borehole in Gwanda", CITIES).city, "gwanda");
  assert.equal(understand("need a plumber in Esigodini", CITIES).city, "esigodini");
  assert.equal(understand("fridge Beitbridge", CITIES).city, "beitbridge");
});

test("borehole searches in English, Shona and Ndebele land in Borehole & water", () => {
  for (const t of ["I need a borehole drilled", "borhole flushing", "bore hole siting in Cowdray Park", "solar pump for my borehole",
    "Ndoda kuchera chibhorani", "ndoda tsime", "ngifuna ukugebha umthombo", "ngicela ibhorehole"])
    assert.equal(guessCategory(t), "borehole", t);
  assert.equal(guessCategory("looking for a plumber"), "plumbing");
  assert.equal(guessCategory("water tank"), "building", "a tank on its own is still an item");
  assert.equal(guessCategory("boho dress"), "fashion");
});

test("keywords drop filler words, numbers and short words", () => {
  assert.deepEqual(keywords("I need someone to FIX my wardrobe door under 3000"), ["wardrobe", "door"]);
});

test("eligible: same category, live, not yours, reachable town", () => {
  assert.ok(eligible(need, listing({ id: "a" })));
  assert.ok(!eligible(need, listing({ id: "b", category: "fashion" })));
  assert.ok(!eligible(need, listing({ id: "c", owner: "buyer" })), "never your own listing");
  assert.ok(!eligible(need, listing({ id: "d", sold: true })), "sold items are hidden");
  assert.ok(!eligible(need, listing({ id: "e", active: false })));
  assert.ok(!eligible(need, listing({ id: "f", city: "hre" })), "Harare sellers don't show for a Bulawayo post");
  assert.ok(eligible(need, listing({ id: "g", city: "hre", nationwide: true })), "unless they sell nationwide");
  assert.ok(eligible({ ...need, anywhere: true }, listing({ id: "h", city: "hre" })), "or the buyer chose anywhere");
});

test("item cards: matching words first, then within budget, then cheapest", () => {
  const bmw = listing({ id: "bmw", title: "BMW 745i", priceCents: 550000 });
  const vitzDear = listing({ id: "vitz2", title: "Toyota Vitz 2012", priceCents: 420000 });
  const vitzCheap = listing({ id: "vitz1", title: "Toyota Vitz 2010", priceCents: 290000 });
  const np = listing({ id: "np", title: "Nissan NP300", priceCents: 250000 });
  assert.deepEqual(rankItems(need, [bmw, vitzDear, np, vitzCheap], 9).map((l) => l.id), ["vitz1", "vitz2", "np", "bmw"]);
});

test("item cards respect the limit", () => {
  const many = Array.from({ length: 12 }, (_, i) => listing({ id: `x${i}` }));
  assert.equal(rankItems(need, many, 9).length, 9);
});

test("providers: same town first, skip ones already sent", () => {
  const job: NeedLike = { owner: "c", category: "painting", city: "byo", anywhere: false, text: "paint 6 rooms dulux", budgetCents: null };
  const near = listing({ id: "near", category: "painting", text: "interior painting" });
  const far = listing({ id: "far", category: "painting", city: "hre", nationwide: true, text: "dulux paint rooms" });
  assert.equal(rankProviders(job, [far, near], new Set(), 5)[0]?.id, "near");
  assert.deepEqual(rankProviders(job, [far, near], new Set(["near"]), 5).map((l) => l.id), ["far"]);
});

test("quotes sort by their first dollar amount", () => {
  assert.equal(quoteCents("$850, paint included, 4 days"), 85000);
  assert.equal(quoteCents("1,200 including transport"), 120000);
  assert.equal(quoteCents(null), Infinity);
});

test("seller levels", () => {
  assert.equal(level(0, 0), "New");
  assert.equal(level(1, 3), "Bronze");
  assert.equal(level(5, 4.2), "Silver");
  assert.equal(level(25, 4.7), "Gold");
  assert.equal(level(25, 4.2), "Silver", "Gold needs a high rating too");
});

test("listing score rewards photos first", () => {
  assert.deepEqual(profileScore({ photos: 0, text: "", hasPrice: true, verified: false }), { score: 20, tip: "Add photos to get far more interest." });
  assert.equal(profileScore({ photos: 2, text: "x".repeat(50), hasPrice: true, verified: true }).score, 100);
});

// ---------------------------------------------------------------- credits

test("welcome credits are given once per number", () => {
  const l = new Ledger();
  assert.ok(l.welcome("p1", 3));
  assert.ok(!l.welcome("p1", 3));
  assert.equal(l.balance("p1"), 3);
});

test("holds of several credits: need the balance, release gives all back", () => {
  const l = new Ledger();
  l.welcome("p1", 3);
  assert.ok(!l.hold("p1", "L1:c", 4), "not enough for a 4-credit swap");
  assert.ok(l.hold("p1", "L1:c", 3));
  assert.equal(l.balance("p1"), 0);
  assert.ok(l.release("L1:c"));
  assert.equal(l.balance("p1"), 3);
  assert.ok(!l.release("L1:c"), "release is once only");
});

test("captured holds stay spent and can't be released", () => {
  const l = new Ledger();
  l.welcome("p1", 3);
  l.hold("p1", "L1", 1);
  assert.ok(l.capture("L1"));
  assert.ok(!l.release("L1"));
  assert.ok(!l.capture("L1"));
  assert.equal(l.balance("p1"), 2);
});

test("the same payment can't add credits twice", () => {
  const l = new Ledger();
  assert.ok(l.purchase("p1", 5, "PAY-1"));
  assert.ok(!l.purchase("p1", 5, "PAY-1"));
  assert.equal(l.balance("p1"), 5);
  assert.throws(() => l.purchase("p1", 0, "PAY-2"));
});

test("ad taps: spend once per key, refuse when broke", () => {
  const l = new Ledger();
  l.grant("shop", 1, "g1");
  assert.ok(l.spend("shop", 1, "adtap:AD-1:buyer"));
  assert.ok(!l.spend("shop", 1, "adtap:AD-1:buyer"), "same buyer tapping again is free");
  assert.ok(l.hasSpent("adtap:AD-1:buyer"));
  assert.ok(!l.spend("shop", 1, "adtap:AD-1:other"), "no credits left");
  assert.equal(l.balance("shop"), 0);
});

test("shop numbers: the buyer pays 1 credit once per shop, never twice, refused when broke", () => {
  const l = new Ledger();
  l.welcome("buyer", 1);
  assert.ok(l.spend("buyer", 1, "shop:buyer:shopA"));
  assert.ok(l.hasSpent("shop:buyer:shopA"), "this shop's number is unlocked for this buyer");
  assert.ok(!l.spend("buyer", 1, "shop:buyer:shopA"), "opening the same shop again costs nothing");
  assert.equal(l.balance("buyer"), 0);
  assert.ok(!l.spend("buyer", 1, "shop:buyer:shopB"), "a second shop needs another credit");
  assert.ok(!l.hasSpent("shop:buyer:shopB"));
  assert.equal(l.balance("shop"), 0, "the shop pays nothing");
});

// ---------------------------------------------------------------- leads

const lead = (): Lead => ({
  id: "L1", needId: "N1", offerId: "O1", provider: "p", customer: "c", origin: "need", cost: 1, quote: null,
  status: "OFFERED", createdAt: 0, updatedAt: 0, rated: false, reported: false,
});

test("allowed lead moves", () => {
  const l = lead();
  assert.ok(moveLead(l, "INTERESTED"));
  assert.ok(moveLead(l, "CONNECTED"));
  assert.equal(l.status, "CONNECTED");
});

test("refused lead moves change nothing", () => {
  const l = lead();
  assert.ok(!moveLead(l, "CONNECTED"), "can't connect before interest");
  assert.equal(l.status, "OFFERED");
  moveLead(l, "PASSED");
  assert.ok(!moveLead(l, "INTERESTED"));
  assert.ok(!canMove("CONNECTED", "DECLINED"));
});

test("open leads go stale after 48 hours, finished ones never", () => {
  const l = lead();
  assert.ok(!isStale(l, LEAD_TTL_MS - 1));
  assert.ok(isStale(l, LEAD_TTL_MS + 1));
  l.status = "CONNECTED";
  assert.ok(!isStale(l, LEAD_TTL_MS * 10));
});

test("phone numbers are shown nicely", () => {
  assert.equal(prettyPhone("263771234567"), "+263 77 123 4567");
  assert.equal(chatLink("+263 77 123 4567"), "https://wa.me/263771234567");
});

// ---------------------------------------------------------------- data

test("categories, towns and bundles fit WhatsApp limits", () => {
  // Longer lists are shown in pages of 9 plus a "More" row; keep it to 2 pages.
  for (const kind of ["item", "service"] as const) assert.ok(categoriesOf(kind).length <= 18, kind);
  assert.ok(CITIES.length <= 18, "towns fit 2 pages of 9");
  for (const c of CATEGORIES) {
    assert.ok(c.name.length <= LIMITS.listRowTitle, c.name);
    assert.ok(Number.isInteger(c.swapCost) && c.swapCost >= 1);
  }
  for (const c of CITIES) assert.ok(c.name.length <= LIMITS.listRowTitle, c.name);
  for (const b of BUNDLES) assert.ok(Number.isInteger(b.cents) && b.cents >= 100, "smallest bundle is $1");
  assert.equal(getCategory("cars")?.swapCost, 1, "launch pricing: every swap costs 1 credit");
});

test("money parsing", () => {
  assert.equal(parseDollars("$5,500"), 550000);
  assert.equal(parseDollars("US$ 520.50"), 52050);
  assert.equal(parseDollars("3k"), 300000);
  assert.equal(parseDollars("not sure"), null);
});

test("illegal posts are caught, normal ones aren't", () => {
  assert.equal(bannedWord("Selling dagga cheap"), "dagga");
  assert.equal(bannedWord("Fake ID for sale!"), "fake id");
  assert.equal(bannedWord("Steel door, charcoal"), null);
  assert.equal(bannedWord("Gun-metal grey fridge"), null);
});

test("sample data is complete and safe", () => {
  const sellers = new Set(SAMPLE_SELLERS.map((s) => s.phone));
  for (const s of SAMPLE_SELLERS) assert.match(s.phone, /^26300/, "sample numbers can never be real mobiles");
  for (const l of SAMPLE_LISTINGS) {
    assert.ok(sellers.has(l.seller), l.title);
    assert.equal(getCategory(l.category)?.kind, l.kind, l.title);
    assert.ok(l.ratingSum <= l.ratingCount * 5, l.title);
    if (l.kind === "item") assert.ok(l.priceCents && l.condition, `${l.title} needs a price and condition`);
    if (l.photo) assert.ok(existsSync(`public/demo/${l.photo}`), `missing photo ${l.photo}`);
  }
  for (const a of SAMPLE_ADS) {
    assert.ok(sellers.has(a.owner));
    assert.ok(existsSync(`public/demo/${a.photo}`));
  }
});

test("fit shortens with an ellipsis", () => {
  assert.equal(fit("short", 24), "short");
  const cut = fit("Need: a very long description of a job", 24);
  assert.equal(cut.length, 24);
  assert.ok(cut.endsWith("…"));
});

test("ledger: saved entries restore the same balance after a restart, without double counting", () => {
  const a = new Ledger();
  a.welcome("263770000001", 3);
  a.hold("263770000001", "L1", 1);
  a.capture("L1");
  const saved = a.all().map((e) => ({ ...e }));
  const b = new Ledger();
  b.load(saved);
  b.load(saved); // loading twice changes nothing
  assert.equal(b.balance("263770000001"), 2);
  assert.equal(b.welcome("263770000001", 3), false, "welcome credits are never given twice, even after a restart");
  assert.equal(b.isHeld("L1"), false);
});

test("input guard: links, contact details, code, illegal goods and medicines are refused; normal text passes", () => {
  const kind = (t: string) => blockedReason(t)?.kind ?? null;
  for (const t of ["see https://x.co/abc", "www.cars.co.zw", "join wa.me/263771234567", "check bit.ly/deal", "visit mycarsales.com"]) assert.equal(kind(t), "link", t);
  for (const t of ["call me 0771234567", "+263 77 123 4567", "263-71-234-5678", "email joe@gmail.com"]) assert.ok(["contact", "link"].includes(kind(t) ?? ""), t);
  for (const t of ['{"text":"hi"}', '[1,2,3]', '<script>alert(1)</script>', "x' union select * from users"]) assert.equal(kind(t), "code", t);
  assert.equal(kind("selling dagga"), "banned");
  for (const t of ["need tramadol", "selling cough syrup", "antibiotics for sale", "prescription meds"]) assert.equal(kind(t), "medicine", t);
  for (const t of ["Toyota Vitz under $4,500", "Plumber in Bulawayo this week", "Fuel injection pump for Hilux", "2015 Honda Fit 1.3", "Fridge 350L $520", "Samsung tablet 10 inch", "Budget 5 500 USD", "MENU"]) assert.equal(kind(t), null, t);
});

test("free credits never carry over; bought credits stay; free ones are used first", () => {
  const p = "263770000009";
  const l = new Ledger();
  l.welcome(p, 3); // sign-up week
  assert.equal(l.freeLeft(p), 3);
  // Next week: unused free credits are replaced, not added to
  assert.equal(l.weeklyReset(p, 3, "2026-11-23"), 3);
  assert.equal(l.balance(p), 3, "3 unused free credits don't stack into 6");
  assert.equal(l.weeklyReset(p, 3, "2026-11-23"), 0, "only once per week");
  // Buy 2, spend 1: the free one is used first
  l.purchase(p, 2, "pay-1");
  l.hold(p, "L1", 1);
  l.capture("L1");
  assert.deepEqual([l.balance(p), l.freeLeft(p), l.boughtLeft(p)], [4, 2, 2]);
  // Following week: the 2 unused free credits go, the 2 bought stay, 3 new free arrive
  l.weeklyReset(p, 3, "2026-11-30");
  assert.deepEqual([l.balance(p), l.freeLeft(p), l.boughtLeft(p)], [5, 3, 2]);
  // Spend more than the free ones: bought credits are used after free ones run out
  for (const k of ["L2", "L3", "L4", "L5"]) { l.hold(p, k, 1); l.capture(k); }
  assert.deepEqual([l.balance(p), l.freeLeft(p), l.boughtLeft(p)], [1, 0, 1]);
  l.weeklyReset(p, 3, "2026-12-07");
  assert.deepEqual([l.balance(p), l.freeLeft(p), l.boughtLeft(p)], [4, 3, 1], "a bought credit is never taken away");
});

test("anyone who got two lots of free credits in one week is capped back to 3", () => {
  const p = "263770000010";
  const l = new Ledger();
  l.welcome(p, 3);
  l.weekly(p, 3, "2026-11-16"); // the old stacking behaviour
  assert.equal(l.balance(p), 6);
  assert.equal(l.capFree(p, 3, "2026-11-16"), 3);
  assert.equal(l.balance(p), 3);
  l.grant(p, 5, "admin-1"); // admin GRANT counts as bought and is never capped
  assert.equal(l.capFree(p, 3, "2026-11-16"), 0);
  assert.equal(l.balance(p), 8);
});

test("weekKey: Harare weeks start on Monday", () => {
  assert.equal(weekKey(Date.parse("2026-11-20T10:00:00Z")), "2026-11-16", "Friday belongs to Monday's week");
  assert.equal(weekKey(Date.parse("2026-11-22T22:30:00Z")), "2026-11-23", "Sunday 22:30 UTC is already Monday in Harare");
});

test("a post still matches a listing put in the wrong category (fridge under Furniture)", () => {
  const need = { owner: "z", category: "appliances", city: "byo", anywhere: false, text: "I'm looking for a pre-loved fridge with a budget of $100", budgetCents: null, kind: "item" };
  const fridge = { id: "O-531", owner: "j", category: "furniture", city: "byo", nationwide: false, title: "Defy fridge 250l", text: "", active: true, sold: false, priceCents: 7500, ratingSum: 0, ratingCount: 0, kind: "item" };
  const sofa = { ...fridge, id: "sofa", title: "Pre-loved sofa, good condition, budget price" };
  assert.ok(eligible(need, fridge), "shared word 'fridge' crosses categories");
  assert.ok(!eligible(need, sofa), "filler words like pre-loved/budget don't cause matches");
  assert.ok(!eligible(need, { ...fridge, kind: "service", title: "Fridge repairs" }), "a fridge repair service isn't a fridge for sale");
  assert.ok(eligible({ ...need, text: "need fridges" }, fridge), "plural fridges matches fridge");
});

test("one-message search: reads category, budget, timing and town", () => {
  const towns = [{ key: "byo", name: "Bulawayo" }, { key: "hre", name: "Harare" }, { key: "other", name: "Other" }];
  const a = understand("I'm looking for a pre-loved fridge with a budget of $100", towns);
  assert.equal(a.category, "appliances");
  assert.equal(a.budgetCents, 10000);
  const b = understand("Toyota Vitz under 4,000 usd in Harare urgently", towns);
  assert.deepEqual([b.category, b.budgetCents, b.city, b.when], ["cars", 400000, "hre", "today"]);
  assert.equal(understand("plumber for a leaking geyser this week", towns).category, "plumbing");
  assert.equal(understand("plumber for a leaking geyser this week", towns).when, "week");
  assert.equal(understand("3 bedroom house to rent in Hillside, max $500", towns).category, "property");
  assert.equal(understand("3 bedroom house to rent in Hillside, max $500", towns).budgetCents, 50000);
  assert.equal(understand("venue for 40 people on Sat 20 Dec", towns).when, "date");
  assert.equal(understand("venue for 40 people on Sat 20 Dec", towns).category, "events");
  assert.equal(understand("cheap laptop anywhere in zim", towns).anywhere, true);
  assert.equal(guessCategory("fix my fridge"), "other", "a repair job is a service, not a fridge for sale");
  assert.equal(guessCategory("car service and brakes"), "mechanic");
  assert.equal(guessCategory("something nice for my mom"), undefined, "unclear: ask");
  assert.equal(findBudget("Defy fridge 250l"), undefined, "250l isn't a budget");
  assert.equal(findBudget("2015 Honda Fit"), undefined, "a year isn't a budget");
  assert.equal(findBudget("budget 5k")?.cents, 500000);
});

test("posts for 'today' close at midnight Harare time, 'this week' at the end of Sunday", () => {
  const sat10am = Date.parse("2026-11-21T08:00:00Z"); // Saturday 10:00 in Harare
  assert.equal(new Date(wantedBy("today", sat10am)!).toISOString(), "2026-11-21T22:00:00.000Z");
  assert.equal(new Date(wantedBy("week", sat10am)!).toISOString(), "2026-11-22T22:00:00.000Z");
  const mon = Date.parse("2026-11-23T06:00:00Z");
  assert.equal(new Date(wantedBy("week", mon)!).toISOString(), "2026-11-29T22:00:00.000Z");
  assert.equal(wantedBy("flexible", sat10am), null);
});

test("local words and a short, natural echo (22 Nov feedback)", () => {
  assert.equal(guessCategory("Looking for a fuel saver budget 4000"), "cars");
  assert.equal(guessCategory("toyota aqua or honda fit"), "cars");
  assert.equal(guessCategory("jojo tank 5000 litres"), "building");
  assert.equal(subjectOf("Looking for a fuel saver budget 4000"), "a fuel saver");
  assert.equal(subjectOf("I'm looking for a pre-loved fridge with a budget of $100"), "a pre-loved fridge");
  assert.equal(subjectOf("I need a plumber today"), "a plumber");
  assert.equal(subjectOf("gazebo, under $200"), "gazebo");
});

test("car searches are understood straight away, with budget and town", () => {
  const towns = [{ key: "byo", name: "Bulawayo" }, { key: "gweru", name: "Gweru" }, { key: "other", name: "Other" }];
  const a = understand("looking for a car budget 3000 in Gweru", towns);
  assert.deepEqual([a.category, a.budgetCents, a.city], ["cars", 300000, "gweru"]);
  assert.equal(understand("fuel saver around $2500", towns).category, "cars");
});

test("brands, singular words and typos go straight to the right category", () => {
  for (const [q, cat] of [
    ["I'm looking for a Nike shoe", "fashion"],
    ["looking for niker shoes", "fashion"],
    ["Nikee sneaker size 8", "fashion"],
    ["adiddas tracksuit", "fashion"],
    ["samsang phone", "phones"],
    ["hp laptop", "phones"],
    ["fridg under $200", "appliances"],
    ["Defy stove", "appliances"],
    ["LG dvd player", "appliances"],
    ["toyota vits", "cars"],
    ["sofaa for my lounge", "furniture"],
  ] as const) assert.equal(guessCategory(q), cat, q);
  assert.equal(guessCategory("I would like a sofa"), "furniture", "'like' is never read as 'nike'");
  assert.equal(guessCategory("good deal on a fridge"), "appliances", "'deal' is never read as 'dell'");
  assert.equal(guessCategory("water pump"), undefined, "'pump' is never read as 'puma'");
  assert.equal(guessCategory("something nice for my mom"), undefined, "still asks when there's nothing to go on");
});

test("mining & equipment: mining words find it; 'mine' as a word doesn't; mercury, cyanide and explosives are blocked", () => {
  for (const t of ["Looking for prices of Silver Mercury for our small gold mining", "sodium cyanide 50kg", "dynamite and detonators", "explosive for blasting"])
    assert.ok(bannedWord(t), t);
  assert.equal(bannedWord("sand blasting for my gate"), null);
  assert.equal(bannedWord("jackhammer with drill steels"), null);
  for (const t of ["Looking for a stamp mill in Gwanda", "jackhammer with drill steels", "gold detector for sale", "ball mill 2 tonne", "mining helmet and cap lamp"])
    assert.equal(guessCategory(t), "mining", t);
  assert.equal(guessCategory("that phone is mine"), "phones");
  assert.equal(guessCategory("Need a borehole drilled"), "borehole");
  assert.equal(guessCategory("Defy fridge 250l"), "appliances");
});

test("admin-added words: count like built-in ones; a word two service categories share sends the post to both", () => {
  try {
    assert.equal(guessCategory("zesa keeps tripping at home"), undefined);
    setExtraWords({ electrical: ["zesa"] });
    assert.equal(guessCategory("zesa keeps tripping at home"), "electrical");
    setExtraWords({ electrical: ["geyser"], plumbing: ["geyser"] });
    assert.deepEqual(topCategories("fix my geyser").sort(), ["electrical", "plumbing"]);
    const main = guessCategory("fix my geyser")!;
    assert.ok(main === "electrical" || main === "plumbing", "no category question when two services share the word");
    assert.deepEqual(alsoCategories("fix my geyser", main), [main === "electrical" ? "plumbing" : "electrical"]);
    const need: NeedLike = { owner: "a", category: "plumbing", also: ["electrical"], kind: "service", city: "byo", anywhere: false, text: "fix my geyser", budgetCents: null };
    const sparky = { owner: "b", category: "electrical", kind: "service", city: "byo", active: true, sold: false, title: "Sipho · Electrical", text: "Wiring and solar" } as ListingLike;
    assert.ok(eligible(need, sparky), "the electrician gets the shared-word job");
    assert.ok(!eligible({ ...need, also: [] }, sparky), "without the shared word, he doesn't");
    setExtraWords({ electrical: ["solar geyser"], appliances: ["solar geyser"] });
    assert.equal(guessCategory("solar geyser please"), undefined, "an item and a service tie: still asks");
  } finally {
    setExtraWords({});
  }
});

test("AI answers are only trusted when they fit (known intent, real category, short item)", async () => {
  const { cleanRead } = await import("../src/aisort");
  const keys = ["appliances", "mechanic"];
  assert.deepEqual(cleanRead({ intent: "find", category: "appliances", item: "second-hand fridge", budget_usd: 150, town: "byo", when: "week", reply: "hi" }, keys, ["byo"], true), { intent: "find", category: "appliances", item: "second-hand fridge", budgetCents: 15_000, city: "byo", when: "week", reply: null, about: null, shop: false, condition: null }, "find never carries a reply");
  assert.equal(cleanRead({ intent: "offer", category: "appliances", about: "Fridge repairs and regassing in Bulawayo." }, keys)?.about, "Fridge repairs and regassing in Bulawayo.", "offers carry a suggested profile line");
  assert.equal(cleanRead({ intent: "find", about: "Fridge repairs and regassing in Bulawayo." }, keys)?.about, null, "only offers carry one");
  assert.equal(cleanRead({ intent: "offer", about: "Call me on 0771234567 for repairs" }, keys)?.about, null, "never a phone number in it");
  const q = cleanRead({ intent: "question", category: "none", item: "", budget_usd: 0, town: "mars", when: "flexible", reply: "Searching is free." }, keys, ["byo"], true)!;
  assert.equal(q.reply, "Searching is free.");
  assert.equal(q.city, null, "unknown town dropped");
  assert.equal(q.budgetCents, null);
  assert.equal(cleanRead({ intent: "question", reply: "Call 077 123 4567" }, keys, [], true)?.reply, null, "a reply with a phone number is dropped");
  assert.equal(cleanRead({ intent: "question", reply: "See www.example.com" }, keys, [], true)?.reply, null, "a reply with a link is dropped");
  assert.equal(cleanRead({ intent: "question", reply: "Searching is free." }, keys, [], false)?.reply, null, "no reply once the person's daily AI replies are used up");
  assert.equal(cleanRead({ intent: "buy-now", category: "appliances", item: "x" }, keys), null, "unknown intent");
  assert.equal(cleanRead({ intent: "find", category: "rockets", item: "x" }, keys)?.category, null, "unknown category dropped");
  assert.equal(cleanRead({ intent: "find", category: "appliances", item: "y".repeat(80) }, keys)?.item, null, "long item dropped");
  assert.equal(cleanRead({ intent: "find", category: null, item: "<b>fridge</b>!!" }, keys)?.item, "b fridge /b", "odd characters stripped");
  assert.equal(cleanRead({ intent: "find", category: null, item: "call 077 123 4567" }, keys)?.item, null, "a phone number is never passed on");
});

test("catering & hire: hiring for an event goes to Events, catering & hire; buying for home goes to Furniture", () => {
  for (const t of ["plates for hire", "hire plates and chairs for a wedding", "tent hire this Saturday", "catering services for 80 guests"]) assert.equal(guessCategory(t), "events", t);
  for (const t of ["I'm looking for plates", "dinner set for my kitchen", "pots and cups"]) assert.equal(guessCategory(t), "furniture", t);
});

test("'ukugebha umgodi' goes to borehole drillers (Zolile, 3 Dec)", () => {
  for (const t of ["ukugebha umgodi", "ngifuna ukugebha umgodi eGwanda", "sidinga umuntu wokugebha umgodi wamanzi"]) assert.equal(guessCategory(t), "borehole", t);
});

test("'fuel saver' is a small car in Zimbabwe: Cars & bakkies", () => {
  for (const t of ["looking for a fuel saver", "fuelsaver under $4000", "ndirikutsvaga fuel saver", "toyota vitz", "mazda demio 2012"]) assert.equal(guessCategory(t), "cars", t);
});

// ---------------------------------------------------------------- sign-up shortcuts

test("WhatsApp names are tidied, and unusable ones are dropped", () => {
  assert.equal(tidyWaName("~ Rudo M. 🇿🇼"), "Rudo");
  assert.equal(tidyWaName("Tendai Moyo Ncube"), "Tendai Moyo");
  assert.equal(tidyWaName("🔥🔥"), null);
  assert.equal(tidyWaName("."), null);
  assert.equal(tidyWaName("Scoutly"), null);
  assert.equal(tidyWaName(undefined), null);
});

test("a clearly new request is told apart from an answer", () => {
  for (const t of ["I'm looking for a fridge", "who sells Hilux brake pads", "selling my Defy fridge $120", "lookin 4 a bed in byo", "ndiri kutsvaga firiji yakashandiswa", "Samsung TV for sale"])
    assert.ok(isFreshRequest(t), t);
  for (const t of ["$200", "yes please", "next week", "Bulawayo", "around 150 dollars"])
    assert.ok(!isFreshRequest(t), t);
});

test("an iPhone search never matches a laptop (only the actual thing)", () => {
  const laptop = listing({ id: "O-545", category: "phones", kind: "item", title: "used laptop", text: "Selling my old laptop works well, $150", priceCents: 15000 });
  const iphone = listing({ id: "O-600", category: "phones", kind: "item", title: "iPhone 12 128GB", text: "Clean, no cracks", priceCents: 30000 });
  const want: NeedLike = { owner: "buyer", category: "phones", city: "byo", anywhere: false, text: "I'm looking for an iPhone", budgetCents: null, kind: "item" };
  assert.ok(differentThing(want.text, laptop));
  assert.ok(!eligible(want, laptop));
  assert.ok(eligible(want, iphone));
  assert.deepEqual(rankItems(want, [laptop, iphone], 9).map((l) => l.id), ["O-600"]);
  // A general request still sees every phone; one that names no kind of product isn't blocked by this rule.
  assert.ok(!differentThing("looking for a phone", iphone));
  assert.ok(!differentThing("something cheap please", laptop));
  assert.ok(differentThing("phone charger", iphone) === false); // both mention a phone, so the rule allows it and the AI check decides
  assert.ok(differentThing("looking for a fridge", listing({ id: "O-1", title: "Gas stove 4 plate", text: "" })));
});

test("a spares request never matches a whole car or an unrelated 'front' door", () => {
  const want: NeedLike = { owner: "buyer", category: "carparts", city: "byo", anywhere: false, text: "Nissan NP200 1.6 K7M throttle body and front wheel bearings", budgetCents: null, kind: "item" };
  const truck = listing({ id: "O-502", category: "cars", kind: "item", title: "Nissan NP300 single cab", text: "Clean Nissan bakkie" });
  const door = listing({ id: "O-505", category: "building", kind: "item", title: "Steel door, charcoal", text: "Front door with frame" });
  const part = listing({ id: "O-700", category: "carparts", kind: "item", title: "NP200 throttle body", text: "K7M engine, tested" });
  assert.ok(!eligible(want, truck));
  assert.ok(!eligible(want, door));
  assert.ok(eligible(want, part));
});

test("accountants have their own category (Ruth, 6 Dec)", () => {
  for (const t of ["I need an accountant", "bookkeeping services", "help with ZIMRA tax returns", "payroll for 10 staff", "I offer accounting services"]) assert.equal(guessCategory(t), "accounting", t);
});
