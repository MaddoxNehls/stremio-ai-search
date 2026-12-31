import { LruCache } from "./cache.js";

/**
 * Trailers and extras as plain video files in full HD, from the public library
 * Plex shows to everyone; it needs no account. YouTube's come from elsewhere
 * and stay the spare.
 */
const LIBRARY = "https://metadata.provider.plex.tv/library/metadata";
const HEADERS = { Accept: "application/json", "X-Plex-Product": "AI Search", "X-Plex-Version": "1.0", "X-Plex-Client-Identifier": "ai-search-add-on" };
const WAIT_MS = 4000;
const DAY = 86_400;
const PASS = "plex-pass";
const kept = new LruCache({ max: 400, ttlMs: 6 * 3_600_000 });

let pass;
async function passOf({ memory, get, fresh }) {
  if (!fresh) pass ??= await memory.get(PASS);
  if (pass && !fresh) return pass;
  const res = await get("https://plex.tv/api/v2/users/anonymous", { method: "POST", headers: HEADERS, signal: AbortSignal.timeout(WAIT_MS) });
  if (!res.ok) throw new Error(`Plex answered ${res.status}`);
  pass = (await res.json()).authToken;
  memory.set(PASS, pass, 7 * DAY);
  return pass;
}

async function ask(path, { memory, get }) {
  for (const fresh of [false, true]) {
    const token = await passOf({ memory, get, fresh });
    const res = await get(`${LIBRARY}${path}`, { headers: { ...HEADERS, "X-Plex-Token": token }, signal: AbortSignal.timeout(WAIT_MS) });
    if (res.ok) return (await res.json()).MediaContainer?.Metadata || [];
    await res.body?.cancel();
    if (res.status === 404) return [];
    if (res.status !== 401) throw new Error(`Plex answered ${res.status}`);
  }
  throw new Error("Plex turned us away");
}

/** Plex's words -> what the TV shows. */
const KINDS = { behindTheScenes: "making", featurette: "making", sceneOrSample: "scene", scene: "scene", deletedScene: "deleted", interview: "interview", blooper: "bloopers" };
const NOT_IT = /\b(tv spot|spot|teaser|clip|promo|opening look|first look|featurette|sneak peek|imax|re-?release|anniversary)\b/i;

const read = (one) => {
  const media = (one.Media || []).filter((m) => /^https:\/\//.test(m.url || "") && m.protocol !== "dash").sort((a, b) => (b.height * b.width || 0) - (a.height * a.width || 0))[0];
  return media && {
    title: one.title || "", url: media.url, image: /^https:\/\//.test(one.thumb || "") ? one.thumb : "", seconds: Math.round((one.duration || media.duration || 0) / 1000), width: media.width || 0, height: media.height || 0, subtype: one.subtype || "",
  };
};

/** Sharp first, then the ones without black bars in the file, then a whole trailer rather than a teaser. */
const rank = (t) => (t.width >= 1900 ? 100 : t.width >= 1200 ? 50 : 0) + (t.height && t.width / t.height > 1.85 ? 20 : 0) + (NOT_IT.test(t.title) ? -30 : 0) + (t.seconds >= 75 && t.seconds <= 200 ? 25 : 0);

export function sortExtras(list) {
  const all = list.map(read).filter(Boolean);
  const trailers = all.filter((e) => e.subtype === "trailer" && e.seconds >= 20 && e.width >= 1200).sort((a, b) => rank(b) - rank(a)).slice(0, 4);
  const seen = new Set();
  const extras = all.filter((e) => {
    const again = seen.has(e.title.toLowerCase());
    seen.add(e.title.toLowerCase());
    return KINDS[e.subtype] && e.title && !again && e.seconds >= 30 && e.width >= 1200;
  }).map((e) => ({ ...e, kind: KINDS[e.subtype] }));
  const slim = ({ title, url, image, seconds, width, height, kind }) => ({ title, url, image, seconds, width, height, ...(kind && { kind }) });
  return { trailers: trailers.map(slim), extras: extras.slice(0, 24).map(slim) };
}

/** `imdb` is "tt…". Nothing found is an answer; a bad moment is an error. */
export async function extrasOf({ imdb, type, memory, get = fetch }) {
  const key = `extras1:${imdb}`;
  const known = kept.get(key) || (await memory.get(key));
  if (known) return known;
  const [match] = await ask(`/matches?type=${type === "movie" ? 1 : 2}&guid=imdb://${imdb}`, { memory, get });
  const found = match?.ratingKey ? sortExtras(await ask(`/${encodeURIComponent(match.ratingKey)}/extras`, { memory, get })) : { trailers: [], extras: [] };
  kept.set(key, found);
  memory.set(key, found, found.trailers.length ? 7 * DAY : DAY);
  return found;
}
