# @auscinema/ingester

Cache workers for the film pages. They read the `watches` table, reuse the four
chain adapters to list sessions and fetch + score seat maps, and upsert sessions plus their scored
available seats into Postgres so the API can serve cross-cinema adjacency queries from cache. See
[`../../design/seats-together-design.md`](../../design/seats-together-design.md).

## CLI (`auscinema-ingest`)

`DATABASE_URL` is read from the environment. Watches file path resolves
`argv[3]` → `$INGEST_WATCHES` → default.

```bash
npm run seed       -w @auscinema/ingester   # seed the watches table from watches.json (idempotent)
npm run ingest:once -w @auscinema/ingester  # one sweep, then exit (the checkpoint entrypoint)
npm run ingest     -w @auscinema/ingester   # loop on $INGEST_INTERVAL_MS (default hourly), backing off
```

(Underlying commands: `node dist/cli.js seed|ingest [--once]`.)

`node dist/cli.js rescore [--dry-run]` moves cached scores from the first scoring curve to the current one,
in one transaction and without a chain request. The refresh worker does the same when it starts, so an
upgrade needs no extra step. Sessions whose room cannot be worked out keep their old scores until their
next refresh, and the log line counts them.

## Public API (barrel `src/index.ts`)

Re-exports `types`, `db`, `registry`, `watches`, `persist`, `sweep`, `seed`:

- `createPool(databaseUrl?)` (`db.ts`) — pg `Pool`; `Pool` type re-exported.
- `defaultRegistry()` / `resolveAdapter(registry, chain)` (`registry.ts`) — chain → adapter map
  (its own copy, to stay decoupled from the watcher).
- `loadEnabledWatches(pool)`, `watchToQuery(watch, date)`, `datesInRange(from, to)` (`watches.ts`).
- `runSweep(deps) → SweepResult`, `shouldBackoff(result, totalWatches)`, plus
  `toSeatUpserts(map, pref?)`, `sessionToUpsert(session, watchId)`, `areaKindOf(map, areaId)`
  (`sweep.ts`).
- `upsertSessionWithSeats(...)`, `startIngestRun(pool)`, `finishIngestRun(pool, id, counts)`
  (`persist.ts`).
- `loadWatchesFile(path)`, `seedWatches(pool, seeds)`, `WatchSeed` (`seed.ts`).
- `WatchRow`, `SessionUpsert`, `SeatUpsert`, `SweepError`, `IngestCounts`, `SweepResult`
  (`types.ts`).

## Behaviour / gotchas
- Per enabled watch, per date in range: `listSessions`, then `getSeatMap` + `scoreAvailableSeats`
  per session, then a per-session DELETE+INSERT transaction (`upsertSessionWithSeats`). One
  `ingest_runs` row per sweep. Per-session isolation + backoff (watcher lessons reused).
- **`session_seats` stores ALL available scored seats** (not in-zone-only), so party size and
  `minScore` stay tunable at query time. `watch.min_score` is a query knob, not a storage filter.
- v1: `session_seats` has no watch dimension — if two watches cover the same session with different
  scoring, last-writer-wins by watch id. Fine while watches don't overlap (single chain per watch).
- The compose `ingester` service is still profile-gated for seed/checkpoint runs. The live stack's
  scheduled freshness path is the long-running `refresh` service in `deploy/docker-compose.yml`,
  which advances cached sessions under an advisory lock and dead-man freshness alert.
- Refresh cool-down: a chain whose tick was majority-error (`refresh_runs.per_chain.<chain>.backoff`)
  is skipped entirely (no listings, no seat maps) until `per_chain.<chain>.cooldown_until`; its due
  sessions count as skipped and other chains keep their full budget. `REFRESH_CHAIN_COOLDOWN_MS`
  (default 30 min, `0` disables). State lives in the latest `ok` `refresh_runs` row, no extra table.
- Upstream retries: each adapter's default fetch retries HTTP 429/502/503 up to 3 attempts with a
  jittered 125-500 ms sleep (timeouts/network errors: 2 attempts); other statuses fail fast. A fetch
  that recovers on retry is a refresh, not an error, so it does not feed the cool-down. After 3
  calls in a row exhaust their retries the adapter stops retrying for 60 s or until a call succeeds, and a
  cooling chain gets no requests at all. Each failed seat-map refresh logs one line:
  `refresh seatmap error chain=<chain> session=<id> kind=<kind> status=<status>: <message>`.

## Used by
The API's `/together` / `/catalog` endpoints read the tables this worker populates. Schema:
`db/schema.sql`. Watch seed: `deploy/watches.json`. Contract: `docs/ST-2-ingester-contract.md`.

## Develop
```bash
npm run build -w @auscinema/ingester
npm test      -w @auscinema/ingester   # tsc -b + node --test (needs a disposable Postgres)
```
