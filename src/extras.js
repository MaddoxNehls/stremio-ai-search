import { LruCache } from "./cache.js";

/**
 * Trailers and extras: the official videos TMDB lists for a title, which are
 * on YouTube. A length isn't known, so `seconds` is 0.
 */
const DAY = 86_400;
const kept = new LruCache({ max: 400, ttlMs: 6 * 3_600_000 });

/** TMDB's words -> what the TV shows. */
const KINDS = { "Behind the Scenes": "making", Featurette: "making", Clip: "scene", Bloopers: "bloopers" };
/** Ads for tickets, tricks and anniversaries aren't what a trailer is asked for. */
const NOT_IT = /\b(tv spot|spot|teaser|promo|first look|sneak peek|imax|dolby|tickets?|re-?release|anniversary|now playing|sign language|asl|audio described)\b/i;
const DELETED = /\bdeleted scene/i;
const INTERVIEW = /\b(interview|q ?& ?a|in conversation)\b/i;

const read = (one) => ({
  title: one.name || "", url: `https://www.youtube.com/watch?v=${one.key}`, image: `https://i.ytimg.com/vi/${one.key}/hq720.jpg`, seconds: 0,
  ...(one.size >= 2160 ? { width: 3840, height: 2160 } : one.size >= 1080 ? { width: 1920, height: 1080 } : { width: 1280, height: 720 }),
});

/** Sharp first, then the official ones, then a whole trailer rather than a teaser; the last one made is the final one. */
const rank = (v) => (v.size >= 1080 ? 60 : 0) + (v.official ? 30 : 0) + (NOT_IT.test(v.name) ? -50 : 0) + (/\b(official|final|main) trailer\b/i.test(v.name) ? 10 : 0);

export function sortExtras(list) {
  const all = list.filter((v) => v.site === "YouTube" && /^[\w-]{11}$/.test(v.key || "") && v.size >= 720 && (!v.iso_639_1 || v.iso_639_1 === "en"));
  const newest = (a, b) => String(b.published_at || "").localeCompare(String(a.published_at || ""));
  const trailers = all.filter((v) => v.type === "Trailer").sort((a, b) => rank(b) - rank(a) || newest(a, b)).slice(0, 4);
  const seen = new Set();
  const extras = all.filter((v) => {
    const name = String(v.name || "").toLowerCase();
    if (!KINDS[v.type] || !v.official || !name || seen.has(name) || NOT_IT.test(name)) return false;
    return seen.add(name);
  }).map((v) => ({ ...read(v), kind: DELETED.test(v.name) ? "deleted" : INTERVIEW.test(v.name) ? "interview" : KINDS[v.type] }));
  // What was made around it before the bits of the film itself, which give things away.
  extras.sort((a, b) => (a.kind === "scene") - (b.kind === "scene"));
  return { trailers: trailers.map(read), extras: extras.slice(0, 20) };
}

/** Nothing found is an answer; a bad moment is an error. */
export async function extrasOf({ tmdb, tmdbId, type, memory }) {
  const key = `extras2:${type}:${tmdbId}`;
  const known = kept.get(key) || (await memory.get(key));
  if (known) return known;
  const { results } = await tmdb.get(`/${type === "movie" ? "movie" : "tv"}/${tmdbId}/videos`, { include_video_language: "en,null" });
  const found = sortExtras(results || []);
  kept.set(key, found);
  memory.set(key, found, found.trailers.length ? 7 * DAY : DAY);
  return found;
}
