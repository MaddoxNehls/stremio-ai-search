import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, install } from "./fakes.js";
import { buildQuestion } from "../src/ask.js";
import { encryptConfig } from "../src/config.js";
import { handle } from "../src/http.js";
import { refine } from "../src/refine.js";
import { withoutSecrets } from "../src/reports.js";
import { spentWith, tooMany } from "../src/spending.js";

const memory = () => {
  const kept = new Map();
  return { get: async (key) => kept.get(key), set: (key, value) => kept.set(key, value) };
};

test("a TV that keeps asking is stopped, for a minute and then for the day", async () => {
  const shared = memory();
  const at = Date.UTC(2026, 11, 31, 1);
  const ask = (seconds) => tooMany({ household: "one", memory: shared, now: at + seconds * 1000 });
  for (let i = 0; i < 10; i++) assert.equal(await ask(i), null);
  assert.match(await ask(11), /Wait a minute/);
  assert.equal(await ask(70), null);
  for (let i = 0; i < 89; i++) assert.equal(await ask(100 + i * 60), null);
  assert.match(await ask(9000), /until tomorrow/);
  assert.equal(await tooMany({ household: "other", memory: shared, now: at }), null);
  assert.equal(await ask(86_400), null);
});

test("a question over the limit never reaches the AI", async () => {
  const calls = install({ films: [], ai: "Fine." });
  const token = encryptConfig({ ...CONFIG, tmdb: { key: "guarded", language: "en-US" } });
  const ask = () => handle(new Request(`https://addon.test/${token}/ask/question`, { method: "POST", body: JSON.stringify({ question: "Who is that?", browsing: true }) }));
  for (let i = 0; i < 10; i++) await (await ask()).text();
  const res = await ask();
  assert.equal(res.status, 429);
  assert.match((await res.json()).error, /Wait a minute/);
  assert.equal(calls.ai.length, 10);
});

test("what was spent comes from the provider, and only from OpenRouter", async () => {
  const answers = async (url, { headers }) => {
    assert.equal(url, "https://openrouter.ai/api/v1/key");
    assert.equal(headers.Authorization, "Bearer k");
    return Response.json({ data: { usage_daily: 0.01, usage_monthly: 0.24, limit_remaining: null } });
  };
  assert.deepEqual(await spentWith({ baseUrl: "https://openrouter.ai/api/v1", key: "k" }, answers), { today: 0.01, month: 0.24, left: null });
  assert.equal(await spentWith({ baseUrl: "https://ai.test/v1", key: "k" }, answers), null);
});

test("saying how results should differ writes the search anew", async () => {
  const says = async (ai) => {
    install({ films: [], ai });
    return refine({ ai: CONFIG.ai, search: "scary movies", said: "but funny" });
  };
  assert.equal(await says('{"search":"funny scary movies"}'), "funny scary movies");
  assert.equal(await says('```json\n{"search":"Scary movies"}\n```'), null);
  assert.equal(await says('{"other":true}'), null);
  assert.equal(await says("I can't"), null);
});

test("a report holds no links, addresses or keys", () => {
  const text = withoutSecrets("Failed https://cdn.torbox.app/dl/abc?token=SECRET at 192.168.1.20, me@mail.com, eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9 http://10.0.0.2:8096/x");
  assert.equal(text, "Failed [link cdn.torbox.app] at [ip], [mail], [key] [link ip]");
});

test("the true story may be told whole, and only then", () => {
  const watching = { title: "Sully", year: "2016", type: "movie", cast: [] };
  const system = (more) => buildQuestion({ watching, question: "What really happened?", today: "2026-12-31", browsing: true, player: { browsing: true, build: 8 }, ...more })[0].content;
  assert.match(system({ truth: true }), /real events/);
  assert.doesNotMatch(system({ truth: true }), /SPOILERS|HOLD THE REMOTE/);
  assert.match(system({}), /SPOILERS/);
  assert.match(system({ watched: "2026-12-20 Life of Pi (2012)" }), /WATCHED on this TV[^]*Life of Pi/);
});

test("only a win of a big award makes the line", async () => {
  const { bigWin, scoresFrom, factsOf } = await import("../src/facts.js");
  assert.deepEqual(bigWin("Won 7 Oscars. 370 wins & 378 nominations total"), { award: "oscar", count: 7 });
  assert.deepEqual(bigWin("Won 1 Oscar. 9 wins & 2 nominations total"), { award: "oscar", count: 1 });
  assert.deepEqual(bigWin("Won 21 Primetime Emmys. 100 wins total"), { award: "emmy", count: 21 });
  assert.deepEqual(bigWin("Won 2 BAFTA Film Awards. 4 wins total"), { award: "bafta", count: 2 });
  for (const none of ["Nominated for 3 Oscars. 20 wins & 90 nominations total", "3 wins & 5 nominations total", "Won 1 Saturn Award. 2 wins", "", undefined]) assert.equal(bigWin(none), null);
  assert.deepEqual(scoresFrom({ ratings: [{ source: "imdb", value: 8.3 }, { source: "tomatoes", value: 93 }, { source: "popcorn", value: 91 }, { source: "letterboxd", value: 4.2 }, { source: "trakt", value: 80 }, { source: "metacritic", value: null }] }).map((s) => `${s.source} ${s.value}/${s.scale}`),
    ["imdb 8.3/10", "tomatoes 93/100", "tomatoesAudience 91/100", "letterboxd 4.2/5"]);

  const shared = memory();
  let asked = 0;
  globalThis.fetch = async (url) => {
    asked++;
    if (String(url).includes("cinemeta")) return Response.json({ meta: { awards: "Won 7 Oscars. 1 win", imdbRating: "8.3" } });
    assert.match(String(url), /mdblist\.com\/imdb\/movie\/tt15398776\?apikey=mine$/);
    return Response.json({ ratings: [{ source: "tomatoes", value: 93 }] });
  };
  const video = { type: "movie", id: "tt15398776" };
  const once = await factsOf({ memory: shared, video, key: "mine" });
  assert.deepEqual(once, { scores: [{ source: "tomatoes", value: 93, scale: 100 }], win: { award: "oscar", count: 7 }, complete: true });
  await factsOf({ memory: shared, video, key: "mine" });
  assert.equal(asked, 2);
  // Turned away once, it asks again.
  const answer = globalThis.fetch;
  let refused = 0;
  globalThis.fetch = async (url) => (String(url).includes("mdblist") && !refused++ ? new Response("", { status: 429 }) : answer(url));
  assert.equal((await factsOf({ memory: memory(), video, key: "mine" })).complete, true);
  globalThis.fetch = answer;
  // Without a key there is still IMDb's.
  const keyless = await factsOf({ memory: memory(), video, key: "" });
  assert.deepEqual([keyless.scores, keyless.complete], [[{ source: "imdb", value: 8.3, scale: 10 }], false]);
});
