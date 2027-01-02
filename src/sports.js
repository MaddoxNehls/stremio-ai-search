import { keyOf } from "./livetv.js";

/**
 * The games of yesterday, today and the next days for the TV app's Sports
 * page, with the Live TV channel that shows each one. From ESPN's public feed,
 * which needs no key. Scores come apart from everything else, as the page
 * keeps them hidden until someone asks.
 */
const FEED = "https://site.api.espn.com/apis/site/v2/sports";
const WAIT_MS = 5000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BACK = 40 * HOUR;
const AHEAD = 4 * DAY;

/** `week`: the feed gives the whole week at once. `close`: how near the scores are in a game worth turning on, and from which period. */
export const LEAGUES = [
  { id: "nfl", name: "NFL", path: "football/nfl", week: true, part: "quarter", close: [8, 3] },
  { id: "ncaaf", name: "College Football", path: "football/college-football", week: true, part: "quarter", close: [8, 3] },
  { id: "nba", name: "NBA", path: "basketball/nba", part: "quarter", close: [6, 4] },
  { id: "ncaam", name: "College Basketball", path: "basketball/mens-college-basketball", part: "half", close: [6, 2] },
  { id: "nhl", name: "NHL", path: "hockey/nhl", part: "period", close: [1, 3] },
  { id: "mlb", name: "MLB", path: "baseball/mlb", close: [2, 7] },
  { id: "wnba", name: "WNBA", path: "basketball/wnba", part: "quarter", close: [6, 4] },
  { id: "ufc", name: "UFC", path: "mma/ufc", week: true },
  { id: "epl", name: "Premier League", path: "soccer/eng.1", close: [1, 2] },
  { id: "ucl", name: "Champions League", path: "soccer/uefa.champions", close: [1, 2] },
  { id: "mls", name: "MLS", path: "soccer/usa.1", close: [1, 2] },
];

/** What the feed calls a channel -> what Live TV calls it. */
const CHANNELS = {
  cbssn: "CBS Sports Network", accn: "ACC Network", espnu: "ESPNU", cbs: "CBS", nbc: "NBC",
  espn: "ESPN", espn2: "ESPN 2", espnews: "ESPNews", abc: "ABC", fox: "FOX", fs1: "FS1", fs2: "FS2",
  nflnet: "NFL Network", nflnetwork: "NFL Network", nfln: "NFL Network", nbatv: "NBA TV", nhlnet: "NHL Network", nhln: "NHL Network", nhlnetwork: "NHL Network",
  mlbn: "MLB Network", mlbnet: "MLB Network", mlbnetwork: "MLB Network", tnt: "TNT", tbs: "TBS", trutv: "TruTV", usa: "USA Network", usanet: "USA Network", usanetwork: "USA Network",
  btn: "Big Ten Network", bigtennetwork: "Big Ten Network", secn: "SEC Network", secnetwork: "SEC Network", yes: "YES Network", yesnetwork: "YES Network", golf: "Golf Channel",
};

const dayOf = (at) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(at).replaceAll("-", "");
const nth = (n) => `${n}${["th", "st", "nd", "rd"][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] || "th"}`;

