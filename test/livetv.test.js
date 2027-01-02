import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { networkGuide, choose, liveAddress, liveCatalog, liveManifest, liveMeta, liveStreams, playing, readGuide, readList } from "../src/livetv.js";

const BASE = "https://x/live/all";
const now = Date.UTC(2026, 11, 31, 1, 30);
const stamp = (at) => `${new Date(at).toISOString().replace(/\D/g, "").slice(0, 14)} +0000`;
const programme = (channel, from, minutes, title, more = "") => `<programme start="${stamp(from)}" stop="${stamp(from + minutes * 60_000)}" channel="${channel}"><title>${title}</title>${more}</programme>`;
const source = (list, guide) => {
  const entries = readList(list);
  return { entries, guide: readGuide(guide, new Set(entries.map((e) => e.id)), now - 36e5, now + 36e5 * 30) };
};
const entry = (id, name, url, logo = "") => `#EXTINF:-1 tvg-id="${id}" tvg-name="${name}" tvg-logo="${logo}" group-title="X, Y",${name}\n${url}\n`;

const on = (id, title = "Something on") => programme(id, now - 18e5, 60, title);
const samsung = source(
  `#EXTM3U\n${entry("s1", "NFL Channel", "https://jmp2.uk/stvp-1", "https://x/nfl.png")}${entry("s2", "KGW", "https://jmp2.uk/stvp-2")}${entry("s3", "KOMO News Seattle", "https://jmp2.uk/stvp-3")}${entry("s4", "Noticias", "https://jmp2.uk/stvp-4")}${entry("s5", "UFC", "https://jmp2.uk/stvp-5")}`,
  `<tv>${on("s1", "Chiefs &amp; Raiders")}${programme("s1", now + 18e5, 60, "Later")}${on("s2")}${on("s3")}${on("s4")}${on("s5", "No information")}</tv>`,
);
const pluto = source(entry("p1", "NFL Channel", "https://jmp2.uk/plu-1.m3u8"), `<tv>${on("p1")}</tv>`);
const cable = {
  channels: [
    { id: "ustv-1", name: "ESPN", logo: "https://x/espn.png", streams: [{ url: "https://a/1", description: "HV:A" }] },
    { id: "ustv-2", name: "Fox News", streams: [] },
    { id: "ustv-3", name: "HBO", streams: [{ url: "https://a/3", description: "HV:B · Unverified" }] },
    { id: "ustv-4", name: "FS1", streams: [{ url: "https://a/4", description: "" }] },
  ],
  guide: readGuide(`<tv>${on("ESPN.HD.us2", "SportsCenter")}${on("Fox.News.Channel.HD.us2")}${on("HBO.East.us2")}</tv>`, new Set(["ESPN.HD.us2", "Fox.News.Channel.HD.us2", "HBO.East.us2"]), now - 36e5, now + 36e5),
};
const live = { at: now, channels: choose({ sources: [samsung, pluto], cable, now }) };

test("only channels with something on and something to play are listed", () => {
  assert.deepEqual(live.channels.map((c) => [c.number, c.name]), [[101, "ESPN"], [102, "FOX"], [103, "NFL Channel"]]);
  assert.equal(liveMeta(live, "livetv:fox").meta.videos[0].title, "FOX New York");
  assert.match(liveAddress(live, "fox", 0), /USA_FOX/);
});

test("Samsung's logos are read from where they are, not through its shrinker", () => {
  const inner = "https://tvpnlogopus.samsungcloud.tv/platform/image/a/SQUARE.png";
  assert.equal(readList(entry("a", "A", "https://x/a", `https://tvpdotcomdynamiclogopus.samsungcloud.tv/resize?url=${inner}&h=250`))[0].logo, inner);
  assert.equal(readList(entry("a", "A", "https://x/a", "https://images.pluto.tv/channels/5/colorLogoPNG_17.png"))[0].logo, "https://images.pluto.tv/channels/5/thumbnail.jpg");
  assert.equal(readList(entry("a", "A", "https://x/a", "https://x/a.png"))[0].logo, "https://x/a.png");
  assert.equal(liveMeta(live, "livetv:nflchannel", "https://me").meta.logo, "https://me/_vercel/image?w=320&q=90&url=https%3A%2F%2Fx%2Fnfl.png");
});

test("a day of the guide carries programmes, a plain list does not", () => {
  const plain = liveCatalog(live, new URLSearchParams("genre=Sports"));
  assert.equal(plain.metas.length, 3);
  assert.equal(plain.metas[2].videos, undefined);
  const day = liveCatalog(live, new URLSearchParams({ ids: "livetv:nflchannel", date: "2026-12-31" })).metasDetailed;
  assert.deepEqual(day.map((c) => c.videos.map((v) => v.title)), [["Chiefs & Raiders", "Later"]]);
  assert.equal(liveMeta(live, "livetv:nflchannel").meta.videos.length, 2);
  assert.equal(liveMeta(live, "nope").meta, null);
});

