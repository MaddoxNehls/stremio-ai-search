import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";

/**
 * All settings live, encrypted, inside the install URL, so there is no
 * database. A token is base64url(version | iv | auth tag | ciphertext).
 */
const VERSION = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_TOKEN_LENGTH = 6000;

export const LIMITS = {
  results: { min: 10, max: 100, default: 50 },
  timeout: { min: 5, max: 45, default: 12 },
  homeRows: 8,
};

export const PROVIDERS = {
  openrouter: { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  openai: { name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  gemini: { name: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  groq: { name: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  custom: { name: "Custom", baseUrl: "" },
};

export class ConfigError extends Error {}

function encryptionKey() {
  const secret = process.env.ENCRYPTION_KEY || "";
  if (secret.length < 32) {
    throw new ConfigError(
      "The server's ENCRYPTION_KEY is missing or shorter than 32 characters. Set it in the Vercel project's environment variables and redeploy."
    );
  }
  return createHash("sha256").update(secret).digest();
}

export function encryptConfig(config) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const plain = deflateRawSync(Buffer.from(JSON.stringify(config)));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** Returns the config, or null when the token is malformed, altered or from another key. */
export function decryptConfig(token) {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH || !/^[\w-]{40,}$/.test(token)) return null;
  const key = encryptionKey();
  try {
    const raw = Buffer.from(token, "base64url");
    if (raw[0] !== VERSION) return null;
    const tagStart = 1 + IV_BYTES;
    const bodyStart = tagStart + TAG_BYTES;
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(1, tagStart));
    decipher.setAuthTag(raw.subarray(tagStart, bodyStart));
    const plain = Buffer.concat([decipher.update(raw.subarray(bodyStart)), decipher.final()]);
    return JSON.parse(inflateRawSync(plain, { maxOutputLength: 100_000 }).toString());
  } catch {
    return null;
  }
}

const text = (value, max = 300) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function number(value, { min, max, default: fallback }) {
  const n = value === "" || value === null || value === undefined ? NaN : Number(value);
  return Number.isFinite(n) ? Math.round(Math.min(max, Math.max(min, n))) : fallback;
}

function jsonObject(value, label) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  const raw = text(value, 2000);
  if (!raw) return undefined;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError(`${label} must be valid JSON.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(`${label} must be a JSON object.`);
  }
  return parsed;
}

const PRIVATE_HOST =
  /^(localhost|.*\.(local|internal|localhost)|0\..*|10\..*|127\..*|169\.254\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\..*|\[.*\])$/i;

export function normalizeBaseUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("The AI base URL is not a valid URL.");
  }
  const allowLocal = process.env.ALLOW_LOCAL_AI === "1";
  if (url.username || url.password) throw new ConfigError("The AI base URL cannot contain a login.");
  if (url.protocol !== "https:" && !(allowLocal && url.protocol === "http:")) {
    throw new ConfigError("The AI base URL must start with https://.");
  }
  if (!allowLocal && PRIVATE_HOST.test(url.hostname)) {
    throw new ConfigError("The AI base URL must be a public address.");
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/chat\/completions$/, "");
  return `${url.origin}${path || "/v1"}`;
}

function posterPattern(raw) {
  const pattern = text(raw, 500);
  if (!pattern.startsWith("https://") || !pattern.includes("{imdb_id}")) {
    throw new ConfigError("The custom poster address must start with https:// and contain {imdb_id}.");
  }
  return pattern;
}

function homeRows(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((row) => ({
      title: text(row?.title, 60),
      query: text(row?.query, 300),
      type: ["movie", "series"].includes(row?.type) ? row.type : "movie",
    }))
    .filter((row) => row.query)
    .map((row) => ({ ...row, title: row.title || row.query.slice(0, 60) }))
    .slice(0, LIMITS.homeRows);
}

/** Validates untrusted input from the configure page into the stored shape. */
export function normalizeConfig(input = {}) {
  const ai = input.ai || {};
  const provider = PROVIDERS[ai.provider] ? ai.provider : "custom";
  const config = {
    ai: {
      provider,
      baseUrl: normalizeBaseUrl(provider === "custom" ? text(ai.baseUrl) : PROVIDERS[provider].baseUrl),
      key: text(ai.key, 500),
      model: text(ai.model, 200),
      fallbackModel: text(ai.fallbackModel, 200) || undefined,
      reasoning: ["auto", "none", "low", "medium", "high"].includes(ai.reasoning) ? ai.reasoning : "auto",
      temperature: number(ai.temperature === "" ? undefined : ai.temperature * 100, { min: 0, max: 200 }),
      maxTokens: number(ai.maxTokens, { min: 500, max: 64_000, default: 8000 }),
      fast: ai.fast !== false,
      headers: jsonObject(ai.headers, "Extra headers"),
      body: jsonObject(ai.body, "Extra request fields"),
    },
    tmdb: {
      key: text(input.tmdb?.key, 500),
      language: /^[a-z]{2}(-[A-Z]{2})?$/.test(input.tmdb?.language) ? input.tmdb.language : "en-US",
    },
    posters: { source: "tmdb" },
    results: number(input.results, LIMITS.results),
    timeout: number(input.timeout, LIMITS.timeout),
    adult: input.adult === true,
    taste: text(input.taste, 500) || undefined,
    home: homeRows(input.home),
  };
  if (config.ai.temperature !== undefined) config.ai.temperature /= 100;

  const posters = input.posters || {};
  if (posters.source === "rpdb" && text(posters.key)) {
    config.posters = {
      source: "rpdb",
      key: text(posters.key),
      style: /^[a-z-]{3,40}$/.test(posters.style) ? posters.style : "poster-default",
    };
  } else if (posters.source === "custom") {
    config.posters = { source: "custom", pattern: posterPattern(posters.pattern) };
  }

  if (!config.ai.model) throw new ConfigError("Choose an AI model.");
  if (!config.ai.key && process.env.ALLOW_LOCAL_AI !== "1") throw new ConfigError("Enter your AI provider key.");
  if (!config.tmdb.key) throw new ConfigError("Enter your TMDB key.");
  return config;
}

/** The config as the configure page may see it: which secrets are set, never their values. */
export function redactConfig(config) {
  return {
    ...config,
    ai: { ...config.ai, key: "", headers: undefined, hasKey: !!config.ai.key, hasHeaders: !!config.ai.headers },
    tmdb: { ...config.tmdb, key: "", hasKey: !!config.tmdb.key },
    posters: { ...config.posters, key: "", hasKey: !!config.posters.key },
  };
}

/**
 * Fills blank secrets from the install being edited. The AI key and headers are
 * reused only for the same address, so an install link cannot be used to send
 * the saved key somewhere else.
 */
export function mergeSavedSecrets(input, saved) {
  if (!saved) return input;
  const merged = structuredClone(input);
  merged.ai ||= {};
  merged.tmdb ||= {};
  merged.posters ||= {};
  if (!merged.tmdb.key) merged.tmdb.key = saved.tmdb.key;
  if (!merged.posters.key) merged.posters.key = saved.posters.key;
  const preset = PROVIDERS[merged.ai.provider]?.baseUrl;
  const target = normalizeBaseUrl(preset || merged.ai.baseUrl);
  if (target === saved.ai.baseUrl) {
    if (!merged.ai.key) merged.ai.key = saved.ai.key;
    if (!merged.ai.headers) merged.ai.headers = saved.ai.headers;
  }
  return merged;
}
