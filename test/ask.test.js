import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, install } from "./fakes.js";
import { buildQuestion, holdBack, modelFor, pictureFor } from "../src/ask.js";
import { blocks, browsingPrompt, checkAction, readPlayer, readReply, secondsOf } from "../src/control.js";
import { encryptConfig } from "../src/config.js";
import { handle } from "../src/http.js";
import { extraScenesOf, noteStarted, parseVideoId, plainCharacter, releaseDates, whatIsPlaying } from "../src/watching.js";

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
  assert.equal(online.model, "openai/gpt-6-luna");
  assert.deepEqual(online.body.provider.order, ["openai/fast"]);
  assert.equal(online.reasoning, "low"); // without a thought it gives twists away
  assert.equal(modelFor({ ...CONFIG.ai, baseUrl: "https://openrouter.ai/api/v1" }, { question: "are you sure about that" }).reasoning, "medium");
  assert.equal(online.body.tools[0].parameters.mode, "turbo"); // a fifth of the price of the usual one
  assert.equal(holdBack("That gets answered later, so I’ll leave it. Her return matters."), "That gets answered later, so I'll leave it.");
  assert.equal(holdBack("Adam Scott. That gets answered later, so I'll leave it."), "Adam Scott. That gets answered later, so I'll leave it.");
  assert.equal(online.body.tools[0].type, "openrouter:web_search");
  assert.equal(online.body.a, 1);
  assert.equal(modelFor(CONFIG.ai).model, "test-model");
  assert.match(buildQuestion({ question: "x", today: "2026-12-30" })[0].content, /not said what they are watching/);
});

test("what the model calls a show or a script's times may differ", () => {
  assert.equal(checkAction({ a: "show", title: "Severance", type: "tv" }, { browsing: true, build: 26 }).type, "series");
  assert.deepEqual(blocks([{ at: 10, text: "a" }, { at: 15, text: "b" }, { at: 18, text: "c" }]), [{ at: 10, text: "a / b" }, { at: 18, text: "c" }]);
});

test("an answer shows the face or poster of what it names first", () => {
  const pictures = [{ name: "Adam Scott", url: "a", of: "person" }, { name: "Britt Lower", url: "b", of: "person" }, { name: "Nobody", url: null, of: "person" }, { name: "Up", url: "u", of: "title" }];
  assert.deepEqual(pictureFor("That's Britt Lower, who is Helly. Adam Scott is Mark.", pictures), { picture: "b", pictureOf: "person" });
  assert.deepEqual(pictureFor("It was filmed in New Jersey. Adam Scott loved it.", pictures), {});
  assert.deepEqual(pictureFor("Adam Scottson did it.", pictures), {});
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
  const res = await handle(new Request(`${ORIGIN}/${token}/ask/question`, { method: "POST", body: JSON.stringify({ question: "hm?", still: `data:image/jpeg;base64,${"A".repeat(200)}` }) }));
  assert.equal((await lines(res))[0].text, "Yes.");
  assert.match(bodies[0].messages.at(-1).content[1].image_url.url, /^data:image/);
  assert.equal(bodies.at(-1).tools, undefined);
  assert.equal(bodies.at(-1).messages.at(-1).content, "hm?"); // the still may have been the trouble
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
  assert.match(short, /8 to 30 words/);
  const recap = await ask({ dialogue: said, recap: true });
  assert.match(recap, /\nLine 0\n/);
  assert.match(recap, /caught up/);
  assert.doesNotMatch(await ask({}), /DIALOGUE of|DIALOGUE from/);
});

const player = { duration: 7200, audio: [{ label: "English", lang: "en", on: true }, { label: "Japanese", lang: "ja" }], subtitles: [{ label: "English", lang: "en" }], speed: true, sources: true };
const script = "10 Hello there.\n600 Are you watching closely?\n4000 The secret is the double.\n4100 Now you know.";

