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

/** The sharpest picture a list of qualities offers, 0 when it doesn't say. */
const sharpest = (text) => Math.max(0, ...[...text.matchAll(/^#EXT-X-STREAM-INF:.*?RESOLUTION=\d+x(\d+)/gm)].map((m) => Number(m[1])));

/** Whether it "plays", is "gone", "busy", or "unsure", and how sharp it is. */
export async function lookAt(url, get = fetch, note = () => {}) {
  let height = 0;
  const say = (found) => ({ found, height });
  try {
    let list = await read(url, get, note);
    for (let depth = 0; depth < 2; depth++) {
      if (list.busy) return say("busy");
      if (list.text === undefined) return say("unsure");
      if (!list.text.startsWith("#EXTM3U")) return say("gone");
      height ||= sharpest(list.text);
      if (list.text.includes("#EXTINF")) return say("plays");
      const next = list.text.split("\n").map((line) => line.trim()).find((line) => line && !line.startsWith("#"));
      if (!next) return say("gone");
      list = await read(new URL(next, list.url).href, get, note);
    }
    return say(list.text?.includes("#EXTINF") ? "plays" : "unsure");
  } catch (error) {
    note(`${new URL(url).hostname} ${error.name}`);
    return say("unsure");
  }
}

/** What an address is remembered by: some carry a visit's own number, new each time the list is made. */
export const addressKey = (url) => url.split("?")[0];

let held;
let heldAt = 0;

/** What is known: address -> [failures in a row, when it was last tried, what it did, how sharp]. */
export async function playsOf(memory) {
  if (held && Date.now() - heldAt < HELD_MS) return held;
  held = (await memory.get(KEY, 1500)) || held || {};
  heldAt = Date.now();
  return held;
}

const known = (plays, url) => plays[addressKey(url)];
export const isGone = (plays, url) => (known(plays, url)?.[0] || 0) >= FAILS;
export const sharpOf = (plays, url) => known(plays, url)?.[3] || 0;
export const didPlay = (plays, url) => known(plays, url)?.[2] === "plays";

/** The list without the channels that no longer play anywhere. */
export const playable = (live, plays) => ({ ...live, channels: live.channels.filter((c) => !c.urls || c.urls.some((url) => !isGone(plays, url))) });

/**
 * Tries the addresses that were tried longest ago, for as long as there is
 * time: the function is stopped at 300 seconds, and then nothing is kept. The
 * ones behind the shared service wait for each other, beside the rest.
 */
export async function checkSome({ live, memory, ms = 240_000, get = fetch, pause = PAUSE_MS }) {
  const until = Date.now() + ms;
  const before = (await memory.get(KEY, 3000)) || {};
  const free = live.channels.filter((c) => c.urls);
  const urls = [...new Map(free.flatMap((c) => c.urls).map((url) => [addressKey(url), url])).values()];
  // Addresses no longer in the list are forgotten.
  const plays = Object.fromEntries(urls.map(addressKey).filter((key) => before[key]).map((key) => [key, before[key]]));
  const triedAt = (url) => known(plays, url)?.[1] || 0;
  const count = { plays: 0, gone: 0, unsure: 0, busy: 0 };
  // What the services last answered, for the ones that said nothing clear.
  const answers = {};
  const lane = async (list, wait) => {
    for (const url of list.sort((a, b) => triedAt(a) - triedAt(b))) {
      for (let again = true; again && Date.now() < until; ) {
        let last;
        const { found, height } = await lookAt(url, get, (said) => (last = said));
        count[found]++;
        if (found !== "plays") answers[`${found} ${last}`] = (answers[`${found} ${last}`] || 0) + 1;
        again = found === "busy";
        if (again) {
          // The same one again, once the service has calmed down.
          await nap(pause * 4);
          continue;
        }
        const [fails = 0, , , was = 0] = known(plays, url) || [];
        plays[addressKey(url)] = [found === "plays" ? 0 : found === "gone" ? fails + 1 : fails, Date.now(), found, height || was];
        if (wait) await nap(wait);
      }
      if (Date.now() >= until) return;
    }
  };
  await Promise.all([lane(urls.filter((url) => SHARED.test(url)), pause), lane(urls.filter((url) => !SHARED.test(url)), 0)]);
  memory.set(KEY, plays, KEEP_SECONDS);
  held = plays;
  heldAt = Date.now();
  const names = (test) => free.filter(test).map((c) => c.name);
  return {
    ...count, answers, addresses: urls.length, triedAddresses: urls.filter(triedAt).length, tried: free.filter((c) => c.urls.some(triedAt)).length, of: free.length,
    failed: names((c) => c.urls.every((url) => known(plays, url)?.[0])),
    unsureOf: names((c) => c.urls.some(triedAt) && !c.urls.some((url) => didPlay(plays, url)) && c.urls.some((url) => known(plays, url)?.[2] === "unsure")),
    left: live.channels.length - playable(live, plays).channels.length,
  };
}
