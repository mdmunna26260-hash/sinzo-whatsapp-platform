# Deployment Guide — SINZO WhatsApp Commerce & Marketing Platform

Target: a single small VPS (2 vCPU / 4 GB RAM / 40 GB SSD is comfortable; 1 vCPU / 2 GB works).
Stack: Node 20+, PostgreSQL 14+, Nginx, systemd. No Docker required, no Redis required.

---

## 1. Architecture

```
                    ┌───────────────────────────────────────────┐
 WhatsApp  ────────▶│  Transport adapter (Baileys │ Cloud API)  │
 (device or Cloud)  └───────────────────┬───────────────────────┘
                                        │  AdapterEvent (message / status / qr)
                                        ▼
                            ┌───────────────────────┐
                            │  Message parser       │
                            │  Intent detection     │  bn / banglish / en
                            └───────────┬───────────┘
                                        ▼
              ┌──────────────────────── Business logic ───────────────────────┐
              │ Customer service · Conversation service · Product service     │
              │ Size recommendation · Order service · Opt-out service         │
              └───────────────────────────┬───────────────────────────────────┘
                                          ▼
                            ┌─────────────────────────┐
                            │  Response generator     │
                            └────────────┬────────────┘
                                         ▼
                            ┌─────────────────────────┐
                            │  OutboundJob queue (DB) │  ◀── campaigns enqueue here too
                            └────────────┬────────────┘
                                         ▼
                            ┌─────────────────────────┐
                            │  Worker process         │  rate limit · retry · delivery state
                            └────────────┬────────────┘
                                         ▼
                                  WhatsApp adapter
```

Two processes run in production:

| Process | Command | Responsibility |
|---|---|---|
| **web** | `npm start` | Dashboard + API. Holds the WhatsApp socket, enqueues jobs. Never sends in a request. |
| **worker** | `npm run worker` | Drains `OutboundJob`, enforces rate limits, runs due campaigns, refreshes analytics. |

The transport is the only WhatsApp-aware layer. `src/lib/whatsapp/types.ts` defines
`WhatsAppAdapter`; CRM, product, order, campaign and dashboard code never import Baileys
or the Cloud API directly. Swapping providers means adding one file.

---

## 2. Server preparation

```bash
# Node 20 LTS
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs postgresql postgresql-contrib nginx git

# Database
sudo -u postgres psql <<'SQL'
CREATE USER sinzo WITH PASSWORD 'use-a-strong-password';
CREATE DATABASE sinzo_wa OWNER sinzo;
SQL

# Application user + directory
sudo useradd -m -s /bin/bash sinzo
sudo mkdir -p /var/www/sinzo-wa && sudo chown sinzo:sinzo /var/www/sinzo-wa
```

## 3. Install the application

```bash
sudo -u sinzo -i
cd /var/www/sinzo-wa
git clone <your-repo> .        # or rsync the project directory

cp .env.example .env
openssl rand -base64 48        # -> AUTH_SECRET
openssl rand -base64 48        # -> ENCRYPTION_KEY
nano .env                      # set DATABASE_URL, APP_URL, both secrets

npm ci
npm run db:push                # or: npx prisma migrate deploy
npm run build
npm run seed:admin -- --email owner@sinzo.com --password 'strong password'
npm run sync:products          # pulls the live SINZO catalog
```

> `ENCRYPTION_KEY` encrypts the WhatsApp session and Cloud API tokens at rest.
> Changing it invalidates the linked device — you would need to scan the QR again.

## 4. systemd services

`/etc/systemd/system/sinzo-web.service`

```ini
[Unit]
Description=SINZO WhatsApp Platform (web)
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
User=sinzo
WorkingDirectory=/var/www/sinzo-wa
Environment=NODE_ENV=production
Environment=PORT=3000
ExecStart=/usr/bin/npm start
Restart=always
RestartSec=5
StandardOutput=append:/var/log/sinzo/web.log
StandardError=append:/var/log/sinzo/web.log
# Hardening
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/var/www/sinzo-wa/data /var/www/sinzo-wa/.next /var/log/sinzo

[Install]
WantedBy=multi-user.target
```

`/etc/systemd/system/sinzo-worker.service`

```ini
[Unit]
Description=SINZO WhatsApp Platform (outbound worker)
After=network.target postgresql.service sinzo-web.service

[Service]
Type=simple
User=sinzo
WorkingDirectory=/var/www/sinzo-wa
Environment=NODE_ENV=production
ExecStart=/usr/bin/npm run worker
Restart=always
RestartSec=10
StandardOutput=append:/var/log/sinzo/worker.log
StandardError=append:/var/log/sinzo/worker.log

[Install]
WantedBy=multi-user.target
```

