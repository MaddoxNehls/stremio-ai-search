import { createHash, randomBytes, randomInt } from "node:crypto";
import { LruCache } from "./cache.js";

/**
 * Connects a TV without typing the long link on it. The TV shows a short code,
 * the phone page sends its own link for that code, and the TV fetches it once
 * with a secret only it knows.
 */
const LIFE_SECONDS = 600;
const WAIT_MS = 1500;
const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // nothing that looks like something else on a TV
const local = new LruCache({ max: 200, ttlMs: LIFE_SECONDS * 1000 });

const hash = (secret) => createHash("sha256").update(secret).digest("base64url").slice(0, 32);
const read = async (key, memory) => local.get(key) ?? (await memory.get(key, WAIT_MS)) ?? undefined;
const write = (key, value, memory, seconds = LIFE_SECONDS) => {
  local.set(key, value);
  memory.set(key, value, seconds);
};

export function startPairing(memory) {
  const code = Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
  const secret = randomBytes(24).toString("base64url");
  write(`pair:${code}`, hash(secret), memory);
  return { code, secret, seconds: LIFE_SECONDS };
}

/** From the phone. False when no TV shows this code. */
export async function finishPairing({ code, token, memory }) {
  const clean = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.length !== 6) return false;
  const tv = await read(`pair:${clean}`, memory);
  if (!tv) return false;
  write(`paired:${tv}`, token, memory);
  write(`pair:${clean}`, "", memory, 1);
  return true;
}

/** From the TV, every few seconds. */
export async function pairedLink({ secret, memory }) {
  if (!/^[\w-]{32}$/.test(secret || "")) return null;
  return (await read(`paired:${hash(secret)}`, memory)) || null;
}
