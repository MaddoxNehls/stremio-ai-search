import { answer, buildQuestion, modelFor } from "./ask.js";
import { ConfigError, decryptConfig, encryptConfig, LIMITS, mergeSavedSecrets, normalizeBaseUrl, normalizeConfig, PROVIDERS, redactConfig } from "./config.js";
import { explainStatus, LlmError, streamLines } from "./llm.js";
import { readPlayer, readScript, readSettings } from "./control.js";
import { buildManifest, VERSION } from "./manifest.js";
import { openMemory } from "./memory.js";
import { refine } from "./refine.js";
import { readReport, saveReport } from "./reports.js";
import { spentWith, tooMany } from "./spending.js";
import { comingSoon, newAtHome, seriesOf, topTen } from "./charts.js";
import { shelf, shelvesOf } from "./shelves.js";
import { wallPart } from "./wall.js";
import { extrasOf } from "./extras.js";
import { factsOf } from "./facts.js";
import { checkSome, didPlay, isGone, playable, playsOf, sharpOf } from "./live-check.js";
import { liveAddress, liveCatalog, liveManifest, liveMeta, liveOf, liveStreams } from "./livetv.js";
import { finishPairing, pairedLink, startPairing } from "./pair.js";
import { runMore, runSearch } from "./search.js";
import { sportsPage } from "./sports.js";
import { createTmdb, displayTitle, releaseDate, TmdbError } from "./tmdb.js";
import { TV_APP } from "./tv-app.js";
import { creditsOf, describe, describePerson, householdOf, noteStarted, parseVideoId, releaseOf, tmdbIdOf, whatIsPlaying } from "./watching.js";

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

/** Takes note of what has started, and has no subtitles to offer. */
async function subtitles({ token, type, id }) {
  const config = decryptConfig(token);
  const video = parseVideoId(type, id);
  if (config && video) {
    await noteStarted({ household: householdOf(config), video, memory: openMemory() });
    console.log(JSON.stringify({ event: "started", type }));
  }
  return json({ subtitles: [] });
}

// --- Phone page: questions about what is playing --------------------------------

const clip = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** A film, or a show as a whole. */
const titleFrom = (params) => parseVideoId(params.get("type"), params.get("type") === "series" ? `${params.get("id")}:1:1` : params.get("id"));

/** The same for hours, so moving back to a title shows them at once. */
const STEADY = new Set(["facts", "extras", "saga"]);

