# Architecture

`auscinema-seatfinder` is an npm-workspaces monorepo (Node 24, ESM + TypeScript). One
chain-agnostic core, one adapter per cinema chain behind a single interface, a Fastify API, two
workers, and a React SPA. Scoring and UI are written once and serve every chain.

There are two read paths. **Cached discovery** answers "which film, day and session" from Postgres.
**Live reads** answer "which seat, right now" from the chain, and always run before the booking link.

| Path | API routes | Used by |
|---|---|---|
| Cached | `/catalog`, `/options`, `/availability`, `/together` | film list and film page. No page uses `/together` now |
| Live | `/seatmap`, `/best`, `/sessions`, `/movies`, `/cinemas` | seat maps everywhere, Search another cinema |

## Package layout

```
packages/
  core/                @auscinema/core         types + ChainAdapter interface + scorer + adjacency + UpstreamError
  adapters/
    event/             @auscinema/adapter-event     reference adapter (true geometry, bundled cinemas)
    hoyts/             @auscinema/adapter-hoyts      Azure APIM JSON; index-order geometry (approx adjacency)
    reading/           @auscinema/adapter-reading    Vista via AWS API-Gateway facade; bootstrap bearer token
    village/           @auscinema/adapter-village    Vista via Next.js handlers + Algolia session index
  api/                 @auscinema/api          Fastify: live chain reads, cached discovery reads, rate limit
  ingester/            @auscinema/ingester     cache seed, one-shot ingest, and refresh workers -> Postgres
  watcher/             @auscinema/watcher      optional alert poller -> webhook
apps/
  web/                 @auscinema/web          Vite + React SPA
```

The dependency direction is one-way: adapters, api, ingester and watcher all depend on
`@auscinema/core`; nothing depends back on a chain's raw payloads. `core` has no runtime deps.

## The seam: `ChainAdapter`

Defined in `packages/core/src/adapter.ts`. Every chain is reduced to:

```ts
interface ChainAdapter {
  readonly chain: Chain;                                  // "event" | "hoyts" | "reading" | "village"
  listCinemas(): Promise<Cinema[]>;
  listSessions(query: SessionQuery): Promise<Session[]>;  // { movieId, cinemaIds[], date }
  getSeatMap(sessionId: string, opts?: { preview?: boolean }): Promise<SeatMap>;
}
```

Both the API registry and the ingester registry instantiate the four adapter classes
(`EventCinemasAdapter`, `HoytsAdapter`, `ReadingAdapter`, `VillageAdapter`) into a
`Partial<Record<Chain, ChainAdapter>>`. Adapters take an injectable `fetchJson` so tests run
offline against fixtures.

Each adapter normalises its chain's raw layout into the core `SeatMap` / `Seat` shape (higher `row`
= further back, `col` increases left→right). Several chains key their seat-map route on more than a
session id, so they pack the extra ids into `Session.id` (e.g. Hoyts `"{cinemaId}:{sessionId}"`,
Reading `"{cinemaId}|{sessionId}|{screenType}|{reservedSeating}"`, Village `"{cinemaId}|{sessionId}"`)
and split it back inside `getSeatMap`. Per-chain request/response details are in
[`endpoints.md`](endpoints.md); the scoring model in [`scoring.md`](scoring.md).

## Live path: seat quality

```
browser (SPA)                api (Fastify)                 adapter                 chain backend
   │  pick movie/cinemas/date    │                            │                        │
   │  + seat prefs               │                            │                        │
   ├────────────────────────────▶│  listSessions(query) ─────▶│  HTTP (preview) ──────▶│
   │                             │◀─── Session[] ─────────────┤                        │
   │                             │  getSeatMap(sessionId) ───▶│  HTTP ────────────────▶│
   │                             │◀─── SeatMap ───────────────┤                        │
   │                             │  rankSeats / scoreAvailableSeats (core)             │
   │◀── ranked sessions + scored seat map ─┤                  │                        │
   │  open booking flow on the chain's own page ─────────────────────────────────────▶│
```

The API holds an in-memory session cache and a per-visitor rate limit so the browser never hits the
chains directly (sidesteps CORS and bot walls). Scoring is pure (`packages/core/src/scoring.ts`):
gate on availability + allowed area kinds, then a weighted depth + centrality penalty → 0–100.

## Cached path: discovery across cinemas

A live sweep is too expensive, so the stack maintains a Postgres discovery index and the API serves
queries from cache, re-verifying live only on open. The film list and
film page read it through `/catalog`, `/options` and `/availability`.

