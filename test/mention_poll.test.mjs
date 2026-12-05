import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import worker, {
  draftReply,
  newsCopyBlockReason,
  isRetweet,
  isOwnPost,
  skipIncoming,
  mentionsPath,
  parseMentions,
  idCmp,
  getCursor,
  run,
  postReply,
} from "../worker.js";
import { openMemDB, d1FromSqlite } from "./d1_mem.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NEWS_SELF = { id: "42", username: "example_news" };

function makeEnv(overrides = {}) {
  const db = openMemDB();
  const rdCalls = [];
  const env = {
    DB: d1FromSqlite(db),
    TOKEN: "test-token",
    POST_ENABLED: "0",
    REVIEW_SEND: "0",
    CONF_THRESHOLD: "0.7",
    POLL_ENABLED: "0",
    POLL_PERSONAS: "news",
    DRAFT_CAP: "10",
    RD_TOKEN: "rd-test",
    X_CLIENT_ID: "cid",
    X_CLIENT_SECRET: "csecret",
    REVIEW_DESK: {
      fetch: async (url, init) => {
        rdCalls.push({ url, method: init?.method, body: init?.body, headers: init?.headers });
        return new Response(JSON.stringify({ id: "qd-test-" + (rdCalls.length) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    },
    ...overrides,
  };
  env._db = db;
  env._rdCalls = rdCalls;
  return env;
}

async function seedNewsOauth(env, { uid = "42", username = "example_news" } = {}) {
  const expires = new Date(Date.now() + 3600_000).toISOString();
  await env.DB.prepare(
    "INSERT INTO oauth(persona,access_token,refresh_token,expires_at,scope,x_user_id,x_username,connected,updated_at) VALUES(?,?,?,?,?,?,?,?,?)"
  )
    .bind("news", "access-news", "refresh-news", expires, "tweet.read tweet.write users.read offline.access", uid, username, 1, new Date().toISOString())
    .run();
}

function installFetch(handler) {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => handler(String(url), init);
  return () => {
    globalThis.fetch = orig;
  };
}

function tweet({ id, author_id, text, username, referenced_tweets, conversation_id }) {
  return {
    id: String(id),
    author_id: String(author_id),
    text,
    created_at: "2026-11-21T20:00:00.000Z",
    conversation_id: conversation_id || String(id),
    referenced_tweets: referenced_tweets || [],
    _username: username,
  };
}

function mentionsJson(tweets) {
  const users = [];
  const seen = new Set();
  for (const t of tweets) {
    if (t.author_id && t._username && !seen.has(t.author_id)) {
      seen.add(t.author_id);
      users.push({ id: t.author_id, username: t._username });
    }
  }
  return { data: tweets.map(({ _username, ...t }) => t), includes: { users } };
}

async function authFetch(env, path, { method = "GET", body } = {}) {
  const url = "https://x-reply-poster.example.workers.dev" + path;
  const init = {
    method,
    headers: { authorization: "Bearer " + env.TOKEN, "content-type": "application/json" },
  };
  if (body != null) init.body = typeof body === "string" ? body : JSON.stringify(body);
  return worker.fetch(new Request(url, init), env);
}

test("news drafts stay on-brand: no hashtags, AI, clock times, or @mentions", () => {
  for (let i = 0; i < 80; i++) {
    const d = draftReply("news", { id: String(i), text: "love this rundown 🔥" });
    assert.ok(d.draft, "expected a compliment draft for id " + i);
    assert.equal(newsCopyBlockReason(d.draft), null, d.draft);
    assert.ok(!/#/.test(d.draft));
    assert.ok(!/@/.test(d.draft));
    assert.ok(!/\bAI\b/i.test(d.draft));
    assert.ok(!/\d{1,2}:\d{2}/.test(d.draft));
    assert.ok(!/\b\d{1,2}\s*(am|pm)\b/i.test(d.draft));
  }
});

test("newsCopyBlockReason flags clock times, hashtags, and AI wording", () => {
  assert.equal(newsCopyBlockReason("See you at 5 pm 🎮"), "clock time");
  assert.equal(newsCopyBlockReason("Trailer drops at 21:00"), "clock time");
  assert.equal(newsCopyBlockReason("Tonight at midnight"), "clock time");
  assert.equal(newsCopyBlockReason("More at 9 AM PT"), "clock time");
  assert.equal(newsCopyBlockReason("Love this #News6"), "hashtag");
  assert.equal(newsCopyBlockReason("Made with AI tools"), "AI disclosure/mention");
  assert.equal(newsCopyBlockReason("Appreciate you 🎮"), null);
});

test("skipIncoming flags own posts and retweets", () => {
  assert.equal(isOwnPost({ author_id: "42", author: "example_news" }, NEWS_SELF), true);
  assert.equal(isOwnPost({ author_id: "7", author: "vicefan" }, NEWS_SELF), false);
  assert.equal(isRetweet({ referenced_tweets: [{ type: "retweeted", id: "1" }] }), true);
  assert.equal(isRetweet({ text: "RT @someone: trailer looks sick" }), true);
  assert.equal(isRetweet({ text: "that trailer looks sick", referenced_tweets: [] }), false);
  assert.equal(skipIncoming({ persona: "news", author: "example_news", text: "thanks" }), "own_post");
  assert.equal(skipIncoming({ persona: "news", author: "vicefan", text: "RT @rockstar: hi" }), "retweet");
});

test("mentionsPath includes since_id and parseMentions tags skips", () => {
  const path = mentionsPath("42", "1980000000000000100");
  assert.match(path, /\/users\/42\/mentions/);
  assert.match(path, /since_id=1980000000000000100/);
  assert.match(path, /referenced_tweets/);
  const parsed = parseMentions(
    "news",
    mentionsJson([
      tweet({ id: "1", author_id: "42", username: "example_news", text: "our own post" }),
      tweet({
        id: "2",
        author_id: "8",
        username: "rtbot",
        text: "RT @vicefan: wow",
        referenced_tweets: [{ type: "retweeted", id: "9" }],
      }),
      tweet({ id: "3", author_id: "9", username: "vicefan", text: "love this 🔥" }),
    ]),
    NEWS_SELF
  );
  assert.equal(parsed[0].skip_reason, "own_post");
  assert.equal(parsed[1].skip_reason, "retweet");
  assert.equal(parsed[2].skip_reason, null);
  assert.equal(parsed[2].author, "vicefan");
  assert.equal(idCmp("2", "10") < 0, true);
});

test("fixture run drafts, dedups, logs /api/runs, and never posts", async () => {
  const env = makeEnv();
  const first = await run(env, "manual", { reviewSend: false });
  assert.equal(first.source, "fixtures");
  assert.equal(first.posting_enabled, false);
  assert.equal(first.review_send, false);
  assert.equal(first.fetched, 10);
  assert.equal(first.new, 9);
  assert.equal(first.to_review_desk, 0);
  const byId = Object.fromEntries(first.results.filter((r) => r.id).map((r) => [r.id, r]));
  assert.equal(byId["fx-t-2"].status, "skipped"); // spam
  assert.equal(byId["fx-k-2"].status, "skipped"); // negative
  assert.equal(byId["fx-k-1"].status, "below_threshold");
  assert.equal(byId["fx-g-2"].status, "skipped");
  assert.equal(byId["fx-g-2"].why, "own_post");
  assert.equal(byId["fx-g-1"].status, "review_not_sent");
  assert.ok(byId["fx-g-1"].draft);
  assert.equal(newsCopyBlockReason(byId["fx-g-1"].draft), null);
  assert.equal(first.results.filter((r) => r.dedup).length, 1);
  assert.equal(env._rdCalls.length, 0);

  const second = await run(env, "manual", { reviewSend: false });
  assert.equal(second.new, 0);
  assert.equal(second.drafted, 0);

  const runsRes = await authFetch(env, "/api/runs");
  assert.equal(runsRes.status, 200);
  const runs = await runsRes.json();
  assert.ok(Array.isArray(runs) && runs.length >= 2);
  assert.equal(runs[0].fetched, 10);
  assert.match(runs[0].source, /fixtures/);

  const postRes = await authFetch(env, "/api/post", { method: "POST" });
  assert.equal(postRes.status, 403);
  const postBody = await postRes.json();
  assert.match(postBody.error, /posting disabled/);
  await assert.rejects(() => postReply(), /posting disabled/);

  const health = await (await authFetch(env, "/api/health")).json();
  assert.equal(health.version, "x-reply-poster-v1.2");
  assert.equal(health.posting_enabled, false);
  assert.equal(health.drafts_only, true);
  assert.equal(health.poll_enabled, false);
  assert.deepEqual(health.poll_personas, ["news"]);
});

test("live news poll: mocks X mentions, skips junk, caps at 10, writes cursor, no review desk when dry", async () => {
  const env = makeEnv({ POLL_ENABLED: "1", REVIEW_SEND: "0" });
  await seedNewsOauth(env);

  const mixed = [
    tweet({ id: "1001", author_id: "42", username: "example_news", text: "Thanks for watching today's rundown" }),
    tweet({
      id: "1002",
      author_id: "80",
      username: "rtbot",
      text: "RT @vicefan: trailer is fire",
      referenced_tweets: [{ type: "retweeted", id: "50" }],
    }),
    tweet({ id: "1003", author_id: "81", username: "spam_acct", text: "Check out my page for a giveaway https://spam.example" }),
    tweet({ id: "1004", author_id: "82", username: "troll99", text: "this is fake and ugly" }),
    tweet({ id: "1005", author_id: "83", username: "curious", text: "When is the next rundown dropping?" }),
    tweet({ id: "1006", author_id: "84", username: "vicefan", text: "This rundown was so good, love this 🔥" }),
    tweet({ id: "1007", author_id: "85", username: "emoji_fan", text: "🔥🔥🔥" }),
  ];
  const compliments = [];
  for (let i = 0; i < 12; i++) {
    compliments.push(
      tweet({
        id: String(2000 + i),
        author_id: String(200 + i),
        username: "fan" + i,
        text: "Amazing rundown, love this " + i,
      })
    );
  }
  // Newest first, as the X API returns them.
  const all = [...mixed, ...compliments].sort((a, b) => idCmp(b.id, a.id));
  const paths = [];
  const restore = installFetch(async (url) => {
    paths.push(url);
    if (url.includes("/users/42/mentions")) {
      return new Response(JSON.stringify(mentionsJson(all)), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "unexpected " + url }), { status: 500 });
  });

  try {
    const result = await run(env, "test-dry", { reviewSend: false });
    assert.equal(result.source, "x-mentions");
    assert.equal(result.posting_enabled, false);
    assert.equal(result.to_review_desk, 0);
    assert.equal(env._rdCalls.length, 0);
    assert.ok(paths.some((u) => u.includes("/users/42/mentions") && !u.includes("since_id=")));

    const byId = Object.fromEntries(result.results.map((r) => [r.id, r]));
    assert.equal(byId["1001"].status, "skipped");
    assert.equal(byId["1001"].why, "own_post");
    assert.equal(byId["1002"].status, "skipped");
    assert.equal(byId["1003"].status, "skipped");
    assert.equal(byId["1004"].status, "skipped");
    assert.equal(byId["1005"].status, "below_threshold");
    assert.ok(byId["1006"].draft);
    assert.equal(byId["1006"].status, "review_not_sent");
    assert.equal(newsCopyBlockReason(byId["1006"].draft), null);
    assert.equal(byId["1007"].status, "review_not_sent");

    const reviewish = result.results.filter((r) => r.status === "review_not_sent");
    assert.equal(reviewish.length, 10);
    assert.ok(result.capped >= 1, "expected cap to leave leftover compliments");
    // Oldest-first: first review drafts are 1006, 1007, then 2000... so later compliments are capped.
    assert.equal(byId["2011"].status, "capped");

    const cursor = await getCursor(env, "news");
    // Cursor should be the last processed (not capped) id, so leftovers can retry.
    const processed = result.results.filter((r) => r.status && r.status !== "capped");
    const last = processed.map((r) => r.id).sort(idCmp).at(-1);
    assert.equal(cursor, last);
    assert.ok(idCmp(cursor, "2011") < 0);

    const seenCapped = await env.DB.prepare("SELECT reply_id FROM seen WHERE reply_id=?").bind("2011").first();
    assert.equal(seenCapped, null);
  } finally {
    restore();
  }

  // Second poll should send since_id and not re-draft processed mentions.
  const paths2 = [];
  const restore2 = installFetch(async (url) => {
    paths2.push(url);
    if (url.includes("/users/42/mentions")) {
      const leftover = mentionsJson(all.filter((t) => idCmp(t.id, "2010") > 0));
      return new Response(JSON.stringify(leftover), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  });
  try {
    const again = await run(env, "test-dry-2", { reviewSend: false });
    assert.ok(paths2.some((u) => /since_id=/.test(u)), paths2.join("\n"));
    const cappedNow = again.results.filter((r) => r.status === "review_not_sent");
    assert.ok(cappedNow.length >= 1);
    assert.ok(cappedNow.every((r) => idCmp(r.id, "2010") > 0));
  } finally {
    restore2();
  }
});

test("review desk payload matches POST /api/run shape when reviewSend is on", async () => {
  const env = makeEnv({ POLL_ENABLED: "1", REVIEW_SEND: "1" });
  await seedNewsOauth(env);
  const mentions = [
    tweet({ id: "3001", author_id: "84", username: "vicefan", text: "This rundown was so good, love this 🔥" }),
  ];
  const restore = installFetch(async (url) => {
    if (url.includes("/users/42/mentions")) {
      return new Response(JSON.stringify(mentionsJson(mentions)), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  });
  try {
    const result = await run(env, "manual", { reviewSend: true });
    assert.equal(result.to_review_desk, 1);
    assert.equal(env._rdCalls.length, 1);
    const call = env._rdCalls[0];
    assert.equal(call.method, "POST");
    assert.equal(call.url, "https://review-desk/api/item");
    const body = JSON.parse(call.body);
    assert.equal(body.bot, "x-reply");
    assert.equal(body.type, "x-reply");
    assert.equal(body.status, "pending");
    assert.match(body.title, /news → @vicefan/);
    assert.match(body.summary, /DRAFT ONLY/);
    assert.match(body.summary, /Needs the owner's click/);
    assert.equal(result.results[0].review_desk_id, "qd-test-1");
    assert.equal(result.posting_enabled, false);
  } finally {
    restore();
  }
});

test("cron stays no-op when POLL_ENABLED=0 even if news is connected", async () => {
  const env = makeEnv({ POLL_ENABLED: "0" });
  await seedNewsOauth(env);
  let fetches = 0;
  const restore = installFetch(async () => {
    fetches += 1;
    return new Response("{}", { status: 500 });
  });
  const pending = [];
  try {
    await worker.scheduled({}, env, { waitUntil: (p) => pending.push(p) });
    await Promise.all(pending);
  } finally {
    restore();
  }
  assert.equal(fetches, 0);
  assert.equal(env._rdCalls.length, 0);
  const runs = (await env.DB.prepare("SELECT * FROM runs ORDER BY id DESC LIMIT 1").all()).results;
  assert.equal(runs[0].source, "cron");
  assert.equal(runs[0].note, "POLL_ENABLED=0");
  assert.equal(runs[0].fetched, 0);
});

test("connected account with polling off does not enqueue fixture drafts", async () => {
  const env = makeEnv({ POLL_ENABLED: "0" });
  await seedNewsOauth(env);
  const result = await run(env, "manual", { reviewSend: true });
  assert.equal(result.source, "poll-disabled");
  assert.equal(result.fetched, 0);
  assert.equal(env._rdCalls.length, 0);
});

test("wrangler.toml keeps posting off and cron commented", () => {
  const toml = readFileSync(join(ROOT, "wrangler.toml"), "utf8");
  assert.match(toml, /POST_ENABLED\s*=\s*"0"/);
  assert.match(toml, /POLL_ENABLED\s*=\s*"0"/);
  assert.match(toml, /# \[triggers\]/);
  assert.match(toml, /# crons = \["\*\/15 \* \* \* \*"\]/);
  assert.ok(!/^\[triggers\]/m.test(toml), "cron trigger must stay commented until the owner approves a deploy");
});

test("empty mentions response drafts nothing and leaves cursor unchanged", async () => {
  const env = makeEnv({ POLL_ENABLED: "1", REVIEW_SEND: "1" });
  await seedNewsOauth(env);
  await env.DB.prepare(
    "INSERT INTO cursors(persona, since_id, updated_at) VALUES(?,?,?)"
  ).bind("news", "9000", new Date().toISOString()).run();
  const restore = installFetch(async (url) => {
    if (url.includes("/users/42/mentions")) {
      return new Response(JSON.stringify({ data: [], includes: { users: [] } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  });
  try {
    const result = await run(env, "empty", { reviewSend: true });
    assert.equal(result.source, "x-mentions");
    assert.equal(result.fetched, 0);
    assert.equal(result.results.length, 0);
    assert.equal(env._rdCalls.length, 0);
    assert.equal(await getCursor(env, "news"), "9000");
  } finally {
    restore();
  }
});

test("mentions API 500 after retry does not advance cursor or draft", async () => {
  const env = makeEnv({ POLL_ENABLED: "1", REVIEW_SEND: "1" });
  await seedNewsOauth(env);
  await env.DB.prepare(
    "INSERT INTO cursors(persona, since_id, updated_at) VALUES(?,?,?)"
  ).bind("news", "9000", new Date().toISOString()).run();
  let mentionsHits = 0;
  const restore = installFetch(async (url) => {
    if (url.includes("/users/42/mentions")) {
      mentionsHits += 1;
      return new Response(JSON.stringify({ title: "down" }), { status: 500 });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  });
  try {
    const result = await run(env, "api-500", { reviewSend: true });
    assert.equal(result.source, "x-mentions");
    assert.equal(result.fetched, 0);
    assert.equal(result.results.length, 0);
    assert.equal(env._rdCalls.length, 0);
    assert.equal(await getCursor(env, "news"), "9000");
    assert.equal(mentionsHits, 2, "xGet should retry once on 5xx");
  } finally {
    restore();
  }
});

test("mentions API 429 then 200 retries and drafts", async () => {
  const env = makeEnv({ POLL_ENABLED: "1", REVIEW_SEND: "0" });
  await seedNewsOauth(env);
  const mentions = [
    tweet({ id: "4101", author_id: "84", username: "vicefan", text: "This rundown was so good, love this 🔥" }),
  ];
  let mentionsHits = 0;
  const restore = installFetch(async (url) => {
    if (url.includes("/users/42/mentions")) {
      mentionsHits += 1;
      if (mentionsHits === 1) {
        return new Response(JSON.stringify({ title: "rate limited" }), { status: 429 });
      }
      return new Response(JSON.stringify(mentionsJson(mentions)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  });
  try {
    const result = await run(env, "api-429", { reviewSend: false });
    assert.equal(mentionsHits, 2);
    assert.equal(result.fetched, 1);
    assert.equal(result.results[0].status, "review_not_sent");
    assert.ok(result.results[0].draft);
    assert.equal(await getCursor(env, "news"), "4101");
  } finally {
    restore();
  }
});

test("review desk 500 leaves draft as review_not_sent and still advances cursor", async () => {
  const env = makeEnv({
    POLL_ENABLED: "1",
    REVIEW_SEND: "1",
    REVIEW_DESK: {
      fetch: async () => new Response("nope", { status: 500 }),
    },
  });
  // makeEnv spreads overrides last, but REVIEW_DESK in overrides replaces it — reattach _rdCalls
  env._rdCalls = [];
  const orig = env.REVIEW_DESK.fetch;
  env.REVIEW_DESK.fetch = async (url, init) => {
    env._rdCalls.push({ url, method: init?.method, body: init?.body });
    return orig(url, init);
  };
  await seedNewsOauth(env);
  const mentions = [
    tweet({ id: "5101", author_id: "84", username: "vicefan", text: "This rundown was so good, love this 🔥" }),
  ];
  const restore = installFetch(async (url) => {
    if (url.includes("/users/42/mentions")) {
      return new Response(JSON.stringify(mentionsJson(mentions)), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  });
  try {
    const result = await run(env, "rd-500", { reviewSend: true });
    assert.equal(result.to_review_desk, 0);
    assert.equal(result.results[0].status, "review_not_sent");
    assert.equal(result.results[0].review_desk_id, null);
    assert.equal(env._rdCalls.length, 1);
    assert.equal(await getCursor(env, "news"), "5101");
  } finally {
    restore();
  }
});

test("duplicate mention ids in one payload are drafted once", async () => {
  const env = makeEnv({ POLL_ENABLED: "1", REVIEW_SEND: "0" });
  await seedNewsOauth(env);
  const dup = tweet({ id: "6101", author_id: "84", username: "vicefan", text: "This rundown was so good, love this 🔥" });
  const restore = installFetch(async (url) => {
    if (url.includes("/users/42/mentions")) {
      return new Response(JSON.stringify(mentionsJson([dup, { ...dup }])), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
  });
  try {
    const result = await run(env, "dedup", { reviewSend: false });
    const drafted = result.results.filter((r) => r.status === "review_not_sent");
    const deduped = result.results.filter((r) => r.dedup);
    assert.equal(drafted.length, 1);
    assert.equal(deduped.length, 1);
  } finally {
    restore();
  }
});