const asks = {
  /** The last few things that were started, newest first, with the first one in full. */
  async now({ config, tmdb, memory }) {
    const list = await whatIsPlaying({ household: householdOf(config), memory });
    const described = await Promise.all(list.slice(0, 5).map((video) => describe(tmdb, video).catch(() => null)));
    return { playing: described.map((d, i) => d && { ...d, startedAt: list[i].at }).filter(Boolean) };
  },

  async title({ tmdb, params }) {
    const video = parseVideoId(params.get("type"), params.get("id"));
    return { title: video && (await describe(tmdb, video)) };
  },

  async credits({ tmdb, params }) {
    const id = params.get("type") === "series" ? `${params.get("id")}:1:1` : params.get("id");
    return await creditsOf(tmdb, parseVideoId(params.get("type"), id));
  },

  /** Scores and big awards for the title someone is on. */
  async facts({ tmdb, memory, params }) {
    const id = params.get("type") === "series" ? `${params.get("id")}:1:1` : params.get("id");
    return await factsOf({ tmdb, memory, video: parseVideoId(params.get("type"), id) });
  },

  /** Trailers and extras. */
  async extras({ tmdb, memory, params }) {
    const video = titleFrom(params);
    try {
      const tmdbId = video && (await tmdbIdOf(tmdb, video));
      return { ...(tmdbId ? await extrasOf({ tmdb, tmdbId, type: video.type, memory }) : { trailers: [], extras: [] }), complete: true };
    } catch (error) {
      console.log(JSON.stringify({ event: "extras-failed", message: error.message }));
      return { trailers: [], extras: [] };
    }
  },

  /** The series of films one belongs to, in order. */
  async saga({ tmdb, memory, params }) {
    const video = titleFrom(params);
    const tmdbId = video?.type === "movie" && (await tmdbIdOf(tmdb, video));
    return { ...(tmdbId ? await seriesOf({ tmdb, tmdbId, memory }) : { name: "", films: [] }), complete: true };
  },

  /** Rows of Discover: `top` for today's ten, `home` for what just came out, `soon` for theaters, `shelves` for the day's other rows, `shelf` for one of them and `wall` for a part of The Wall. */
  async lists({ tmdb, memory, params }) {
    const which = params.get("which");
    if (which === "top") return await topTen({ tmdb, memory });
    if (which === "home") return { films: await newAtHome({ tmdb, memory }) };
    if (which === "soon") {
      const trailerOf = async (tmdbId) => (await extrasOf({ tmdb, tmdbId, type: "movie", memory })).trailers[0];
      return { films: await comingSoon({ tmdb, memory, trailerOf }) };
    }
    if (which === "shelves") return { shelves: shelvesOf(params.get("kind")) };
    if (which === "shelf") return { films: await shelf({ kind: params.get("kind"), id: params.get("id"), tmdb, memory }) };
    if (which === "wall") return { films: await wallPart({ part: params.get("part"), memory }) };
    return { films: [] };
  },

  async spent({ config }) {
    return { spent: await spentWith(config.ai) };
  },

  async release({ tmdb, params }) {
    return { release: await releaseOf(tmdb, parseVideoId(params.get("type"), params.get("id"))) };
  },

  async search({ config, tmdb, params }) {
    const query = clip(params.get("q"), 100);
    if (query.length < 2) return { results: [] };
    const data = await tmdb.get("/search/multi", { query, include_adult: String(config.adult) });
    const shown = (data.results || []).filter((r) => ["movie", "tv"].includes(r.media_type)).slice(0, 12);
    return {
      results: shown.map((r) => ({
        type: r.media_type === "movie" ? "movie" : "series", id: `tmdb:${r.id}`, title: displayTitle(r), year: releaseDate(r).slice(0, 4),
        poster: r.poster_path ? `https://image.tmdb.org/t/p/w154${r.poster_path}` : null,
      })),
    };
  },

  async episodes({ tmdb, params }) {
    const id = /^tmdb:(\d{1,9})$/.exec(params.get("id") || "")?.[1];
    if (!id) return { seasons: [] };
    const show = await tmdb.get(`/tv/${id}`);
    return { seasons: (show.seasons || []).filter((s) => s.episode_count).map((s) => ({ season: s.season_number, name: s.name, episodes: s.episode_count })) };
  },

  async person({ tmdb, params }) {
    const id = Number(params.get("id"));
    if (!Number.isInteger(id) || id < 1) return { person: null };
    const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") || "") ? params.get("date") : null;
    return { person: await describePerson(tmdb, id, { except: Number(params.get("except")), date, today: new Date().toISOString().slice(0, 10) }) };
  },
};

const MAX_SHOWN = 400;
/** The cheap model, asked twice for each row of films and shows. */
const BY_HAND = { minute: 30, day: 300 };

/** More results for a search, leaving out what the TV already shows. */
async function moreResults(request, { config, memory }) {
  const input = await request.json().catch(() => null);
  const query = clip(input?.query, 300);
  if (!query || (input.type !== "movie" && input.type !== "series")) return json({ error: "Invalid request." }, { status: 400 });
  const seen = (Array.isArray(input.seen) ? input.seen : []).slice(0, MAX_SHOWN)
    .map((s) => ({ id: clip(s?.id, 20), name: clip(s?.name, 120), year: /^\d{4}$/.test(String(s?.year)) ? String(s.year) : "" })).filter((s) => s.name);
  const refused = await tooMany({ household: `more:${householdOf(config)}`, memory, ...BY_HAND });
  if (refused) return json({ error: refused }, { status: 429 });
  const result = await runMore({ config, type: input.type, query, seen });
  console.log(JSON.stringify({ event: "more", type: input.type, status: result.status, seen: seen.length, ...result.stats }));
  if (result.status === "error" && !result.metas.length) return json({ error: result.message }, { status: 502 });
  return json({ items: result.metas.map(({ id, name, poster, releaseInfo }) => ({ id, name, poster, year: (releaseInfo || "").slice(0, 4) })) });
}

