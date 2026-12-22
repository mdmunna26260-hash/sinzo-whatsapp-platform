# SINZO WhatsApp Commerce & Marketing Platform

A production WhatsApp business system for [sinzooffcial.com](https://sinzooffcial.com):
an automated sales assistant that answers customers in Bangla, Banglish and English from
the **live product catalog**, plus a full broadcast-marketing suite with contact imports,
segmentation, scheduling, delivery analytics and opt-out handling.

Not a chatbot demo. Every answer about price, stock, size or an order is read from the
database — nothing is hardcoded and nothing is invented.

---

## Highlights

**Customer-facing bot**
- Device linking by QR (Baileys) **or** the official Meta Cloud API — same behaviour either way
- Encrypted, persistent sessions with automatic reconnect and backoff
- Intent detection for Bangla (`দাম কত`), Banglish (`ei pant tar dam koto`), English and mixed text — rule + fuzzy, works with **no API key**
- Optional Gemini-assisted replies: the bot first builds a deterministic answer from verified catalog/order/settings data, then Gemini may rephrase it; numeric/URL anchors are checked and any failure falls back to the original reply
- Product replies with image, price, compare-at price, colors and **only in-stock sizes**
- **Product-specific size chart images**, not one generic chart
- Size recommendation from height/weight that **never recommends an unavailable size** — it names the ideal size, says it is unavailable, and lists what is actually in stock
- Order lookup and tracking, delivery/payment/return answers from configurable settings
- Human handover: any conversation flips to `HUMAN` mode and the bot goes silent there

**Marketing**
- CSV/XLSX contact import with normalization (BD numbers → E.164), validation, dedup and a preview summary before anything is written — importing never sends a message; marketing consent must be explicitly attested and unconsented contacts are excluded from marketing broadcasts
- Permanent contact database with tags, segments and interest tracking
- Campaign builder: text / image / video / link, `{{variables}}` with safe fallbacks, WhatsApp-style live preview
- Scheduling in Asia/Dhaka with recurrence safeguards and a minimum gap per contact
- Background queue — campaigns never run inside a web request — with pause / resume / cancel
- Delivery tracking: sent, delivered, read, replied, failed, opted-out, with reply detection that reopens the conversation
- Opt-out engine (`STOP`, `UNSUBSCRIBE`, `বন্ধ করুন`) honoured automatically; "exclude opted-out" is on by default
- Pre-launch safety check showing exact recipient counts and warnings before sending

**Admin dashboard** — Dashboard · WhatsApp · Conversations · Customers · Products ·
Orders · Campaigns · Contact import · Automation · Settings. Dark premium UI, live SSE
updates, responsive to mobile.

---

## Stack

Next.js 15 (App Router) · React 19 · TypeScript (strict) · PostgreSQL · Prisma 6 ·
Baileys · Meta Cloud API · pino · Vitest. No Redis, no Docker, no paid services required.

## Quick start

```bash
cp .env.example .env          # set DATABASE_URL, AUTH_SECRET, ENCRYPTION_KEY
npm install
npm run db:push
npm run seed:admin -- --email owner@sinzo.com --password 'strong password'
npm run sync:products         # pull the live SINZO catalog

npm run dev                   # dashboard  → http://localhost:3000
npm run worker                # second terminal — outbound queue
```

Optional: `npm run seed:demo` adds sample customers, conversations, orders and one
completed campaign so the dashboard is explorable without a linked phone. Products are
never faked — they always come from the real store.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Development server |
| `npm run build` / `npm start` | Production build / serve |
| `npm run worker` | Outbound queue worker (required in production) |
| `npm run db:push` / `db:migrate` | Apply schema |
| `npm run seed:admin` | Create or reset a dashboard user |
| `npm run sync:products` | Sync the catalog now |
| `npm run seed:demo [-- --reset]` | Demo CRM data |
| `npm test` | 78 unit + integration tests |

## Project layout

```
prisma/schema.prisma          30 models — catalog, CRM, conversations, orders, campaigns, queue
src/lib/
  whatsapp/                   transport: types (the adapter seam), baileys, cloud, manager, media
  products/                   source (API or storefront), sync, service, size-recommendation
  bot/                        intent, conversation-service, responder, ai, engine, settings
  marketing/                  queue, worker, contacts, segments, campaigns
  server/                     bootstrap (wiring + shutdown), api (route wrapper)
src/app/api/                  33 routes — REST, SSE, webhook, /health
src/app/(admin)/              dashboard pages
scripts/                      worker, create-admin, sync-products, seed-demo
tests/                        phone, intent, size recommendation, personalization, crypto, integration
```

**Swapping the WhatsApp provider** means implementing `WhatsAppAdapter` in
`src/lib/whatsapp/types.ts`. Nothing in CRM, products, orders, campaigns or the dashboard
imports a provider SDK.

**Swapping the product source** means implementing `ProductSource` in
`src/lib/products/source.ts`. Set `SINZO_API_URL` + `SINZO_API_KEY` and the internal API
is used instead of the storefront parser.

## Testing

```bash
npm test
```

Covers phone normalization, Bangla/Banglish/English intent detection, the size
recommendation engine (including the out-of-stock path), campaign variable rendering,
encryption round-trips, and end-to-end flows against a real PostgreSQL database:
inbound → intent → response, opt-out, dedup/idempotency, queue claiming and retries.

## Health

`GET /health` returns application, database, WhatsApp and worker status, queue depth and
the last catalog sync — 200 when ok or degraded, 503 when unhealthy.

## Responsible use

This platform is built for consented, policy-compliant business messaging. Opt-out is
honoured automatically, rate limits are enforced globally, marketing is separated from
transactional messaging, and every send is audited. Do not use it to send unsolicited
bulk messages or to work around WhatsApp's limits or bans.

See **DEPLOYMENT.md** for VPS setup, systemd units, Nginx/TLS, Cloud API webhooks,
backups and troubleshooting.

For Vercel deployments, set `CRON_SECRET` and `WA_CLOUD_APP_SECRET` (Meta App Secret).
The configured queue cron runs every minute and therefore requires a Vercel plan that
supports per-minute schedules; otherwise use the VPS worker. Cloud API webhook POSTs
are HMAC-verified and rejected until `WA_CLOUD_APP_SECRET` is configured.