```
deploy/watches.json ──seed──▶ Postgres.watches
                                  │
        ┌─────────────────────────┴──────────────────────────┐
        │  refresh worker, one tick every 15 min              │
        │    listSessions per watch, for today .. today + 35 days
        │    pick the sessions that are due, within a budget per chain
        │    getSeatMap ▶ score (scoreAvailableSeats)
        │    DELETE+INSERT the session + its scored AVAILABLE seats (one tx)
        │    one refresh_runs row per tick
        └─────────────────────────┬──────────────────────────┘
                                  ▼
                              Postgres
                  watches · sessions · session_seats · refresh_runs · ingest_runs
                                  │
                    ┌─────────────┴──────────────┐
                    │  api (Fastify, DB-backed)   │
                    │   GET /catalog   distinct movies/dates in the DB, and the
                    │                  cinemas on an enabled watch
                    │   GET /options   one film's sessions, each with its best block
                    │                  for the party: findAdjacentBlocks(party, minScore)
                    │   GET /availability  the same, as one row per day
                    │   GET /seatmap   LIVE, unchanged — the on-open confirm
                    └─────────────┬──────────────┘
                                  ▼
                    web: film list ▶ one film, one day, one row per cinema ▶
                    open a time ▶ live /seatmap with the best seat or block outlined ▶ book
```

Notes:

- **`session_seats` stores ALL available *scored* seats**, not in-zone-only — so party size `N`
  and `minScore` stay tunable at query time without re-fetching. `watch.min_score` is a query-time
  knob, **not** a storage filter. Sold/aisle seats are absent, so a column gap reads as an
  adjacency break.
- **Rare seats are worked out per request.** `/catalog` also lists up to five sessions that still have a good
  pair when few like them do (same film, cinema, format and week). The sessions like it must be at least
  half taken on average, and the session itself at least a fifth, so a near-empty one is never listed. The
  limits are `RARE_LIMITS` in `packages/api/src/rare.ts`. Seats past their refresh limit, or scored by an older formula, are never
  called rare, and count against calling the sessions like them rare.
- **Hoyts adjacency is approximate.** Hoyts exposes no metric coordinates; `col` is array-order
  index, so contiguity is index-order, not measured — labelled in results.
- **The list is cached and the seat map is live.** Opening a time calls `/seatmap` once, and the page
  works out the block for the party from that answer, so what it outlines is what is free now.
- **`/together` has no page.** Its screen was replaced by Plan group on the film page. The route stays
  because the cache tests use it.
- **Cache freshness is separated from query serving.** The long-running `refresh` worker keeps the
  index current under an advisory lock, with an alert when no tick succeeds. The profile-gated
  `ingester` service is only used to seed watches and for one-off sweeps.
- **How old cached data may get depends on the date.** A session is due again after 1 hour (today and
  tomorrow), 6 hours (2 to 7 days out) or 24 hours (later). It is labelled stale at 1.5 times that. Both
  packages read the numbers from `packages/core/src/refresh-tiers.ts`.
- **Only watched cinemas are covered.** Sessions outside `deploy/watches.json` are not in the cache, and
  the API reports a chain with no data as `not_cached`, never as sold out.

The schema is [`../db/schema.sql`](../db/schema.sql). The original design is in
[`../design/seats-together-design.md`](../design/seats-together-design.md), and the refresh rules are in
[`30-CONTRACTS.md`](30-CONTRACTS.md) and [`60-contract.md`](60-contract.md).

## Workers

- **Ingester** (`packages/ingester`) — the `refresh` loop above, plus `seed` and one-off sweeps. Postgres-backed; reuses the
  adapters via its own registry to stay decoupled from the watcher.
- **Watcher** (`packages/watcher`) — independent, optional alert path. Polls a JSON-configured set
  of saved queries on an interval and fires Discord-style webhooks. Seat watches score available
  seats and alert on threshold crossings. New-session watches poll listings only, silently baseline
  each date, then alert once for session ids added later. A watch can require listing-level proof
  that sales are open (`seatsAvailable > 0` plus an HTTPS booking URL) before recording or alerting
  the session. Local JSON state tracks alerted seats, observed sessions, and per-date baselines. Not
  part of the cache pipeline.

## Build & test

`tsc -b` project references stitch the workspaces together (`tsconfig.base.json` + per-package
`tsconfig.json`). `npm run lint` runs ESLint across the monorepo with warnings treated as failures.
`npm test` runs package suites against offline fixtures; DB-backed tests skip unless `DATABASE_URL`
points at a disposable Postgres. `npm run docs:check` fails on private paths, private addresses and
broken links. `npm run test:e2e -w @auscinema/web` runs the route-mocked browser
acceptance flow, and `npm run smoke` runs `scripts/smoke.ts` against live backends:
all four chains, or only those named, as in `npm run smoke -- --chains=event,hoyts`.
The [weekly live check](../.github/workflows/live-check.yml) runs that smoke for Event and Hoyts, and
`scripts/live-site.ts` against the live site at phone size. It is separate from CI and is
not a required check. See the root [`README.md`](../README.md) for commands and
[`../deploy/README.md`](../deploy/README.md) for the compose stack.
