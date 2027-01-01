import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, film, install } from "./fakes.js";
import { runMore, runSearch } from "../src/search.js";

const NOW = new Date("2026-12-29T12:00:00Z");
const run = (query, config = {}) => runSearch({ config: { ...CONFIG, ...config }, type: "movie", query, now: NOW });
const names = (r) => r.metas.map((m) => m.name);

test("invented titles are dropped, never resolved to a lookalike", async () => {
  install({
    films: [film("Heat", "1995-12-15"), film("The Shadow", "1994-07-01")],
    ai: '{"kind":"discover"}\nHeat|1995\nThe Shadow Protocol of Venice|2011\nHeat|2024\n',
  });
  const r = await run("tense heists");
  assert.deepEqual(names(r), ["Heat"]);
  assert.equal(r.stats.unverified, 2);
  assert.equal(r.status, "ok");
});

test("'new' returns only titles inside the window, topped up with verified releases", async () => {
  const fresh = [film("Fresh One", "2026-10-01", { genre_ids: [27] }), film("Fresh Two", "2026-03-01", { genre_ids: [27] })];
  const calls = install({
    films: [film("The Exorcist", "1973-12-26", { genre_ids: [27] }), ...fresh, film("Future Scare", "2027-05-01", { genre_ids: [27] })],
    ai: '{"kind":"discover"}\nThe Exorcist|1973\n@2\nFuture Scare|2027\n',
  });
  const r = await run("new horror movies");
  assert.deepEqual(names(r), ["Fresh Two", "Fresh One"]);
  assert.equal(r.fresh, true);
  assert.match(calls.ai[0].messages[1].content, /@1 Fresh One \| 2026-10/);
  assert.doesNotMatch(calls.ai[0].messages[1].content, /Exorcist/);
});

test("a themed recency search is grounded and topped up by keyword only", async () => {
  install({
    films: [film("Vault", "2026-05-01", { keyword_ids: [77] }), film("Unrelated Hit", "2026-06-01")],
    keywords: { heist: 77 },
    ai: '{"kind":"discover"}\n',
  });
  assert.deepEqual(names(await run("new heist movies")), ["Vault"]);
});

test("an exact title comes first, followed by its collection", async () => {
  const parts = [film("Alien", "1979-05-25", { belongs_to_collection: { id: 1 } }), film("Aliens", "1986-07-18"), film("Alien 9", "2028-01-01")];
  install({
    films: [film("The Thing", "1982-06-25")],
    collections: { "Alien Collection": parts },
    ai: '{"kind":"title","name":"Alien"}\nThe Thing|1982\nAlien|1979\n',
  });
  assert.deepEqual(names(await run("alien")), ["Alien", "Aliens", "The Thing"]);
});

test("a franchise is complete and in release order", async () => {
  install({
    films: [],
    collections: { "Shrek Collection": [film("Shrek 2", "2004-05-19"), film("Shrek", "2001-05-18"), film("Shrek the Third", "2007-05-17")] },
    ai: '{"kind":"franchise","name":"Shrek"}\nShrek 2|2004\n',
  });
  assert.deepEqual(names(await run("shrek movies")), ["Shrek", "Shrek 2", "Shrek the Third"]);
});

test("a filmography only contains that person's credits, and is completed from TMDB", async () => {
  const mine = [film("Big", "1988-06-03", { character: "Josh" }), film("Cast Away", "2000-12-22", { character: "Chuck" })];
  const world = {
    films: [...mine, film("Heat", "1995-12-15"), film("Tribute Night", "2010-01-01", { character: "Self" })],
    people: { "Tom Hanks": { cast: [...mine], crew: [] } },
    ai: '{"kind":"person","people":["Tom Hanks"],"role":"actor"}\nCast Away|2000\nHeat|1995\n',
  };
  install(world);
  assert.deepEqual(names(await run("tom hanks")), ["Cast Away", "Big"]);
  install({ ...world, ai: world.ai.replace('"actor"', '"actor","narrowed":true') });
  assert.deepEqual(names(await run("tom hanks stranded alone")), ["Cast Away"]);
});

