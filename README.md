# ClassyMail

**An AI inbox organizer for Gmail.** ClassyMail syncs your mail, classifies every message with Gemini, extracts the details that matter (dates, deadlines, meeting links, a one-line summary) and surfaces it all on a dashboard, in a daily digest and through MCP tools for AI assistants.

<!-- TODO: add screenshots to docs/screenshots/ (dashboard, board, status page) and embed them here. -->

## Why / what it does

An inbox is a to-do list nobody agreed to. ClassyMail turns it into something you can act on: what needs a reply, what is scheduled, what is just a receipt or a newsletter, and what you can ignore. It runs locally for a single user, keeps all data in a SQLite file you own, and stays inside Gemini's free tier through batching, a cheap rule-based pre-filter and a shared daily request budget.

## Features

- **AI classification** into ten categories (Important, Action needed, Meeting, Updates, Receipts, Spam, Social, Newsletters, Promotions, Other), with sentiment, confidence and tags.
- **Structured extraction:** organization, topic, event time, deadline, meeting link and a one-line summary, validated with Zod before anything is stored.
- **Cheap pre-filter:** Gmail promotion/social labels and known noreply senders are classified without calling the model; anything containing urgent signals (invoice, deadline, meeting, security alert, ...) always goes to Gemini.
- **Board:** a kanban view that groups related emails into cards by organization and topic, with manual stage moves, tags and notes.
- **Daily digest:** a Markdown summary on the dashboard that is also emailed to you every evening, with a deterministic fallback if Gemini is unavailable.
- **Dashboard:** KPIs, upcoming meetings, 14-day volume chart, per-category breakdown, sync history and Gemini usage on a status page.
- **Sync:** polling every 15 minutes plus optional real-time Gmail push through Pub/Sub.
- **Webhooks:** outgoing, HMAC-signed, SSRF-guarded and retried, fired when a tag is applied (n8n, Slack, Discord, ...); incoming, to tag an email or trigger a sync.
- **MCP server** (8 tools) for Claude Desktop, Claude Code and others, plus a REST/OpenAPI bridge through mcpo for Open WebUI.
- **Reliability:** batched requests, retry with backoff, a fallback model, prompt-injection guards (untrusted email text is delimited and meeting links are verified against the email body), a cross-process job lease and a daily request cap.

Categories are defined in one place, `lib/categories.ts`; edit that file to change the defaults. Free-form tags can be added from the UI, MCP or incoming webhooks.

## Architecture

```mermaid
flowchart LR
    Gmail[(Gmail API)]
    PubSub[Google Pub/Sub]
    Worker["Worker (node-cron)<br/>sync every 15 min, daily digest,<br/>push watch renewal"]
    Push["POST /api/webhooks/gmail"]
    Sync["Sync + classify job<br/>(lease-guarded)"]
    Pre["Rule-based pre-filter"]
    Gemini["Gemini classifier<br/>batched, schema-validated,<br/>fallback model"]
    DB[("SQLite via Prisma")]
    Web["Next.js dashboard<br/>(App Router, server actions)"]
    MCP["MCP server (stdio)"]
    Mcpo["mcpo (REST/OpenAPI)"]
    Hooks["Outgoing webhooks<br/>(n8n, Slack, ...)"]

    Gmail -- "history poll" --> Worker
    Gmail -- "new mail notification" --> PubSub --> Push
    Worker --> Sync
    Push --> Sync
    Sync -- "fetch messages" --> Gmail
    Sync --> Pre
    Pre -- "bulk mail" --> DB
    Pre -- "everything else" --> Gemini --> DB
    Worker -- "daily digest" --> Gemini
    Worker -- "email digest" --> Gmail
    DB --> Web
    DB --> MCP --> Mcpo
    DB -- "tag applied" --> Hooks
```

Everything runs on one machine. The web app, the worker and the MCP server are separate processes that share the SQLite file; a database lease (`JobLock`) stops them from syncing or classifying at the same time, and the daily Gemini budget is stored in the database so it is shared as well.

## Tech stack

- **App:** Next.js 16 (App Router, server actions), React 19, TypeScript, Tailwind CSS, shadcn/ui, Recharts
- **Data:** Prisma 7 with SQLite (`better-sqlite3` adapter)
- **AI:** `@google/genai` (Gemini / Gemma models, structured JSON output validated with Zod)
- **Email:** `googleapis` (Gmail API, OAuth 2.0, Pub/Sub push)
- **Integrations:** Model Context Protocol SDK, mcpo, HMAC-signed webhooks
- **Scheduling:** `node-cron`
- **Quality:** Vitest, ESLint, `tsc`

## Getting started

### Prerequisites

