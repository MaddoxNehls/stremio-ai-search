import test from "node:test";
import assert from "node:assert/strict";
import { film } from "./fakes.js";
import { pickMatch } from "../src/tmdb.js";

const pick = (title, year, ...films) => pickMatch(films, title, year)?.release_date.slice(0, 4) ?? null;

test("matching tolerates punctuation, subtitles and a small year error", () => {
  assert.equal(pick("Dune: Part One", 2021, film("Dune", "2021-09-15")), "2021");
  assert.equal(pick("Birdman", 2014, film("Birdman or (The Unexpected Virtue of Ignorance)", "2014-10-17")), "2014");
  assert.equal(pick("AI Artificial Intelligence", 2001, film("A.I. Artificial Intelligence", "2001-06-29")), "2001");
  assert.equal(pick("Spiderman", 2002, film("Spider-Man", "2002-05-01")), "2002");
  assert.equal(pick("Parasite", 2020, film("Gisaengchung", "2019-05-30", { title: "Parasite" })), "2019");
});

test("matching picks the right remake and rejects lookalikes", () => {
  const remakes = [film("Dune", "2021-09-15"), film("Dune", "1984-12-14")];
  assert.equal(pick("Dune", 1984, ...remakes), "1984");
  assert.equal(pick("Dune", 2000, ...remakes), null);
  assert.equal(pick("Identity", 2003, film("The Bourne Identity", "2002-06-14")), null);
  assert.equal(pick("The Shadow Protocol", 1994, film("The Shadow", "1994-07-01")), null);
});