test("excluded genres, release years from the model and the 'like' title are enforced", async () => {
  install({
    films: [film("Inception", "2010-07-16"), film("Paprika", "2006-11-25", { genre_ids: [16] }), film("Coherence", "2013-09-19"), film("Primer", "2004-10-08")],
    ai: '{"kind":"discover","like":"Inception","from":2010}\nInception|2010\nPaprika|2006\nCoherence|2013\nPrimer|2004\n',
  });
  assert.deepEqual(names(await run("movies like inception")), ["Coherence"]);
  install({
    films: [film("Paprika", "2006-11-25", { genre_ids: [16] }), film("Coherence", "2013-09-19")],
    ai: "Paprika|2006\nCoherence|2013\n",
  });
  assert.deepEqual(names(await run("mind-bending, no animation")), ["Coherence"]);
});

test("a film search leaves the series row empty without calling the model", async () => {
  const calls = install({ films: [], ai: "" });
  const r = await runSearch({ config: CONFIG, type: "series", query: "space movies", now: NOW });
  assert.equal(r.status, "empty");
  assert.equal(calls.ai.length, 0);
});

test("a slow model yields the titles it managed to write", async () => {
  install({
    films: [film("Heat", "1995-12-15"), film("Ronin", "1998-09-25")],
    ai: (_body, signal) =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"{}\\nHeat|1995\\nRonin|1998\\nThi"}}]}\n\n'));
            signal.addEventListener("abort", () => c.error(signal.reason));
          },
        }),
        { headers: { "content-type": "text/event-stream" } }
      ),
  });
  const start = Date.now();
  const r = await run("cool criminals", { timeout: 3 });
  assert.deepEqual(names(r), ["Heat", "Ronin"]);
  assert.equal(r.status, "partial");
  assert.ok(Date.now() - start < 3200);
});

test("provider trouble: backup model, simpler retries, fallback results and clear errors", async () => {
  const films = [film("Heat", "1995-12-15", { genre_ids: [80] })];
  let calls = install({ films, ai: (b) => (b.model === "test-model" ? new Response("", { status: 503 }) : "Heat|1995\n") });
  let r = await run("criminals", { ai: { ...CONFIG.ai, fallbackModel: "backup" } });
  assert.deepEqual([names(r), r.stats.model], [["Heat"], "backup"]);

  calls = install({ films, ai: (b) => (b.max_tokens ? new Response("", { status: 400 }) : "Heat|1995\n") });
  r = await run("criminals", { ai: { ...CONFIG.ai, model: "picky" } });
  assert.deepEqual(names(r), ["Heat"]);
  assert.deepEqual(calls.ai.map((b) => b.reasoning_effort), ["none", "minimal", undefined]);
  await run("other criminals", { ai: { ...CONFIG.ai, model: "picky" } });
  assert.equal(calls.ai.length, 4, "the accepted form is remembered");

  install({ films, ai: () => new Response("", { status: 503 }) });
  r = await run("crime movies");
  assert.deepEqual([names(r), r.status], [["Heat"], "degraded"]);

  install({ films, ai: () => new Response("", { status: 402 }) });
  r = await run("criminals");
  assert.equal(r.status, "error");
  assert.match(r.message, /out of credit/);

  install({ films, tmdbStatus: 401, ai: "Heat|1995\n" });
  r = await run("criminals");
  assert.match(r.message, /TMDB rejected/);
});

test("up to 100 results, unique, and the model is stopped once there are enough", async () => {
  const films = Array.from({ length: 130 }, (_, i) => film(`Unique${i} Story`, "2001-01-01"));
  install({ films, ai: [...films, ...films].map((f) => `${f.title}|2001`).join("\n") });
  const r = await run("stories", { results: 100, timeout: 20 });
  assert.equal(r.metas.length, 100);
  assert.equal(new Set(r.metas.map((m) => m.id)).size, 100);
});

test("RPDB posters are used where they exist and fall back to TMDB", async () => {
  const films = [film("Heat", "1995-12-15"), film("Ronin", "1998-09-25")];
  install({ films, ai: "Heat|1995\nRonin|1998\n", rpdb: (p) => (p.includes(`tt${1000000 + films[1].id}`) ? 404 : 200) });
  const r = await run("cool criminals", { posters: { source: "rpdb", key: "t0-abc", style: "poster-default" } });
  assert.match(r.metas[0].poster, /ratingposterdb\.com\/t0-abc\/imdb\/poster-default\/tt/);
  assert.match(r.metas[1].poster, /image\.tmdb\.org\/t\/p\/w500/);
});