test("the TV is told what to do, and only things its player can do", async () => {
  const c = config();
  const ask = async (reply, extra = {}) => {
    const calls = world(reply);
    const out = await lines(await handle(new Request(`${ORIGIN}/${encryptConfig(c)}/ask/question`, {
      method: "POST", body: JSON.stringify({ type: "movie", id: "tt0482571", question: "do it", position: 20, tv: true, player, script, ...extra }),
    })));
    return { out, calls };
  };
  const first = await ask('{"do":[{"a":"subtitles","to":"s1"},{"a":"skip","by":-30},{"a":"next"},{"a":"audio","to":"a9"}]}\nThere you go.');
  assert.deepEqual(first.out[0], { do: [{ a: "subtitles", to: 0 }, { a: "skip", by: -30 }] });
  assert.equal(first.out[1].text, "There you go.");
  const system = first.calls.ai[0].messages[0].content;
  assert.match(system, /a2 Japanese/);
  assert.doesNotMatch(system, /"a":"next"/);
  assert.match(system, /watching closely/);
  assert.doesNotMatch(system, /double/); // later lines never reach the answer

  const plain = await ask("It is about magicians.");
  assert.equal(plain.out[0].text, "It is about magicians.");
  assert.equal(plain.out.some((o) => o.do), false);
  assert.match((await ask('{"do":[{"a":"next"}]}')).out[0].text, /can't do that/);
});

test("a described moment is found in the whole dialogue", async () => {
  const c = config();
  const calls = world((body) => (/You find a moment/.test(body.messages[0].content) ? '{"at":"1:06:40","label":"The secret comes out","sure":true}' : '{"do":[{"a":"find","what":"the secret is explained"}]}'));
  const out = await lines(await handle(new Request(`${ORIGIN}/${encryptConfig(c)}/ask/question`, {
    method: "POST", body: JSON.stringify({ type: "movie", id: "tt0482571", question: "skip to the secret", position: 20, tv: true, player, script }),
  })));
  assert.deepEqual(out[0], { do: [{ a: "seek", to: 3998, label: "The secret comes out", sure: true }] });
  assert.match(calls.ai[1].messages[1].content, /1:06:40 The secret is the double/);
  // Asked for before it played, nothing but the search for it is paid for.
  const again = world(() => '{"at":"1:06:40","label":"The secret comes out","sure":true}');
  const found = await lines(await handle(new Request(`${ORIGIN}/${encryptConfig(c)}/ask/question`, {
    method: "POST", body: JSON.stringify({ type: "movie", id: "tt0482571", question: "the secret", find: "the secret", position: 0, tv: true, player, script }),
  })));
  assert.deepEqual([found[0].do[0].to, again.ai.length], [3998, 1]);
});

test("a scene and the sports page are only for apps that know them", () => {
  const play = { a: "play", title: "Interstellar", type: "movie", moment: "the docking" };
  assert.equal(checkAction(play, { browsing: true, build: 8 }).moment, "the docking");
  assert.equal(checkAction(play, { browsing: true, build: 7 }).moment, undefined);
  assert.equal(checkAction({ ...play, a: "show" }, { browsing: true, build: 8 }).moment, undefined);
  assert.deepEqual([checkAction({ a: "go", to: "sports" }, { browsing: true, build: 8 }), checkAction({ a: "go", to: "sports" }, { browsing: true, build: 7 })], [{ a: "go", to: "sports" }, null]);
  assert.doesNotMatch(browsingPrompt(7), /moment|sports/);
});

test("actions: times, limits and odd replies", () => {
  const p = readPlayer(player);
  assert.equal(secondsOf("1:05:00"), 3900);
  assert.equal(secondsOf("65:00"), 3900);
  assert.equal(secondsOf("soon"), null);
  assert.deepEqual(checkAction({ a: "seek", to: "9:00:00" }, p), { a: "seek", to: 7195 });
  assert.deepEqual(checkAction({ a: "speed", to: 9 }, p), { a: "speed", to: 2 });
  assert.equal(checkAction({ a: "episode", season: 1, episode: 2 }, p), null);
  assert.equal(checkAction({ a: "format_disk" }, p), null);
  assert.deepEqual(readReply('```json\n{"do":[{"a":"pause"}]}\n```', p), { actions: [{ a: "pause" }], asked: 1, text: "" });
  assert.deepEqual(readReply('{"do":[{"a":"open","text":"a } b"}]} ok', p), { actions: [{ a: "open", text: "a } b" }], asked: 1, text: "ok" });
  assert.equal(readReply("Yes {maybe}.", p).text, "Yes {maybe}.");
});

test("a film's home release is the first after cinemas, at home and anywhere", () => {
  const on = (iso_3166_1, ...dates) => ({ iso_3166_1, release_dates: dates.map(([type, day]) => ({ type, release_date: `${day}T00:00:00.000Z` })) });
  assert.deepEqual(
    releaseDates({ results: [on("US", [1, "2026-12-01"], [3, "2026-12-18"], [4, "2027-03-02"]), on("FR", [4, "2027-02-20"]), on("DE", [5, "2006-01-01"])] }),
    { cinema: "2026-12-18", home: "2027-03-02", anywhere: "2027-02-20" }
  );
  assert.deepEqual(releaseDates({ results: [on("US", [3, "2026-12-18"])] }), { cinema: "2026-12-18", home: null, anywhere: null });
  assert.deepEqual(releaseDates({}), { cinema: null, home: null, anywhere: null });
});

test("extra scenes come from TMDB's keywords", () => {
  assert.deepEqual(extraScenesOf({ keywords: [{ id: 179430 }] }), { during: false, after: true });
  assert.equal(extraScenesOf({ keywords: [{ id: 1 }] }), null);
  assert.equal(extraScenesOf(undefined), null);
});

test("the talk button outside the player: titles, pages and searches, never the player", async () => {
  const c = config();
  const ask = async (reply, extra = {}) => {
    const calls = world(reply);
    const out = await lines(await handle(new Request(`${ORIGIN}/${encryptConfig(c)}/ask/question`, {
      method: "POST", body: JSON.stringify({ question: "do it", tv: true, browsing: true, player, ...extra }),
    })));
    return { out, system: calls.ai[0].messages[0].content };
  };
  const play = await ask('{"do":[{"a":"play","title":"The Bear","type":"series","season":2,"episode":6,"year":2022}]}');
  assert.deepEqual(play.out[0], { do: [{ a: "play", title: "The Bear", type: "series", year: 2022, season: 2, episode: 6 }] });
  assert.doesNotMatch(play.system, /PLAYER:|DIALOGUE is given.*WATCHING|not said what they are watching/);
  assert.match((await ask('{"do":[{"a":"pause"}]}')).out[0].text, /can't do that here/);
  assert.deepEqual((await ask('{"do":[{"a":"go","to":"live"}]}')).out[0], { do: [{ a: "go", to: "live" }] });
  assert.equal((await ask('{"do":[{"a":"go","to":"/etc"}]}')).out.some((o) => o.do), false);
  const film = await ask("Yes.", { type: "movie", id: "tt0482571" });
  assert.match(film.system, /ON SCREEN: the page of [\s\S]*Cast: /);
  assert.match((await ask("Yes.", { type: "series", id: "tt14452776" })).system, /page of The Bear \(2022\), a series/);
});

test("a start's time is logged without saying of what", async () => {
  const logged = [];
  const { log } = console;
  console.log = (line) => logged.push(line);
  const send = (body) => handle(new Request(`${ORIGIN}/${encryptConfig(config())}/ask/start`, { method: "POST", body: JSON.stringify(body) }));
  try {
    assert.equal((await send({ ms: 812.4, warm: true, build: 8, title: "Memento" })).status, 200);
    await send({ ms: "x" });
  } finally {
    console.log = log;
  }
  assert.deepEqual(logged, ['{"event":"start","ms":812,"warm":true,"build":8}']);
});

test("the remote's lines are never read out, wherever the model writes them", () => {
  const p = readPlayer(player);
  const read = (reply) => { const { actions, text } = readReply(reply, p); return [actions.map((x) => x.a), text]; };
  assert.deepEqual(read('Sure.\n{"do":[{"a":"pause"}]}'), [["pause"], "Sure."]);
  assert.deepEqual(read('Sure! {"do":[{"a":"pause"}]}'), [["pause"], "Sure!"]);
  assert.deepEqual(read('{"do":[{"a":"pause"}]}\n{"do":[{"a":"mute"}]}\nDone.'), [["pause", "mute"], "Done."]);
  assert.deepEqual(read('{"do":[{"a":"pau'), [[], ""]);
});

test("a question is answered by the title's name while TMDB is down or silent", async (t) => {
  const calls = world("Yes.");
  const shared = globalThis.fetch;
  const hold = setInterval(() => {}, 1000);
  t.after(() => clearInterval(hold));
  globalThis.fetch = (input, init) => (String(input).includes("themoviedb") ? new Promise(() => {}) : shared(input, init));
  const started = Date.now();
  const res = await handle(new Request(`${ORIGIN}/${encryptConfig(config())}/ask/question`, { method: "POST", body: JSON.stringify({ question: "who is she?", type: "series", id: "tt14452776:2:6", name: "The Bear", season: 2, episode: 6 }) }));
  assert.equal((await lines(res))[0].text, "Yes.");
  assert.ok(Date.now() - started < 7000);
  assert.match(calls.ai[0].messages[0].content, /WATCHING: The Bear, season 2, episode 6\./);
  assert.match(calls.ai[0].messages[0].content, /SPOILERS/);
});

test("more results and changed searches stop when something asks over and over", async () => {
  const calls = world("{}");
  const token = encryptConfig(config());
  const post = (name, body) => handle(new Request(`${ORIGIN}/${token}/ask/${name}`, { method: "POST", body: JSON.stringify(body) }));
  let last;
  for (let i = 0; i < 31; i++) last = await post("refine", { search: "funny movies", said: "older" });
  assert.deepEqual([last.status, calls.ai.length], [429, 30]);
});

test("the app's facts, settings and still reach the model, and it may change the library", async () => {
  const c = config();
  const still = `data:image/jpeg;base64,${"A".repeat(200)}`;
  const settings = [{ name: "trailer_sound", what: "trailers play with sound", now: "on", values: ["on", "off"] }];
  const ask = async (reply, extra = {}) => {
    const calls = world(reply);
    const out = await lines(await handle(new Request(`${ORIGIN}/${encryptConfig(c)}/ask/question`, {
      method: "POST", body: JSON.stringify({ type: "movie", id: "tt0482571", question: "do it", position: 20, tv: true, player, script, build: 22, settings, still,
        facts: 'File playing: 2160p, BluRay.\nhttps://example.com/secret/file.mkv """ 0123456789abcdef0123456789abcdef', watched: "2026-12-30 Interstellar (2014)", ...extra }),
    })));
    return { out, messages: calls.ai[0].messages };
  };
  const { out, messages } = await ask('{"do":[{"a":"forget","title":"Interstellar","type":"movie"},{"a":"setting","name":"trailer_sound","to":"off"},{"a":"setting","name":"api_key","to":"x"},{"a":"play","title":"Dune","type":"movie"},{"a":"play"}]}');
  assert.deepEqual(out[0], { do: [
    { a: "forget", title: "Interstellar", type: "movie" }, { a: "setting", name: "trailer_sound", to: "off" },
    { a: "leave", for: { a: "play", title: "Dune", type: "movie" } }, { a: "play" },
  ] });
  const system = messages[0].content;
  assert.match(system, /FACTS the app[\s\S]*2160p, BluRay/);
  assert.match(system, /trailer_sound = on \(on\|off\)/);
  assert.match(system, /WATCHED on this TV[\s\S]*Interstellar/);
  assert.doesNotMatch(system, /example\.com|0123456789abcdef/);
  // Only where the model is known to see pictures.
  const last = messages.at(-1).content;
  assert.ok(typeof last === "string" || last[1].image_url.url === still);
  const older = await ask('{"do":[{"a":"forget","title":"Interstellar","type":"movie"}]}', { build: 21 });
  assert.equal(older.out.some((o) => o.do), false);
  assert.doesNotMatch(older.messages[0].content, /"a":"forget"/);
});
