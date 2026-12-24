-- Seats Together — Postgres schema (cached adjacency discovery)
-- Source of truth: design/seats-together-design.md §Schema.
-- Re-appliable: every object uses IF NOT EXISTS so this can be re-run via psql
-- and is also safe as a first-boot init script (/docker-entrypoint-initdb.d).
--
-- session_seats stores AVAILABLE + scored seats ONLY. A missing seat = a column
-- gap = an adjacency break, so sold/aisle/spacer seats are intentionally not
-- stored. Do not add rows for unavailable seats.

-- watches: the swept watchlist, seeded from watches.json, addable later.
CREATE TABLE IF NOT EXISTS watches (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  chain       TEXT        NOT NULL,
  cinema_ids  TEXT[]      NOT NULL,
  date_from   DATE        NOT NULL,
  date_to     DATE        NOT NULL,
  movie_id    TEXT,                       -- null = all movies for the chain/cinemas
  party       INTEGER     NOT NULL DEFAULT 2,
  min_score   INTEGER     NOT NULL DEFAULT 74,
  scoring     JSONB,                      -- SeatPreference used by the ingester scorer
  enabled     BOOLEAN     NOT NULL DEFAULT TRUE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- sessions: one row per discovered showtime. id is the chain-provided session id.
CREATE TABLE IF NOT EXISTS sessions (
  id               TEXT        PRIMARY KEY,
  watch_id         BIGINT      REFERENCES watches(id) ON DELETE SET NULL,
  chain            TEXT        NOT NULL,
  movie_id         TEXT        NOT NULL,
  movie_name       TEXT,
  cinema_id        TEXT        NOT NULL,
  cinema_name      TEXT,
  date             DATE        NOT NULL,
  start_time       TIMESTAMPTZ,
  format           TEXT,
  screen           TEXT,
  seats_available  INTEGER,
  booking_url      TEXT,
  seat_allocation  BOOLEAN,
  fetched_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- session_seats: AVAILABLE + scored seats only (the compact "blocks" material
-- that keeps party N / minScore Q tunable at query time). FK CASCADE so the
-- ingester's per-session delete+insert in a txn cleans up its own rows.
CREATE TABLE IF NOT EXISTS session_seats (
  session_id  TEXT     NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seat_id     TEXT     NOT NULL,
  row_label   TEXT,
  row         INTEGER  NOT NULL,
  col         INTEGER  NOT NULL,
  area_kind   TEXT,
  score       INTEGER  NOT NULL,
  PRIMARY KEY (session_id, seat_id)
);

-- ingest_runs: one row per sweep, for verification + dead-man alerting.
CREATE TABLE IF NOT EXISTS ingest_runs (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at       TIMESTAMPTZ,
  watches           INTEGER,
  sessions_upserted INTEGER,
  seatmaps_fetched  INTEGER,
  errors            INTEGER
);

-- refresh_runs: one row per tiered-refresh tick (#30 P30.1). Additive — does NOT
-- touch ingest_runs. Counters are NOT NULL so downstream metrics + the dead-man
-- alert (P30.3) never need source filtering. per_chain / per_tier carry the fairness
-- and tier-distribution detail as jsonb. Re-appliable via IF NOT EXISTS.
CREATE TABLE IF NOT EXISTS refresh_runs (
  id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at             TIMESTAMPTZ,
  outcome                 TEXT        NOT NULL,           -- 'ok' | 'lock_skipped' | 'error'
  sessions_due            INTEGER     NOT NULL DEFAULT 0,
  sessions_refreshed      INTEGER     NOT NULL DEFAULT 0,
  sessions_skipped_budget INTEGER     NOT NULL DEFAULT 0,
  sessions_new            INTEGER     NOT NULL DEFAULT 0,
  sessions_disappeared    INTEGER     NOT NULL DEFAULT 0,
  errors                  INTEGER     NOT NULL DEFAULT 0,
  per_chain               JSONB       NOT NULL DEFAULT '{}'::jsonb,
  per_tier                JSONB       NOT NULL DEFAULT '{}'::jsonb
);

-- Indexes for the /together query: filter sessions by chain/movie/cinema/date,
-- then join session_seats by session_id (ordered for adjacency scans) and rank.
-- Composite covers the full filter (chain, movie_id, cinema-IN, date-range); the
-- shorter index serves the all-cinemas filter path where cinema_id is unbound.
CREATE INDEX IF NOT EXISTS idx_sessions_chain_movie_cinema_date ON sessions (chain, movie_id, cinema_id, date);
CREATE INDEX IF NOT EXISTS idx_sessions_chain_movie_date        ON sessions (chain, movie_id, date);
-- (session_id) join is already served by the PK prefix (session_id, seat_id);
-- this index instead orders seats by (row, col) within a session for the
-- per-row adjacency walk in findAdjacentBlocks.
CREATE INDEX IF NOT EXISTS idx_session_seats_session_rowcol     ON session_seats (session_id, row, col);

-- P30.2 tombstones / liveness (#30 C6). Additive: a session the chain stops listing in an
-- enabled watch scope is tombstoned with disappeared_at = the tick instant (NOT now()), instead
-- of being deleted; /together hides tombstoned + past-date rows; purge removes expired tombstones.
-- Existing rows get NULL. Old code tolerates NULL. Re-appliable via IF NOT EXISTS.
ALTER TABLE IF EXISTS sessions ADD COLUMN IF NOT EXISTS disappeared_at TIMESTAMPTZ NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_disappeared_at ON sessions (disappeared_at);

-- /options cinemaName fallback (#47a §5, #67 review follow-up). The COALESCE subquery in
-- GET /options looks up the most recent non-blank cinema_name for the SAME (chain, cinema_id) when
-- the row's own cinema_name is blank/NULL. On deploy day every cached Hoyts/Reading row is
-- blank-named (#67), so this correlated subquery fires per row; without a supporting index it has
-- no efficient plan. Partial index (only rows that can satisfy the subquery's own WHERE) keeps it
-- small and lets fetched_at DESC serve the "most recent" ORDER BY ... LIMIT 1 directly.
CREATE INDEX IF NOT EXISTS idx_sessions_chain_cinema_fetched
  ON sessions (chain, cinema_id, fetched_at DESC)
  WHERE cinema_name IS NOT NULL AND cinema_name <> '';

-- movieTitle/movie-name self-heal fallback (#84) — the movie_name twin of the #67 index above.
-- GET /options' movieTitle lookup and GET /catalog's `movies`/`titles` COALESCE subqueries all
-- resolve the most recent non-blank movie_name for a (chain, movie_id); /catalog's fires per
-- distinct movie row over the WHOLE unfiltered sessions table (tombstoned rows retained), so
-- without a supporting index it has no efficient plan as the table grows. Same partial-index
-- shape: only rows that can satisfy the subquery's own WHERE, with fetched_at DESC serving the
-- "most recent" ORDER BY ... LIMIT 1 directly.
CREATE INDEX IF NOT EXISTS idx_sessions_chain_movie_fetched
  ON sessions (chain, movie_id, fetched_at DESC)
  WHERE movie_name IS NOT NULL AND movie_name <> '';

-- #47b soldHeldPct (date-availability module). Sellable capacity = available + sold + unavailable,
-- computed from the FULL seat map at ingest time (before toSeatUpserts filters to available-only) —
-- the same isSeatable() rule scripts/lead-time.ts already uses for the #49 lesson (Event's held or
-- unreleased seats map to `unavailable`; counting only available+sold undercounts a barely-released
-- house). NULL for any row ingested before this column existed; the API treats NULL as "not
-- derivable" (§4.3), never as 0.
ALTER TABLE IF EXISTS sessions ADD COLUMN IF NOT EXISTS total_seats INTEGER NULL;

-- Which scoring curve wrote `score` (SCORE_VERSION in packages/core). NULL means the first curve. It
-- lives on the seat, not the session, because a refresh by older code replaces the seats and must
-- leave NULL behind.
ALTER TABLE IF EXISTS session_seats ADD COLUMN IF NOT EXISTS score_version INTEGER NULL;

-- SOH poster-card design brief: movie-level artwork carried per session (same convention as
-- movie_name), self-healed the same way via the refresh known-row upsert. NULL for rows from a
-- chain/date whose discovery didn't carry a poster, or ingested before this column existed; the
-- API/web treat NULL as "no artwork" and fall back to a colour-block placeholder.
ALTER TABLE IF EXISTS sessions ADD COLUMN IF NOT EXISTS poster_url TEXT NULL;

-- #78 review follow-up: debounce the #77 wildcard-scope tombstone. The coarse (chain, cinema, date)
-- scope is conclusive evidence about the CINEMA/DATE listing, not about any one movie's session
-- specifically - a transient one-tick gap (backend blip, feed hiccup) must not tombstone irreversibly
-- (the 7-day purge deletes the row for good). A plain miss COUNTER (not a first-missed-at timestamp)
-- is used: it counts observed ticks directly and is immune to tick-cadence jitter, whereas a
-- timestamp-elapsed check would under- or over-count a late/delayed tick against a wall-clock window.
-- Reset to 0 whenever the session is seen again (including on resurrection). Existing rows default to
-- 0. Re-appliable via IF NOT EXISTS.
ALTER TABLE IF EXISTS sessions ADD COLUMN IF NOT EXISTS wildcard_miss_streak INTEGER NOT NULL DEFAULT 0;

-- #89 review follow-up: /catalog's poster self-heal correlated subquery (same correlated-subquery
-- shape as the movie_name heal, #88 precedent) has no supporting index. Partial so it only carries
-- poster-bearing rows.
CREATE INDEX IF NOT EXISTS idx_sessions_chain_movie_poster_fetched
  ON sessions (chain, movie_id, fetched_at DESC)
  WHERE poster_url IS NOT NULL AND poster_url <> '';
