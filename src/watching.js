import { createHash } from "node:crypto";
import { LruCache } from "./cache.js";
import { genreNames } from "./prompt.js";
import { displayTitle, releaseDate } from "./tmdb.js";

/**
 * What is on the TV right now. A player asks every subtitle add-on for
 * subtitles when a video starts, and that request names the film or episode.
 * This add-on has no subtitles to give; it only takes note.
 */
const KEEP = 8;
const KEEP_SECONDS = 7 * 86_400;
const SAME_VIEWING_MS = 6 * 3_600_000;
// Players look up the next episode while the credits of this one still run.
const LOOKAHEAD_MS = 4 * 60_000;
const recent = new LruCache({ max: 500, ttlMs: KEEP_SECONDS * 1000 });

/** The same for every install link made with the same keys, so a new link keeps the phone page working. */
export const householdOf = (config) =>
  createHash("sha256").update(`${config.ai.key}|${config.tmdb.key}`).digest("base64url").slice(0, 22);

/** "tt0903747:2:6", "tmdb:1396:2:6" or "tt0468569". Null for anything else. */
export function parseVideoId(type, id) {
  const match = /^(tt\d{5,10}|tmdb:\d{1,9})(?::(\d{1,4}):(\d{1,5}))?$/.exec(id || "");
  if (!match) return null;
  const episodic = match[2] !== undefined;
  if (type !== "movie" && type !== "series") return null;
  if (episodic !== (type === "series")) return null;
  return { type, id: match[1], ...(episodic && { season: Number(match[2]), episode: Number(match[3]) }) };
}

export const videoKey = (v) => [v.type, v.id, v.season, v.episode].filter((x) => x !== undefined).join(":");

async function readList(household, memory) {
  const lists = [recent.get(household), await memory.get(`watching:${household}`, 1500)].filter(Array.isArray);
  const byKey = new Map();
  for (const entry of lists.flat()) {
    const known = byKey.get(videoKey(entry));
    if (!known || entry.seen > known.seen) byKey.set(videoKey(entry), entry);
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at);
}

export async function noteStarted({ household, video, memory, now = Date.now() }) {
  const list = await readList(household, memory);
  const known = list.find((entry) => videoKey(entry) === videoKey(video));
  // Changing the source or resuming after a break asks again; it is still the same viewing.
  const at = known && now - known.seen < SAME_VIEWING_MS && known === list[0] ? known.at : now;
  const next = [{ ...video, at, seen: now }, ...list.filter((entry) => entry !== known)].sort((a, b) => b.at - a.at).slice(0, KEEP);
  recent.set(household, next);
  memory.set(`watching:${household}`, next, KEEP_SECONDS);
}

const follows = (next, previous) =>
  next.type === "series" && previous?.id === next.id &&
  ((next.season === previous.season && next.episode === previous.episode + 1) ||
    (next.season === previous.season + 1 && next.episode === 1));

/** Newest first. An episode that was only looked up in advance is not on screen yet. */
export async function whatIsPlaying({ household, memory, now = Date.now() }) {
  const list = await readList(household, memory);
  const [first, second] = list;
  if (first && follows(first, second) && now - first.at < LOOKAHEAD_MS) return [second, first, ...list.slice(2)];
  return list;
}

// --- Describing a title -------------------------------------------------------

export const image = (path, size) => (path ? `https://image.tmdb.org/t/p/${size}${path}` : null);

/**
 * TMDB credits "Bruce Wayne / Batman", and the second name is often the twist,
 * so only the first is ever shown.
 */
export const plainCharacter = (name) =>
  String(name || "").replace(/\((voice|uncredited|archive footage|credit only)\)/gi, "").split(" / ")[0].trim();

export async function tmdbIdOf(tmdb, video) {
  if (video.id.startsWith("tmdb:")) return Number(video.id.slice(5));
  const found = await tmdb.get(`/find/${video.id}`, { external_source: "imdb_id" });
  return (video.type === "movie" ? found.movie_results : found.tv_results)?.[0]?.id || null;
}

const person = (p, guest) => ({
  id: p.id,
  name: p.name,
  character: plainCharacter(p.character || p.roles?.[0]?.character),
  photo: image(p.profile_path, "w185"),
  ...(guest && { guest: true }),
});

