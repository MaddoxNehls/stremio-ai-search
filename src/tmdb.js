import { LruCache } from "./cache.js";
import { sameKey, titleKey } from "./query.js";

const BASE = "https://api.themoviedb.org/3";
const HOUR = 3_600_000;
const cache = new LruCache({ max: 6000, ttlMs: 12 * HOUR });

// TMDB allows roughly 40 requests a second per IP address.
const RATE = { perSecond: 40, tokens: 40, last: Date.now() };
const MAX_CONNECTIONS = 24;
let active = 0;
const waiting = [];

async function acquire(signal) {
  if (active >= MAX_CONNECTIONS) await new Promise((resolve) => waiting.push(resolve));
  else active++;
  // An abandoned lookup must not use up the allowance of the ones that matter.
  if (signal?.aborted) {
    release();
    throw signal.reason;
  }
  const now = Date.now();
  RATE.tokens = Math.min(RATE.perSecond, RATE.tokens + ((now - RATE.last) / 1000) * RATE.perSecond) - 1;
  RATE.last = now;
  if (RATE.tokens < 0) await sleep((-RATE.tokens / RATE.perSecond) * 1000);
}

// A finished request hands its slot straight to the next waiter.
function release() {
  const next = waiting.shift();
  if (next) next();
  else active--;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class TmdbError extends Error {
  constructor(status) {
    super(status === 401 ? "TMDB rejected the API key." : `TMDB request failed (${status || "network"}).`);
    this.status = status;
  }
}

async function request(url, headers, signal) {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    await acquire(signal);
    let status = 0;
    let retryAfter = 0;
    try {
      signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(6000);
      const res = await fetch(url, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (res.ok) return await res.json();
      status = res.status;
      retryAfter = Number(res.headers.get("retry-after")) || 0;
      await res.body?.cancel();
    } catch (error) {
      if (signal?.aborted) throw error;
    } finally {
      release();
    }
    const retryable = status === 0 || status === 429 || status >= 500;
    if (!retryable || attempt >= 2) throw new TmdbError(status);
    await sleep(Math.min(2000, retryAfter * 1000 || 250 * 2 ** attempt));
  }
}

export const mediaPath = (type) => (type === "movie" ? "movie" : "tv");
export const releaseDate = (item) => item.release_date || item.first_air_date || "";
export const displayTitle = (item) => item.title || item.name || "";

/** True when a search result is the title the query or the model named. */
export function isSameTitle(item, key) {
  return [item.title, item.name, item.original_title, item.original_name].some((t) => sameKey(titleKey(t), key));
}

// "Dune" for "Dune: Part One", "Birdman" for "Birdman or (The Unexpected ...)".
const mainTitle = (title) => titleKey(title.split(/:|\(| [-–] /)[0]).replace(/ or$/, "");

/**
 * Picks the result that really is "title (year)", or null. TMDB always returns
 * its nearest hits, so an invented title must be rejected here rather than
 * resolved to whatever film ranks first.
 */
export function pickMatch(results, title, year) {
  const key = titleKey(title);
  if (!key) return null;
  let best = null;
  for (const item of results || []) {
    const itemYear = Number(releaseDate(item).slice(0, 4));
    const gap = year && itemYear ? Math.abs(itemYear - year) : year ? 99 : 0;
    const votes = item.vote_count || 0;
    let score = 0;
    if (isSameTitle(item, key)) {
      if (gap <= 1) score = 100 - gap * 10;
      else if (gap <= 3 && votes >= 50) score = 60 - gap;
    } else if (gap <= 1 && votes >= 20) {
      const other = displayTitle(item);
      if (sameKey(mainTitle(title), titleKey(other)) || sameKey(key, mainTitle(other))) score = 40 - gap * 10;
    }
    if (score) score += Math.min(9, Math.log10(votes + 1) * 2);
    if (score > (best?.score || 0)) best = { item, score };
  }
  return best?.item || null;
}

// What is kept of a title: only what search.js reads, so the saved copy is small.
const ITEM_FIELDS = [
  "id", "title", "name", "original_title", "original_name", "release_date", "first_air_date", "genre_ids",
  "original_language", "poster_path", "vote_count", "vote_average", "adult",
];
const DETAIL_FIELDS = [
  ...ITEM_FIELDS, "genres", "overview", "backdrop_path", "imdb_id", "runtime", "status", "last_air_date", "belongs_to_collection",
];
const pick = (source, fields) => Object.fromEntries(fields.filter((f) => source[f] != null).map((f) => [f, source[f]]));

function slimDetails(data) {
  const slim = pick(data, DETAIL_FIELDS);
  slim.imdb_id ||= data.external_ids?.imdb_id;
  // For a series, the length of an episode.
  slim.runtime ||= data.episode_run_time?.[0] || data.last_episode_to_air?.runtime || 0;
  return slim;
}

/** Old titles rarely change; new ones still gain posters, votes and episodes. */
function keepFor(item) {
  const DAY = 86_400;
  const settled = Date.now() - Date.parse(item.last_air_date || releaseDate(item)) > 365 * DAY * 1000;
  return settled ? 21 * DAY : DAY;
}

export function createTmdb({ key, language, adult = false, signal, memory }) {
  const bearer = key.startsWith("ey");
  const headers = { Accept: "application/json", ...(bearer && { Authorization: `Bearer ${key}` }) };

  function get(path, params = {}, ttlMs) {
    const query = new URLSearchParams({ language, ...params });
    query.sort();
    const cacheKey = `${path}?${query}`;
    const hit = cache.get(cacheKey);
    if (hit) return Promise.resolve(hit);
    if (!bearer) query.set("api_key", key);
    return request(`${BASE}${path}?${query}`, headers, signal).then((data) => {
      cache.set(cacheKey, data, ttlMs);
      return data;
    });
  }

  /** Looks in this instance, then in the Runtime Cache, and only then asks TMDB. */
  async function remembered(id, load) {
    const local = cache.get(id);
    if (local) return local;
    const kept = await memory?.get(id);
    if (kept) {
      cache.set(id, kept);
      return kept;
    }
    const value = await load();
    if (value) {
      cache.set(id, value);
      memory?.set(id, value, keepFor(value));
    }
    return value;
  }

  const list = (path, params, ttlMs) => get(path, params, ttlMs).then((data) => data.results || []);
  const includeAdult = String(adult);
  // Models answer with English titles, so those are matched against the English
  // index. Details, which are what gets shown, use the viewer's language.
  const english = { language: "en-US" };

  const api = {
    get,
    check: () => get("/configuration", {}, 1),
    search: (type, query, params = {}) =>
      list(`/search/${mediaPath(type)}`, { query, include_adult: includeAdult, ...params }),
    details: (type, id) =>
      remembered(`details:${type}:${id}:${language}`, async () =>
        slimDetails(await get(`/${mediaPath(type)}/${id}`, { append_to_response: "external_ids" }))
      ),
    recommendations: (type, id) => list(`/${mediaPath(type)}/${id}/recommendations`),
    collection: (id) => get(`/collection/${id}`).then((data) => data.parts || []),
    discover: (type, params, ttlMs) =>
      list(`/discover/${mediaPath(type)}`, { include_adult: includeAdult, ...params }, ttlMs),

    /** Resolves a model-written title to a real TMDB entry, or null. */
    find: (type, title, year) =>
      remembered(`find:${type}:${titleKey(title)}:${year || ""}:${adult}`, async () => {
        const match = await api.lookUp(type, title, year);
        return match && pick(match, ITEM_FIELDS);
      }),

    async lookUp(type, title, year) {
      if (year) {
        // For movies `year` also covers festival and regional releases.
        const param = type === "movie" ? "year" : "first_air_date_year";
        const match = pickMatch(await api.search(type, title, { ...english, [param]: year }), title, year);
        if (match) return match;
      }
      return pickMatch(await api.search(type, title, english), title, year);
    },

    async findCollection(name) {
      const key = titleKey(name).replace(/ (franchise|collection|saga|series|movies|films)$/, "");
      const results = await list("/search/collection", { query: key, ...english });
      const strip = (c) => titleKey(c.name).replace(/ (collection|saga|series|trilogy)$/, "");
      const match = results.find((c) => strip(c) === key);
      return match ? api.collection(match.id) : [];
    },

    /** Everything a person is credited for in a role, most notable first. */
    async credits(type, name, role) {
      const people = await list("/search/person", { query: name });
      const key = titleKey(name);
      const exact = people.filter((p) => titleKey(p.name) === key);
      const person = (exact.length ? exact : people).sort((a, b) => (b.popularity || 0) - (a.popularity || 0))[0];
      if (!person) return null;
      const data = await get(`/person/${person.id}/${type === "movie" ? "movie" : "tv"}_credits`, english);
      const acting = role === "actor" || (role !== "director" && role !== "writer" && person.known_for_department === "Acting");
      const jobs = {
        director: /^(Director|Co-Director|Series Director|Creator)$/,
        writer: /^(Writer|Screenplay|Story|Novel|Author|Creator|Teleplay|Book)$/,
      }[role] || /^(Director|Creator|Writer|Screenplay|Producer|Executive Producer|Original Music Composer|Director of Photography)$/;
      const isSelf = (c) => /\b(self|himself|herself|themselves|archive footage|uncredited)\b/i.test(c.character || "");
      const credits = acting
        ? (data.cast || []).filter((c) => !isSelf(c) && !(c.genre_ids || []).some((g) => g === 10767 || g === 10763))
        : (data.crew || []).filter((c) => jobs.test(c.job));
      const unique = [...new Map(credits.map((c) => [c.id, c])).values()];
      const notable = (c) => (c.vote_average || 0) * Math.log10((c.vote_count || 0) + 1);
      return unique.sort((a, b) => notable(b) - notable(a));
    },

    /** TMDB keyword ids for a theme such as "heist", exact names only. */
    async keywords(words) {
      const names = new Set([words.join(" "), words.join(" ").replace(/s$/, "")]);
      const pages = await Promise.all([...names].map((query) => list("/search/keyword", { query })));
      return [...new Set(pages.flat().filter((k) => names.has(k.name.toLowerCase())).map((k) => k.id))];
    },
  };
  return api;
}

export function clearTmdbCache() {
  cache.clear();
}
