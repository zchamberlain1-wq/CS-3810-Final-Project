# Skim

A search engine built on the SEAN stack: **S**QLite + **E**xpress + **A**ngular + **N**ode.

## Structure

```
Search Engine/
├── SPEC.md              project specification
├── CLAUDE.md            build order (one step at a time)
├── frontend/            Angular 22 app (3 pages)
│   ├── src/app/
│   │   ├── app.ts           app shell + backend connection indicator
│   │   ├── app.routes.ts    routing table
│   │   └── pages/
│   │       ├── landing.ts   /        landing page
│   │       ├── search.ts    /search  results page
│   │       └── stats.ts     /stats   usage statistics
│   └── proxy.conf.json  dev proxy: /api -> localhost:3000
└── backend/             Express 5 API
    └── src/
        ├── server.js    HTTP server, /api/health
        └── db.js        SQLite init (node:sqlite, no native build)
```

## Running with Docker

The whole app runs as a single container — Angular is compiled to static files
at image build time and Express serves them, so there is one port and no CORS.

```sh
docker compose up -d --build      # build and start
```

Open **http://localhost:3000**. That is the whole site: landing page, results
page, statistics page, and the API.

```sh
docker compose logs -f        # watch logs
docker compose down           # stop (database volume is kept)
docker compose down -v        # stop and delete the database
```

### How it works

Three-stage build, so compilers and dev dependencies never reach the final image:

| Stage             | Does                                             |
| ----------------- | ------------------------------------------------ |
| `frontend-build`  | `npm ci` + `ng build` → static files             |
| `backend-deps`    | `npm ci --omit=dev` → production `node_modules`  |
| `runtime`         | Node 24 Alpine, `node:src`, static files, no npm |

The final image runs as the non-root `node` user and includes a `HEALTHCHECK`,
so `docker ps` shows `healthy` when the app is genuinely serving — and
`docker compose up` respects it.

### Database persistence

SQLite lives on the named volume `skim-data`, mounted at `/app/data`. Data
survives `docker compose down` and rebuilds; only `down -v` erases it.

Because the container runs as uid 1000, a bind mount or `tmpfs` placed at
`/app/data` must be writable by that uid. If you see
`unable to open database file`, that is the cause — the server prints the
matching fix on startup.

### Running without Compose

```sh
docker build -t skim:latest .
docker run -d -p 3000:3000 --name skim skim:latest
```

Add `-v skim-data:/app/data` to keep the database between runs.

## Running locally (development)

Two terminals.

**Backend** — http://localhost:3000

```sh
cd backend
npm install
npm start
```

**Frontend** — http://localhost:4200

```sh
cd frontend
npm install
npm start          # or: npx ng serve
```

Open http://localhost:4200. The badge in the bottom-right corner shows backend
and database status; green means the two halves are talking.

`ng serve` proxies `/api/*` to the backend (see `frontend/proxy.conf.json`), so
the frontend always calls same-origin `/api/...` URLs. That is why there is no
CORS configuration anywhere — and why the same code works unchanged when a
single server serves both in Docker (step 2).

## Routes

| URL                       | Page                                        |
| ------------------------- | ------------------------------------------- |
| `/`                       | Landing page — working search box           |
| `/search?q=…&page=…`      | Results page, driven by the URL             |
| `/stats`                  | Usage statistics (step 5)                   |

The results page reads its query from the URL, so a search is shareable, the
back button works, and a refresh re-runs the same search.

## The search box

Both pages search the same way; the landing page adds type-ahead:

| Interaction | Behaviour |
| ----------- | --------- |
| Type 2+ characters | Suggestions appear after a 120 ms pause |
| `↓` / `↑` | Move the highlight through suggestions |
| `Enter` with a highlight | Search the highlighted suggestion |
| `Enter` with nothing highlighted | Search exactly what was typed |
| `Esc` | Close the suggestion list |

Suggestions complete the **last word** only, so typing `online cour` offers
"online coursera", "online courses" and so on, replacing just the word being
typed rather than the whole box.