const MAX_LINES = 60_000; // all of a long film's dialogue
const MAX_WATCHED = 12_000;
const RECENT_LINES = 9000; // about the last ten minutes
const DESCRIBE_MS = 5000; // while TMDB is down, the TV gives up before three tries have failed

/** What was said so far, whole lines only, newest kept. */
function dialogueFrom(value, max) {
  if (typeof value !== "string") return "";
  const text = value.replace(/[^\S\n]+/g, " ").replace(/"{3,}/g, '"').trim();
  if (text.length <= max) return text;
  const end = text.slice(-max);
  return end.slice(end.indexOf("\n") + 1);
}

const SCORES_MS = 300; // after the title is known; the model can look them up too
const MAX_FACTS = 8000;
/** A small JPEG from the app's own seek bar pictures. */
const STILL = /^data:image\/jpeg;base64,[A-Za-z0-9+/]{100,260000}={0,2}$/;

/** What the app says of itself, without an address or key that a file's name may carry. */
const plainFacts = (value) =>
  typeof value === "string"
    ? value.replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "").replace(/\b[A-Za-z0-9]{32,}\b/g, "").replace(/"{3,}/g, '"').slice(0, MAX_FACTS).trim()
    : "";

const SCORE_NAMES = { imdb: "IMDb", tomatoes: "Rotten Tomatoes critics", tomatoesAudience: "Rotten Tomatoes audience", metacritic: "Metacritic", letterboxd: "Letterboxd" };
const AWARD_NAMES = { oscar: "Oscars", emmy: "Emmys", globe: "Golden Globes", bafta: "BAFTAs" };
const scoresLine = (known) =>
  [...(known?.scores || []).map(({ source, value, scale }) => `${SCORE_NAMES[source] || source} ${value}${scale === 100 ? "%" : ` of ${scale}`}`),
    known?.win && `won ${known.win.count} ${AWARD_NAMES[known.win.award]}`].filter(Boolean).join(", ");

/** For a player that knows a title only by name. */
async function findByName(tmdb, { type, name, year, season, episode }) {
  const query = clip(name, 200);
  if (!query || (type !== "movie" && type !== "series")) return null;
  const when = /^\d{4}$/.test(String(year)) ? String(year) : undefined;
  const series = type === "series";
  const data = await tmdb.get(series ? "/search/tv" : "/search/movie", { query, ...(when && !series && { year: when }) });
  const found = data.results?.[0];
  return found ? parseVideoId(type, `tmdb:${found.id}${series ? `:${Number(season)}:${Number(episode)}` : ""}`) : null;
}

/** What is known without TMDB, so a question still says what it is about. */
const byNameOnly = ({ type, name, year, season, episode }) =>
  clip(name, 200) && (type === "movie" || type === "series")
    ? { type, title: clip(name, 200), year: /^\d{4}$/.test(String(year)) ? String(year) : "", season: Number(season) || undefined, episode: Number(episode) || undefined, cast: [] }
    : null;

async function askQuestion(request, { config, tmdb, memory }) {
  let input;
  try {
    input = await request.json();
  } catch {
    return json({ error: "Invalid request." }, { status: 400 });
  }
  const question = clip(input?.question, 500);
  if (!question) return json({ error: "Ask something first." }, { status: 400 });
  // Asked with the talk button outside the player. The page of a show names no episode.
  const browsing = input.browsing === true;
  const id = browsing && input.type === "series" && /^[\w:]+$/.test(input.id) ? `${input.id}:1:1` : input.id;
  // Costs nothing, so it doesn't wait for the count.
  const described = (async () => {
    const video = parseVideoId(input.type, id) || (await findByName(tmdb, browsing ? { ...input, season: 1, episode: 1 } : input));
    return video && (await describe(tmdb, video));
  })().catch(() => null);
  const refused = await tooMany({ household: householdOf(config), memory });
  if (refused) {
    console.log(JSON.stringify({ event: "question", refused: true }));
    return json({ error: refused }, { status: 429 });
  }
  const recap = input.recap === true && !browsing;
  const scored = described.then((w) => w && factsOf({ tmdb, memory, video: { type: w.type, id: w.id } })).then(scoresLine).catch(() => "");
  const position = typeof input.position === "number" && input.position >= 0 && input.position < 1000 ? input.position : undefined;
  const known = await Promise.race([described, new Promise((resolve) => setTimeout(resolve, DESCRIBE_MS).unref())]);
  const watching = known || byNameOnly(input);
  const scores = await Promise.race([scored, new Promise((resolve) => setTimeout(resolve, SCORES_MS, "").unref())]);
  const history = (Array.isArray(input.history) ? input.history : []).slice(-6)
    .map((turn) => ({ question: clip(turn?.question, 500), answer: clip(turn?.answer, 1500) })).filter((turn) => turn.question && turn.answer);
  // A TV that can be controlled sends every line with its time; the answer still only gets what was said so far.
  const player = browsing ? { browsing } : readPlayer(input.player);
  if (player) Object.assign(player, { build: Number(input.build) || 0, settings: readSettings(input.settings) });
  const still = !recap && modelFor(config.ai).sees && STILL.test(input.still || "") ? input.still : undefined;
  const script = player && !browsing ? readScript(input.script) : [];
  const at = (position || 0) * 60;
  const said = script.length ? script.filter((line) => line.at <= at + 1).map((line) => line.text).join("\n") : input.dialogue;
  const messages = buildQuestion({
    watching, question, history, spoilers: input.spoilers === true, startedAt: Number(input.startedAt) || null,
    truth: browsing && input.truth === true && !!watching,
    facts: plainFacts(input.facts), scores, still,
    watched: typeof input.watched === "string" ? input.watched.replace(/"{3,}/g, '"').slice(0, MAX_WATCHED) : "",
    library: plainFacts(input.library),
    about: clip(input.about, 100), position, recap, tv: input.tv === true, player, browsing,
    dialogue: dialogueFrom(said, recap ? MAX_LINES : RECENT_LINES), today: new Date().toISOString().slice(0, 10),
  });
  const started = Date.now();
  // The question itself is private and stays out of the logs.
  // `heard` is only when dictated text changed and how long it was, to tune how soon the TV's keyboard closes.
  const heard = /^[\d m|-]{1,1500}$/.test(input.heard || "") ? input.heard : undefined;
  const onDone = (info) => console.log(JSON.stringify({ event: "question", known: !!known, tv: input.tv === true, browsing, heard, ...info, ms: Date.now() - started }));
  const title = watching ? `${watching.title}${watching.year ? ` (${watching.year})` : ""}${watching.season !== undefined ? `, season ${watching.season}, episode ${watching.episode}` : ""}` : clip(input.name, 200) || "unknown";
  // A scene asked for before it played is only looked for, without asking first what they want.
  const find = player && !browsing && !recap ? clip(input.find, 200) : "";
  const look = {
    tmdb, memory, zone: clip(input.zone, 60),
    // Faces and posters that an answer may show, from what is known and what gets looked up.
    pictures: (known?.cast || []).map(({ name, photo }) => ({ name, url: photo, of: "person" })),
    // Of this show, nothing later than what plays may be told.
    seen: browsing || !known || known.type !== "series" ? null : { tmdbId: known.tmdbId, season: known.season, episode: known.episode },
    trailerOf: async (tmdbId) => (await extrasOf({ tmdb, tmdbId, type: "movie", memory })).trailers[0],
  };
  const remote = player && !recap ? { player, script, question, title, position: at, body: config.ai.body, find, look } : undefined;
  return new Response(answer({ config, messages, signal: request.signal, onDone, remote }), {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no", "Referrer-Policy": "no-referrer" },
  });
}

async function ask(request, { token, name, url }) {
  const config = decryptConfig(token);
  if (!config) return json({ error: "This link can no longer be read. Make a new one on the configure page." }, { status: 404 });
  const memory = openMemory();
  const tmdb = createTmdb({ ...config.tmdb, adult: config.adult, memory });
  if (name === "question") {
    if (request.method !== "POST") return json({ error: "Use POST." }, { status: 405 });
    return await askQuestion(request, { config, tmdb, memory });
  }
  if (name === "more") {
    if (request.method !== "POST") return json({ error: "Use POST." }, { status: 405 });
    return await moreResults(request, { config, memory });
  }
  if (name === "refine") {
    if (request.method !== "POST") return json({ error: "Use POST." }, { status: 405 });
    const input = await request.json().catch(() => null);
    const [search, said] = [clip(input?.search, 300), clip(input?.said, 300)];
    if (!search || !said) return json({ error: "Invalid request." }, { status: 400 });
    const refused = await tooMany({ household: `refine:${householdOf(config)}`, memory, ...BY_HAND });
    if (refused) return json({ error: refused }, { status: 429 });
    const started = Date.now();
    const next = await refine({ ai: config.ai, search, said, signal: request.signal }).catch(() => null);
    console.log(JSON.stringify({ event: "refine", changed: !!next, ms: Date.now() - started }));
    return json({ search: next });
  }
  if (name === "start") {
    if (request.method !== "POST") return json({ error: "Use POST." }, { status: 405 });
    const { ms, warm, build } = await request.json().catch(() => ({}));
    // How long the TV took to its first picture, not of what.
    if (Number.isFinite(ms)) console.log(JSON.stringify({ event: "start", ms: Math.round(ms), warm: warm === true, build: Number(build) || 0 }));
    return json({ ok: true });
  }
  if (name === "report") {
    if (request.method !== "POST") return json({ error: "Use POST." }, { status: 405 });
    const input = await request.json().catch(() => null);
    if (typeof input?.text !== "string" || !input.text.trim()) return json({ error: "Invalid request." }, { status: 400 });
    return json({ code: saveReport({ text: input.text, memory }) });
  }
  if (name === "pair") {
    if (request.method !== "POST") return json({ error: "Use POST." }, { status: 405 });
    const { code } = await request.json().catch(() => ({}));
    if (await finishPairing({ code, token, memory })) return json({ ok: true });
    return json({ error: "No TV shows that code. Check it, or get a new one on the TV." }, { status: 404 });
  }
  if (!Object.hasOwn(asks, name)) return json({ error: "Not found" }, { status: 404 });
  try {
    const data = await asks[name]({ config, tmdb, memory, params: url.searchParams });
    if (name === "lists") return json(data, Object.values(data).every((list) => list.length) ? { cache: cacheFor(HOUR, HOUR, 6 * HOUR) } : {});
    return json(data, STEADY.has(name) && data.complete ? { cache: cacheFor(HOUR, DAY) } : {});
  } catch (error) {
    if (error instanceof TmdbError) return json({ error: error.message }, { status: 502 });
    throw error;
  }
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

/** Live TV as its own add-on: /live/all/... holds nothing private. */
const LIVE_NAMES = ["all", "portland"]; // The second is the address already installed.

async function live({ parts, origin }) {
  const memory = openMemory();
  if (parts.length === 2 && parts[1] === "refresh") {
    // Once an hour at most, whoever asks.
    if (await memory.get("live-refresh")) return json({ ok: true, fresh: true });
    memory.set("live-refresh", 1, HOUR);
    const { channels } = await liveOf({ memory, fresh: true });
    return json({ ok: true, channels: channels.length });
  }
  if (parts.length === 2 && parts[1] === "check") {
    // It takes minutes, so it goes on after the answer, which tells how the last one went.
    // Twice an hour at most, whoever asks.
    const busy = await memory.get("live-checking");
    if (!busy) {
      memory.set("live-checking", 1, 1800);
      memory.later(liveOf({ memory }).then((live) => checkSome({ live, memory })).then((said) => {
        memory.set("live-check-last", said, 7 * 86_400);
        console.log(JSON.stringify({ event: "live-check", ...said }));
      }).catch((error) => console.log(JSON.stringify({ event: "live-check-failed", message: error.message }))));
    }
    return json({ ok: true, started: !busy, last: (await memory.get("live-check-last")) || null });
  }
  const [, name, resource, type, ...rest] = parts;
  if (!LIVE_NAMES.includes(name)) return json({ error: "Not found" }, { status: 404 });
  if (resource === "manifest.json" && parts.length === 3) return json(liveManifest(origin), { cache: cacheFor(HOUR, HOUR) });
  if (resource === "go" && parts.length === 5 && /^\d\.m3u8$/.test(rest[0])) {
    const address = liveAddress(await liveOf({ memory, later: memory.later }), decodeURIComponent(type), Number(rest[0][0]));
    return address ? new Response(null, { status: 302, headers: { ...CORS, Location: address, "Cache-Control": cacheFor(0, 600) } }) : json({ error: "Not found" }, { status: 404 });
  }
  if (type !== "tv" || !rest.length || !rest.at(-1).endsWith(".json")) return json({ error: "Not found" }, { status: 404 });
  const [id, extra = ""] = rest.join("/").slice(0, -5).split("/");
  const [plays, all] = await Promise.all([playsOf(memory), liveOf({ memory, later: memory.later })]);
  const now = playable(all, plays);
  if (resource === "catalog" && decodeURIComponent(id) === "live") return json(liveCatalog(now, new URLSearchParams(extra), origin), { cache: cacheFor(300, HOUR, HOUR) });
  if (resource === "meta") return json(liveMeta(now, decodeURIComponent(id), origin), { cache: cacheFor(300, HOUR) });
  if (resource === "stream") return json(liveStreams(now, decodeURIComponent(id), `${origin}/live/${name}`, { gone: (url) => isGone(plays, url), sharp: (url) => sharpOf(plays, url), plays: (url) => didPlay(plays, url) }), { cache: cacheFor(0, 60) });
  return json({ error: "Not found" }, { status: 404 });
}

/** Games with the channel that shows each: nothing private, the same for everyone. */
async function sports() {
  const memory = openMemory();
  // Without Live TV the games are still worth showing.
  const live = Promise.all([liveOf({ memory, later: memory.later }), playsOf(memory)]).then(([all, plays]) => playable(all, plays)).catch((error) => {
    console.log(JSON.stringify({ event: "sports-channels", message: error.message }));
    return { channels: [] };
  });
  try {
    const page = await sportsPage({ live, memory });
    return json(page, { cache: page.live ? cacheFor(0, 25, 300) : cacheFor(0, 120, 600) });
  } catch (error) {
    console.log(JSON.stringify({ event: "sports-failed", message: error.message }));
    return json({ error: "No answer from the sports feed." }, { status: 502 });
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
    if (parts[1] === "ask" && parts.length === 3) return await ask(request, { token: parts[0], name: parts[2], url });
    if (parts[0] === "pair" && parts.length === 1) {
      if (request.method !== "POST") return json({ error: "Use POST." }, { status: 405 });
      return json(startPairing(openMemory()));
    }
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "Not found" }, { status: 404 });
    if (parts[0] === "live") return await live({ parts, origin });
    if (parts.length === 1 && parts[0] === "sports") return await sports();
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
    if (parts.length === 2 && parts[0] === "app" && parts[1] === "tv") return json(TV_APP, { cache: cacheFor(0, 300) });
    if (parts.length === 3 && parts[0] === "app" && parts[1] === "report") {
      const report = await readReport(parts[2], openMemory());
      return json(report || { error: "No report under those words." }, { status: report ? 200 : 404 });
    }
    if (parts[0] === "pair" && parts.length === 2) return json({ token: await pairedLink({ secret: parts[1], memory: openMemory() }) });
    if (parts.length === 1 && parts[0] === "manifest.json") return json(buildManifest(origin, null), { cache: cacheFor(HOUR, HOUR) });
    if (parts.length === 2 && parts[1] === "manifest.json") {
      const config = decryptConfig(parts[0]);
      return json(buildManifest(origin, config), { cache: config ? cacheFor(HOUR, HOUR) : "no-store" });
    }
    if (parts[1] === "subtitles" && (parts.length === 4 || parts.length === 5) && parts.at(-1).endsWith(".json")) {
      return await subtitles({ token: parts[0], type: parts[2], id: decodeURIComponent(parts[3]).replace(/\.json$/, "") });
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
