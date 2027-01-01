import { analyzeQueryLanguage, LANGUAGES, tokenizeQuery } from "./language.js";
import { isRecencyQuery } from "./recency.js";

/**
 * Instant, local reading of a search. It extracts only what code must enforce
 * (dates, language, excluded genres, movie or series). Meaning is left to the model.
 */

// TMDB genre ids. An empty tv list means TMDB has no such TV genre.
export const GENRES = {
  action: { re: /\baction\b/, movie: [28], tv: [10759] },
  adventure: { re: /\badventures?\b/, movie: [12], tv: [10759] },
  animation: { re: /\b(animation|animated|cartoons?|anime)\b/, movie: [16], tv: [16] },
  comedy: { re: /\b(comedy|comedies|sitcoms?)\b/, movie: [35], tv: [35] },
  romcom: { re: /\b(rom-?coms?|romantic comed(y|ies))\b/, movie: [35, 10749], tv: [35] },
  crime: { re: /\bcrime\b/, movie: [80], tv: [80] },
  documentary: { re: /\b(documentary|documentaries|docs|docuseries)\b/, movie: [99], tv: [99] },
  drama: { re: /\bdramas?\b/, movie: [18], tv: [18] },
  family: { re: /\bfamily\b/, movie: [10751], tv: [10751] },
  fantasy: { re: /\bfantasy\b/, movie: [14], tv: [10765] },
  history: { re: /\b(history|historical)\b/, movie: [36], tv: [] },
  horror: { re: /\b(horrors?|scary)\b/, movie: [27], tv: [] },
  kids: { re: /\b(kids?|children'?s?)\b/, movie: [10751], tv: [10762] },
  music: { re: /\b(musicals?|concerts?)\b/, movie: [10402], tv: [] },
  mystery: { re: /\b(mystery|mysteries|whodunn?its?)\b/, movie: [9648], tv: [9648] },
  reality: { re: /\breality\b/, movie: [], tv: [10764] },
  romance: { re: /\b(romance|romances|romantic)\b/, movie: [10749], tv: [] },
  scifi: { re: /\b(sci-? ?fi|science fiction)\b/, movie: [878], tv: [10765] },
  thriller: { re: /\bthrillers?\b/, movie: [53], tv: [] },
  war: { re: /\bwar\b/, movie: [10752], tv: [10768] },
  western: { re: /\bwesterns?\b/, movie: [37], tv: [37] },
};

const MOVIE_WORDS = /\b(movies?|films?|flicks?|peliculas?|pelis?|filmes?)\b/;
const SERIES_WORDS = /\b(tv|t\.v\.?|tv-?shows?|television|shows|series|sitcoms?|mini-?series|docuseries|k-?dramas?|telenovelas?|seasons?|tv show)\b/;
// A single "show" is also a verb ("show me") and part of film titles ("The Truman
// Show"), so it needs a neighbor that makes it a kind of program.
const ONE_SHOW =
  /\b(?:kids?|children'?s?|family|cartoon|animated|anime|good|great|best|funny|new|old|scary|crime|comedy|drama|reality|cooking|game|a|an|some) show\b(?! (?:me|us)\b)|\bshow (?:about|where|like|to watch|for|set in)\b/;
const NEGATION = /\b(?:no|not(?! (?:too|so|very|that|just|only)\b)|without|except|excluding|exclude|non|minus)[ -]+(?:any |the )?([a-z' -]+?)(?=$|[,.;]| but | and (?!sci)| or )/g;
const NEW_PLACES = /\bnew (york|zealand|orleans|jersey|mexico|england|delhi|wave|world|girl|age|testament|hope|year'?s?)\b/g;
const NEXT_NOUN =
  /\bnew(?: [a-z'-]+){0,3} (movies?|films?|flicks?|shows?|series|releases?|seasons?|episodes?|documentar(?:y|ies)|thrillers?|comed(?:y|ies)|horrors?|dramas?|romances?|anime|sitcoms?|sci-?fi|westerns?|romcoms?|animation|fantasy|action)\b/;
const NOT_RELEASE = /\b(set|takes? place|taking place|happen(?:s|ing)?|about|based|centered|focused|during)( (in|on|around|during))?( the)?( early| mid| late)?[ -]*$/;
/** "Movies coming out this summer" are still to come; "a movie about coming out" is a theme. */
const COMING_OUT = /\b(?:movies?|films?|shows?|series|seasons?|what(?:'?s| is)?|anything|something|stuff|that(?:'s| are| is)?)(?: [a-z'-]+){0,3} (?<!\babout )(?:coming|come|comes) out\b(?! of\b| stor)/;
const EARLY_MS = 75 * 86_400_000; // before it a year has hardly any titles of its own
const NUMBER_WORDS = { a: 1, one: 1, two: 2, couple: 2, three: 3, few: 3, four: 4, five: 5, six: 6, ten: 10 };
const DECADE_WORDS = { twenties: 1920, thirties: 1930, forties: 1940, fifties: 1950, sixties: 1960, seventies: 1970, eighties: 1980, nineties: 1990 };

const STOPWORDS = new Set(
  ("a an the of in on at to for from with and or by is are was be been that which who what whats some any all me my i we us you " +
    "find show give get want need watch see suggest recommend recommendation recommendations looking search please something stuff things " +
    "good great best top better must really very most favorite favourite popular trending rated highly acclaimed quality classic " +
    "movie movies film films flick flicks show shows series tv television season seasons episode episodes sitcom sitcoms miniseries docuseries " +
    "new newest latest recent recently just released release releases out now playing theaters theatres cinemas cinema upcoming coming soon " +
    "year years month months week weeks last past this few couple since after before between until early late mid era decade " +
    "runtime length long short quick minute minutes hour hours " +
    "pelicula peliculas serie filme filmes de del la el los las en").split(" ")
);

export function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** Comparison key for titles: "Spider-Man: No Way Home" and "spider man no way home" match. */
export function titleKey(value) {
  return normalizeText(value)
    .replace(/&/g, " and ")
    .replace(/['.]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/^(the|a|an) /, "")
    .trim();
}

/** Same title, also when words are joined: "spiderman" is "Spider-Man". */
export const sameKey = (a, b) => !!a && a.replaceAll(" ", "") === b.replaceAll(" ", "");

export const isoDate = (date) => date.toISOString().slice(0, 10);

function shift(now, { days = 0, months = 0, years = 0 }) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months + years * 12);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay) + days);
  return isoDate(d);
}

/**
 * The release window a query asks for: { from, to, label, fresh, upcoming }, or
 * null. `fresh` marks windows a model's training data may not cover.
 */
export function parseWindow(q, now, original = q) {
  const today = isoDate(now);
  const year = now.getUTCFullYear();
  const recent = (offset, label, extra) => ({ from: shift(now, offset), to: today, label, fresh: true, ...extra });
  const span = (from, to, label) => {
    const start = `${from}-01-01`;
    const end = `${to}-12-31`;
    return { from: start, to: end < today ? end : today, label, fresh: to >= year - 1 };
  };
  const early = now - Date.UTC(year, 0, 1) < EARLY_MS;
  const ahead = (to, label) => ({ from: shift(now, { days: 1 }), to, label, fresh: true, upcoming: true });
  const isRelease = (index) => !NOT_RELEASE.test(q.slice(0, index));

  if (/\b(upcoming|coming soon|unreleased|not yet released)\b/.test(q)) {
    return { from: shift(now, { days: 1 }), to: shift(now, { months: 18 }), label: "upcoming", fresh: true, upcoming: true };
  }
  if (COMING_OUT.test(q)) {
    const named = Number(q.match(/\b(20\d{2})\b/)?.[1]) || (/\bnext year\b/.test(q) ? year + 1 : /\bthis year\b/.test(q) ? year : 0);
    if (named > year && named <= year + 2) return { from: `${named}-01-01`, to: `${named}-12-31`, label: String(named), fresh: true, upcoming: true };
    if (named === year && today < `${year}-12-31`) return ahead(`${year}-12-31`, "this year");
    const within = /\b(?:this|next) (week|month)\b/.exec(q);
    if (within) return ahead(shift(now, { days: (within[1] === "week" ? 7 : 31) * (within[0].startsWith("next") ? 2 : 1) }), within[0]);
    if (!named && !/\b(last|past|previous|since|after|before|recently|just|19\d\d|20\d\d|\d0'?s)\b/.test(q)) return ahead(shift(now, { months: 18 }), "coming out");
  }
  if (/\b(in|at) (the )?(theat(er|re)s|cinemas?)\b|\bnow playing\b/.test(q)) {
    return recent({ days: -75 }, "in theaters", { theaters: true });
  }

  let m = q.match(/\b(?:last|past|previous) (\d{1,2}|a|one|two|couple(?: of)?|three|few|four|five|six|ten) (day|week|month|year)s?\b/);
  if (m) {
    const n = Number(m[1]) || NUMBER_WORDS[m[1].replace(" of", "")];
    const offset = { day: { days: -n }, week: { days: -7 * n }, month: { months: -n }, year: { years: -n } }[m[2]];
    return recent(offset, m[0]);
  }
  if (/\b(this|past|last) week\b/.test(q)) return recent({ days: -10 }, "this week");
  if (/\b(this|past) month\b/.test(q)) return recent({ days: -31 }, "this month");
  if (/\blast month\b/.test(q)) return recent({ days: -62 }, "last month");
  if (/\bthis year\b/.test(q)) return early ? recent({ days: -90 }, "this year") : span(year, year, "this year");
  if (/\blast year\b/.test(q)) return span(year - 1, year - 1, "last year");
  if (/\bpast year\b/.test(q)) return recent({ years: -1 }, "past year");

  m = q.match(/\b(?:between |from )?((?:19|20)\d{2})(?: ?- ?| to | and | until )((?:19|20)\d{2})\b/);
  if (m && isRelease(m.index) && m[1] <= m[2]) return span(+m[1], +m[2], `${m[1]} to ${m[2]}`);

  m = q.match(/\b(since|after|newer than|post|before|older than|pre|until)[ -]((?:19|20)\d{2})\b/);
  if (m && isRelease(m.index)) {
    const y = Number(m[2]);
    if (m[1] === "since") return span(y, year, m[0]);
    if (["after", "newer than", "post"].includes(m[1])) return span(y + 1, year, m[0]);
    return span(1880, m[1] === "until" ? y : y - 1, m[0]);
  }

  m = q.match(/(?:\b(early|mid|late)[ -])?(?:'|\b)((?:19|20)?\d0)'?s\b/) || q.match(/(?:\b(early|mid|late)[ -])?\b(twenties|thirties|forties|fifties|sixties|seventies|eighties|nineties)\b/);
  if (m && isRelease(m.index)) {
    let start = DECADE_WORDS[m[2]] ?? Number(m[2]);
    if (start < 100) start += start <= 20 ? 2000 : 1900;
    const [a, b] = { early: [0, 3], mid: [3, 7], late: [6, 9] }[m[1]] || [0, 9];
    return span(start + a, start + b, m[0].trim());
  }

  m = q.match(/\b(19\d{2}|20\d{2})\b/);
  if (m && isRelease(m.index) && Number(m[1]) <= year + 2) {
    const y = Number(m[1]);
    const introduced = /\b(in|from|of|released|year)( the year)? $/.test(q.slice(0, m.index));
    const hasNoun = MOVIE_WORDS.test(q) || SERIES_WORDS.test(q) || Object.values(GENRES).some((g) => g.re.test(q));
    if (introduced || hasNoun) {
      if (y > year || (y === year && early)) return { from: `${y}-01-01`, to: `${y}-12-31`, label: String(y), fresh: true, upcoming: true };
      return span(y, y, String(y));
    }
  }

  if (/\b(latest|newest|brand new|just (released|came out|dropped)|new releases?)\b/.test(q)) return recent({ years: -1 }, "new");
  if (/\brecent(ly)?\b/.test(q)) return recent({ years: -2 }, "recent");
  const withoutPlaces = q.replace(NEW_PLACES, "");
  if (NEXT_NOUN.test(withoutPlaces) || /^new$/.test(q)) return recent({ years: -1 }, "new");
  if (/[^\x00-\x7f]/.test(original) || /\b(estrenos?|recientes?|nuev[oa]s?|ultim[oa]s?|lancamentos?|novos?|nouveau|nouvelles?|recents?)\b/.test(q)) {
    if (isRecencyQuery(original)) return recent({ years: -1 }, "new");
  }
  return null;
}

const AMOUNT = String.raw`(\d{1,3}(?:\.\d)?|an?|one|two|three|four)`;
const TIME = String.raw`(?:${AMOUNT} ?(minutes?|mins?|m|hours?|hrs?|h)(?: ?(?:and )?(a half|\d{1,2})(?: ?(?:minutes?|mins?|m))?)?)\b(?! to )`;
const AT_MOST = new RegExp(String.raw`\b(?:that(?:'s| is| are)? |with a (?:runtime|running time) (?:of )?)?(?:under|below|less than|shorter than|no longer than|no more than|not longer than|at most|up to|within|max(?:imum)?(?: of)?) ${TIME}(?: long)?`);
const OR_LESS = new RegExp(String.raw`\b${TIME} (?:or (?:less|under|shorter)|max(?:imum)?|tops)\b`);
const AT_LEAST = new RegExp(String.raw`\b(?:that(?:'s| is| are)? )?(?:over|above|more than|longer than|at least|min(?:imum)?(?: of)?) ${TIME}(?: long)?`);
const OR_MORE = new RegExp(String.raw`\b${TIME} (?:or (?:more|longer)|plus)\b`);
const ABOUT = new RegExp(String.raw`\b(?:about |around |roughly )?${AMOUNT}[ -](minute|min|hour|hr)()(?: long)?(?= (?:[a-z'-]+ ){0,2}(?:movies?|films?|flicks?|episodes?|shows?|comed(?:y|ies)|thrillers?|horrors?)\b)`);

function minutesOf([, amount, unit, extra]) {
  const n = Number(amount) || NUMBER_WORDS[amount] || 1;
  if (unit.startsWith("m")) return Math.round(n);
  return Math.round(n * 60 + (extra === "a half" ? 30 : Number(extra) || 0));
}

/**
 * The running time a query asks for: { min, max, phrase } in minutes, or null.
 * For series it means the length of an episode.
 */
export function parseLength(q) {
  let m = q.match(AT_MOST) || q.match(OR_LESS);
  if (m) {
    const max = minutesOf(m);
    // "Under 90 minutes" is a request for a short feature, not for short films.
    return max >= 15 ? { min: max >= 60 ? 40 : 0, max, phrase: m[0] } : null;
  }
  m = q.match(AT_LEAST) || q.match(OR_MORE);
  if (m) return { min: minutesOf(m), max: null, phrase: m[0] };
  m = q.match(ABOUT);
  if (m) {
    const n = minutesOf(m);
    if (n > 300) return null;
    return { min: Math.round(n * 0.85), max: Math.round(n * 1.12), phrase: m[0] };
  }
  m = q.match(/\bshort films?\b/);
  if (m) return { min: 0, max: 40, phrase: "short" };
  m = q.match(/(?<!\bbig )\b(?:short|quick)(?= (?:[a-z'-]+ )?(?:movies?|flicks?)\b)/);
  if (m) return { min: 40, max: 95, phrase: m[0] };
  m = q.match(/\b(?:long|lengthy)(?= (?:[a-z'-]+ )?(?:movies?|films?|flicks?)\b)/);
  return m ? { min: 150, max: null, phrase: m[0] } : null;
}

function matchGenres(text) {
  return Object.keys(GENRES).filter((key) => GENRES[key].re.test(text));
}

export function analyzeQuery(raw, now = new Date()) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const whole = normalizeText(text);
  const length = parseLength(whole);
  const q = length ? whole.replace(length.phrase, " ").replace(/\s+/g, " ").trim() : whole;

  const excludedPhrases = [...q.matchAll(NEGATION)].map((m) => m[1]);
  const excludeGenres = [...new Set(excludedPhrases.flatMap(matchGenres))];
  const positive = q.replace(NEGATION, (all, phrase) => (matchGenres(phrase).length ? " " : all));

  const like = positive.match(/\b(?:(?:movies?|films?|shows?|series|something|anything|stuff) like|similar to|in the (?:style|vein) of|reminds? me of) (.+)$/)?.[1]?.trim() || null;
  const subject = like ? positive.slice(0, positive.length - like.length) : positive;

  const isMovie = MOVIE_WORDS.test(subject);
  const isSeries = SERIES_WORDS.test(subject) || ONE_SHOW.test(subject);
  let genres = matchGenres(subject).filter((g) => !excludeGenres.includes(g));
  if (genres.includes("romcom")) genres = genres.filter((g) => g !== "comedy" && g !== "romance");

  const window = parseWindow(subject, now, text);
  // "new seasons" is about returning shows, not shows that premiered recently.
  if (window && /\b(new|latest|recent) seasons?\b/.test(subject)) window.seasons = true;

  const language = analyzeQueryLanguage(like ? subject : text);

  // What is left once every enforced part is removed is the theme. An empty
  // theme means TMDB's own filters answer the query completely.
  let rest = subject;
  for (const key of [...genres, ...excludeGenres]) rest = rest.replace(new RegExp(GENRES[key].re, "g"), " ");
  if (window?.label) rest = rest.replace(window.label, " ");
  const theme = tokenizeQuery(rest).filter(
    (t) => !STOPWORDS.has(t) && !/^\d+s?$/.test(t) && !(language?.strong && t === language.alias)
  );

  return {
    text,
    key: titleKey(text),
    // A running time without any mention of shows means a film.
    only: isMovie === isSeries ? (length && !isSeries ? "movie" : null) : isMovie ? "movie" : "series",
    window,
    length,
    genres,
    excludeGenres,
    language: language?.strong ? language.code : null,
    languageName: language ? LANGUAGES[language.code].name : null,
    like,
    theme: like ? ["like"] : theme,
  };
}