test("a running time is enforced on real data, from the query or the model's reading", async () => {
  const films = [film("Quick Laugh", "2001-01-01", { runtime: 84, genre_ids: [35] }), film("Endless Laugh", "2002-01-01", { runtime: 141, genre_ids: [35] }), film("Unknown Laugh", "2003-01-01", { runtime: 0, genre_ids: [35] })];
  const calls = install({ films, ai: '{"kind":"discover"}\nEndless Laugh|2002\nQuick Laugh|2001\nUnknown Laugh|2003\n' });
  assert.deepEqual(names(await run("comedies under 90 minutes")), ["Quick Laugh"]);
  assert.match(calls.ai[0].messages[1].content, /at most 90 minutes/);
  assert.ok(calls.tmdb.some((u) => u.includes("with_runtime.lte=90")));
  install({ films, ai: '{"kind":"discover","max_minutes":90}\nEndless Laugh|2002\nQuick Laugh|2001\n' });
  assert.deepEqual(names(await run("something funny before bed")), ["Quick Laugh"]);
});

const fast = { ai: { ...CONFIG.ai, fast: true } };

test("a large search is written by two requests, best answers first", async () => {
  const films = ["Heat", "Ronin", "Thief", "Rififi"].map((t) => film(t, "1995-01-01"));
  const deeper = (b) => /already listing/.test(b.messages[1].content);
  let calls = install({
    films,
    ai: async (b) => {
      if (deeper(b)) return '{"kind":"discover","from":1900}\nThief|1995\nRififi|1995\nHeat|1995\n';
      await new Promise((r) => setTimeout(r, 60));
      return '{"kind":"discover"}\nHeat|1995\nRonin|1995\n';
    },
  });
  let r = await run("cool criminals", fast);
  assert.deepEqual([names(r), r.status, calls.ai.length], [["Heat", "Ronin", "Thief", "Rififi"], "ok", 2]);

  // One failing request leaves the other's answers, and they are not cached for long.
  calls = install({ films, ai: (b) => (deeper(b) ? '{"kind":"discover"}\nThief|1995\n' : new Response("", { status: 503 })) });
  r = await run("cool criminals", fast);
  assert.deepEqual([names(r), r.status], [["Thief"], "partial"]);

  calls = install({ films, ai: "Heat|1995\n" });
  await run("cool criminals", { ...fast, results: 20 });
  assert.equal(calls.ai.length, 1, "small searches use one request");
});

test("a limit found by the first request also applies to the second", async () => {
  install({
    films: [film("Old", "1960-01-01"), film("Newer", "1995-01-01")],
    ai: async (b) => {
      if (/already listing/.test(b.messages[1].content)) return '{"kind":"discover"}\nOld|1960\n';
      await new Promise((r) => setTimeout(r, 60));
      return '{"kind":"discover","from":1990}\nNewer|1995\n';
    },
  });
  assert.deepEqual(names(await run("grunge era", fast)), ["Newer"]);
});

test("a silent model is raced by the backup, and the first to write wins", async () => {
  const films = [film("Heat", "1995-12-15")];
  const wait = (ms, value) => new Promise((r) => setTimeout(() => r(value), ms).unref());
  const ai = { ...CONFIG.ai, fallbackModel: "backup" };
  install({ films, ai: (b) => (b.model === "backup" ? "Heat|1995\n" : wait(7000, "Heat|1995\n")) });
  let start = Date.now();
  let r = await run("criminals", { ai });
  assert.deepEqual([names(r), r.stats.model], [["Heat"], "backup"]);
  assert.ok(Date.now() - start < 4000);
  install({ films, ai: (b) => wait(b.model === "backup" ? 3000 : 3500, "Heat|1995\n") });
  r = await run("criminals", { ai });
  assert.equal(r.stats.model, "test-model", "the first model is not abandoned");
});

