// An in-memory TMDB, RPDB and AI provider behind globalThis.fetch.
import { clearResultCache } from "../src/search.js";
import { clearTmdbCache } from "../src/tmdb.js";

process.env.ENCRYPTION_KEY = "test-key-test-key-test-key-test-key";

export const CONFIG = {
  ai: { provider: "custom", baseUrl: "https://ai.test/v1", key: "k", model: "test-model", reasoning: "auto", maxTokens: 8000, fast: false },
  tmdb: { key: "tmdb-key", language: "en-US" },
  posters: { source: "tmdb" },
  results: 50,
  timeout: 8,
  adult: false,
  home: [],
};

let nextId = 1;
export function film(title, date, extra = {}) {
  const id = nextId++;
  return {
    id, title, original_title: title, release_date: date, poster_path: `/${id}.jpg`, backdrop_path: `/b${id}.jpg`,
    overview: `About ${title}`, genre_ids: [18], original_language: "en", vote_count: 500, vote_average: 7, popularity: 10, adult: false,
    ...extra,
  };
}

const sse = (text) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;

/**
 * world: { films, people: {name: {cast, crew}}, collections: {name: [films]}, keywords: {name: id}, ai, tmdbStatus, rpdb }
 * ai: string reply, or (body, signal) => Response | string
 */
export function install(world) {
  clearResultCache();
  clearTmdbCache();
  const calls = { ai: [], tmdb: [], rpdb: [] };
  const all = () => [...world.films, ...Object.values(world.collections || {}).flat()];
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

  globalThis.fetch = async (input, init = {}) => {
    init.signal?.throwIfAborted();
    const url = new URL(String(input));
    if (url.hostname === "ai.test") {
      const body = JSON.parse(init.body);
      calls.ai.push(body);
      const out = typeof world.ai === "function" ? await world.ai(body, init.signal) : world.ai;
      if (out instanceof Response) return out;
      const chunks = out.match(/[\s\S]{1,7}/g) || [];
      return new Response(chunks.map(sse).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    }
    if (url.hostname === "api.ratingposterdb.com") {
      calls.rpdb.push(url.pathname);
      return new Response("", { status: world.rpdb?.(url.pathname) ?? 200 });
    }
    if (url.hostname !== "api.themoviedb.org") throw new Error(`Unexpected request to ${url.hostname}`);

    calls.tmdb.push(url.pathname + url.search);
    if (world.tmdbStatus) return reply({}, world.tmdbStatus);
    const path = url.pathname.slice(2);
    const q = url.searchParams;
    if (path === "/search/movie") {
      const words = q.get("query").toLowerCase();
      // Like TMDB, returns loose matches rather than nothing.
      const hits = all().filter((f) => f.title.toLowerCase().split(/\W+/).some((w) => w.length > 2 && words.includes(w)) || f.title.toLowerCase() === words);
      const year = q.get("year");
      return reply({ results: hits.filter((f) => !year || f.release_date.startsWith(year)) });
    }
    if (path === "/search/tv") return reply({ results: (world.shows || []).filter((s) => s.name.toLowerCase().split(/\W+/).some((w) => w.length > 2 && q.get("query").toLowerCase().includes(w))) });
    if (/^\/movie\/\d+\/recommendations$/.test(path)) return reply({ results: world.similar || [] });
    if (path === "/search/person") {
      const name = Object.keys(world.people || {}).find((n) => n.toLowerCase() === q.get("query").toLowerCase());
      return reply({ results: name ? [{ id: Object.keys(world.people).indexOf(name) + 1, name, popularity: 5, known_for_department: "Acting" }] : [] });
    }
    if (/^\/person\/\d+\/movie_credits$/.test(path)) return reply(Object.values(world.people)[Number(path.split("/")[2]) - 1]);
    if (path === "/search/collection") return reply({ results: Object.keys(world.collections || {}).map((name, i) => ({ id: i + 1, name })) });
    if (path.startsWith("/collection/")) return reply({ parts: Object.values(world.collections)[Number(path.split("/")[2]) - 1] });
    if (path === "/search/keyword") return reply({ results: Object.entries(world.keywords || {}).map(([name, id]) => ({ id, name })) });
    if (path === "/discover/movie") {
      if (q.get("page") !== "1") return reply({ results: [] });
      const has = (f, key, ids) => !ids || ids.split(/[|,]/).some((id) => (f[key] || []).includes(Number(id)));
      return reply({
        results: world.films.filter((f) =>
          (!q.get("primary_release_date.gte") || f.release_date >= q.get("primary_release_date.gte")) &&
          (!q.get("primary_release_date.lte") || f.release_date <= q.get("primary_release_date.lte")) &&
          has(f, "genre_ids", q.get("with_genres")) && has(f, "keyword_ids", q.get("with_keywords"))
        ),
      });
    }
    const details = path.match(/^\/movie\/(\d+)$/);
    if (details) {
      const f = all().find((x) => x.id === Number(details[1]));
      return reply({ runtime: 100, ...f, genres: f.genre_ids.map((id) => ({ id, name: `G${id}` })), imdb_id: `tt${1000000 + f.id}` });
    }
    throw new Error(`Unhandled TMDB path ${path}`);
  };
  return calls;
}
