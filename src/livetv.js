import { gunzipSync, gzipSync } from "node:zlib";
import { ALIASES, NETWORKS } from "./networks.js";
import { CABLE, LINEUP, OWN } from "./lineup.js";

/**
 * Live TV as one add-on: the free services' channels that are worth it, merged
 * so one that two of them carry has a spare, and the cable channels of the
 * USA TV Next add-on that play, each with what is on.
 */
const LISTS = "https://raw.githubusercontent.com/BuddyChewChew/app-m3u-generator/main/playlists";
const GUIDES = "https://raw.githubusercontent.com/matthuisman/i.mjh.nz/master";
const XUMO = "https://raw.githubusercontent.com/BuddyChewChew/xumo-playlist-generator/main/playlists";
const TUBI = "https://raw.githubusercontent.com/BuddyChewChew/Tubi/main";
export const SOURCES = [
  { name: "samsung", list: `${LISTS}/samsungtvplus_us.m3u`, guide: `${GUIDES}/SamsungTVPlus/us.xml.gz` },
  { name: "pluto", list: `${LISTS}/plutotv_us.m3u`, guide: `${GUIDES}/PlutoTV/us.xml.gz` },
  { name: "roku", list: `${LISTS}/roku_all.m3u`, guide: `${GUIDES}/Roku/all.xml.gz` },
  { name: "xumo", list: `${XUMO}/xumo_playlist.m3u`, guide: `${XUMO}/xumo_epg.xml.gz` },
  { name: "tubi", list: `${TUBI}/tubi_playlist.m3u`, guide: `${TUBI}/tubi_epg.xml` },
  // Last, as its logos are wide and the others' square.
  { name: "plex", list: `${LISTS}/plex_us.m3u`, guide: `${GUIDES}/Plex/us.xml.gz` },
];
const CABLE_LIST = "https://raw.githubusercontent.com/yowmamasita/usa-tv-next/main/catalog/tv/all.json";
const CABLE_GUIDE = "https://epgshare01.online/epgshare01/epg_ripper_US2.xml.gz";
const FETCH_MS = 20_000;
const HOUR = 3_600_000;
const BEFORE = 3 * HOUR;
const AHEAD = 60 * HOUR;
const MAX_TEXT = 240;
const PER_GROUP = 100;

export const keyOf = (name) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9+]/g, "");

const plain = (text) => text.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&(?:lt|gt|amp|quot|apos|#\d+|#x[\da-f]+);/gi, (e) => {
  const known = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&apos;": "'" }[e.toLowerCase()];
  if (known) return known;
  const code = /^&#x/i.test(e) ? parseInt(e.slice(3), 16) : parseInt(e.slice(2), 10);
  return code > 31 && code <= 0x10ffff ? String.fromCodePoint(code) : " ";
}).trim();

/**
 * A channel's square picture, made to be one: Samsung's from where it is, as
 * its shrinker is blocked on many home networks, and Pluto's instead of the
 * small lettering its list gives.
 */
const squared = (logo) => logo
  .replace(/^https:\/\/tvpdotcomdynamiclogopus\.samsungcloud\.tv\/resize\?url=(https:.+?)(?:&h=\d+)?$/, "$1")
  .replace(/^(https:\/\/images\.pluto\.tv\/channels\/[^/]+\/)colorLogoPNG[^/]*\.png$/, "$1thumbnail.jpg");

/** The entries of a playlist, with only what is needed here. */
export function readList(text) {
  const out = [];
  let info = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) {
      const at = (name) => new RegExp(`(?<![\\w-])${name}="([^"]*)"`).exec(line)?.[1] ?? "";
      const name = plain(line.slice(line.lastIndexOf('"') + 1).replace(/^[^,]*,/, ""));
      info = { id: at("tvg-id"), logo: squared(at("tvg-logo")), name };
    } else if (info && /^https?:\/\//.test(line)) {
      if (info.name) out.push({ ...info, url: line });
      info = null;
    }
  }
  return out;
}

const timeOf = (stamp) => {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?\s*([+-])?(\d\d)?(\d\d)?/.exec(stamp);
  if (!m) return NaN;
  const shift = m[7] ? (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9])) * 60_000 : 0;
  return Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6] || 0) - shift;
};

