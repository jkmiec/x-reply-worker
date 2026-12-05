# x-reply-worker

A **drafts-only X (Twitter) reply assistant** that runs as a single Cloudflare Worker with a D1 database. It connects one or more X accounts via OAuth 2.0 (PKCE), polls mentions on a cron schedule, classifies each incoming reply, drafts a short response from per-persona templates, and sends only high-confidence drafts to a human review queue. **It never posts**: `postReply()` throws and `/api/post` returns 403.

It was built by a Grok Bot agent for a small multi-account social workflow and is published as a reference for safe, human-gated reply automation.

## What it does
- **OAuth per account:** `GET /oauth/start/<persona>?token=...` starts an X OAuth 2.0 PKCE flow for that persona; the callback stores the refresh token in D1 (`oauth`), never logs or returns it, and checks the connected username against the persona's expected handle. Pending PKCE state lives in `oauth_pending` and expires after 30 minutes.
- **Cron polling:** an optional cron trigger (commented out in `wrangler.toml`, plus `POLL_ENABLED=1`) polls mentions per persona, using a `since_id` cursor stored in D1 (`cursors`). Capped leftovers are retried next run.
- **Dedup table:** each incoming reply id is written to `seen` with `INSERT OR IGNORE`, so a reply is drafted once. Own posts and retweets are skipped.
- **Classify + draft:** a rule-based classifier (spam, negative, emoji-only, question, compliment, short) assigns a category and base confidence; templates are picked deterministically from the reply id. Output rules block links, hashtags, @mentions and any mention of AI, and (for the `news` persona) clock times.
- **Confidence threshold:** only drafts with confidence >= `CONF_THRESHOLD` (default 0.7) are sent to the review queue; others are stored as `below_threshold` or `skipped`. `DRAFT_CAP` limits drafts per run.
- **Review hand-off:** approved-for-review drafts are POSTed to a review service through a Cloudflare service binding (`REVIEW_DESK`). A human decides; nothing here posts.

## How it fits a team of Grok Bot agents
A social agent owns this Worker's API (`/api/run`, `/api/drafts`, `/api/runs`), a review agent/dashboard surfaces drafts, and the owner clicks approve. Where Grok / Grok Bot is used: the Worker itself has **no LLM calls**; replies come from templates and regex rules. The agents that wrote, tested and operate it are Grok Bot agents, and the draft-only gate is the safety contract between them and the human.

## Architecture
```
X mentions API --(cron / POST /api/run)--> classify --> draft --> confidence >= threshold? --yes--> review service (service binding)
        ^                                     |                                |no
   OAuth refresh tokens (D1: oauth)      dedup (D1: seen)               D1: drafts (below_threshold/skipped)
```
D1 tables (`schema.sql`): `seen`, `drafts`, `oauth`, `oauth_pending`, `runs`, `cursors`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/oauth/start/<persona>` | token | begin OAuth for a persona (`?json=1` returns the URL) |
| GET | `/oauth/callback` | state | OAuth callback |
| GET | `/api/health` | Bearer | version, `posting_enabled`, threshold, personas |
| GET | `/api/oauth/status` | Bearer | per-persona connection status |
| GET | `/api/oauth/test/<persona>` | Bearer | read-only check (users/me, mentions) |
| POST | `/api/run` | Bearer | manual draft pass (`?dry=1` skips the review hand-off) |
| GET | `/api/drafts`, `/api/runs` | Bearer | recent drafts and run logs |
| any | `/api/post` | n/a | always 403: posting is disabled |

## Setup
Requires Node 20+ and a Cloudflare account (free plan is enough for D1 + Workers).
```bash
npm test                                   # offline tests with an in-memory D1 shim
npx wrangler d1 create x-reply-poster      # put the printed id in wrangler.toml
npx wrangler d1 execute x-reply-poster --remote --file=schema.sql
npx wrangler secret put TOKEN              # admin bearer token
npx wrangler secret put X_CLIENT_ID
npx wrangler secret put X_CLIENT_SECRET
npx wrangler secret put RD_TOKEN           # only if you use the review service
npx wrangler deploy
```
Create an X developer app with OAuth 2.0 (confidential client) and add `https://<your-worker>.workers.dev/oauth/callback` as a callback URL. Scopes requested: `tweet.read tweet.write users.read offline.access` (the Worker still does not post). Then open `/oauth/start/<persona>?token=<TOKEN>` while signed in to the matching X account.

## Configuration
- `PERSONAS` in `worker.js`: persona key -> `handle` and reply templates. Edit these placeholders (`example_a`, `example_news`, ...).
- `wrangler.toml` vars: `POST_ENABLED` (keep `"0"`), `REVIEW_SEND`, `CONF_THRESHOLD`, `POLL_ENABLED`, `POLL_PERSONAS`, `DRAFT_CAP`.
- To enable polling: set `POLL_ENABLED = "1"`, uncomment `[triggers]` (15-minute cron by default), redeploy, then confirm `/api/health` shows `posting_enabled: false`.
- The `REVIEW_DESK` service binding is optional; remove it and `REVIEW_SEND` if you have no review service.
- Secrets: see `.dev.vars.example` / `.env.example`. Never commit real values.

## License
MIT. See `LICENSE`.
