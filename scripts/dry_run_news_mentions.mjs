#!/usr/bin/env node
// Read-only dry run: uses the already-deployed GET /api/oauth/test/news (3 X reads:
// users/me, mentions, recent posts). Drafts locally. Does not push to review desk,
// does not deploy, and does not print tokens.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { draftReply, newsCopyBlockReason, skipIncoming } from "../worker.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "dry_run_drafts.json");
const HOST = process.env.X_REPLY_HOST || "https://x-reply-poster.example.workers.dev";

function token() {
  if (process.env.X_REPLY_ADMIN_TOKEN) return process.env.X_REPLY_ADMIN_TOKEN.trim();
  return readFileSync(join(ROOT, ".secrets/token.txt"), "utf8").trim();
}

async function main() {
  const auth = token();
  if (!auth) {
    console.error("missing admin token file");
    process.exit(2);
  }
  const res = await fetch(HOST + "/api/oauth/test/news", {
    headers: { authorization: "Bearer " + auth },
  });
  const body = await res.json().catch(() => ({}));
  // Never log tokens or raw authorization. Only counters and public mention fields.
  const mentions = body.mentions?.sample || [];
  const results = mentions.map((m) => {
    const row = {
      persona: "news",
      id: m.id,
      author: m.author,
      text: m.text,
      parent: m.conversation_id || m.id,
    };
    const skip = skipIncoming(row);
    if (skip) {
      return { id: m.id, author: m.author, incoming: m.text, status: "skipped", why: skip, draft: null };
    }
    const d = draftReply("news", row);
    const th = 0.7;
    const status = !d.draft || d.conf === 0 ? "skipped" : d.conf >= th ? "draft" : "below_threshold";
    const block = d.draft ? newsCopyBlockReason(d.draft) : null;
    return {
      id: m.id,
      author: m.author,
      incoming: m.text,
      created_at: m.created_at || null,
      category: d.cat,
      confidence: d.conf,
      status,
      draft: d.draft,
      why: d.why,
      copy_block: block,
    };
  });
  const report = {
    at: new Date().toISOString(),
    source: "live-mentions-readonly + local-draft",
    endpoint: "/api/oauth/test/news",
    ok: body.ok === true,
    http_status: res.status,
    handle_match: body.handle_match ?? null,
    me_username: body.me?.username || null,
    mentions_ok: body.mentions?.ok ?? null,
    mentions_status: body.mentions?.status ?? null,
    fetched: mentions.length,
    drafted: results.filter((r) => r.draft && r.status === "draft").length,
    below_threshold: results.filter((r) => r.status === "below_threshold").length,
    skipped: results.filter((r) => r.status === "skipped").length,
    review_desk_pushed: 0,
    posting_enabled: body.posting_enabled === true,
    drafts_only: body.drafts_only !== false,
    note: "Read-only. Drafts written locally. Nothing was sent to review desk or posted to X.",
    results,
  };
  writeFileSync(OUT, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ wrote: OUT, fetched: report.fetched, drafted: report.drafted, skipped: report.skipped, below_threshold: report.below_threshold, ok: report.ok, handle: report.me_username }, null, 2));
}

main().catch((err) => {
  console.error("dry run failed:", err?.message || String(err));
  process.exit(1);
});
