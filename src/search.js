import { createHash } from "node:crypto";
import { LruCache } from "./cache.js";
import { LlmError, streamLines } from "./llm.js";
import { openMemory } from "./memory.js";
import { VERSION } from "./manifest.js";
import { posterFor, tmdbImage } from "./posters.js";
import { buildMessages, createParser, genreNames } from "./prompt.js";
import { analyzeQuery, GENRES, isoDate, titleKey } from "./query.js";
import { endsMidWord, readTitle } from "./titles.js";
import { follow } from "./typing.js";
import { createTmdb, displayTitle, isSameTitle, pickMatch, releaseDate, TmdbError } from "./tmdb.js";

const FINISH_MS = 2000; // kept back from the time limit for the last lookups
const POOL_WAIT_MS = 3000;
const STRAGGLER_MS = 1500; // how long a well-filled row waits for its last lookups
const FULL_ENOUGH = 30;
const MORE_RESULTS = 24; // one more row's worth, small enough for one request
const TITLE_RESULTS = 24; // a title search wants the title, its series and a few like it
const MAX_CANDIDATES = 80;
const HEDGE_MS = 3000; // silence from the model before the backup also starts
const LANE_MIN_RESULTS = 30; // smaller requests are quick enough in one piece
const TV_NOISE = [10763, 10766, 10767]; // news, soaps, talk shows
const ACCOUNT_ERRORS = new Set([400, 401, 402, 403, 404, 422]);

const results = new LruCache({ max: 200, ttlMs: 6 * 3_600_000 });
const running = new Map();

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)).unref());

/** Whatever has resolved by the deadline, in order; the rest is left out. */
async function settledBy(promises, deadline) {
  const values = new Array(promises.length).fill(null);
  const all = Promise.all(promises.map((p, i) => p.then((v) => (values[i] = v), () => {})));
  let timer;
  const complete = await Promise.race([
    all.then(() => true),
    new Promise((resolve) => (timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())))),
  ]);
  clearTimeout(timer);
  return { values: values.filter(Boolean), complete };
}

/** TMDB Discover filters equivalent to the enforceable parts of the query. */
function discoverFilters(analysis, type) {
  const side = type === "movie" ? "movie" : "tv";
  const { window, genres, excludeGenres, language, length } = analysis;
  const include = genres.map((g) => GENRES[g][side]);
  const exclude = excludeGenres.flatMap((g) => GENRES[g][side]);
  if (type === "series" && !genres.includes("reality")) exclude.push(...TV_NOISE);
  const params = {};
  if (window) {
    const field = type === "movie" ? "primary_release_date" : window.seasons ? "air_date" : "first_air_date";
    params[`${field}.gte`] = window.from;
    params[`${field}.lte`] = window.to;
  }
  if (include.flat().length) params.with_genres = [...new Set(include.flat())].join(",");
  if (exclude.length) params.without_genres = exclude.join(",");
  if (length?.min) params["with_runtime.gte"] = length.min;
  if (length?.max) params["with_runtime.lte"] = length.max;
  if (language) params.with_original_language = language;
  // False when TMDB cannot express one of the genres, so its list is only a hint.
  return { params, exact: include.every((ids) => ids.length) };
}

/**
 * Real titles that satisfy the query's hard filters. `candidates` ground the
 * model; `fill` is the subset that answers the whole query without it.
 */
async function buildPool(tmdb, analysis, type) {
  const { params, exact } = discoverFilters(analysis, type);
  const { window, theme } = analysis;
  const fresh = window?.fresh;
  const today = isoDate(new Date());
  const popular = { ...params, sort_by: "popularity.desc", "vote_count.gte": window?.upcoming ? 0 : fresh ? 5 : 100 };
  const rated = { ...params, sort_by: "vote_average.desc", "vote_count.gte": fresh ? 100 : 500 };
  const page = (base, n) => tmdb.discover(type, { ...base, page: n }).catch(() => []);

  const keywordIds = theme.length && theme.length <= 3 && !analysis.like ? await tmdb.keywords(theme).catch(() => []) : [];
  const themed = keywordIds.length ? { ...popular, with_keywords: keywordIds.join("|"), "vote_count.gte": fresh ? 0 : 50 } : null;
  const [themedPages, generalPages] = await Promise.all([
    Promise.all(themed ? [page(themed, 1), page(themed, 2)] : []),
    Promise.all([page(popular, 1), window?.upcoming ? [] : page(rated, 1), page(popular, 2), page(popular, 3)]),
  ]);

  const usable = (item) =>
    item.poster_path && releaseDate(item) && (window?.upcoming || releaseDate(item) <= today);
  const unique = (items) => [...new Map(items.filter(usable).map((i) => [i.id, i])).values()];
  const themedItems = unique(themedPages.flat());
  return {
    candidates: unique([...themedItems, ...generalPages.flat()]).slice(0, MAX_CANDIDATES),
    fill: !exact ? [] : theme.length ? themedItems : unique(generalPages.flat()),
  };
}

