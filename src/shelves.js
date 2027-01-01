import { JUSTWATCH, WAIT_MS, kept, withPosters } from "./charts.js";

/**
 * Rows of Discover beside the charts: good titles one doesn't see everywhere.
 * JustWatch picks them by score, votes, age and length, so none asks an AI.
 * Some stand every day, some take turns, and all show other titles each day.
 */
const ENGLISH = { productionCountries: ["US", "GB", "CA", "AU", "IE", "NZ"] };
const ELSEWHERE = { productionCountries: ["KR", "FR", "ES", "DK", "DE", "JP", "MX", "BR", "IT", "SE", "NO"], excludeProductionCountries: ["US", "GB", "CA"] };
const over = (min, votes, most) => ({ imdbScore: { min }, imdbVotes: { min: votes, ...(most && { max: most }) } });
const MOVIE = { objectTypes: ["MOVIE"], ...ENGLISH, excludeGenres: ["ani", "doc"] };
const SHOW = { objectTypes: ["SHOW"], ...ENGLISH, excludeGenres: ["ani", "rly"] };

const SHELVES = {
  movie: {
    daily: {
      gems: { name: "Hidden gems", filter: (year) => ({ ...MOVIE, ...over(7.2, 15_000, 90_000), releaseYear: { min: 1995, max: year - 1 } }) },
      short: { name: "Under 90 minutes", filter: () => ({ ...MOVIE, excludeGenres: ["doc"], ...over(7, 60_000), runtime: { min: 72, max: 91 } }) },
      best: { name: (year) => `The best of ${year}`, filter: (year) => ({ ...MOVIE, ...over(7.2, 30_000), releaseYear: { min: year, max: year } }) },
    },
    turns: {
      thrillers: { name: "Edge of your seat", filter: () => ({ ...MOVIE, ...over(7.4, 150_000), genres: ["trl"] }) },
      comedies: { name: "Comedies that still hold up", filter: () => ({ ...MOVIE, ...over(7, 80_000), genres: ["cmy"], excludeGenres: ["ani", "rma"], releaseYear: { max: 2012 } }) },
      scifi: { name: "Sci-fi worth your time", filter: () => ({ ...MOVIE, ...over(7.2, 100_000), genres: ["scf"] }) },
      nineties: { name: "Straight from the 90s", filter: () => ({ ...MOVIE, ...over(7.4, 120_000), releaseYear: { min: 1990, max: 1999 } }) },
      crime: { name: "Crime at its best", filter: () => ({ ...MOVIE, ...over(7.6, 120_000), genres: ["crm"] }) },
      scary: { name: "Lights off", filter: () => ({ ...MOVIE, ...over(6.8, 60_000), genres: ["hrr"] }) },
      world: { name: "Worth the subtitles", filter: () => ({ objectTypes: ["MOVIE"], ...ELSEWHERE, excludeGenres: ["ani"], ...over(7.5, 80_000) }) },
      eighties: { name: "Straight from the 80s", filter: () => ({ ...MOVIE, ...over(7.3, 100_000), releaseYear: { min: 1980, max: 1989 } }) },
      animated: { name: "Animated, for anyone", filter: () => ({ objectTypes: ["MOVIE"], ...over(7.6, 100_000), genres: ["ani"] }) },
      action: { name: "Big, loud and good", filter: () => ({ ...MOVIE, ...over(7.5, 200_000), genres: ["act"] }) },
      war: { name: "War stories", filter: () => ({ ...MOVIE, ...over(7.5, 80_000), genres: ["war"] }) },
      documentaries: { name: "Better than fiction", filter: () => ({ objectTypes: ["MOVIE"], ...over(7.8, 20_000), genres: ["doc"] }) },
    },
  },
  series: {
    daily: {
      gems: { name: "Hidden gems", filter: (year) => ({ ...SHOW, ...over(8, 10_000, 70_000), releaseYear: { min: 2005, max: year - 1 } }) },
      best: { name: (year) => `New in ${year}`, filter: (year) => ({ ...SHOW, ...over(7.2, 8_000), releaseYear: { min: year, max: year } }) },
      short: { name: "Half an hour at a time", filter: () => ({ ...SHOW, ...over(8, 50_000), runtime: { max: 32 } }) },
    },
    turns: {
      crime: { name: "Crime at its best", filter: () => ({ ...SHOW, ...over(8.2, 80_000), genres: ["crm"] }) },
      scifi: { name: "Sci-fi worth your time", filter: () => ({ ...SHOW, ...over(7.9, 80_000), genres: ["scf"] }) },
      thrillers: { name: "Edge of your seat", filter: () => ({ ...SHOW, ...over(8.2, 80_000), genres: ["trl"] }) },
      world: { name: "Worth the subtitles", filter: () => ({ objectTypes: ["SHOW"], ...ELSEWHERE, excludeGenres: ["ani", "rly"], ...over(7.8, 40_000) }) },
      scary: { name: "Lights off", filter: () => ({ ...SHOW, ...over(7.8, 60_000), genres: ["hrr"] }) },
      documentaries: { name: "Better than fiction", filter: () => ({ objectTypes: ["SHOW"], ...over(8.2, 15_000), genres: ["doc"], excludeGenres: ["rly"] }) },
    },
  },
};
const IN_TURN = 3;
const FOUND = 40;
const SHOWN = 20;
const DAY_MS = 86_400_000;

