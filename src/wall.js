import { kept } from "./charts.js";
import { ask } from "./shelves.js";

/**
 * What hangs on The Wall: the good films and shows of every time, found by genre
 * and by when they came out. They come in parts, each of them a mix of both,
 * so the app takes another part every time the wall is opened. Asks no AI.
 */
const ENGLISH = ["US", "GB", "CA", "AU", "IE", "NZ"];
const over = (min, votes) => ({ imdbScore: { min }, imdbVotes: { min: votes } });
const ERAS = [[1960, 1979], [1980, 1989], [1990, 1996], [1997, 2002], [2003, 2007], [2008, 2011], [2012, 2015], [2016, 2019], [2020, 2022], [2023, 2100]];
const SHOW_ERAS = [[1985, 2003], [2004, 2010], [2011, 2015], [2016, 2019], [2020, 2022], [2023, 2100]];
/** Only what most people found good, and many of them: nothing else gets on the wall, however long someone walks. */
const FILMS = [["act", "Action", 7], ["cmy", "Comedy", 6.9], ["drm", "Drama", 7.4], ["scf", "Sci-Fi", 7], ["trl", "Thriller", 7], ["hrr", "Horror", 6.7], ["crm", "Crime", 7.1], ["ani", "Animation", 7.1], ["fnt", "Fantasy", 7], ["rma", "Romance", 7], ["fml", "Family", 6.9]];
const SHOWS = [["cmy", "Comedy", 7.9], ["drm", "Drama", 8], ["crm", "Crime", 8], ["scf", "Sci-Fi", 7.8], ["act", "Action", 7.8], ["ani", "Animation", 7.8]];
const EACH = 40;

const grid = (kind, type, genres, eras, votes) => genres.flatMap(([id, genre, min]) => eras.map(([from, to]) => ({
  kind, genre,
  filter: {
    objectTypes: [type], productionCountries: ENGLISH, genres: [id], releaseYear: { min: from, max: to },
    excludeGenres: ["doc", "rly", "ani"].filter((g) => g !== id),
    // What is new, and what is from before everybody voted, has fewer of them.
    ...over(min, from < 1990 || from > 2019 ? votes / 2 : votes),
  },
})));
const CELLS = {
  movie: grid("movie", "MOVIE", FILMS, ERAS, 100_000),
  series: grid("series", "SHOW", SHOWS, SHOW_ERAS, 50_000),
};
const TAKES = { movie: 5, series: 2 };
/** Goes through all cells, but so that those of one part differ in genre and in age: steps that share no divisor with how many there are. */
const STEP = { movie: 23, series: 11 };
export const PARTS = Math.ceil(CELLS.movie.length / TAKES.movie);

/** The genres and years one part is made of. */
export const cellsOf = (part) => ["movie", "series"].flatMap((kind) => {
  const cells = CELLS[kind];
  return Array.from({ length: TAKES[kind] }, (_, i) => cells[((part * TAKES[kind] + i) * STEP[kind]) % cells.length]);
});

/** One part, each title with every genre it was found under. Any number will do: after the last comes the first. */
export async function wallPart({ part, memory, get = fetch }) {
  const n = ((Math.trunc(Number(part)) || 0) % PARTS + PARTS) % PARTS;
  return kept(memory, `wall2:${n}`, 3 * 86_400, async () => {
    const cells = cellsOf(n);
    const lists = await Promise.allSettled(cells.map(({ kind, filter }) => ask({ kind, filter, first: EACH, get })));
    const all = new Map();
    lists.forEach((list, i) => {
      for (const { tmdbId: _, ...title } of list.value || []) {
        const known = all.get(title.id);
        if (known) known.genres = [...new Set([...known.genres, cells[i].genre])];
        else all.set(title.id, { ...title, genres: [cells[i].genre] });
      }
    });
    const failed = lists.filter((list) => list.status === "rejected");
    console.log(JSON.stringify({ event: "wall", part: n, titles: all.size, failed: failed.length, ...(failed[0] && { message: String(failed[0].reason?.message).slice(0, 120) }) }));
    // Kept for days, so half a part is no part.
    if (!all.size || failed.length > cells.length / 2) throw new Error("No titles for the wall");
    return [...all.values()];
  });
}
