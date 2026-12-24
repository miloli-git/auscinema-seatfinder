/**
 * DB writes. Every value is parameterised ($1...) — no string-interpolated values, no injection.
 * The per-session upsert is a single transaction (upsert session + delete its seats + insert the
 * fresh available set) so re-runs are idempotent and a partial failure rolls back only that session.
 */
import { SCORE_VERSION } from "@auscinema/core";
import type { Pool } from "./db.js";
import type { IngestCounts, SeatUpsert, SessionUpsert } from "./types.js";

/**
 * Upsert one session and replace its session_seats in a single transaction.
 *
 * - sessions: INSERT ... ON CONFLICT (id) DO UPDATE — refreshes fetched_at + last_seen.
 * - session_seats: DELETE the session's rows then INSERT the fresh AVAILABLE set (delete+insert,
 *   not append) so re-running yields identical counts. An empty seat set leaves zero rows.
 *
 * On any error the transaction is rolled back (only this session's writes are reverted) and the
 * error is rethrown for the caller's per-session isolation to record. The client is always released.
 */
export async function upsertSessionWithSeats(
  pool: Pool,
  session: SessionUpsert,
  seats: SeatUpsert[],
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO sessions
         (id, watch_id, chain, movie_id, movie_name, cinema_id, cinema_name, date,
          start_time, format, screen, seats_available, booking_url, seat_allocation,
          total_seats, poster_url, fetched_at, last_seen)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16, now(), now())
       ON CONFLICT (id) DO UPDATE SET
          watch_id        = EXCLUDED.watch_id,
          chain           = EXCLUDED.chain,
          movie_id        = EXCLUDED.movie_id,
          movie_name      = EXCLUDED.movie_name,
          cinema_id       = EXCLUDED.cinema_id,
          cinema_name     = EXCLUDED.cinema_name,
          date            = EXCLUDED.date,
          start_time      = EXCLUDED.start_time,
          format          = EXCLUDED.format,
          screen          = EXCLUDED.screen,
          seats_available = EXCLUDED.seats_available,
          booking_url     = EXCLUDED.booking_url,
          seat_allocation = EXCLUDED.seat_allocation,
          total_seats     = EXCLUDED.total_seats,
          poster_url      = EXCLUDED.poster_url,
          fetched_at      = now(),
          last_seen       = now()`,
      [
        session.id,
        session.watchId,
        session.chain,
        session.movieId,
        session.movieName ?? null,
        session.cinemaId,
        session.cinemaName ?? null,
        session.date,
        session.startTime ?? null,
        session.format ?? null,
        session.screen ?? null,
        session.seatsAvailable ?? null,
        session.bookingUrl ?? null,
        session.seatAllocation ?? null,
        session.totalSeats ?? null,
        session.posterUrl ?? null,
      ],
    );

    await client.query(`DELETE FROM session_seats WHERE session_id = $1`, [session.id]);

    if (seats.length > 0) {
      // Build a parameterised multi-row VALUES list: 8 columns per seat.
      const cols = 8;
      const params: unknown[] = [];
      const tuples: string[] = [];
      for (let i = 0; i < seats.length; i++) {
        const s = seats[i]!;
        const base = i * cols;
        tuples.push(
          `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8})`,
        );
        params.push(
          session.id,
          s.seatId,
          s.rowLabel ?? null,
          s.row,
          s.col,
          s.areaKind ?? null,
          s.score,
          SCORE_VERSION,
        );
      }
      await client.query(
        `INSERT INTO session_seats (session_id, seat_id, row_label, row, col, area_kind, score, score_version)
         VALUES ${tuples.join(",")}`,
        params,
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure; surface the original error
    }
    throw err;
  } finally {
    client.release();
  }
}

export interface NameHeal {
  id: string;
  movieName: string | null;
  cinemaName: string | null;
  /** Poster artwork, healed the same fresh-fills-blank way as movieName/cinemaName. */
  posterUrl: string | null;
}

/**
 * #67/#72 review follow-up: a lightweight, independent name-heal write. The seat-refresh upsert
 * (`upsertSessionWithSeats`) only reaches sessions in the tick's `sel.selected` set (due + within
 * per-chain budget + a successful `getSeatMap`), so healing used to ride seat-refresh cadence — a
 * not-due row, a budget-skipped row, or a seatmap failure/429 all blocked the name heal even though
 * discovery had already returned the real name. This batched UPDATE runs once per tick for EVERY
 * discovered known row with a computed heal, regardless of due/budget/seatmap outcome. The existing
 * upsert path is unchanged; this is purely additive. Poster artwork rides the same heal (same
 * movie-level, fresh-fills-blank convention) so a poster discovered outside the seat-refresh budget
 * still lands without waiting for that session's next full upsert.
 */
export async function healSessionNames(pool: Pool, heals: readonly NameHeal[]): Promise<void> {
  if (heals.length === 0) return;
  await pool.query(
    `UPDATE sessions AS s
        SET movie_name  = h.movie_name,
            cinema_name = h.cinema_name,
            poster_url  = h.poster_url
       FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[]) AS h(id, movie_name, cinema_name, poster_url)
      WHERE s.id = h.id`,
    [
      heals.map((h) => h.id),
      heals.map((h) => h.movieName),
      heals.map((h) => h.cinemaName),
      heals.map((h) => h.posterUrl),
    ],
  );
}

/**
 * #78 review: persist `wildcard_miss_streak` changes for known sessions whose coarse wildcard-scope
 * miss count moved this tick (incremented on an unseen-but-wildcard-conclusive tick, or reset to 0
 * once the session is seen again) but that are NOT also transitioning to tombstoned/resurrected this
 * tick — those two transitions reset the streak as part of their own UPDATE in refresh.ts. `updates`
 * maps sessionId -> new streak value; a no-op (empty map) skips the query entirely.
 */
export async function updateWildcardMissStreaks(pool: Pool, updates: ReadonlyMap<string, number>): Promise<void> {
  if (updates.size === 0) return;
  const ids = [...updates.keys()];
  const streaks = ids.map((id) => updates.get(id)!);
  await pool.query(
    `UPDATE sessions AS s
        SET wildcard_miss_streak = u.streak
       FROM UNNEST($1::text[], $2::int[]) AS u(id, streak)
      WHERE s.id = u.id`,
    [ids, streaks],
  );
}

/** Open an ingest_runs row, returning its id. */
export async function startIngestRun(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ id: string | number }>(
    `INSERT INTO ingest_runs (started_at) VALUES (now()) RETURNING id`,
  );
  return Number(rows[0]!.id);
}

/** Close the ingest_runs row with the final counts. */
export async function finishIngestRun(pool: Pool, id: number, counts: IngestCounts): Promise<void> {
  await pool.query(
    `UPDATE ingest_runs
        SET finished_at = now(),
            watches = $2,
            sessions_upserted = $3,
            seatmaps_fetched = $4,
            errors = $5
      WHERE id = $1`,
    [id, counts.watches, counts.sessionsUpserted, counts.seatmapsFetched, counts.errors],
  );
}
