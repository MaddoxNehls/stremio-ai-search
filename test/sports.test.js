import assert from "node:assert/strict";
import test from "node:test";
import { sortExtras } from "../src/extras.js";
import { comingSoon, kept, newAtHome, seriesOf, topTen } from "../src/charts.js";
import { shelf, shelvesOf } from "../src/shelves.js";
import { gamesOf, glow, LEAGUES, placeGames, readGames, sportsPage } from "../src/sports.js";

const now = Date.UTC(2026, 11, 31, 4);
const none = { get: async () => undefined, set() {} };
const team = (name, abbr, color) => ({ shortDisplayName: name, displayName: `City ${name}`, abbreviation: abbr, color, alternateColor: "ffffff" });
const event = (id, away, home, { state = "pre", at = now + 36e5, name = "STATUS_IN_PROGRESS", period = 0, clock = "", scores = ["0", "0"], on = "ESPN", highlights } = {}) => ({
  id, date: new Date(at).toISOString(), name: `${away} at ${home}`,
  status: { period, displayClock: clock, type: { state, name, shortDetail: "x" } },
  highlights,
  competitions: [{
    competitors: [{ homeAway: "home", score: scores[1], team: team(home, home.slice(0, 3).toUpperCase(), "101820") }, { homeAway: "away", score: scores[0], team: team(away, away.slice(0, 3).toUpperCase(), "c8102e") }],
    geoBroadcasts: [{ market: { type: "National" }, media: { shortName: on } }, { market: { type: "Home" }, media: { shortName: "Local 5" } }],
  }],
});
const league = (id) => LEAGUES.find((l) => l.id === id);

test("a game on now says where it stands, never how it stands", () => {
  const [game] = readGames(league("nfl"), { events: [event("1", "Commanders", "Jaguars", { state: "in", period: 3, clock: "6:12", scores: ["48", "45"] })] });
  assert.equal(game.title, "Commanders at Jaguars");
  assert.equal(game.standing, "3rd quarter, 6:12 left");
  assert.equal(game.close, true);
  assert.deepEqual(game.on, ["ESPN"]);
  assert.deepEqual(game.score, { home: 45, away: 48 });
  assert.doesNotMatch(JSON.stringify({ ...game, score: undefined, home: { ...game.home, color: "" }, away: { ...game.away, color: "" } }), /48|45/);
});

test("standings of other sports read as people say them", () => {
  const says = (id, more) => readGames(league(id), { events: [event("1", "Aa", "Bb", { state: "in", ...more })] })[0].standing;
  assert.equal(says("nba", { period: 5, clock: "2:03" }), "Overtime, 2:03 left");
  assert.equal(says("nhl", { period: 2, clock: "0:00" }), "End of the 2nd period");
  assert.equal(says("ncaam", { period: 1, clock: "0:00", name: "STATUS_HALFTIME" }), "Halftime");
  assert.equal(says("epl", { period: 2, clock: "63'" }), "63 minutes played");
  assert.equal(says("epl", { period: 2, clock: "90'+4'" }), "90+4 minutes played");
});

test("a game gets the channel that shows it, or none", () => {
  const channels = [{ id: "livetv:fox", name: "FOX" }, { id: "ustv-1", name: "ESPN 2" }, { id: "ustv-2", name: "USA Network" }];
  const at = now + 36e5;
  const games = [...readGames(league("nfl"), { events: [event("1", "Aa", "Bb", { on: "FOX", at }), event("2", "Cc", "Dd", { on: "FOX", at }), event("3", "Ee", "Ff", { on: "Prime Video", at })] }), ...readGames(league("epl"), { events: [event("4", "Gg", "Hh", { on: "USA Net" })] })];
  const placed = placeGames(games, channels);
  assert.deepEqual(placed.map((g) => [g.channel?.name, !!g.maybe]), [["FOX", true], ["FOX", true], [undefined, false], ["USA Network", false]]);
  assert.equal(placeGames(readGames(league("nba"), { events: [event("5", "Aa", "Bb", { on: "ESPN2" })] }), channels)[0].channel.name, "ESPN 2");
});

test("a finished game brings its clip without the headline, which tells the result", () => {
  const highlights = [
    { headline: "Star scores 40 in win", duration: 30, thumbnail: "https://x/1.jpg", links: { source: { href: "https://x/1.mp4" } } },
    { headline: "Aa vs. Bb: Game Highlights", duration: 72, thumbnail: "https://x/2.jpg", links: { source: { href: "https://x/2.mp4", HD: { href: "https://x/2hd.mp4" } } } },
  ];
  const [game] = readGames(league("nba"), { events: [event("1", "Aa", "Bb", { state: "post", at: now - 5 * 36e5, scores: ["100", "99"], highlights })] });
  assert.deepEqual(game.clip, { url: "https://x/2hd.mp4", image: "https://x/2.jpg", seconds: 72 });
  assert.equal(game.close, false);
  assert.doesNotMatch(JSON.stringify(game), /scores 40|Highlights/);
});

