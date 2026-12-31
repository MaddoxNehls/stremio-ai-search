import { randomInt } from "node:crypto";

/**
 * "This is broken", said at the TV: what the app was doing is kept under a
 * few words that are easy to pass on. No addresses, keys or names of files' owners.
 */
const KEEP_SECONDS = 30 * 86_400;
const MAX = 20_000;
const WORDS = "amber apple arrow autumn bamboo beacon birch bronze candle canyon cedar cherry cloud clover copper coral cotton crystal desert dolphin eagle ember falcon feather fern forest garden ginger glacier harbor hazel honey indigo island ivory jasmine jungle lantern lemon lily lunar magnet maple marble meadow melon mint moss nectar ocean olive orchid otter panda pearl pepper planet plum prairie quartz rabbit raven river robin ruby saddle saffron salmon shadow silver sparrow spruce summit sunset thunder tiger topaz tulip tundra turtle velvet violet walnut willow winter".split(" ");

const pick = () => WORDS[randomInt(WORDS.length)];

/** Without links, as a video's address holds private keys. */
export const withoutSecrets = (text) =>
  text.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)\]]+/gi, (link) => {
    try {
      return `[link ${new URL(link).hostname.replace(/^\d+(\.\d+){3}$/, "ip")}]`;
    } catch {
      return "[link]";
    }
  }).replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "[ip]").replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[mail]").replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[key]");

export function saveReport({ text, memory, now = new Date() }) {
  const code = [pick(), pick(), pick()].join("-");
  memory.set(`report:${code}`, { at: now.toISOString(), text: withoutSecrets(String(text)).slice(0, MAX) }, KEEP_SECONDS);
  return code;
}

export const readReport = (code, memory) => (/^[a-z]+-[a-z]+-[a-z]+$/.test(code) ? memory.get(`report:${code}`, 1500) : undefined);