Autocomplete reads a `surface_forms` table, which keeps the real spelling
alongside the stem the index uses. Without it the index would offer `googl`
instead of `google` — the stem is what gets indexed, but it is not a word a
person would type.

If a search finds nothing, a "did you mean" link offers words one edit away
(`wikipeda` → `wikipedia`).

## API

| Method | Path                              | Purpose                                    |
| ------ | --------------------------------- | ------------------------------------------ |
| `GET`  | `/api/health`                     | Status, document count, whether indexing   |
| `GET`  | `/api/search?q=&page=&limit=`     | Ranked results, paginated                  |
| `POST` | `/api/click`                      | Record that a result was opened            |
| `GET`  | `/api/suggest?q=`                 | Completions from indexed terms             |
| `GET`  | `/api/index/stats`                | Corpus size                                |
| `GET`  | `/api/stats/overview?days=`       | Traffic, top queries, failures, index health |
| `GET`  | `/api/stats/recent?limit=`        | Most recent searches                       |

```sh
curl 'http://localhost:3000/api/search?q=youtube'
```

```json
{
  "query": "youtube",
  "total": 7,
  "tookMs": 0.65,
  "results": [
    { "title": "YouTube", "host": "youtube.com", "url": "https://www.youtube.com/", "score": 28.96 }
  ]
}
```

## How search works

Three stages, all in `backend/src/search/`:

**1. Analysis** (`tokenize.js`) — text is lowercased and split into words,
stopwords ("the", "and") are dropped, and words are reduced to a root with the
Porter stemmer so `searching`, `searches` and `search` all match. Verified
against the 74-pair Porter reference set.

**2. The inverted index** (`schema.js`, `indexer.js`) — for each page Skim stores
one row per `(term, document)` with the term's frequency *per field* (title,
description, body). That is what makes search fast: looking up "youtube"
touches only the documents containing it, rather than reading all 36 pages.
Field frequencies are kept separate so a title match can outrank a body match
without re-crawling.

**3. Ranking** (`rank.js`) — BM25 with per-field weights, plus explicit signals:

| Signal          | Effect | Why |
| --------------- | ------ | --- |
| BM25            | base   | Saturating term frequency, IDF, length normalisation |
| Domain match    | up to +12 | "youtube" must reach youtube.com |
| Exact title     | +4     | Query equals the page title |
| All terms match | +2     | Page covers every query word |
| Phrase          | +1.5   | Query words appear adjacent |

Domain match is graded rather than flat, which matters once the index is large.
A plain "does the host contain the brand" test treats `pages.github.com` and
`github.com` as equals, so a content-heavy subdomain outranks the site the user
named. The tiers:

| Host matches | Credit | Example |
| ------------ | ------ | ------- |
| Exactly      | 1.00   | `github.com` |
| `www`/`m` surface | 0.85 | `www.github.com` |
| Locale prefix | 0.85 | `en.wikipedia.org` is Wikipedia's homepage |
| Other subdomain | 0.35 | `pages.github.com` |

Every result carries its score breakdown internally, so ranking decisions can
be explained rather than guessed at.

### When a site is missing

Some sites cannot be crawled (403, robots.txt). Searching for one of them would
otherwise return unrelated results with no explanation, so the API reports a
`blockedBrand` when a query exactly names a known-but-unindexed site, and the
results page says so plainly: *"Netflix is not in this index."*

### Re-indexing

```sh
docker compose exec skim node src/crawl.js                 # crawl to the 255 target
docker compose exec skim node src/crawl.js --target=500    # a different size
docker compose exec skim node src/crawl.js --all           # try every seed
docker compose exec skim node src/crawl.js --only=youtube,wikipedia
docker compose exec skim node src/crawl.js --reset         # wipe first
```

Locally: `cd backend && npm run crawl`.

Indexing is idempotent — pages are matched by URL key and updated in place, so
re-running refreshes content instead of duplicating it.

On first boot with an empty database, the server crawls automatically in the
background while serving requests; results appear as pages land. Disable with
`AUTO_CRAWL=off`, or change the size with `AUTO_CRAWL_TARGET`.

### What gets indexed

