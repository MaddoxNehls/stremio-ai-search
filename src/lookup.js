import { kindOf } from "./control.js";
import { comingSoon, newAtHome, topTen } from "./charts.js";
import { factsOf } from "./facts.js";
import { liveOf } from "./livetv.js";
import { GENRES } from "./query.js";
import { gamesOf } from "./sports.js";
import { displayTitle, mediaPath, releaseDate } from "./tmdb.js";
import { describePerson, factLines, image, plainCharacter } from "./watching.js";

/**
 * What the model may look up before it answers, so that ratings, episodes,
 * filmographies, schedules and games come from where they are kept and not from
 * its memory. It asks with a line of JSON, as it does for the remote.
 */
const WAIT_MS = 7000;
const MOST = 5; // lookups in one go
const LONGEST = 6000; // characters of one answer
const clip = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const day = (at) => new Date(at).toISOString().slice(0, 10);

export const LOOKUPS = `
YOU CAN LOOK THINGS UP before you answer. Write one line of JSON and nothing else: {"look":[lookup, ...]}, up to ${MOST} at once. You then get what was found and answer, or look up more. They wait meanwhile, so look up everything you need at once, and nothing you already have below or know for certain. Always look up ratings, rankings of episodes, air dates, what an actor did lately, what is new, what is on TV and games, as your memory of those is old or vague.
{"t":"title","title":"exact title","type":"movie","year":2010} a film, or "type":"series" a show: dates, cast, scores, seasons with their ratings, where it streams, similar titles.
{"t":"episodes","title":"exact title","year":2005} the best and worst rated episodes of a whole show. With "season":3, every episode of that season with its date, rating and what it is about.
{"t":"person","name":"..."} age, best known parts, newest and coming work.
{"t":"find","type":"movie","genre":"horror","from":2020,"to":2026,"with":"an actor or director","longest":100,"order":"rating"} lists films or shows that fit. Everything but "type" can be left out. "order" is rating, popular or newest. "genre" is one of ${Object.keys(GENRES).join(", ")}.
{"t":"charts","which":"top10"} what people in the US watch most today. Also "trending", "theaters" for what is in cinemas now, "soon" for what comes there, "home" for films newly out at home.
{"t":"live","what":"ESPN"} what is on TV now and next on a channel of theirs, or "what":"a film, team or kind of program" for which channels have it.
{"t":"sports","what":"Trail Blazers"} games from yesterday to the next days with scores and channels, for a team or a league such as NBA. Tell a score only when they ask for it.
For news, awards, music, places, real events and anything else, search the web.`;

const facts = (...parts) => parts.filter(Boolean).join(", ");
const score = (x) => (x.vote_count >= 5 && x.vote_average ? `${x.vote_average.toFixed(1)}/10 from ${x.vote_count} votes` : "");
const line = (item) => `${displayTitle(item)} (${facts(releaseDate(item).slice(0, 4), score(item))})`;
const number = (n, low, high) => (Number.isInteger(n) && n >= low && n <= high ? n : undefined);
const kind = (type) => (["series", "movie"].includes(kindOf(type)) ? kindOf(type) : null);

/** The title meant, as either kind when its name isn't found as the one that was given. */
async function titled(tmdb, { title, type, year }) {
  const name = clip(title, 150);
  if (!name) return null;
  const first = kind(type) || "movie";
  for (const t of [first, first === "movie" ? "series" : "movie"]) {
    const found = await tmdb.find(t, name, number(year, 1880, 2100));
    if (found) return { type: t, id: found.id };
  }
  return null;
}

