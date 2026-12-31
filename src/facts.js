/**
 * What the TV shows beside a title besides its description: scores, and the
 * one line for a big award. Awards come from Cinemeta, which needs no key.
 * Scores need a free MDBList key in MDBLIST_KEY (1000 titles a day); without
 * it, or while MDBList doesn't answer, there is only Cinemeta's IMDb score.
 */
const WEEK = 7 * 86_400;
const DAY = 86_400;
const WAIT_MS = 6000;

/** MDBList turns a title away now and then when several are asked at once. */
const again = (find) => find().catch(() => new Promise((r) => setTimeout(r, 400)).then(find));

async function read(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(WAIT_MS) });
  if (res.ok) return await res.json();
  await res.body?.cancel();
  // Unknown to them is an answer; anything else may be better later.
  if (res.status === 404) return {};
  throw new Error(`${new URL(url).hostname} answered ${res.status}`);
}

const BIG = [
  [/oscars?/, "oscar"], [/primetime emmys?/, "emmy"], [/golden globes?/, "globe"], [/bafta(?: \w+)* awards?|baftas?/, "bafta"],
];

/** "Won 7 Oscars. 370 wins & ..." as { award: "oscar", count: 7 }. Only wins, and only of the big ones. */
export function bigWin(awards) {
  const match = /^won (\d+) ([a-z ]+?)\./i.exec(`${awards || ""}.`);
  const award = match && BIG.find(([name]) => name.test(match[2].toLowerCase()))?.[1];
  return award ? { award, count: Number(match[1]) } : null;
}

const SOURCES = { imdb: ["imdb", 10], tomatoes: ["tomatoes", 100], tomatoesaudience: ["tomatoesAudience", 100], audience: ["tomatoesAudience", 100], popcorn: ["tomatoesAudience", 100], metacritic: ["metacritic", 100], letterboxd: ["letterboxd", 5] };

/** In the shape in which AIOStreams sends a title's scores. */
export function scoresFrom(data) {
  return (data?.ratings || []).flatMap(({ source, value }) => {
    const [name, scale] = SOURCES[String(source).toLowerCase()] || [];
    return name && typeof value === "number" && value > 0 && value <= scale ? [{ source: name, value, scale }] : [];
  });
}

export async function imdbOf(tmdb, video) {
  if (video.id.startsWith("tt")) return video.id;
  const ids = await tmdb.get(`/${video.type === "movie" ? "movie" : "tv"}/${video.id.slice(5)}/external_ids`);
  return ids.imdb_id || null;
}

export async function factsOf({ tmdb, memory, video, key = process.env.MDBLIST_KEY }) {
  if (!video) return { scores: [], win: null };
  const imdb = await imdbOf(tmdb, video);
  if (!imdb) return { scores: [], win: null, complete: true };
  const kept = async (name, seconds, find) => {
    const at = `${name}:${imdb}`;
    const known = await memory.get(at);
    if (known) return known;
    const found = await find();
    memory.set(at, found, seconds);
    return found;
  };
  const [win, scores] = await Promise.all([
    kept("award2", WEEK, async () => {
      const { meta } = await read(`https://v3-cinemeta.strem.io/meta/${video.type}/${imdb}.json`);
      return { win: bigWin(meta?.awards), imdb: Number(meta?.imdbRating) || null };
    }).catch(() => null),
    key
      ? kept("scores", DAY, async () => {
        const data = await again(() => read(`https://api.mdblist.com/imdb/${video.type === "movie" ? "movie" : "show"}/${imdb}?apikey=${encodeURIComponent(key)}`));
        return { list: scoresFrom(data) };
      }).catch(() => null)
      : null,
  ]);
  const imdbOnly = win?.imdb ? [{ source: "imdb", value: win.imdb, scale: 10 }] : [];
  return { scores: scores?.list?.length ? scores.list : imdbOnly, win: win?.win || null, complete: !!win && !!scores };
}
