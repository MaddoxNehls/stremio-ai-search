import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, install } from "./fakes.js";
import { buildQuestion, modelFor } from "../src/ask.js";
import { encryptConfig } from "../src/config.js";
import { handle } from "../src/http.js";
import { noteStarted, parseVideoId, plainCharacter, whatIsPlaying } from "../src/watching.js";

const ORIGIN = "https://addon.test";
const none = { get: async () => undefined, set() {} };
let household = 0;
const config = () => ({ ...CONFIG, tmdb: { ...CONFIG.tmdb, key: `tmdb-${++household}` } });
const get = async (path) => (await handle(new Request(ORIGIN + path))).json();
const lines = async (res) => (await res.text()).trim().split("\n").map((l) => JSON.parse(l));

/** The Bear, season 2, on top of the shared fakes. */
function world(ai) {
  const calls = install({ films: [], ai });
  const shared = globalThis.fetch;
  const reply = (data) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  const credit = (id, title, extra) => ({ id, media_type: "movie", title, release_date: "2000-01-01", poster_path: "/p.jpg", vote_count: 9000, vote_average: 8, order: 1, character: "Someone", ...extra });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.slice(2);
    if (path === "/find/tt14452776") return reply({ movie_results: [], tv_results: [{ id: 136315 }] });
    if (path === "/find/tt0482571") return reply({ movie_results: [{ id: 1124 }], tv_results: [] });
    if (path === "/movie/1124") return reply({ id: 1124, title: "The Prestige", release_date: "2006-10-17", runtime: 130, genres: [], credits: { cast: [{ id: 1, name: "Hugh Jackman", character: "Robert Angier / Lord Caldlow" }], crew: [{ name: "Christopher Nolan", job: "Director" }] } });
    if (path === "/tv/136315") return reply({ id: 136315, name: "The Bear", first_air_date: "2022-06-23", genres: [], created_by: [{ name: "Christopher Storer" }], aggregate_credits: { cast: [], crew: [] } });
    if (/^\/tv\/136315\/season\/2\/episode\/\d+$/.test(path)) return reply({ name: "Fishes", air_date: "2023-06-22", runtime: 66, credits: { cast: [{ id: 2, name: "Jeremy Allen White", character: "Carmy" }], guest_stars: [{ id: 3, name: "Jamie Lee Curtis", character: "Donna Berzatto" }], crew: [] } });
    if (path === "/person/3") return reply({ id: 3, name: "Jamie Lee Curtis", birthday: "1958-11-22", combined_credits: { cast: [
      credit(10, "Halloween"), credit(11, "Tiny Part", { order: 40 }), credit(136315, "The Bear"), credit(12, "Herself", { character: "Self" }), credit(13, "Knives Out", { character: "Linda / Secret" })] } });
    return shared(input, init);
  };
  return calls;
}

test("video ids", () => {
  assert.deepEqual(parseVideoId("series", "tt14452776:2:6"), { type: "series", id: "tt14452776", season: 2, episode: 6 });
  assert.deepEqual(parseVideoId("movie", "tmdb:27205"), { type: "movie", id: "tmdb:27205" });
  for (const [type, id] of [["series", "tt14452776"], ["movie", "tt1:1:1"], ["movie", "../x"], ["channel", "tt1234567"], ["movie", undefined]]) assert.equal(parseVideoId(type, id), null);
});

test("a second identity in the credits is never shown", () => {
  assert.equal(plainCharacter("Robert Angier / Lord Caldlow"), "Robert Angier");
  assert.equal(plainCharacter("Groot (voice)"), "Groot");
});

test("what is playing: the newest start, but not an episode looked up during the credits", async () => {
  const at = Date.now();
  const video = (episode) => ({ type: "series", id: "tt14452776", season: 2, episode });
  const note = (v, minutes) => noteStarted({ household: "h", video: v, memory: none, now: at + minutes * 60_000 });
  const now = async (minutes) => (await whatIsPlaying({ household: "h", memory: none, now: at + minutes * 60_000 })).map((v) => v.episode);
  await note(video(6), 0);
  await note(video(6), 30); // another source for the same episode
  assert.equal((await whatIsPlaying({ household: "h", memory: none, now: at }))[0].at, at);
  await note(video(7), 64);
  assert.deepEqual(await now(65), [6, 7]);
  assert.deepEqual(await now(69), [7, 6]);
  await note({ type: "movie", id: "tt0482571" }, 200);
  assert.deepEqual(await now(200), [undefined, 7, 6]);
});

test("a subtitle request from the TV is what the phone page shows", async () => {
  world();
  const token = encryptConfig(config());
  assert.deepEqual((await get(`/${token}/ask/now`)).playing, []);
  const file = encodeURIComponent("The Bear S02E06.mkv");
  assert.deepEqual(await get(`/${token}/subtitles/series/${encodeURIComponent("tt14452776:2:6")}/filename=${file}&videoSize=1.json`), { subtitles: [] });
  const { playing } = await get(`/${token}/ask/now`);
  assert.equal(playing[0].title, "The Bear");
  assert.equal(playing[0].episodeTitle, "Fishes");
  assert.deepEqual(playing[0].cast.map((p) => p.name), ["Jeremy Allen White", "Jamie Lee Curtis"]);
  assert.deepEqual((await get(`/${encryptConfig(config())}/ask/now`)).playing, [], "another household sees nothing");
  const manifest = await get(`/${token}/manifest.json`);
  assert.ok(manifest.resources.some((r) => r.name === "subtitles"));
});

