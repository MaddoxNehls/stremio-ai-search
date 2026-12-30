import { ConfigError, decryptConfig, encryptConfig, LIMITS, mergeSavedSecrets, normalizeBaseUrl, normalizeConfig, PROVIDERS, redactConfig } from "./config.js";
import { explainStatus, LlmError, streamLines } from "./llm.js";
import { buildManifest, VERSION } from "./manifest.js";
import { openMemory } from "./memory.js";
import { runSearch } from "./search.js";
import { createTmdb, TmdbError } from "./tmdb.js";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const HOUR = 3600;
const DAY = 24 * HOUR;

function json(data, { status = 200, cache = "no-store" } = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cache,
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    },
  });
}

/** Vercel's CDN keeps `edge` seconds; Stremio itself keeps `client` seconds. */
const cacheFor = (client, edge, stale = 0) =>
  `public, max-age=${client}, s-maxage=${edge}${stale ? `, stale-while-revalidate=${stale}` : ""}`;

/** A tile that explains a problem on screen. PNG, because TV apps may not draw SVG. */
const notice = (origin, type, name, description) => ({
  id: "ai-search-notice",
  type,
  name,
  description,
  poster: `${origin}/logo.png`,
  posterShape: "square",
});

function searchFromExtra(extra, url) {
  // Parsed before decoding, so a query containing "&" or "=" survives.
  const params = new URLSearchParams(extra || "");
  return { search: params.get("search") ?? url.searchParams.get("search") ?? "", skip: Number(params.get("skip")) || 0 };
}

async function catalog({ origin, url, token, type, id, extra }) {
  const config = decryptConfig(token);
  if (!config) {
    return json({ metas: [notice(origin, type, "Reinstall AI Search", "This install link can no longer be read. Configure and install the add-on again.")] });
  }
  if (type !== "movie" && type !== "series") return json({ metas: [] }, { cache: cacheFor(HOUR, DAY) });

  const { search, skip } = searchFromExtra(extra, url);
  const row = id.startsWith("ai.home.") ? config.home[Number(id.slice(8))] : null;
  const query = row?.type === type ? row.query : id === "ai.search" ? search.trim() : "";
  if (!query || skip > 0) return json({ metas: [] }, { cache: cacheFor(HOUR, HOUR) });

  const result = await runSearch({ config, type, query, daily: !!row });
  console.log(JSON.stringify({ event: "search", type, status: result.status, ...result.stats }));

  const body = { metas: result.metas };
  // The viewer kept typing. Nothing was finished, so nothing may be remembered.
  if (result.status === "dropped") return json(body);
  if (result.status === "error") {
    // Both rows are searched at once; the message only needs to be read once.
    const card = type === "movie" || row ? [notice(origin, type, "AI Search problem", result.message)] : [];
    return json({ metas: [...card, ...result.metas] });
  }
  if (url.searchParams.has("debug")) return json({ ...body, status: result.status, message: result.message, stats: result.stats });
  if (result.status === "degraded" || result.status === "partial") return json(body, { cache: cacheFor(0, 60) });
  if (row) return json(body, { cache: cacheFor(HOUR, 12 * HOUR, DAY) });
  return json(body, { cache: result.fresh ? cacheFor(HOUR, 6 * HOUR, 6 * HOUR) : cacheFor(HOUR, 3 * DAY, 4 * DAY) });
}

// --- Configure page actions ---------------------------------------------------

const timed = async (fn) => {
  const start = Date.now();
  try {
    return { ok: true, ...(await fn()), ms: Date.now() - start };
  } catch (error) {
    const known = error instanceof LlmError || error instanceof ConfigError || error instanceof TmdbError;
    return { ok: false, message: known ? error.message : "No answer. Check the address and try again.", ms: Date.now() - start };
  }
};

async function testAi(ai) {
  let reply = "";
  const info = await streamLines({
    ai: { ...ai, fallbackModel: undefined },
    messages: [{ role: "user", content: "Reply with exactly this line and nothing else: Inception|2010" }],
    signal: AbortSignal.timeout(25_000),
    onLine: (line) => (reply += line),
  });
  return { message: `${info.model} answered`, firstTokenMs: info.firstTokenMs, understood: reply.includes("Inception") };
}

