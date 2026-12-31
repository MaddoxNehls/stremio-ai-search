/**
 * Vercel's Runtime Cache: survives restarts and deployments and is shared by
 * every instance in the region. It is free on Hobby, may forget anything at any
 * time, and does not exist outside Vercel, so every call is optional.
 */
const READ_MS = 250;

export function openMemory() {
  // The same per-request handle that @vercel/functions' getCache() uses.
  const context = globalThis[Symbol.for("@vercel/request-context")]?.get?.() || {};
  const store = context.cache;
  if (!store) return { available: false, get: async () => undefined, set() {}, later() {} };
  return {
    available: true,
    async get(key, waitMs = READ_MS) {
      let timer;
      try {
        const late = new Promise((resolve) => (timer = setTimeout(resolve, waitMs)));
        return (await Promise.race([store.get(key), late])) ?? undefined;
      } catch {
        return undefined;
      } finally {
        clearTimeout(timer);
      }
    },
    /** Saved after the response is sent, so it never costs the viewer time. */
    set(key, value, ttlSeconds) {
      const saved = Promise.resolve()
        .then(() => store.set(key, value, { ttl: ttlSeconds, name: key.split(":")[0], tags: ["ai-search"] }))
        .catch(() => {});
      context.waitUntil?.(saved);
    },
    /** Lets work go on after the response. */
    later: (work) => context.waitUntil?.(work),
  };
}