/** Text cut after a whole word. */
const shorten = (text) => text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT).replace(/[\s,;:.-]*\S*$/, "")}…`;

/** Programmes of the wanted channels between two times, by channel. */
export function readGuide(text, wanted, from, to) {
  const out = new Map();
  for (const m of text.matchAll(/<programme\s([^>]*)>([\s\S]*?)<\/programme>/g)) {
    const channel = plain(/channel="([^"]*)"/.exec(m[1])?.[1] ?? "");
    if (!wanted.has(channel)) continue;
    const start = timeOf(/start="([^"]*)"/.exec(m[1])?.[1] ?? "");
    const stop = timeOf(/stop="([^"]*)"/.exec(m[1])?.[1] ?? "");
    if (!(stop > from && start < to && stop > start)) continue;
    const part = (tag) => plain(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(m[2])?.[1] ?? "");
    const title = part("title");
    if (!title) continue;
    if (!out.has(channel)) out.set(channel, []);
    out.get(channel).push({ start, stop, title, part: part("sub-title"), about: shorten(part("desc")), icon: plain(/<icon[^>]*src="(https:[^"]{1,300})"/.exec(m[2])?.[1] ?? "") });
  }
  for (const list of out.values()) list.sort((a, b) => a.start - b.start);
  return out;
}

async function download(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_MS) });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).hostname}`);
  const body = Buffer.from(await res.arrayBuffer());
  return (body[0] === 0x1f && body[1] === 0x8b ? gunzipSync(body, { maxOutputLength: 200_000_000 }) : body).toString("utf8");
}

const NOTHING = /^(no (information|data|programme?s?)( available)?|to be announced|tba|off air|unavailable)$/i;
const picked = (text) => text.split(";").map((entry) => entry.split("|").map((name) => name.trim()).filter(Boolean)).filter((names) => names.length);

/** Streams the cable list marks this way may be another region's, in another language. */
const sure = (stream) => !/unverified/i.test(stream?.description || "");
const cableOf = (group) => (CABLE[group] || "").split(";").map((entry) => entry.split("=").map((part) => part.trim())).filter(([name, id]) => name && id);
const tidy = (name) => name.replace(/\s+/g, " ").trim();
const onNow = (programmes, now) => programmes.some((p) => p.start <= now && p.stop > now && !NOTHING.test(p.title));

/** For a channel no guide covers: it is on, and that is all that is known. */
const hourly = (title, now) => Array.from({ length: Math.ceil((BEFORE + AHEAD) / (6 * HOUR)) }, (_, i) => {
  const start = Math.floor((now - BEFORE) / (6 * HOUR)) * 6 * HOUR + i * 6 * HOUR;
  return { start, stop: start + 6 * HOUR, title, part: "", about: "", icon: "" };
});

/** Channels in order, each with its number, group, addresses and programmes. Nothing on now is nothing to show. */
export function choose({ sources, cable = { channels: [], guide: new Map() }, now }) {
  const byKey = new Map();
  for (const { entries, guide } of sources) {
    for (const e of entries) {
      const key = keyOf(e.name);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push({ ...e, programmes: guide.get(e.id) || [] });
    }
  }
  const cabled = new Map(cable.channels.map((c) => [keyOf(c.name), c]));
  const channels = [];
  const taken = new Set();
  LINEUP.forEach(([group, list], g) => {
    let number = PER_GROUP * (g + 1);
    const free = (names) => {
      const found = names.flatMap((name) => byKey.get(keyOf(name)) || []).filter((e) => !taken.has(e.url));
      const on = found.filter((e) => onNow(e.programmes, now));
      if (!on.length) return;
      found.forEach((e) => taken.add(e.url));
      channels.push({
        id: `${FREE}${keyOf(names[0])}`, name: names[0], group, number: ++number,
        logo: found.find((e) => /^https:/.test(e.logo))?.logo || "",
        urls: [...on, ...found.filter((e) => !on.includes(e))].map((e) => e.url).slice(0, 6),
        programmes: on[0].programmes,
      });
    };
    for (const [name, guideId] of cableOf(group)) {
      const c = cabled.get(keyOf(name));
      const programmes = cable.guide.get(guideId) || [];
      if (!c?.streams?.some(sure) || !onNow(programmes, now)) continue;
      channels.push({ id: c.id, name: tidy(c.name), group, number: ++number, logo: c.logo || c.poster || "", programmes });
    }
    for (const own of OWN.filter((o) => o.group === group)) {
      const programmes = own.guide ? cable.guide.get(own.guide) || [] : hourly(own.plain, now);
      if (!onNow(programmes, now)) continue;
      const seen = cabled.get(keyOf(own.name));
      channels.push({ id: `${FREE}${keyOf(own.name)}`, name: own.name, group, number: ++number, logo: seen?.logo || seen?.poster || "", urls: own.urls, programmes });
    }
    picked(list).forEach((names) => free(names));
  });
  return channels;
}

