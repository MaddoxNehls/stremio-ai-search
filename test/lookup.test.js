import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, install } from "./fakes.js";
import { encryptConfig } from "../src/config.js";
import { handle } from "../src/http.js";
import { lookUp, readLook } from "../src/lookup.js";
import { checkAction } from "../src/control.js";

const NOW = Date.parse("2027-01-01T20:00:00Z");
const episode = (season_number, episode_number, name, vote_average, vote_count = 100) => ({ season_number, episode_number, name, air_date: `200${season_number}-01-0${episode_number}`, vote_average, vote_count, overview: `About ${name}` });
const SEASONS = { 1: [episode(1, 1, "Pilot", 7.4), episode(1, 2, "Diversity Day", 8.1), episode(1, 3, "Nobody Voted", 10, 1)], 2: [episode(2, 1, "The Dundies", 8.3), episode(2, 2, "Finale", 9.6)] };

function tmdb() {
  const asked = [];
  const get = async (path, params = {}) => {
    asked.push(path);
    if (path === "/tv/2316") {
      const wanted = Object.fromEntries((params.append_to_response || "").split(",").filter((p) => p.startsWith("season/")).map((p) => [p, { episodes: SEASONS[p.slice(7)] || [] }]));
      return { id: 2316, name: "The Office", first_air_date: "2005-03-24", genres: [{ name: "Comedy" }], overview: "Paper.", vote_average: 8.6, vote_count: 4000, seasons: [{ season_number: 0 }, { season_number: 1, episode_count: 3 }, { season_number: 2, episode_count: 2 }], aggregate_credits: { cast: [{ name: "Steve Carell", roles: [{ character: "Michael Scott" }] }], crew: [] }, ...wanted };
    }
    if (path === "/search/person") return { results: [{ id: 5, name: "Zendaya", popularity: 9 }] };
    if (path === "/person/5") return { id: 5, name: "Zendaya", birthday: "1996-09-01", known_for_department: "Acting", combined_credits: { cast: [
      { id: 1, media_type: "movie", title: "Dune", release_date: "2021-09-15", character: "Chani", poster_path: "/a", vote_count: 9, vote_average: 8 },
      { id: 2, media_type: "movie", title: "Next One", release_date: "2027-05-01", character: "Her" },
      { id: 3, media_type: "tv", name: "A Talk Show", first_air_date: "2020-01-01", character: "Self" }] } };
    throw new Error(`no ${path}`);
  };
  return {
    asked, get,
    find: async (type, title) => (type === "series" && title === "The Office" ? { id: 2316 } : null),
    discover: async (type, params) => (asked.push(params), [{ title: "Hereditary", release_date: "2018-06-07", vote_average: 7.3, vote_count: 7000 }]),
  };
}
const look = (list, extra) => lookUp(list, { tmdb: tmdb(), memory: { get: async () => undefined, set() {}, later() {} }, now: NOW, ...extra });

test("only a line that asks for lookups is one", () => {
  assert.deepEqual(readLook('{"look":[{"t":"charts","which":"top10"},{"t":"nonsense"}]}'), [{ t: "charts", which: "top10" }, { t: "nonsense" }]);
  assert.deepEqual(readLook('Let me see.\n{"look":{"t":"person","name":"A } B"}} '), [{ t: "person", name: "A } B" }]);
  for (const reply of ["It is Dinner Party.", '{"look":[]}', '{"look":[{"t":"person"', '{"do":[{"a":"pause"}]}']) assert.equal(readLook(reply), null);
});

test("the best episodes leave out those that hardly anyone rated", async () => {
  const found = await look([{ t: "episodes", title: "The Office" }]);
  assert.match(found, /2 seasons, 5 episodes/);
  assert.match(found, /Best: S2E2 "Finale" \(2002-01-02, 9\.6\/10 from 100 votes\); S2E1/);
  assert.doesNotMatch(found, /Nobody Voted/);
});

test("a season tells nothing of episodes after the one that plays", async () => {
  const found = await look([{ t: "episodes", title: "The Office", season: 2 }], { seen: { tmdbId: 2316, season: 2, episode: 2 } });
  assert.match(found, /"The Dundies".*: About The Dundies/);
  assert.match(found, /"Finale".*\[not seen yet\]/);
  assert.match(await look([{ t: "episodes", title: "The Office", season: 2 }]), /About Finale/);
});

test("a person's age, newest and coming work", async () => {
  const found = await look([{ t: "person", name: "Zendaya" }]);
  assert.match(found, /Zendaya, Acting, 30 years old/);
  assert.match(found, /Coming: Next One \(2027-05-01, Her\)/);
  assert.match(found, /Newest: Dune/);
  assert.doesNotMatch(found, /Talk Show/);
});

test("a title is found as the other kind too, and what fails leaves the rest", async () => {
  const found = await look([{ t: "title", title: "The Office", type: "movie" }, { t: "person", name: "" }, { t: "charts", which: "theaters" }, { t: "find", type: "movie", genre: "horror", from: 2015, longest: 130 }]);
  assert.match(found, /The Office \(2005\), a series/);
  assert.match(found, /Steve Carell as Michael Scott/);
  assert.match(found, /No one by that name/);
  assert.match(await look([{ t: "constructor" }]), /no such lookup/);
  assert.match(found, /can't be had right now/);
  assert.match(found, /Hereditary \(2018, 7\.3\/10/);
});

test("a question is looked up, asked again with what was found, and answered", async () => {
  const replies = ['{"look":[{"t":"person","name":"Zendaya"}]}', "She is 30."];
  const calls = install({ films: [], ai: () => replies.shift() });
  const token = encryptConfig({ ...CONFIG, tmdb: { ...CONFIG.tmdb, key: "look-1" } });
  const res = await handle(new Request(`https://addon.test/${token}/ask/question`, { method: "POST", body: JSON.stringify({ question: "how old is Zendaya", browsing: true, tv: true, build: 23 }) }));
  const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.filter((l) => l.text || l.looking), [{ looking: true }, { text: "She is 30." }]);
  assert.equal(calls.ai.length, 2);
  assert.match(calls.ai[1].messages.at(-1).content, /^FOUND\./);
});

test("lookups end, whatever the model wants", async () => {
  const calls = install({ films: [], ai: () => '{"look":[{"t":"person","name":"Zendaya"}]}' });
  const token = encryptConfig({ ...CONFIG, tmdb: { ...CONFIG.tmdb, key: "look-2" } });
  const res = await handle(new Request(`https://addon.test/${token}/ask/question`, { method: "POST", body: JSON.stringify({ question: "how old is Zendaya", browsing: true, tv: true, build: 23 }) }));
  assert.match(await res.text(), /couldn't find that out/);
  assert.equal(calls.ai.length, 4);
});

test("a channel is only tuned to by an app that can", () => {
  const tune = { a: "tune", to: "ESPN" };
  assert.equal(checkAction(tune, { browsing: true, build: 22 }), null);
  assert.deepEqual(checkAction(tune, { browsing: true, build: 23 }), tune);
  assert.deepEqual(checkAction(tune, { build: 23, audio: [], subtitles: [] }), { a: "leave", for: tune });
  assert.deepEqual(checkAction({ a: "go", to: "wall" }, { browsing: true, build: 23 }), { a: "go", to: "wall" });
});
