import { LruCache } from "./cache.js";

/**
 * Keeps a fault, such as a TV that asks the same thing over and over, from
 * spending money. People asking by hand stay far below these.
 */
const A_MINUTE = 10;
const A_DAY = 100;
const recent = new LruCache({ max: 500, ttlMs: 86_400_000 });

/** Counts a question. Resolves with a message to show instead when there were too many. */
export async function tooMany({ household, memory, now = Date.now(), minute = A_MINUTE, day: aDay = A_DAY }) {
  const day = Math.floor(now / 86_400_000);
  const key = `asked:${household}`;
  const saved = [recent.get(key), await memory.get(key)].filter((c) => c?.day === day).sort((a, b) => b.count - a.count)[0];
  const lately = (saved?.lately || []).filter((at) => now - at < 60_000);
  if (lately.length >= minute) return "That was a lot of questions at once. Wait a minute and ask again.";
  if ((saved?.count || 0) >= aDay) return `That's ${aDay} questions today, so asking is off until tomorrow to keep it cheap.`;
  const next = { day, count: (saved?.count || 0) + 1, lately: [...lately, now] };
  recent.set(key, next);
  memory.set(key, next, 86_400);
  return null;
}

/** What the key has spent, in dollars, as OpenRouter counts it. Null at other providers. */
export async function spentWith(ai, fetchKey = fetch) {
  if (!new URL(ai.baseUrl).hostname.endsWith("openrouter.ai")) return null;
  const res = await fetchKey(`${ai.baseUrl}/key`, { headers: { Authorization: `Bearer ${ai.key}` }, redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    await res.body?.cancel();
    return null;
  }
  const { data } = await res.json();
  const dollars = (n) => (typeof n === "number" && Number.isFinite(n) ? n : null);
  return { today: dollars(data?.usage_daily), month: dollars(data?.usage_monthly), left: dollars(data?.limit_remaining) };
}