/** Everything the page shows and the model is told about a film or an episode, or null. */
export async function describe(tmdb, video) {
  const id = await tmdbIdOf(tmdb, video);
  if (!id) return null;
  const isMovie = video.type === "movie";
  const [title, episode] = await Promise.all([
    tmdb.get(`/${isMovie ? "movie" : "tv"}/${id}`, { append_to_response: isMovie ? "credits,keywords,release_dates,watch/providers" : "aggregate_credits,keywords,content_ratings,watch/providers" }),
    isMovie ? null : tmdb.get(`/tv/${id}/season/${video.season}/episode/${video.episode}`, { append_to_response: "credits" }).catch(() => null),
  ]);
  const regulars = episode?.credits?.cast?.length ? episode.credits.cast : (title.credits || title.aggregate_credits)?.cast || [];
  const guests = episode?.credits?.guest_stars || episode?.guest_stars || [];
  const cast = [...regulars.slice(0, 30).map((p) => person(p)), ...guests.slice(0, 30).map((p) => person(p, true))];
  const crew = [...(episode?.credits?.crew || episode?.crew || []), ...((title.credits || title.aggregate_credits)?.crew || [])];
  const by = (jobs) => [...new Set(crew.filter((c) => jobs.includes(c.job) || c.jobs?.some((j) => jobs.includes(j.job))).map((c) => c.name))].slice(0, 4);
  return {
    key: videoKey(video),
    ...video,
    tmdbId: id,
    title: displayTitle(title),
    year: releaseDate(title).slice(0, 4),
    date: episode?.air_date || releaseDate(title),
    runtime: episode?.runtime || title.runtime || title.episode_run_time?.[0] || null,
    episodeTitle: episode?.name || null,
    overview: title.overview || "",
    episodeOverview: episode?.overview || "",
    genres: genreNames(title),
    backdrop: image(episode?.still_path || title.backdrop_path, "w780"),
    poster: image(title.poster_path, "w342"),
    cast: [...new Map(cast.filter((p) => p.name).map((p) => [p.id, p])).values()],
    directors: by(["Director"]),
    writers: by(["Writer", "Screenplay", "Teleplay", "Story", "Novel"]),
    composers: by(["Original Music Composer"]),
    creators: (title.created_by || []).map((c) => c.name),
    extraScenes: isMovie ? extraScenesOf(title.keywords) : null,
    trueStory: isTrueStory(title.keywords),
    facts: factLines(title, { isMovie, season: video.season }),
  };
}

const money = (n) => (n >= 1e9 ? `$${(n / 1e9).toFixed(2)} billion` : n >= 1e6 ? `$${Math.round(n / 1e6)} million` : null);
const names = (list, most = 5) => (list || []).map((x) => x.name || x.english_name).filter(Boolean).slice(0, most).join(", ");

/** What else is known of a title, in lines for the model. Nothing of it gives the story away. */
export function factLines(title, { isMovie, season, country = "US" } = {}) {
  const local = (data) => (data?.results || []).find((r) => r.iso_3166_1 === country);
  const rating = isMovie
    ? (local(title.release_dates)?.release_dates || []).map((d) => d.certification).find(Boolean)
    : local(title.content_ratings)?.rating;
  const { cinema, home } = isMovie ? releaseDates(title.release_dates, country) : {};
  const streams = names((title["watch/providers"]?.results?.[country]?.flatrate || []).map((p) => ({ name: p.provider_name })), 6);
  const next = title.next_episode_to_air;
  const last = title.last_episode_to_air;
  const code = (e) => `season ${e.season_number}, episode ${e.episode_number}${e.air_date ? ` on ${e.air_date}` : ""}`;
  const seasons = (title.seasons || []).filter((s) => s.season_number > 0);
  const here = seasons.find((s) => s.season_number === season);
  return [
    rating && `Age rating: ${rating}`,
    title.tagline && `Tagline: ${title.tagline}`,
    title.original_title && title.original_title !== title.title && `Original title: ${title.original_title}`,
    title.original_name && title.original_name !== title.name && `Original title: ${title.original_name}`,
    names(title.spoken_languages) && `Made in the language: ${names(title.spoken_languages)}`,
    names(title.production_countries) && `Countries: ${names(title.production_countries)}`,
    names(title.production_companies) && `Studios: ${names(title.production_companies)}`,
    names(title.networks) && `Network: ${names(title.networks)}`,
    cinema && `In cinemas: ${cinema}`,
    home && `At home: ${home}`,
    money(title.budget) && `Budget: ${money(title.budget)}`,
    money(title.revenue) && `Box office worldwide: ${money(title.revenue)}`,
    title.belongs_to_collection?.name && `Part of: ${title.belongs_to_collection.name}`,
    !isMovie && title.status && `Status: ${title.status}`,
    seasons.length > 0 && `Seasons: ${seasons.length}, episodes: ${title.number_of_episodes || seasons.reduce((n, s) => n + (s.episode_count || 0), 0)}`,
    here && `Episodes in season ${season}: ${here.episode_count}`,
    last && `Newest episode out: ${code(last)}`,
    next && `Next new episode: ${code(next)}`,
    streams && `Streams in the US on: ${streams} (they may also have it in other ways)`,
  ].filter(Boolean);
}

