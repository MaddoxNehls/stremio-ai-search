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
const PAUSE_MS = 1300;
const BUSY_LIMIT = 2;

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

/** What is known: address -> [failures in a row, when it was last tried]. */
export async function playsOf(memory) {
  if (held && Date.now() - heldAt < HELD_MS) return held;
  held = (await memory.get(KEY, 1500)) || held || {};
  heldAt = Date.now();
  return held;
}

export const isGone = (plays, url) => (plays[url]?.[0] || 0) >= FAILS;

/** The list without the channels that no longer play anywhere. */
export const playable = (live, plays) => ({ ...live, channels: live.channels.filter((c) => !c.urls || c.urls.some((url) => !isGone(plays, url))) });

/** Tries the addresses that were tried longest ago, for as long as there is time. */
export async function checkSome({ live, memory, ms = 45_000, get = fetch, pause = PAUSE_MS }) {
  const until = Date.now() + ms;
  const urls = [...new Set(live.channels.flatMap((c) => c.urls || []))];
  const known = (await memory.get(KEY, 3000)) || {};
  // Addresses no longer in the list are forgotten.
  const plays = Object.fromEntries(urls.filter((url) => known[url]).map((url) => [url, known[url]]));
  const order = urls.sort((a, b) => (plays[a]?.[1] || 0) - (plays[b]?.[1] || 0));
  const count = { plays: 0, gone: 0, unsure: 0, busy: 0 };
  // What the services last answered, for the ones that said nothing clear.
  const answers = {};
  const run = async (list, wait) => {
    for (const url of list) {
      if (Date.now() > until || count.busy >= BUSY_LIMIT) return;
      let last;
      const found = await tryAddress(url, get, (said) => (last = said));
      if (found !== "plays") answers[`${found} ${last}`] = (answers[`${found} ${last}`] || 0) + 1;
      count[found]++;
      if (found === "busy") { await nap(wait * 8); continue; }
      const fails = plays[url]?.[0] || 0;
      plays[url] = [found === "plays" ? 0 : found === "gone" ? fails + 1 : fails, Date.now()];
      await nap(wait);
    }
  };
  await Promise.all([run(order.filter((url) => SHARED.test(url)), pause), run(order.filter((url) => !SHARED.test(url)), pause / 4)]);
  memory.set(KEY, plays, KEEP_SECONDS);
  held = plays;
  heldAt = Date.now();
  return {
    ...count, answers,
    known: Object.keys(plays).length, of: urls.length,
    failed: live.channels.filter((c) => c.urls?.every((url) => plays[url]?.[0])).map((c) => c.name),
    left: live.channels.length - playable(live, plays).channels.length,
  };
}