test("called-off games are left out, one league failing doesn't take the rest", async () => {
  assert.equal(readGames(league("nba"), { events: [event("1", "Aa", "Bb", { state: "post", name: "STATUS_POSTPONED" })] }).length, 0);
  const get = async (url) => (url.includes("nhl") ? new Response("", { status: 500 }) : new Response(JSON.stringify({ events: [event(url.includes("20261231") ? "2" : "1", "Aa", "Bb")] })));
  const games = await gamesOf({ memory: none, now, get, leagues: [league("nba"), league("nhl")] });
  assert.deepEqual(games.map((g) => g.id).sort(), ["nba:1", "nba:2"]);
  await assert.rejects(gamesOf({ memory: none, now: now + 9e8, get: async () => new Response("", { status: 500 }), leagues: [league("nhl")] }));
});

test("a colour that would not glow on black is swapped for the team's other one", () => {
  assert.equal(glow("000000", "fb4f14"), "#fb4f14");
  assert.equal(glow("241773", "ffffff"), "#241773");
  assert.equal(glow("c0c0c0", undefined), "#5a6472");
});

test("official videos in English, whole trailers first, extras once each", () => {
  let n = 0;
  const video = (name, type, x = {}) => ({ name, type, site: "YouTube", key: `abcdefghi${String(n++).padStart(2, "0")}`, size: 1080, official: true, iso_639_1: "en", published_at: `2026-01-${10 + n}`, ...x });
  const found = sortExtras([
    video("Teaser", "Trailer"), video("Official Trailer", "Trailer"), video("Final Trailer", "Trailer"), video("Small", "Trailer", { size: 480 }), video("Bande-annonce", "Trailer", { iso_639_1: "fr" }), video("Elsewhere", "Trailer", { site: "Vimeo" }),
    video("The Kitchen", "Clip"), video("Score", "Featurette"), video("Score", "Featurette"), video("Get Tickets", "Featurette"), video("Fan cut", "Featurette", { official: false }), video("Deleted Scene: Boat", "Clip"), video("Cast Interview", "Featurette"),
  ]);
  assert.deepEqual(found.trailers.map((t) => t.title), ["Final Trailer", "Official Trailer", "Teaser"]);
  assert.match(found.trailers[0].url, /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/);
  assert.deepEqual(found.extras.map((e) => [e.title, e.kind]), [["Score", "making"], ["Deleted Scene: Boat", "deleted"], ["Cast Interview", "interview"], ["The Kitchen", "scene"]]);
});

test("lists hold only titles with an IMDb number", async () => {
  const tmdb = {
    details: async (_type, id) => ({ id, title: `Film ${id}`, imdb_id: id === 9 ? "" : `tt00000${id}`, release_date: "2026-01-02", poster_path: "/p.jpg", belongs_to_collection: { id: 5, name: "Film Collection" } }),
    discover: async (_type, { page }) => (page === "1" ? [{ id: 8, poster_path: "/a" }, { id: 9, poster_path: "/a" }] : []),
    collection: async () => [{ id: 3, release_date: "2025-01-01", poster_path: "/a" }, { id: 2, release_date: "2020-01-01", poster_path: "/a" }, { id: 4, release_date: "2031-01-01", poster_path: "/a" }],
  };
  assert.deepEqual((await newAtHome({ tmdb, memory: none, now })).map((f) => f.id), ["tt000008"]);
  assert.deepEqual(await seriesOf({ tmdb, tmdbId: 3, memory: none, now }).then((s) => [s.name, s.films.map((f) => f.id)]), ["Film", ["tt000002", "tt000003"]]);
  const get = async (_url, { body }) => (/SHOW/.test(body) ? new Response("", { status: 500 }) : new Response(JSON.stringify({ data: { streamingCharts: { edges: [{ node: { content: { title: "A", originalReleaseYear: 2026, externalIds: { imdbId: "tt1", tmdbId: "1" } } } }, { node: { content: { title: "B", externalIds: { tmdbId: "7" } } } }] } } })));
  const top = await topTen({ tmdb, memory: none, now, get });
  assert.deepEqual([top.movies.map((m) => m.id), top.series], [["tt1", "tt000007"], []]);
  assert.match(top.movies[0].poster, /^https:\/\/image\.tmdb\.org\/.*\/p\.jpg$/);
});

test("the reel holds only films still to come that have a trailer, the next one first", async () => {
  const dates = { 1: "2027-03-01", 2: "2027-01-10", 3: "2027-02-01", 4: "2026-12-01" };
  const art = { poster_path: "/p", backdrop_path: "/b" };
  const tmdb = {
    discover: async (_type, { page }) => (page === "1" ? [1, 2, 3, 4].map((id) => ({ id, release_date: dates[id], ...art })) : []),
    details: async (_type, id) => ({ id, title: `Film ${id}`, imdb_id: `tt00000${id}`, release_date: dates[id], overview: "", ...art }),
  };
  const trailerOf = async (id) => { if (id === 3) throw new Error("down"); return { url: `https://x/${id}` }; };
  const films = await comingSoon({ tmdb, memory: none, now, trailerOf });
  assert.deepEqual(films.map((f) => [f.id, f.trailer.url]), [["tt000002", "https://x/2"], ["tt000001", "https://x/1"]]);
});

