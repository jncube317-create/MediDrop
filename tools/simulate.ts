// Runs a full Scoutly demo through the real server with a fake WhatsApp API.
// No Meta account needed. Run: npm run simulate
// It prints what each phone would see.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import ExcelJS from "exceljs";

const CUSTOMER = "263771234567";
const PROVIDER = "263782222222";
const ADMIN = "263773333333";
const BUYER2 = "263784444444";
const SHOP1 = "263785555555";
const SHOP2 = "263786666666";
let sheetBytes = Buffer.alloc(0); // a shop's Excel price list, built in main()
const GRAPH_PORT = 4999;
const BOT_PORT = 4998;

interface Sent {
  id?: string; // the WhatsApp message ID the fake API gave it
  to: string;
  type: string;
  body: string;
  options: string[]; // button / row / card ids
}

const outbox: Sent[] = [];
let wamidSeq = 0;
const NAMES: Record<string, string> = { [CUSTOMER]: "CUSTOMER", [PROVIDER]: "PROVIDER", [ADMIN]: "ADMIN", [BUYER2]: "BUYER2", [SHOP1]: "SHOP1", [SHOP2]: "SHOP2" };

// ---- fake Meta Graph API: records every message the bot sends
// ---- fake Anthropic API (Claude Haiku): scripted answers for the AI checks
let aiCalls = 0;
let aiLastModel = "";
let aiLastSystem = "";
function fakeAi(raw: string, res: import("node:http").ServerResponse): void {
  aiCalls += 1;
  const p = JSON.parse(raw) as { model: string; system: string; messages: { content: string }[] };
  aiLastModel = p.model;
  aiLastSystem = p.system;
  const t = String(p.messages[0]?.content ?? "").toLowerCase();
  // Match check (pick_matches): like Haiku, drop listings that aren't the specific thing asked for.
  if ((p as { tools?: { name: string }[] }).tools?.[0]?.name === "pick_matches") {
    const asked = t.match(/^looking for: (.*)$/m)?.[1] ?? "";
    const rows = [...t.matchAll(/^([a-z]-\d+): (.*)$/gm)];
    const specific = ["iphone", "bed", "throttle"].filter((w) => new RegExp(`\\b${w}\\b`).test(asked));
    const ids = rows.filter((r) => specific.every((w) => new RegExp(`\\b${w}`).test(r[2] ?? ""))).map((r) => (r[1] ?? "").toUpperCase());
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ content: [{ type: "tool_use", name: "pick_matches", input: { ids } }] }));
    return;
  }
  const answer = (intent: string, category: string | null, item: string | null, more: Record<string, unknown> = {}) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ content: [{ type: "tool_use", name: "sort_message", input: { intent, category: category ?? "none", item: item ?? "", budget_usd: 0, town: "none", when: "flexible", reply: "", about: "", shop: false, ...more } }] }));
  };
  if (t.includes("listing for sale") && t.includes("defy fridge")) return answer("find", "appliances", "fridge");
  if (t.includes("listing for sale") && t.includes("wholesale")) return answer("find", "groceries", "groceries", { shop: true });
  if (t.includes("used laptop works well")) return answer("offer", "phones", "Used laptop", { budget_usd: 150, condition: "used" });
  if (t.includes("iphone 12 phone 128gb")) return answer("offer", "phones", "iPhone 12 128GB", { budget_usd: 300, condition: "good" });
  if (t.includes("looking for an iphone")) return answer("find", "phones", "iPhone");
  if (t.includes("k7m throttle body")) return answer("find", "carparts", "throttle body and wheel bearings");
  if (t.includes("dining table with 6 chairs, good condition")) return answer("offer", "furniture", "Dining table with 6 chairs", { budget_usd: 120, condition: "good" });
  if (t.includes("2-seater couch, $80")) return answer("offer", "furniture", "2-seater couch", { budget_usd: 80, condition: "good" });
  if (t.includes("i offer hi i need accounting services") || t.includes("i offer accounting services")) return answer("offer", "accounting", "accounting services", { about: "Bookkeeping, tax returns and payroll for small businesses." });
  if (t.includes("i offer accounting services")) return answer("offer", "accounting", "accounting services", { about: "Bookkeeping, tax returns and payroll for small businesses." });
  if (t.includes("ngiphekela")) return answer("offer", "events", "catering", { about: "Catering for weddings and parties in Bulawayo." });
  if (t.includes("geyser is leaking")) return answer("find", "plumbing", "geyser repair");
  if (t.includes("mbheda")) return answer("find", "furniture", "double bed", { budget_usd: 150, when: "week" });
  if (t.includes("foni")) return answer("find", "phones", "Samsung phone", { budget_usd: 120 });
  if (t.includes("zvinodhura")) return answer("question", null, null, { reply: "Kutsvaga uye kuisa zvinhu ndekwemahara. Unongoshandisa 1 credit kana mese mabvumirana kuchinjana nhamba." });
  if (t.includes("leak a number")) return answer("question", null, null, { reply: "Call us on 0771234567 for help." });
  if (t.includes("ngicela usizo")) return answer("unclear", null, null, { reply: "Yebo! Ngingakusiza ngani? Ngitshela okufunayo." });
  if (t.includes("slow")) return void setTimeout(() => answer("find", "appliances", "fridge"), 5000);
  if (t.includes("firiji")) return answer("find", "appliances", "second-hand fridge");
  if (t.includes("ndinogadzira")) return answer("offer", "mechanic", "car repairs");
  if (t.includes("makadii")) return answer("greeting", null, null);
  if (t.includes("zvinhu")) return answer("vague", null, null);
  if (t.includes("broken ai")) return answer("find", "not-a-category", "x".repeat(200));
  return answer("unclear", null, null);
}

const graph = createServer((req, res) => {
  if (req.method === "POST" && req.url?.startsWith("/v1/messages")) {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => fakeAi(raw, res));
    return;
  }
  // Photos people send: media lookup, then the download itself.
  if (req.method === "GET" && req.url?.startsWith("/dl/sheet")) {
    res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    res.end(sheetBytes);
    return;
  }
  if (req.method === "GET" && /\/sheet/.test(req.url ?? "") && !req.url?.startsWith("/dl/")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ url: `http://localhost:${GRAPH_PORT}/dl/sheet`, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    return;
  }
  if (req.method === "GET" && req.url?.startsWith("/dl/")) {
    res.writeHead(200, { "Content-Type": "image/jpeg" });
    res.end(Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    return;
  }
  if (req.method === "GET") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ url: `http://localhost:${GRAPH_PORT}/dl/photo`, mime_type: "image/jpeg" }));
    return;
  }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    try {
      const p = JSON.parse(raw) as Record<string, any>;
      const i = p.interactive;
      const options: string[] = [];
      let body = "";
      if (p.type === "text") body = p.text.body;
      if (p.type === "template") {
        body = `[template ${p.template.name}] ${p.template.components?.[0]?.parameters?.[0]?.text ?? ""}`;
        options.push(...(p.template.components ?? []).filter((c: any) => c.type === "button").map((c: any) => `${c.parameters[0].payload} "Show me"`));
      }
      if (p.type === "image") body = `[image] ${p.image.link} · ${p.image.caption}`;
      if (i?.type === "button") {
        body = `${i.header?.image ? `[photo ${String(i.header.image.link).split("/").pop()}] ` : ""}${i.body.text}${i.footer ? `\n— ${i.footer.text}` : ""}`;
        options.push(...i.action.buttons.map((b: any) => `${b.reply.id} "${b.reply.title}"`));
      }
      if (i?.type === "list") {
        body = `${i.body.text}  [list: ${i.action.button}]`;
        for (const s of i.action.sections) options.push(...s.rows.map((r: any) => `${r.id} "${r.title}"${r.description ? ` – ${r.description}` : ""}`));
      }
      if (i?.type === "carousel" && process.env.SIM_REFUSE_CAROUSEL === "1") {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end('{"error":{"message":"(#131009) Parameter value is not valid"}}');
        return;
      }
      if (i?.type === "carousel") {
        if (i.action.cards.some((c: any) => c.type !== "cta_url")) throw new Error("card type missing");
        body = `${i.body.text}  [carousel]`;
        for (const c of i.action.cards) options.push(`${c.action.buttons[0].quick_reply.id} · ${c.body.text.replace(/\n/g, " · ")} · ${c.header.image.link.split("/").pop()}`);
      }
      const id = `wamid.sim${++wamidSeq}`;
      outbox.push({ id, to: p.to, type: i?.type ?? p.type, body, options });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ messages: [{ id }] }));
      return;
    } catch {
      /* ignore */
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ messages: [{ id: "wamid.sim" }] }));
  });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let msgId = 0;
let printed = 0;