/** Each service's list and guide; one that doesn't answer is left out. */
export async function readSources(now, get = download) {
  const wanted = new Set(LINEUP.flatMap(([, list]) => picked(list).flat().map(keyOf)));
  const from = now - BEFORE;
  const to = now + AHEAD;
  const careful = async (name, read) => {
    try {
      return await read();
    } catch (error) {
      console.log(JSON.stringify({ event: "livetv-source", name, message: error.message }));
      return null;
    }
  };
  const [cable, ...read] = await Promise.all([
    careful("cable", async () => {
      const [list, text] = await Promise.all([get(CABLE_LIST).then(JSON.parse), get(CABLE_GUIDE)]);
      const ids = new Set([...LINEUP.flatMap(([group]) => cableOf(group).map(([, id]) => id)), ...OWN.map((o) => o.guide), ...NETWORKS.map((n) => n.guide)]);
      return { channels: list.metas, guide: readGuide(text, ids, from, to) };
    }),
    ...SOURCES.map(({ name, list, guide }) => careful(name, async () => {
      const [entries, text] = await Promise.all([get(list).then(readList), get(guide)]);
      const kept = entries.filter((e) => wanted.has(keyOf(e.name)));
      return { name, entries: kept, guide: readGuide(text, new Set(kept.map((e) => e.id)), from, to) };
    })),
  ]);
  return { cable: cable || undefined, sources: read.filter(Boolean) };
}

/** Below this the services had a bad moment, and an older list is better. */
const ENOUGH = 60;

export async function buildLive({ now = Date.now(), get } = {}) {
  const data = await readSources(now, get);
  const channels = choose({ ...data, now });
  if (channels.length < ENOUGH) throw new Error(`Only ${channels.length} channels`);
  return { at: now, channels, networks: networkGuide(data.cable?.guide, channels, now) };
}

/** Separate from the ordinary list: no provider credentials or URLs cross servers. */
export function networkGuide(guide, channels, now) {
  if (!guide) return [];
  const seen = new Set(channels.map((c) => keyOf(c.name)));
  const extra = [];
  const add = (name, group, number, id, aliases = []) => {
    const programmes = guide.get(id) || [];
    if (seen.has(keyOf(name)) || !onNow(programmes, now)) return;
    seen.add(keyOf(name));
    extra.push({ id: "livetv:network-" + keyOf(name), name, number, group, aliases, programmes });
  };
  NETWORKS.forEach((n) => add(n.name, n.group, n.number, n.guide, n.aliases));
  // A missing cable provider needn't hide a network the household gets elsewhere.
  LINEUP.forEach(([group], i) => cableOf(group).forEach(([name, id], j) => add(name, group, 4000 + i * 100 + j, id)));
  return extra;
}

// --- The add-on ----------------------------------------------------------------

export const FREE = "livetv:";
export const GROUPS = LINEUP.map(([group]) => group);
const PAGE = 100;
const FRESH = 4 * HOUR;
const KEEP_SECONDS = 3 * 86_400;

export const liveManifest = (origin) => ({
  id: "community.livetv.picked",
  version: "1.0.0",
  name: "Live TV",
  description: "Channels worth having, each with what is on. English only, sports first.",
  logo: `${origin}/logo.png`,
  resources: ["catalog", { name: "meta", types: ["tv"], idPrefixes: [FREE] }, { name: "stream", types: ["tv"], idPrefixes: [FREE] }],
  types: ["tv"],
  idPrefixes: [FREE],
  catalogs: [{
    type: "tv", id: "live", name: "Live TV",
    extra: [{ name: "date" }, { name: "ids" }, { name: "genre", options: GROUPS }, { name: "skip" }, { name: "search" }],
  }],
  behaviorHints: { epgProvider: true, configurable: false },
});

