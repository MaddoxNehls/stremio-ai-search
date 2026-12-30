import { LruCache } from "./cache.js";
import { isSameTyping } from "./titles.js";

/**
 * Stremio on a TV searches again after nearly every letter and does not cancel
 * what it asked before. Without this, "wonder woman" is eleven AI searches, and
 * the last one waits behind the lookups of the ten nobody will see.
 *
 * A search is dropped as soon as a longer or shorter version of it arrives, and
 * the model is only called once the text has stood still for a moment.
 */
const RELATED_MS = 8000; // letters on a remote can be seconds apart
const PAUSE_MS = { first: 250, typing: 600, midWord: 1300 };
const latest = new LruCache({ max: 500, ttlMs: 60_000 });

export function follow({ id, wording, memory }) {
  const key = `typing:${id}`;
  const at = Date.now();
  const control = new AbortController();
  const isNewer = (other) => other && other.at > at && isSameTyping(other.wording, wording);
  const isEarlier = (other) => other && other.at <= at && at - other.at < RELATED_MS && isSameTyping(other.wording, wording);

  const before = latest.get(key);
  let typing = isEarlier(before);
  if (typing) before.control.abort();
  latest.set(key, { wording, at, control });
  // The next letter may reach another instance, so the note is shared as well.
  const elsewhere = memory.get(key).then((note) => (typing ||= isEarlier(note)));
  memory.set(key, { wording, at }, 60);

  return {
    signal: control.signal,
    /** Resolves once the text has stood still; aborts the search if it has not. */
    async pause(midWord) {
      await elsewhere;
      const wait = midWord ? PAUSE_MS.midWord : typing ? PAUSE_MS.typing : PAUSE_MS.first;
      const left = at + wait - Date.now();
      if (left > 0) await new Promise((resolve) => setTimeout(resolve, left));
      if (!control.signal.aborted && isNewer(await memory.get(key))) control.abort();
    },
  };
}
