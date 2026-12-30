import { displayTitle, releaseDate } from "./tmdb.js";

const GENRE_NAMES = {
  28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime", 99: "Documentary", 18: "Drama",
  10751: "Family", 14: "Fantasy", 36: "History", 27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance",
  878: "Science Fiction", 10770: "TV Movie", 53: "Thriller", 10752: "War", 37: "Western", 10759: "Action & Adventure",
  10762: "Kids", 10763: "News", 10764: "Reality", 10765: "Sci-Fi & Fantasy", 10766: "Soap", 10767: "Talk",
  10768: "War & Politics",
};

export const genreNames = (item) =>
  (item.genres?.map((g) => g.name) || (item.genre_ids || []).map((id) => GENRE_NAMES[id])).filter(Boolean);

const SYSTEM = `You are the search engine inside a TV app. Someone typed a search with a remote; you decide what appears on screen.

OUTPUT, plain text only, no commentary, no markdown:
Line 1: one JSON object describing the search.
Every following line: one result, best first, as Title|Year or @number for a listed candidate.

LINE 1 FIELDS
"kind": exactly one of
  "title": they typed the name of one specific film or show
  "franchise": they want a series of connected titles
  "person": they want the work of the named actor, director or writer
  "discover": anything else (theme, mood, genre, description, "like X")
"name": the correct title or franchise name (kind title or franchise)
"people": array of full names (kind person)
"role": "actor", "director" or "writer" (kind person)
"narrowed": true if a person search has an extra condition beyond the name, such as a genre or mood
"like": the title they want something similar to, if any
"max_minutes", "min_minutes": only if they restrict the running time, such as "something short"
"from", "to": first and last release year, only if they restrict when titles were RELEASED. A story's setting is not a release date.
Omit fields that do not apply.

RESULTS
- Understand intent, not keywords. Fix typos. For a described plot, put the title they are trying to remember first.
- Every line must satisfy every condition in the search, including tone and how famous the title is. Never list a title twice.
- A full screen is welcome: broad searches deserve 40 or more lines, and a single title or described plot should be followed by 20 or more titles in the same spirit. But stop as soon as you would only be adding loose matches.
- Order by how glad this person would be to see it. The first ten matter most.
- After the obvious picks, range widely: lesser-known gems, other countries, other eras, unless the search rules them out. No more than two entries from one franchise unless they asked for it.
- title: that title first, then its sequels and prequels, then the closest matches in spirit. franchise: release order. person: best known first.
- like: never list the named title itself.
- Use the original release year and the title as listed on TMDB in English. List a title only if you are certain it exists; every line is checked and wrong ones are thrown away.`;

function describeCandidate(item, index) {
  const parts = [displayTitle(item), releaseDate(item).slice(0, 7), genreNames(item).slice(0, 3).join("/")];
  if ((item.vote_count || 0) >= 20) parts.push(item.vote_average.toFixed(1));
  const overview = (item.overview || "").replace(/\s+/g, " ").slice(0, 110);
  return `@${index + 1} ${parts.join(" | ")}${overview ? ` | ${overview}` : ""}`;
}

/**
 * Large searches are written by two requests at once: the first gives the best
 * answers, the second the ones a single list would reach last. That halves the
 * wait and gets past the titles every recommendation list repeats.
 */
const LANES = {
  best: "A second search is collecting deeper cuts at the same moment, so give only the strongest answers.",
  deeper:
    "Another search is already listing the 25 most obvious answers. Skip those and give the next ones: titles that satisfy every condition just as well but are named less often, including lesser-known, foreign and older or newer ones where the search allows. Being less known never excuses a loose match. Still write line 1.",
};

export function buildMessages({ analysis, type, count, today, candidates = [], taste, daily, lane, shown }) {
  const noun = type === "movie" ? "films" : "TV series";
  const { window } = analysis;
  const lines = [
    `Search: ${JSON.stringify(analysis.text)}`,
    `Today is ${today}. List only ${noun}. Up to ${count} results.`,
  ];
  if (window) {
    const verb = window.seasons ? "that aired new episodes" : window.upcoming ? "scheduled for release" : "first released";
    lines.push(`Only ${noun} ${verb} between ${window.from} and ${window.to}. Anything else will be removed.`);
  }
  const { length } = analysis;
  if (length) {
    const limits = [length.min && `at least ${length.min}`, length.max && `at most ${length.max}`].filter(Boolean).join(" and ");
    lines.push(`Only ${noun} with ${type === "movie" ? "a running time" : "episodes"} of ${limits} minutes. Anything else will be removed.`);
  }
  if (analysis.language) lines.push(`Only ${noun} whose original language is ${analysis.languageName}, unless this is the name of a specific title.`);
  if (analysis.excludeGenres.length) lines.push(`Never include: ${analysis.excludeGenres.join(", ")}.`);
  if (taste) lines.push(`This viewer's taste, for ordering and tie-breaks only; the search always wins: ${JSON.stringify(taste)}`);
  if (daily) lines.push(`This is a home screen row that changes daily. Favor variety over the usual picks. Variation seed: ${today}.`);
  if (lane) lines.push(LANES[lane]);
  if (shown?.length) {
    lines.push(
      `They have seen the first results and asked for more. Still write line 1, then give ONLY titles that are not in this list, best first. If the search names one title, give more in the same spirit. ALREADY SHOWN: ${shown.map((s) => `${s.name}${s.year ? ` (${s.year})` : ""}`).join("; ")}`
    );
  }
  if (candidates.length) {
    lines.push(
      "",
      `CANDIDATES. These are real and inside the date range, and may be newer than your knowledge. Pick every one that truly fits, by @number, skip those that do not, and add others only if you are certain of the title and date.`,
      ...candidates.map(describeCandidate)
    );
  }
  return [
    { role: "system", content: SYSTEM },
    { role: "user", content: lines.join("\n") },
  ];
}

/**
 * Incremental parser for the model's lines. Tolerates code fences, numbering,
 * bullets, <think> blocks and a header spread over several lines.
 */
export function createParser({ onHeader, onTitle, onCandidate }) {
  let thinking = false;
  let json = "";
  let seenHeader = false;
  const sendHeader = (header) => {
    if (seenHeader) return;
    seenHeader = true;
    onHeader(header);
  };

  return {
    line(raw) {
      let line = raw.trim();
      if (line.includes("<think>")) thinking = true;
      if (thinking) {
        if (!line.includes("</think>")) return;
        thinking = false;
        line = line.split("</think>").pop().trim();
      }
      if (!line || line.startsWith("```")) return;

      if (json || (!seenHeader && line.startsWith("{"))) {
        json += line;
        try {
          const header = JSON.parse(json);
          json = "";
          sendHeader(header && typeof header === "object" ? header : {});
          return;
        } catch {
          if (json.length < 1500 && !/^@?\d+$|\|\s*\d{4}$/.test(line)) return;
          json = "";
        }
      }

      const candidate = line.match(/^(?:[-*•]\s*)?@(\d{1,3})\b/);
      if (candidate) {
        sendHeader({});
        onCandidate(Number(candidate[1]) - 1);
        return;
      }
      const match = line.match(/^(.+?)\s*\|\s*\(?(\d{4})\b/) || line.match(/^(.+?)\s*\((\d{4})\)/);
      if (!match) return;
      const title = match[1].replace(/^(?:[-*•]|\d{1,3}[.)])\s+/, "").replace(/^["*_]+|["*_]+$/g, "").trim();
      if (!title) return;
      sendHeader({});
      onTitle(title, Number(match[2]));
    },
    end() {
      sendHeader({});
    },
  };
}
