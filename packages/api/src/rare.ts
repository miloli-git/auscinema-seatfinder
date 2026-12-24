/**
 * Rare seats: sessions that still have a good pair free when few sessions like them do. Worked out from the
 * cache on each request, with no chain call and no table of its own.
 */
import { DEFAULT_MIN_SCORE, findAdjacentBlocks, SCORE_VERSION, type BlockSeat } from "@auscinema/core";
import { leadDaysFrom } from "./availability.js";
import type { Pool } from "./db.js";

/** The rule, over sessions of one film at one cinema in one format and week. All four must hold. */
export const RARE_LIMITS = {
  /** Fewer sessions than this say nothing about what is usual. */
  minSessions: 5,
  /** At most this share of them may still have a good pair. */
  maxShareWithPair: 0.25,
  /** On average at least this share of their seats is taken. Without it, a near-empty room whose shape has
   *  few good seats would pass. */
  minShareTaken: 0.5,
  /** At least this share of the session's own seats is taken. The average alone lets one near-empty session
   *  through when the others are full. */
  minOwnShareTaken: 0.2,
};

const PAIR = 2;
const MAX_SHOWN = 5;
const DAYS_IN_WEEK = 7;

export interface RareInput {
  id: string;
  chain: string;
  movieId: string;
  cinemaId: string;
  cinemaName: string | null;
  /** "YYYY-MM-DD". */
  date: string;
  /** Local wall time with a false `Z`. */
  startsAt: string;
  format: string;
  totalSeats: number;
  freeSeats: number;
  /** False when the seats are past their refresh limit or scored by an older formula. */
  current: boolean;
}

export interface RareSession {
  chain: string;
  movieKey: string;
  cinemaId: string;
  cinemaName: string;
  sessionId: string;
  date: string;
  startsAt: string;
  format: string;
  /** Score of the poorer seat of the best pair. */
  pairScore: number;
  /** Sessions like this one that have a good pair, this one included. */
  withPair: number;
  /** Sessions like this one that could be judged, this one included. */
  outOf: number;
}

interface Group {
  current: RareInput[];
  /** Sessions whose seats are too old to judge. */
  unknown: number;
}

const shareTaken = (s: RareInput): number => (s.totalSeats - s.freeSeats) / s.totalSeats;

/** Groups of like sessions that are large and busy enough for a pair in them to be rare. */
export function busyGroups(sessions: readonly RareInput[], today: string): Group[] {
  const groups = new Map<string, Group>();
  for (const s of sessions) {
    const week = Math.floor(leadDaysFrom(today, s.date) / DAYS_IN_WEEK);
    const key = JSON.stringify([s.chain, s.movieId, s.cinemaId, s.format, week]);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { current: [], unknown: 0 }));
    if (s.current) group.current.push(s);
    else group.unknown++;
  }
  return [...groups.values()].filter(({ current }) => {
    const taken = current.reduce((sum, s) => sum + shareTaken(s), 0) / current.length;
    return current.length >= RARE_LIMITS.minSessions && taken >= RARE_LIMITS.minShareTaken;
  });
}

/** Rarest first, then the better pair, then the sooner session. */
function byRarity(a: RareSession, b: RareSession): number {
  return (
    a.withPair / a.outOf - b.withPair / b.outOf ||
    b.pairScore - a.pairScore ||
    (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : 0) ||
    (a.sessionId < b.sessionId ? -1 : 1)
  );
}