/** Where a game stands, in words and without its score. */
function standing(league, status) {
  const { displayClock: clock = "", period = 0, type = {} } = status || {};
  if (type.state !== "in") return "";
  if (/HALFTIME/.test(type.name)) return "Halftime";
  if (/DELAY|SUSPEND/.test(type.name)) return "Delayed";
  if (league.path.startsWith("soccer")) return clock ? `${clock.replace(/'(?=\+)/, "")} played`.replace(/'\s/, " minutes ") : "";
  if (league.part) {
    const regular = league.part === "half" ? 2 : league.part === "period" ? 3 : 4;
    const part = period > regular ? "Overtime" : `${nth(period)} ${league.part}`;
    if (/END_PERIOD/.test(type.name) || /^0?0?:?0?0(\.0)?$/.test(clock)) return `End of the ${part.toLowerCase()}`;
    return clock ? `${part}, ${clock} left` : part;
  }
  return type.shortDetail || "";
}

const lightness = (hex) => {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return { bright: 0.3 * r + 0.59 * g + 0.11 * b, vivid: Math.max(r, g, b) - Math.min(r, g, b) };
};

/** The team's colour that glows on a dark page: neither near black nor a grey or white. */
export function glow(...colours) {
  const real = colours.filter((c) => /^[0-9a-f]{6}$/i.test(c || ""));
  const good = real.find((c) => lightness(c).bright > 28 && lightness(c).vivid > 50) || real.find((c) => lightness(c).vivid > 40);
  return `#${(good || "5a6472").toLowerCase()}`;
}

function sideOf(one) {
  const { team, athlete } = one || {};
  if (athlete) return { name: athlete.shortName || athlete.displayName, full: athlete.displayName, abbr: "", color: glow(), record: "" };
  if (!team) return null;
  return {
    name: team.shortDisplayName || team.name || team.displayName, full: team.displayName, place: team.location || "", abbr: team.abbreviation || "", color: glow(team.color, team.alternateColor),
    logo: team.logoDark || team.logo || "", record: one.records?.[0]?.summary || "",
  };
}

const httpsOnly = (url) => (/^https:\/\//.test(url || "") ? url : "");

/** The short clip of how it went. Its headline tells the result, so it stays behind. */
function clipOf(event, competition) {
  const clips = (event.highlights || competition.highlights || []).map((h) => ({
    url: httpsOnly(h.links?.source?.HD?.href || h.links?.source?.href || h.links?.source?.HLS?.href), image: httpsOnly(h.thumbnail), seconds: h.duration || 0,
    whole: /highlight|recap/i.test(`${h.headline} ${h.description || ""}`),
  })).filter((c) => c.url && c.seconds >= 20 && c.seconds <= 400);
  const best = clips.sort((a, b) => b.whole - a.whole || b.seconds - a.seconds)[0];
  return best && { url: best.url, image: best.image, seconds: Math.round(best.seconds) };
}

/** One league's answer as games. */
export function readGames(league, data) {
  return (data?.events || []).flatMap((event) => {
    const c = event.competitions?.[league.id === "ufc" ? event.competitions.length - 1 : 0];
    const at = Date.parse(event.date);
    if (!c || Number.isNaN(at)) return [];
    const status = event.status || c.status || {};
    const state = status.type?.state;
    // Called off or moved, it isn't on.
    if (/CANCEL|POSTPONE|FORFEIT/.test(status.type?.name || "") || !["pre", "in", "post"].includes(state)) return [];
    const of = (where) => c.competitors?.find((one) => one.homeAway === where);
    const [homeOne, awayOne] = league.id === "ufc" ? [c.competitors?.[1], c.competitors?.[0]] : [of("home"), of("away")];
    const [home, away] = [sideOf(homeOne), sideOf(awayOne)];
    if (!home || !away) return [];
    const [hs, as] = [Number(homeOne.score), Number(awayOne.score)];
    // A Sunday regional window may be listed as local even for the national
    // network. Keep its name as a possibility, never as proof of a matchup.
    const regional = (name) => league.id === "nfl" && /^(?:FOX|CBS)$/i.test(name || "");
    const names = [...new Set([
      ...(c.geoBroadcasts || []).filter((b) => b.market?.type === "National" || regional(b.media?.shortName) || /^yes/i.test(b.media?.shortName || "")).map((b) => b.media?.shortName),
      ...(c.broadcasts || []).filter((b) => b.market === "national" || b.market?.type === "National").flatMap((b) => b.names || []),
      ...(c.broadcasts || []).flatMap((b) => (b.names || []).filter(regional)),
    ].filter(Boolean))];
    const [near, from] = league.close || [];
    const scored = league.id !== "ufc" && state !== "pre" && Number.isFinite(hs) && Number.isFinite(as);
    return [{
      id: `${league.id}:${event.id}`, league: league.id, leagueName: league.name, at: new Date(at).toISOString(), state,
      title: league.id === "ufc" ? event.name : `${away.name} ${c.neutralSite ? "vs." : "at"} ${home.name}`,
      standing: standing(league, status), close: state === "in" && scored && !!near && (status.period || 0) >= from && Math.abs(hs - as) <= near,
      note: (c.notes || []).map((n) => n.headline).find(Boolean) || "",
      home, away, on: names, ...(scored && { score: { home: hs, away: as } }), clip: state === "post" ? clipOf(event, c) : undefined,
    }];
  });
}

/** Which of our channels shows it. In the NFL a network shows each city another game at once. */
export function placeGames(games, channels) {
  const byKey = new Map(channels.map((c) => [keyOf(c.name), c]));
  const placed = games.map((game) => {
    const networks = [...new Set(game.on.map((name) => CHANNELS[keyOf(name)] || name))];
    game = { ...game, networks };
    for (const name of game.on) {
      const c = byKey.get(keyOf(CHANNELS[keyOf(name)] || name));
      if (c) return { ...game, channel: { id: c.id, name: c.name } };
    }
    return game;
  });
  return placed.map((game) => {
    const shared = game.league === "nfl" && game.channel && placed.some((o) => o !== game && o.league === "nfl" && o.channel?.id === game.channel.id && Math.abs(Date.parse(o.at) - Date.parse(game.at)) < HOUR);
    return shared ? { ...game, maybe: true } : game;
  });
}

const known = new Map();

/** One answer of the feed, kept as long as it can't have changed much. */
async function read(league, day, { memory, now, get }) {
  const url = `${FEED}/${league.path}/scoreboard${day ? `?dates=${day}` : ""}`;
  const today = !day || day === dayOf(now);
  const kept = known.get(url);
  if (kept && kept.until > now) return kept.games;
  const stored = !today && !kept && (await memory.get(`sports1:${league.id}:${day}`));
  if (stored) {
    known.set(url, { games: stored, until: now + HOUR / 2 });
    return stored;
  }
  try {
    const res = await get(url, { signal: AbortSignal.timeout(WAIT_MS) });
    if (!res.ok) throw new Error(`${res.status}`);
    const games = readGames(league, await res.json());
    const soon = games.some((g) => g.state === "in" || (g.state === "pre" && Date.parse(g.at) < now + 10 * 60_000));
    // A finished game gets its clip within the hour.
    const fresh = soon ? 25_000 : today ? 5 * 60_000 : HOUR / 2;
    known.set(url, { games, until: now + fresh });
    // Past midnight in New York, last night's late games are still being played.
    if (!today && !soon) memory.set(`sports1:${league.id}:${day}`, games, 1800);
    return games;
  } catch (error) {
    console.log(JSON.stringify({ event: "sports-source", league: league.id, message: error.message }));
    if (kept) return kept.games;
    return null;
  }
}

/** Every game from the night before last until a few days from now, in order of time. */
export async function gamesOf({ memory, now = Date.now(), get = fetch, leagues = LEAGUES }) {
  const days = [-1, 0, 1].map((n) => dayOf(now + n * DAY));
  const answers = await Promise.all(leagues.flatMap((league) => (league.week ? [undefined, ...days] : days).map((day) => read(league, day, { memory, now, get }))));
  if (answers.every((a) => a === null)) throw new Error("No answer from the sports feed");
  const games = new Map();
  for (const game of answers.flatMap((a) => a || [])) {
    const at = Date.parse(game.at);
    if (at > now - BACK && at < now + AHEAD) games.set(game.id, game);
  }
  return [...games.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** `live` may still be on its way: the games don't wait for it. */
export async function sportsPage({ live, memory, now = Date.now(), get }) {
  const [found, { channels }] = await Promise.all([gamesOf({ memory, now, get }), live]);
  const games = placeGames(found, channels);
  return { at: now, games, live: games.some((g) => g.state === "in") };
}
