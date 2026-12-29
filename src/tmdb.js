import { LruCache } from "./cache.js";
import { titleKey } from "./query.js";

const BASE = "https://api.themoviedb.org/3";
const HOUR = 3_600_000;
const cache = new LruCache({ max: 6000, ttlMs: 12 * HOUR });
const inFlight = new Map();

// TMDB allows roughly 40 requests a second per IP address.
const RATE = { perSecond: 40, tokens: 40, last: Date.now() };
const MAX_CONNECTIONS = 24;
let active = 0;
const waiting = [];

async function acquire() {
  if (active >= MAX_CONNECTIONS) await new Promise((resolve) => waiting.push(resolve));
  else active++;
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
    await acquire();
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
  return [item.title, item.name, item.original_title, item.original_name].some((t) => t && titleKey(t) === key);
}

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
      // Subtitles come and go: "Birdman" and "Birdman or (The Unexpected Virtue of Ignorance)".
      const other = titleKey(displayTitle(item));
      const [short, long] = key.length < other.length ? [key, other] : [other, key];
      if (short.length >= 5 && long.startsWith(`${short} `)) score = 40 - gap * 10;
    }
    if (score) score += Math.min(9, Math.log10(votes + 1) * 2);
    if (score > (best?.score || 0)) best = { item, score };
  }
  return best?.item || null;
}

export function createTmdb({ key, language, adult = false, signal }) {
  const bearer = key.startsWith("ey");
  const headers = { Accept: "application/json", ...(bearer && { Authorization: `Bearer ${key}` }) };

  function get(path, params = {}, ttlMs) {
    const query = new URLSearchParams({ language, ...params });
    query.sort();
    const cacheKey = `${path}?${query}`;
    const hit = cache.get(cacheKey);
    if (hit) return Promise.resolve(hit);
    // Shared only within one search: requests carry that search's abort signal.
    const flightKey = signal ? null : cacheKey;
    if (flightKey && inFlight.has(flightKey)) return inFlight.get(flightKey);
    if (!bearer) query.set("api_key", key);
    const promise = request(`${BASE}${path}?${query}`, headers, signal)
      .then((data) => {
        cache.set(cacheKey, data, ttlMs);
        return data;
      })
      .finally(() => flightKey && inFlight.delete(flightKey));
    if (flightKey) inFlight.set(flightKey, promise);
    return promise;
  }

  const list = (path, params, ttlMs) => get(path, params, ttlMs).then((data) => data.results || []);
  const includeAdult = String(adult);

  const api = {
    get,
    check: () => get("/configuration", {}, 1),
    search: (type, query, params = {}) =>
      list(`/search/${mediaPath(type)}`, { query, include_adult: includeAdult, ...params }),
    details: (type, id) => get(`/${mediaPath(type)}/${id}`, { append_to_response: "external_ids" }),
    recommendations: (type, id) => list(`/${mediaPath(type)}/${id}/recommendations`),
    collection: (id) => get(`/collection/${id}`).then((data) => data.parts || []),
    discover: (type, params, ttlMs) =>
      list(`/discover/${mediaPath(type)}`, { include_adult: includeAdult, ...params }, ttlMs),

    /** Resolves a model-written title to a real TMDB entry, or null. */
    async find(type, title, year) {
      if (year) {
        // For movies `year` also covers festival and regional releases.
        const param = type === "movie" ? "year" : "first_air_date_year";
        const match = pickMatch(await api.search(type, title, { [param]: year }), title, year);
        if (match) return match;
      }
      return pickMatch(await api.search(type, title), title, year);
    },

    async findCollection(name) {
      const key = titleKey(name).replace(/ (franchise|collection|saga|series|movies|films)$/, "");
      const results = await list("/search/collection", { query: key });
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
      const data = await get(`/person/${person.id}/${type === "movie" ? "movie" : "tv"}_credits`);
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
