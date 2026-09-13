# Website-Connected Campaign Upgrade — Implementation Plan

## Audit findings (what already exists — do not rebuild)

| Area | Status |
|---|---|
| Campaign model, statuses, wizard-less creator | EXISTS (`Campaign`, `CampaignMessage`, `CampaignAnalytics`) |
| Queue + worker + idempotency + retry/backoff | EXISTS (`OutboundJob`, `src/lib/marketing/queue.ts`) |
| Pause / resume / cancel | EXISTS (`campaigns.ts`) |
| Scheduling + Asia/Dhaka + recurrence guard | EXISTS (`runDueCampaigns`) |
| Opt-out (STOP/বন্ধ করুন) + exclude-by-default | EXISTS (`OptOut`, `excludeOptedOut`) |
| Personalization variables + fallbacks | EXISTS (`renderTemplate`) |
| Templates, media library, CSV/XLSX import | EXISTS |
| Safety check before launch | EXISTS (`campaignSafetyCheck`) |
| Delivery tracking / analytics refresh | EXISTS |
| Basic segmentation | EXISTS but **CRM-local only** (`segments.ts`, 98 lines, flat filter) |

**Gap = the whole "website-connected" half.** Segmentation today only sees customers who
already messaged on WhatsApp. It cannot see website buyers, order history, purchased
product/size/color/category, spend, or recency.

## Two databases (confirmed by inspection)

| | DB | Role |
|---|---|---|
| Ecommerce | `neondb` | **source of truth**: Customer(48) Order(25) OrderItem(29) Product(13) ProductVariant(54) Category(6) AbandonedCheckout(50) |
| CRM | `sinzo_wa` | **source of truth**: conversations, messages, campaigns, opt-out |

They are separate → §30 requires a *controlled synchronization mechanism*, read-only
towards the ecommerce DB. `neondb` is the LIVE storefront: **read-only, never write.**

### Key schema facts found
- `Order.customerId` → all 25 orders linked (0 orphans). Good.
- `Order.status`: CONFIRMED 22 / SHIPPED 1 / PENDING 1 / CANCELLED 1. "Completed" = CONFIRMED|SHIPPED|DELIVERED.
- `Order.area`: `INSIDE_DHAKA` (15) / `OUTSIDE_DHAKA` (10) → powers location rules.
- `OrderItem.variant` holds the size string ("XL", "30", "38"); `variantId` → `ProductVariant(size,color)`.
- **Phone formats differ**: ecommerce stores `01982076812`, CRM stores `8801982076812`.
  Every match MUST go through `normalizePhone()`.
- `Order.attribution` is a free-text JSON column → usable for campaign attribution.

## Design

### 1. Read-only commerce gateway
`COMMERCE_DATABASE_URL` (new env, optional). A second PrismaClient bound to `neondb`
via `$queryRaw` only — no models, no writes. If unset, everything degrades to CRM-local
behaviour so nothing breaks.

### 2. Sync projection (not a duplicate database)
Copy only the *facts needed for segmentation* into CRM:
- extend `Customer`: `externalId`, `lastOrderAt`, `area`, `sourceSystem`
- new `PurchaseFact`: one row per OrderItem — productExternalId, title, category,
  size, color, qty, price, orderedAt, orderCode, orderStatus.

Rationale for §30: audience filtering must run as one indexed SQL query (§29). Joining
across two Postgres servers per preview is impossible. We copy facts, not the schema;
ecommerce stays source of truth and re-sync overwrites.

### 3. Rule builder
JSON tree with `AND`/`OR`/`NOT` + leaf conditions compiled to a Prisma where-clause:
`ordered, never_ordered, repeat, recency, product, category, size, color, location,
spend, order_count, tag, opted_out`. Always force-AND the safety floor
(`status=ACTIVE`, `optedOut=false`, valid phone) so §14 cannot be overridden.

### 4. Audience preview
`POST /api/audiences/preview` → matching, excluded breakdown (opted-out / invalid /
blocked), final eligible, plus a sample list. Never auto-sends.

### 5. Saved audiences
`SavedAudience` model, rules stored as JSON → recomputed live (§6).

### 6. Attribution
`/r/:token` redirect endpoint → records `CampaignClick`, forwards to product URL with
`utm_source=whatsapp&utm_campaign=<id>`. Token is opaque (no phone in URL, §21).
Order match = ecommerce order whose `attribution` contains the campaign id, or
phone+time-window fallback, only counted when reliable.

## Order of work
1. Schema additions + `db push`
2. Commerce gateway + sync service + `npm run sync:commerce`
3. Rule compiler + preview API (+ unit tests)
4. Saved audiences API
5. Campaign wizard UI + audience builder UI
6. Customer history panel
7. Click tracking + order attribution + analytics
8. Verify, deploy