async function titleLines(input, { tmdb, memory, pictures }) {
  const found = await titled(tmdb, input);
  if (!found) return "No title by that name was found.";
  const isMovie = found.type === "movie";
  const [t, scores] = await Promise.all([
    tmdb.get(`/${mediaPath(found.type)}/${found.id}`, { append_to_response: isMovie ? "credits,release_dates,watch/providers,recommendations" : "aggregate_credits,content_ratings,watch/providers,recommendations" }),
    factsOf({ tmdb, memory, video: { type: found.type, id: `tmdb:${found.id}` } }).catch(() => null),
  ]);
  const credits = t.credits || t.aggregate_credits || {};
  pictures?.push({ name: displayTitle(t), url: image(t.poster_path, "w342"), of: "title" }, ...(credits.cast || []).slice(0, 30).map((p) => ({ name: p.name, url: image(p.profile_path, "w185"), of: "person" })));
  const crew = (job) => [...new Set((credits.crew || []).filter((c) => c.job === job || c.jobs?.some((j) => j.job === job)).map((c) => c.name))].slice(0, 3).join(", ");
  return [
    `${displayTitle(t)} (${releaseDate(t).slice(0, 4)}), ${isMovie ? "a film" : "a series"}${t.runtime ? `, ${t.runtime} minutes` : ""}. ${(t.genres || []).map((g) => g.name).join(", ")}.`,
    t.overview && `About: ${t.overview}`,
    crew("Director") && `Directed by: ${crew("Director")}`,
    t.created_by?.length && `Created by: ${t.created_by.map((c) => c.name).join(", ")}`,
    `Cast: ${(credits.cast || []).slice(0, 15).map((p) => `${p.name} as ${plainCharacter(p.character || p.roles?.[0]?.character)}`).join("; ")}`,
    score(t) && `TMDB: ${score(t)}`,
    scores?.scores?.length && `Scores: ${scores.scores.map((s) => `${s.source} ${s.value}${s.scale === 100 ? "%" : ` of ${s.scale}`}`).join(", ")}`,
    scores?.win && `Won ${scores.win.count} ${scores.win.award}`,
    ...factLines(t, { isMovie }),
    !isMovie && `By season: ${(t.seasons || []).filter((s) => s.season_number > 0).map((s) => `${s.season_number}: ${facts(`${s.episode_count} episodes`, (s.air_date || "").slice(0, 4), s.vote_average ? `${s.vote_average}/10` : "")}`).join("; ")}`,
    t.recommendations?.results?.length && `Similar: ${t.recommendations.results.slice(0, 10).map(line).join("; ")}`,
  ].filter(Boolean).join("\n");
}

/** `seen` is the episode that plays, after which nothing of this show may be told. */
async function episodeLines(input, { tmdb, seen }) {
  const found = await titled(tmdb, { ...input, type: "series" });
  if (found?.type !== "series") return "No show by that name was found.";
  const show = await tmdb.get(`/tv/${found.id}`);
  const all = (show.seasons || []).map((s) => s.season_number).filter((n) => n > 0);
  const season = number(input.season, 0, 200);
  const wanted = season === undefined ? all.slice(-40) : [season];
  const parts = [];
  for (let i = 0; i < wanted.length; i += 20) parts.push(wanted.slice(i, i + 20));
  const pages = await Promise.all(parts.map((part) => tmdb.get(`/tv/${found.id}`, { append_to_response: part.map((n) => `season/${n}`).join(",") })));
  const episodes = pages.flatMap((page) => wanted.flatMap((n) => page[`season/${n}`]?.episodes || []));
  if (!episodes.length) return `${displayTitle(show)} has no season ${season}. It has ${all.length}.`;
  const later = (e) => seen?.tmdbId === found.id && (e.season_number > seen.season || (e.season_number === seen.season && e.episode_number >= seen.episode));
  const one = (e, about) => `S${e.season_number}E${e.episode_number} "${e.name}" (${facts(e.air_date, score(e) || "no rating")})${!about ? "" : later(e) ? " [not seen yet]" : e.overview ? `: ${clip(e.overview, 220)}` : ""}`;
  if (season !== undefined) return `${displayTitle(show)}, season ${season}:\n${episodes.map((e) => one(e, true)).join("\n")}`;
  // A rating by a handful of people says little.
  const most = Math.max(...episodes.map((e) => e.vote_count || 0));
  const rated = episodes.filter((e) => e.vote_average && e.vote_count >= Math.max(3, most * 0.15)).sort((a, b) => b.vote_average - a.vote_average || b.vote_count - a.vote_count);
  return `${displayTitle(show)}, ${all.length} seasons, ${episodes.length} episodes, rated by viewers on TMDB.\nBest: ${rated.slice(0, 12).map((e) => one(e, false)).join("; ")}\nWorst: ${rated.slice(12).slice(-5).reverse().map((e) => one(e, false)).join("; ")}`;
}

