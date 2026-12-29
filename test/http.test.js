import test from "node:test";
import assert from "node:assert/strict";
import { CONFIG, film, install } from "./fakes.js";
import { decryptConfig, encryptConfig, normalizeConfig } from "../src/config.js";
import { handle } from "../src/http.js";

const ORIGIN = "https://addon.test";
const get = (path) => handle(new Request(ORIGIN + path));
const post = (path, body) => handle(new Request(ORIGIN + path, { method: "POST", body: JSON.stringify(body) }));
const FORM = {
  ai: { provider: "custom", baseUrl: "https://ai.test/v1/", key: "secret-ai-key", model: "m" },
  tmdb: { key: "secret-tmdb", language: "en-US" },
};

test("install links round-trip and reject tampering", () => {
  const config = normalizeConfig(FORM);
  const token = encryptConfig(config);
  assert.deepEqual(decryptConfig(token), JSON.parse(JSON.stringify(config)));
  assert.equal(decryptConfig(token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA")), null);
  assert.equal(decryptConfig("x".repeat(60)), null);
});

test("manifests: unconfigured, configured without home rows, and with opted-in rows", async () => {
  const setup = await (await get("/manifest.json")).json();
  assert.equal(setup.behaviorHints.configurationRequired, true);
  const plain = await (await get(`/${encryptConfig(CONFIG)}/manifest.json`)).json();
  assert.ok(plain.catalogs.every((c) => c.extra[0].isRequired), "nothing shows on the home screen");
  assert.equal(plain.behaviorHints.configurationRequired, false);
  const token = encryptConfig({ ...CONFIG, home: [{ title: "Gems", query: "hidden gems", type: "movie" }] });
  const rows = await (await get(`/${token}/manifest.json`)).json();
  assert.deepEqual(rows.catalogs.at(-1), { type: "movie", id: "ai.home.0", name: "Gems" });
});

test("catalog: special characters, CORS, CDN caching and home rows", async () => {
  const calls = install({ films: [film("Heat", "1995-12-15")], ai: "Heat|1995\n" });
  const token = encryptConfig({ ...CONFIG, home: [{ title: "Gems", query: "hidden gems", type: "movie" }] });
  const res = await get(`/${token}/catalog/movie/ai.search/search=${encodeURIComponent("cops & robbers 50/50 = fun?")}.json`);
  const data = await res.json();
  assert.equal(data.metas[0].name, "Heat");
  assert.match(data.metas[0].id, /^tt\d+$/);
  assert.match(calls.ai[0].messages[1].content, /cops & robbers 50\/50 = fun\?/);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("cache-control"), /s-maxage=259200/);
  assert.equal((await (await get(`/${token}/catalog/movie/ai.home.0.json`)).json()).metas.length, 1);
  assert.equal((await (await get(`/${token}/catalog/movie/ai.search.json`)).json()).metas.length, 0);
});

test("problems are explained on screen once and never cached", async () => {
  install({ films: [], ai: () => new Response("", { status: 401 }) });
  const token = encryptConfig(CONFIG);
  const res = await get(`/${token}/catalog/movie/ai.search/search=dreams.json`);
  assert.match((await res.json()).metas[0].description, /rejected the API key/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal((await (await get(`/${token}/catalog/series/ai.search/search=dreams.json`)).json()).metas.length, 0);
  const stale = await (await get(`/${"a".repeat(80)}/catalog/movie/ai.search/search=x.json`)).json();
  assert.match(stale.metas[0].name, /Reinstall/);
});

test("editing keeps saved keys without revealing them or sending them elsewhere", async () => {
  const { token } = await (await post("/actions/encrypt", { config: FORM })).json();
  const loaded = await (await post("/actions/load", { token })).text();
  assert.doesNotMatch(loaded, /secret-/);
  const blank = { ...FORM, ai: { ...FORM.ai, key: "", model: "m2" }, tmdb: { key: "" } };
  const edited = decryptConfig((await (await post("/actions/encrypt", { token, config: blank })).json()).token);
  assert.deepEqual([edited.ai.key, edited.ai.model, edited.tmdb.key], ["secret-ai-key", "m2", "secret-tmdb"]);
  const elsewhere = await post("/actions/encrypt", { token, config: { ...blank, ai: { ...blank.ai, baseUrl: "https://evil.test/v1" } } });
  assert.equal(elsewhere.status, 400);
});

test("configuration input is validated", async () => {
  for (const baseUrl of ["http://ai.test/v1", "https://localhost/v1", "https://192.168.1.5/v1", "https://[::1]/v1", "nope"]) {
    const res = await post("/actions/encrypt", { config: { ...FORM, ai: { ...FORM.ai, baseUrl } } });
    assert.equal(res.status, 400, baseUrl);
  }
  const wild = normalizeConfig({ ...FORM, results: 5000, timeout: "x", ai: { ...FORM.ai, temperature: "0.7", maxTokens: "" } });
  assert.deepEqual([wild.results, wild.timeout, wild.ai.temperature, wild.ai.maxTokens], [100, 12, 0.7, 8000]);
  assert.equal(normalizeConfig(FORM).ai.temperature, undefined);
  assert.throws(() => normalizeConfig({ ...FORM, ai: { ...FORM.ai, headers: "{bad" } }), /valid JSON/);
  assert.equal((await post("/actions/encrypt", {})).status, 400);
  assert.equal((await get("/nope")).status, 404);
});

test("the connection test reports each service", async () => {
  install({ films: [], ai: "Inception|2010" });
  const good = await (await post("/actions/test", { config: FORM })).json();
  assert.equal(good.ai.ok && good.ai.understood, true);
  assert.equal(good.tmdb.ok, false, "the fake has no /configuration route");
});
