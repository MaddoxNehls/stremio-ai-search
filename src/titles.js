import { isSameTitle, releaseDate } from "./tmdb.js";
import { sameKey, titleKey } from "./query.js";

/**
 * Recognizes searches that are simply the name of something, so they can be
 * answered from TMDB alone: no model, no cost, and well under a second.
 */
const votes = (item) => item.vote_count || 0;
const byVotes = (a, b) => votes(b) - votes(a);
const shown = (item) => releaseDate(item) && item.poster_path;
const namesOf = (item) => [item.title, item.name, item.original_title, item.original_name].filter(Boolean).map(titleKey);

/**
 * How well known a title must be before its name alone settles what was meant.
 * One word, or words that also describe a kind of film ("Heist", "Scary Movie"),
 * need far more evidence than "Wonder Woman". Series collect fewer votes.
 */
function isUnmistakable(item, { type, words, generic }) {
  const vague = words < 2 || generic;
  if (type === "movie") return votes(item) >= (vague ? 3000 : 300) || (!vague && (item.popularity || 0) >= 40);
  return votes(item) >= (vague ? 700 : 100) || (!vague && (item.popularity || 0) >= 40);
}

/**
 * Returns null when the model is needed, or one of
 *   { kind: "title", items, named }   the title or its series, and others that contain the name
 *   { kind: "elsewhere" }      it names a film and this is the series row, or the reverse
 *   { kind: "typing", items }  a word is unfinished, but the titles it leads to are clear
 */
export function readTitle({ analysis, type, hits, otherHits }) {
  const { key } = analysis;
  const other = type === "movie" ? "series" : "movie";
  const words = key.split(" ").length;
  const generic = !analysis.theme.length;
  const exact = (list) => list.filter((item) => shown(item) && isSameTitle(item, key)).sort(byVotes);
  const here = exact(hits);
  const there = exact(otherHits);
  // "harry potter" is no film's exact title, but the films it starts are plain.
  const family = (list, min) => {
    const members = words < 2 ? [] : list.filter((item) => shown(item) && votes(item) >= min && namesOf(item).some((n) => n.startsWith(`${key} `)));
    return members.length >= 3 ? members.sort((a, b) => releaseDate(a).localeCompare(releaseDate(b))) : [];
  };
  const series = here.length ? [] : family(hits, type === "movie" ? 1000 : 300);
  if (series.length) return { kind: "title", items: series };
  if (!there.length && !here.length && family(otherHits, type === "movie" ? 300 : 1000).length) return { kind: "elsewhere" };

  const known = here[0] && isUnmistakable(here[0], { type, words, generic });
  const knownThere = there[0] && isUnmistakable(there[0], { type: other, words, generic });
  if (known || knownThere) {
    const items = here.filter((item, i) => votes(item) >= (i === 0 ? 20 : 200)).slice(0, 3);
    if (!items.length) return { kind: "elsewhere" };
    // "batman" should also bring Batman Begins, which is in another collection.
    const named = hits.filter((item) => shown(item) && votes(item) >= 300 && namesOf(item).some((n) => ` ${n} `.includes(` ${key} `)));
    return { kind: "title", items, named: named.sort(byVotes) };
  }

  if (!endsMidWord(key, [...hits, ...otherHits])) return null;
  const leadsTo = (list, min) => list.filter((item) => shown(item) && votes(item) >= min && namesOf(item).some((n) => n.startsWith(key)));
  const items = leadsTo(hits, type === "movie" ? 300 : 100).sort(byVotes);
  if (items.length) return { kind: "typing", items };
  return leadsTo(otherHits, type === "movie" ? 100 : 300).length ? { kind: "elsewhere" } : null;
}

/** True for "wonder wom": some titles continue the last word and none contain it whole. */
export function endsMidWord(key, hits) {
  const last = key.split(" ").pop();
  let continued = false;
  for (const name of hits.flatMap(namesOf)) {
    for (const word of name.split(" ")) {
      if (word === last) return false;
      if (word.startsWith(last)) continued = true;
    }
  }
  return continued;
}

/** Two spellings of one search in progress: letters added or removed at the end. */
export const isSameTyping = (a, b) => !sameKey(a, b) && (a.startsWith(b) || b.startsWith(a));