function yearsOf(details, type) {
  const first = releaseDate(details).slice(0, 4);
  if (type === "movie" || !first) return first;
  const ended = /ended|canceled/i.test(details.status || "");
  const last = (details.last_air_date || "").slice(0, 4);
  if (!ended) return `${first}-`;
  return last && last !== first ? `${first}-${last}` : first;
}

async function toMeta(details, type, config, memory) {
  const imdbId = details.imdb_id || details.external_ids?.imdb_id;
  if (!/^tt\d+$/.test(imdbId || "") || !details.poster_path) return null;
  return {
    id: imdbId,
    type,
    name: displayTitle(details),
    poster: await posterFor(config.posters, imdbId, details.poster_path, memory),
    posterShape: "poster",
    background: tmdbImage(details.backdrop_path, "original"),
    description: details.overview || undefined,
    releaseInfo: yearsOf(details, type) || undefined,
    genres: genreNames(details),
  };
}

/** `seen` is what is on screen already, as { id, name, year }, when someone asks for more. */
async function search({ config, type, query, daily, now, memory, typing, seen }) {
  const started = Date.now();
  const deadline = started + config.timeout * 1000;
  const today = isoDate(now);
  const analysis = analyzeQuery(query, now);
  const want = seen ? MORE_RESULTS : config.results;
  const seenIds = new Set(seen?.map((s) => s.id));
  const seenTitles = new Set(seen?.map((s) => `${titleKey(s.name)}|${s.year}`));
  const isSeen = (item) => !!seen && seenTitles.has(`${titleKey(displayTitle(item))}|${releaseDate(item).slice(0, 4)}`);
  const stats = { model: null, firstTokenMs: null, suggested: 0, unverified: 0, filtered: 0 };
  const done = (metas, status, message) => ({
    metas: metas.slice(0, want),
    status,
    message,
    fresh: !!analysis.window?.fresh,
    stats: { ...stats, ms: Date.now() - started, results: Math.min(metas.length, want) },
  });
  if (analysis.key.length < 2 && analysis.text.length < 2) return done([], "empty");

  const stopLookups = new AbortController();
  const stopModel = new AbortController();
  const hardTimer = setTimeout(() => stopLookups.abort(), deadline - started);
  const modelTimer = setTimeout(() => stopModel.abort(), Math.max(1000, deadline - started - FINISH_MS));
  const dropped = () => typing?.signal.aborted;
  typing?.signal.addEventListener("abort", () => (stopModel.abort(), stopLookups.abort()));
  const tmdb = createTmdb({ ...config.tmdb, adult: config.adult, signal: stopLookups.signal, memory });

  let badTmdbKey = false;
  let lost = 0; // lookups TMDB gave no answer to, which says nothing about the titles
  const watch = (error) => {
    if (!(error instanceof TmdbError)) return;
    if (error.status === 401) {
      badTmdbKey = true;
      stopModel.abort();
    } else if (error.status !== 404) lost++;
  };
  // Finding nothing is only worth remembering when everything was really looked up.
  const nothing = () => done([], lost ? "partial" : "empty");

  try {
    // --- What the title index already knows -------------------------------
    const titleHits = tmdb.search(type, analysis.text.slice(0, 120)).catch((error) => (watch(error), []));
    const themeless = !analysis.theme.length && (analysis.genres.length || analysis.window || analysis.language || analysis.length);
    const exactHits = titleHits.then((hits) =>
      hits
        .filter((h) => isSameTitle(h, analysis.key) && releaseDate(h) && h.poster_path)
        .sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0))
        .filter((h, i) => (i === 0 ? (h.vote_count || 0) >= (themeless ? 1000 : 20) : (h.vote_count || 0) >= 200))
        .slice(0, 3)
    );

    // "space shows" belongs to the series row only, but "Scary Movie" is a title.
    if (analysis.only && analysis.only !== type && !((await exactHits)[0]?.vote_count >= 100)) {
      return badTmdbKey ? done([], "error", "TMDB rejected the API key. Update it on the configure page.") : nothing();
    }

    let poolPromise = null;
    const pool = () => (poolPromise ||= buildPool(tmdb, analysis, type).catch(() => ({ candidates: [], fill: [] })));

    // --- Is it simply a title? ----------------------------------------------
    // Home rows are descriptions, and "like X" or an exact running time never is one.
    let title = null;
    if (!daily && !seen && !analysis.like && !analysis.length) {
      const other = type === "movie" ? "series" : "movie";
      const [hits, otherHits] = await Promise.all([titleHits, tmdb.search(other, analysis.text.slice(0, 120)).catch((error) => (watch(error), []))]);
      if (badTmdbKey) return done([], "error", "TMDB rejected the API key. Update it on the configure page.");
      // Without TMDB no title can be checked, so the model would be paid for nothing.
      if (lost > 1) return done([], "error", "The film database is not answering. Try again in a moment.");
      title = readTitle({ analysis, type, hits, otherHits });
      // One or two letters are not yet a search.
      if (!title && analysis.key.length < 3) return nothing();
      if (title?.kind === "elsewhere") return nothing();
      if (!title && typing) {
        if (analysis.window?.fresh) pool();
        await typing.pause(endsMidWord(analysis.key, [...hits, ...otherHits]));
        if (dropped()) return done([], "dropped");
      }
    }
    if (title) {
      const lookUp = async (items) => {
        const usable = items.filter((i) => releaseDate(i) && releaseDate(i) <= today && i.poster_path && (config.adult || !i.adult));
        return await settledBy(
          usable.map((i) => tmdb.details(type, i.id).then((details) => toMeta(details, type, config, memory)).catch((error) => (watch(error), null))),
          Math.min(deadline, Date.now() + 2500)
        );
      };
      const first = title.items[0];
      let related = [];
      if (title.kind === "title") {
        const [details, similar] = await Promise.all([
          tmdb.details(type, first.id).catch((error) => (watch(error), {})),
          tmdb.recommendations(type, first.id).catch((error) => (watch(error), [])),
        ]);
        const parts = details.belongs_to_collection ? await tmdb.collection(details.belongs_to_collection.id).catch((error) => (watch(error), [])) : [];
        parts.sort((a, b) => releaseDate(a).localeCompare(releaseDate(b)));
        related = [...parts, ...(title.named || []), ...similar.filter((i) => (i.vote_count || 0) >= 50)];
      }
      const items = [...new Map([...title.items, ...related].map((i) => [i.id, i])).values()];
      const { values: metas, complete } = await lookUp(items.slice(0, Math.min(want, TITLE_RESULTS)));
      stats.requests = 0;
      const unique = [...new Map(metas.map((m) => [m.id, m])).values()];
      if (unique.length) return done(unique, complete && !lost && !stopLookups.signal.aborted ? "ok" : "partial");
    }

    // Ground the model only where its training data may be out of date.
    let candidates = [];
    if (analysis.window?.fresh) {
      candidates = (await Promise.race([pool(), delay(POOL_WAIT_MS)]))?.candidates || [];
    }

    // --- Verification ------------------------------------------------------
    let header = {};
    let credits = null;
    let collection = Promise.resolve([]);
    const excludedIds = new Set(analysis.excludeGenres.flatMap((g) => GENRES[g][type === "movie" ? "movie" : "tv"]));

    const windowFor = () => {
      if (analysis.window) return analysis.window;
      const from = Number(header.from) || 0;
      const to = Number(header.to) || 0;
      const valid = (y) => y >= 1880 && y <= now.getUTCFullYear() + 2;
      if (!valid(from) && !valid(to)) return null;
      return { from: valid(from) ? `${from}-01-01` : "1880-01-01", to: valid(to) ? `${to}-12-31` : "2999-12-31" };
    };

    const lengthFor = () => {
      if (analysis.length) return analysis.length;
      const min = Number(header.min_minutes) || 0;
      const max = Number(header.max_minutes) || 0;
      return min > 0 || max >= 15 ? { min, max } : null;
    };

    function fitsLength(details) {
      const length = lengthFor();
      if (!length) return true;
      // An unknown length is common for series and unreleased films, but suspicious for a released one.
      if (!details.runtime) return type === "series" || releaseDate(details) > today;
      return details.runtime >= (length.min || 0) && (!length.max || details.runtime <= length.max);
    }

    function allowed(item, details) {
      const date = releaseDate(item);
      const window = windowFor();
      if (isSeen(item)) return false;
      if (!date || (item.adult && !config.adult)) return false;
      if (!window?.upcoming && date > today) return false;
      if (window?.seasons) {
        if (details && !(details.last_air_date >= window.from)) return false;
      } else if (window && (date < window.from || date > window.to)) return false;
      if (details && !fitsLength(details)) return false;
      const ids = item.genre_ids || item.genres?.map((g) => g.id) || [];
      if (ids.some((id) => excludedIds.has(id))) return false;
      const named = ["title", "franchise", "person"].includes(header.kind);
      if (analysis.language && !named && item.original_language !== analysis.language) return false;
      // "the matrix but funny" is no title, but the model read which one is meant.
      return ![analysis.like, header.like].some((like) => typeof like === "string" && titleKey(like) && isSameTitle(item, titleKey(like)));
    }

    const resolved = new Map();
    /** Turns a TMDB result into { item, details, meta }, or null when it fails a check. */
    function resolve(item, { pinned = false } = {}) {
      if (!pinned && !allowed(item)) {
        stats.filtered++;
        return Promise.resolve(null);
      }
      if (!resolved.has(item.id)) {
        resolved.set(
          item.id,
          tmdb.details(type, item.id).then(async (details) => ({ item, details, meta: await toMeta(details, type, config, memory) }))
        );
      }
      return resolved.get(item.id).then((entry) => {
        if (!entry.meta || (!pinned && !allowed(entry.item, entry.details))) return null;
        return entry;
      });
    }

    // --- Model stream -------------------------------------------------------
    const lanes = config.ai.fast && want >= LANE_MIN_RESULTS && !candidates.length ? ["best", "deeper"] : [undefined];
    const laneSlots = lanes.map(() => []);
    const accepted = new Set();
    const addSlot = (slots, promise) => {
      stats.suggested++;
      if (slots.length >= 150) return;
      slots.push(
        promise.then((entry) => {
          if (entry) accepted.add(entry.meta.id);
          if (accepted.size >= want) stopModel.abort();
          return entry;
        }).catch((error) => (watch(error), null))
      );
    };

    let headerLane = Infinity;
    const parserFor = (lane) => createParser({
      onHeader(value) {
        // Both requests describe the search; the first one's reading decides.
        if (lane >= headerLane || !Object.keys(value).length) return;
        headerLane = lane;
        const before = JSON.stringify([header.kind, header.people, header.role, header.name]);
        header = value;
        if (JSON.stringify([header.kind, header.people, header.role, header.name]) === before) return;
        credits = null;
        collection = Promise.resolve([]);
        if (header.kind === "person") {
          const people = (Array.isArray(header.people) ? header.people : [header.name]).filter((p) => typeof p === "string" && p).slice(0, 3);
          credits = Promise.all(people.map((name) => tmdb.credits(type, name, header.role)))
            .then((lists) => {
              const known = lists.filter(Boolean);
              if (!known.length || known.length < people.length) return null;
              return known[0].filter((c) => known.every((list) => list.some((other) => other.id === c.id)));
            })
            .catch(() => null);
        } else if (header.kind === "franchise" && type === "movie" && typeof header.name === "string") {
          collection = tmdb.findCollection(header.name).catch(() => []);
        }
      },
      onTitle(title, year) {
        addSlot(
          laneSlots[lane],
          (async () => {
            const filmography = credits && (await credits);
            const item = filmography?.length ? pickMatch(filmography, title, year) : await tmdb.find(type, title, year);
            if (!item) {
              stats.unverified++;
              return null;
            }
            return resolve(item);
          })()
        );
      },
      onCandidate(index) {
        if (candidates[index]) addSlot(laneSlots[lane], resolve(candidates[index]));
      },
    });

    const perLane = Math.ceil((want * 1.15) / lanes.length) + (lanes.length > 1 ? 4 : 0);
    const runLane = async (lane) => {
      const parser = parserFor(lane);
      try {
        return await streamLines({
          ai: config.ai,
          messages: buildMessages({
            analysis, type, count: perLane, today, candidates, taste: config.taste, daily, lane: lanes[lane], shown: seen,
          }),
          signal: stopModel.signal,
          // A model that was told to think is expected to be silent for a while.
          patienceMs: ["auto", "none"].includes(config.ai.reasoning) ? HEDGE_MS : config.timeout * 400,
          onLine: (line) => parser.line(line),
        });
      } finally {
        parser.end();
      }
    };
    const outcomes = await Promise.allSettled(lanes.map((_, lane) => runLane(lane)));
    Object.assign(stats, outcomes.find((o) => o.value)?.value, { requests: lanes.length });
    const failed = outcomes.find((o) => o.reason)?.reason;
    let modelError = null;
    let cutShort = false;
    if (failed && stopModel.signal.aborted) cutShort = accepted.size < want;
    // One request out of two is a smaller answer, not a failed one.
    else if (failed && outcomes.some((o) => o.value)) cutShort = true;
    else if (failed) modelError = failed instanceof LlmError ? failed : new LlmError("The AI provider did not answer in time.");
    const slots = laneSlots.flat();
    if (badTmdbKey) return done([], "error", "TMDB rejected the API key. Update it on the configure page.");
    if (cutShort && !slots.length) modelError = new LlmError("The AI provider did not answer in time.");

    // --- Assemble -------------------------------------------------------------
    stats.modelMs = Date.now() - started;
    if (dropped()) return done([], "dropped");
    const patience = accepted.size >= Math.min(FULL_ENOUGH, want) ? Date.now() + STRAGGLER_MS : deadline;
    const { values, complete } = await settledBy(slots, Math.min(deadline, patience));
    // Checked again because a line may have arrived before the description of the search.
    const ranked = values.filter((entry) => allowed(entry.item, entry.details));
    const list = new Map();
    const listedIds = new Set();
    const add = (entries) => {
      for (const { item, meta } of entries) {
        listedIds.add(item.id);
        if (seenIds.has(meta.id)) continue;
        if (!list.has(meta.id)) list.set(meta.id, meta);
      }
    };
    const resolveAll = async (items, options) => (await settledBy(items.map((i) => resolve(i, options)), deadline)).values;

    const kind = header.kind;
    let pins = [];
    if (kind === "title" || kind === "franchise" || !kind) {
      const minVotes = kind ? 0 : 300;
      pins = await resolveAll((await exactHits).filter((h) => (h.vote_count || 0) >= minVotes && releaseDate(h) <= today), { pinned: true });
      if (kind === "title" && !pins.length && ranked[0]) pins = [ranked[0]];
    }
    // A franchise search reads in release order, so the exact match is not moved ahead of it.
    let series = await Promise.race([collection, delay(deadline - Date.now()).then(() => [])]);
    if (type === "movie" && kind === "title" && pins[0]?.details.belongs_to_collection) {
      series = await tmdb.collection(pins[0].details.belongs_to_collection.id).catch(() => []);
    }
    const inOrder = series.slice().sort((a, b) => releaseDate(a).localeCompare(releaseDate(b)));
    if (kind !== "franchise" || !inOrder.length) add(pins);
    add(await resolveAll(inOrder));
    add(pins);
    add(ranked);

    // --- Top up with titles that are known to fit ------------------------------
    const topUp = async (items) => {
      // Some titles have no IMDb id or poster, so ask for a few extra.
      const missing = want - list.size;
      const unused = items.filter((item) => !listedIds.has(item.id) && !isSeen(item));
      if (missing > 0 && unused.length) add(await resolveAll(unused.slice(0, missing + 10)));
    };
    if (kind === "person" && !header.narrowed && !analysis.genres.length) {
      const filmography = (credits && (await Promise.race([credits, delay(deadline - Date.now())]))) || [];
      await topUp(filmography.filter((c) => (c.vote_count || 0) >= 10));
    } else if (!kind || kind === "discover") {
      const answersQuery = !analysis.like && (analysis.window || analysis.genres.length || analysis.language || analysis.length);
      if (answersQuery) await topUp((await pool()).fill);
      if (modelError && !list.size) {
        if (analysis.like) {
          const seed = pickMatch(await tmdb.search(type, analysis.like).catch(() => []), analysis.like);
          if (seed) await topUp(await tmdb.recommendations(type, seed.id).catch(() => []));
        } else {
          await topUp((await titleHits).filter((h) => (h.vote_count || 0) >= 20));
        }
      }
    }

    const metas = [...list.values()];
    if (badTmdbKey) return done([], "error", "TMDB rejected the API key. Update it on the configure page.");
    if (modelError) {
      const needsAction = ACCOUNT_ERRORS.has(modelError.status);
      return done(metas, metas.length && !needsAction ? "degraded" : "error", modelError.message);
    }
    const finished = complete && !cutShort && !stopLookups.signal.aborted;
    if (!metas.length && (lost || !finished)) return done([], "error", "That search did not finish. Try it again in a moment.");
    if (!metas.length) return done([], "empty");
    return done(metas, finished && lost <= slots.length / 10 ? "ok" : "partial");
  } finally {
    clearTimeout(hardTimer);
    clearTimeout(modelTimer);
    stopModel.abort();
    stopLookups.abort();
  }
}