// Kept in parts, as one stored value may be 2 MB at most.
const pack = (value) => gzipSync(JSON.stringify(value)).toString("base64");
const unpack = (text) => JSON.parse(gunzipSync(Buffer.from(text, "base64")).toString("utf8"));
// The live5 entries lack the extra schedules. Older deployments still write
// them, so keep their cache separate even during a rolling release.
const partKey = (i) => `live6:${i}`;

const AGAIN = 10 * 60_000;

let held;
let building;
let triedAt = 0;

function build(memory) {
  const started = Date.now();
  triedAt = started;
  building ??= buildLive().then((live) => {
    held = live;
    GROUPS.forEach((group, i) => memory.set(partKey(i), pack({ at: live.at, channels: live.channels.filter((c) => c.group === group), networks: live.networks.filter((c) => c.group === group) }), KEEP_SECONDS));
    console.log(JSON.stringify({ event: "livetv", channels: live.channels.length, cable: live.channels.filter((c) => !c.urls).length, ms: Date.now() - started }));
    return live;
  }).finally(() => (building = undefined));
  return building;
}

async function stored(memory) {
  const parts = await Promise.all(GROUPS.map((_, i) => memory.get(partKey(i), 2000)));
  if (parts.some((part) => !part)) return null;
  const read = parts.map(unpack);
  return { at: Math.min(...read.map((part) => part.at)), channels: read.flatMap((part) => part.channels), networks: read.flatMap((part) => part.networks || []) };
}

/** Every channel as last built. An old list still answers at once, and is made again behind it. */
export async function liveOf({ memory, later = () => {}, fresh = false }) {
  if (fresh) return await build(memory);
  if (!held || Date.now() - held.at > FRESH) held = (await stored(memory)) || held;
  if (!held) return await build(memory);
  // While the services are down, not with every request.
  if (Date.now() - held.at > FRESH && Date.now() - triedAt > AGAIN) later(build(memory).catch((error) => console.log(JSON.stringify({ event: "livetv-failed", message: error.message }))));
  return held;
}

/** Every logo comes small and from here, as they are up to 1920 pixels wide where they are. */
const small = (logo, origin) => (logo ? `${origin}/_vercel/image?w=320&q=90&url=${encodeURIComponent(logo)}` : undefined);

const preview = (c, origin) => ({
  id: c.id, type: "tv", name: c.name, logo: small(c.logo, origin), poster: small(c.logo, origin), posterShape: "square",
  channelNumber: c.number, genres: [c.group],
});
const TEAM = String.raw`(?:the )?(?:No\. ?\d+ )?([A-Z0-9][\w.'’&-]*(?: (?:of|[A-Z0-9][\w.'’&-]*))*)(?: \([^)]*\))?`;
const GAME = new RegExp(`^${TEAM},? (visit|travel to face|host|welcome|play(?: against)?|face|take on|meet|battle)s? ${TEAM}(?= [a-z(]|[.,;]|$)`.replace("^(?:the )?", "^(?:The )?"));
const LEAGUE = /basketball|football|hockey|baseball|softball|soccer|volleyball|lacrosse|\b(nba|wnba|nfl|nhl|mlb|mls|ncaa)\b/i;

/** Who plays, from how a guide tells it: "The Houston Rockets (18-13) visit the Golden State Warriors". */
export function playing(about) {
  const [, first, does, second] = GAME.exec(about) || [];
  if (!first || first === second) return "";
  if (/^(host|welcome)/.test(does)) return `${second} at ${first}`;
  return `${first} ${/^(visit|travel)/.test(does) ? "at" : "vs."} ${second}`;
}

/** A game goes by who plays, not by its league: "Lakers at Kings", then "NBA Basketball". */
const VERSUS = /\S\s(at|vs?\.?|@)\s\S/i;
function named(p) {
  if (VERSUS.test(p.title)) return p;
  if (p.part.length <= 70 && VERSUS.test(p.part)) return { ...p, title: p.part, part: p.title };
  const game = LEAGUE.test(p.title) ? playing(p.about) : "";
  return game ? { ...p, title: game, part: [p.title, p.part].filter(Boolean).join(". ") } : p;
}