- Node.js 20 or newer and npm
- A Google account and a Google Cloud project (free) with the Gmail API enabled
- A Gemini API key from https://aistudio.google.com/apikey (free tier is enough)
- Optional: [uv](https://docs.astral.sh/uv/) for mcpo, and a tunnel (cloudflared or ngrok) for real-time push

### Install

```bash
npm install                 # also runs `prisma generate`
cp .env.example .env        # then fill it in (see below)
npx prisma migrate deploy   # creates dev.db
```

Generate the secrets:

```bash
openssl rand -base64 32     # ENCRYPTION_KEY
openssl rand -hex 32        # INCOMING_WEBHOOK_TOKEN
openssl rand -hex 24        # GMAIL_PUSH_TOKEN and MCPO_API_KEY
```

### Environment variables

Copy `.env.example` to `.env` (never commit it). The important ones:

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | yes | SQLite file, default `file:./dev.db` |
| `APP_URL` | yes | URL the app listens on, default `http://localhost:3000` |
| `APP_TIMEZONE` | no | IANA time zone for digests and date parsing, default `UTC` |
| `ENCRYPTION_KEY` | yes | 32 bytes, base64. Encrypts the stored Gmail tokens (AES-256-GCM) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | yes | OAuth client (Web application) from Google Cloud Console |
| `GEMINI_API_KEY` | yes | Gemini API key |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | no | Primary model and the model used when it is overloaded or out of quota |
| `GEMINI_RPM`, `GEMINI_DAILY_LIMIT`, `CLASSIFY_BATCH_SIZE` | no | Rate limit, daily request cap (shared by all processes) and emails per request |
| `INCOMING_WEBHOOK_TOKEN` | yes | Bearer token for `POST /api/webhooks/incoming` |
| `SYNC_CRON`, `DIGEST_CRON`, `DIGEST_EMAIL_TO`, `INITIAL_SYNC_DAYS` | no | Scheduler settings and where the digest is sent |
| `GMAIL_UNITS_PER_SEC` | no | Gmail API quota units this app may spend per second |
| `APP_PASSWORD`, `REQUIRE_PASSWORD_LOCALLY`, `SESSION_EPOCH` | no | Password protection for tunnel access and session invalidation |
| `PUBLIC_URL`, `GMAIL_PUBSUB_TOPIC`, `GMAIL_PUSH_TOKEN` | no | Real-time Gmail push (see below) |
| `ALLOW_PRIVATE_WEBHOOKS` | no | Allow outgoing webhooks to LAN addresses (SSRF guard is on by default) |
| `MCPO_API_KEY`, `MCPO_PORT` | no | API key and port for the mcpo REST bridge |

### Google Cloud (Gmail API)

1. Create a project at https://console.cloud.google.com and enable the **Gmail API**.
2. In **OAuth consent screen**, choose External with Testing status, and add your own Gmail as a **test user**.
3. In **Credentials**, create an OAuth client ID of type **Web application**.
   - Authorized redirect URI: `http://localhost:3000/api/auth/google/callback`
   - Put the ID and secret in `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`.
4. Run the app, open **Settings**, click **Connect Gmail**, and accept the "unverified app" warning (it is your own app).

> While the consent screen is in *Testing*, Google expires refresh tokens after **7 days**, so you will need to reconnect weekly. Publishing the consent screen avoids that and is fine for personal use.
> If connecting fails with "no refresh token", revoke the app at https://myaccount.google.com/permissions and connect again.

### Gemini and how classification works

- A rule-based pre-filter classifies obvious promotions, social notifications and newsletters without calling Gemini. Anything that mentions urgent or actionable words (invoice, deadline, meeting, security alert, ...) always goes to the model.
- The rest is classified in batches of `CLASSIFY_BATCH_SIZE` with temperature 0 and a JSON response schema; results are validated with Zod and bad entries are retried or marked failed individually.
- When the daily cap is hit, the remaining emails stay *pending* and are picked up the next day.

### Run

```bash
npm run dev:all     # Next.js dev server (http://localhost:3000, bound to 127.0.0.1 only) + background worker
# or separately:
npm run dev
npm run worker
```

The worker runs these jobs (times are in `APP_TIMEZONE`):

| Job | Schedule | Env var |
|---|---|---|
| Sync + classify | every 15 min | `SYNC_CRON` |
| Daily digest (dashboard + email) | 20:00 | `DIGEST_CRON` |
| Renew Gmail push watch | hourly | |

To run a single job by hand: `npm run worker -- --once sync|digest|watch`. The first sync imports the last `INITIAL_SYNC_DAYS` days.

#### Run in the background (macOS)

Runs the web app (production build) and the worker as launchd services that start at login and restart if they crash.

```bash
npm run service:install     # build + install + start
npm run service:status      # running? + HTTP check
npm run service:logs        # follow logs (~/Library/Logs/classymail)
npm run service:restart     # rebuild + restart after code or .env changes
npm run service:uninstall   # stop and remove
```

Stop the services before using `npm run dev:all`, since both use port 3000.

## Real-time Gmail push (optional)

Polling covers everything. Push only makes new mail show up within seconds.

1. Expose the **production** build, never the dev server. The dev server serves unauthenticated endpoints (`/_next/mcp`, `/__nextjs_*`) before `proxy.ts` runs. In a terminal run `npm run build && npm start` (listens on `127.0.0.1:3000`), then start a tunnel to it (see [Tunnel setup](#tunnel-setup)) and set `PUBLIC_URL`. `npm run dev` logs a warning if `PUBLIC_URL` is set.
2. In GCP, go to **Pub/Sub** and create a topic, e.g. `classymail-gmail`. Set `GMAIL_PUBSUB_TOPIC=projects/<project>/topics/classymail-gmail`.
3. On that topic, grant **Pub/Sub Publisher** to `gmail-api-push@system.gserviceaccount.com`.
4. Create a **push subscription** to:
   `<PUBLIC_URL>/api/webhooks/gmail?token=<GMAIL_PUSH_TOKEN>`
5. In **Settings**, click **Start push**. The worker renews the watch before it expires (Gmail watches last about 7 days).

### Tunnel setup

`APP_URL` must use the port Next actually listens on (default 3000). If Next picks another port because 3000 is busy, the Host allowlist answers `421`. Free the port, or start with `PORT=<n>` and set `APP_URL=http://localhost:<n>` to match.

**Push only (recommended).** Expose just the Gmail webhook. Put this in `~/.cloudflared/config.yml` (named tunnel):

```yaml
tunnel: <TUNNEL_ID>
credentials-file: ~/.cloudflared/<TUNNEL_ID>.json
ingress:
  - hostname: classymail.example.com
    path: ^/api/webhooks/gmail$
    service: http://127.0.0.1:3000
  - service: http_status:404
```

**Optional: also expose the UI** (requires `APP_PASSWORD`; remote visitors sign in at `/login`):

```yaml
ingress:
  - hostname: classymail.example.com
    service: http://127.0.0.1:3000
  - service: http_status:404
```

Do **not** rewrite the Host header (`ngrok --host-header=rewrite`, cloudflared `httpHostHeader`). The Host allowlist needs the original public host to recognise the request as remote.

## Webhooks

### Outgoing (fired when a tag is applied)

Add webhooks in **Settings → Outgoing webhooks**.
- **Filter:** `*`, or comma-separated tags/categories such as `action-needed, receipt, follow-up`.
- **Targets:** private/LAN addresses are blocked unless `ALLOW_PRIVATE_WEBHOOKS=true`. Set that to reach a local n8n.

```
POST <your url>
Content-Type: application/json
X-ClassyMail-Event: email.tagged
X-ClassyMail-Delivery: <uuid>
X-ClassyMail-Timestamp: <unix seconds>
X-ClassyMail-Signature: sha256=<hex HMAC-SHA256(secret, timestamp + "." + rawBody)>

{ "event": "email.tagged", "deliveredAt": "...", "tags": ["action-needed"],
  "email": { "id", "gmailId", "subject", "from", "company", "role", "category", "sentiment",
             "eventAt", "deadline", "meetingLink", "summary", "allTags", "receivedAt" } }
```

Each delivery is retried up to 3 times on network errors or 5xx responses, and every delivery is logged in Settings.

To verify a delivery in Node:

```js
const expected = "sha256=" + crypto.createHmac("sha256", SECRET).update(`${ts}.${rawBody}`).digest("hex");
```

### Incoming

```bash
# tag an email
curl -X POST http://localhost:3000/api/webhooks/incoming \
  -H "Authorization: Bearer $INCOMING_WEBHOOK_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"tag","emailId":"<id>","tags":["follow-up"]}'
# remove tags:  add "remove": true      use "gmailId" instead of "emailId" if you prefer

# sync + classify now
curl -X POST http://localhost:3000/api/webhooks/incoming \
  -H "Authorization: Bearer $INCOMING_WEBHOOK_TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"sync"}'

# re-classify one email
  -d '{"action":"classify","emailId":"<id>"}'
```

## MCP + mcpo

```bash
npm run mcp     # stdio MCP server
npm run mcpo    # REST/OpenAPI proxy on :8000 (needs `uv`: curl -LsSf https://astral.sh/uv/install.sh | sh)
```

Tools: `search_emails`, `get_email`, `list_cards`, `upcoming_events`, `get_daily_summary`, `tag_email`, `sync_now`, `inbox_stats`.

See [docs/mcp.md](docs/mcp.md) for Claude Desktop / Claude Code config, Open WebUI and example curl calls.

## Testing

```bash
npm test            # vitest (unit tests, no network or Gmail/Gemini access needed)
npm run typecheck   # tsc --noEmit
npm run lint        # eslint
npm run build       # production build
```

The Gemini and Gmail clients are mocked in the unit tests, which cover the classification schema and prompt, the pre-filter, retry and rate limiting, the sync pipeline, webhook signing and SSRF guard, the board logic, the digest and the MCP queries.

## Project structure

| Path | Contents |
|---|---|
| `app/` | Pages (dashboard, emails, board, summaries, status, settings), server actions (`app/actions.ts`), API routes |
| `components/` | App components and shadcn/ui primitives |
| `lib/gmail/` | OAuth, sync, push watch, send, quota handling |
| `lib/classify/` | Pre-filter, Gemini batch classifier, schema, limiter, retry, pipeline |
| `lib/applications/` | Board cards: grouping emails by organization and topic, stage rules (the Prisma model is named `Application` and keeps its original column names) |
| `lib/summary/` | Daily digest |
| `lib/webhooks/` | Dispatch, SSRF guard, signatures |
| `lib/categories.ts`, `lib/tags.ts`, `lib/jobs.ts` | Shared contracts: categories and stages, tags, the sync job and its lease |
| `mcp/` | MCP server and its queries |
| `worker/` | Cron jobs |
| `prisma/` | Schema and migrations |
| `docs/` | [MCP guide](docs/mcp.md) |

## Roadmap

- Runtime-editable categories and prompts from the Settings page
- Multiple accounts and a hosted multi-user mode
- Reply drafting and one-click archive/label actions back to Gmail
- Evaluation set to track classification accuracy across models and prompt versions

## Security / remote access

ClassyMail has no user accounts. It is built to run on `localhost` and, by default, trusts only requests that come straight from your own machine.

- **Loopback bind (the real boundary):** `npm run dev` and `npm start` bind to `127.0.0.1` (`-H 127.0.0.1`), so other machines on your Wi-Fi/LAN cannot connect at all. This is what makes "local" trustworthy. The header checks below (`Host`, `X-Forwarded-For`, ...) are secondary heuristics for telling tunnel traffic from direct traffic. They are spoofable by anyone who can reach the port, so do not bind to `0.0.0.0`.
- **Dev server:** never tunnel it (see Gmail push above). `experimental.mcpServer` is disabled in `next.config.ts`, but other dev-only endpoints still bypass `proxy.ts`.
- **Require a password locally too:** set `REQUIRE_PASSWORD_LOCALLY=true` (with `APP_PASSWORD`) to demand a sign-in for local requests as well.

- **Host allowlist (DNS rebinding):** `proxy.ts` answers `421` unless the `Host` header is `localhost`, `127.0.0.1` or `[::1]` on the `APP_URL` port, or the host of `PUBLIC_URL`.
- **CSRF:** non-GET requests are rejected with `403` when `Sec-Fetch-Site: cross-site` is sent or when `Origin` does not match `Host`. JSON endpoints also require `Content-Type: application/json` (`415` otherwise).
- **Tunnels (cloudflared / ngrok):** a request is treated as remote when it uses the `PUBLIC_URL` host or carries `cf-connecting-ip`, `ngrok-*`, `Forwarded` or a non-loopback `X-Forwarded-For`. Remote requests need to sign in at `/login` with `APP_PASSWORD` (12+ characters). They get a 30-day `cm_session` cookie (httpOnly, SameSite=Lax, Secure over https). **If `APP_PASSWORD` is unset, every remote request is denied.**
- **Always reachable remotely:** only `POST /api/webhooks/gmail` (`?token=`) and `POST /api/webhooks/incoming` (Bearer token), which authenticate themselves. Everything else, including `/api/auth/google/*`, needs the session. Server actions re-check this themselves.
- **Outgoing webhooks (SSRF):** the destination address is vetted at connect time, so DNS rebinding cannot reach loopback, link-local or private ranges. Set `ALLOW_PRIVATE_WEBHOOKS=true` to target LAN services.
- An `APP_PASSWORD` shorter than 12 characters is treated as unset. Failed logins wait about 500 ms, and after 10 failures within 15 minutes logins are refused for 15 minutes (in memory, reset on restart). Still use a long random password (`openssl rand -base64 18`).
- Changing `APP_PASSWORD` signs everyone out. So does bumping `SESSION_EPOCH` (default `1`) in `.env` and restarting, which is handy if a session cookie may have leaked.
