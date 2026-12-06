# Scoutly — Knowledge Base

**Status as of 21 Nov 2026:** live on its real number with friends testing; launch target **1 December 2026**.
This is the single source of truth. Update it when something changes.

---

## 1. The product

**One line:** *Tell Scoutly once what you need, and the sellers come to you.* Stop posting in 20 WhatsApp and Facebook groups.

**Who it serves**
- **People looking for something:** an item (new or pre-loved), a service, or the cheapest price.
- **Sellers:** individuals selling second-hand items, car sellers, landlords and agents, and informal and registered service providers (carpenters, mechanics, plumbers, painters, hair, events, printing, movers).
- **Shops** (planned): price comparison across stores.
- **Licensed pharmacies:** the only sellers allowed to list medicines.

**How money is made**
- **Credits:** both sides pay 1 credit when numbers are swapped.
- **Sponsored ads:** self-serve, admin-approved, 1 credit per tap.
- **Later:** paid boosts or featured listings, shop subscriptions, and paid verification.

**Zimbabwe only.** The language is English for now; Ndebele and Shona come later with AI.

## 2. How it works today (built and live)

### Sign-up (once)
1. **Rules and consent:** no illegal goods; Scoutly only connects people and isn't liable.
2. First name, then town.
3. **"What brings you here?"** I'm buying / I'm selling / Both.
4. **Everyone makes a profile:** a display name (business or own name), a 1–2 sentence "about", and a **photo (required)**. The preview card shows the name, town, 🆕 New member / ✅ Verified / 💊 Licensed pharmacy, and the star rating.
5. Buyers then go to search, sellers go to their first listing, and "Both" goes to the menu.
6. **3 welcome credits.**

### Searching (one message, after tester feedback on 21 Nov)
- The person types it all at once, e.g. *"pre-loved fridge, budget $100"*. The bot reads:
  - **Category**, from a word list (fridge → Appliances, Vitz → Cars, plumber → Plumbing). "Fix my fridge" counts as a service.
  - **Budget**: $100, under 4,000 usd, max $500, budget 5k. It ignores "250L" and years.
  - **When**: today, this week, a date, or otherwise flexible.
  - **Town**: the profile town unless they say "in Harare" or "anywhere in Zim".
- Results come straight back. The bot only asks for the category if it can't tell.
- **Items:** swipeable picture cards (or single picture cards as a fallback), best match then cheapest. Sponsored cards come last.
- **Services:** the post goes to up to 5 matching providers. They send quotes, and the buyer gets a compare list, cheapest first.
- After results comes a one-line summary (*Fridges & appliances · up to $100 · Bulawayo*) with **🔔 Alert me / ✏️ Edit search / 💳 My credits**. Edit search lets them change the budget, search all of Zim, fix the category, or start a new search.
- Matching works **across categories** when the post and listing share a real word (a fridge listed under Furniture still matches a fridge search). Filler words don't count.

### Swapping numbers
- Buyer taps **I'm interested**, which holds 1 credit. The seller sees the buyer's name, budget, ⏱ timeframe and town, and can **Accept**, **Decline** or mark **It's sold**.
- **On accept:** both get a message with the key facts (item and price, what was asked for, budget, ⏱ wanted, 📍 town), the other person's number, and a **"Tap to chat" link that pre-types a hello saying it came from Scoutly**.
- Then: *"Found what you needed?"* Yes closes the post. Up to 3 swaps per post.
- **No match means no credits used.** Holds are released on decline, after 48 hours of no reply, or when a post closes, expires or sells.

### Posts expire
- "Today": at midnight (Harare time).
- "This week": at the end of Sunday.
- Everything else: after 7 days.

### Selling
*Sell or offer* → item or service → category → title, description, condition (new / pre-loved good / pre-loved used), price, up to 3 photos, town or nationwide.
- Up to 5 active listings.
- *My posts*: mark sold, close, rate.
- People who posted earlier with alerts on get the new listing instantly.

### Ratings and badges
- Stars only, from real swaps.
- Levels: 🆕 New → 🥉 Bronze (1+ swap) → 🥈 Silver (5+, ⭐4.0+) → 🥇 Gold (20+, ⭐4.5+).
- ✅ Verified (given by admin) and 💊 Licensed pharmacy.

### Credits and pricing
| | |
|---|---|
| Welcome | 3 free credits |
| Free credits | **3 at sign-up only** (weekly top-up stopped 28 Nov 2026). No credits expire; free ones are used first. Admin GRANTs count as bought |
| $1 | 2 credits |
| $3 | 7 credits |
| $5 | 13 credits |
| Swap | 1 credit each side, every category |
| Ad tap | 1 credit (paid by the advertiser) |

Payments go through Paynow (EcoCash or OneMoney prompt). It's **live**, so purchases take real money.

### Safety filters (on every typed message)
Refused:
- Links and web addresses.
- Phone numbers and emails (protects the paid swap).
- Code and JSON.
- Illegal goods and street-drug slang (bronco, mbanje and so on). These alert the admin.
- **Medicine listings** from anyone who isn't an approved pharmacy. Searching for medicine is allowed and goes to licensed pharmacies only.
- Reports: 3 reports pause a listing.

