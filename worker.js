// X reply poster v1.2 — DRAFTS ONLY. Optional cron polls @example_news mentions and sends drafts to review desk.
// Posting is a disabled stub behind POST_ENABLED (default "0"); postReply always throws.
// Live mention polling stays off until POLL_ENABLED=1 and the owner approves a deploy with the cron trigger.
// OAuth 2.0 PKCE (confidential client) stores per-persona refresh tokens in D1 for future reads.
// Example personas (placeholders). Each persona maps to one X account connected via OAuth.
// Reply templates are picked deterministically from the incoming reply id. "{e}" is replaced by an emoji.
const PERSONAS = {
  persona_a: {
    handle: "example_a",
    emoji: ["🔥", "🙌", "😊", "✨"],
    thanks: ["Thank you {e}", "You're the best {e}", "Appreciate you {e}", "Love that {e}"],
    q: ["Good question, more on that soon {e}", "Stay tuned for that one {e}"],
    hype: ["Let's go {e}", "Big energy {e}"],
  },
  persona_b: {
    handle: "example_b",
    emoji: ["⚡", "🖤", "🔥", "🎸"],
    thanks: ["Thank you {e}", "Means a lot {e}", "You get it {e}", "Appreciate it {e}"],
    q: ["Good one, I'll share soon {e}", "More coming, promise {e}"],
    hype: ["Turn it up {e}", "Love the energy {e}"],
  },
  persona_c: {
    handle: "example_c",
    emoji: ["⚡", "🎧", "💜", "✨"],
    thanks: ["Thank you {e}", "So glad you like it {e}", "You made my day {e}", "Appreciate you {e}"],
    q: ["New stuff soon {e}", "Keep an eye out {e}"],
    hype: ["Volume up {e}", "That's the vibe {e}"],
  },
  persona_d: {
    handle: "example_d",
    emoji: ["🍸", "✨", "🔥"],
    thanks: ["Thank you {e}", "You're sweet {e}", "Appreciate you {e}", "Love that {e}"],
    q: ["Good one, more soon {e}", "I'll share that soon {e}"],
    hype: ["Cheers to that {e}", "That's the energy {e}"],
  },
  brand: {
    handle: "example_brand",
    emoji: ["⚡", "🎬", "🙌"],
    thanks: ["Thanks, glad it landed {e}", "Appreciate it {e}", "Thank you, more coming {e}"],
    q: ["Great question, we'll cover it in a post soon {e}", "Good one, adding it to our list {e}"],
    hype: ["Appreciate the energy {e}", "Love to hear it {e}"],
  },
  news: {
    handle: "example_news",
    // News-style channel: no hashtags, no mentions of AI, no clock times in drafts (enforced below).
    emoji: ["🎮", "📍", "🔥"],
    thanks: ["Appreciate you {e}", "Thanks for watching {e}", "Glad it helped {e}", "Good looking out {e}"],
    q: ["Good question, we'll cover that in the next roundup {e}", "Adding that to the list {e}"],
    hype: ["Let's go {e}", "That's the energy {e}"],
  },
};

const SCOPES = "tweet.read tweet.write users.read offline.access";
const REDIRECT_PATH = "/oauth/callback";
const SPAM =
  /(https?:\/\/|www\.|dm me|check (my|out my) (page|bio)|onlyfans|giveaway|crypto|bitcoin|forex|cash ?app|promo|follow back|\bf4f\b|sugar ?daddy|telegram|whatsapp)/i;
const NEG = /(\bugly\b|\bfake\b|\bbot\b|\bscam\b|trash|\bhate\b|stupid|\bbad\b|\bai\b|\bslut|\bwhore|\bkys\b)/i;
const COMPL =
  /(beautiful|gorgeous|stunning|love (this|it|you)|amazing|fire|queen|goddess|so good|great|awesome|wow|perfect|cute|banger|slaps|nice)/i;