/** The rare sessions in busy groups. `pairScore` gives each session's best good pair, if it has one. */
export function pickRare(groups: readonly Group[], pairScore: ReadonlyMap<string, number>): RareSession[] {
  const rare = groups.flatMap(({ current, unknown }) => {
    const good = current.filter((s) => pairScore.has(s.id));
    // A session that cannot be judged may well have a pair, so it counts against calling the others rare.
    if ((good.length + unknown) / (current.length + unknown) > RARE_LIMITS.maxShareWithPair) return [];
    // A near-empty session is not listed, but its pair still counts in "3 of 29".
    return good.filter((s) => shareTaken(s) >= RARE_LIMITS.minOwnShareTaken).map((s) => ({
      chain: s.chain,
      movieKey: `${s.chain}:${s.movieId}`,
      cinemaId: s.cinemaId,
      cinemaName: s.cinemaName ?? "",
      sessionId: s.id,
      date: s.date,
      startsAt: s.startsAt,
      format: s.format,
      pairScore: pairScore.get(s.id)!,
      withPair: good.length,
      outOf: current.length,
    }));
  });
  rare.sort(byRarity);
  // One per day first, so five times of one day never hide the other days.
  const days = new Set<string>();
  const firstOfDay = rare.filter((s) => !days.has(s.date) && days.add(s.date));
  const rest = rare.filter((s) => !firstOfDay.includes(s));
  return [...firstOfDay, ...rest].slice(0, MAX_SHOWN).sort(byRarity);
}

export interface RareQuery {
  chain?: string;
  /** "YYYY-MM-DD" in Sydney. */
  today: string;
  /** "HH:MM" in Sydney. */
  time: string;
  /** Whether a session on `date` last fetched at `fetchedAt` is within its refresh limit. */
  isFresh: (date: string, fetchedAt: string) => boolean;
}

export async function fetchRareSessions(db: Pick<Pool, "query">, q: RareQuery): Promise<RareSession[]> {
  // start_time holds the local wall time, so it is compared as text and never as an instant.
  const { rows } = await db.query<Omit<RareInput, "current"> & { fetchedAt: string; oldScores: boolean }>(
    `SELECT s.id, s.chain, s.movie_id AS "movieId", s.cinema_id AS "cinemaId", s.cinema_name AS "cinemaName",
            s.date::text AS date, to_char(s.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "startsAt",
            COALESCE(s.format, '') AS format, s.total_seats AS "totalSeats",
            to_char(s.fetched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "fetchedAt",
            COALESCE(f.free, 0) AS "freeSeats", COALESCE(f.old, false) AS "oldScores"
       FROM sessions s
       LEFT JOIN (SELECT session_id, count(*)::int AS free, bool_or(score_version IS DISTINCT FROM $3) AS old
                    FROM session_seats GROUP BY session_id) f ON f.session_id = s.id
      WHERE s.disappeared_at IS NULL AND s.total_seats > 0 AND s.date >= $1
        AND to_char(s.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') >= $2
        AND ($4::text IS NULL OR s.chain = $4)`,
    [q.today, `${q.today}T${q.time}`, SCORE_VERSION, q.chain ?? null],
  );
  const groups = busyGroups(
    rows.map((r) => ({ ...r, current: !r.oldScores && q.isFresh(r.date, r.fetchedAt) })),
    q.today,
  );
  const ids = groups.flatMap((g) => g.current.map((s) => s.id));
  return ids.length === 0 ? [] : pickRare(groups, await bestPairs(db, ids));
}

/** The score of the best good pair of each session that has one. */
async function bestPairs(db: Pick<Pool, "query">, sessionIds: readonly string[]): Promise<Map<string, number>> {
  const { rows } = await db.query<{ id: string; area: string; row: number; col: number; score: number }>(
    `SELECT session_id AS id, COALESCE(area_kind, '') AS area, row, col, score
       FROM session_seats WHERE session_id = ANY($1::text[]) AND score >= $2`,
    [sessionIds, DEFAULT_MIN_SCORE],
  );
  // By area too: two seats side by side in different areas are not one pair.
  const byArea = Map.groupBy(rows, (r) => JSON.stringify([r.id, r.area]));
  const best = new Map<string, number>();
  for (const seats of byArea.values()) {
    const blockSeats = seats.map((s): BlockSeat => ({ id: "", rowLabel: "", row: s.row, col: s.col, score: s.score }));
    const pair = findAdjacentBlocks(blockSeats, { minScore: DEFAULT_MIN_SCORE, size: PAIR })[0];
    const id = seats[0]!.id;
    if (pair) best.set(id, Math.max(best.get(id) ?? 0, pair.minScore));
  }
  return best;
}