/** Whether something comes during or after the credits, or null when TMDB doesn't say so. */
export function extraScenesOf(keywords) {
  const ids = (keywords?.keywords || []).map((k) => k.id);
  const during = ids.includes(179431); // "duringcreditsstinger"
  const after = ids.includes(179430); // "aftercreditsstinger"
  return during || after ? { during, after } : null;
}

const isTrueStory = (keywords) => (keywords?.keywords || keywords?.results || []).some((k) => k.id === 9672); // "based on true story"

/** The same for the TV's quiet notices, which need nothing else. */
export async function creditsOf(tmdb, video) {
  const id = video && (await tmdbIdOf(tmdb, video));
  if (!id) return { scenes: null, trueStory: false };
  const keywords = await tmdb.get(`/${video.type === "movie" ? "movie" : "tv"}/${id}/keywords`);
  return { scenes: video.type === "movie" ? extraScenesOf(keywords) : null, trueStory: isTrueStory(keywords) };
}

// TMDB's kinds of release: 1 premiere, 2 and 3 cinema, 4 digital, 5 disc, 6 television.
const CINEMA = [2, 3];
const HOME = [4, 5, 6];

/**
 * When a film reaches cinemas and homes: `home` is the viewer's own country,
 * `anywhere` the first country of all, as that is when good copies turn up.
 */
export function releaseDates(data, country = "US") {
  const dates = (kinds, only) =>
    (data?.results || [])
      .filter((r) => !only || r.iso_3166_1 === only)
      .flatMap((r) => r.release_dates || [])
      .filter((d) => kinds.includes(d.type) && /^\d{4}-\d\d-\d\d/.test(d.release_date || ""))
      .map((d) => d.release_date.slice(0, 10))
      .sort();
  const cinema = dates(CINEMA, country)[0] || dates(CINEMA)[0] || null;
  // Some countries list an old disc or a television date typed in wrong.
  const after = (list) => list.find((d) => !cinema || d >= cinema) || null;
  return { cinema, home: after(dates(HOME, country)), anywhere: after(dates(HOME)) };
}

export async function releaseOf(tmdb, video) {
  if (video?.type !== "movie") return null;
  const id = await tmdbIdOf(tmdb, video);
  return id ? releaseDates(await tmdb.get(`/movie/${id}/release_dates`)) : null;
}

const age = (from, to) => {
  if (!from || !to) return null;
  const years = Number(to.slice(0, 4)) - Number(from.slice(0, 4)) - (to.slice(5) < from.slice(5) ? 1 : 0);
  return years >= 0 && years < 120 ? years : null;
};

/** Where a face is known from: the best known titles in which the part was not a small one. */
export async function describePerson(tmdb, id, { except, date, today }) {
  const data = await tmdb.get(`/person/${id}`, { append_to_response: "combined_credits" });
  const acting = (data.combined_credits?.cast || []).filter(
    (c) => c.id !== except && c.poster_path && !/\b(self|himself|herself|themselves|archive footage)\b/i.test(c.character || "") &&
      !(c.genre_ids || []).some((g) => g === 10767 || g === 10763) && (!c.adult || data.adult)
  );
  const weight = (c) => {
    const part = c.media_type === "tv" ? ((c.episode_count || 0) >= 6 ? 1 : 0.35) : (c.order ?? 20) <= 5 ? 1 : (c.order ?? 20) <= 14 ? 0.7 : 0.35;
    return part * Math.log10((c.vote_count || 0) + 1) * (c.vote_average || 0);
  };
  const best = [...new Map(acting.sort((a, b) => weight(b) - weight(a)).map((c) => [`${c.media_type}${c.id}`, c])).values()];
  return {
    id: data.id,
    name: data.name,
    photo: image(data.profile_path, "h632"),
    age: data.deathday ? null : age(data.birthday, today),
    ageThen: age(data.birthday, date),
    died: data.deathday || null,
    from: data.place_of_birth || null,
    knownFor: best.slice(0, 12).map((c) => ({
      title: displayTitle(c),
      year: releaseDate(c).slice(0, 4),
      character: plainCharacter(c.character),
      poster: image(c.poster_path, "w185"),
    })),
  };
}