const videos = (c, from, to) => c.programmes.filter((p) => p.stop > from && p.start < to).map((p) => (c.group === "Sports" ? named(p) : p)).map((p) => ({
  id: `${c.id}:${Math.floor(p.start / 1000)}`, title: p.title, startTime: new Date(p.start).toISOString(), endTime: new Date(p.stop).toISOString(),
  overview: [p.part && p.part !== p.title ? p.part : "", p.about].filter(Boolean).join(". ").replace(/([.!?])\.\s/g, "$1 ") || undefined, thumbnail: p.icon || undefined, genres: [c.group],
}));

/** A page of channels; with a day, their programmes too. */
export function liveCatalog(live, params, origin) {
  let list = live.channels;
  const ids = params.get("ids");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") || "") ? Date.parse(params.get("date")) : NaN;
  const words = (params.get("search") || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (ids === "orson-networks") {
    // Compact, opt-in name index. Only the local server knows which feeds exist.
    return { metas: [...list, ...(live.networks || [])].map((c) => ({
      id: c.id, type: "tv", name: c.name, genres: [c.group], channelNumber: c.number,
      aliases: [...(ALIASES[c.name] || []), ...(c.aliases || [])],
    })) };
  }
  if (ids) {
    list = [...list, ...(live.networks || [])];
    const wanted = new Set(ids.split(","));
    list = list.filter((c) => wanted.has(c.id));
  } else {
    if (params.get("genre")) list = list.filter((c) => c.group === params.get("genre"));
    if (words.length) list = list.filter((c) => words.every((w) => c.name.toLowerCase().includes(w)));
    const skip = Math.max(0, Number(params.get("skip")) || 0);
    list = list.slice(skip, skip + PAGE);
  }
  if (Number.isNaN(day)) return { metas: list.map((c) => preview(c, origin)) };
  return { metasDetailed: list.map((c) => ({ ...preview(c, origin), videos: videos(c, day, day + 24 * HOUR) })) };
}

const channelIn = (live, id) => live.channels.find((c) => id === c.id || id.startsWith(`${c.id}:`));

export function liveMeta(live, id, origin) {
  const c = channelIn(live, id) || live.networks?.find((n) => n.id === id);
  return { meta: c ? { ...preview(c, origin), description: c.group, videos: videos(c, 0, Infinity) } : null };
}

const SERVICES = [[/\/stvp-/, "Samsung TV Plus"], [/\/plu-|pluto/, "Pluto TV"], [/\/rok-/, "The Roku Channel"], [/tubi/, "Tubi"], [/plex\.tv/, "Plex"], [/xumo|cloudfront/, "Xumo"]];

/** Through here, as players tell a live channel by an address that ends in .m3u8. */
export const liveAddress = (live, key, n) => channelIn(live, `${FREE}${key}`)?.urls?.[n];

/** Where an address doesn't tell how sharp it is, it counts as middling. */
const UNKNOWN_HEIGHT = 700;

/** The sharpest picture first, as a spare is only worth something when it is the better one that is tried first. */
export function liveStreams(live, id, base, { now = Date.now(), gone = () => false, sharp = () => 0, plays = () => false } = {}) {
  const c = channelIn(live, id);
  if (!c?.urls) return { streams: [] };
  // A programme's own id plays the channel while it is on.
  const start = Number(id.slice(c.id.length + 1)) * 1000;
  if (start && !c.programmes.some((p) => Math.abs(p.start - start) < 1000 && p.start <= now && p.stop > now)) return { streams: [] };
  const service = (url) => SERVICES.find(([test]) => test.test(url))?.[1] || "Live";
  const good = c.urls.map((url, n) => ({ url, n, height: sharp(url), plays: plays(url) })).filter(({ url }) => !gone(url));
  good.sort((a, b) => b.plays - a.plays || (b.height || UNKNOWN_HEIGHT) - (a.height || UNKNOWN_HEIGHT) || a.n - b.n);
  return {
    streams: good.map(({ url, n, height }) => ({
      url: `${base}/go/${encodeURIComponent(c.id.slice(FREE.length))}/${n}.m3u8`, name: "Live",
      description: [service(url), height ? `${height}p` : ""].filter(Boolean).join(" · "),
    })),
  };
}