### Words that work anywhere (any capitals)
MENU, HI, HELP, TERMS, CREDITS, STOP (alerts off), PHARMACY (apply as a pharmacy).

### Admin (from `ADMIN_PHONE`, which falls back to `STAFF_PHONE`)
| Command | What it does |
|---|---|
| `STATS` | People, posts, top searches, listings, leads, swaps, ads, credits sold |
| `LOOKUP N-1001` / `O-501` / `L3` | A post, listing or lead with both sides' names and numbers |
| `GRANT 0771234567 5` | Give credits |
| `VERIFY 0771234567` | ✅ badge |
| `ADS` | Ads waiting, with Approve/Reject buttons |
| `PHARMACY 0771234567` / `UNPHARMACY …` | Approve a pharmacy, or remove one (pauses its medicine listings) |
| Photo captioned `ADD Olivine cooking oil 2L` | Add a product with Scoutly's own photo (add `\| carparts` for spare parts). `ADD …` as text adds it without a photo |
| Photo captioned `PHOTO PR-001` | Set or change a product's photo |
| `PRODUCTS` | The product list (shows which have no photo) |
| `SHOP 0771234567` / `UNSHOP …` | Approve a shop, or remove it and its prices |

### Shop price comparison (groceries and motor spares)
1. **Scoutly owns the product list and photos.** Shops never upload pictures.
2. **Shops join** by typing SHOP: name, shop type, opening hours, area (**Bulawayo CBD / Bulawayo suburbs / Outside Bulawayo**), then a **required photo of the shop front or logo** (5 steps). **No street address is asked for, stored or shown** (privacy). Admin gets the owner's profile photo (if any), then the application with the shop photo, and approves (🏪). Buyers see the shop photo on the shop card. A shop that applies again (e.g. to change type) is switched over when approved. They're told their WhatsApp number is shown to shoppers.
3. **Shops send prices only:** typed lines (`Olivine cooking oil 2L 3.80`) or an Excel/CSV file (product column, price column). Small typos match; sizes must match exactly. Unknown products go to the admin to add.
4. **Shoppers** typing e.g. "cheapest cooking oil" see the product photo and shops cheapest first, with how old each price is. Older than 14 days = ⚠️; older than 30 days = hidden. Each shop line shows its area. Tapping a shop shows its area and hours free; **its number and chat link cost the buyer 1 credit, once per shop** (same rule as phone and hardware shops, 30 Nov). "Ask sellers too" turns it into a normal post. Car searches never show spare-part prices.
5. Monday 8am reminder to shops. It only reaches shops that messaged in the last 24 hours until a Meta template is approved.
6. Data: Supabase table `products`; shop details sit on the shop's user record.

### Phone and hardware shops (no price lists; built 30 Nov 2026)
1. At SHOP sign-up a shop picks from a list: **🛒 Grocery / 🔧 Car spares / 📱 Phone shop / 🔨 Hardware shop**. Phone and hardware shops get no price list (PRICES explains this) and no Monday price reminder. Hardware shops serve the *Doors & building supply* category (cement, roofing, doors…).
2. A phone or building-supply search asks **one budget question** (Up to $100 / Up to $300 / More than $300 / Skip, or type an amount).
3. Results: **people's listings as cards (max 5)**, then **all matching shops as one list with no photos** (name, area, hours; up to 10; buyer's area first). Buttons: **📣 Ask all shops / 🔔 Alert me / ✏️ Edit search**.
4. Tapping a shop shows name, area and hours free. **The number and chat link cost the buyer 1 credit, once per shop** (ledger key `spend:shop:<buyer>:<shop>`); opening the same shop again is free. The shop pays nothing and is told the buyer's first name and what they searched for (never the buyer's number). Out of credits → buy, then the number is sent straight after payment.
5. **Ask all shops** (once per search, max 10 shops of that kind): each shop gets the request (text, budget, town; no buyer name or number) with **Reply with offer / Don't have it**. The shop types one message (phone numbers and links refused); the buyer gets it with **📞 Get number** (1 credit). A shop can reply once per request.

Automatic admin alerts: blocked posts, medicine listing attempts, reports, new ads to approve, pharmacy applications (with Approve/Reject).

## 3. Infrastructure (where everything lives)

| Piece | Details |
|---|---|
| Code | GitHub `jncube317-create/MediDrop`, branch **`scoutly`** (orphan; `main` = MediDrop, `greens` = Greens) |
| Hosting | Railway, the **Greens service** with Source → Branch set to `scoutly`. Auto-deploys on push. ⚠️ Shared with the Greens demo |
| WhatsApp number | **+263 72 009 8090**, display name "Scoutly" (Meta name review may still apply) |
| Meta app | App ID 2441251413281331 (same app as MediDrop/Greens) |
| Business portfolio | 2611048959320108 |
| WhatsApp Business Account | "Scoutly", WABA ID 2229613204621115 |
| Phone number ID | 1351053908102128 |
| Token | Permanent system-user token (system user "MediDrop bot", with access to the Scoutly WABA) |
| Database | Supabase project `etpzlnqnxhrdmegcfthb`, region eu-west-1 (Ireland), Free plan |
| Photos | Supabase Storage bucket `scoutly-media` (public; JPG, PNG or WebP; 5 MB max) |
| Payments | Paynow live keys (on the Greens service) |
| Analytics | PostHog EU (anonymous IDs only; no phones, names or message text) |

