import { LruCache } from "./cache.js";

const IMAGE = "https://image.tmdb.org/t/p";
const available = new LruCache({ max: 5000, ttlMs: 24 * 3_600_000 });
const PROBE_MS = 2500;

export const tmdbImage = (path, size) => (path ? `${IMAGE}/${size}${path}` : undefined);

/**
 * The poster for a title. RPDB has no badge for some titles, and a missing
 * image is a blank tile on a TV, so its answer is checked and the TMDB poster
 * is used unless RPDB confirms it has one.
 */
export async function posterFor(posters, imdbId, posterPath) {
  const plain = tmdbImage(posterPath, "w500");
  if (posters.source === "custom") return posters.pattern.replaceAll("{imdb_id}", imdbId);
  if (posters.source !== "rpdb") return plain;

  const url = `https://api.ratingposterdb.com/${encodeURIComponent(posters.key)}/imdb/${posters.style}/${imdbId}.jpg`;
  let ok = available.get(url);
  if (ok === undefined) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_MS) });
      res.body?.cancel().catch(() => {});
      ok = res.ok;
      if (ok || res.status === 404) available.set(url, ok);
    } catch {
      ok = false;
    }
  }
  return ok ? url : plain;
}
