# AI Search for Stremio

A personal Stremio add-on. Describe what you feel like watching and get a full row of real titles, each one checked against TMDB. It runs on Vercel's free Hobby plan with no database and no npm dependencies, and is tuned for Stremio on Apple TV.

Based on [itcon-pty-au/stremio-ai-search](https://github.com/itcon-pty-au/stremio-ai-search) (MIT).

## Deploy

You need a [TMDB API key](https://www.themoviedb.org/settings/api) (free) and a key from an AI provider such as [OpenRouter](https://openrouter.ai/keys).

```bash
git clone https://github.com/MaddoxNehls/stremio-ai-search && cd stremio-ai-search
npx vercel link
openssl rand -hex 32 | npx vercel env add ENCRYPTION_KEY --environment production
npx vercel --prod
```

Or import the repository at [vercel.com/new](https://vercel.com/new) and add an `ENCRYPTION_KEY` environment variable of at least 32 random characters before deploying.

Then open `https://<your-project>.vercel.app/configure`, enter your keys, press **Test connections**, and create the install link. Use the production domain: Vercel puts a login in front of preview addresses, which Stremio cannot pass.

The install link has this form:

```
https://<your-project>.vercel.app/<encrypted-settings>/manifest.json
```

Your settings and keys are encrypted inside that link, so treat it like a password. Changing `ENCRYPTION_KEY` invalidates every link.

To change settings later, replace `/manifest.json` with `/configure` in your link. That creates a new link, so remove the old add-on from Stremio after installing it.

## Searching

| Type | You get |
| --- | --- |
| `inception` | That title first, then its series, then films in the same spirit |
| `james bond movies` | The franchise in release order |
| `denis villeneuve sci-fi` | Only titles they are really credited on |
| `new horror movies` | Only releases from the last 12 months |
| `90s thrillers`, `sci-fi since 2020`, `last 6 months` | Release dates enforced in code |
| `movies like coherence` | Similar titles, without the one you named |
| `mind-bending, no animation` | Excluded genres enforced in code |
| `movie where a man relives the same day in an alien war` | The film you are thinking of, then similar ones |

"New" means 12 months, "recent" means 24 months, and "in theaters" means 75 days.

## How a search works

1. **Read the query** (`src/query.js`): dates, language, excluded genres, movie or series. Runs locally, in under a millisecond.
2. **Ground it** (`src/tmdb.js`): for anything recent, fetch real releases inside the date range, by genre and keyword, and offer them to the model as numbered candidates.
3. **Stream the model** (`src/llm.js`, `src/prompt.js`): the first line classifies the search, and each line after it is one title.
4. **Verify while streaming** (`src/search.js`): every title is looked up as soon as its line arrives. Wrong names, wrong years, unreleased titles and anything outside the filters are dropped.
5. **Top up**: filmographies, franchises and simple filtered searches are completed from TMDB.
6. **Answer on time**: at the time limit you get what is ready. Vercel's CDN keeps finished answers for 3 days (6 hours for recent releases), so repeats are instant.

If the model is slow or down, the backup model takes over. If both fail, TMDB results are used where they can answer the search.

## Develop

```bash
cp .env.example .env    # then set ENCRYPTION_KEY
npm run dev             # http://127.0.0.1:7000/configure
npm test
npm run smoke -- https://<your-project>.vercel.app/<encrypted-settings>/manifest.json
```

The smoke test with an install link runs four real searches, which cost a fraction of a cent. For a local model such as Ollama, set `ALLOW_LOCAL_AI=1` and run the add-on locally.