const QUESTION = /\?\s*$|^(when|where|what|how|why|who|is|are|can|do|will)\b/i;
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Component}\s]+$/u;
const BLOCK_OUT = [
  [/https?:\/\/|www\./i, "link"],
  [/#\w/, "hashtag"],
  [/\b(ai|a\.i\.|artificial|generated|bot)\b/i, "AI disclosure/mention"],
  [/@\w/, "mention"],
];

// Live mention polling is opt-in (POLL_ENABLED=1) and off by default so a script-only
// deploy cannot start pushing drafts if the existing cron is still attached.
const DEFAULT_POLL_PERSONAS = ["news"];
const DRAFT_CAP = 10;
const MENTIONS_MAX_RESULTS = 50;
// Clock times / time zones are banned in news channel copy.
const CLOCK_TIME =
  /\bmidnights?\b|\bnoon\b|\bmedianoche\b|\bmediod[ií]a\b|\bo'?clock\b|\b(?:1[0-2]|0?[1-9])(?:[:.][0-5][0-9])?\s*(?:a\.?\s?m\.?|p\.?\s?m\.?)\b|\b(?:[01]?\d|2[0-3]):[0-5]\d\b|\ba las \d{1,2}\b|\bde la (?:mañana|tarde|noche)\b|\b(?:eastern|pacific|central|mountain) time\b|\blocal time\b|\b(?:ET|PT|PST|PDT|EST|EDT|CT|CST|CDT|GMT|UTC)\b/i;

export function newsCopyBlockReason(text) {
  if (!text) return null;
  for (const [re, n] of BLOCK_OUT) if (re.test(text)) return n;
  if (CLOCK_TIME.test(text)) return "clock time";
  return null;
}

function h(s) {
  let x = 0;
  for (const c of s) x = (x * 31 + c.codePointAt(0)) >>> 0;
  return x;
}
function classify(t) {
  t = t.trim();
  if (!t) return ["empty", 0];
  if (SPAM.test(t)) return ["spam", 0];
  if (NEG.test(t)) return ["negative", 0.2];
  if (EMOJI_ONLY.test(t)) return ["emoji", 0.85];
  if (QUESTION.test(t)) return ["question", 0.6];
  if (COMPL.test(t)) return ["compliment", 0.9];
  if (t.split(/\s+/).length <= 6) return ["short", 0.75];
  return ["other", 0.5];
}
export function draftReply(persona, r) {
  const p = PERSONAS[persona];
  const [cat, base] = classify(r.text);
  const why = [`category ${cat} base ${base}`];
  if (!p) return { cat, conf: 0, draft: null, why: ["unknown persona"] };
  if (base === 0 || cat === "negative") return { cat, conf: base, draft: null, why: why.concat("no reply drafted") };
  const pool = cat === "question" ? p.q : cat === "emoji" || cat === "short" ? p.hype.concat(p.thanks) : p.thanks;
  const k = h(r.id || r.text);
  let d = pool[k % pool.length].replace("{e}", p.emoji[k % p.emoji.length]);
  let conf = base;
  for (const [re, n] of BLOCK_OUT) if (re.test(d)) {
    conf = 0;
    why.push("blocked: " + n);
  }
  if (d.length > 120) {
    conf -= 0.2;
    why.push("long");
  }
  if (persona === "news" && CLOCK_TIME.test(d)) {
    conf = 0;
    why.push("blocked: clock time");
  }
  return { cat, conf: Math.round(conf * 100) / 100, draft: d, why };
}

const FIXTURES = [
  { persona: "persona_a", id: "fx-t-1", parent: "fx-persona_a-post-1", author: "hoopsfan22", text: "You look amazing in that jersey 🔥" },
  { persona: "persona_a", id: "fx-t-2", parent: "fx-persona_a-post-1", author: "spam_acct", text: "Check out my page for a giveaway https://spam.example" },
  { persona: "persona_b", id: "fx-k-1", parent: "fx-persona_b-post-1", author: "riffmaster", text: "When is the next video dropping?" },
  { persona: "persona_b", id: "fx-k-2", parent: "fx-persona_b-post-1", author: "troll99", text: "this is fake and ugly" },
  { persona: "persona_c", id: "fx-l-1", parent: "fx-persona_c-post-1", author: "edm_lover", text: "🔥🔥🔥" },
  { persona: "brand", id: "fx-s-1", parent: "fx-brand-post-1", author: "local_cafe", text: "This ad style is great, nice work" },
  { persona: "persona_d", id: "fx-si-1", parent: "fx-persona_d-post-1", author: "nightowl", text: "Love this vibe 🍸" },
  { persona: "news", id: "fx-g-1", parent: "fx-news-post-1", author: "vicefan", text: "This rundown was so good, love this 🔥" },
  { persona: "news", id: "fx-g-2", parent: "fx-news-post-1", author: "example_news", text: "Glad it helped — more tomorrow" },
  { persona: "persona_a", id: "fx-t-1", parent: "fx-persona_a-post-1", author: "hoopsfan22", text: "You look amazing in that jersey 🔥" },
];

function b64url(buf) {
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function randUrlSafe(n = 64) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return out;
}
async function pkcePair() {
  const verifier = randUrlSafe(64);
  const dig = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(dig) };
}
function eq(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}
function tokenOk(req, env, url) {
  const auth = req.headers.get("authorization") || "";
  if (auth.startsWith("Bearer ") && eq(auth.slice(7), env.TOKEN)) return true;
  const q = url.searchParams.get("token") || "";
  return !!(q && eq(q, env.TOKEN));
}
function redirectUri(url) {
  return `${url.origin}${REDIRECT_PATH}`;
}
function basicAuth(env) {
  // confidential client: Basic base64(client_id:client_secret)
  return "Basic " + btoa(`${env.X_CLIENT_ID}:${env.X_CLIENT_SECRET}`);
}
async function exchangeCode(env, code, verifier, redir) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redir,
    code_verifier: verifier,
    client_id: env.X_CLIENT_ID,
  });
  const r = await fetch("https://api.x.com/2/oauth2/token", {
    method: "POST",
    headers: {
      Authorization: basicAuth(env),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  const t = await r.text();
  let j;
  try {
    j = JSON.parse(t);
  } catch {
    j = { raw: t.slice(0, 300) };
  }
  if (!r.ok) {
    const err = new Error("token_exchange_failed");
    err.status = r.status;
    err.detail = j;
    throw err;
  }
  return j;
}
async function fetchXMe(accessToken) {
  const r = await fetch("https://api.x.com/2/users/me?user.fields=username,name", {
    headers: { Authorization: "Bearer " + accessToken },
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { ok: false, status: r.status };
  return {
    ok: true,
    id: j?.data?.id || null,
    username: j?.data?.username || null,
    name: j?.data?.name || null,
  };
}

async function refreshAccess(env, persona, row) {
  if (!row?.refresh_token) {
    const err = new Error("token_refresh_failed");
    err.status = 401;
    err.code = "missing_refresh_token";
    throw err;
  }
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: row.refresh_token,
    client_id: env.X_CLIENT_ID,
  });
  const r = await fetch("https://api.x.com/2/oauth2/token", {
    method: "POST",
    headers: {
      Authorization: basicAuth(env),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  const t = await r.text();
  let j;
  try {
    j = JSON.parse(t);
  } catch {
    j = {};
  }
  if (!r.ok || !j.access_token) {
    const err = new Error("token_refresh_failed");
    err.status = r.status;
    err.code = j.error || "token_refresh_failed";
    throw err;
  }
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + Number(j.expires_in || 7200) * 1000).toISOString();
  const refresh = j.refresh_token || row.refresh_token;
  await env.DB.prepare(
    "UPDATE oauth SET access_token=?, refresh_token=?, expires_at=?, scope=COALESCE(?,scope), updated_at=? WHERE persona=?"
  )
    .bind(j.access_token, refresh, expiresAt, j.scope || null, now, persona)
    .run();
  return j.access_token;
}

async function validAccessToken(env, persona) {
  const row = await env.DB.prepare(
    "SELECT persona, connected, access_token, refresh_token, expires_at, x_user_id, x_username, scope, updated_at FROM oauth WHERE persona=?"
  )
    .bind(persona)
    .first();
  if (!row || !row.connected) return { ok: false, connected: false, row: row || null };
  const exp = row.expires_at ? Date.parse(row.expires_at) : 0;
  if (row.access_token && exp - 60_000 > Date.now()) return { ok: true, connected: true, access: row.access_token, row, refreshed: false };
  try {
    const access = await refreshAccess(env, persona, row);
    return { ok: true, connected: true, access, row, refreshed: true };
  } catch (e) {
    return { ok: false, connected: true, expired: true, refresh_error: e.code || "token_refresh_failed", status: e.status || 502, row };
  }
}

function clipText(t, n = 180) {
  t = (t || "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

async function xGet(accessToken, path) {
  const send = () =>
    fetch("https://api.x.com/2" + path, {
      headers: { Authorization: "Bearer " + accessToken },
    });
  let r = await send();
  if (r.status === 429 || r.status >= 500) {
    const wait = r.status === 429 ? 1100 : 400;
    await new Promise((res) => setTimeout(res, wait));
    r = await send();
  }
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, json: j };
}

export function pollPersonas(env) {
  const raw = (env && env.POLL_PERSONAS) || DEFAULT_POLL_PERSONAS.join(",");
  return String(raw)
    .split(",")
    .map((s) => s.trim())
    .filter((s) => PERSONAS[s]);
}

export function draftCap(env) {
  const n = Number(env && env.DRAFT_CAP != null ? env.DRAFT_CAP : DRAFT_CAP);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DRAFT_CAP;
}

export function idCmp(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  try {
    const d = BigInt(a) - BigInt(b);
    return d === 0n ? 0 : d > 0n ? 1 : -1;
  } catch {
    return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  }
}

export function isRetweet(tweet) {
  const refs = tweet?.referenced_tweets || tweet?.referencedTweets || [];
  if (Array.isArray(refs) && refs.some((r) => r && r.type === "retweeted")) return true;
  return /^\s*RT\s+@/i.test(tweet?.text || "");
}

export function isOwnPost(tweet, self) {
  if (!tweet) return false;
  const selfId = self?.id != null ? String(self.id) : "";
  const selfName = (self?.username || self?.handle || "").toLowerCase();
  if (selfId && tweet.author_id != null && String(tweet.author_id) === selfId) return true;
  const name = (tweet.author_username || tweet.author || "").toLowerCase();
  if (selfName && name && name === selfName) return true;
  return false;
}

export function skipIncoming(r, self) {
  if (r?.skip_reason) return r.skip_reason;
  const personaSelf = self || {
    id: r?.self_id,
    username: PERSONAS[r?.persona]?.handle,
  };
  if (isOwnPost(r, personaSelf)) return "own_post";
  if (isRetweet(r)) return "retweet";
  return null;
}

export function mentionsPath(userId, sinceId, maxResults = MENTIONS_MAX_RESULTS) {
  const fields = "created_at,author_id,conversation_id,in_reply_to_user_id,referenced_tweets";
  const n = Math.min(100, Math.max(5, Number(maxResults) || MENTIONS_MAX_RESULTS));
  let path =
    `/users/${encodeURIComponent(userId)}/mentions?max_results=${n}` +
    `&tweet.fields=${fields}&expansions=author_id&user.fields=username`;
  if (sinceId) path += `&since_id=${encodeURIComponent(sinceId)}`;
  return path;
}

export function parseMentions(persona, json, self) {
  const users = Object.fromEntries((json?.includes?.users || []).map((u) => [u.id, u.username]));
  const tweets = Array.isArray(json?.data) ? json.data : [];
  return tweets.map((t) => {
    const author = users[t.author_id] || t.author_id || "unknown";
    const row = {
      persona,
      id: String(t.id),
      parent: t.conversation_id || t.in_reply_to_user_id || String(t.id),
      author,
      author_id: t.author_id || null,
      author_username: author,
      text: t.text || "",
      created_at: t.created_at || null,
      referenced_tweets: t.referenced_tweets || [],
    };
    row.skip_reason = skipIncoming(row, self);
    return row;
  });
}

async function ensureCursors(env) {
  if (env._cursorsReady) return;
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS cursors (persona TEXT PRIMARY KEY, since_id TEXT, updated_at TEXT)"
  ).run();
  env._cursorsReady = true;
}

export async function getCursor(env, persona) {
  await ensureCursors(env);
  const row = await env.DB.prepare("SELECT since_id FROM cursors WHERE persona=?").bind(persona).first();
  return row?.since_id || null;
}

export async function setCursor(env, persona, sinceId) {
  await ensureCursors(env);
  const now = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO cursors(persona, since_id, updated_at) VALUES(?,?,?) ON CONFLICT(persona) DO UPDATE SET since_id=excluded.since_id, updated_at=excluded.updated_at"
  )
    .bind(persona, sinceId, now)
    .run();
}

async function fetchPersonaMentions(env, persona) {
  const p = PERSONAS[persona];
  if (!p) return { ok: false, persona, error: "unknown_persona", replies: [] };
  const tok = await validAccessToken(env, persona);
  if (!tok.connected) return { ok: false, persona, error: "not_connected", replies: [] };
  if (!tok.ok) return { ok: false, persona, error: tok.refresh_error || "token_refresh_failed", replies: [] };
  let uid = tok.row?.x_user_id || null;
  let username = tok.row?.x_username || p.handle;
  if (!uid) {
    const me = await fetchXMe(tok.access);
    if (!me.ok || !me.id) return { ok: false, persona, error: "missing_user_id", replies: [] };
    uid = me.id;
    username = me.username || username;
  }
  const sinceId = await getCursor(env, persona);
  const m = await xGet(tok.access, mentionsPath(uid, sinceId));
  if (!m.ok) return { ok: false, persona, error: "mentions_failed", status: m.status, since_id: sinceId, replies: [] };
  const self = { id: uid, username };
  const replies = parseMentions(persona, m.json, self);
  return { ok: true, persona, since_id: sinceId, fetched: replies.length, replies };
}

async function logRun(env, source, fetched, nw, dr, rv, sk, note) {
  const now = new Date().toISOString();
  await env.DB.prepare("INSERT INTO runs(at,source,fetched,new,drafted,to_review,skipped,note) VALUES(?,?,?,?,?,?,?,?)")
    .bind(now, source, fetched, nw, dr, rv, sk, note || "")
    .run();
  return now;
}

async function oauthTest(env, persona) {
  if (!PERSONAS[persona]) return [{ error: "unknown persona", persona }, 404];
  const handle = PERSONAS[persona].handle;
  const tok = await validAccessToken(env, persona);
  if (!tok.connected) {
    return [
      {
        ok: false,
        persona,
        expected_handle: handle,
        connected: false,
        error: "not_connected",
        note: "Open /oauth/start/" + persona + " while signed into @" + handle + ", then rerun this test.",
        posting_enabled: env.POST_ENABLED === "1",
        drafts_only: env.POST_ENABLED !== "1",
      },
      409,
    ];
  }
  if (!tok.ok) {
    return [
      {
        ok: false,
        persona,
        expected_handle: handle,
        connected: true,
        error: tok.refresh_error || "token_refresh_failed",
        note: "OAuth is recorded but the access token could not be refreshed. Re-run the start link if this persists. Nothing was posted.",
        posting_enabled: env.POST_ENABLED === "1",
        drafts_only: env.POST_ENABLED !== "1",
      },
      502,
    ];
  }
  const me = await fetchXMe(tok.access);
  if (!me.ok) {
    return [
      {
        ok: false,
        persona,
        expected_handle: handle,
        connected: true,
        refreshed: !!tok.refreshed,
        error: "users_me_failed",
        status: me.status,
        posting_enabled: env.POST_ENABLED === "1",
        drafts_only: env.POST_ENABLED !== "1",
      },
      502,
    ];
  }
  const got = (me.username || "").toLowerCase();
  const expect = handle.toLowerCase();
  const uid = me.id;
  let mentions = { ok: false, count: 0, sample: [] };
  let recent_posts = { ok: false, count: 0, sample: [] };
  if (uid) {
    const m = await xGet(
      tok.access,
      `/users/${uid}/mentions?max_results=10&tweet.fields=created_at,author_id,conversation_id,in_reply_to_user_id&expansions=author_id&user.fields=username`
    );
    const users = Object.fromEntries((m.json?.includes?.users || []).map((u) => [u.id, u.username]));
    mentions = {
      ok: m.ok,
      status: m.status,
      count: (m.json?.data || []).length,
      sample: (m.json?.data || []).map((t) => ({
        id: t.id,
        author: users[t.author_id] || t.author_id || null,
        text: clipText(t.text),
        created_at: t.created_at || null,
        conversation_id: t.conversation_id || null,
      })),
    };
    const posts = await xGet(
      tok.access,
      `/users/${uid}/tweets?max_results=5&tweet.fields=created_at,public_metrics&exclude=retweets`
    );
    recent_posts = {
      ok: posts.ok,
      status: posts.status,
      count: (posts.json?.data || []).length,
      sample: (posts.json?.data || []).map((t) => ({
        id: t.id,
        text: clipText(t.text),
        created_at: t.created_at || null,
      })),
    };
  }
  return [
    {
      ok: true,
      persona,
      expected_handle: handle,
      connected: true,
      refreshed: !!tok.refreshed,
      handle_match: got === expect,
      me: { id: me.id, username: me.username, name: me.name || null },
      mentions,
      recent_posts,
      posting_enabled: env.POST_ENABLED === "1",
      drafts_only: env.POST_ENABLED !== "1",
      note: "Read-only test. Called GET /2/users/me, GET /2/users/:id/mentions, and GET /2/users/:id/tweets. No posts, likes, follows, or replies were sent.",
    },
    200,
  ];
}

export async function fetchReplies(env, opts = {}) {
  const wantLive = opts.forceLive || env.POLL_ENABLED === "1";
  const personas = opts.personas || pollPersonas(env);
  if (wantLive) {
    const collected = [];
    const notes = [];
    let anyConnected = false;
    for (const persona of personas) {
      const tok = await validAccessToken(env, persona).catch(() => ({ ok: false, connected: false }));
      if (!tok.connected) {
        notes.push(persona + ":not_connected");
        continue;
      }
      anyConnected = true;
      const res = await fetchPersonaMentions(env, persona);
      notes.push(`${persona}:${res.ok ? "ok" : res.error}:${res.replies?.length || 0}`);
      if (res.ok) collected.push(...res.replies);
    }
    if (anyConnected || collected.length) {
      return { source: "x-mentions", replies: collected, note: notes.join(",") };
    }
    return { source: "x-mentions", replies: [], note: notes.join(",") || "no poll personas connected" };
  }
  // Do not fall through to fixtures when an account is already connected — a
  // script-only deploy plus the existing cron must not enqueue fixture drafts.
  const connected = await env.DB.prepare("SELECT COUNT(*) AS n FROM oauth WHERE connected=1").first().catch(() => ({ n: 0 }));
  if (connected && connected.n > 0) {
    return { source: "poll-disabled", replies: [], note: "POLL_ENABLED=0" };
  }
  if (env.X_BEARER) {
    return { source: "x-api", replies: [] };
  }
  return { source: "fixtures", replies: FIXTURES };
}
async function sendToReviewDesk(env, row) {
  if (env.REVIEW_SEND !== "1" || !env.RD_TOKEN) return { skipped: true };
  const body = JSON.stringify({
    bot: "x-reply",
    owner: "X Reply Poster",
    title: `X reply draft · ${row.persona} → @${row.author}: "${row.draft}"`.slice(0, 200),
    type: "x-reply",
    summary: `DRAFT ONLY — nothing posts. Needs the owner's click.\nPersona: ${row.persona}\nIn reply to @${row.author}: "${row.incoming}"\nParent post: ${row.parent_post_id} · reply id: ${row.reply_id}\nDraft: ${row.draft}\nConfidence: ${row.confidence} (${row.why})\nSource: ${row.source}`,
    status: "pending",
  });
  const r = await env.REVIEW_DESK.fetch("https://review-desk/api/item", {
    method: "POST",
    headers: {
      authorization: "Bearer " + env.RD_TOKEN,
      "content-type": "application/json",
      "user-agent": "x-reply-worker",
    },
    body,
  });
  const t = await r.text();
  try {
    return JSON.parse(t);
  } catch {
    return { status: r.status, raw: t.slice(0, 200) };
  }
}
export async function postReply() {
  throw new Error("posting disabled: drafts-only build");
}

export async function run(env, src, opts = {}) {
  const now = new Date().toISOString();
  const th = Number(env.CONF_THRESHOLD || 0.7);
  const cap = draftCap(env);
  const reviewSend = opts.reviewSend != null ? !!opts.reviewSend : env.REVIEW_SEND === "1";
  const fetchOpts = { forceLive: !!opts.forceLive, personas: opts.personas };
  const { source, replies, note: fetchNote } = await fetchReplies(env, fetchOpts);
  // Oldest first so a draft cap cannot skip older mentions when advancing since_id.
  const ordered = [...replies].sort((a, b) => {
    const p = String(a.persona || "").localeCompare(String(b.persona || ""));
    return p || idCmp(a.id, b.id);
  });
  let nw = 0,
    dr = 0,
    rv = 0,
    sk = 0,
    capped = 0,
    reviewDrafts = 0;
  const out = [];
  const lastProcessed = {};
  const pending = [];
  let hittingCap = false;
  for (const r of ordered) {
    if (hittingCap) {
      pending.push(r);
      capped++;
      out.push({ id: r.id, persona: r.persona, status: "capped", draft: null });
      continue;
    }
    const ins = await env.DB.prepare("INSERT OR IGNORE INTO seen(reply_id,persona,seen_at) VALUES(?,?,?)")
      .bind(r.id, r.persona, now)
      .run();
    lastProcessed[r.persona] = r.id;
    if (!ins.meta.changes) {
      out.push({ id: r.id, dedup: true });
      continue;
    }
    nw++;
    const skip = skipIncoming(r, { id: r.self_id, username: PERSONAS[r.persona]?.handle });
    if (skip) {
      sk++;
      await env.DB.prepare(
        "INSERT OR IGNORE INTO drafts(persona,reply_id,parent_post_id,author,incoming,draft,category,confidence,status,rd_id,why,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
      )
        .bind(r.persona, r.id, r.parent || null, r.author, r.text || "", null, skip, 0, "skipped", null, skip, now)
        .run();
      out.push({ id: r.id, persona: r.persona, category: skip, draft: null, confidence: 0, status: "skipped", review_desk_id: null, why: skip });
      continue;
    }
    const d = draftReply(r.persona, r);
    let status = !d.draft || d.conf === 0 ? "skipped" : d.conf >= th ? "review" : "below_threshold";
    let rd = null;
    const row = {
      persona: r.persona,
      author: r.author,
      incoming: r.text,
      parent_post_id: r.parent,
      reply_id: r.id,
      draft: d.draft,
      confidence: d.conf,
      why: d.why.join("; "),
      source,
    };
    if (status === "review") {
      dr++;
      reviewDrafts++;
      if (reviewSend) {
        const res = await sendToReviewDesk(env, row);
        rd = res.id || null;
        if (rd) rv++;
        else status = "review_not_sent";
      } else {
        status = "review_not_sent";
      }
      if (reviewDrafts >= cap) hittingCap = true;
    } else if (d.draft) {
      dr++;
      sk++;
    } else sk++;
    await env.DB.prepare(
      "INSERT OR IGNORE INTO drafts(persona,reply_id,parent_post_id,author,incoming,draft,category,confidence,status,rd_id,why,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
    )
      .bind(r.persona, r.id, r.parent, r.author, r.text, d.draft, d.cat, d.conf, status, rd, row.why, now)
      .run();
    out.push({ id: r.id, persona: r.persona, category: d.cat, draft: d.draft, confidence: d.conf, status, review_desk_id: rd });
  }
  // Capped leftovers were not written to `seen`, so since_id stays at the last
  // fully processed mention of that persona and they are retried next run.
  if (source === "x-mentions") {
    for (const [persona, sinceId] of Object.entries(lastProcessed)) {
      if (sinceId) await setCursor(env, persona, sinceId);
    }
  }
  const noteBits = [fetchNote, capped ? "capped=" + capped : "", reviewSend ? "" : "dry"].filter(Boolean);
  const note = noteBits.join(" ").trim();
  await env.DB.prepare("INSERT INTO runs(at,source,fetched,new,drafted,to_review,skipped,note) VALUES(?,?,?,?,?,?,?,?)")
    .bind(now, source + "/" + src, replies.length, nw, dr, rv, sk, note)
    .run();
  return {
    at: now,
    source,
    threshold: th,
    cap,
    fetched: replies.length,
    new: nw,
    drafted: dr,
    to_review_desk: rv,
    skipped: sk,
    capped,
    posting_enabled: env.POST_ENABLED === "1",
    review_send: reviewSend,
    note,
    results: out,
  };
}

async function logDisabledCron(env) {
  await logRun(env, "cron", 0, 0, 0, 0, 0, "POLL_ENABLED=0");
}

const J = (o, s = 200) =>
  new Response(JSON.stringify(o, null, 1), {
    status: s,
    headers: { "content-type": "application/json", "x-robots-tag": "noindex" },
  });
const HTML = (s, status = 200) =>
  new Response(s, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" },
  });

async function oauthStart(req, env, url, persona) {
  if (!PERSONAS[persona]) return J({ error: "unknown persona" }, 404);
  if (!tokenOk(req, env, url)) return J({ error: "unauthorized" }, 401);
  if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET) {
    return J({ error: "X_CLIENT_ID/X_CLIENT_SECRET not configured" }, 503);
  }
  const { verifier, challenge } = await pkcePair();
  const state = `${persona}.${randUrlSafe(24)}`;
  const now = new Date().toISOString();
  await env.DB.prepare("INSERT OR REPLACE INTO oauth_pending(state,persona,code_verifier,created_at) VALUES(?,?,?,?)")
    .bind(state, persona, verifier, now)
    .run();
  const redir = redirectUri(url);
  const q = new URLSearchParams({
    response_type: "code",
    client_id: env.X_CLIENT_ID,
    redirect_uri: redir,
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const authorize = "https://x.com/i/oauth2/authorize?" + q.toString();
  // Browser-friendly: redirect to X. API clients can pass ?json=1 for the URL.
  if (url.searchParams.get("json") === "1") {
    return J({
      persona,
      handle: PERSONAS[persona].handle,
      authorize,
      redirect_uri: redir,
      scopes: SCOPES,
      note: "Open authorize while signed into @" + PERSONAS[persona].handle,
    });
  }
  return Response.redirect(authorize, 302);
}

async function oauthCallback(req, env, url) {
  const err = url.searchParams.get("error");
  if (err) {
    return HTML(
      `<!doctype html><meta charset=utf-8><title>OAuth failed</title><p>X returned error: <code>${err}</code> ${url.searchParams.get("error_description") || ""}</p>`,
      400
    );
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return HTML("<!doctype html><p>Missing code/state</p>", 400);
  const pending = await env.DB.prepare("SELECT persona, code_verifier, created_at FROM oauth_pending WHERE state=?")
    .bind(state)
    .first();
  if (!pending) return HTML("<!doctype html><p>Unknown or expired state. Re-open a start link.</p>", 400);
  // 30-minute window
  const age = Date.now() - Date.parse(pending.created_at);
  if (!(age >= 0 && age < 30 * 60 * 1000)) {
    await env.DB.prepare("DELETE FROM oauth_pending WHERE state=?").bind(state).run();
    return HTML("<!doctype html><p>OAuth state expired. Re-open a start link.</p>", 400);
  }
  const persona = pending.persona;
  if (!PERSONAS[persona]) return HTML("<!doctype html><p>Unknown persona</p>", 400);
  if (!env.X_CLIENT_ID || !env.X_CLIENT_SECRET) return HTML("<!doctype html><p>App credentials missing</p>", 503);
  let tok;
  try {
    tok = await exchangeCode(env, code, pending.code_verifier, redirectUri(url));
  } catch (e) {
    return HTML(
      `<!doctype html><meta charset=utf-8><title>Token exchange failed</title><p>Could not exchange code (status ${e.status || "?"}). Drafts-only gate unchanged; nothing posted.</p>`,
      502
    );
  }
  await env.DB.prepare("DELETE FROM oauth_pending WHERE state=?").bind(state).run();
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + Number(tok.expires_in || 7200) * 1000).toISOString();
  let xUserId = null,
    xUsername = null;
  if (tok.access_token) {
    const me = await fetchXMe(tok.access_token);
    if (me.ok) {
      xUserId = me.id;
      xUsername = me.username;
    }
  }
  await env.DB.prepare(
    "INSERT INTO oauth(persona,access_token,refresh_token,expires_at,scope,x_user_id,x_username,connected,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(persona) DO UPDATE SET access_token=excluded.access_token, refresh_token=excluded.refresh_token, expires_at=excluded.expires_at, scope=excluded.scope, x_user_id=excluded.x_user_id, x_username=excluded.x_username, connected=1, updated_at=excluded.updated_at"
  )
    .bind(
      persona,
      tok.access_token || null,
      tok.refresh_token || null,
      expiresAt,
      tok.scope || SCOPES,
      xUserId,
      xUsername,
      1,
      now
    )
    .run();
  const expect = PERSONAS[persona].handle.toLowerCase();
  const got = (xUsername || "").toLowerCase();
  const warn =
    got && got !== expect
      ? `<p style="color:#a60"><b>Warning:</b> connected as @${got}, expected @${expect}. Re-run start link while signed into the right account.</p>`
      : "";
  return HTML(
    `<!doctype html><meta charset=utf-8><title>Connected</title><h1>Connected · ${persona}</h1><p>@${got || expect} linked. Refresh token stored. Drafts-only gate still on — nothing posts without a review desk click.</p>${warn}<p>You can close this tab.</p>`
  );
}

async function oauthStatus(env) {
  const rows = await env.DB.prepare(
    "SELECT persona, connected, x_username, x_user_id, expires_at, scope, updated_at FROM oauth ORDER BY persona"
  ).all();
  const by = Object.fromEntries((rows.results || []).map((r) => [r.persona, r]));
  return Object.keys(PERSONAS).map((p) => ({
    persona: p,
    handle: PERSONAS[p].handle,
    connected: !!(by[p] && by[p].connected),
    x_username: by[p]?.x_username || null,
    expires_at: by[p]?.expires_at || null,
    updated_at: by[p]?.updated_at || null,
  }));
}

export default {
  async scheduled(ev, env, ctx) {
    // Live polling stays off until POLL_ENABLED=1 (owner-approved deploy).
    if (env.POLL_ENABLED !== "1") {
      ctx.waitUntil(logDisabledCron(env));
      return;
    }
    ctx.waitUntil(run(env, "cron"));
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n");

    // Public OAuth callback (X redirects here)
    if (url.pathname === "/oauth/callback" && req.method === "GET") {
      return oauthCallback(req, env, url);
    }

    // Token-gated OAuth start (Bearer or ?token=)
    if (url.pathname.startsWith("/oauth/start/") && req.method === "GET") {
      const persona = url.pathname.split("/")[3];
      return oauthStart(req, env, url, persona);
    }
    if (url.pathname === "/oauth/start" && req.method === "GET") {
      const persona = url.searchParams.get("persona") || "";
      return oauthStart(req, env, url, persona);
    }

    // All other routes require Bearer TOKEN (no query-token for admin APIs)
    const auth = req.headers.get("authorization") || "";
    if (!(auth.startsWith("Bearer ") && eq(auth.slice(7), env.TOKEN))) return J({ error: "unauthorized" }, 401);

    if (url.pathname === "/api/health") {
      const oauth = await oauthStatus(env).catch(() => []);
      return J({
        ok: true,
        version: "x-reply-poster-v1.2",
        posting_enabled: env.POST_ENABLED === "1",
        drafts_only: env.POST_ENABLED !== "1",
        poll_enabled: env.POLL_ENABLED === "1",
        poll_personas: pollPersonas(env),
        draft_cap: draftCap(env),
        threshold: Number(env.CONF_THRESHOLD || 0.7),
        personas: Object.keys(PERSONAS),
        oauth_client: env.X_CLIENT_ID ? "configured" : "missing",
        oauth,
        scopes: SCOPES,
        redirect_uri: redirectUri(url),
      });
    }
    if (url.pathname === "/api/oauth/status") return J({ personas: await oauthStatus(env) });
    if (url.pathname.startsWith("/api/oauth/test/") && req.method === "GET") {
      const persona = url.pathname.split("/")[4];
      const [body, status] = await oauthTest(env, persona);
      return J(body, status);
    }
    if (url.pathname === "/api/oauth/test" && req.method === "GET") {
      const [body, status] = await oauthTest(env, url.searchParams.get("persona") || "");
      return J(body, status);
    }
    if (url.pathname === "/api/run" && req.method === "POST") {
      const dry = url.searchParams.get("dry") === "1";
      const live = url.searchParams.get("live") === "1";
      return J(
        await run(env, dry ? "manual-dry" : "manual", {
          reviewSend: dry ? false : undefined,
          forceLive: live && env.POLL_ENABLED === "1",
        })
      );
    }
    if (url.pathname === "/api/drafts") return J((await env.DB.prepare("SELECT * FROM drafts ORDER BY id DESC LIMIT 50").all()).results);
    if (url.pathname === "/api/runs") return J((await env.DB.prepare("SELECT * FROM runs ORDER BY id DESC LIMIT 20").all()).results);
    if (url.pathname === "/api/post") return J({ error: "posting disabled (POST_ENABLED=0, stub only)" }, 403);
    return J({ error: "not found" }, 404);
  },
};
