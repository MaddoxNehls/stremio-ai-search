import { displayTitle, releaseDate } from "./tmdb.js";

/**
 * Lists the TV app asks for: what the country watches today, what just came
 * out at home, what comes to theaters, and the films of one series in order.
 */
export const JUSTWATCH = "https://apis.justwatch.com/graphql";
export const WAIT_MS = 6000;
const HOUR = 3600;
const DAY_MS = 86_400_000;

const dayAt = (at) => new Date(at).toISOString().slice(0, 10);

export const kept = async (memory, key, seconds, find) => {
  const known = await memory.get(key, 600);
  if (known) return known;
  const found = await find();
  if (found.length) memory.set(key, found, seconds);
  return found;
};

export const CHART = (kind) => `query{streamingCharts(country:US,first:14,filter:{objectType:${kind},category:DAILY_POPULARITY_SAME_CONTENT_TYPE}){edges{streamingChartInfo{rank}node{content(country:US,language:"en"){title originalReleaseYear externalIds{imdbId tmdbId}}}}}}`;

async function chart({ tmdb, type, get }) {
  const res = await get(JUSTWATCH, {
    method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
    body: JSON.stringify({ query: CHART(type === "movie" ? "MOVIE" : "SHOW") }), signal: AbortSignal.timeout(WAIT_MS),
  });
  if (!res.ok) throw new Error(`JustWatch answered ${res.status}`);
  const edges = (await res.json()).data?.streamingCharts?.edges || [];
  const found = await Promise.all(edges.map(async ({ node }) => {
    const { title, originalReleaseYear, externalIds } = node?.content || {};
    const id = externalIds?.imdbId || (externalIds?.tmdbId && (await tmdb.details(type, externalIds.tmdbId).catch(() => null))?.imdb_id);
    return title && /^tt\d+$/.test(id || "") ? { id, type, name: title, year: String(originalReleaseYear || "") } : null;
  }));
  return found.filter(Boolean).slice(0, 10);
}

/** Today's ten, for both kinds. One that doesn't answer is left empty. */
export async function topTen({ tmdb, memory, now = Date.now(), get = fetch }) {
  const [movies, series] = await Promise.all(["movie", "series"].map((type) =>
    kept(memory, `top10:${type}:${dayAt(now - 10 * 3_600_000)}`, 6 * HOUR, () => chart({ tmdb, type, get })).catch((error) => {
      console.log(JSON.stringify({ event: "chart-failed", type, message: error.message }));
      return [];
    })));
  return { movies, series };
}

const named = (item, extra) => ({ id: item.imdb_id, type: "movie", name: displayTitle(item), year: releaseDate(item).slice(0, 4), poster: item.poster_path ? `https://image.tmdb.org/t/p/w342${item.poster_path}` : "", ...extra });

/** Details for each with an IMDb number, in the order given. */
async function withNumbers(tmdb, list, extra = () => ({})) {
  const full = await Promise.all(list.map((item) => tmdb.details("movie", item.id).catch(() => null)));
  return full.flatMap((item, i) => (/^tt\d+$/.test(item?.imdb_id || "") ? [named(item, extra(list[i], item))] : []));
}

/** Films that can be watched at home since the last few weeks, the most wanted first. Like the charts, it changes at night. */
export const newAtHome = ({ tmdb, memory, now = Date.now() }) => kept(memory, `athome1:${dayAt(now - 10 * 3_600_000)}`, 12 * HOUR, async () => {
  const base = {
    region: "US", with_release_type: "4", sort_by: "popularity.desc", "release_date.gte": dayAt(now - 30 * DAY_MS), "release_date.lte": dayAt(now),
    // An old film on sale again isn't new.
    "primary_release_date.gte": dayAt(now - 400 * DAY_MS), "vote_count.gte": "15", with_original_language: "en",
  };
  const pages = await Promise.all(["1", "2"].map((page) => tmdb.discover("movie", { ...base, page }, 3_600_000)));
  const list = pages.flat().filter((item) => item.poster_path && !item.adult).slice(0, 24);
  return await withNumbers(tmdb, list);
});

/**
 * What comes to theaters next, soonest first among the ones people wait for,
 * each with its trailer. `trailerOf` gives none for a film that has none yet.
 */
export const comingSoon = ({ tmdb, memory, trailerOf, now = Date.now() }) => kept(memory, `soon3:${dayAt(now - 10 * 3_600_000)}`, 12 * HOUR, async () => {
  const base = {
    region: "US", with_release_type: "3", sort_by: "popularity.desc", "release_date.gte": dayAt(now + DAY_MS), "release_date.lte": dayAt(now + 240 * DAY_MS),
    "primary_release_date.gte": dayAt(now - 60 * DAY_MS), with_original_language: "en",
  };
  const pages = await Promise.all(["1", "2"].map((page) => tmdb.discover("movie", { ...base, page }, 3_600_000)));
  const list = pages.flat().filter((item) => item.poster_path && item.backdrop_path && !item.adult).slice(0, 26);
  const soon = await withNumbers(tmdb, list, (item, full) => ({ tmdbId: item.id, date: item.release_date || "", backdrop: `https://image.tmdb.org/t/p/w1280${item.backdrop_path}`, overview: full.overview || "" }));
  const ahead = soon.filter((item) => item.date > dayAt(now));
  const trailers = await Promise.all(ahead.map((item) => trailerOf(item.tmdbId).catch(() => null)));
  return ahead.flatMap(({ tmdbId, ...item }, i) => (trailers[i] ? [{ ...item, trailer: trailers[i] }] : [])).sort((a, b) => a.date.localeCompare(b.date));
});

/** "Part 2 of 3": the films of the series this one belongs to, in the order they came out. */
export async function seriesOf({ tmdb, tmdbId, memory, now = Date.now() }) {
  const film = await tmdb.details("movie", tmdbId);
  const collection = film.belongs_to_collection;
  if (!collection?.id) return { name: "", films: [] };
  const films = await kept(memory, `saga1:${collection.id}`, 3 * 86_400, async () => {
    const parts = (await tmdb.collection(collection.id)).filter((p) => p.release_date && p.release_date <= dayAt(now) && p.poster_path).sort((a, b) => a.release_date.localeCompare(b.release_date));
    return await withNumbers(tmdb, parts.slice(0, 30));
  });
  return { name: String(collection.name || "").replace(/ Collection$/, ""), films };
}