const DAY = 86_400;

/**
 * Cached, de-duplicated entry point used by the catalog route. The CDN already
 * keeps answers per address; this also covers other spellings of the same
 * search, other regions and new deployments.
 */
export async function runSearch({ config, type, query: raw, daily = false, now = new Date() }) {
  // While someone dictates, Apple TV puts an invisible placeholder in the text.
  const query = raw.replace(/[\uFFFC\uFFFD\u200B-\u200D\uFEFF]/g, " ").replace(/\s+/g, " ").trim();
  const wording = query.toLowerCase().replace(/\s+/g, " ").replace(/[\s.!?,]+$/, "").trim();
  const fresh = !!analyzeQuery(query, now).window?.fresh;
  const id = `results:${createHash("sha256")
    .update(JSON.stringify([VERSION, config, type, wording, daily, daily || fresh ? isoDate(now) : ""]))
    .digest("base64url")}`;
  if (running.has(id)) return running.get(id);
  const memory = openMemory();
  const install = createHash("sha256").update(JSON.stringify(config)).digest("base64url").slice(0, 22);
  // Before anything is answered from memory, so that a repeated search also ends the unfinished ones.
  const typing = daily ? null : follow({ id: `${install}:${type}`, wording, memory });
  const hit = results.get(id);
  if (hit) return hit;
  const work = async () => {
    const kept = await memory.get(id);
    if (kept) {
      results.set(id, kept);
      return kept;
    }
    const result = await search({ config, type, query, daily, now, memory, typing });
    if (result.status === "ok" && !typing?.signal.aborted) {
      results.set(id, result);
      memory.set(id, result, daily ? DAY / 2 : fresh ? DAY / 4 : 3 * DAY);
    }
    return result;
  };
  let onDrop;
  const droppedEarly = new Promise((resolve) => {
    onDrop = () => {
      // The same text may be searched again later, and must not join this one.
      if (running.get(id) === promise) running.delete(id);
      resolve({ metas: [], status: "dropped", stats: {} });
    };
    typing?.signal.addEventListener("abort", onDrop);
  });
  const promise = Promise.race([work(), droppedEarly]).finally(() => {
    typing?.signal.removeEventListener("abort", onDrop);
    if (running.get(id) === promise) running.delete(id);
  });
  running.set(id, promise);
  return promise;
}

/** The next titles for a search whose first ones are on screen. Asked for by hand, so it never slows a search down. */
export const runMore = ({ config, type, query, seen, now = new Date() }) =>
  search({ config, type, query: query.replace(/\s+/g, " ").trim(), seen, daily: false, now, memory: openMemory(), typing: null });

export function clearResultCache() {
  results.clear();
}
