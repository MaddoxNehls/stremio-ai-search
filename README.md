# AI Search for Stremio

A personal Stremio add-on. Describe what you feel like watching and get a full row of real titles, each one checked against TMDB. It runs on Vercel's free Hobby plan with no database and no npm dependencies, and is tuned for Stremio on Apple TV.

Based on [itcon-pty-au/stremio-ai-search](https://github.com/itcon-pty-au/stremio-ai-search) (MIT).

## Deploy

You need a [TMDB API key](https://www.themoviedb.org/settings/api) (free) and a key from an AI provider such as [OpenRouter](https://openrouter.ai/keys).

1. Open [vercel.com/new](https://vercel.com/new), sign in with GitHub and import this repository. Leave the build settings alone.
2. Under **Environment Variables**, add `ENCRYPTION_KEY` with at least 32 random characters. A password manager can generate one.
3. Press **Deploy**.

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
| `inception`, `harry potter` | The title or series, then similar films. Answered from TMDB alone: no AI, no cost |
| `james bond movies` | The franchise in release order |
| `denis villeneuve sci-fi` | Only titles they are really credited on |
| `new horror movies` | Only releases from the last 12 months |
| `90s thrillers`, `sci-fi since 2020`, `last 6 months` | Release dates enforced in code |
| `movies like coherence` | Similar titles, without the one you named |
| `mind-bending, no animation` | Excluded genres enforced in code |
| `comedies under 90 minutes`, `short horror movies` | Real running times checked in code |
| `movie where a man relives the same day in an alien war` | The film you are thinking of, then similar ones |

"New" means 12 months, "recent" means 24 months, and "in theaters" means 75 days.

## Questions about what's playing

Replace `/manifest.json` with `/ask` in your install link and open it on a phone. The page shows what the TV is playing, its cast, and where each face is known from, and answers questions about it. Use **Share, Add to Home Screen** to keep it as an app.

- **It knows the title by itself.** Players ask subtitle add-ons for subtitles when a video starts, and that request names the movie or episode. The add-on takes note of it and returns no subtitles. The note lives in Vercel's Runtime Cache for up to 7 days.
- **On the TV too.** A player can ask the same questions (`POST /{link}/ask/question`) and add the minute it is at and the last lines of dialogue, so "what did he just say?" works. It gets its link through a 6-character code (`src/pair.js`): the TV shows it, and you type it at `/tv` on a computer, or under **Connect TV** on the phone page.
- **As a remote control.** When the player also sends what it can do (`player`) and the whole timed dialogue (`script`), the answer can be a line like `{"do":[{"a":"seek","to":2100}]}`: jump to a minute or to a scene you describe, subtitles, audio, speed, episodes and so on (`src/control.js`). The server only passes on what that player said it can do. Later dialogue is used to find a moment, never to answer a question, so nothing gets spoiled.
- **The app can tell it more, and it can change more.** An app that sends its build, the facts it knows about the playing file, a still and its settings gets answers about them, and may be told to forget, restore, mark or favorite a title, or to change one of the settings it named (`src/control.js`). The app carries these out itself; the add-on changes nothing.
- **It looks things up.** Before it answers, the model can ask for facts from TMDB (titles, best and worst episodes, people, films that fit), today's charts, the Live TV guide and the games (`src/lookup.js`), and it can search the web. Up to three rounds, each at most 7 seconds.
- **Spoilers.** In the player, nothing that happens later in the title that plays is given away, unless the viewer asks for it or has seen it. Everything else is answered plainly.
- **More results and extra scenes.** `POST /{link}/ask/more` finds more titles for a search and leaves out the ones already shown. `GET /{link}/ask/credits` says whether a film has a scene during or after its credits, from TMDB's keywords. `GET /app/tv` names the newest file of the TV app.
- **No spoilers** unless the button is turned off. Second identities in the credits are hidden, and the model may only discuss earlier episodes.
- **Model.** On OpenRouter it uses `openai/gpt-6-luna`, which thinks for a moment first (reasoning "low"). Without that it gives twists away. In a comparison of 26 questions about 14 films and shows it then kept every twist to itself, for a tenth of the price of a large model. It may search the web through Parallel's `turbo` mode, for 0.1 cent a search. It uses OpenAI's quick line (`openai/fast`), so an answer usually begins within half a second. Other providers use the model from your settings, without web search.

## How a search works

1. **Read the query** (`src/query.js`): dates, language, excluded genres, movie or series. Runs locally, in under a millisecond.
2. **Recognize titles** (`src/titles.js`): the name of a well-known film or series is answered straight from TMDB.
3. **Wait for the typing to stop** (`src/typing.js`): Stremio on a TV searches again on almost every letter. A search is dropped as soon as a longer version of it arrives, and the AI is only called once the text has stood still for a moment.
4. **Ground it** (`src/tmdb.js`): for anything recent, fetch real releases inside the date range, by genre and keyword, and offer them to the model as numbered candidates.
5. **Stream the model** (`src/llm.js`, `src/prompt.js`): the first line classifies the search, and each line after it is one title. Big searches are split into two simultaneous requests, one for the best answers and one for deeper cuts, which cuts the wait and widens the list.
6. **Verify while streaming** (`src/search.js`): every title is looked up as soon as its line arrives. Wrong names, wrong years, unreleased titles and anything outside the filters are dropped.
7. **Top up**: filmographies, franchises and simple filtered searches are completed from TMDB.
8. **Answer on time**: at the time limit you get what is ready. Vercel's CDN keeps finished answers for 3 days (6 hours for recent releases), so repeats are instant. Titles that were checked before are remembered in Vercel's Runtime Cache, so later searches need fewer lookups.

If the model is down, or silent for 3 seconds, the backup model starts too and the first to answer is used. If both fail, TMDB results are used where they can answer the search.

## Develop

```bash
cp .env.example .env    # then set ENCRYPTION_KEY
npm run dev             # http://127.0.0.1:7000/configure
npm test
npm run smoke -- https://<your-project>.vercel.app/<encrypted-settings>/manifest.json
```

The smoke test with an install link runs four real searches, which cost a fraction of a cent. For a local model such as Ollama, set `ALLOW_LOCAL_AI=1` and run the add-on locally.