```bash
sudo mkdir -p /var/log/sinzo && sudo chown sinzo:sinzo /var/log/sinzo
sudo systemctl daemon-reload
sudo systemctl enable --now sinzo-web sinzo-worker
sudo systemctl status sinzo-web sinzo-worker
```

> Run **exactly one** worker unless you are scaling deliberately. Job claiming uses
> `FOR UPDATE SKIP LOCKED`, so multiple workers are safe, but each one gets its own
> share of the global rate limit.
>
> In production the web process does **not** start an inline worker — it expects the
> `sinzo-worker` service. In development both run in one process. Override with
> `INLINE_WORKER=true|false` if you want a single-process deployment on a tiny VPS
> (acceptable, but a stuck send then blocks the dashboard's event loop briefly).

## 5. Nginx + TLS

```nginx
server {
    listen 80;
    server_name wa.yourdomain.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name wa.yourdomain.com;

    ssl_certificate     /etc/letsencrypt/live/wa.yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/wa.yourdomain.com/privkey.pem;

    client_max_body_size 25m;   # campaign media uploads

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }

    # Server-Sent Events for live dashboard updates
    location /api/events {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Connection '';
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }
}
```

```bash
sudo certbot --nginx -d wa.yourdomain.com
```

`X-Forwarded-For` matters: login throttling and audit logs use the client IP.

## 6. Connecting WhatsApp

### Option A — QR device linking (default, no Meta account needed)
1. Sign in to the dashboard → **WhatsApp**.
2. Click **Connect with QR**, scan from WhatsApp → Linked devices.
3. Status turns **CONNECTED**. The encrypted session is stored in `WhatsAppSession`
   and restored automatically on restart, with exponential-backoff reconnection.

### Option B — Meta WhatsApp Cloud API (official)
1. **WhatsApp → Use official API**, enter Phone Number ID, WABA ID, access token and a
   verify token you invent.
2. In Meta → WhatsApp → Configuration, set:
   - Callback URL: `https://wa.yourdomain.com/api/whatsapp/webhook`
   - Verify token: the value you entered
   - Subscribe to `messages` and `message_status`.
3. Marketing sends on the Cloud API must use **pre-approved templates**. Create the
   template in Meta, then reference it from Templates in the dashboard.

Both providers implement the same adapter, so conversations, campaigns and analytics
behave identically.

## 7. Product data source

By default the platform reads the live SINZO storefront (`SINZO_SITE_URL`) to build the
catalog, cached in Postgres and refreshed every 6 hours (or on demand from **Products →
Sync from website**).

When your internal API is ready, set `SINZO_API_URL` and `SINZO_API_KEY`. The sync layer
prefers it automatically. Expected shape (`GET {SINZO_API_URL}/products`, bearer auth):

```jsonc
[{
  "externalId": "sku-123",
  "slug": "full-white-baggy",
  "name": "FULL WHITE BAGGY",
  "description": "…",
  "sku": "SZ-FWB",
  "category": "STRIGHT FIT",
  "categorySlug": "stright-fit",
  "price": 900,
  "comparePrice": 1300,
  "stock": 47,
  "url": "https://sinzooffcial.com/products/full-white-baggy",
  "images":   [{ "url": "https://…", "alt": "", "color": "white" }],
  "variants": [{ "externalId": "v1", "size": "30", "color": "white", "stock": 9, "price": 900, "imageUrl": null }],
  "sizeChart": { "imageUrl": "https://…", "chartUrl": null, "html": null, "guideText": null }
}]
```

Only the source file changes — `src/lib/products/source.ts` — nothing else.

## 8. Health, monitoring, backup

```bash
curl -s https://wa.yourdomain.com/health | jq
```

```jsonc
{
  "status": "ok",                      // ok | degraded | unhealthy (503)
  "checks": { "application": "ok", "database": "ok",
              "whatsapp": "CONNECTED", "worker": "running" },
  "queue":  { "pending": 0, "processing": 0, "failed": 0 },
  "lastSync": "2026-09-12T10:00:00.000Z",
  "responseTimeMs": 12
}
```

Point UptimeRobot / Better Stack at `/health` and alert on non-200.

Nightly backup (`/etc/cron.daily/sinzo-backup`):

```bash
#!/bin/bash
set -e
DEST=/var/backups/sinzo
mkdir -p "$DEST"
sudo -u postgres pg_dump sinzo_wa | gzip > "$DEST/db-$(date +%F).sql.gz"
tar czf "$DEST/media-$(date +%F).tar.gz" -C /var/www/sinzo-wa data
find "$DEST" -mtime +14 -delete
```

Back up `.env` separately and offline — without `ENCRYPTION_KEY` the database backup
cannot decrypt the WhatsApp session.

Logs are structured JSON (pino). `journalctl -u sinzo-web -f` or tail the log files;
application errors are additionally persisted to the `ErrorLog` table and surfaced in
the dashboard.

## 9. Updating

```bash
sudo -u sinzo -i
cd /var/www/sinzo-wa
git pull
npm ci
npm run db:push
npm run build
exit
sudo systemctl restart sinzo-web sinzo-worker
```

Restarting is safe mid-campaign: in-flight jobs stay `PROCESSING` and are reclaimed by
the worker after 120 seconds, and idempotency keys prevent double sends.

## 10. Operational safety

- **Rate limits.** Global cap in Settings (`maxOutboundPerMinute`, default 15/min) applies
  to bot replies and campaigns together. Per-campaign throttle applies on top. Start low
  on a new number and increase gradually.
- **Opt-out.** `STOP`, `UNSUBSCRIBE`, `বন্ধ করুন` and variants immediately set `optedOut`,
  write an `OptOut` row, tag the customer and confirm to them. Opted-out contacts are
  excluded from marketing by default and cannot be re-included without explicitly
  unchecking the exclusion, which is logged in the audit trail.
- **Marketing vs transactional.** Order updates and customer-initiated answers are
  `SERVICE`/`TRANSACTIONAL` and bypass marketing frequency caps. Promotional sends are
  `MARKETING` and always honour opt-outs and the minimum gap.
- **Consent.** Only message people who gave you their number for this purpose. Imported
  lists must have a lawful basis. Do not use this software to bypass WhatsApp limits,
  rotate numbers to evade bans, or send unsolicited bulk messages — that violates the
  WhatsApp Business Messaging Policy and will get the number banned.
- **Never disable the safety check.** It shows the exact recipient count, exclusions and
  warnings before a single message leaves.

## 11. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| QR never appears | Check `WA_SESSION_DIR` is writable; look for `whatsapp` errors in the web log. |
| Disconnected after restart | `ENCRYPTION_KEY` changed → re-link the device. |
| Campaign stuck at QUEUED | Worker not running: `systemctl status sinzo-worker`. |
| Messages sending slowly | Expected — global rate limit + per-campaign throttle. Raise in Settings. |
| `/health` returns 503 | Database unreachable, or WhatsApp disconnected; the JSON names the failing check. |
| Products missing | `npm run sync:products`; check `SyncRun` rows and `SINZO_API_URL` if configured. |
| `Too many requests` on login | 8 attempts / 5 minutes per IP. Wait, or check that Nginx forwards the real IP. |

---

## 12. Vercel deployment (dashboard-only)

The project is deployed at **https://sinzo-whatsapp-platform.vercel.app**
from `mdmunna26260-hash/sinzo-whatsapp-platform` (auto-deploys on push to `main`).

### What works on Vercel
Dashboard UI, all REST APIs, authentication, product catalog and sync, CRM,
contact import, campaign creation and analytics, and the Meta Cloud API webhook.

### What does NOT work on Vercel

| Feature | Why |
|---|---|
| **Baileys QR device linking** | Serverless functions are short-lived and cannot hold the persistent WebSocket a linked device requires. The socket dies when the function returns. |
| **Continuous outbound worker** | There is no long-running process. `/api/cron/worker` drains the queue on a schedule instead — **daily** on Hobby, up to every minute on Pro. |
| **Local media storage** | `MEDIA_DIR` points at `/tmp`, which is ephemeral and per-instance. Inbound customer media will not persist; use object storage (S3/R2/Blob) for production. |
| **In-process SSE liveness** | Live dashboard updates degrade to polling across instances. |

**Consequence:** to actually send and receive WhatsApp messages via QR linking,
run the VPS deployment in sections 2–11. A practical hybrid is Vercel for the
dashboard plus a small VPS running `npm run worker` and the WhatsApp connection,
both pointed at the same PostgreSQL database.

### Required setup

1. **Database — CONFIGURED.** Neon project `sinzo` (`aws-ap-southeast-1`,
   PostgreSQL 18), database **`sinzo_wa`**.

   > The same Neon project also holds `neondb`, which is the **live SINZO
   > storefront database** (orders, customers, tracking events). The WhatsApp
   > platform deliberately uses a **separate database** on the same endpoint so
   > the two schemas never collide. Never point `prisma db push` at `neondb`.

   Serverless needs pooling (already applied):

   ```
   postgresql://USER:PASS@HOST/DB?sslmode=require&pgbouncer=true&connection_limit=1
   ```

2. **Migrate and seed** (from a machine with the URL exported):

   ```bash
   DATABASE_URL="…" npm run db:push
   DATABASE_URL="…" npm run seed:admin -- --email you@sinzo.com --password '…'
   DATABASE_URL="…" npm run sync:products
   ```

3. **Redeploy** so functions pick up the new environment variables.

### Environment variables already configured

`AUTH_SECRET` and `ENCRYPTION_KEY` were generated fresh for production (they are
**not** the development values). Also set: `SINZO_SITE_URL`, `SINZO_API_URL`,
`SINZO_API_KEY`, `AI_PROVIDER`, `AI_API_KEY`, `LOG_LEVEL`, `WA_SESSION_DIR`,
`MEDIA_DIR`, `INLINE_WORKER=false`, `CRON_SECRET`.

> `ENCRYPTION_KEY` differs between the VPS and Vercel deployments. A WhatsApp
> session linked under one key cannot be decrypted by the other — keep one
> canonical key per environment and back it up.

---

## Website-Connected Campaigns

The campaign audience builder reads the SINZO storefront database directly, so
admins never export/re-import a CSV just to reach existing customers.

### Databases

| Database | Role | Access |
|---|---|---|
| `neondb` | SINZO ecommerce — source of truth for customers, orders, products | **READ ONLY** |
| `sinzo_wa` | WhatsApp CRM — source of truth for conversations, messages, campaigns | read/write |

`COMMERCE_DATABASE_URL` points at `neondb`. `src/lib/commerce/gateway.ts` rejects
any statement that is not a plain read, so the live storefront can never be
written to by this application.

### Sync

    npm run sync:commerce

Projects website customers and order lines into the CRM as `Customer` +
`PurchaseFact` rows. It is an upsert keyed on the external id, so re-running is
safe and never duplicates. The worker also runs it automatically every ~30 min.

Phone numbers are normalised (`01712345678` → `8801712345678`) before matching,
so a website customer and an existing WhatsApp contact merge into one record
instead of becoming duplicates. Existing conversations, tags, opt-out status and
campaign history are preserved.

### Audience rules

Rules are a JSON tree of `AND`/`OR`/`NOT` groups compiled to a single indexed
SQL query — customers are never loaded into Node to be filtered. The safety
floor (`status = ACTIVE`, `optedOut = false`) is ANDed on unconditionally and
cannot be overridden by any rule combination.

### Attribution

Campaign links are rewritten to `/r/<token>`. The token is opaque — no phone
number or customer id appears in a public URL. On click it redirects to the
product page with `utm_campaign` + `sinzo_ref`. Orders are matched back either
by that token in the order's attribution blob (high confidence) or by a
click-then-order match on the same phone within 72h (medium confidence).
Orders that cannot be reliably tied to a campaign are left unattributed —
revenue is never guessed.

### WhatsApp eligibility

Every contact carries a reachability status:

| Status | Meaning | In campaigns |
|---|---|---|
| `WHATSAPP_ELIGIBLE` | provider confirmed the number is on WhatsApp | sent |
| `UNKNOWN` | not checked yet, or the provider could not answer | sent (attempted) |
| `NOT_ON_WHATSAPP` | provider confirmed there is no WhatsApp account | **excluded** |
| `INVALID` | fails phone normalisation | **excluded** |
| `OPTED_OUT` | consent withdrawn | **excluded** |

`OPTED_OUT` is *derived* from `Customer.optedOut`, not stored in the enum
column, so consent has exactly one source of truth and a later reachability
check can never overwrite an opt-out.

`UNKNOWN` is deliberately sendable: most providers cannot pre-verify every
number, and skipping unchecked contacts would silently shrink the audience. A
provider that fails or is offline yields `UNKNOWN`, never `NOT_ON_WHATSAPP` —
wrongly flagging a real customer would exclude them from all future campaigns.

Status is learned three ways:
1. **Bulk check** — `POST /api/eligibility/check` (Customers → "Check WhatsApp"),
   paced at ~350ms per number, skips contacts checked in the last 30 days.
2. **Send outcome** — a successful send marks the number reachable; a provider
   error such as "not-registered" marks it `NOT_ON_WHATSAPP`.
3. **Import/sync** — numbers that fail normalisation never create a contact.

The exclusion is enforced in the audience where-clause *and* again at send time
in `materializeCampaign`, so a status change between preview and send is caught.

Note: the Cloud API has no contact-verification endpoint, so it always returns
`UNKNOWN` from a pre-check and only learns from real send results.