/** Days as someone on the west coast counts them, so nothing changes in the evening. */
const dayOf = (now) => Math.floor((now - 10 * 3_600_000) / DAY_MS);
/** A year has few good films until spring, so until then it is the last one. */
const yearOf = (now) => new Date(now - 75 * DAY_MS).getUTCFullYear();

/** The rows of a day, by id and name. */
export function shelvesOf(kind, now = Date.now()) {
  const shelves = SHELVES[kind];
  if (!shelves) return [];
  const named = ([id, { name }]) => ({ id, name: typeof name === "function" ? name(yearOf(now)) : name });
  const turns = Object.entries(shelves.turns);
  const from = dayOf(now) * IN_TURN;
  return [...Object.entries(shelves.daily), ...Array.from({ length: IN_TURN }, (_, i) => turns[(from + i) % turns.length])].map(named);
}

function shuffled(list, seed) {
  const rank = (id) => {
    let h = seed ^ 0x811c9dc5;
    for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    return (h ^ (h >>> 13)) >>> 0;
  };
  return [...list].sort((a, b) => rank(a.id) - rank(b.id));
}

const QUERY = `query($filter:TitleFilter,$first:Int!){popularTitles(country:US,first:$first,sortBy:POPULAR,filter:$filter){edges{node{content(country:US,language:"en"){title originalReleaseYear externalIds{imdbId tmdbId}}}}}}`;

/** The titles JustWatch has for a filter, the most watched first. */
export async function ask({ kind, filter, first, get = fetch }) {
  const res = await get(JUSTWATCH, {
    method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0" },
    body: JSON.stringify({ query: QUERY, variables: { filter, first } }), signal: AbortSignal.timeout(WAIT_MS),
  });
  if (!res.ok) throw new Error(`JustWatch answered ${res.status}`);
  const { data, errors } = await res.json();
  if (!data?.popularTitles) throw new Error(`JustWatch said ${errors?.[0]?.message || "nothing"}`);
  return (data.popularTitles.edges || []).flatMap(({ node }) => {
    const { title, originalReleaseYear, externalIds } = node?.content || {};
    const imdb = externalIds?.imdbId || "";
    return title && /^tt\d+$/.test(imdb) ? [{ id: imdb, type: kind, name: title, year: String(originalReleaseYear || ""), tmdbId: externalIds.tmdbId }] : [];
  });
}

/** One row's titles for today. */
export async function shelf({ kind, id, tmdb, memory, now = Date.now(), get = fetch }) {
  const { daily, turns } = SHELVES[kind] || {};
  const found = daily && (Object.hasOwn(daily, id) ? daily[id] : Object.hasOwn(turns, id) ? turns[id] : null);
  if (!found) return [];
  const day = dayOf(now);
  const all = await kept(memory, `shelf2:${kind}:${id}:${day}`, 12 * 3600, () => ask({ kind, filter: found.filter(yearOf(now)), first: FOUND, get }));
  return withPosters(tmdb, kind, shuffled(all, day).slice(0, SHOWN));
}
