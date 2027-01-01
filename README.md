# Meridian: lead intelligence for web designers

Find businesses that are likely to need a new website, check what is wrong with the one they have,
score them, and work them through a small CRM.

You pick a country, areas and industries, set filters **before** the search runs, and Meridian:

1. retrieves business listings from a free data source (Overture Maps by default),
2. drops everything that fails the listing-level filters (location, name, reviews, rating, website presence, phone, status),
3. analyzes the website of each business that is still in the running,
4. applies the website, social and contact filters,
5. scores each lead from 0 to 100 and shows the reasons.

## Quick start

Requires Node.js 22 or newer and a (free) Firebase project: the database is **Cloud Firestore** and, if you switch sign-in on, accounts are **Firebase Authentication**.

```bash
npm install
cp .env.example .env     # then fill in the Firebase values: see "Firebase setup" below
npm run dev
```

Open http://localhost:5173 and run a search. With `REQUIRE_LOGIN=false` (the default) there is no sign-in: the app is one workspace, and the server only listens on this computer. Overture Maps is switched on by default and needs no key, so a first search works immediately.

Just want to look around before creating a Firebase project? `STORE=memory npm run dev` keeps everything in RAM (lost when you stop it).

The default data source is **Overture Maps**: free, no account and no card. Google ratings and
review counts are optional and come through a free SerpApi or Serper key (no card). See
[Data sources](#data-sources).

### Production

```bash
npm install
npm run build
APP_SECRET=$(openssl rand -hex 32) npm start
```

The API and the built web app are served together on `PORT` (default 8787).

**Sign-in is off by default**, and the server then listens on `127.0.0.1` only. If you host this where anyone else can reach it, set `REQUIRE_LOGIN=true` first (and the web-app Firebase settings below); otherwise anyone who can reach the server can read your leads and use your API keys.

**Run one instance.** The server keeps a write-through cache of your collections in memory so Firestore is read once, not on every page view (see [How the data is stored](#how-the-data-is-stored)). Two instances would each cache their own copy. On Cloud Run set `--max-instances=1`.

With Docker:

```bash
docker build -t meridian .
docker run -d -p 127.0.0.1:8787:8787 -v meridian-data:/data \
  -e APP_SECRET=$(openssl rand -hex 32) \
  -e FIREBASE_PROJECT_ID=your-project-id \
  -e FIREBASE_SERVICE_ACCOUNT_JSON="$(base64 < firebase-service-account.json | tr -d '\n')" \
  meridian
```

The port is published to this machine only. To expose it on a network, add `-e REQUIRE_LOGIN=true` plus the `FIREBASE_WEB_API_KEY` / `FIREBASE_APP_ID` values, publish the port normally, put it behind HTTPS (a reverse proxy such as Caddy or nginx) and set `COOKIE_SECURE=true`.
Your data is in Firestore, so the volume only caches the DuckDB extension. Back up by exporting Firestore (`gcloud firestore export`) or scheduling managed backups, and **keep `APP_SECRET` safe**: provider API keys are stored encrypted with it, and without it they must be entered again.

### Hosting on Vercel

Use this for a copy that other people open to see searches you shared with them. It is not a good home for running searches.

```bash
vercel link                  # once: create or pick the Vercel project
bash scripts/vercel-env.sh   # once: copy the Firebase settings, the service-account key and APP_SECRET from this machine
vercel deploy --prod
```

`vercel.json` builds the web app, serves it as static files and runs the API as one function (`api/index.js`). On Vercel sign-in is always on, HTTPS protections are on, and the database is Firestore (`STORE` defaults to it; `hybrid` needs a disk). Add the Vercel address under Authentication → Settings → Authorized domains in the Firebase console, or "Continue with Google" is refused there.

`package.json` pins `jose` (used by `jwks-rsa`, a part of `firebase-admin`) to version 5 through `overrides`. Version 6 can only be loaded with a Node feature that Vercel switches off, and without the pin every sign-in token is rejected there.

What is different from a server that stays running:

- **Searching is switched off.** A search keeps working after the request that started it has been answered, and Vercel stops a function at that point. So on Vercel the New search, Search history and Saved presets pages are left out of the menu, the server refuses to start, resume, repeat or schedule a search, and people land on the **Shared** page: the searches sent to them, with who sent each one. Run searches on your own machine and share them. Nothing is removed; `SEARCH_ENABLED` decides it.
- **More Firestore reads.** The in-memory cache lives only as long as a function instance, and each fresh instance reads the collections it needs again (one read per document). The reads count against the same Firebase project as your own machine.
- **Several copies of the server.** Vercel runs a few function instances at once, each with its own in-memory cache, next to the server on your own machine. Leads and shared searches are kept in step between them (`server/sync.js`): every request there starts with one small read of the account's profile, and a lead saved or changed by one copy is read again by the others. Tags, settings and a renamed or deleted search reach the other copies when their cache ages out.

## Firebase setup

About five minutes, all in the [Firebase console](https://console.firebase.google.com). The free Spark plan is enough for personal use.

1. **Create a project** (*Add project*). Note its **project ID**.
2. **Create the database**: *Build → Firestore Database → Create database*, Native mode, a region near where the server runs. (Pick production mode: this repo's `firestore.rules` denies all browser access, and the server uses the Admin SDK.)
3. **Create a service-account key**: *Project settings → Service accounts → Generate new private key*. Save the file in the project root as `firebase-service-account.json` (it is git-ignored and docker-ignored; never commit it).
4. **Fill in `.env`**:
   ```
   FIREBASE_PROJECT_ID=your-project-id
   GOOGLE_APPLICATION_CREDENTIALS=./firebase-service-account.json
   ```
5. **Only if you set `REQUIRE_LOGIN=true`**: *Build → Authentication → Get started → Sign-in method*, then enable **Email/Password** and, for the “Continue with Google” button, **Google** (set a public-facing name and support email when asked). Then *Project settings → General → Your apps → Add app → Web*, and copy `apiKey` and `appId` into `.env` as `FIREBASE_WEB_API_KEY` and `FIREBASE_APP_ID`. (These are public identifiers, not secrets.) Add your site's domain under *Authentication → Settings → Authorized domains* so password-reset links work.
6. `npm run dev`. If something is wrong the server stops at start-up and says what (missing credentials, Firestore not created, permission denied).

Optional, recommended: deploy the security rules and log-expiry policy from this repo.

```bash
npx firebase-tools login
npx firebase-tools deploy --only firestore --project your-project-id
```

`firestore.indexes.json` sets a TTL policy so log entries (`expire_at`, 30 days) delete themselves. No composite indexes are needed: every query is a single-field filter or order.

**Closing registration.** Firebase lets anyone who has your web API key create an account in your Firebase project; that cannot be blocked from this server. Set `ALLOW_REGISTRATION=false` once your accounts exist: a stranger's new Firebase account is then refused here and sees no data. (Firebase's own sign-up switch, under Authentication → Settings → User actions, can also be turned off.)

### Moving existing data from the old SQLite file

Earlier versions kept everything in `data/meridian.db`. To copy it into Firestore (the file is only read, never changed):

```bash
npm run migrate -- --dry-run            # rehearse against an in-memory store: touches nothing
npm run migrate -- --uid local          # sign-in off: into the single local workspace
npm run migrate -- --uid <firebase-uid> # sign-in on: into that Firebase user (see Authentication → Users)
```

It refuses to write into an account that already has data (`--force` overrides), counts what it wrote, and reads it back to compare with the SQLite file. Request logs are not copied. Saved provider keys are copied as ciphertext, so run the app with the **same `APP_SECRET`** (or the same `data/.app-secret`) as before.

## Environment variables

Copy `.env.example` to `.env`. Every variable is optional in development.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `8787` | Port for the API and, in production, the web app. |
| `DATA_DIR` | `./data` | Local files: the DuckDB extension cache, a generated secret if `APP_SECRET` is unset and, with `STORE=hybrid`, the search data (`local-store.db`). Keep it on a disk that persists. |
| `APP_SECRET` | generated | Encrypts provider API keys (AES-256-GCM) before they are stored in Firestore. **Set this in production.** If it changes, stored keys must be entered again. |
| `CONTACT_EMAIL` | none | Sent in the User-Agent to OpenStreetMap services, as their usage policy asks. |
| `REQUIRE_LOGIN` | `false` | Off: one local workspace (`users/local`), no accounts, server bound to `127.0.0.1`. On: Firebase Authentication accounts, each with its own data. Always on when hosted on Vercel. |
| `HOST` | `127.0.0.1` (`0.0.0.0` with login) | Network interface to listen on. |
| `ALLOW_REGISTRATION` | `true` | With `REQUIRE_LOGIN=true`: set to `false` once your accounts exist so new Firebase accounts are refused here. The first account can always be created. |
| `COOKIE_SECURE` | `false` | Set to `true` when served over HTTPS: turns on HSTS and upgrade-insecure-requests. |
| `FIREBASE_PROJECT_ID` | none | Your Firebase project. Required. |
| `GOOGLE_APPLICATION_CREDENTIALS` | none | Path to the service-account key file. Or use `FIREBASE_SERVICE_ACCOUNT_JSON` (the JSON or its base64) for containers. On Google Cloud, Application Default Credentials work with neither. |
| `FIREBASE_WEB_API_KEY`, `FIREBASE_APP_ID`, `FIREBASE_AUTH_DOMAIN` | none | The web app's Firebase settings, handed to the browser for sign-in. Only with `REQUIRE_LOGIN=true`. Auth domain defaults to `<project>.firebaseapp.com`. |
| `STORE` | `firestore` | `hybrid` keeps search data in a local file and only accounts, settings, the pipeline and shared searches in Firestore (see [How the data is stored](#how-the-data-is-stored)). `memory` keeps everything in RAM (trials and tests only). |
| `SEARCH_ENABLED` | `true` (`false` on Vercel) | `false` switches the search pages off and refuses to start, resume, repeat or schedule searches. Shared searches can still be opened. |
| `CACHE_TTL_MINUTES` | `360` | How long a collection read from Firestore is served from memory before it is read again. Each refresh costs one read per document. |
| `OVERPASS_ENDPOINTS` | public servers | Comma-separated Overpass API URLs. Point this at your own instance for heavy use. |
| `PAGESPEED_API_KEY` | none | Optional alternative to entering the key in the app. A key saved in the app wins. |

## Data sources

Every source is free and none needs a payment card. Out of the box Meridian uses open data only. It does not scrape Google Maps pages, sign in to
anything, or bypass CAPTCHAs or other access controls. Providers are modules under
`server/providers/`; each one exposes `plan`, `search`, `validate` and a capability list, so a new
provider can be added without touching the pipeline.

| Source | Key needed | Gives you | Limits to know |
|---|---|---|---|
| **Overture Maps** (default) | No | Name, address, phone, website, email, social links, brand, open/closed status | Open dataset of about 70 million places, queried in-process with DuckDB, so no shared server can be busy. No ratings or reviews. Strongest in the US and Europe. A city search takes 15 to 60 seconds. The first search downloads a small DuckDB extension. |
| **Business websites** (built in) | No | Social profiles (links and schema.org `sameAs`), a rating the business publishes about itself, links to its Google, Yelp, BBB and other review profiles | Free and unlimited. In a 240-business test, 25% had an Instagram link and 4% a published rating. A published rating is the business's own claim and is labelled as such. |
| **Foursquare open places** (on by default) | No | Instagram, X and Facebook handles and emails, matched to found businesses by phone or name and location | Public December 2024 snapshot. Only about 1% of places carry an Instagram handle. City, postal-code and custom areas only. |
| **Google Maps via SerpApi** (optional) | Free key, no card | Google rating, review count, phone, website; newest reviews on demand; web lookups | 250 searches a month free, 20 businesses per search. Not an official Google API (see below). |
| **Google Maps via Serper** (optional) | Free key, no card | Same data as SerpApi | 2,500 credits once, about 3 per Maps search. Not an official Google API. |
| **Tavily web search** (optional) | Free key, no card | Looks up the Instagram profile of leads that do not link to one | 1,000 lookups a month free. Only clear name matches are accepted, and they are labelled "found by web search". |
| **OpenStreetMap (Overpass)** | No | Name, address, phone, website, email, some social links, brand | No ratings or reviews, so those filters are skipped and reputation is scored as neutral. Coverage varies a lot by country and trade. Public servers are sometimes at capacity; searches retry and can be resumed. |
| **PageSpeed Insights** (optional) | Optional | Measured mobile performance for each analyzed website | Adds 10 to 30 seconds per website. |
| **Website analyzer** (built in) | No | The findings described below | Fetches the homepage, at most one contact page, and up to 8 internal links per site. |

### Ratings, reviews and Instagram without a card

Google's own Places API needs a billing account, so Meridian does not include it. No official free API offers ratings (Yelp is trial-only, Foursquare
charges for ratings, Google's Custom Search API is closed to new users). What Meridian does instead:

1. **Reads each business's website** for a published rating and for social profiles. Always on.
2. **Matches Foursquare open data** for social handles. On by default.
3. **Optionally merges Google ratings** from SerpApi or Serper. When either key is set, a search on Overture runs
   the same areas and phrases through it first, and businesses found by both are merged (by phone, or name and
   location). Review filters then apply; a business with no rating found does not match them.
4. **Optionally looks up missing Instagram profiles** by web search (Tavily, Serper or SerpApi), best-scoring
   leads first, up to a limit you set. A business is not looked up again for 30 days.
5. **Fetches the newest Google reviews on demand** from a lead's page (1 to 2 requests).

SerpApi and Serper are not official Google APIs. They collect Google's public results on their own
infrastructure, which Google's terms do not allow. Meridian only calls their APIs, and they stay off until
you add a key. Whether to use them is your call. Every source has a monthly budget under **Usage and budgets**.

## What is measured and what is inferred

Every website finding is labelled.

- **Measured**: observed directly. Availability and status code, redirects, HTTPS, response time,
  broken links (a sample), copyright year, SEO tags, PageSpeed score.
- **Heuristic**: inferred from the page's HTML. Mobile-friendliness (responsive viewport tag),
  dated design (tables for layout, deprecated tags, old libraries), call to action, contact form,
  service pages, visual presentation. No screenshot is rendered, so these can be wrong, most often
  on sites that build their pages entirely with JavaScript.

Values that a source does not provide are shown as unavailable and left blank in exports. A filter
that depends on data a record does not have never counts as a match. "No social profiles found"
means no link was found on the listing or the website, not that the business has none.

Website unreachable checks run from the server's network. Before telling a business its site is
down, open it yourself.

## Lead score

Seven dimensions, weights adjustable under **Settings → Lead scoring**:

| Dimension | Default weight |
|---|---:|
| Website quality and redesign opportunity | 28 |
| Reputation and review presence | 18 |
| Credibility and establishment | 12 |
| Social media presence and gaps | 8 |
| Contactability | 14 |
| Industry and market suitability | 8 |
| Marketing activity and buying signals | 12 |

Buying signals are advertising and analytics tags found in the website source, Google reviews in the
last 90 days, and whether the owner answers reviews. Until a website is analyzed or reviews are
fetched they score as neutral, never as zero.

90+ exceptional, 75+ high, 60+ good, 40+ moderate, below that low. A missing website only scores
well when there are signs of demand (reviews, social activity, contact details). Likely chains are
marked down, and permanently closed businesses are capped at 10.

## Project layout

```
server/
  index.js        Express app, security headers, static hosting
  routes.js       HTTP API
  auth.js         Firebase ID-token verification, user profiles, key encryption
  firebase.js     Shared Firebase Admin app and readable set-up errors
  store.js        Firestore access: collections, write-through cache, batches, in-memory test backend
  pipeline.js     Search planning, staged execution, cancel/resume, budgets
  filters.js      Stage 1 (listing) and stage 2 (enriched) filters
  analyzer.js     Website analysis
  scoring.js      Lead score and reasons
  businesses.js   De-duplication, change tracking, table queries
  crm.js          Leads, notes, contact history, pipeline
  outreach.js     Message drafts built from recorded findings
  exporter.js     CSV, Excel and JSON exports
  geo.js          Countries, regions, cities, geocoding
  providers/      Overture Maps, SerpApi, Serper, OpenStreetMap, PageSpeed Insights, Tavily, Foursquare open places
  tests/          Unit tests and an end-to-end API test
shared/           Filter schema, taxonomy and constants used by both sides
src/              React web app (src/firebase.js: Firebase sign-in)
scripts/          One-time SQLite → Firestore migration
```

## Tests

Tests never read `.env` and always use the in-memory store, so `npm test` cannot touch your Firestore database.

```bash
npm test
```

The end-to-end test starts the real API against the in-memory backend of the Firestore data layer and a local fixture website,
then runs a search, checks filtering, analysis and scoring, saves leads, generates outreach,
exports, and confirms a second account can see none of it. Firebase Authentication is replaced by a token
verifier that accepts `test:<email>`; the listing provider is a test double. Both exist only in the test file.
The tests never contact Firebase.

## How the data is stored

Everything a user owns lives under `users/{uid}/…`, so one account can never reach another's data by construction.

| Path | Holds |
|---|---|
| `users/{uid}` | Profile. `uid` is the Firebase Authentication user id (`local` when sign-in is off). |
| `…/businesses/{id}` (+ `changes`) | Every business seen, with its analysis and score. The id is a hash of provider + provider id. |
| `…/leads/{businessId}` (+ `activity`) | Saved leads. One per business: the id *is* the business id. |
| `…/searches/{id}` (+ `tasks`, `results`) | Searches, their queries and per-business results. |
| `…/settings`, `providers`, `presets`, `views`, `exports` | Preferences, encrypted provider keys, saved presets, views, export history. |
| `…/usage_months`, `usage_days`, `search_usage` | Usage as counters, for budgets and the Usage page. |
| `site_cache`, `geocode_cache`, `system_logs` | Shared caches and server-level log entries. |

Firestore cannot join, run `LIKE`, or sort by arbitrary filters, so the table views filter and sort in memory over each collection's cached copy
(written through on every change, refreshed every six hours, or `CACHE_TTL_MINUTES`). That is why a single server instance is supported.

### Keeping search data on this machine (`STORE=hybrid`)

A search writes several documents for every business it analyses, and the tables re-read whole collections, so on
Firestore's free plan (about 50,000 reads and 20,000 writes a day) a few large searches can use up the day's quota and
lock the app until it resets. `STORE=hybrid` moves that data to a local SQLite file, `DATA_DIR/local-store.db`, where
reads and writes cost nothing:

| Kept in the local file | Kept in Firestore |
|---|---|
| Searches, their queries and results | Accounts (`users/{uid}`) |
| Every business a search found, and its listing changes | Settings and data-source keys |
| Usage counters, logs, events, export history, schedules | The pipeline: saved leads and their activity |
| Website and geocode caches | Saved presets and views |
| | The business record of every saved lead (a copy, kept up to date) |
| | Every shared search (a copy, sent when it is shared) |

- **Switching on.** Set `STORE=hybrid` and restart. Data already in Firestore is copied to the local file the first time
  each collection is used (one read per document, once) and is not read from Firestore again. The Firestore copies are
  left in place; website and geocode caches and logs start empty.
- **Sharing.** A shared search is written to the recipient's Firestore collections as before, so a recipient on another
  machine receives it; their server copies it into its own local file within a minute.
- **One machine holds the searches.** Search history and found businesses exist only in `local-store.db`. Another machine,
  or a container without a persistent `DATA_DIR`, sees the pipeline and shared searches but not this machine's searches.
  Back the file up with the rest of `DATA_DIR`.
- **Switching back.** With `STORE=firestore` the app reads Firestore only, so searches made in hybrid mode are not shown.

## Operations

- **Health check**: `GET /api/health`.
- **Costs**: Firestore bills per document read and write. The server reads each collection once and serves tables from memory,
  and keeps usage as counters written every half minute. A large search still writes several documents per business, which can
  exceed the free plan's daily quota; `STORE=hybrid` keeps those writes on this machine.
- **Long searches in development**: `npm run dev` restarts the server whenever a file under `server/` or `shared/` changes,
  which interrupts a running search and re-reads the cached collections. Use `npm run build && npm start` for a long run.
- **Logs**: JSON lines on standard output; the same entries are stored in Firestore (expiring after 30 days) and appear under *Settings → System log*.
- **Interrupted searches**: if the server restarts mid-search, the search is marked interrupted and
  can be resumed from where it stopped.
- **Rate limits**: provider calls are throttled and retried with backoff. OpenStreetMap geocoding is
  limited to one request per second and cached.
- **Privacy**: only business contact details published on the listing or the business's own website
  are stored. Outreach drafts are never sent by Meridian.
- **Attribution**: OpenStreetMap data is © OpenStreetMap contributors, under the ODbL. Follow
  Google's Places API terms for data retrieved with your key, including their rules on storage.