async function send(from: string, what: { text?: string; reply?: string; image?: string; caption?: string; doc?: string; waName?: string }, wait = 400): Promise<Sent[]> {
  const who = NAMES[from] ?? from;
  console.log(`\n▶ ${who} ${what.text !== undefined ? `types "${what.text}"` : what.image ? `sends a photo${what.caption ? ` captioned "${what.caption}"` : ""}` : what.doc ? `sends the file ${what.doc}` : `taps ${what.reply}`}`);
  const message = what.text !== undefined
    ? { from, id: `sim${++msgId}`, type: "text", text: { body: what.text } }
    : what.doc
      ? { from, id: `sim${++msgId}`, type: "document", document: { id: "sheet1", filename: what.doc, mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" } }
    : what.image
      ? { from, id: `sim${++msgId}`, type: "image", image: { id: what.image, caption: what.caption } }
      : { from, id: `sim${++msgId}`, type: "interactive", interactive: { button_reply: { id: what.reply, title: "" } } };
  await fetch(`http://localhost:${BOT_PORT}/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entry: [{ changes: [{ value: { ...(what.waName ? { contacts: [{ wa_id: from, profile: { name: what.waName } }] } : {}), messages: [message] } }] }] }),
  });
  await sleep(wait);
  return flush();
}

function flush(): Sent[] {
  const fresh = outbox.slice(printed);
  printed = outbox.length;
  for (const m of fresh) {
    const who = `  📱 ${(NAMES[m.to] ?? m.to).toLowerCase()} sees`;
    console.log(`${who} (${m.type}):\n${m.body.split("\n").map((l) => `      ${l}`).join("\n")}`);
    for (const o of m.options) console.log(`      • ${o}`);
  }
  return fresh;
}

function check(ok: boolean, what: string): void {
  console.log(ok ? `  ✔ ${what}` : `  ✘ FAILED: ${what}`);
  if (!ok) process.exitCode = 1;
}

const has = (msgs: Sent[], to: string, re: RegExp) => msgs.some((m) => m.to === to && (re.test(m.body) || m.options.some((o) => re.test(o))));


/** Finds the first option id matching a pattern in messages to one phone, e.g. int:O-503:N-1001. */
function option(msgs: Sent[], to: string, re: RegExp): string {
  for (const m of msgs) {
    if (m.to !== to) continue;
    for (const o of m.options) {
      const hit = re.exec(o);
      if (hit) return hit[0];
    }
  }
  return "";
}

async function onboard(phone: string, name: string, role: "buy" | "sell" = "buy"): Promise<Sent[]> {
  let r = await send(phone, { text: "hi" });
  check(has(r, phone, /consent:yes/) && has(r, phone, /no illegal goods/) && has(r, phone, /aren't responsible/), `${name}: consent shows the rules and no-liability clause`);
  await send(phone, { reply: "consent:yes" });
  r = await send(phone, { text: name });
  check(has(r, phone, /city:byo/) && has(r, phone, /city:gwanda "Gwanda"/) && has(r, phone, /citypage:1 "➕ More towns"/), `${name}: asks for their town (page 1 + More towns)`);
  r = await send(phone, { reply: "city:byo" });
  check(has(r, phone, /You have 3 free credits/), `${name}: 3 free credits on sign-up`);
  check(has(r, phone, /role:buy/) && has(r, phone, /role:sell/) && has(r, phone, /role:shop "🏪 I own a shop"/), `${name}: asked: buying, selling or own a shop`);
  r = await send(phone, { reply: role === "buy" ? "role:buy" : "role:sell" });
  if (role !== "buy") {
    check(has(r, phone, /What are you selling or offering\?\* Type it in one message/) && has(r, phone, /qlsteps "Step by step"/), `${name}: 'I'm selling' offers the one-message listing (or step by step)`);
    r = await send(phone, { reply: "qlsteps" }); // the step-by-step path still works (and keeps the profile-first checks below)
  }
  if (role === "buy") {
    check(has(r, phone, /What are you looking for\? Say it all in \*one message\*/) && !has(r, phone, /Step 1 of 3/), `${name}: buyers go straight to a one-message search (no profile needed)`);
    return send(phone, { text: "MENU" });
  }
  check(has(r, phone, /Before you list, let's set up your profile/) && has(r, phone, /Step 1 of 3/) && has(r, phone, /prof:usename/), `${name}: sellers start a profile`);
  r = await send(phone, { reply: "prof:usename" });
  check(has(r, phone, /Step 2 of 3/), `${name}: profile asks about them`);
  r = await send(phone, { text: "short" });
  check(has(r, phone, /at least one full sentence/), `${name}: too-short description is refused`);
  r = await send(phone, { text: "Appliances and painting. Bulawayo, 5 years' experience, fair prices." });
  check(has(r, phone, /Step 3 of 3[\s\S]*profile photo/), `${name}: profile asks for a photo`);
  r = await send(phone, { text: "no photo" });
  check(has(r, phone, /Send a \*photo\*[\s\S]*or skip it for now/) && has(r, phone, /prof:skipphoto "Skip photo"/), `${name}: the photo is optional now, with a Skip button`);
  r = await send(phone, { image: "media-9" }, 700);
  check(has(r, phone, new RegExp(`\\[photo [a-f0-9-]{36}\\.jpg\\][\\s\\S]*This is what people will see[\\s\\S]*\\*${name}\\*[\\s\\S]*New member · No ratings yet`)) && has(r, phone, /prof:ok/), `${name}: profile preview shows the photo, name, rating and description`);
  r = await send(phone, { reply: "prof:ok" });
  check(has(r, phone, /profile is ready[\s\S]*first item or service/) && has(r, phone, /kind:item/), `${name}: seller's profile saved, straight into listing`);
  return r;
}

/** Posts a need from the menu, start to finish. */
/** One-message search, like a real person types it. Taps the category only if the bot asks. */
async function post(phone: string, o: { text: string; kind: "item" | "service"; cat: string; budget?: string; when: string; date?: string; where?: "city" | "any" }, wait = 400): Promise<Sent[]> {
  const extra = [
    o.budget && !o.text.includes(o.budget) ? `budget ${o.budget}` : "",
    o.when === "today" ? "today" : o.when === "week" ? "this week" : o.when === "date" && o.date ? `on ${o.date}` : "",
    o.where === "any" ? "anywhere in Zim" : "",
  ].filter(Boolean).join(", ");
  let r = await send(phone, { text: extra ? `${o.text}, ${extra}` : o.text }, wait);
  if (has(r, phone, /cat:more/)) r = await send(phone, { reply: `cat:${o.cat}` }, wait);
  return r;
}

async function main(): Promise<void> {
  {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Prices");
    ws.addRow(["Item", "Price (USD)"]);
    ws.addRow(["Olivine Cooking Oil 2 L", 3.65]);
    ws.addRow(["Gold leaf mealie-meal 10kg", 6.9]);
    ws.addRow(["Brake pads front Toyota Hilux", 24]);
    sheetBytes = Buffer.from(await wb.xlsx.writeBuffer());
  }
  await new Promise<void>((r) => graph.listen(GRAPH_PORT, r));
  const bot = spawn("node_modules/.bin/tsx", ["src/server.ts"], {
    detached: true,
    env: {
      ...process.env,
      PORT: String(BOT_PORT),
      WA_TOKEN: "sim",
      WA_PHONE_NUMBER_ID: "123",
      WA_VERIFY_TOKEN: "sim",
      WA_APP_SECRET: "",
      GRAPH_BASE_URL: `http://localhost:${GRAPH_PORT}`,
      ANTHROPIC_API_KEY: "sim",
      ANTHROPIC_BASE_URL: `http://localhost:${GRAPH_PORT}`,
      AI_MODEL: "",
      ADMIN_PHONE: ADMIN,
      PUBLIC_URL: "https://scoutly-demo.example",
      SIMULATED_PAY_SECONDS: "1",
      SAMPLE_REPLY_SECONDS: "1",
      SAMPLE_PROVIDERS: "true", // demo listings exist only in the simulator
      PAYNOW_INTEGRATION_ID: "",
      MEDIA_DIR: "/tmp/scoutly-sim-media",
      POSTHOG_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  bot.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`http://localhost:${BOT_PORT}/health`)).ok) break;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }

  try {
    // Swaps are free in production until further notice (FREE ON). Most checks below test the paid credit
    // flow, so it's switched off here and tested on its own near the end.
    await send(ADMIN, { text: "FREE OFF" });
    // ---- photos are served for the cards
    const img = await fetch(`http://localhost:${BOT_PORT}/img/np300.jpg`);
    check(img.ok && img.headers.get("content-type") === "image/jpeg", "demo photos are served at /img/…");
    check((await fetch(`http://localhost:${BOT_PORT}/img/..%2Fsrc%2Fbot.ts`)).status === 404, "only demo photos can be fetched");

    // ---- a buyer looking for a car gets swipeable cards: new and pre-loved, cheapest first, plus a sponsored card
    {
      // Towns near Bulawayo: the list pages (9 + More towns) and a typed town name works.
      const GWANDA = "263785555511";
      NAMES[GWANDA] = "GWANDA";
      await send(GWANDA, { text: "hi" });
      await send(GWANDA, { reply: "consent:yes" });
      await send(GWANDA, { text: "Nomsa" });
      let g = await send(GWANDA, { reply: "citypage:1" });
      check(has(g, GWANDA, /city:esigodini "Esigodini"/) && has(g, GWANDA, /city:beitbridge/) && has(g, GWANDA, /citypage:0 "↩️ Back to start"/), "More towns shows Beitbridge, Hwange, Lupane, Esigodini…");
      g = await send(GWANDA, { text: "I stay in Gwanda" });
      check(has(g, GWANDA, /You have 3 free credits/), "typing the town name works instead of picking from the list");
    }
    await onboard(CUSTOMER, "Sizwe");
    let r = await post(CUSTOMER, { text: "Looking for a car under $9,000", kind: "item", cat: "cars", budget: "$9,000", when: "week" });
    const carousel = r.find((m) => m.to === CUSTOMER && m.type === "carousel");
    check(Boolean(carousel), "results come as a swipeable carousel");
    check(Boolean(carousel && /BMW 7 Series 745i · \$5,500 · Pre-loved · 📍 Bulawayo · delivers anywhere · Seller: 🥉 Bronze/.test(carousel.options[0] ?? "") && /Nissan NP300 single cab · \$8,500/.test(carousel.options[1] ?? "")), "cards show photo, price and condition, cheapest first");
    check(Boolean(carousel && /bmw745\.jpg/.test(carousel.options[0] ?? "")), "the BMW card uses its real photo");
    check(Boolean(carousel && /^adtap:AD-\d+ · Sponsored · Kudu Car Cover/.test(carousel.options.at(-1) ?? "")), "the last card is a labelled sponsored ad (complementary: insurance for cars)");
    check(has(r, CUSTOMER, /Swapping numbers uses 1 credit \(you have 3\)/) && has(r, CUSTOMER, /alert:on:N-1001/), "explains the swap cost (1 credit for everything) and offers alerts");
    const npCard = option(r, CUSTOMER, /^int:O-\d+:N-1001(?= · Nissan)/);

    // ---- tapping a sponsored card shares the advertiser's contact
    r = await send(CUSTOMER, { reply: option(r, CUSTOMER, /^adtap:AD-\d+/) });
    check(has(r, CUSTOMER, /Kudu Car Cover[\s\S]*wa\.me\/263000000021[\s\S]*only connects you/), "sponsored tap gives the advertiser's contact");

    // ---- interest in the bakkie: credits held, sample seller accepts, numbers swapped, "found it?" closes the post
    r = await send(CUSTOMER, { reply: npCard });
    check(has(r, CUSTOMER, /asked Busi M\.[\s\S]*1 credit on hold/), "buyer's credit is held while the seller decides");
    await sleep(1300);
    r = flush();
    check(has(r, CUSTOMER, /connected with Busi M\.\*[\s\S]*Nissan NP300 single cab · \$8,500[\s\S]*Wanted: This week[\s\S]*1 credit used\. Balance: 2 credits/), "seller accepts: numbers swapped, credits spent, key facts shown");
    {
      const msg = r.find((m) => m.to === CUSTOMER && /Tap to chat/.test(m.body ?? ""))?.body ?? "";
      check(/Tap to chat: https:\/\/wa\.me\/263000000012\?text=Hi%20from%20Scoutly\n/.test(msg), "chat link is a short wa.me link saying 'Hi from Scoutly'");
      check(!/scoutly-demo\.example|railway/.test(msg), "no server address in the chat link");
      check((await fetch(`http://localhost:${BOT_PORT}/c/AAAAAAAAAA`, { redirect: "manual" })).status === 404, "made-up short links go nowhere");
    }
    check(has(r, CUSTOMER, /found:yes:N-1001/), "asks whether they found what they needed");
    r = await send(CUSTOMER, { reply: "found:yes:N-1001" });
    check(has(r, CUSTOMER, /closed N-1001, so nobody else gets it/), "found it: post closed");

    // ---- a seller lists a fridge with a photo; a buyer with alerts on gets it straight away
    await onboard(BUYER2, "Rudo");
    r = await send(BUYER2, { text: "check https://cheapcars.example.com" });
    check(has(r, BUYER2, /doesn't accept links/), "links are refused");
    r = await send(BUYER2, { text: '{"type":"text","body":"hi"}' });
    check(has(r, BUYER2, /only read normal text/), "JSON input is refused");
    r = await send(BUYER2, { text: "call me on 0771234567" });
    check(has(r, BUYER2, /don't type phone numbers/), "phone numbers in messages are refused");
    r = await send(BUYER2, { text: "Panado and cough syrup for my child" });
    check(has(r, BUYER2, /licensed pharmacies[\s\S]*prescription/), "searching for medicine is allowed and goes to licensed pharmacies");
    check(has(r, ADMIN, /Nobody found yet[\s\S]*looking%20for%20medicine%20on%20Scoutly/) && !has(r, ADMIN, /text=[^\s]*Panado/), "a medicine request's forward link never names the medicine");
    await send(BUYER2, { text: "MENU" });
    r = await send(BUYER2, { reply: "menu:sell" });
    r = await send(BUYER2, { reply: "qlsteps" });
    check(has(r, BUYER2, /Before you list, let's set up your profile/) && has(r, BUYER2, /Step 1 of 3/), "a buyer with no profile is asked for one before selling");
    await send(BUYER2, { reply: "prof:usename" });
    await send(BUYER2, { text: "Nurse in Bulawayo, selling a few things at home." });
    await send(BUYER2, { image: "media-12" }, 700);
    r = await send(BUYER2, { reply: "prof:ok" });
    check(has(r, BUYER2, /profile is ready[\s\S]*first item or service/), "once the profile is done, the buyer goes straight into selling");
    await send(BUYER2, { reply: "kind:item" });
    r = await send(BUYER2, { reply: "cat:pharmacy" });
    check(has(r, BUYER2, /Only \*licensed pharmacies\* can list medicines/), "a non-pharmacy can't open the medicines category to sell");
    r = await send(BUYER2, { text: "PHARMACY" });
    check(has(r, BUYER2, /Apply as a licensed pharmacy/), "PHARMACY starts an application");
    r = await send(BUYER2, { text: "Rudo Pharmacy, 12 Fife Street Bulawayo, MCAZ licence P1234, pharmacist R. Moyo" });
    check(has(r, BUYER2, /check your licence/) && has(r, ADMIN, /Pharmacy application/) && has(r, ADMIN, /pharm:ok:/), "application goes to admin with Approve/Reject");
    r = await send(ADMIN, { reply: option(r, ADMIN, /^pharm:ok:\d+/) });
    check(has(r, BUYER2, /approved as a \*licensed pharmacy\*/), "admin approves the pharmacy");
    await send(BUYER2, { text: "MENU" });
    r = await post(BUYER2, { text: "fridge", kind: "item", cat: "appliances", budget: "$350", when: "flexible" });
    check(has(r, BUYER2, /\[photo fridge\.jpg\][\s\S]*Defy combi fridge[\s\S]*\$520 · New/), "one match comes as a single picture card (new Defy fridge)");
    r = await send(BUYER2, { reply: "alert:on:N-1003" });
    check(has(r, BUYER2, /We'll message you when a new match/), "alerts are opt-in");

    await onboard(PROVIDER, "Joe", "sell");
    await send(PROVIDER, { reply: "menu:sell" });
    await send(PROVIDER, { reply: "qlsteps" });
    r = await send(PROVIDER, { reply: "kind:item" });
    check(has(r, PROVIDER, /cat:appliances/), "seller picks an item category");
    await send(PROVIDER, { reply: "cat:appliances" });
    await send(PROVIDER, { text: "Hisense fridge 200L" });
    await send(PROVIDER, { text: "Works perfectly, 2 years old, moving house." });
    r = await send(PROVIDER, { reply: "cond:good" });
    check(has(r, PROVIDER, /price in US dollars/), "asks the price");
    r = await send(PROVIDER, { text: "abc" });
    check(has(r, PROVIDER, /Type the price in US dollars/), "rejects a price that isn't a number");
    r = await send(PROVIDER, { text: "$300" });
    check(has(r, PROVIDER, /Send up to 3 photos[\s\S]*shown first in Scoutly Marketplace/), "asks for photos and says photos come first in the marketplace");
    r = await send(PROVIDER, { image: "media-1" }, 700);
    check(has(r, PROVIDER, /Photo 1 saved/), "photo downloaded and saved");
    await send(PROVIDER, { reply: "photos:done" });
    r = await send(PROVIDER, { reply: "cover:city" });
    check(has(r, PROVIDER, /\[photo [a-f0-9-]{36}\.jpg\][\s\S]*Check your listing[\s\S]*Pre-loved · good[\s\S]*\$300\n[\s\S]*Listing score: 80%/), "summary shows the seller's photo and a listing score");
    r = await send(PROVIDER, { reply: "list:post" });
    check(has(r, PROVIDER, /You're listed[\s\S]*live in \*Scoutly Marketplace\*/), "listed, and told it's live in Scoutly Marketplace");
    const alertCard = option(r, BUYER2, /^int:O-\d+:N-1003/);
    check(has(r, BUYER2, /New match\* for your post "fridge[\s\S]*Hisense fridge 200L[\s\S]*\$300 · Pre-loved/) && Boolean(alertCard), "buyer with alerts gets the new fridge instantly");

    // ---- buyer interested → real seller accepts → swap
    r = await send(BUYER2, { reply: alertCard });
    const sellYes = option(r, PROVIDER, /^sell:yes:L\d+/);
    check(has(r, PROVIDER, /Rudo is interested\* in your Hisense fridge 200L \(\$300\)[\s\S]*Their budget: \$350/) && Boolean(sellYes), "seller sees the buyer's budget before accepting");
    r = await send(PROVIDER, { reply: sellYes });
    check(has(r, BUYER2, /connected with Joe[\s\S]*\+263 78 222 2222/) && has(r, PROVIDER, /New customer: Rudo[\s\S]*\+263 78 444 4444[\s\S]*Balance: 2 credits/), "both get each other's number; each used 1 credit");

    // ---- mark as sold
    await send(PROVIDER, { reply: "menu:posts" });
    r = await send(PROVIDER, { reply: "post:list:O-516" });
    check(has(r, PROVIDER, /sold:O-516/), "seller can mark the item as sold");
    r = await send(PROVIDER, { reply: "sold:O-516" });
    check(has(r, PROVIDER, /Marked as sold/), "item marked as sold");

    // ---- Joe also offers painting; a buyer posts a dated painting job and compares quotes
    await send(PROVIDER, { reply: "menu:sell" });
    await send(PROVIDER, { reply: "qlsteps" });
    await send(PROVIDER, { reply: "kind:service" });
    await send(PROVIDER, { reply: "cat:painting" });
    await send(PROVIDER, { text: "Painter. Interior and exterior, Dulux, fix and supply." });
    await send(PROVIDER, { text: "From $55 a room" });
    await send(PROVIDER, { reply: "photos:skip" });
    await send(PROVIDER, { reply: "cover:city" });
    await send(PROVIDER, { reply: "list:post" });

    r = await post(BUYER2, { text: "Painter for 6 rooms 200m2 Dulux fix and supply", kind: "service", cat: "painting", when: "date", date: "Sat 20 Dec, 9am" });
    check(has(r, BUYER2, /sent it to 2 providers \(builders and painters\)/), "service post goes to 2 painters");
    check(has(r, BUYER2, /Sponsored\*[\s\S]*Ace Paint Centre/), "complementary sponsored card: a paint shop for a painting job");
    const joeLead = option(r, PROVIDER, /^lead:yes:L\d+/);
    check(has(r, PROVIDER, /New job · Building & painting[\s\S]*Sat 20 Dec, 9am/) && Boolean(joeLead), "painter gets the job with the date");
    await sleep(1300);
    r = flush();
    check(has(r, BUYER2, /Sipho Painters\* sent a quote[\s\S]*\$850, paint included, 4 days/), "sample painter quotes $850");

    // ---- "Something else" is a catch-all: an unrelated job must never reach a provider listed there
    await send(PROVIDER, { reply: "menu:sell" });
    await send(PROVIDER, { reply: "qlsteps" });
    r = await send(PROVIDER, { reply: "kind:service" });
    check(has(r, PROVIDER, /catpage:1 "➕ More"/) && !has(r, PROVIDER, /cat:borehole/), "11 services: the list shows 9 plus More");
    r = await send(PROVIDER, { reply: "catpage:1" });
    check(has(r, PROVIDER, /cat:borehole "Borehole & water"/) && has(r, PROVIDER, /catpage:0 "↩️ Back to start"/), "page 2 has Borehole & water");
    await send(PROVIDER, { reply: "cat:borehole" });
    r = await send(PROVIDER, { text: "All Borehole Services Survey Drilling Flushing Borehole solar installation" });
    check(has(r, PROVIDER, /price per town in \*one message\*[\s\S]*Bulawayo 1200-1800, Gwanda 1500-2200/), "the price question offers town prices in one message");
    await send(PROVIDER, { text: "Bulawayo 1200-1800, Gwanda 1500-2200" });
    await send(PROVIDER, { reply: "photos:skip" });
    r = await send(PROVIDER, { reply: "cover:city" });
    check(has(r, PROVIDER, /💵 Bulawayo \$1,200–1,800 · Gwanda \$1,500–2,200/), "the check screen shows each town's price");
    r = await send(PROVIDER, { reply: "list:post" });
    check(has(r, PROVIDER, /You're listed[\s\S]*💵 Bulawayo \$1,200–1,800 · Gwanda \$1,500–2,200[\s\S]*type \*PRICES\*/), "the listed message confirms town prices with no extra message");
    check(!has(r, PROVIDER, /garden boy|tshirt/i), "a new borehole listing gets no unrelated waiting jobs");
    r = await post(BUYER2, { text: "Looking for a garden boy", kind: "service", cat: "other", when: "week" });
    check(!has(r, PROVIDER, /New job[\s\S]*garden boy/), "a garden-boy job never reaches the borehole driller");
    await sleep(1300);
    r = flush();
    check(!has(r, BUYER2, /Hillside Event Garden\* sent a quote for "Looking for a garden boy"/), "nor an event venue that only shares the word 'garden'");
    r = await post(BUYER2, { text: "Need a borehole drilled at my plot", kind: "service", cat: "borehole", when: "week" });
    check(has(r, PROVIDER, /New job · Borehole & water[\s\S]*borehole drilled/), "a borehole job reaches the driller");
    r = await post(BUYER2, { text: "Ndoda kuchera chibhorani kumusha", kind: "service", cat: "borehole", when: "week" });
    check(has(r, PROVIDER, /New job · Borehole & water[\s\S]*chibhorani/) && !has(r, BUYER2, /Which category/), "a Shona borehole search reaches the driller with no category question");
    const boreLead = option(r, PROVIDER, /^lead:yes:L\d+/);
    await send(PROVIDER, { reply: boreLead });
    r = await send(PROVIDER, { text: "$1,500 all in, 2 days" });
    check(has(r, BUYER2, /sent a quote[\s\S]*Borehole & water · In Bulawayo: \$1,200–1,800/), "the customer sees the price for their own town");
    r = await send(PROVIDER, { text: "PRICES Bulawayo 1300-1900, Gwanda 1600-2300, Plumtree 1700" });
    check(has(r, PROVIDER, /Prices saved: Bulawayo \$1,300–1,900 · Gwanda \$1,600–2,300 · Plumtree \$1,700/), "PRICES plus a line updates town prices in one message");
    r = await send(PROVIDER, { text: "PRICES" });
    check(has(r, PROVIDER, /Type your prices per town[\s\S]*Now: Bulawayo \$1,300–1,900/), "PRICES alone shows the current prices and asks for new ones");
    r = await send(PROVIDER, { text: "cheap please" });
    check(has(r, PROVIDER, /couldn't find a town with a price/), "a line with no town is refused kindly");
    r = await send(ADMIN, { text: "PRICES 0782222222 Bulawayo Borehole survey $100 -$140 40m drilling $800 Extra metres $23\\m Gwanda Borehole survey $150-$180 40m drilling $850" });
    check(has(r, ADMIN, /Saved for [\s\S]*📍 \*Bulawayo:\* Borehole survey \$100–140 · 40m drilling \$800 · Extra metres \$23\/m[\s\S]*📍 \*Gwanda:\* Borehole survey \$150–180 · 40m drilling \$850/) && has(r, PROVIDER, /Your prices are on Scoutly now/), "admin PRICES saves a provider's full price list per town, and tells them");
    r = await send(ADMIN, { text: "PRICES 0782222222" });
    check(has(r, ADMIN, /Use: PRICES 0771234567/), "admin PRICES with no prices explains how");
    await send(ADMIN, { text: "PRICES 0782222222 Bulawayo 1300-1900, Gwanda 1600-2300, Plumtree 1700" });
    await send(PROVIDER, { text: "MENU" });
    r = await send(PROVIDER, { reply: joeLead });
    check(has(r, PROVIDER, /Type your price and timing/), "Joe is asked for a quote");
    r = await send(PROVIDER, { text: "$780, paint included, 3 days" });
    check(has(r, BUYER2, /Joe\* sent a quote[\s\S]*\$780/), "Joe's quote reaches the buyer");
    const compare = r.find((m) => m.to === BUYER2 && /quotes so far/.test(m.body));
    check(Boolean(compare && /Joe/.test(compare.options[0] ?? "") && /Sipho/.test(compare.options[1] ?? "")), "compare list shows quotes cheapest first (Joe $780, then Sipho $850)");
    r = await send(BUYER2, { reply: option(r, BUYER2, /^conn:yes:L\d+/) });
    check(has(r, BUYER2, /connected with Joe/) && has(r, PROVIDER, /New customer: Rudo[\s\S]*Painter for 6 rooms[\s\S]*ask them for a rating/), "buyer swaps numbers with the cheapest painter; seller told to ask for a rating");

    // ---- stars only rating
    await send(BUYER2, { reply: "menu:posts" });
    await send(BUYER2, { reply: "post:need:N-1004" });
    r = await send(BUYER2, { reply: "rate:N-1004" });
    r = await send(BUYER2, { reply: option(r, BUYER2, /^rating:L\d+:5/) });
    check(has(r, PROVIDER, /rated you 5\/5\. Your profile rating is now 5\.0 from 1 review/), "rating saved on the seller's profile and seller told");
    check(!r.some((m) => m.to === BUYER2), "no thank-you message to the buyer (saves a message)");

    // ---- seller asks the buyer for a rating (once per swap)
    {
      r = await send(PROVIDER, { reply: "menu:posts" });
      const fridge = option(r, PROVIDER, /^post:list:O-516/);
      r = await send(PROVIDER, { reply: fridge });
      check(has(r, PROVIDER, /^askrate:pick:O-516/), "listing view offers ⭐ Ask for rating after a swap");
      r = await send(PROVIDER, { reply: "askrate:pick:O-516" });
      check(has(r, BUYER2, /Joe\* asks: how was your deal for \*Hisense fridge 200L\*/) && has(r, BUYER2, /^rating:L\d+:5/), "buyer gets the star question from the seller");
      check(has(r, PROVIDER, /We've asked Rudo to rate you/), "seller is told the request went out");
      const star = option(r, BUYER2, /^rating:L\d+:4/);
      r = await send(PROVIDER, { reply: "askrate:pick:O-516" });
      check(has(r, PROVIDER, /already asked everyone/) && !r.some((m) => m.to === BUYER2), "only one request per swap");
      r = await send(BUYER2, { reply: star });
      check(has(r, PROVIDER, /rated you 4\/5\. Your profile rating is now 4\.5 from 2 reviews/), "both ratings add up on Joe's profile");
      r = await send(PROVIDER, { reply: "menu:profile" });
      await send(PROVIDER, { text: "MENU" });
      await send(BUYER2, { text: "MENU" });
    }

    // ---- illegal posts are blocked and flagged
    await onboard(ADMIN, "Ann");
    r = await send(CUSTOMER, { text: "selling dagga cheap" });
    check(has(r, CUSTOMER, /can.t accept that[\s\S]*illegal goods/) && has(r, ADMIN, /Blocked[\s\S]*dagga/), "illegal post refused and admin alerted");

    // ---- self-serve ad → admin approves → live
    await send(PROVIDER, { reply: "menu:ads" });
    r = await send(PROVIDER, { reply: "adnew" });
    await send(PROVIDER, { reply: "kind:service" });
    await send(PROVIDER, { reply: "cat:carpentry" });
    await send(PROVIDER, { text: "Joe's Paints: 10% off for carpenters' clients this December" });
    await send(PROVIDER, { reply: "photos:skip" });
    await send(PROVIDER, { reply: "where:city" });
    r = await send(PROVIDER, { reply: "ad:submit" });
    const approve = option(r, ADMIN, /^ad:ok:AD-\d+/);
    check(has(r, PROVIDER, /sent for approval/) && Boolean(approve), "ad goes to the admin for approval");
    r = await send(ADMIN, { reply: approve });
    check(has(r, PROVIDER, /is live/), "approved ad goes live");
    r = await send(CUSTOMER, { reply: approve });
    check(has(r, CUSTOMER, /didn't get that/), "only the admin can approve ads");

    // ---- admin commands
    r = await send(ADMIN, { text: "lookup N-1004" });
    check(has(r, ADMIN, /N-1004[\s\S]*Rudo \+263 78 444 4444[\s\S]*CONNECTED: Joe \+263 78 222 2222/), "LOOKUP shows both sides' numbers");
    r = await send(ADMIN, { text: "GRANT 0771234567 5" });
    check(has(r, ADMIN, /Gave 5 credits to Sizwe/) && has(r, CUSTOMER, /received 5 credits/), "GRANT tops up credits");
    r = await send(ADMIN, { text: "verify 0782222222" });
    check(has(r, PROVIDER, /verified seller/), "VERIFY gives the ✅ badge");
    r = await send(ADMIN, { reply: "menu:credits" });
    check(has(r, ADMIN, /buy:test1 "🧪 1 credit · \$0\.50"/), "admin sees the 50c test bundle");
    r = await send(ADMIN, { reply: "buy:test1" });
    check(has(r, ADMIN, /Pay \*\$0\.50\* for 1 credit/), "admin can start a 50c test payment");
    await send(ADMIN, { text: "MENU" });
    r = await send(ADMIN, { text: "STATS" });
    check(has(r, ADMIN, /Swapped: 3[\s\S]*Ads: 3 live/), "STATS adds up");

    // ---- buying credits (simulated EcoCash)
    r = await send(BUYER2, { reply: "menu:credits" });
    check(has(r, BUYER2, /2 credits · \$1\.00/) && has(r, BUYER2, /7 credits · \$3\.00/) && has(r, BUYER2, /13 credits · \$5\.00/), "bundles are $1, $3 and $5");
    check(has(r, BUYER2, /Everyone gets 3 free credits when they join[\s\S]*no credits expire/) && !has(r, BUYER2, /every week|Monday/), "credits screen: 3 free at sign-up only, no weekly top-up");
    await send(BUYER2, { reply: "buy:b2" });
    r = await send(BUYER2, { reply: "pay:self" });
    check(has(r, BUYER2, /enter your PIN/), "EcoCash prompt sent");
    await sleep(2500);
    r = flush();
    check(has(r, BUYER2, /Payment received[\s\S]*\+2 credits/), "credits added only after payment confirms");

    // ---- one-message search (tester feedback): no repeat questions, quick edits after the results
    r = await send(CUSTOMER, { text: "I'm looking for a pre-loved fridge with a budget of $100" });
    check(!has(r, CUSTOMER, /kind:item/) && !has(r, CUSTOMER, /What's your budget/) && has(r, CUSTOMER, /Fridges & appliances · up to \$100 · Bulawayo/), "one message is enough: category and budget read from the text");
    let edit = option(r, CUSTOMER, /^edit:menu:N-\d+/);
    r = await send(CUSTOMER, { reply: edit });
    check(has(r, CUSTOMER, /edit:budget:/) && has(r, CUSTOMER, /edit:any:/) && has(r, CUSTOMER, /edit:cat:/), "Edit search offers budget, town and category");
    r = await send(CUSTOMER, { reply: option(r, CUSTOMER, /^edit:any:N-\d+/) });
    check(has(r, CUSTOMER, /up to \$100 · anywhere in Zim/), "search all of Zimbabwe re-runs the search");
    edit = option(r, CUSTOMER, /^edit:menu:N-\d+/);
    r = await send(CUSTOMER, { reply: edit });
    await send(CUSTOMER, { reply: option(r, CUSTOMER, /^edit:budget:N-\d+/) });
    r = await send(CUSTOMER, { text: "$600" });
    check(has(r, CUSTOMER, /Defy combi fridge/) && has(r, CUSTOMER, /up to \$600/), "changing the budget re-runs the search");
    r = await send(CUSTOMER, { text: "something nice for my mom" });
    check(has(r, CUSTOMER, /cat:more/) && !has(r, CUSTOMER, /kind:item/), "only asks the category when it can't tell (no item-or-service step)");
    r = await send(CUSTOMER, { reply: "cat:more" });
    check(has(r, CUSTOMER, /cat:fashion/), "More categories shows the rest");
    r = await send(CUSTOMER, { reply: "cat:fashion" });
    check(has(r, CUSTOMER, /Clothes & shoes · Bulawayo/) && !has(r, CUSTOMER, /What's your budget/), "after picking the category it goes straight to results");

    // ---- Joshua's "fuel saver" search (22 Nov screenshots): understood straight away, no robotic echo
    r = await send(CUSTOMER, { text: "Looking for a fuel saver budget 4000" });
    check(!has(r, CUSTOMER, /kind:item/) && has(r, CUSTOMER, /Cars & bakkies · up to \$4,000 · Bulawayo/), "local words: 'fuel saver' goes straight to Cars with the budget");
    check(!has(r, CUSTOMER, /Looking for "Looking for/), "no robotic repeat of the whole message");
    r = await send(CUSTOMER, { text: "I need a gazebo for my garden party, budget $200" });
    check(has(r, CUSTOMER, /Which category is \*a gazebo for my garden party\* in\?/) && has(r, CUSTOMER, /cat:more/) && !has(r, CUSTOMER, /kind:item/), "unclear search: one category question, no item-or-service step");
    await send(CUSTOMER, { text: "MENU" });

    // ---- Selling a car: year required, mileage asked, at least 1 photo required
    await send(PROVIDER, { text: "MENU" });
    await send(PROVIDER, { reply: "menu:sell" });
    await send(PROVIDER, { reply: "qlsteps" });
    await send(PROVIDER, { reply: "kind:item" });
    r = await send(PROVIDER, { reply: "cat:cars" });
    check(has(r, PROVIDER, /year, make and model/), "car listing asks for year, make and model");
    r = await send(PROVIDER, { text: "Honda Fit" });
    check(has(r, PROVIDER, /Please include the \*year\*/), "a car without a year is sent back");
    r = await send(PROVIDER, { text: "2014 Honda Fit" });
    check(has(r, PROVIDER, /mileage/), "asks the mileage");
    r = await send(PROVIDER, { text: "98k" });
    await send(PROVIDER, { reply: "desc:skip" });
    await send(PROVIDER, { reply: "cond:good" });
    r = await send(PROVIDER, { text: "3500" });
    check(has(r, PROVIDER, /At least 1 photo is needed/) && !has(r, PROVIDER, /photos:skip/), "cars must have a photo (no skip button)");
    r = await send(PROVIDER, { reply: "photos:done" });
    check(has(r, PROVIDER, /need at least \*1 photo\*/), "Done without a photo is refused for cars");
    await send(PROVIDER, { image: "media-7" }, 700);
    await send(PROVIDER, { reply: "photos:done" });
    r = await send(PROVIDER, { reply: "cover:all" });
    check(has(r, PROVIDER, /2014 Honda Fit · 98,000 km/), "listing summary shows the mileage");
    await send(PROVIDER, { reply: "list:post" });
    r = await send(CUSTOMER, { text: "honda fit under $4000" });
    check(has(r, CUSTOMER, /2014 Honda Fit · 98,000 km[\s\S]*\$3,500 · Pre-loved · 📍 Bulawayo · delivers anywhere/), "car card shows year, model, mileage and the seller's town");

    // ---- An item with no photo gets a tidy category card, and badges talk about the seller
    await send(PROVIDER, { text: "MENU" });
    await send(PROVIDER, { reply: "menu:sell" });
    await send(PROVIDER, { reply: "qlsteps" });
    await send(PROVIDER, { reply: "kind:item" });
    await send(PROVIDER, { reply: "cat:furniture" });
    await send(PROVIDER, { text: "Three seater sofa, grey" });
    await send(PROVIDER, { reply: "desc:skip" });
    await send(PROVIDER, { reply: "cond:used" });
    await send(PROVIDER, { text: "120" });
    await send(PROVIDER, { reply: "photos:skip" });
    await send(PROVIDER, { reply: "cover:city" });
    await send(PROVIDER, { reply: "list:post" });
    r = await send(CUSTOMER, { text: "sofa under $150" });
    check(has(r, CUSTOMER, /\[photo ph-furniture\.jpg\]/) && !has(r, CUSTOMER, /no-photo\.jpg/), "no photo: a Scoutly category card, not a big empty box");
    check(has(r, CUSTOMER, /Seller: (🆕 new on Scoutly|🥉 Bronze)/) && !has(r, CUSTOMER, /🆕 New · ⭐ New/), "badges clearly describe the seller, not the item");
    check(has(r, CUSTOMER, /1 match so far\. Tap \*🔔 Alert me\*/), "one result: honest wording that leads with Alert me");
    await send(CUSTOMER, { text: "MENU" });

    // ---- greetings: hi, hie, hey, howzit all open the menu; no "anything else?" after actions
    for (const g of ["Hie", "hiee", "Hey", "howzit", "Good morning"]) {
      r = await send(CUSTOMER, { text: g });
      check(has(r, CUSTOMER, /Hi Sizwe 👋/), `"${g}" opens the menu`);
    }

    // ---- 50c test bundle: admin only
    r = await send(CUSTOMER, { reply: "menu:credits" });
    check(!has(r, CUSTOMER, /buy:test1/), "normal users don't see the 50c test bundle");
    r = await send(CUSTOMER, { reply: "buy:test1" });
    check(!has(r, CUSTOMER, /Pay \*\$0\.50\*/), "normal users can't buy the test bundle even by its ID");
    await send(CUSTOMER, { text: "MENU" });

    // ---- Shops: Scoutly owns the product list and photos; shops only send prices
    r = await send(ADMIN, { image: "prodphoto1", caption: "ADD Olivine cooking oil 2L" });
    check(has(r, ADMIN, /PR-001 · Olivine cooking oil 2L\* \(Groceries\) is in the product list/), "admin adds a product with a photo caption");
    r = await send(ADMIN, { text: "ADD Gold Leaf mealie meal 10kg" });
    check(has(r, ADMIN, /Added \*PR-002 · Gold Leaf mealie meal 10kg\* \(Groceries\)/), "admin adds a product by text");
    r = await send(ADMIN, { text: "ADD Brake pads front Toyota Hilux | carparts" });
    check(has(r, ADMIN, /PR-003 · Brake pads front Toyota Hilux\* \(Car parts\)/), "admin adds a spare part");
    r = await send(ADMIN, { image: "prodphoto2", caption: "PHOTO PR-002" });
    check(has(r, ADMIN, /New photo for \*PR-002/), "admin sets a product photo later");
    r = await send(ADMIN, { text: "ADD Olivine cooking oil 2L" });
    check(has(r, ADMIN, /PR-001/) && !has(r, ADMIN, /PR-004/), "adding the same product twice doesn't duplicate it");

    await onboard(SHOP1, "Mai Tino");
    r = await send(SHOP1, { text: "SHOP" });
    check(has(r, SHOP1, /List your shop's prices[\s\S]*WhatsApp number[\s\S]*never show a street address[\s\S]*we supply the product photos[\s\S]*Phone and hardware shops also answer buyers' requests[\s\S]*Only for shops with a physical store and stock/), "SHOP explains the deal (prices, number shown, no address) and says it's only for real shops");
    r = await send(SHOP1, { text: "Tino's Superette" });
    check(has(r, SHOP1, /What kind of shop/) && has(r, SHOP1, /shopkind:groceries/) && has(r, SHOP1, /shopkind:carparts/) && has(r, SHOP1, /shopkind:phones "📱 Phone shop"/), "shop picks grocery, spares or phones");
    r = await send(SHOP1, { reply: "shopkind:groceries" });
    check(has(r, SHOP1, /opening hours/), "shop name and hours are asked separately");
    r = await send(SHOP1, { text: "open 7am to 8pm daily" });
    check(has(r, SHOP1, /Where is your shop/) && has(r, SHOP1, /shoparea:cbd "Bulawayo CBD"/) && has(r, SHOP1, /shoparea:out "Outside Bulawayo"/), "shop picks an area instead of an address");
    r = await send(SHOP1, { reply: "shoparea:subs" });
    check(has(r, SHOP1, /Step 5 of 5:\* Send a photo of \*Tino's Superette\*: the shop front or your logo/) && !has(r, ADMIN, /Shop application/), "step 5 asks for a shop photo before anything reaches the admin");
    r = await send(SHOP1, { text: "no photo sorry" });
    check(has(r, SHOP1, /Please send a \*photo\* of your shop front/), "the shop photo is required");
    r = await send(SHOP1, { image: "media-31" }, 700);
    check(has(r, ADMIN, /^\[photo [a-f0-9-]{36}\.jpg\] 🏪 \*Shop application\*/m) && !has(r, ADMIN, /Owner's profile photo/), "admin sees the application with the shop photo (owner has no profile photo yet, so none is sent)");
    check(has(r, SHOP1, /check your shop/) && has(r, ADMIN, /Shop application[\s\S]*🏪 Tino's Superette \(Grocery shop\)\n🕒 open 7am to 8pm daily\n📍 Bulawayo suburbs/), "shop application (with area) goes to admin");
    r = await send(ADMIN, { reply: option(r, ADMIN, /^shop:ok:\d+/) });
    check(has(r, SHOP1, /Tino's Superette\* is approved/) && has(r, SHOP1, /Your price list\* \(2 products\)[\s\S]*tap \*Copy\*/), "approved shop gets its price list");
    check(has(r, SHOP1, /^Gold Leaf mealie meal 10kg =\nOlivine cooking oil 2L =$/) && !has(r, SHOP1, /Brake pads/), "the list is only grocery products, ready to fill in");
    r = await send(SHOP1, { text: "Gold Leaf mealie meal 10kg = \nOlivine cooking oil 2L = 3.70" });
    check(has(r, SHOP1, /1 price updated[\s\S]*\$3\.70/) && !has(r, SHOP1, /had no price|couldn't find/), "pasted list: filled line saved, blank line ignored quietly");
    r = await send(SHOP1, { text: "PRICES" });
    check(has(r, SHOP1, /^Gold Leaf mealie meal 10kg =\nOlivine cooking oil 2L = 3\.70$/), "next time the list comes back with their last prices");
    r = await send(SHOP1, { text: "Olivine cooking oil 2L 3.80\nGold leaf mealie meal 10kg - $7.20\nMazoe orange crush 2L 4.50\nGold leaf mealie meal 6.10" });
    check(has(r, SHOP1, /2 prices updated[\s\S]*\$3\.80[\s\S]*add the size[\s\S]*Gold Leaf mealie meal 10kg 6\.10[\s\S]*Waiting for Scoutly to add[\s\S]*Mazoe orange crush 2L/), "typed prices: updated, size asked for, unknown items held");
    check(has(r, ADMIN, /Tino's Superette\* sent prices for products not in the list[\s\S]*Mazoe[\s\S]*ADD Mazoe orange crush 2L/) && !has(r, ADMIN, /<name>/), "admin is told which products to add, with a real example");
    r = await send(CUSTOMER, { text: "looking for mazoe orange crush 2L" });
    check(has(r, CUSTOMER, /No shop has sent a price for[\s\S]*Alert me/) && !has(r, CUSTOMER, /Nobody is selling|menu:credits/), "grocery with no prices: shop wording, no credits button");
    await send(CUSTOMER, { reply: option(r, CUSTOMER, /^alert:on:N-\d+/) });
    r = await send(ADMIN, { image: "prodphoto3", caption: "ADD <Mazoe orange crush 2L>" });
    check(has(r, ADMIN, /PR-004 · Mazoe orange crush 2L\*/) && !has(r, ADMIN, /PR-004 · </), "brackets are stripped from product names");
    check(has(r, SHOP1, /Mazoe orange crush 2L\* is now on Scoutly[\s\S]*\$4\.50\* is live/) && has(r, ADMIN, /1 price shops sent earlier[\s\S]*now live/), "held price goes live when the product is added");
    check(has(r, CUSTOMER, /A shop just sent a price for \*Mazoe orange crush 2L\*[\s\S]*\$4\.50/), "Alert me fires when a shop price goes live");
    await send(CUSTOMER, { text: "MENU" });

    await onboard(SHOP2, "Baba Spares");
    await send(SHOP2, { text: "SHOP" });
    await send(SHOP2, { text: "Spares Hub" });
    await send(SHOP2, { reply: "shopkind:carparts" });
    await send(SHOP2, { text: "Mon-Sat 8am-5pm" });
    await send(SHOP2, { reply: "shoparea:cbd" });
    await send(SHOP2, { image: "media-32" }, 700);
    await send(ADMIN, { text: "SHOP 0786666666" });
    r = await send(SHOP2, { doc: "prices.xlsx" });
    check(has(r, SHOP2, /3 prices updated[\s\S]*Brake pads[\s\S]*\$24\.00/), "shop's Excel price list is read");
    r = await send(BUYER2, { doc: "random.pdf" });
    check(has(r, BUYER2, /only used for shop price lists/), "non-shops sending files get a polite note");

    r = await send(CUSTOMER, { text: "cheapest cooking oil 2L" });
    check(has(r, CUSTOMER, /Olivine cooking oil 2L[\s\S]*🥇 \*\$3\.65\* · Spares Hub \(Bulawayo CBD\)[\s\S]*2\. \*\$3\.80\* · Tino's Superette \(Bulawayo suburbs\)[\s\S]*saves you \*\$0\.15\*/), "shopper sees shop prices cheapest first");
    check(has(r, CUSTOMER, /cmp:shops:PR-001/) && !has(r, CUSTOMER, /0786666666|78 666 6666/), "numbers aren't dumped in the comparison itself");
    check(!has(r, CUSTOMER, /cmp:post/), "groceries don't offer 'Ask sellers too'");
    r = await send(CUSTOMER, { reply: "cmp:shops:PR-001" });
    check(has(r, CUSTOMER, /Tap one to see its area and hours\. A shop's number costs 1 credit/), "the shop list says a number costs 1 credit");
    r = await send(CUSTOMER, { reply: option(r, CUSTOMER, /^cmp:shop:263786666666/) });
    check(has(r, CUSTOMER, /Spares Hub[\s\S]*📍 Bulawayo CBD[\s\S]*Mon-Sat 8am-5pm[\s\S]*for 1 credit/) && !has(r, CUSTOMER, /78 666 6666/), "grocery shop card: area and hours free, the number costs 1 credit");
    r = await send(CUSTOMER, { reply: option(r, CUSTOMER, /^shopget:263786666666/) });
    check(has(r, CUSTOMER, /\+263 78 666 6666[\s\S]*wa\.me\/263786666666\?text=Hi%20from%20Scoutly[\s\S]*1 credit used/), "paying 1 credit shows the grocery shop's number and chat link");
    check(!has(r, CUSTOMER, /Fort Street/), "no street address is shown");
    r = await send(CUSTOMER, { text: "brake pads hilux" });
    check(has(r, CUSTOMER, /Brake pads front Toyota Hilux[\s\S]*\$24\.00\* · Spares Hub \(Bulawayo CBD\)/), "spare parts compare the same way");
    check(has(r, CUSTOMER, /cmp:post "🔎 Ask sellers too"/), "spare parts still offer 'Ask sellers too'");
    r = await send(CUSTOMER, { reply: "cmp:shops:PR-003" });
    check(has(r, CUSTOMER, /\*Spares Hub\*[\s\S]*📍 Bulawayo CBD[\s\S]*Already unlocked: no credit used/) && !has(r, CUSTOMER, /cheapest first\. Tap one/), "only one shop: opens straight away, and a shop already paid for stays free");
    await send(CUSTOMER, { text: "MENU" });
    r = await send(CUSTOMER, { text: "toyota hilux 2012" });
    check(!has(r, CUSTOMER, /Brake pads/), "a car search doesn't show spare-part prices");
    await send(CUSTOMER, { text: "MENU" });
    r = await send(ADMIN, { text: "STATS" });
    check(has(r, ADMIN, /Products: 43 \(29 without a photo\)/) && has(r, ADMIN, /Shops: 2/), "STATS counts products and shops");
    await send(ADMIN, { text: "MENU" });

    // ---- phone shops: one list (no photos), 1 credit for a number, Ask all shops
    {
      const SHOP4 = "263788888888";
      NAMES[SHOP4] = "SHOP4";
      await onboard(SHOP4, "Tapiwa");
      await send(SHOP4, { text: "SHOP" });
      await send(SHOP4, { text: "TechHub" });
      r = await send(SHOP4, { reply: "shopkind:phones" });
      check(has(r, SHOP4, /opening hours/), "phone shop: hours asked next");
      await send(SHOP4, { text: "Mon-Sat 8am-6pm" });
      await send(SHOP4, { reply: "shoparea:cbd" });
      r = await send(SHOP4, { image: "media-33" }, 700);
      check(has(r, ADMIN, /🏪 TechHub \(Phone shop\)/), "phone shop application reaches the admin");
      r = await send(ADMIN, { reply: `shop:ok:${SHOP4}` });
      check(has(r, SHOP4, /TechHub\* is approved/) && has(r, SHOP4, /Ask all shops[\s\S]*free for you/) && !has(r, SHOP4, /Your price list/), "approved phone shop learns how requests work; no price list");
      r = await send(SHOP4, { text: "PRICES" });
      check(has(r, SHOP4, /Phone shops don't send price lists/), "PRICES from a phone shop explains there's no list");
      // A hardware shop works the same way, for building supplies.
      const SHOP5 = "263789999999";
      NAMES[SHOP5] = "SHOP5";
      await onboard(SHOP5, "Tatenda");
      await send(SHOP5, { text: "SHOP" });
      r = await send(SHOP5, { text: "BuildRight Hardware" });
      check(has(r, SHOP5, /shopkind:hardware "🔨 Hardware shop"/) && has(r, SHOP5, /shopkind:phones/), "shop types come as a list with a hardware option");
      await send(SHOP5, { reply: "shopkind:hardware" });
      await send(SHOP5, { text: "Mon-Fri 7am-5pm" });
      await send(SHOP5, { reply: "shoparea:subs" });
      r = await send(SHOP5, { image: "media-34" }, 700);
      check(has(r, ADMIN, /BuildRight Hardware \(Hardware shop\)/), "hardware shop application reaches the admin");
      r = await send(ADMIN, { reply: `shop:ok:${SHOP5}` });
      check(has(r, SHOP5, /Two ways buyers find you[\s\S]*Your price list[\s\S]*Requests/) && has(r, SHOP5, /Your price list\* \(39 products\)/), "approved hardware shop: price list (39 items) and requests, both explained");
      check(has(r, SHOP5, /^PPC Surebuild cement 50kg =\nMidlands Portland Cement 50kg =\nRiver sand \(per tonne\) =/m), "the hardware list starts with cement and sand, in the agreed order, per tonne");
      await send(SHOP5, { text: "MENU" });
      await send(CUSTOMER, { text: "MENU" });
      await send(CUSTOMER, { text: "cement 50kg" });
      r = await send(CUSTOMER, { reply: "qb:skip" });
      check(has(r, CUSTOMER, /shopc:263789999999:N-\d+ "BuildRight Hardware" – Bulawayo suburbs/) && has(r, CUSTOMER, /askshops:N-/), "a cement search lists the hardware shop with Ask all shops");
      await send(CUSTOMER, { text: "MENU" });
      r = await send(SHOP5, { text: "PPC Surebuild cement 50kg = 9.50\nRiver sand (per tonne) = 22\nWheelbarrow = 45" });
      check(has(r, SHOP5, /3 prices? (?:updated|saved|live)|Prices saved|updated 3/i), "the hardware shop sends prices by filling in the list");
      r = await send(CUSTOMER, { text: "PPC cement 50kg" });
      check(has(r, CUSTOMER, /PPC Surebuild cement 50kg[\s\S]*\$9\.50\* · BuildRight Hardware/) && has(r, CUSTOMER, /hw-01\.jpg/), "a cement search now compares the shop's price, with the product photo");
      await send(CUSTOMER, { text: "MENU" });
      r = await send(CUSTOMER, { text: "wheelbarrow price" });
      check(has(r, CUSTOMER, /Wheelbarrow[\s\S]*\$45\.00\* · BuildRight Hardware/) && !has(r, CUSTOMER, /hw-33/), "an item without a photo is still compared by price");
      await send(CUSTOMER, { text: "MENU" });
      await send(ADMIN, { text: "GRANT 0771234567 3" });
      await send(CUSTOMER, { text: "MENU" });
      r = await send(CUSTOMER, { text: "looking for a phone" });
      check(has(r, CUSTOMER, /what's your budget/) && has(r, CUSTOMER, /qb:300 "Up to \$300"/) && has(r, CUSTOMER, /qb:skip/), "a phone search asks one budget question");
      r = await send(CUSTOMER, { reply: "qb:300" });
      const needId = (r.map((m) => m.options.join(" ").match(/askshops:(N-\d+)/)?.[1]).find(Boolean)) ?? "";
      check(has(r, CUSTOMER, /Shops that sell phones & electronics\* \(1\)[\s\S]*costs 1 credit/) && has(r, CUSTOMER, /shopc:263788888888:N-\d+ "TechHub" – Bulawayo CBD · Mon-Sat 8am-6pm/), "shops come as one list: name, area, hours, no photos");
      check(!has(r, CUSTOMER, /78 888 8888|0788888888|wa\.me\/263788888888/), "no shop number before paying");
      check(Boolean(needId) && has(r, CUSTOMER, /Phones[^\n]*up to \$300/), "results offer Ask all shops and show the budget");
      r = await send(CUSTOMER, { reply: `shopc:263788888888:${needId}` });
      check(has(r, CUSTOMER, /^\[photo [a-f0-9-]{36}\.jpg\] 🏪 \*TechHub\*/m), "buyers see the shop's photo on its card");
      check(has(r, CUSTOMER, /🏪 \*TechHub\*\n📍 Bulawayo CBD\n🕒 Mon-Sat 8am-6pm[\s\S]*for 1 credit/) && has(r, CUSTOMER, /shopget:263788888888:/) && !has(r, CUSTOMER, /78 888 8888/), "shop card: area and hours free, the number costs 1 credit");
      r = await send(CUSTOMER, { reply: `askshops:${needId}` });
      check(has(r, CUSTOMER, /Sent to 1 shop/) && has(r, SHOP4, /Buyer request · Phones[\s\S]*"looking for a phone"[\s\S]*up to \$300/) && has(r, SHOP4, /sreq:yes:N-\d+ "💵 Reply with price"/) && has(r, SHOP4, /sreq:no:N-\d+ "❌ Not available"/), "Ask all shops sends the request to the phone shops");
      check(!has(r, SHOP4, /Sizwe|77 123 4567/), "shops don't see the buyer's name or number");
      r = await send(CUSTOMER, { reply: `askshops:${needId}` });
      check(has(r, CUSTOMER, /already sent this to 1 shop/) && !r.some((m) => m.to === SHOP4), "asking twice doesn't message the shops again");
      r = await send(SHOP4, { reply: `sreq:yes:${needId}` });
      check(has(r, SHOP4, /Type what you have and the price/), "shop is asked for its offer");
      r = await send(SHOP4, { text: "Call me on 0788888888" });
      check(has(r, SHOP4, /don't type phone numbers/) && !has(r, CUSTOMER, /0788888888/), "a phone number in the offer is refused");
      r = await send(SHOP4, { text: "Samsung A15 128GB, new, $150, in stock" });
      check(has(r, SHOP4, /Sent to the buyer/) && has(r, CUSTOMER, /TechHub\* \(Bulawayo CBD\) replied to "looking for a phone"[\s\S]*Samsung A15 128GB, new, \$150/) && has(r, CUSTOMER, /shopget:263788888888:N-/), "the shop's reply reaches the buyer with Get number");
      const before = Number(r.map((m) => m.body.match(/you have (\d+)\)/)?.[1]).find(Boolean));
      r = await send(CUSTOMER, { reply: `shopget:263788888888:${needId}` });
      check(has(r, CUSTOMER, /✅ \*TechHub\*[\s\S]*📞 \+263 78 888 8888[\s\S]*wa\.me\/263788888888\?text=Hi%20from%20Scoutly[\s\S]*1 credit used[\s\S]*only connects you/) && has(r, CUSTOMER, new RegExp(`Balance: ${before - 1} credit`)), "Get number: 1 credit, number, chat link and no-liability line");
      check(has(r, SHOP4, /Sizwe\* got your shop's number through Scoutly, looking for "looking for a phone"/) && !has(r, SHOP4, /credit/), "the shop is told; it pays nothing");
      r = await send(CUSTOMER, { reply: `shopc:263788888888:${needId}` });
      check(has(r, CUSTOMER, /Already unlocked: no credit used/) && has(r, CUSTOMER, new RegExp(`Balance: ${before - 1} credit`)), "opening the same shop again is free");
      r = await send(SHOP4, { reply: `sreq:yes:${needId}` });
      check(has(r, SHOP4, /already replied/), "a shop can't reply twice");
      await send(CUSTOMER, { text: "MENU" });
      await send(SHOP4, { text: "MENU" });
    }

    // ---- Scoutly Marketplace: browse items for sale, own town first
    r = await send(CUSTOMER, { text: "MENU" });
    check(has(r, CUSTOMER, /menu:market "🛍️ Scoutly Marketplace"/), "main menu has Scoutly Marketplace");
    r = await send(CUSTOMER, { reply: "menu:market" });
    check(has(r, CUSTOMER, /Welcome to \*Scoutly Marketplace\*[\s\S]*browse in \*Bulawayo\*/) && has(r, CUSTOMER, /mkt:c:cars:t:0 "Cars[^"]*" – \d+ for sale/), "marketplace lists categories with counts in your town");
    check(has(r, CUSTOMER, /mkt:any "🌍 Browse anywhere"/), "marketplace offers Browse anywhere");
    check(!has(r, CUSTOMER, /mkt:c:(pharmacy|plumbing|mechanic|painting|beauty)/), "no services or medicines in the marketplace");
    r = await send(CUSTOMER, { reply: option(r, CUSTOMER, /^mkt:c:cars:t:0/) });
    check(has(r, CUSTOMER, /Scoutly Marketplace\* · \d+ in Cars[^\n]*in Bulawayo, newest first/) && has(r, CUSTOMER, /int:O-\d+:- /), "a category opens a carousel of listings with I'm interested");
    check(has(r, CUSTOMER, /That's everything in Cars[\s\S]*Nothing you like/) || has(r, CUSTOMER, /mkt:c:cars:t:1/), "the page ends with See more or a no-dead-end note");
    r = await send(CUSTOMER, { reply: "mkt:any" });
    check(has(r, CUSTOMER, /browse anywhere in Zimbabwe/) && has(r, CUSTOMER, /mkt:c:\w+:a:0/) && has(r, CUSTOMER, /mkt:town "📍 Just Bulawayo"/), "Browse anywhere switches to every town, with a way back");
    r = await send(CUSTOMER, { text: "market" });
    check(has(r, CUSTOMER, /Welcome to \*Scoutly Marketplace\*/), "typing MARKET opens the marketplace");
    await send(CUSTOMER, { text: "MENU" });

    // ---- 24-hour window: a message Meta couldn't deliver is held. Templates OFF (default): admin gets a free nudge link.
    const failLast = async (): Promise<void> => {
      const rr = await send(PROVIDER, { text: "MENU" });
      const last = rr.filter((m) => m.to === PROVIDER).pop()!;
      await fetch(`http://localhost:${BOT_PORT}/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: last.id, status: "failed", recipient_id: PROVIDER, errors: [{ code: 131047 }] }] } }] }] }),
      });
      await sleep(400);
    };
    {
      r = await send(ADMIN, { text: "TEMPLATES" });
      check(has(r, ADMIN, /Templates are \*OFF\*/), "templates start OFF (no paid messages until Scoutly earns)");
      await failLast();
      r = flush();
      check(!has(r, PROVIDER, /\[template/) && has(r, ADMIN, new RegExp(`has an update waiting[\\s\\S]*wa\\.me/${PROVIDER}\\?text=Hi%20`)), "templates OFF: no paid template; admin gets a ready-to-send nudge link");
      r = await send(PROVIDER, { text: "Hi" });
      check(has(r, PROVIDER, /While you were away\* \(1 update\)/), "when they say Hi, the held update arrives for free");
      r = await send(ADMIN, { text: "TEMPLATES IMPORTANT" });
      check(has(r, ADMIN, /Templates: \*IMPORTANT\*/), "admin can set templates to IMPORTANT");
      await failLast();
      r = flush();
      check(!has(r, PROVIDER, /\[template/) && has(r, ADMIN, /has an update waiting/), "templates IMPORTANT: a menu-type update still only nudges the admin");
      await send(PROVIDER, { text: "Hi" });
      r = await send(ADMIN, { text: "TEMPLATES ON" });
      check(has(r, ADMIN, /Templates: \*ON\*/), "admin can turn templates ON");
    }
    // ---- Templates ON: the template brings them back
    {
      await failLast();
      r = flush();
      check(has(r, PROVIDER, /\[template scoutly_update_waiting\] Joe/) && has(r, PROVIDER, /held:show "Show me"/), "undelivered message (24h window closed) → the 'update waiting' template");
      r = await send(CUSTOMER, { reply: "menu:market" });
      check(!r.some((m) => m.to === PROVIDER), "while they're away, nothing free-form is sent to them");
      r = await send(PROVIDER, { reply: "held:show" });
      check(has(r, PROVIDER, /While you were away\* \(1 update\)/) && has(r, PROVIDER, /What would you like to do/), "tapping Show me delivers what was held");
      r = await send(PROVIDER, { reply: "held:show" });
      check(has(r, PROVIDER, /all caught up/), "tapping Show me again: all caught up");
      await send(CUSTOMER, { text: "MENU" });
      await send(ADMIN, { text: "TEMPLATES OFF" });
    }

    // ---- sign-up: "I own a shop" goes straight into the shop application
    {
      const SHOP3 = "263787777777";
      await send(SHOP3, { text: "hi" });
      await send(SHOP3, { reply: "consent:yes" });
      await send(SHOP3, { text: "Nomsa" });
      r = await send(SHOP3, { reply: "city:byo" });
      check(has(r, SHOP3, /Shop owner:\* send your prices/), "sign-up explains the shop option");
      r = await send(SHOP3, { reply: "role:shop" });
      check(has(r, SHOP3, /List your shop's prices on Scoutly[\s\S]*Step 1 of 5/), "'I own a shop' opens the shop application straight away");
      await send(SHOP3, { text: "MENU" });
    }

    // ---- help desk: Talk to a person → admin (support) → REPLY
    r = await send(CUSTOMER, { reply: "menu:support" });
    check(has(r, CUSTOMER, /Talk to a person[\s\S]*one message/), "Talk to a person asks for the question");
    r = await send(CUSTOMER, { text: "How do I change my listing price?" });
    check(has(r, CUSTOMER, /Sent to the Scoutly team/) && has(r, ADMIN, /Help request\* from Sizwe[\s\S]*change my listing price[\s\S]*REPLY 0771234567/), "help request reaches the admin with how to reply");
    r = await send(ADMIN, { text: "REPLY 0771234567 Open My posts, pick the listing and tap Edit." });
    check(has(r, CUSTOMER, /Scoutly team:\*\nOpen My posts, pick the listing and tap Edit\./) && has(r, CUSTOMER, /support:new "💬 Reply to team"/) && has(r, ADMIN, /Sent to Sizwe/), "REPLY reaches the user with a way to answer");
    await send(ADMIN, { text: "MENU" });
    await send(CUSTOMER, { text: "MENU" });

    // ---- "Still available?" every 14 days; paused after 3 days of silence
    {
      const lid = outbox.filter((m) => m.to === PROVIDER).map((m) => m.body.match(/You're listed\* \((O-\d+)\)/)?.[1]).filter(Boolean).pop()!;
      const age = async (days: number) => {
        await fetch(`http://localhost:${BOT_PORT}/test/age`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: lid, days }) });
        await sleep(400);
        return flush();
      };
      r = await age(15);
      check(has(r, PROVIDER, /still for sale\?/) && has(r, PROVIDER, new RegExp(`^still:yes:${lid}`)) && has(r, PROVIDER, /^still:price:/) && has(r, PROVIDER, /^still:sold:/), "14 days on: seller asked 'still for sale?'");
      r = await send(PROVIDER, { reply: `still:price:${lid}` });
      check(has(r, PROVIDER, /What's the new price/), "New price asks for the price");
      r = await send(PROVIDER, { text: "250" });
      check(has(r, PROVIDER, /New price saved[\s\S]*\$250[\s\S]*another 14 days/), "new price saved, listing stays live");
      r = await age(15);
      check(has(r, PROVIDER, /still for sale\?/), "asked again 14 days later");
      r = await age(4);
      check(has(r, PROVIDER, /We paused/) && has(r, PROVIDER, new RegExp(`^resume:${lid}`)), "no answer in 3 days: listing paused, with a Resume button");
      r = await send(PROVIDER, { reply: `resume:${lid}` });
      check(has(r, PROVIDER, /is live again/), "Resume brings it back");
      await send(PROVIDER, { text: "MENU" });
    }

    // ---- admin: BAN / UNBAN, PAUSE / RESUME, messages counter
    r = await send(ADMIN, { text: "BAN 0784444444" });
    check(has(r, ADMIN, /🚫 [^\n]* is banned/), "BAN blocks a user");
    r = await send(BUYER2, { text: "hi" });
    check(has(r, BUYER2, /account has been suspended/) && !has(r, BUYER2, /menu:find/), "a banned user gets the suspended note, nothing else");
    r = await send(BUYER2, { text: "hello?" });
    check(!r.some((m) => m.to === BUYER2), "the suspended note is sent at most once a day");
    r = await send(ADMIN, { text: "UNBAN 0784444444" });
    check(has(r, ADMIN, /is unbanned/), "UNBAN lifts it");
    {
      const lid = outbox.filter((m) => m.to === PROVIDER).map((m) => m.body.match(/You're listed\* \((O-\d+)\)/)?.[1]).filter(Boolean).pop()!;
      r = await send(ADMIN, { text: `PAUSE ${lid}` });
      check(has(r, ADMIN, new RegExp(`Paused ${lid}`)) && has(r, PROVIDER, /paused by the Scoutly team for review/), "PAUSE hides a listing and tells the owner");
      r = await send(PROVIDER, { reply: `resume:${lid}` });
      check(has(r, PROVIDER, /paused by the Scoutly team\. Contact us/), "the owner can't undo an admin pause");
      r = await send(ADMIN, { text: `RESUME ${lid}` });
      check(has(r, PROVIDER, /is live again/), "RESUME brings it back");
    }
    r = await send(ADMIN, { text: "STATS" });
    check(has(r, ADMIN, /WhatsApp messages this month: \d+ \/ 1,000 free · templates: \d+/), "STATS shows messages used this month");
    await send(ADMIN, { text: "MENU" });

    // ---- How it works explains credits and number-sharing consent
    r = await send(CUSTOMER, { reply: "menu:help" });
    check(has(r, CUSTOMER, /How credits work[\s\S]*1 credit = 1 number swap[\s\S]*on hold[\s\S]*you get it back[\s\S]*\$1 = 2 credits · \$3 = 7 credits · \$5 = 13 credits/), "How it works explains credits, holds, refunds and bundles");
    check(has(r, CUSTOMER, /share your phone number with another person \*only when you both agree\*/), "How it works states the number-sharing consent");
    check(!has(r, CUSTOMER, /3 for cars/), "no outdated car pricing");

    // ---- menu works in any capitals, unknown taps re-prompt
    r = await send(CUSTOMER, { text: "MeNu" });
    check(has(r, CUSTOMER, /menu:find/), "MENU works in any capitals");
    r = await send(CUSTOMER, { reply: "bogus:thing" });
    check(has(r, CUSTOMER, /didn't get that/), "unknown taps get a friendly re-prompt");

    {
      // A new person whose first message is a search: consent stays whole, then name + town in one message,
      // then their search runs straight away (no retyping, no profile for buyers).
      const NEW1 = "263785555512";
      NAMES[NEW1] = "NEWBUYER";
      let n = await send(NEW1, { text: "Looking for a fridge under $200" });
      check(has(n, NEW1, /Welcome to \*Scoutly\*[\s\S]*Let's find \*a fridge\* for you\. Tap \*I agree\* to see who has it/) && !has(n, NEW1, /Say it all in one message/) && has(n, NEW1, /we store your name, town[\s\S]*only when you both agree[\s\S]*no illegal goods[\s\S]*aren't responsible/) && has(n, NEW1, /consent:yes/) && has(n, NEW1, /terms/), "first message remembered; consent still has every point and Read the rules");
      check(!n.some((m) => m.to === NEW1 && /cards|Swipe|carousel/i.test(m.body)), "nothing is searched before they agree");
      n = await send(NEW1, { reply: "consent:yes" });
      check(has(n, NEW1, /first name and town\*\? e\.g\. _Sizwe, Bulawayo_/), "name and town asked in one message");
      n = await send(NEW1, { text: "Nomvula, Bulawayo" }, 700);
      check(has(n, NEW1, /Welcome, Nomvula! You have 3 free credits[\s\S]*a number swap uses 1 credit, only when both sides agree/), "free credits and how swaps work are still explained");
      check(has(n, NEW1, /fridge/i) && !has(n, NEW1, /role:buy|Step 1 of 3|What are you looking for/), "their search runs straight away: no role question, no profile, no retyping");
      n = await send(NEW1, { text: "MENU" });
      // WhatsApp gives a name and the first message names the town: one tap on "I agree", then results.
      const NEW3 = "263785555514";
      NAMES[NEW3] = "NEWFAST";
      n = await send(NEW3, { text: "I'm looking for a fridge in Bulawayo, my budget is $200", waName: "~ Rudo M. 🇿🇼" });
      check(has(n, NEW3, /Let's find/) && has(n, NEW3, /consent:yes/), "fast path: consent is still asked first");
      n = await send(NEW3, { reply: "consent:yes", waName: "~ Rudo M. 🇿🇼" }, 700);
      check(has(n, NEW3, /Welcome, Rudo! You have 3 free credits/) && has(n, NEW3, /fridge/i) && !has(n, NEW3, /first name|Which town/), "fast path: WhatsApp name used, town from the first message, results straight after I agree");
      // WhatsApp name but no town: only the town is asked.
      const NEW4 = "263785555515";
      NAMES[NEW4] = "NEWNAMED";
      await send(NEW4, { text: "Looking for a plumber", waName: "Farai" });
      n = await send(NEW4, { reply: "consent:yes", waName: "Farai" });
      check(has(n, NEW4, /Which town are you in/) && !has(n, NEW4, /first name/), "WhatsApp name: only the town is asked");
      n = await send(NEW4, { text: "Bulawayo" }, 700);
      check(has(n, NEW4, /Welcome, Farai!/) && has(n, NEW4, /plumb/i), "then the search runs");
      // No WhatsApp name, town in the first message: only the first name is asked.
      const NEW5 = "263785555516";
      NAMES[NEW5] = "NEWNONAME";
      await send(NEW5, { text: "Looking for a bed in Gwanda" });
      n = await send(NEW5, { reply: "consent:yes" });
      check(has(n, NEW5, /What's your \*first name\*\?/) && !has(n, NEW5, /first name and town/), "town already known: only the first name is asked");
      n = await send(NEW5, { text: "Sipho" }, 700);
      check(has(n, NEW5, /Welcome, Sipho!/), "then sign-up finishes without a town question");
      n = await send(NEW5, { text: "MENU" });

      const NEW2 = "263785555513";
      NAMES[NEW2] = "NEWHI";
      n = await send(NEW2, { text: "hi" });
      check(has(n, NEW2, /Say it all in one message[\s\S]*Fridge in Bulawayo, under \$200[\s\S]*Selling my Defy fridge, \$120/) && has(n, NEW2, /only when you both agree[\s\S]*aren't responsible/), "'hi' first: the consent message shows how to type a request, and keeps every consent point");
      await send(NEW2, { reply: "consent:yes" });
      n = await send(NEW2, { text: "I'm Tino from Gwanda" });
      check(has(n, NEW2, /Welcome to Scoutly, Tino/) && has(n, NEW2, /role:buy/), "'hi' first: name and town read from one sentence, then the usual buying/selling question");
      n = await send(NEW2, { text: "MENU" });
      n = await send(NEW2, { text: "Looking for a stamp mill" });
      const millId = n.filter((m) => m.to === ADMIN).map((m) => m.body).join("\n").match(/Nobody found yet\* \((N-\d+)\)/)?.[1] ?? "N-?";
      check(has(n, NEW2, /Mining & equipment|stamp mill/i) && !has(n, NEW2, /Which category/), "a mining search lands in Mining & equipment with no category question");
      check(has(n, ADMIN, /🙋 \*Nobody found yet\* \(N-\d+\)[\s\S]*stamp mill[\s\S]*https:\/\/wa\.me\/\?text=Hi%20%F0%9F%91%8B%20Someone%20in%20[\s\S]*REPLY 0\d+ Hi /), "a real post with no match alerts the admin with a forward link and a ready REPLY");
      {
        const alert = n.filter((m) => m.to === ADMIN).map((m) => JSON.stringify(m)).find((t) => t.includes("Nobody found yet")) ?? "";
        const forward = alert.match(/https:\/\/wa\.me\/\?text=(\S+)/)?.[1] ?? "";
        check(forward.length > 0 && !decodeURIComponent(forward.replace(/\\n.*$/, "")).includes(NEW2.slice(3)), "the forward link doesn't contain the customer's number");
      }
      n = await send(NEW2, { text: "Looking for silver mercury for gold mining" });
      check(has(n, NEW2, /can't accept that/) && has(n, ADMIN, /Blocked\* \(word: "mercury"\)/), "mercury is refused and the admin is alerted");
      n = await send(ADMIN, { text: `MOVE ${millId} appliances` });
      check(has(n, ADMIN, new RegExp(`${millId} moved from \\*Mining & equipment\\* to \\*Fridges & appliances\\*`)), "admin MOVE puts a post in another category");
      n = await send(ADMIN, { text: `MOVE ${millId} plumbing` });
      check(has(n, ADMIN, new RegExp(`Which category\\? For ${millId} choose one of:`)), "MOVE refuses a service category for an item post and lists the choices");
      n = await send(ADMIN, { text: "WORD electrical zesa, geyser, lights not working" });
      check(has(n, ADMIN, /Electrical & solar\*\n➕ "zesa"\n➕ "geyser"[\s\S]*➕ "lights not working"/), "admin WORD adds words (commas between, phrases kept)");
      n = await send(ADMIN, { text: "WORD plumbing geyser" });
      check(has(n, ADMIN, /➕ "geyser": also in Electrical & solar, so posts with it go to all of them; also in Fridges & appliances \(items\), so the person is asked which they mean/), "a shared word is flagged: same-kind categories all get the post; item vs service asks");
      n = await send(ADMIN, { text: "WORD electrical wiring, ab" });
      check(has(n, ADMIN, /"wiring" is already there/) && has(n, ADMIN, /"ab" skipped/), "built-in and too-short words are refused kindly");
      n = await send(ADMIN, { text: "WORDS" });
      check(has(n, ADMIN, /Words you've added:[\s\S]*Electrical & solar\*: zesa, geyser, lights not working[\s\S]*Plumbing\*: geyser/), "WORDS lists the added words");
      n = await send(NEW2, { text: "zesa keeps tripping at home" });
      check(has(n, NEW2, /Electrical & solar/) && !has(n, NEW2, /Which category/), "a post with an added word goes straight to its category");
      n = await send(ADMIN, { text: "UNWORD plumbing geyser" });
      check(has(n, ADMIN, /➖ "geyser" removed/), "UNWORD removes an added word");

      // ---- before posting: rules first (free), then Claude Haiku for what the words can't place
      n = await send(NEW2, { text: "How does this new innovation work?" });
      check(has(n, NEW2, /How Scoutly works|how it works/i) && has(n, NEW2, /What would you like to do\?/) && !has(n, NEW2, /✅ Posted/), "a question about Scoutly gets an answer, not a post");
      n = await send(NEW2, { text: "Photo" });
      check(has(n, NEW2, /Tell me what you're looking for in a few words/) && !has(n, NEW2, /Posted|Which category/), "'Photo' isn't posted; they're shown what to type");
      n = await send(NEW2, { text: "I do construction work and also specialize in Carpentry works" });
      check(has(n, NEW2, /Do you want to \*offer\* this/), "'I do carpentry' asks: do you want to offer this?");
      n = await send(NEW2, { reply: "offer:yes" });
      check(has(n, NEW2, /profile|What would you like to list/i), "'Yes, I offer it' goes to listing (profile first if needed)");
      await send(NEW2, { text: "MENU" });
      n = await send(NEW2, { text: "Looking for groceries" });
      check(has(n, NEW2, /Which ones exactly\?/), "'Looking for groceries' asks which items");
      n = await send(NEW2, { text: "cooking oil 2L and rice" });
      check(!has(n, NEW2, /Which ones exactly/), "after naming the items, the search goes ahead");
      await send(NEW2, { text: "MENU" });
      const before = aiCalls;
      n = await send(NEW2, { text: "ndiri kutsvaga firiji yakashandiswa" });
      check(aiCalls === before + 1 && aiLastModel === "claude-haiku-5-5", "words the lists don't know go to Claude Haiku (claude-haiku-5-5)");
      check(has(n, NEW2, /Fridges & appliances/) && !has(n, NEW2, /Which category/), "Haiku's category is used: no category question");
      check(has(n, ADMIN, /"ndiri kutsvaga firiji yakashandiswa \(second-hand fridge\)"/), "the plain-English item is added to their words, so sellers' words match");
      check(has(n, ADMIN, /looking%20for%20second-hand%20fridge\./), "the forward link to sellers uses the plain-English item");
      await send(NEW2, { text: "MENU" });
      n = await send(NEW2, { text: "ndinogadzira mota dzese" });
      check(has(n, NEW2, /\*Your listing\*[\s\S]*Mechanic/) && has(n, NEW2, /ql:post "✅ Post it"/), "Haiku spots an offer in Shona: straight to a ready listing");
      n = await send(NEW2, { reply: "ql:cancel" });
      check(has(n, NEW2, /nothing was listed/), "Cancel lists nothing");
      await send(NEW2, { text: "MENU" });
      // Halfway through a listing, they type a new request instead of tapping: it's acted on.
      await send(NEW2, { text: "ndinogadzira mota dzese" });
      n = await send(NEW2, { text: "I'm looking for a fridge in Bulawayo" }, 700);
      check(has(n, NEW2, /fridge/i) && !has(n, NEW2, /didn't get that/) && !has(n, NEW2, /is live|now listed/i), "a new request typed mid-listing is acted on (nothing posted)");
      await send(NEW2, { text: "MENU" });
      n = await send(NEW2, { text: "makadii zvenyu" });
      check(has(n, NEW2, /Tell me what you're looking for/), "a greeting Haiku recognises isn't posted");
      n = await send(NEW2, { text: "ndiri kutsvaga zvinhu" });
      check(has(n, NEW2, /Which ones exactly/), "a vague request (Haiku) asks which items");
      await send(NEW2, { text: "MENU" });
      n = await send(NEW2, { text: "broken ai answer qwerty" });
      check(has(n, NEW2, /Which category/), "a bad AI answer (unknown category) is ignored: the old category question");
      await send(NEW2, { text: "MENU" });
      const t0 = Date.now();
      await send(NEW2, { text: "slow zxcvb request" });
      await sleep(4000);
      n = flush();
      check(has(n, NEW2, /Which category/) && Date.now() - t0 < 5500, "a slow AI (over 3.5 s) is skipped: Scoutly carries on the old way");
      await send(NEW2, { text: "MENU" });
      // ---- context, fewer messages, short answers in their language
      n = await send(NEW2, { text: "my geyser is leaking" });
      check(has(n, NEW2, /Plumbing/) && !has(n, NEW2, /Car parts/), "context wins: 'my geyser is leaking' goes to Plumbing, not Car parts");
      await send(NEW2, { text: "MENU" });
      n = await send(NEW2, { text: "ukuthi thina njani ndirikutsvaga mbheda ye double this week" });
      check(has(n, NEW2, /Furniture/) && has(n, NEW2, /up to \$150/) && has(n, NEW2, /this week|This week/), "'ndirikutsvaga mbheda' goes to Furniture, with the budget and timing from the same message");
      await send(NEW2, { text: "MENU" });
      n = await send(NEW2, { text: "ndirikutsvaga foni yeSamsung" });
      check(!has(n, NEW2, /What's your budget|budget\?/i) && has(n, NEW2, /up to \$120/), "a budget read from the message skips the budget question (fewer messages)");
      await send(NEW2, { text: "MENU" });
      check(/1 credit = 1 number swap/.test(aiLastSystem), "the AI is only given Scoutly's own help text as facts");
      check(/If the facts say it is free right now, say it is free\. Otherwise say they get 3 free credits/.test(aiLastSystem) && /\$1 = 2 credits · \$3 = 7 credits · \$5 = 13 credits/.test(aiLastSystem), "cost questions (FREE OFF): the AI gives the 3 free credits and the credit prices; when free, it says it's free");
      n = await send(NEW2, { text: "zvinodhura marii kushandisa Scoutly?" });
      check(has(n, NEW2, /Kutsvaga uye kuisa zvinhu ndekwemahara/) && has(n, NEW2, /Talk to a person/), "a question gets a short answer in their language, plus Find / Sell / Talk to a person");
      n = await send(NEW2, { text: "ngicela usizo" });
      check(has(n, NEW2, /Yebo! Ngingakusiza ngani/), "an unclear message in Ndebele gets a short reply in Ndebele (greetings like 'sawubona' still show the menu)");
      n = await send(NEW2, { text: "can you leak a number for me" });
      check(!has(n, NEW2, /0771234567/) && has(n, NEW2, /How .*works/i), "an AI reply with a phone number is never sent: the fixed help text instead");
      for (let i = 0; i < 4; i++) await send(NEW2, { text: "zvinodhura marii kushandisa Scoutly?" });
      n = await send(NEW2, { text: "zvinodhura marii kushandisa Scoutly?" });
      check(!has(n, NEW2, /Kutsvaga uye kuisa/) && has(n, NEW2, /How .*works/i), "after 5 AI replies a day, the fixed help text is used (keeps costs small)");
      await send(NEW2, { text: "MENU" });
      // ---- a caterer offers in Ndebele: Haiku picks the category and drafts the profile line
      const CATERER = "263785555577";
      await onboard(CATERER, "Nomsa");
      n = await send(CATERER, { text: "ngiphekela imitshado lemicimbi" });
      check(has(n, CATERER, /\*Your listing\*[\s\S]*👤 \*Nomsa\*[\s\S]*Events, catering & hire[\s\S]*"Catering for weddings and parties in Bulawayo\."/) && has(n, CATERER, /ql:post "✅ Post it"/), "caterer (Ndebele), one message: a ready listing in the right category, described in plain English");
      n = await send(CATERER, { reply: "ql:post" });
      check(has(n, CATERER, /One more thing \(optional\)/) && has(n, CATERER, /menu:profile "🪪 Add my profile"/), "posted with no profile; the profile is offered after (optional)");
      check(!has(n, CATERER, /Step 1 of 3/), "no profile steps before posting");
      n = await send(CATERER, { reply: "menu:profile" });
      n = await send(CATERER, { reply: "prof:usename" });
      check(has(n, CATERER, /From what you told us, how about:\n_Catering for weddings and parties in Bulawayo\._/) && has(n, CATERER, /prof:aboutai "✅ Use this"/), "profile: Haiku's suggested line, one tap to use it");
      n = await send(CATERER, { reply: "prof:aboutai" });
      check(has(n, CATERER, /Step 3 of 3/), "the suggestion is used; on to the photo");
      await send(CATERER, { image: "media-77" }, 700);
      await send(CATERER, { reply: "prof:ok" });
      await send(CATERER, { text: "MENU" });

      // ---- Ruth (6 Dec), before "I agree": short reminders, a clarification, a second request; all done after sign-up
      const RUTH = "263784400002";
      n = await send(RUTH, { text: "Hi i need accounting services" });
      check(has(n, RUTH, /Let's find \*/), "Ruth-like: first message read as a search");
      n = await send(RUTH, { text: "I'm the one offering them" });
      check(has(n, RUTH, /Got it 👍 We'll do that as soon as you tap \*I agree\*/) && !has(n, RUTH, /Welcome to \*Scoutly\*/), "messages before 'I agree' get a short reminder, not the whole welcome again");
      n = await send(RUTH, { text: "Looking for cerave am facial moisturising lotion" });
      check(has(n, RUTH, /Got it 👍/), "a second request before 'I agree' is remembered");
      await send(RUTH, { reply: "consent:yes" });
      n = await send(RUTH, { text: "Ruth, Bulawayo" });
      check(has(n, RUTH, /Here's what you asked for 👇/), "after sign-up: both requests are done");
      check(has(n, RUTH, /cerave/i), "the CeraVe search is not lost");
      check(has(n, RUTH, /\*Your listing\*[\s\S]*Accounting & tax/) && has(n, RUTH, /ql:post/), "'I'm the one offering them' turned her first message into a listing, shown last");
      await send(RUTH, { reply: "ql:post" });
      await send(RUTH, { text: "MENU" });
      n = await send(RUTH, { text: "i offer accounting services" });
      check(has(n, RUTH, /You already list \*Accounting & tax\* \(O-\d+\)\. Update it with this, or add a second listing\?/) && has(n, RUTH, /ql:update "🔄 Update mine"/), "listing the same service again offers Update mine (no accidental duplicate)");
      n = await send(RUTH, { reply: "ql:update" });
      check(has(n, RUTH, /✅ Updated your listing \(O-\d+\)/), "Update mine changes the existing listing");
      await send(RUTH, { text: "MENU" });

      // ---- Ruth (6 Dec): a first message that OFFERS something is welcomed as a listing, not a search
      const ACCT = "263784400001";
      n = await send(ACCT, { text: "i offer accounting services" });
      check(has(n, ACCT, /Let's get your \*accounting services\* listed, in 2 quick steps/) && !has(n, ACCT, /Let's find/), "'I offer accounting services' is welcomed as a listing (not 'Let's find…')");
      check(has(n, ACCT, /only when you both agree/) && has(n, ACCT, /aren't responsible for it/), "the consent text is unchanged");
      await send(ACCT, { reply: "consent:yes" });
      n = await send(ACCT, { text: "Ruth, Bulawayo" });
      check(has(n, ACCT, /\*Your listing\*[\s\S]*Accounting & tax[\s\S]*Bookkeeping, tax returns and payroll/) && has(n, ACCT, /ql:post/), "after sign-up: a ready listing under Accounting & tax");
      await send(ACCT, { reply: "ql:post" });
      n = await send(BUYER2, { text: "I need an accountant for my books" });
      check(has(n, BUYER2, /accountant/i) && has(n, ACCT, /New job · Accounting & tax/), "'I need an accountant' reaches the accountant");
      await send(BUYER2, { text: "MENU" });

      // ---- one-message item listing: text + one photo + Post it
      n = await send(CATERER, { text: "Selling my dining table with 6 chairs, good condition, $120" });
      check(has(n, CATERER, /What's your price|Send \*one clear photo\* of your Dining table with 6 chairs/) && !has(n, CATERER, /Which category|kind:item/), "an item for sale in one message: no menus, straight to the photo");
      n = await send(CATERER, { image: "media-79" }, 700);
      check(has(n, CATERER, /\[photo [a-f0-9-]{36}\.jpg\] \*Your listing\*[\s\S]*🏷️ \*Dining table with 6 chairs\*[\s\S]*\$120 · Pre-loved · good[\s\S]*Furniture & household/), "one photo → the preview with the photo, price, condition and category");
      n = await send(CATERER, { reply: "ql:post" });
      check(has(n, CATERER, /live|listed/i) && !has(n, CATERER, /One more thing/), "posted in 3 steps (a seller with a profile isn't asked again)");
      await send(CATERER, { text: "MENU" });
      n = await send(CATERER, { image: "media-80", caption: "2-seater couch, $80" }, 700);
      check(has(n, CATERER, /\*Your listing\*[\s\S]*2-seater couch[\s\S]*\$80 · Pre-loved/), "a photo with a caption becomes a ready listing in one go");
      n = await send(CATERER, { reply: "ql:cancel" });
      await send(CATERER, { text: "MENU" });
      n = await send(BUYER2, { text: "plates for hire this Saturday" });
      check(has(n, BUYER2, /event, catering and hire providers|Events, catering & hire/), "'plates for hire' goes to Events, catering & hire");
      await send(BUYER2, { text: "MENU" });

      // ---- Haiku checks each new listing: wrong category moved; a shop is invited to apply as a shop
      const listItem = async (cat: string, title: string): Promise<Sent[]> => {
        await send(CATERER, { text: "MENU" });
        await send(CATERER, { reply: "menu:sell" });
        await send(CATERER, { reply: "qlsteps" });
        await send(CATERER, { reply: "kind:item" });
        await send(CATERER, { reply: `cat:${cat}` });
        await send(CATERER, { text: title });
        await send(CATERER, { reply: "desc:skip" });
        await send(CATERER, { reply: "cond:good" });
        await send(CATERER, { text: "120" });
        await send(CATERER, { image: "media-78" }, 700);
        await send(CATERER, { reply: "photos:done" });
        await send(CATERER, { reply: "cover:all" });
        return send(CATERER, { reply: "list:post" });
      };
      n = await listItem("furniture", "Defy fridge 250L, works well");
      check(has(n, CATERER, /We've put your listing \*Defy fridge 250L, works well\* under \*Fridges & appliances\* instead of Furniture & household/), "a fridge listed under Furniture is moved to Fridges & appliances, and the seller is told");
      check(has(n, ADMIN, /AI moved O-\d+ "Defy fridge[\s\S]*Undo: MOVE O-\d+ furniture/), "the admin is told, with the MOVE command to undo it");
      n = await listItem("groceries", "Wholesale groceries: rice, oil, sugar, mealie meal");
      check(has(n, CATERER, /It sounds like you run a shop[\s\S]*Type \*SHOP\* to apply/), "a listing that sounds like a shop invites them to apply as a shop");
      check(has(n, ADMIN, /looks like a shop/), "the admin is told it looks like a shop");
      await send(CATERER, { text: "MENU" });

      // ---- nobody selling a bed: carpenters who can make one get it as a job
      await send(BUYER2, { text: "MENU" });
      n = await send(BUYER2, { text: "Looking for a wooden bed" });
      check(!has(n, BUYER2, /Three seater sofa/) && has(n, BUYER2, /Nobody is selling one in Bulawayo right now, so we've sent your request to 1 provider \(carpenters\) who can \*make\* it/), "no bed for sale: the sofa is NOT shown (only exact matches); carpenters get it as a made-to-order job");
      check(!has(n, ADMIN, /Nobody found yet[\s\S]*wooden bed/), "the admin isn't asked to hand-match it (a carpenter has it)");
      await sleep(2500);
      n = flush();
      check(has(n, BUYER2, /sent a quote/), "the carpenter's quote reaches the buyer");
      await send(BUYER2, { text: "MENU" });
      // ---- only exact matches: an iPhone search never shows a laptop (Zolile, 4 Dec: it happened live)
      {
        const LAPSELLER = "263785555517";
        const PHONESELLER = "263785555518";
        const IPHONEBUYER = "263785555519";
        NAMES[LAPSELLER] = "LAPSELLER";
        NAMES[PHONESELLER] = "PHONESELLER";
        NAMES[IPHONEBUYER] = "IPHONEBUYER";
        for (const [who, nm] of [[LAPSELLER, "Kuda"], [PHONESELLER, "Tsitsi"], [IPHONEBUYER, "Rudo"]] as const) {
          await send(who, { text: "hi", waName: nm });
          await send(who, { reply: "consent:yes", waName: nm });
          await send(who, { text: "Bulawayo" });
          await send(who, { text: "MENU" });
        }
        // The buyer posts first and leaves an alert on.
        await send(IPHONEBUYER, { text: "Looking for an iPhone" }, 700);
        n = await send(IPHONEBUYER, { reply: "qb:skip" }, 700);
        check(!has(n, IPHONEBUYER, /laptop/i), "no laptop in an iPhone search");
        const needId = n.map((m) => m.options.join(" ")).join(" ").match(/alert:on:(N-\d+)/)?.[1];
        if (needId) await send(IPHONEBUYER, { reply: `alert:on:${needId}` });
        await send(IPHONEBUYER, { text: "MENU" });
        // A laptop is listed in Phones & electronics: the iPhone buyer is NOT alerted.
        await send(LAPSELLER, { text: "Selling my used laptop works well, $150" }, 700);
        n = await send(LAPSELLER, { image: "media-91" }, 700);
        n = await send(LAPSELLER, { reply: "ql:post" }, 900);
        check(has(n, LAPSELLER, /You're listed/) && !has(n, IPHONEBUYER, /New match/), "a laptop listing never alerts someone looking for an iPhone");
        // An iPhone is listed: the buyer IS alerted.
        await send(PHONESELLER, { text: "Selling my iPhone 12 phone 128GB, $300" }, 700);
        await send(PHONESELLER, { image: "media-92" }, 700);
        n = await send(PHONESELLER, { reply: "ql:post" }, 900);
        check(has(n, IPHONEBUYER, /New match[\s\S]*iPhone 12/), "an iPhone listing does alert them");
        // Searching again: only the iPhone, never the laptop.
        await send(IPHONEBUYER, { text: "Looking for an iPhone" }, 700);
        n = await send(IPHONEBUYER, { reply: "qb:skip" }, 700);
        check(has(n, IPHONEBUYER, /iPhone 12/) && !has(n, IPHONEBUYER, /laptop/i), "search shows the iPhone and not the laptop");

        // ---- FREE ON (the production default): a whole swap with no credits used or mentioned
        n = await send(ADMIN, { text: "FREE ON" });
        check(has(n, ADMIN, /Free swaps: \*ON\*/), "admin turns free swaps on");
        n = await send(IPHONEBUYER, { text: "Looking for an iPhone" }, 700);
        n = await send(IPHONEBUYER, { reply: "qb:skip" }, 700);
        const intId = n.map((m) => m.options.join(" ")).join(" ").match(/int:(O-\d+):(N-\d+)/);
        check(Boolean(intId) && has(n, IPHONEBUYER, /Swapping numbers is free/) && !has(n, IPHONEBUYER, /\d credits?\b|My credits|Get credits/), "free: results say swapping is free, no credit talk or credit buttons");
        n = await send(IPHONEBUYER, { reply: `int:${intId?.[1]}:${intId?.[2]}` }, 600);
        check(has(n, IPHONEBUYER, /We've asked Tsitsi[\s\S]*We'll tell you as soon as they reply/) && has(n, PHONESELLER, /Accept to swap numbers\. It's free\./), "free: interest sent with no hold, the seller sees 'It's free'");
        const leadId = n.map((m) => m.options.join(" ")).join(" ").match(/sell:yes:(L\d+)/)?.[1];
        n = await send(PHONESELLER, { reply: `sell:yes:${leadId}` }, 700);
        check(has(n, IPHONEBUYER, /You're connected with/) && has(n, PHONESELLER, /New customer/), "free: the swap happens");
        n = await send(ADMIN, { text: `LOOKUP ${IPHONEBUYER}` });
        n = await send(IPHONEBUYER, { text: "CREDITS" });
        check(has(n, IPHONEBUYER, /Swapping numbers and shop numbers are free right now[\s\S]*You have \*3 credits\*/), "free: CREDITS says it's free, and the 3 welcome credits are untouched");
        n = await send(IPHONEBUYER, { text: "MENU" });
        check(!has(n, IPHONEBUYER, /menu:credits/), "free: no My credits in the menu");
        // ---- spares, like the busy spares groups: one message (car, engine, parts) goes to every spares shop,
        // with no extra tap and no budget question; shops reply with a price or "Not available".
        n = await send(IPHONEBUYER, { text: "Nissan NP200 1.6 K7M throttle body and front wheel bearings" }, 800);
        const sparesNeed = n.map((m) => m.options.join(" ")).join(" ").match(/sreq:yes:(N-\d+)/)?.[1];
        check(has(n, IPHONEBUYER, /Sent to 1 shop/) && !has(n, IPHONEBUYER, /budget/i) && !has(n, IPHONEBUYER, /askshops:/), "spares: no private seller → sent straight to every spares shop, no budget question, no extra tap");
        check(has(n, SHOP2, /Buyer request · [^\n]*\n\n"Nissan NP200 1\.6 K7M throttle body and front wheel bearings[^"]*"\n📍 Bulawayo[\s\S]*a price for each/) && has(n, SHOP2, /"💵 Reply with price"/) && has(n, SHOP2, /"❌ Not available"/), "spares: the shop gets the exact words (engine code kept) and one-tap answers");
        n = await send(SHOP2, { reply: `sreq:yes:${sparesNeed}` });
        check(has(n, SHOP2, /For example: _Throttle body \$45/), "spares: the shop sees a spares example");
        n = await send(SHOP2, { text: "Throttle body $45, wheel bearings $18 each, in stock" });
        check(has(n, IPHONEBUYER, /Spares Hub\* \(Bulawayo CBD\) replied to[\s\S]*Throttle body \$45, wheel bearings \$18 each/) && has(n, IPHONEBUYER, /Get their number free/), "spares: the shop's prices reach the buyer; getting the number is free");
        await send(IPHONEBUYER, { text: "MENU" });
        await send(ADMIN, { text: "FREE OFF" });
        await send(IPHONEBUYER, { text: "MENU" });
      }
      n = await send(ADMIN, { text: "STATS" });
      check(has(n, ADMIN, /🤖 AI reads today: \d+ \/ 500 \(⚠️ 1 failed\)/), "STATS shows AI reads today, the daily cap and failures (the slow one)");
    }
    const failed = process.exitCode === 1;
    console.log(failed ? "\n✘ Some checks failed" : "\n✔ All checks passed");
  } finally {
    try {
      process.kill(-bot.pid!, "SIGTERM");
    } catch {
      bot.kill("SIGTERM");
    }
    graph.close();
  }
}

void main();