test("Vercel's Runtime Cache is used when present and never required", async () => {
  const key = Symbol.for("@vercel/request-context");
  const saved = new Map();
  const cache = { get: async (k) => saved.get(k), set: async (k, v) => void saved.set(k, structuredClone(v)) };
  const films = [film("Heat", "1995-12-15")];
  try {
    globalThis[key] = { get: () => ({ cache, waitUntil() {} }) };
    install({ films, ai: "Heat|1995\n" });
    await run("criminals");
    await new Promise((r) => setTimeout(r, 10));
    // A new instance: nothing in memory. Another wording of the same search asks nobody.
    let calls = install({ films, ai: "Heat|1995\n" });
    assert.deepEqual(names(await run("  Criminals. ")), ["Heat"]);
    assert.deepEqual([calls.ai.length, calls.tmdb.length], [0, 0]);
    // A different search that names a known title needs no lookups for it.
    calls = install({ films, ai: "Heat|1995\n" });
    assert.deepEqual(names(await run("bank robbers")), ["Heat"]);
    assert.ok(!calls.tmdb.some((u) => /movie\/\d+|query=Heat/.test(u)));
    assert.doesNotMatch(JSON.stringify([...saved]), /tmdb-key/);

    globalThis[key] = { get: () => ({ cache: { get: () => Promise.reject(new Error("down")), set: () => { throw new Error("down"); } } }) };
    install({ films, ai: "Heat|1995\n" });
    assert.deepEqual(names(await run("criminals")), ["Heat"]);
  } finally {
    delete globalThis[key];
  }
});

test("more results leave out what is on screen, even for a title the search knows by itself", async () => {
  const films = [film("Heat", "1995-12-15"), film("Ronin", "1998-09-25"), film("Thief", "1981-03-27")];
  const calls = install({ films, ai: '{"kind":"title","name":"Heat"}\nHeat|1995\nRonin|1998\nThief|1981\n' });
  const first = await run("heat");
  const heat = first.metas.find((m) => m.name === "Heat");
  const more = await runMore({ config: CONFIG, type: "movie", query: "heat", now: NOW, seen: [{ id: heat.id, name: "Heat", year: "1995" }, { id: "", name: "Ronin", year: "1998" }] });
  assert.deepEqual(names(more), ["Thief"]);
  assert.match(calls.ai.at(-1).messages[1].content, /ALREADY SHOWN: Heat \(1995\); Ronin \(1998\)/);
});

test("without TMDB nobody pays for a list that can't be checked, and nothing is remembered", async () => {
  const films = [film("Heat", "1995-12-15")];
  const calls = install({ films, tmdbStatus: 503, ai: "Heat|1995\n" });
  const r = await run("bank jobs gone wrong");
  assert.deepEqual([r.status, calls.ai.length], ["error", 0]);
  assert.match(r.message, /not answering/);
});

test("lookups that got no answer are not 'nothing found'", async () => {
  const world = { films: [film("Heat", "1995-12-15")], ai: "Heat|1995\n" };
  install(world);
  const answers = globalThis.fetch;
  globalThis.fetch = async (url, init) => (/movie\/\d+|search\/movie\?.*Heat/.test(String(url)) ? new Response("{}", { status: 503 }) : answers(url, init));
  const r = await run("bank jobs gone wrong");
  assert.deepEqual([r.metas.length, r.status], [0, "error"]);
  install(world);
  assert.deepEqual(names(await run("bank jobs gone wrong")), ["Heat"], "asked again, it is searched again");
});

test("the title in 'like X but ...' is left out by the model's reading of it", async () => {
  install({ films: [film("Inception", "2010-07-16"), film("Coherence", "2013-09-19")], ai: '{"kind":"discover","like":"Inception"}\nInception|2010\nCoherence|2013\n' });
  assert.deepEqual(names(await run("movies like inception but cheaper")), ["Coherence"]);
});

test("a search cut off by its time limit is not remembered as finding nothing", async () => {
  install({ films: [film("Heat", "1995-12-15")], ai: "Heat|1995\n" });
  const answers = globalThis.fetch;
  globalThis.fetch = (url, init) => (/movie\/\d+/.test(String(url)) ? new Promise((_, no) => init.signal.addEventListener("abort", () => no(init.signal.reason))) : answers(url, init));
  const r = await run("bank jobs gone wrong", { timeout: 2 });
  assert.deepEqual([r.metas.length, r.status], [0, "error"]);
});
