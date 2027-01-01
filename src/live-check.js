/**
 * Whether the free channels really play, found out by our own server a few at
 * a time. A channel is left out once every address it has failed twice in a
 * row; a service that is busy or doesn't answer says nothing about it.
 */
const KEY = "live-plays";
const KEEP_SECONDS = 60 * 86_400;
const READ_MS = 6000;
const HELD_MS = 10 * 60_000;
const FAILS = 2;
/** The address service many channels share turns away anyone who asks quickly. */
const SHARED = /^https:\/\/jmp2\.uk\//;
const PAUSE_MS = 4000;

const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function read(url, get, note) {
  const answer = await get(url, { signal: AbortSignal.timeout(READ_MS), headers: { "User-Agent": "Mozilla/5.0" } });
  note(`${new URL(answer.url || url).hostname} ${answer.status}`);
  if (answer.status === 429) return { busy: true };
  // Refused is not gone: it may only be refused to a server.
  if ([401, 403, 451].includes(answer.status) || answer.status >= 500) return {};
  return { url: answer.url || url, text: answer.ok ? await answer.text() : "" };
}

/** "plays", "gone", "busy", or "unsure". */
export async function tryAddress(url, get = fetch, note = () => {}) {
  try {
    let list = await read(url, get, note);
    for (let depth = 0; depth < 2; depth++) {
      if (list.busy) return "busy";
      if (list.text === undefined) return "unsure";
      if (!list.text.startsWith("#EXTM3U")) return "gone";
      if (list.text.includes("#EXTINF")) return "plays";
      const next = list.text.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("#"));
      if (!next) return "gone";
      list = await read(new URL(next, list.url).href, get, note);
    }
    return list.text?.includes("#EXTINF") ? "plays" : "unsure";
  } catch (error) {
    note(`${new URL(url).hostname} ${error.name}`);
    return "unsure";
  }
}

let held;
let heldAt = 0;

/** What is known: address -> [failures in a row, when it was last tried, what it did]. */
export async function playsOf(memory) {
  if (held && Date.now() - heldAt < HELD_MS) return held;
  held = (await memory.get(KEY, 1500)) || held || {};
  heldAt = Date.now();
  return held;
}

export const isGone = (plays, url) => (plays[url]?.[0] || 0) >= FAILS;

/** The list without the channels that no longer play anywhere. */
export const playable = (live, plays) => ({ ...live, channels: live.channels.filter((c) => !c.urls || c.urls.some((url) => !isGone(plays, url))) });

/** Tries the channels that were tried longest ago, for as long as there is time: the function is stopped at 300 seconds, and then nothing is kept. One address that plays is enough. */
export async function checkSome({ live, memory, ms = 240_000, get = fetch, pause = PAUSE_MS }) {
  const until = Date.now() + ms;
  const known = (await memory.get(KEY, 3000)) || {};
  const free = live.channels.filter((c) => c.urls);
  // Addresses no longer in the list are forgotten.
  const plays = Object.fromEntries(free.flatMap((c) => c.urls).filter((url) => known[url]).map((url) => [url, known[url]]));
  const triedAt = (c) => Math.max(0, ...c.urls.map((url) => plays[url]?.[1] || 0));
  const count = { plays: 0, gone: 0, unsure: 0, busy: 0 };
  // What the services last answered, for the ones that said nothing clear.
  const answers = {};
  const done = new Set();
  for (const c of free.sort((a, b) => triedAt(a) - triedAt(b))) {
    for (let i = 0; i < c.urls.length && Date.now() < until; i++) {
      const url = c.urls[i];
      if (done.has(url)) continue;
      let last;
      const found = await tryAddress(url, get, (said) => (last = said));
      count[found]++;
      if (found !== "plays") answers[`${found} ${last}`] = (answers[`${found} ${last}`] || 0) + 1;
      if (found === "busy") {
        // The same one again, once the service has calmed down.
        i--;
        await nap(pause * 4);
        continue;
      }
      done.add(url);
      const fails = plays[url]?.[0] || 0;
      plays[url] = [found === "plays" ? 0 : found === "gone" ? fails + 1 : fails, Date.now(), found];
      if (SHARED.test(url)) await nap(pause);
      if (found === "plays") break;
    }
    if (Date.now() >= until) break;
  }
  memory.set(KEY, plays, KEEP_SECONDS);
  held = plays;
  heldAt = Date.now();
  const names = (test) => free.filter(test).map((c) => c.name);
  return {
    ...count, answers, tried: free.filter(triedAt).length, of: free.length,
    failed: names((c) => c.urls.every((url) => plays[url]?.[0])),
    unsureOf: names((c) => triedAt(c) && !c.urls.some((url) => plays[url]?.[2] === "plays") && c.urls.some((url) => plays[url]?.[2] === "unsure")),
    left: live.channels.length - playable(live, plays).channels.length,
  };
}