async function personLines({ name }, { tmdb, now, pictures }) {
  const query = clip(name, 100);
  const people = query ? (await tmdb.get("/search/person", { query })).results || [] : [];
  if (!people.length) return "No one by that name was found.";
  const [{ id }] = people.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
  const [who, data] = await Promise.all([describePerson(tmdb, id, { today: day(now) }), tmdb.get(`/person/${id}`, { append_to_response: "combined_credits" })]);
  pictures?.push({ name: data.name, url: image(data.profile_path, "w185"), of: "person" });
  const all = [...(data.combined_credits?.cast || []), ...(data.combined_credits?.crew || []).filter((c) => /^(Director|Writer|Screenplay|Creator)$/.test(c.job))]
    .filter((c) => releaseDate(c) && !/\b(self|himself|herself|themselves|archive footage)\b/i.test(c.character || ""));
  const unique = [...new Map(all.map((c) => [`${c.media_type}${c.id}`, c])).values()].sort((a, b) => releaseDate(b).localeCompare(releaseDate(a)));
  const part = (c) => `${displayTitle(c)} (${facts(releaseDate(c), plainCharacter(c.character) || c.job)})`;
  return [
    `${data.name}, ${facts(data.known_for_department, who.died ? `died ${who.died}` : who.age && `${who.age} years old`, data.birthday && `born ${data.birthday}`, who.from && `in ${who.from}`)}.`,
    data.biography && `Life: ${clip(data.biography, 700)}`,
    who.knownFor.length && `Best known for: ${who.knownFor.map((k) => `${k.title} (${facts(k.year, k.character)})`).join("; ")}`,
    `Coming: ${unique.filter((c) => releaseDate(c) > day(now)).slice(0, 6).map(part).join("; ") || "nothing with a date"}`,
    `Newest: ${unique.filter((c) => releaseDate(c) <= day(now)).slice(0, 12).map(part).join("; ")}`,
  ].filter(Boolean).join("\n");
}

async function findLines(input, { tmdb, now }) {
  const type = kind(input.type) || "movie";
  const isMovie = type === "movie";
  const date = isMovie ? "primary_release_date" : "first_air_date";
  const genre = Object.hasOwn(GENRES, input.genre) ? GENRES[input.genre][isMovie ? "movie" : "tv"] : [];
  const [from, to] = [number(input.from, 1880, 2100), number(input.to, 1880, 2100)];
  const longest = number(input.longest, 1, 600);
  const order = { newest: `${date}.desc`, popular: "popularity.desc" }[input.order] || "vote_average.desc";
  let people = null;
  if (clip(input.with, 100)) {
    people = await tmdb.credits(type, clip(input.with, 100));
    if (!people?.length) return `Nothing with ${clip(input.with, 100)} was found.`;
  }
  const fits = (i) => {
    const year = Number(releaseDate(i).slice(0, 4));
    return year && releaseDate(i) <= day(now) && (!from || year >= from) && (!to || year <= to) && genre.every((g) => (i.genre_ids || []).includes(g));
  };
  const list = people
    ? people.filter(fits).sort((a, b) => (order.startsWith("vote") ? (b.vote_count > 50) - (a.vote_count > 50) || b.vote_average - a.vote_average : order.startsWith("pop") ? b.popularity - a.popularity : releaseDate(b).localeCompare(releaseDate(a))))
    : await tmdb.discover(type, {
      sort_by: order,
      ...(genre.length && { with_genres: genre.join(",") }),
      ...(from && { [`${date}.gte`]: `${from}-01-01` }),
      [`${date}.lte`]: to && to < Number(day(now).slice(0, 4)) ? `${to}-12-31` : day(now),
      ...(longest && { "with_runtime.lte": String(longest), "with_runtime.gte": "40" }),
      "vote_count.gte": order.startsWith("vote") ? (isMovie ? "500" : "200") : "30",
    });
  return list.length ? list.slice(0, 20).map(line).join("; ") : "Nothing fits all of that.";
}

async function chartLines({ which }, { tmdb, memory, now, trailerOf }) {
  const names = (list) => list.map((i, n) => `${n + 1}. ${i.name}${i.year ? ` (${i.year})` : ""}`).join("; ");
  if (which === "theaters") return (await tmdb.get("/movie/now_playing", { region: "US" })).results.slice(0, 20).map(line).join("; ");
  if (which === "soon") return (await comingSoon({ tmdb, memory, trailerOf, now })).map((f) => `${f.name}, ${f.date}`).join("; ");
  if (which === "home") return names(await newAtHome({ tmdb, memory, now }));
  if (which === "trending") {
    const [films, shows] = await Promise.all(["movie", "tv"].map((t) => tmdb.get(`/trending/${t}/week`)));
    return `Films: ${films.results.slice(0, 12).map(line).join("; ")}\nShows: ${shows.results.slice(0, 12).map(line).join("; ")}`;
  }
  const { movies, series } = await topTen({ tmdb, memory, now });
  return `Films: ${names(movies)}\nShows: ${names(series)}`;
}