**Railway variables used:** `WA_TOKEN`, `WA_PHONE_NUMBER_ID`, `WA_VERIFY_TOKEN`, `WA_APP_SECRET`, `GRAPH_API_VERSION`, `APP_NAME=Scoutly`, `ADMIN_PHONE`, `PAYNOW_*`, `POSTHOG_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `WA_WABA_ID`. Remove `WA_REGISTER_PIN` once registration is done.

**Database:**
- Tables: `users`, `needs`, `listings`, `leads`, `ads`, `purchases` (id + JSON data), `credit_entries` (append-only ledger with unique keys), and `meta` (number counters).
- Row-level security (RLS) is on with no policies, so only the server key can read or write.
- Admin views: `admin_profiles` and `admin_credit_balances`, readable from the Supabase Table Editor.
- The server loads everything on start and saves changes every 2 seconds and on shutdown, so redeploys lose nothing.

**Tests:** `npm test` runs 36 unit tests. `npm run simulate` runs a full 4-phone WhatsApp simulation (100+ checks). Both must pass before every push.

## 4. Decision log

| Date (2026) | Decision |
|---|---|
| Nov | Name: **Scoutly** (English, not Crown Point). Zimbabwe only |
| Nov | Core model: buyer posts a need → matched sellers → both agree → numbers swapped. Scoutly isn't liable |
| Nov | Both sides pay credits per swap; prepaid bundles |
| Nov | Use the Greens Railway service, Meta app and variables; only the branch changes |
| Nov | No AI at launch (rule-based); **Claude Haiku 5.5** later for free text and Ndebele/Shona |
| Nov | Stars-only ratings; levels and ✅ verified badges; opt-in alerts; seller leads on by default; at most one unrequested message a week |
| Nov | Self-serve sponsored ads with admin approval, pay per tap, complementary targeting (e.g. a paint shop on painting searches) |
| Nov | Admin works by WhatsApp commands; PostHog for trends |
| 19 Nov | Official number: Zolile's second number (+263 72 009 8090); its WhatsApp Business app account was deleted and it was registered on the Cloud API as "Scoutly" |
| 19 Nov | Sign-up asks buyer / seller / both |
| 20 Nov | **Supabase** for the database and photos |
| 20 Nov | **Everyone** makes a profile with a required photo; **1 credit per swap for all categories** |
| 20 Nov | Demo data removed from the live bot (simulator only) |
| 20 Nov | Refuse links, phone numbers and emails, code/JSON, illegal goods |
| 20 Nov | Medicines: searchable by all, listed only by admin-approved licensed pharmacies |
| 20–21 Nov | Bundles **$1 = 2, $3 = 7, $5 = 13** credits; **3 free credits every week** (stacking) |
| 21 Nov | **One-message search** (tester feedback: too many steps, compare with Facebook Marketplace) |
| 21 Nov | Swap message shows the key facts; chat link pre-types a Scoutly hello; "today" and "this week" posts close when their time passes |
| 28 Nov | **Free credits: 3 at sign-up only.** The weekly 3 free credits (Mondays) stopped. Welcome credits no longer expire. Existing users keep what they have. Out-of-credits messages point to *Buy credits*. Basket compare, if built, costs 1 credit from day one (no free month) |
| 2 Dec | **Shorter sign-up** (Zolile approved; consent and key info must never be left out). A new person's first message is remembered (nothing is searched or stored as a post before "I agree"). The consent message is unchanged except one line: "Let's find *X* for you in 3 quick steps". Name and town asked in one message ("Sizwe, Bulawayo"; town list if no town). Then free credits + how swaps work, then their search runs straight away. "selling…" goes to profile then listing; "SHOP" to shop sign-up; "hi"/unclear gets the usual buying/selling/shop question. **Buyers no longer need a profile**; the profile (description + photo) is asked before the first listing. New buyer: 10 taps → 3 |
| 2 Dec | **Town prices for services** (Zolile approved; asked by Hidliza). At the price step a provider can type one price or a price per town in one message ("Bulawayo 1200-1800, Gwanda 1500-2200, Plumtree 1600"; ranges, "from", "1.5k" all read). No extra messages: the check screen and the "You're listed" message show the result. Customers see only their own town's price ("In Gwanda: $1,500–2,200"), else the home price with "travel may cost extra". Change later: PRICES + new line (or PRICES alone). Applies to all the provider's live services |
| 2 Dec | **Towns near Bulawayo added** (Zolile approved): Gwanda, Plumtree, Beitbridge, Hwange, Lupane, Esigodini. Town list now pages (9 + ➕ More towns), and people can type their town instead of picking it. Searches like "borehole in Gwanda" pick up the town. Town prices for providers: proposed, not built |
| 2 Dec | **New service category: 💧 Borehole & water** (Zolile approved). Recognised words: English (borehole, drilling, siting, flushing, deepening, casing, submersible/solar pump, water well…), Shona (chibhorani, bhorani, tsime, kuchera chibhorani/tsime, pombi yemvura), Ndebele (ibhorehole, umthombo, ukugebha umthombo, impompi yamanzi) and misspellings (borhole, bohole, bore hole). "borehole" moved out of Plumbing. Every job in the category goes to every registered borehole provider. Listings under *Something else* that are clearly borehole work move over at start-up (Hidliza, O-538). Services list now pages: 9 + More. Shona/Ndebele spellings to be checked by Zolile and Joshua |
| 2 Dec | **Unrelated jobs fixed** (Zolile: "should never ever happen"). Found: borehole driller Hidliza (O-538, listed under *Something else*) got "Looking for a garden boy" (same catch-all category) and "tshirt printing services" (only the word "services" shared). Rules now: *Something else* needs a real shared word; filler words like services, installation, repair, company don't count; service jobs in a different category need 2 shared words; "garden" matches "gardener". Wrong offered jobs are withdrawn at start-up (no credits involved) and refused if tapped |
| 2 Dec | **Paid templates OFF until Scoutly earns** (Zolile approved). Admin command TEMPLATES ON / IMPORTANT / OFF (saved; default OFF). When someone is outside the 24 hours and an update is held, the bot does not send the paid "update waiting" template; instead the admin gets their name, the update and a wa.me link with a ready-made "You have an update waiting, tap to say Hi" message, sent from the admin's own WhatsApp (free). Their Hi opens the 24 hours and the held update is delivered free. Max one nudge per person per 20 hours. IMPORTANT = template only for interest, quotes, swaps, payments |
| 2 Dec | **Full price lists per town + admin PRICES** (Zolile: go). Hidliza sent her prices through Help, and the town-prices reader only kept the first price per town. Now a town with several $ amounts keeps the whole list, tidied (e.g. Bulawayo: Borehole survey $100–140 · 40m drilling $800 · Extra metres $23/m · Fullcasing $10/m), shown one town per line. New admin command PRICES 0771234567 <prices with towns> saves them for a provider and tells them. Single prices and ranges work as before |
| 2 Dec | **New item category: ⛏️ Mining & equipment** (Zolile: one category). Words: stamp/ball/hammer mill, jackhammer, rock drill, drill steels, crushers, sluice, shaking table, gold detector, ore, cap lamp, assaying and more; Shona (mugodhi, goridhe) and Ndebele (umgodi, igolide), to be checked by Zolile and Joshua. "mine" on its own is not a mining word. **N-1019 (mercury for gold mining, Kwekwe) closed** once at start-up with a polite note; nothing charged. Still to decide: blocking mercury / cyanide / explosives, and the wrong-category check (fridge O-531 is under Furniture) |
| 2 Dec | **Blocked: mercury, cyanide, explosives** (Zolile approved): mercury, quicksilver, cyanide, sodium cyanide, explosive(s), dynamite, detonator(s), blasting caps, gelignite, powergel, ANFO. Refused everywhere, admin alerted ("sand blasting" still fine). **Admin MOVE** command: MOVE O-531 appliances or MOVE N-1020 mining (same kind only). Shona/Ndebele mining words removed (Zolile) |
| 2 Dec | **Admin keywords** (Zolile approved): WORD electrical geyser, zesa, lights not working adds words to a category (commas between; phrases stay together); UNWORD removes; WORDS lists them. Saved, and they count like built-in words. **Shared words reach both:** when a post's words tie between two categories of the same kind (e.g. "geyser" in Plumbing and Electrical), it goes to providers in both instead of asking; an item vs service tie still asks. Found: "my geyser is leaking" went to Car parts by a near-spelling, so adding geyser to Plumbing fixes it |
| 2 Dec | **Wallace Bongani listed by admin request** (Zolile: "change to the appropriate listing"). He posted "I do construction work and also specialize in Carpentry works" as a request (N-1026). One-time start-up step: two service listings (Carpentry & furniture, Building & painting, Bulawayo), N-1026 closed, Wallace told how to add a profile photo and prices. Runs only while he has no listings |
| 2 Dec | **Hand-matching alert** (Zolile: go on 1). When a real person's post finds nobody, the admin gets: who and what, a wa.me forward link to send to a possible seller or group (no customer details in it; medicine requests never name the medicine), and a ready REPLY telling the customer "we're personally looking". Once per post; admin's own posts skipped |
| 2 Dec | **Claude Haiku 5.5 added** (Zolile: add Haiku; key in Railway as ANTHROPIC_API_KEY). Before a typed message becomes a post: free rules first ("Photo"/"menu"/greetings → shown what to type; questions about Scoutly → How it works; "I do…/I sell…/I'm a plumber" → "Do you want to offer this?"; "groceries" alone → which items). Only messages the word lists can't place go to Haiku (claude-haiku-5-5), which only sorts them (intent, category, plain-English item); Scoutly's code does the rest. Never writes replies, sellers or prices. 3.5 s timeout, daily cap AI_DAILY_MAX (500), falls back to the old category question. No phone numbers passed on. STATS shows AI reads and failures. Estimated about $0.0002 per AI read (official price $0.10/$0.50 per million tokens). Messages sent to Anthropic: add to the POTRAZ cross-border notice |
| 2 Dec | **Haiku reads every typed request; short answers in their language** (Zolile: go on A, B, C). Order: medicines never go to AI; "Photo"/"menu" rule; then Haiku sorts intent, category (context wins: "my geyser is leaking" = Plumbing, "mbheda" = Furniture), item, budget, town, timing from one message, so budget/timing questions are skipped. Questions, greetings, vague and unclear messages get a 1–2 sentence reply in the person's language, built only from Scoutly's help text, with Find / Sell / Talk to a person buttons. Replies with numbers or links are dropped; max 5 AI replies per person per day; no medical, legal or money advice. AI off/slow → the old rules and word lists. To check: Joshua to test 10–20 real Shona/Ndebele phrases |
| 2 Dec | **Made to order** (Zolile: go). Furniture searches (e.g. a bed) that nobody is selling, or where the only listed furniture isn't the actual thing (a sofa for "wooden bed"), also go to Carpentry & furniture providers as a "made to order" job; quotes come back as usual and the admin isn't asked to hand-match. MADE_TO_ORDER map in bot.ts: furniture → carpentry (more pairs can be added) |
| 3 Dec | **Selling made easier with Haiku + Events, catering & hire** (Zolile: go on B, C, D). B: when someone offers ("I do catering", in any language), Haiku's category is offered for one tap ("We'll list you under X. Right?" Yes / Change) instead of item/service + category lists. C: Haiku drafts a one-line profile "about" from what they said (no added claims, no numbers or links); one tap "Use this" for the profile and the service description, or type their own. D: catering stays in the events category, renamed "Events, catering & hire"; hiring plates/chairs/tables/tents/cutlery goes there; buying plates/cups/pots for home goes to Furniture & household. Pending: "ukugebha umgodi" (borehole or mine), Zolile to discuss with George |
| 3 Dec | **"ukugebha umgodi" = borehole** (Zolile). Added "ukugebha umgodi", "gebha umgodi", "ukugebhelwa umgodi", "umgodi wamanzi" to Borehole & water, and told Haiku it always means borehole drilling, not mining |
| 3 Dec | **Pricing answers + AI listing check** (Zolile). Cost questions: Haiku must mention the 3 free credits and the credit prices ($1 = 2, $3 = 7, $5 = 13). People choose seller or shop themselves; Haiku checks each new listing: a wrong category (same kind only, never pharmacy) is moved, the seller told, the admin told with the MOVE to undo; a listing that sounds like a shop invites them to type SHOP and tells the admin. Old listings checked once at start-up (admin told, sellers not). The "I do catering" category shortcut is cleared at the menu |
| 3 Dec | **"Fuel saver" = small car** (Zolile). Added fuelsaver/fuel-saver, small car, Vitz, Aqua, Demio to Cars & bakkies, and told Haiku a fuel saver is a small fuel-efficient car, not a device |
| 3 Dec | **Fuel savers back in Cars, silently** (Zolile: "move those to cars and don't notify the user"). The first AI check had moved Courage's O-535 "Fuel saver" to Car parts; start-up puts any fuel-saver listing in Car parts back in Cars with no message to the seller. Closed N-1034 (admin's "MOVE 0-535 cars" typed with a zero). MOVE now accepts 0-535 as O-535 |
| 3 Dec | **Hardware price list** (Zolile: go). 39 items (HARDWARE_ITEMS in data.ts, ids HW-01…HW-39; sand, pit sand and quarry per tonne), 11 with photos (public/demo/hw-NN.jpg; other companies' logos cropped). Hardware shops now send a price list (compared like groceries; items without photos compared by price only) AND still get buyer requests. Admin adds photos with a photo captioned PHOTO HW-09. Shop sign-up says it's only for real shops with a store and stock; Haiku adds a warning to the admin when an application looks like an individual seller. Existing users, shops and listings are unchanged and not messaged |
| 3 Dec | **One-message listing, profile after** (Zolile: go, profile after). "Selling my dining table, good, $120" (typed anywhere, or as a photo caption) → Haiku fills title, category, price, condition → asks only what's missing (price, then one photo for items) → preview → ✅ Post it / ✏️ Change (step-by-step) / Cancel. Services: "I do plumbing, from $20" → preview → Post (Haiku's plain one-liner as description). Sell or offer and "I'm selling" now ask for the one message, with a Step by step button. A photo sent on its own asks what it is. No profile before the first listing; after posting, "Add my profile" is offered (optional, with Haiku's suggested line). Menu and sign-up show the hint. AI off → the old step-by-step |
| 6 Dec | **Accounting & tax category + offer welcome** (Zolile, after Ruth). New service category Accounting & tax (accountant, bookkeeping, tax returns, ZIMRA, PAYE, payroll, audit, financial statements, company registration). A first message that offers something ("I offer…", "I do…", "I sell…") is welcomed as "Let's get your X listed, in 2 quick steps" instead of "Let's find X"; consent text unchanged. Ruth's listing (or pending preview) moved from Something else to Accounting & tax silently |
| 6 Dec | **Fixes from Ruth's sign-up** (Zolile: execute). A: before "I agree", later messages get a short "Got it 👍, tap I agree" instead of the whole welcome; "I'm the one offering them" turns the first message into an offer; up to 3 more requests are remembered and done after sign-up (searches first, the listing preview last). B: sellers see "Now, your listing". C: profile photo is optional (Skip photo); name and about are kept as soon as typed; a longer text at the photo step replaces the description; "redo" goes back; the typed name replaces the WhatsApp name on listings. D: listing a service you already list offers "Update mine / Add as new". E: Haiku's price answer follows FREE ON/OFF. F: Ruth's vague duplicate O-546 hidden and her name set to "Ruth", silently. Note: admin PAUSE does message the seller |
| 4 Dec | **Shorter sign-up + new requests act anywhere** (Zolile: "make those two changes"; rule: buying or selling takes no more than 3–4 messages including taps). Consent ("I agree") stays exactly as it is. After I agree: the WhatsApp profile name is used instead of asking (tidied: emoji and initials dropped; asked only if WhatsApp gives none), and a town named in the first message isn't asked again. So "Looking for a fridge in Bulawayo, budget $200" → I agree → results. "Hi" first: the consent message shows how to type a request in one message ("Fridge in Bulawayo, under $200" / "Selling my Defy fridge, $120"). A clear new request ("I'm looking for…", "who sells…", "selling my…", Shona/Ndebele) typed while Scoutly waits for a tap or a short answer (budget, price, Post it, role question) is acted on straight away instead of "didn't get that"; the unfinished draft is dropped |
| 4 Dec | **Only exact matches** (Zolile: someone looking for an iPhone was matched with a laptop, "that should never ever happen"; similar is not good enough). Cause: matching used the category alone, and phones and laptops share Phones & electronics. Fix, two layers: (1) a rule in match.ts: products that are clearly different kinds (phone / laptop / tablet / TV / accessory / console / fridge / stove / washer) never match, even in the same category; (2) Haiku checks every search result list and every new-listing alert and keeps only listings that ARE the thing asked for (brand named → that brand; general "a phone" → any phone). Haiku only removes, never adds. AI off/slow → the rule alone. Side effect, wanted: "wooden bed" no longer shows a sofa; carpenters get it as a made-to-order job instead |
| 4 Dec | **Free until further notice** (Zolile: "pause the selling of credits; open and free"; later charge sellers more than buyers, buyers should never feel it). FREE ON is the default: swapping numbers and getting a shop's number cost nothing, credits are not mentioned anywhere (welcome, results, swaps, menu, How it works, rules, AI answers about cost), and the menu hides My credits. Welcome credits are still given silently, so people have them when charging returns. Credits held before the switch are given back when the swap happens. Sponsored ads still use credits. Admin: FREE OFF brings the old paid flow back instantly, FREE (alone) shows the setting. Before charging again: the usage caps discussed on 3 Dec, and seller-side pricing |
| 4 Dec | **Spares like the busy spares groups** (Zolile: yes). Spares shops now get buyer requests as well as sending price lists. A spares search with no private seller goes straight to every spares shop in the area (max 10), with no budget question and no extra tap; the buyer gets "Sent to N shops". Shops get the buyer's exact words (car, engine code, several parts) with one-tap 💵 Reply with price / ❌ Not available (now the button names for all shop requests) and a spares example; for several parts they give a price for each. Matching tightened: a whole car never answers a parts request (and the other way round), and position words (front, rear, left, right…) no longer count as a shared word. Next: invite the shops from that WhatsApp group in person |
| 30 Nov | **Shop photo required at sign-up** (step 5 of 5: shop front or logo). The admin sees it, plus the owner's profile photo, before approving; buyers see it on the shop card. Shops approved before this have no photo until they apply again (Zolile approved) |
| 30 Nov | **Every shop's number costs the buyer 1 credit** (grocery and spares too, once per shop; the shop pays nothing). **Hardware shops** added the same way as phone shops (Doors & building supply). Costs section corrected: WhatsApp service messages charged after 1,000/month since 1 Oct 2026; Paynow EcoCash/OneMoney 2.5% (Zolile approved) |
| 30 Nov | **Phone shops** (Zolile approved): new shop kind; phone searches ask one budget question, then show people's cards (max 5) plus one photo-free list of phone shops. **Contacting a shop costs the buyer 1 credit** (once per shop; the shop pays nothing). **Ask all shops** sends the request to up to 10 phone shops, which reply in one message; replies are free to read |
| 28 Nov | **21 grocery products loaded** (PR-003 to PR-023) with photos Zolile supplied, hosted in `public/demo/pr-*.jpg` (served at /img/). Names match exactly what each photo shows; where the size isn't visible the name has no size. RabRoy and Baker's Inn photos were cropped to one product |
| 25 Nov | **Ratings belong to the seller's profile** (stars and swaps add up across all their listings, so a new listing keeps the seller's reputation). Sellers get **⭐ Ask for rating** (My posts → listing, and after *Mark as sold*); the buyer gets the star question; **one request per swap**; only real swaps can be rated. The buyer's thank-you was dropped to save a message. Sellers are told after every swap to ask for a rating. Found 25 Nov: 3 real swaps, 0 ratings, because nobody was ever asked |
| 25 Nov | **"Still available?"**: items are checked 14 days after listing (or the last "yes"): *Still for sale / New price / It's sold*. No answer in 3 days → paused with a *Resume* button. Goes through the update template if the seller has been quiet |
| 25 Nov | **Help desk:** menu row *💬 Talk to a person* (or type SUPPORT): the question goes to `SUPPORT_PHONE` (defaults to the admin phone until a support number is chosen); answer with **REPLY 0771234567 text**; max 5 requests a day per person |
| 25 Nov | Sign-up choice is now **I'm buying / I'm selling / I own a shop** ("Both" removed); shop owners go straight into the shop application |
| 25 Nov | **24-hour window handled:** any free-form message to someone who hasn't written in 23+ hours (or that Meta rejects with error 131047) is **held**, and the approved utility template `scoutly_update_waiting` ("Hi {{1}}, you have a new update waiting on Scoutly", quick reply **Show me**) is sent at most once a day. When they tap it or write anything, held messages are delivered ("While you were away"). Held messages are kept 7 days. Template name/language: Railway variables `WA_UPDATE_TEMPLATE` (default `scoutly_update_waiting`) and `WA_TEMPLATE_LANG` (default `en`). Template submitted 25 Nov, in review |
| 25 Nov | STATS shows **WhatsApp messages this month / 1,000 free** (and templates); admin warned at 800 and 1,000. Payment method added in Meta (25 Nov) |
| 25 Nov | **Database heartbeat** every 6 hours (Supabase free projects pause after a quiet week). Note: the free plan keeps **no backups** |
| 25 Nov | Admin **BAN / UNBAN 077…** (hides their listings and shop prices; they get a "suspended" note once a day) and **PAUSE / RESUME O-512** (owner is told and can't undo it). Posts now stay open **30 days**. One shop with a price → *Shop details* opens it directly |
| 25 Nov | New item listings go into the Marketplace straight away (no admin approval); the seller's confirmation says so; listings **with photos are shown first**, and the photo step says photos come first |
| 25 Nov | **Scoutly Marketplace** (browse inside the bot): main-menu row and MARKET/BROWSE. Items only (no services, no medicines), live listings only, person's own town first with *Browse anywhere*. Category list shows only categories with listings, with counts; each page is one carousel of 9 listings plus a *See more* card; *I'm interested* uses the normal credit swap. Later: seller view counts, paid featured spots |
| 25 Nov | Chat links are plain WhatsApp links with a short pre-typed **"Hi from Scoutly"** (`wa.me/<number>?text=Hi%20from%20Scoutly`) in swaps, shop details and ads. The Railway short links (`/c/…`) are retired because they showed "medidrop-production". A branded domain (e.g. scoutly.co.zw) is the planned upgrade. **From now on every fix needs Zolile's approval before it's built** |
| 25 Nov | **Ready-made price list** (text only, no Excel for now): shops pick *Grocery* or *Car spares* when applying; on approval and whenever they type PRICES they get their list as `Product = price` lines (last prices pre-filled, 40 per message). They copy it, fill prices for what they sell, leave the rest blank and send it back. "Ask sellers too" hidden on grocery comparisons |
| 25 Nov | Fixes from Zolile's phone test: shop name and hours asked separately; brackets stripped from product names; prices for products not yet listed are **held and go live automatically** when the admin adds the product; missing sizes get a "please add the size" reply; grocery/spares searches with no prices say "No shop has sent a price yet" and **Alert me** fires when a price goes live |
| 24 Nov | Shops give an **area only** (CBD / suburbs / outside Bulawayo), never a street address, so no location leaks |
| 24 Nov | **Shop price comparison built** for groceries and motor spares (see section 2). Shop contact is **free** for shoppers; shops are **free** at first (charge later for featured spots); shops' numbers are public with their consent |
| 23 Nov | Search understands **brands** (Nike, Adidas, Samsung, HP, Defy, Hisense…), **singular/plural** (shoe = shoes) and **typos** (niker → Nike, samsang → Samsung), so most searches skip the category question |
| 23 Nov | No "anything else?" after every step; greetings like *hie, hey, howzit, good morning* open the menu; listing examples match the chosen category; short chat links (`/c/<code>`) instead of long wa.me links; unclear searches ask **one** category question (no item-or-service step) |
| 22 Nov | Search fixes from Joshua's test: local car words (fuel saver, ex-Jap, Aqua…), short natural question when unclear, branded category card instead of "No photo yet", **photo required for cars and houses**, cars need year + mileage, seller badges reworded, seller town always shown, 0-credit warning up front, honest "1 match so far" wording, STATS lists searches the bot didn't understand |
| 22 Nov | **Free credits never carry over**: each week free credits reset to 3; bought credits are kept |
| 22 Nov | "How it works" rewritten to explain credits clearly; sign-up consent, rules and How it works state that numbers are shared **only when both people agree** |
| 21 Nov | **Price comparison stays core.** Plan: shops upload prices; Scoutly owns one photo per product; start with one category |

## 5. Next (agreed or proposed, not yet built)

1. **WhatsApp message templates**: "new match", "someone wants what you offer" (utility), and "Scoutly is live" (marketing). Needed for alerts outside the 24-hour window; submit in WhatsApp Manager.
2. **Daily keep-awake check**, so the free Supabase project isn't paused after a quiet week.
3. **Posts open for 30 days** (instead of 7) to support the "sign up now, get matched later" plan.
4. **Admin tools:** unmet demand (searches with no match, by category and town), help desk ("talk to a person" plus `REPLY`), `BAN`/`PAUSE`, money alerts, a morning summary, stuck swaps.
5. **"Still available?" check** for sellers every 14 days (Yes / New price / Sold); pause the listing if there's no reply in 3 days.
6. **Reminder to list** for people who chose "Both" but haven't listed anything.
7. **Growth:** a status share card for sellers, referral credits (both get 2), founding-seller badge plus credits, and admin "list for a seller".
8. **Price comparison for shops:**
   - 🏪 business accounts and a spreadsheet or typed price upload.
   - A Scoutly-owned product list with one photo per product.
   - A "Compare prices" view: cheapest first, showing "updated X days ago".
   - A Monday reminder to shops; stale prices get a warning and are then hidden.
   - Start with one category (recommended: building materials). Greens could be the first grocery feed, with permission.
9. **Video ads:** MP4 up to 16 MB and about 30 seconds; raise the bucket limit. Check whether Meta allows mixing video and photo cards in one carousel.
10. **Pre-filled Click-to-WhatsApp ads**, recording which ad each user came from.
11. **Haiku 5.5** for messy free text (about $0.10 / $0.50 per million tokens input/output, checked Nov 2026).

**Premium ideas** (not decided): buyer "first look" (an early window on new listings), price check with a 🔥 good-deal badge, nearest-first by suburb, more open posts, a verified-only filter. For sellers: boost/featured, more listings, paid verification, stats.

## 6. Go-live checklist

- [x] Real number registered and working
- [x] Supabase connected (data and photos survive redeploys)
- [x] Demo data off on the live bot
- [ ] `ADMIN_PHONE` set to Zolile's personal number *(to confirm)*
- [ ] Payment method added in Meta WhatsApp Manager (needed for templates)
- [ ] Real $1 credit purchase tested end to end
- [ ] Templates built and approved
- [ ] 10 friends do a full run (post, list, swap, rate)
- [ ] Scoutly Facebook Page linked to the WhatsApp number (helps name approval and ads)
- [ ] **POTRAZ** data-controller registration checked (Cyber and Data Protection Act). Confirm with POTRAZ or a lawyer
- [ ] **MCAZ:** confirm pharmacies may take orders through a matching service before opening the medicines category
- [ ] Seed supply: one city (Bulawayo), 3–4 categories, about 10+ listings each, before paid ads

## 7. What testing has taught us

- **21 Nov, voice-note feedback:** sign-up length is acceptable, but search needed too many messages (fixed with one-message search). Speed is what keeps people.
- **21 Nov:** a fridge listed under Furniture didn't match a fridge search under Appliances (fixed with keyword matching across categories).
- **20 Nov:** one tester stopped at the **required profile photo**. Watch this drop-off. The fallback option is to require the photo only when someone first lists something.
- Real users so far: Zolile, Joshua (profile "Crownpoint"), Courage (stopped at the photo step).

## 8. Costs (check before quoting; prices change)

- **WhatsApp** (Zimbabwe = Rest of Africa; checked 29 Nov 2026): since 1 Oct 2026 **service messages are free only for the first 1,000 a month per number**, then charged (about $0.004 each, third-party rate card, unverified on Meta's own card). Utility templates are charged even inside the 24-hour window (about $0.004); marketing about $0.0225. Click-to-WhatsApp ad chats get a free window.
- **Supabase Free:** 500 MB database, 1 GB storage, 5 GB egress. Pauses after a week of no activity.
- **Railway:** shared Greens service; check the real bill.
- **Paynow** (Paynow fees page, 29 Nov 2026): **EcoCash and OneMoney 2.5%**, Visa/Mastercard 3.5% + 50c, VPayments 1% + 50c. Scoutly absorbs the fee. Don't offer cards on bundles under $5 (the 50c would eat the $1 bundle).
- **Per paid swap** (2 credits ≈ $0.84): about $0.74 left after Paynow (~2c) and WhatsApp messages (~8c).

## 9. Related projects (in the other Claude project, "WhatsApp Based Health App")

- **MediDrop:** a WhatsApp pharmacy delivery service (a 50/50 venture with a partner). Branch `main` of the same repo. If Scoutly and MediDrop both deal with medicines, keep them separate: Scoutly only matchmakes with licensed pharmacies.
- **Greens:** a WhatsApp shopping bot demo for Greens supermarket. Branch `greens`. It shares the Railway service and Meta app with Scoutly, and its demo is currently down while the service runs the `scoutly` branch.