`seeds.js` holds **542 candidate sites** across 28 categories, with a default
target of **255 indexed pages**. The seed list is deliberately longer than the
target so failures can be absorbed.

A `PRIORITY` list of ~50 household-name sites is crawled first. Because the
crawl stops at the target, list order decides what gets indexed — without this,
searching "netflix" would return a stranger's result purely because the crawl
never reached Netflix's entry.

A crawl is concurrent (6 workers) and takes roughly 5 minutes. Concurrency is
safe because every seed is a distinct domain — the rule that matters is not
hammering one host, and that is preserved.

The target is exact: the crawler reserves a slot *before* writing a document,
so concurrent workers cannot overshoot it.

Successes and stored documents can differ by a small amount, and that is
expected. Two seeds may redirect to the same page — `earthobservatory.nasa.gov`
and `science.nasa.gov/climate-change` both resolve to `science.nasa.gov` — so
both fetches succeed while producing one document. The crawler gives the
duplicate slot back rather than counting it twice.

A typical run loses about a third of its candidates, in four honest ways, all
surfaced on the statistics page:

| Reason            | Meaning                                        |
| ----------------- | ---------------------------------------------- |
| `http_403`        | The site blocks non-browser clients             |
| `robots_disallow` | The site's robots.txt forbids crawling          |
| `timeout`         | The site did not respond within 12 s            |
| `http_429`        | The site rate-limited the crawler               |

A real run to 255 pages: 342 candidates, 256 successful fetches, 255 documents
stored, in about 4.5 minutes. 87 candidates failed, 58 of them with HTTP 403.

### Search performance

The corpus holds ~37,800 distinct words and ~112,000 index entries, and a query
answers in **1–10 ms**.

Getting there needed one fix worth knowing about: every search filters on
`fetch_status = 'ok'`, and that column had no index. The planner fell back to
scanning the whole documents table — including the large body-text column —
which took 8.5 ms per query on its own and made a 255-page index feel slow.
A partial covering index fixed it (8.5 ms → 0.01 ms). Candidate documents are
also fetched in one batched query rather than one per document, and body text
is loaded only for the handful of results actually shown.

Sites that are entirely client-rendered (Google, X) ship almost no indexable
text, so they index as thin pages. They are kept in the seed list deliberately
rather than hidden.

## Database

SQLite via Node's built-in `node:sqlite` — **no native module to compile**, so
installs work identically on Windows and in Linux containers. The file lives at
`backend/data/skim.db` (created on first start, gitignored).

Currently only a `meta` table exists to prove the connection. Search-index and
query-log tables are added in step 3.

## Build status

- **Step 1 — complete.** SEAN stack scaffolded; three HTML pages; frontend and
  backend verified talking to each other.
- **Step 2 — complete.** Runs in Docker and locally in a browser.
- **Step 3 — complete.** Real search engine: inverted index, BM25 ranking,
  36 pages indexed, results page wired to the API.
- **Step 4 — complete.** Landing page search works, with type-ahead
  autocomplete, keyboard navigation, and did-you-mean on no results.
- **Step 5 — complete.** Statistics page: traffic, unanswered searches, crawl
  failures, top queries, and index health.

## Statistics

`/stats` answers the two things an admin needs: **how much is it used** and
**what is going wrong**.

| Section | Shows |
| ------- | ----- |
| Traffic | Searches today, in the selected window, success rate, average latency, and a volume chart |
| Issues | Queries that returned nothing, and seed sites that failed to crawl |
| What people search for | Most frequent queries and which site wins the top spot |
| Index | Pages, unique words, index entries, failed sources, slowest queries |

A range switcher covers 24 hours, 7, 30 or 90 days.

Two details that keep the numbers honest:

- The daily chart fills in **every day in the window**, including days with no
  searches. SQLite only returns days that had activity, so a quiet day would
  otherwise vanish and make a flat week look busy.
- Day boundaries are **UTC**. `created_at` is stored in UTC, so measuring
  "today" from local midnight would shift the window by the machine's offset —
  an 11-hour discrepancy on a UTC-8 host.

Every query is logged with its result count and latency, so the same data
answers "what are people looking for" and "what can't we answer".
