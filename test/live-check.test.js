import assert from "node:assert/strict";
import { test } from "node:test";
import { checkSome, isGone, lookAt, playable, sharpOf } from "../src/live-check.js";

const pages = {
  "https://a/good": [200, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8"],
  "https://a/low.m3u8": [200, "#EXTM3U\n#EXTINF:4,\n1.ts"],
  "https://a/gone": [404, "no"],
  "https://a/empty": [200, "#EXTM3U\n"],
  "https://a/refused": [403, "no"],
  "https://a/busy": [429, "slow down"],
};
const get = async (url) => {
  if (!pages[url]) throw new Error("no answer");
  const [status, text] = pages[url];
  return { status, ok: status === 200, url, text: async () => text };
};
const openStore = () => {
  const kept = new Map();
  return { get: async (key) => kept.get(key), set: (key, value) => kept.set(key, structuredClone(value)) };
};

test("only a clear answer counts against an address", async () => {
  const said = {};
  for (const name of ["good", "gone", "empty", "refused", "busy", "silent"]) said[name] = (await lookAt(`https://a/${name}`, get)).found;
  assert.deepEqual(said, { good: "plays", gone: "gone", empty: "gone", refused: "unsure", busy: "busy", silent: "unsure" });
});

test("a channel goes after two failures everywhere, and comes back once it plays", async () => {
  const live = { channels: [
    { name: "Good", urls: ["https://a/good"] }, { name: "Gone", urls: ["https://a/gone"] },
    { name: "Spare", urls: ["https://a/gone", "https://a/good"] }, { name: "Refused", urls: ["https://a/refused"] }, { name: "Cable" },
  ] };
  const memory = openStore();
  const names = async () => playable(live, await memory.get("live-plays")).channels.map((c) => c.name);
  const first = await checkSome({ live, memory, get, pause: 0 });
  assert.deepEqual(first.failed, ["Gone"]);
  assert.deepEqual(await names(), ["Good", "Gone", "Spare", "Refused", "Cable"]);
  await checkSome({ live, memory, get, pause: 0 });
  assert.deepEqual(await names(), ["Good", "Spare", "Refused", "Cable"]);
  assert.equal(isGone(await memory.get("live-plays"), "https://a/good"), false);
  pages["https://a/gone"] = [200, "#EXTM3U\n#EXTINF:4,\n1.ts"];
  await checkSome({ live, memory, get, pause: 0 });
  assert.equal((await names()).length, 5);
});

test("how sharp each address is gets remembered, whatever its visit number", async () => {
  const lines = (...heights) => `#EXTM3U\n${heights.map((h) => `#EXT-X-STREAM-INF:BANDWIDTH=9,RESOLUTION=1x${h},CODECS="a"\nlow.m3u8`).join("\n")}\n#EXT-X-I-FRAME-STREAM-INF:RESOLUTION=1x2160,URI="x"`;
  const answers = { a: lines(360, 720), b: lines(1080, 540) };
  const look = async (url) => (url.includes("low") ? get("https://a/low.m3u8") : { status: 200, ok: true, url, text: async () => answers[new URL(url).pathname.slice(1)] });
  const memory = openStore();
  await checkSome({ live: { channels: [{ name: "Two", urls: ["https://s/a?visit=1", "https://s/b?visit=1"] }] }, memory, get: look, pause: 0 });
  const plays = await memory.get("live-plays");
  assert.deepEqual(["a", "b"].map((x) => sharpOf(plays, `https://s/${x}?visit=2`)), [720, 1080]);
});