test("a day's rows of Discover: three that stay, three in turn, and none twice", () => {
  const day = Date.parse("2026-12-31T20:00:00Z");
  const today = shelvesOf("movie", day);
  assert.equal(today.length, 6);
  assert.equal(new Set(today.map((s) => s.id)).size, 6);
  assert.deepEqual(today.slice(0, 3).map((s) => s.name), ["Hidden gems", "Under 90 minutes", "The best of 2026"]);
  assert.equal(shelvesOf("movie", Date.parse("2027-02-01T20:00:00Z"))[2].name, "The best of 2026");
  assert.notDeepEqual(shelvesOf("movie", day + 86_400_000).slice(3), today.slice(3));
  assert.deepEqual(shelvesOf("nothing"), []);
});

test("one row's titles keep their order through a day and change on the next", async () => {
  const edges = Array.from({ length: 40 }, (_, i) => ({ node: { content: { title: `Film ${i}`, originalReleaseYear: 2001, externalIds: { imdbId: i === 3 ? null : `tt00000${10 + i}` } } } }));
  let asked;
  const get = async (_url, { body }) => ((asked = JSON.parse(body)), { ok: true, json: async () => ({ data: { popularTitles: { edges } } }) });
  const now = Date.parse("2026-12-31T20:00:00Z");
  const ask = (at, id = "gems") => shelf({ kind: "movie", id, memory: none, now: at, get }).then((films) => films.map((f) => f.id));
  const first = await ask(now);
  assert.equal(first.length, 20);
  assert.equal(asked.variables.filter.releaseYear.max, 2025);
  assert.deepEqual(await ask(now + 3_600_000), first);
  assert.notDeepEqual(await ask(now + 86_400_000), first);
  assert.deepEqual(await ask(now, "constructor"), []);
});

test("last night's game that still goes on past midnight is never kept as it was", async () => {
  const kept = new Map();
  const memory = { get: async (key) => kept.get(key), set: (key, value) => kept.set(key, value) };
  const late = Date.UTC(2027, 0, 9, 6); // 1 in the morning in New York
  const get = async (url) => new Response(JSON.stringify({ events: url.includes("20270108") ? [event("late", "Aa", "Bb", { state: "in", at: late - 2 * 36e5, period: 4, clock: "3:00" })] : [] }));
  const games = await gamesOf({ memory, now: late, get, leagues: [league("nba")] });
  assert.equal(games[0].state, "in");
  assert.deepEqual([...kept.keys()], ["sports1:nba:20270110"]);
});

test("the games don't wait for Live TV, and show without it", async () => {
  const at = Date.UTC(2027, 1, 1, 4);
  const get = async () => new Response(JSON.stringify({ events: [event("1", "Aa", "Bb", { at: at + 36e5 })] }));
  let asked = false;
  const live = new Promise((resolve) => setTimeout(() => resolve({ channels: asked ? [{ id: "e", name: "ESPN" }] : [] }), 20));
  const page = await sportsPage({ memory: none, now: at, live, get: (url) => ((asked = true), get(url)) });
  assert.equal(page.games.find((g) => g.league === "nba").channel.name, "ESPN");
});

test("a new day's first visitor gets yesterday's list at once, and the next one today's", async () => {
  const store = new Map();
  const work = [];
  const memory = { get: async (key) => store.get(key), set: (key, value) => store.set(key, value), later: (w) => work.push(w) };
  let n = 0;
  const ask = (day) => kept(memory, `x:${day}`, 60, async () => [++n]);
  assert.deepEqual(await ask("2027-01-01"), [1]);
  assert.deepEqual(await ask("2027-01-02"), [1]);
  await Promise.all(work);
  assert.deepEqual(await ask("2027-01-02"), [2]);
});

test("regional Sunday networks remain tentative, and local affiliates stay out", () => {
  const events = [event(1, "Bills", "Dolphins"), event(2, "Saints", "Falcons")];
  for (const e of events) e.competitions[0].geoBroadcasts = [
    {market:{type:"Regional"}, media:{shortName:"CBS"}},
    {market:{type:"Home"}, media:{shortName:"WABC New York"}}
  ];
  const slate = readGames(league("nfl"), {events});
  assert.deepEqual(slate.map(g=>g.on), [["CBS"],["CBS"]]);
  assert.ok(placeGames(slate, [{name:"CBS",id:"c"}]).every(g=>g.maybe));
  assert.ok(placeGames(slate, []).every(g=>!g.channel && g.networks[0]==="CBS"));
  assert.deepEqual(placeGames([{on:["CBSSN"]}], [])[0].networks,["CBS Sports Network"]);
});
