export const VERSION = "2.13.0";

const SEARCH = [
  { type: "movie", id: "ai.search", name: "AI Search", extra: [{ name: "search", isRequired: true }] },
  { type: "series", id: "ai.search", name: "AI Search", extra: [{ name: "search", isRequired: true }] },
];

export function buildManifest(origin, config) {
  return {
    id: "community.ai-search.personal",
    version: VERSION,
    name: "AI Search",
    description: "Describe what you feel like watching, and ask questions about it from your phone while it plays.",
    logo: `${origin}/logo.png`,
    background: `${origin}/bg.jpg`,
    // Subtitles only say which video has started, for the phone page.
    resources: config ? ["catalog", { name: "subtitles", types: ["movie", "series"], idPrefixes: ["tt", "tmdb:"] }] : ["catalog"],
    types: ["movie", "series"],
    // Search catalogs never appear on the home screen; rows do only when the user adds them.
    catalogs: config
      ? [...SEARCH, ...config.home.map((row, i) => ({ type: row.type, id: `ai.home.${i}`, name: row.title }))]
      : [],
    behaviorHints: { configurable: true, configurationRequired: !config },
  };
}