/** In the zone the app names. */
const clockIn = (zone) => (at) => new Date(at).toLocaleString("en-US", { timeZone: zone, weekday: "short", hour: "numeric", minute: "2-digit" });
const wordsOf = (text) => clip(text, 80).toLowerCase().replace(/\b(the|channel|on|tv|game|games|program|show|film|movie)\b/g, " ").split(/[^\p{L}\p{N}]+/u).filter(Boolean);

async function liveLines({ what }, { memory, now, clock }) {
  const { channels } = await liveOf({ memory, later: memory.later });
  const words = wordsOf(what);
  const has = (text) => words.length > 0 && words.every((w) => text.toLowerCase().includes(w));
  const told = (p) => `${clock(p.start)} ${p.title}${p.part && p.part !== p.title ? ` (${clip(p.part, 80)})` : ""}`;
  const coming = (c) => (c.programmes || []).filter((p) => p.stop > now).sort((a, b) => a.start - b.start);
  const named = channels.filter((c) => has(c.name)).slice(0, 6);
  if (named.length) return named.map((c) => `${c.name}: ${coming(c).slice(0, 5).map(told).join("; ") || "no guide"}`).join("\n");
  const on = channels.flatMap((c) => coming(c).filter((p) => p.start < now + 12 * 3_600_000 && (has(p.title) || has(`${p.part || ""} ${p.about || ""} ${c.group}`))).slice(0, 2).map((p) => ({ c, p }))).sort((a, b) => a.p.start - b.p.start);
  return on.length ? on.slice(0, 25).map(({ c, p }) => `${c.name}: ${told(p)}${p.start <= now ? " [on now]" : ""}`).join("\n") : "None of their channels has that in the next 12 hours.";
}

async function sportsLines({ what }, { memory, now, clock }) {
  const words = wordsOf(what);
  const games = (await gamesOf({ memory, now })).filter((g) => {
    const text = `${g.title} ${g.leagueName} ${g.league} ${g.note}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  if (!games.length) return "No game of that from yesterday to the next days.";
  return games.slice(0, 30).map((g) => `${g.leagueName}: ${g.title}, ${clock(g.at)}, ${{ pre: "to come", in: `on now, ${g.standing}`, post: "over" }[g.state]}${g.score ? `, ${g.away.name} ${g.score.away}, ${g.home.name} ${g.score.home}` : ""}${g.on?.length ? `, on ${g.on.join(", ")}` : ""}${g.note ? `, ${g.note}` : ""}`).join("\n");
}

const KINDS = { title: titleLines, episodes: episodeLines, person: personLines, find: findLines, charts: chartLines, live: liveLines, sports: sportsLines };

const unknownLines = async () => "There is no such lookup. Use the web search you have for it.";

/** The lookups a reply asks for, or null when it is an answer. */
export function readLook(reply) {
  const at = reply.search(/\{\s*"look"\s*:/);
  if (at < 0) return null;
  const text = reply.slice(at);
  for (let end = text.indexOf("}"); end >= 0; end = text.indexOf("}", end + 1)) {
    try {
      const { look } = JSON.parse(text.slice(0, end + 1));
      const list = [look].flat().filter((l) => l && typeof l === "object").slice(0, MOST);
      return list.length ? list : null;
    } catch { /* not its end yet */ }
  }
  return null;
}

/** What was found, for the model. One that fails or takes too long says so, and the others still count. */
export async function lookUp(list, context) {
  const now = context.now ?? Date.now();
  let clock = clockIn("America/Los_Angeles");
  try {
    if (context.zone) (clock = clockIn(context.zone))(now);
  } catch {
    clock = clockIn("America/Los_Angeles");
  }
  const found = await Promise.all(list.map(async (input) => {
    let timer;
    const late = new Promise((resolve) => (timer = setTimeout(resolve, WAIT_MS, "This took too long and can't be had now.")));
    const text = await Promise.race([(Object.hasOwn(KINDS, input.t) ? KINDS[input.t] : unknownLines)(input, { ...context, now, clock }).catch(() => "This can't be had right now."), late]);
    clearTimeout(timer);
    return `${JSON.stringify(input).slice(0, 300)}\n${String(text).replace(/"{3,}/g, '"').slice(0, LONGEST)}`;
  }));
  return found.join("\n\n");
}