test("a channel plays from every service that has it, cable from its own add-on", () => {
  assert.deepEqual(liveStreams(live, "livetv:nflchannel", BASE, { now }).streams.map((s) => s.description), ["Samsung TV Plus", "Pluto TV"]);
  assert.equal(liveStreams(live, "livetv:nflchannel", BASE, { now }).streams[1].url, `${BASE}/go/nflchannel/1.m3u8`);
  assert.equal(liveAddress(live, "nflchannel", 1), "https://jmp2.uk/plu-1.m3u8");
  assert.equal(liveAddress(live, "nflchannel", 7), undefined);
  const sharp = (url) => (/plu-/.test(url) ? 1080 : 480);
  assert.deepEqual(liveStreams(live, "livetv:nflchannel", BASE, { now, sharp, plays: () => true }).streams.map((s) => [s.description, s.url.slice(-6)]), [["Pluto TV · 1080p", "1.m3u8"], ["Samsung TV Plus · 480p", "0.m3u8"]]);
  const start = (now - 18e5) / 1000;
  assert.equal(liveStreams(live, `livetv:nflchannel:${start}`, BASE, { now }).streams.length, 2);
  assert.equal(liveStreams(live, `livetv:nflchannel:${start + 3600}`, BASE, { now }).streams.length, 0);
  assert.deepEqual(liveStreams(live, "ustv-1", BASE, { now }).streams, []);
  assert.deepEqual(liveManifest("https://x").idPrefixes, ["livetv:"]);
});

test("a game goes by who plays, and long text ends after a whole word", () => {
  const long = `${"Round ball and long passes ".repeat(20)}end.`;
  const guide = `<tv>${programme("s1", now - 18e5, 120, "NBA Basketball", `<sub-title>Lakers at Kings</sub-title><desc>${long}</desc>`)}</tv>`;
  const games = { at: now, channels: choose({ sources: [source(entry("s1", "NFL Channel", "https://jmp2.uk/stvp-1"), guide)], now }) };
  const [game] = liveMeta(games, "livetv:nflchannel").meta.videos;
  assert.equal(game.title, "Lakers at Kings");
  assert.match(game.overview, /^NBA Basketball\. Round ball .*\s(Round|ball|and|long|passes)…$/);
});

test("who plays is read from the description when the guide only names the league", () => {
  const told = {
    "The No. 6 Duke Blue Devils play against the Georgia Tech Yellow Jackets at McCamish Pavilion in Atlanta.": "Duke Blue Devils vs. Georgia Tech Yellow Jackets",
    "The East Carolina Pirates (5-8) visit the Memphis Tigers (8-5) in an American Conference game.": "East Carolina Pirates at Memphis Tigers",
    "The Raptors host the Wizards in NBA regular-season play at Scotiabank Arena.": "Wizards at Raptors",
    "The St. John's Red Storm play against the Providence Friars at Amica Mutual Pavilion.": "St. John's Red Storm vs. Providence Friars",
    "The Texas A&M Aggies face No. 3 Ohio State, winners of six.": "Texas A&M Aggies vs. Ohio State",
    "The latest news, highlights and inside information.": "",
    "Our analysts face the week.": "",
  };
  for (const [about, game] of Object.entries(told)) assert.equal(playing(about), game, about);
});

test("candidate networks are opt-in, guide-backed and keep the ordinary list intact", () => {
  const guide = readGuide(on("ACC.Network.us2", "College Football") + on("AMC.HD.us2", "Off air"), new Set(["ACC.Network.us2","AMC.HD.us2"]), now - 36e5, now + 36e5);
  const networks = networkGuide(guide, live.channels, now);
  assert.deepEqual(networks.map(c => c.name), ["ACC Network"]);
  const full = { ...live, networks };
  assert.deepEqual(liveCatalog(full, new URLSearchParams()), liveCatalog(live, new URLSearchParams()));
  const index = liveCatalog(full, new URLSearchParams("ids=orson-networks")).metas;
  assert.equal(index.at(-1).channelNumber, 2001);
  assert.ok(index.every(c => !c.urls && !c.programmes));
  const id = networks[0].id;
  assert.equal(liveMeta(full, id).meta.name, "ACC Network");
  const scheduled = liveCatalog(full, new URLSearchParams({ids:id, date:"2026-12-31"})).metasDetailed;
  assert.equal(scheduled[0].videos[0].title, "College Football");
  assert.deepEqual(liveStreams(full, id, BASE).streams, []);
  assert.deepEqual(networkGuide(guide, networks, now), []);
});

test("guide candidates keep distinct permanent numbers and only existing groups", async () => {
  const { NETWORKS } = await import("../src/networks.js");
  const { GROUPS } = await import("../src/livetv.js");
  assert.equal(new Set(NETWORKS.map(n => n.number)).size, NETWORKS.length);
  assert.ok(NETWORKS.every(n => GROUPS.includes(n.group) && n.number >= 2000));
});

test("a warm legacy guide cannot hide new network schedules", async () => {
  const { liveOf } = await import("../src/livetv.js");
  const one = { id: "livetv:network-accnetwork", name: "ACC Network" };
  const memory = { get: async (key) => {
    const part = { at: Date.now(), channels: [] };
    if (!key.startsWith("live5:")) part.networks = key.endsWith(":0") ? [one] : [];
    return gzipSync(JSON.stringify(part)).toString("base64");
  } };
  const cached = await liveOf({ memory });
  assert.deepEqual(cached.networks, [one]);
});
