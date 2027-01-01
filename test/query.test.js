import test from "node:test";
import assert from "node:assert/strict";
import { analyzeQuery, titleKey } from "../src/query.js";

const NOW = new Date("2026-12-29T12:00:00Z");
const a = (q) => analyzeQuery(q, NOW);
const range = (q) => {
  const w = a(q).window;
  return w && `${w.from}..${w.to}`;
};

test("recency phrases become enforced date windows", () => {
  assert.equal(range("new horror movies"), "2025-12-29..2026-12-29");
  assert.equal(range("latest sci-fi"), "2025-12-29..2026-12-29");
  assert.equal(range("recent thrillers"), "2024-12-29..2026-12-29");
  assert.equal(range("best movies this year"), "2026-01-01..2026-12-29");
  assert.equal(range("best movies of last year"), "2025-01-01..2025-12-31");
  assert.equal(range("comedies from the last 5 years"), "2021-12-29..2026-12-29");
  assert.equal(range("shows from the past few months"), "2026-09-29..2026-12-29");
  assert.equal(range("movies in theaters"), "2026-10-15..2026-12-29");
  assert.equal(range("estrenos de terror"), "2025-12-29..2026-12-29");
  assert.equal(a("upcoming marvel movies").window.upcoming, true);
  assert.equal(a("shows with new seasons").window.seasons, true);
});

test("years, ranges and decades", () => {
  assert.equal(range("90s thrillers"), "1990-01-01..1999-12-31");
  assert.equal(range("1980s action movies"), "1980-01-01..1989-12-31");
  assert.equal(range("late 90s romcoms"), "1996-01-01..1999-12-31");
  assert.equal(range("early 2000s comedies"), "2000-01-01..2003-12-31");
  assert.equal(range("eighties slashers"), "1980-01-01..1989-12-31");
  assert.equal(range("horror from 2019"), "2019-01-01..2019-12-31");
  assert.equal(range("movies between 2010 and 2015"), "2010-01-01..2015-12-31");
  assert.equal(range("sci-fi since 2020"), "2020-01-01..2026-12-29");
  assert.equal(range("films before 1960"), "1880-01-01..1959-12-31");
});

test("dates that are not release dates are ignored", () => {
  for (const q of ["movies set in the 1980s", "shows about the 60s", "2012", "1917", "blade runner 2049",
    "new york crime movies", "a new hope", "movies about a new teacher", "movies set in 1944", "new girl", "se7en"]) {
    assert.equal(a(q).window, null, q);
  }
});

test("movie or series is only decided by explicit words", () => {
  assert.equal(a("space movies").only, "movie");
  assert.equal(a("space shows").only, "series");
  assert.equal(a("netflix thriller").only, null);
  assert.equal(a("nature documentary").only, null);
  assert.equal(a("the truman show").only, null);
  assert.equal(a("movies and shows about chess").only, null);
  for (const q of ["kids tv shows", "kids show", "tvshows for kids", "a funny show", "good show to watch"]) assert.equal(a(q).only, "series", q);
  for (const q of ["show me something funny", "best in show", "the rocky horror picture show"]) assert.equal(a(q).only, null, q);
});

test("genres, exclusions, language and theme", () => {
  assert.deepEqual(a("horror comedy, no animation").genres, ["comedy", "horror"]);
  assert.deepEqual(a("horror comedy, no animation").excludeGenres, ["animation"]);
  assert.deepEqual(a("sci-fi without horror").excludeGenres, ["horror"]);
  assert.deepEqual(a("romantic comedies").genres, ["romcom"]);
  assert.equal(a("korean thrillers").language, "ko");
  assert.equal(a("a movie about a mexican boy").language, null);
  assert.deepEqual(a("new horror movies").theme, []);
  assert.deepEqual(a("best 90s thrillers").theme, []);
  assert.deepEqual(a("new heist movies").theme, ["heist"]);
  assert.equal(a("movies like inception").like, "inception");
});

test("title keys ignore punctuation, accents and articles", () => {
  assert.equal(titleKey("Spider-Man: No Way Home"), titleKey("spider man no way home"));
  assert.equal(titleKey("Amélie"), "amelie");
  assert.equal(titleKey("The Office"), "office");
  assert.equal(titleKey("Schindler's List"), titleKey("schindlers list"));
});

test("running times are read, enforced and removed from the theme", () => {
  const len = (q) => { const l = a(q).length; return l && [l.min, l.max]; };
  assert.deepEqual(len("comedies under 90 minutes"), [40, 90]);
  assert.deepEqual(len("horror movies no longer than an hour and a half"), [40, 90]);
  assert.deepEqual(len("thrillers less than 2 hours long"), [40, 120]);
  assert.deepEqual(len("sci-fi 1h30 or less"), [40, 90]);
  assert.deepEqual(len("epics over 2.5 hours"), [150, null]);
  assert.deepEqual(len("a 90 minute thriller"), [77, 101]);
  assert.deepEqual(len("90-minute movies"), [77, 101]);
  assert.deepEqual(len("short horror movies"), [40, 95]);
  assert.deepEqual(len("animated short films"), [0, 40]);
  assert.deepEqual(len("shows with episodes under 30 minutes"), [0, 30]);
  for (const title of ["the big short", "the big short movie", "one hour photo", "90 minutes in heaven", "127 hours", "short term 12", "24 hour party people movie", "48 hrs", "the long goodbye", "gone in 60 seconds", "movies about a man with less than 24 hours to live"]) {
    assert.equal(len(title), null, title);
  }
  assert.deepEqual(a("comedies under 90 minutes").theme, []);
  assert.equal(a("comedies under 90 minutes").only, "movie");
  assert.equal(a("shows with episodes under 30 minutes").only, "series");
  assert.equal(a("movies like heat under 2 hours").like, "heat");
});

test("the first weeks of a year: 'this year' isn't a day long, and its films are mostly to come", () => {
  const on = (q, day) => { const w = analyzeQuery(q, new Date(day)).window; return w && `${w.from}..${w.to}${w.upcoming ? " ahead" : ""}`; };
  assert.equal(on("best movies this year", "2027-01-01T20:00:00Z"), "2026-10-03..2027-01-01");
  assert.equal(on("best movies this year", "2027-06-01T20:00:00Z"), "2027-01-01..2027-06-01");
  assert.equal(on("2027 movies", "2027-01-01T20:00:00Z"), "2027-01-01..2027-12-31 ahead");
  assert.equal(on("2027 movies", "2027-06-01T20:00:00Z"), "2027-01-01..2027-06-01");
});

test("what is still coming out is looked for ahead, not behind", () => {
  const ahead = (q) => { const w = a(q).window; return w?.upcoming ? `${w.from}..${w.to}` : null; };
  assert.equal(ahead("movies coming out next year"), "2027-01-01..2027-12-31");
  assert.equal(ahead("movies coming out in 2027"), "2027-01-01..2027-12-31");
  assert.equal(ahead("what movies are coming out next month"), "2026-12-30..2027-03-01");
  assert.equal(ahead("horror movies coming out soon"), "2026-12-30..2028-06-29");
  for (const q of ["movies about coming out", "movies that came out last year", "gay movies coming out stories", "movies coming out of korea", "movies coming out since 2020"]) assert.equal(ahead(q), null, q);
});

test("'not too scary' softens a genre, 'not scary' leaves it out", () => {
  assert.deepEqual([a("not too scary horror movies").excludeGenres, a("not too scary horror movies").genres, a("not too scary horror movies").only], [[], ["horror"], "movie"]);
  assert.deepEqual(a("halloween movies, not scary").excludeGenres, ["horror"]);
});
