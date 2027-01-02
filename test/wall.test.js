import assert from "node:assert/strict";
import { test } from "node:test";
import { PARTS, cellsOf, wallPart } from "../src/wall.js";

const none = { get: async () => undefined, set() {} };
const answer = (titles) => ({ ok: true, json: async () => ({ data: { popularTitles: { edges: titles.map((id) => ({ node: { content: { title: `T${id}`, originalReleaseYear: 2001, externalIds: { imdbId: `tt${id}`, tmdbId: "1" } } } })) } } }) });

test("the parts go through every genre and time once before one comes again", () => {
  const films = Array.from({ length: PARTS }, (_, i) => cellsOf(i)).flat().filter((c) => c.kind === "movie").map((c) => JSON.stringify(c.filter));
  assert.equal(new Set(films).size, films.length);
  assert.equal(films.length, 110);
  const shows = Array.from({ length: PARTS }, (_, i) => cellsOf(i)).flat().filter((c) => c.kind === "series").map((c) => JSON.stringify(c.filter));
  assert.equal(new Set(shows).size, 36);
});

test("one part mixes genres and times", () => {
  for (let i = 0; i < PARTS; i++) {
    const films = cellsOf(i).filter((c) => c.kind === "movie");
    assert.ok(new Set(films.map((c) => c.genre)).size >= 4, `part ${i}`);
    assert.ok(new Set(films.map((c) => c.filter.releaseYear.min)).size >= 4, `part ${i}`);
  }
});

test("a title found twice is there once with both genres, and a list that fails is left out", async () => {
  let n = 0;
  const films = await wallPart({ part: 0, memory: none, get: async () => (++n === 3 ? { ok: false, status: 500 } : answer(["0000001", `000001${n}`])) });
  assert.equal(films.length, 7);
  assert.ok(films[0].genres.length > 1);
  assert.equal(films[0].tmdbId, undefined);
});

test("any number is a part, and none at all is an error, never an empty wall that is kept", async () => {
  const asked = async (part) => {
    const filters = [];
    await wallPart({ part, memory: none, get: async (_url, { body }) => (filters.push(body), answer(["0000001"])) });
    return filters.join();
  };
  assert.equal(await asked(String(PARTS + 2)), await asked("2"));
  assert.equal(await asked("nonsense"), await asked("0"));
  await assert.rejects(wallPart({ part: 1, memory: none, get: async () => ({ ok: false, status: 503 }) }));
});

test("nothing gets on the wall that few people saw or liked", () => {
  for (const { kind, filter } of Array.from({ length: PARTS }, (_, i) => cellsOf(i)).flat()) {
    assert.ok(filter.imdbScore.min >= (kind === "movie" ? 6.7 : 7.8));
    assert.ok(filter.imdbVotes.min >= (kind === "movie" ? 50_000 : 25_000));
  }
});