async function testPosters(posters) {
  const res = await fetch(`https://api.ratingposterdb.com/${encodeURIComponent(posters.key)}/isValid`, { signal: AbortSignal.timeout(8000) });
  await res.body?.cancel();
  if (!res.ok) throw new ConfigError("RPDB rejected the key.");
  return { message: "RPDB key works" };
}

const actions = {
  /** Encrypts settings into an install token. */
  async encrypt(input, saved) {
    return { token: encryptConfig(normalizeConfig(mergeSavedSecrets(input.config || {}, saved))) };
  },

  /** Settings of an existing install, without its secrets. */
  async load(_input, saved) {
    if (!saved) throw new ConfigError("This install link can no longer be read.");
    return { config: redactConfig(saved) };
  },

  async defaults() {
    return { limits: LIMITS, providers: PROVIDERS, version: VERSION };
  },

  async test(input, saved) {
    const config = normalizeConfig(mergeSavedSecrets(input.config || {}, saved));
    const [ai, backup, tmdb, posters] = await Promise.all([
      timed(() => testAi(config.ai)),
      config.ai.fallbackModel ? timed(() => testAi({ ...config.ai, model: config.ai.fallbackModel })) : null,
      timed(async () => (await createTmdb(config.tmdb).check(), { message: "TMDB key works" })),
      config.posters.source === "rpdb" ? timed(() => testPosters(config.posters)) : null,
    ]);
    return { ai, backup, tmdb, posters };
  },

  async models(input, saved) {
    const { ai } = mergeSavedSecrets(input.config || {}, saved);
    const baseUrl = normalizeBaseUrl(PROVIDERS[ai.provider]?.baseUrl || ai.baseUrl);
    const res = await fetch(`${baseUrl}/models`, {
      headers: ai.key ? { Authorization: `Bearer ${ai.key}` } : {},
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    }).catch(() => null);
    if (!res?.ok) throw new ConfigError(res ? explainStatus(res.status, "") : "The provider did not answer.");
    const data = await res.json();
    const ids = (data.data || []).map((m) => String(m.id || "").replace(/^models\//, "")).filter(Boolean);
    return { models: [...new Set(ids)].sort() };
  },
};

async function runAction(name, request) {
  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }
  try {
    const saved = input.token ? decryptConfig(input.token) : null;
    return json(await actions[name](input, saved));
  } catch (error) {
    if (error instanceof ConfigError) return json({ error: error.message }, { status: 400 });
    throw error;
  }
}

/** The whole add-on as one Request -> Response function. */
export async function handle(request) {
  const url = new URL(request.url);
  const origin = url.origin;
  try {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    const parts = url.pathname.split("/").slice(1);

    if (parts[0] === "actions" && parts.length === 2 && Object.hasOwn(actions, parts[1])) {
      if (request.method !== "POST") return json({ error: "Use POST." }, { status: 405 });
      return await runAction(parts[1], request);
    }
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Not found" }, { status: 404 });
    if (parts.length === 1 && parts[0] === "health") {
      const memory = openMemory();
      const remembered = !!(await memory.get("health"));
      memory.set("health", 1, 3600);
      return json({
        ok: true,
        version: VERSION,
        encryptionKey: (process.env.ENCRYPTION_KEY || "").length >= 32,
        runtimeCache: !memory.available ? "none" : remembered ? "working" : "empty",
      });
    }
    if (parts.length === 1 && parts[0] === "manifest.json") return json(buildManifest(origin, null), { cache: cacheFor(HOUR, HOUR) });
    if (parts.length === 2 && parts[1] === "manifest.json") {
      const config = decryptConfig(parts[0]);
      return json(buildManifest(origin, config), { cache: config ? cacheFor(HOUR, HOUR) : "no-store" });
    }
    if (parts[1] === "catalog" && (parts.length === 4 || parts.length === 5) && parts.at(-1).endsWith(".json")) {
      const tail = parts.slice(2);
      tail[tail.length - 1] = tail.at(-1).slice(0, -5);
      const [type, id, extra] = tail;
      return await catalog({ origin, url, token: parts[0], type, id: decodeURIComponent(id), extra });
    }
    return json({ error: "Not found" }, { status: 404 });
  } catch (error) {
    if (error instanceof ConfigError) return json({ error: error.message, metas: [] }, { status: 500 });
    // Request paths carry the install token, so only the error itself is logged.
    console.error(JSON.stringify({ event: "error", message: error.message, stack: error.stack }));
    return json({ error: "Internal error", metas: [] }, { status: 500 });
  }
}
