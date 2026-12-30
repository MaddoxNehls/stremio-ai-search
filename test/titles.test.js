import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, film, install } from "./fakes.js";
import { readTitle } from "../src/titles.js";
import { analyzeQuery } from "../src/query.js";
import { runSearch } from "../src/search.js";

const NOW = new Date("2026-12-29T12:00:00Z");
const run = (query, type = "movie", config = {}) => runSearch({ config: { ...CONFIG, ...config }, type, query, now: NOW });
const names = (r) => r.metas.map((m) => m.name);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const show = (name, votes) => ({ ...film(name, "2001-01-01", { vote_count: votes }), name, title: undefined, original_title: undefined, release_date: undefined, first_air_date: "2001-01-01" });

test("only names that cannot mean anything else skip the model", () => {
  const read = (query, titles, shows = [], type = "movie") => {
    const hits = titles.map(([t, votes]) => film(t, "2001-01-01", { vote_count: votes }));
    const tv = shows.map(([t, votes]) => show(t, votes));
    return readTitle({ analysis: analyzeQuery(query, NOW), type, hits: type === "movie" ? hits : tv, otherHits: type === "movie" ? tv : hits })?.kind;
  };
  assert.equal(read("Wonder Woman", [["Wonder Woman", 20000]]), "title");
  assert.equal(read("inception", [["Inception", 36000]]), "title");
  assert.equal(read("inception", [["Inception", 36000]], [], "series"), "elsewhere");
  assert.equal(read("severance", [["Severance", 700]], [["Severance", 2500]], "series"), "title");
  assert.equal(read("scary movie", [["Scary Movie", 7000]]), "title");
  assert.equal(read("harry potter", [["Harry Potter and the Goblet of Fire", 20000], ["Harry Potter and the Order", 19000], ["Harry Potter and the Chamber", 21000]]), "title");
  // Descriptions that happen to be titles stay with the model.
  for (const [query, film] of [["heist", ["Heist", 2100]], ["zombies", ["Z-O-M-B-I-E-S", 1000]], ["horror movie", ["Horror Movie", 40]], ["space", ["Space Jam", 7000]], ["dog", ["Dogma", 3000]]]) {
    assert.equal(read(query, [film, ["A Dog in Space", 5]]), undefined, query);
  }
  assert.equal(read("wonder wom", [["Wonder Woman", 20000]]), "typing");
  assert.equal(read("incep", [["Inception", 36000]], [], "series"), "elsewhere");
  assert.equal(read("slow burn sci", []), undefined);
});

test("an exact title never calls the model and brings its series and similar films", async () => {
  const wonder = film("Wonder Woman", "2017-05-30", { vote_count: 20000, belongs_to_collection: { id: 1 } });
  const sequel = film("Wonder Woman 1984", "2020-12-16", { vote_count: 9000 });
  const similar = [film("Captain Marvel", "2019-03-06"), film("Obscure", "2019-03-06", { vote_count: 3 })];
  const calls = install({ films: [wonder, similar[0], similar[1]], collections: { "Wonder Woman Collection": [wonder, sequel] }, similar, ai: "Heat|1995\n" });
  const start = Date.now();
  assert.deepEqual(names(await run("wonder woman")), ["Wonder Woman", "Wonder Woman 1984", "Captain Marvel"]);
  assert.deepEqual(names(await run("wonder woman", "series")), []);
  assert.equal(calls.ai.length, 0);
  assert.ok(Date.now() - start < 200);
});

test("typing letter by letter on a TV costs one AI search, not one per letter", async () => {
  const calls = install({ films: [film("Heat", "1995-12-15")], ai: '{"kind":"discover"}\nHeat|1995\n' });
  const text = "bank robbers";
  const pending = [];
  for (let i = 3; i <= text.length; i++) {
    pending.push(run(text.slice(0, i)));
    await wait(120);
  }
  const all = await Promise.all(pending);
  assert.deepEqual(names(all.at(-1)), ["Heat"]);
  assert.ok(all.slice(0, -1).every((r) => r.status === "dropped"));
  assert.equal(calls.ai.length, 1);
});

test("a search already with the model is stopped when typing continues, and can be repeated", async () => {
  let stopped = 0;
  let quick = false;
  install({
    films: [film("Heat", "1995-12-15")],
    ai: (_b, signal) => quick ? "Heat|1995\n" : new Promise((_r, reject) => signal.addEventListener("abort", () => (stopped++, reject(signal.reason)))),
  });
  const first = run("casino croo");
  await wait(400);
  quick = true;
  const second = run("casino crooks");
  assert.equal((await first).status, "dropped");
  assert.equal(stopped, 1);
  assert.deepEqual(names(await second), ["Heat"]);
  assert.deepEqual(names(await run("casino croo")), ["Heat"], "going back is a new search");
});

test("unrelated searches at the same time do not disturb each other", async () => {
  install({ films: [film("Heat", "1995-12-15")], ai: "Heat|1995\n" });
  const [a, b] = await Promise.all([run("bank robbers"), run("sad clowns")]);
  assert.deepEqual([names(a), names(b)], [["Heat"], ["Heat"]]);
});

test("a search for shows leaves the movie row empty without calling the model", async () => {
  const calls = install({ films: [film("Kids", "1995-07-28", { vote_count: 1700 })], ai: "Kids|1995\n" });
  for (const query of ["kids tv shows", "kids show"]) assert.deepEqual(names(await run(query)), []);
  assert.equal(calls.ai.length, 0);
});

test("one film never appears twice in a row, however often it is suggested", async () => {
  install({ films: [film("Heat", "1995-12-15"), film("Ronin", "1998-09-25")], ai: "Heat|1995\nRonin|1998\nHeat|1995\nHEAT|1995\n" });
  assert.deepEqual(names(await run("bank robbers", "movie", { ai: { ...CONFIG.ai, fast: true } })), ["Heat", "Ronin"]);
});

test("the placeholder Apple TV adds while dictating does not cause another search", async () => {
  const calls = install({ films: [film("Heat", "1995-12-15")], ai: "Heat|1995\n" });
  assert.deepEqual(names(await run("bank robbers")), ["Heat"]);
  assert.deepEqual(names(await run("bank robbers\uFFFC")), ["Heat"]);
  assert.equal(calls.ai.length, 1);
});