test("a face: age then and now, best known parts, nothing about this title", async () => {
  world();
  const { person } = await get(`/${encryptConfig(config())}/ask/person?id=3&except=136315&date=2023-06-22`);
  assert.equal(person.ageThen, 64);
  assert.deepEqual(person.knownFor.map((k) => k.title), ["Halloween", "Knives Out", "Tiny Part"]);
  assert.equal(person.knownFor[1].character, "Linda");
});

test("a question reaches the model with the episode, its cast and the spoiler rule", async () => {
  const calls = world("Jamie Lee Curtis plays Donna.");
  const token = encryptConfig(config());
  const ask = (body) => handle(new Request(`${ORIGIN}/${token}/ask/question`, { method: "POST", body: JSON.stringify(body) }));
  const res = await ask({ question: "who is the mom?", type: "series", id: "tt14452776:2:6", history: [{ question: "a", answer: "b" }, { question: 5 }] });
  assert.match(res.headers.get("content-type"), /ndjson/);
  const parts = await lines(res);
  assert.equal(parts.filter((p) => p.text).map((p) => p.text).join(""), "Jamie Lee Curtis plays Donna.");
  assert.equal(parts.at(-1).done, true);
  const { messages } = calls.ai[0];
  assert.match(messages[0].content, /The Bear \(2022\), season 2, episode 6, "Fishes"[\s\S]*Jamie Lee Curtis as Donna Berzatto/);
  assert.match(messages[0].content, /SPOILERS/);
  assert.deepEqual(messages.slice(1).map((m) => m.content), ["a", "b", "who is the mom?"]);
  await (await ask({ question: "how does it end?", type: "movie", id: "tt0482571", spoilers: true })).text();
  assert.match(calls.ai[1].messages[0].content, /finished it/);
  assert.doesNotMatch(calls.ai[1].messages[0].content, /SPOILERS|Caldlow/);
  assert.equal((await ask({ question: " " })).status, 400);
});

test("a failed answer says what is wrong", async () => {
  world(() => new Response("", { status: 402 }));
  const res = await handle(new Request(`${ORIGIN}/${encryptConfig(config())}/ask/question`, { method: "POST", body: JSON.stringify({ question: "hm?" }) }));
  assert.match((await lines(res)).at(-1).error, /out of credit/);
  assert.equal((await handle(new Request(`${ORIGIN}/${"a".repeat(80)}/ask/now`))).status, 404);
});

test("OpenRouter gets the careful model and may search the web; others keep their own", () => {
  const online = modelFor({ ...CONFIG.ai, baseUrl: "https://openrouter.ai/api/v1", body: { a: 1 } });
  assert.equal(online.model, "openai/gpt-6.1-terra");
  assert.equal(online.body.tools[0].type, "openrouter:web_search");
  assert.equal(online.body.a, 1);
  assert.equal(modelFor(CONFIG.ai).model, "test-model");
  assert.match(buildQuestion({ question: "x", today: "2026-12-30" })[0].content, /not said what they are watching/);
});

test("an account that may not search the web still gets an answer", async () => {
  install({ films: [] });
  const bodies = [];
  globalThis.fetch = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.at(-1).tools) return new Response("", { status: 400 });
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Yes." } }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  };
  const token = encryptConfig({ ...config(), ai: { ...CONFIG.ai, baseUrl: "https://openrouter.ai/api/v1" } });
  const res = await handle(new Request(`${ORIGIN}/${token}/ask/question`, { method: "POST", body: JSON.stringify({ question: "hm?" }) }));
  assert.equal((await lines(res))[0].text, "Yes.");
  assert.equal(bodies.at(-1).tools, undefined);
});

test("a TV gets its link with a code typed on the phone, once per code", async () => {
  world();
  const token = encryptConfig(config());
  const post = (path, body) => handle(new Request(ORIGIN + path, { method: "POST", body: JSON.stringify(body) }));
  const { code, secret } = await (await post("/pair")).json();
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.deepEqual(await get(`/pair/${secret}`), { token: null });
  assert.equal((await post(`/${token}/ask/pair`, { code: "AAAAAA" })).status, 404);
  const typed = `${code.slice(0, 3)} ${code.slice(3)}`.toLowerCase();
  assert.equal((await post(`/${token}/ask/pair`, { code: typed })).status, 200);
  assert.deepEqual(await get(`/pair/${secret}`), { token });
  assert.equal((await post(`/${token}/ask/pair`, { code })).status, 404);
  assert.deepEqual(await get(`/pair/${"x".repeat(32)}`), { token: null });
  assert.equal((await post("/nonsense/ask/pair", { code })).status, 404);
});

test("a question from the TV carries the minute and what was just said", async () => {
  const calls = world("He means the machine.");
  const token = encryptConfig(config());
  const ask = async (extra) => {
    const res = await handle(new Request(`${ORIGIN}/${token}/ask/question`, { method: "POST", body: JSON.stringify({ question: "What does he mean?", type: "movie", id: "tt0482571", tv: true, position: 61.7, ...extra }) }));
    assert.equal((await lines(res)).at(-1).done, true);
    return calls.ai.at(-1).messages[0].content;
  };
  const said = Array.from({ length: 2000 }, (_, i) => `Line ${i}`).join("\n");
  const short = await ask({ dialogue: said });
  assert.match(short, /61 minutes into it/);
  assert.match(short, /\nLine 1999\n/);
  assert.doesNotMatch(short, /\nLine 0\n/);
  assert.match(short, /at most 45 words/);
  const recap = await ask({ dialogue: said, recap: true });
  assert.match(recap, /\nLine 0\n/);
  assert.match(recap, /caught up/);
  assert.doesNotMatch(await ask({}), /DIALOGUE of|DIALOGUE from/);
});
