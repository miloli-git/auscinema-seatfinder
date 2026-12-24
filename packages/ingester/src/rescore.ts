/**
 * One-off rescore of cached seats after the scoring curve changed, without asking a chain anything.
 *
 * The cache keeps free seats only, so the size of the room is missing. The first formula depended on
 * that size, so the old scores of a room's sessions together give it back, when they show most of the
 * room, no row can be hidden and only one room explains them all. Any other session keeps its old scores
 * until its next refresh.
 */
import { SCORE_VERSION, scorePosition, type ColumnSpan, type RoomSpan } from "@auscinema/core";
import type { Pool } from "./db.js";
import { ADVISORY_LOCK_KEY } from "./refresh.js";

export interface StoredSeat {
  seatId: string;
  row: number;
  col: number;
  rowLabel: string | null;
  areaKind: string | null;
  score: number;
}

export interface StoredSession {
  id: string;
  chain: string;
  cinemaId: string;
  screen: string | null;
  totalSeats: number | null;
  seats: StoredSeat[];
}

export interface Room {
  span: RoomSpan;
  rows: Map<number, ColumnSpan>;
}

/** The curve up to v2.0.0, kept only to read what it stored. */
export function firstScore(seat: Pick<StoredSeat, "row" | "col" | "areaKind">, room: RoomSpan, row: ColumnSpan): number {
  const depth = room.maxRow === room.minRow ? 0.65 : (seat.row - room.minRow) / (room.maxRow - room.minRow);
  const half = (row.maxCol - row.minCol) / 2;
  const side = half === 0 ? 0 : Math.abs(seat.col - (row.minCol + row.maxCol) / 2) / half;
  const score = Math.max(0, Math.round(100 * (1 - (0.5 * Math.abs(depth - 0.65) + 0.5 * side))));
  return seat.areaKind === "frontsection" ? Math.min(score, 45) : score;
}

/** Share of a room's seats its sessions must show between them. Below it, too little is left to check against. */
const MIN_SEEN = 0.75;
const MAX_HIDDEN_ROWS = 6;
const MAX_HIDDEN_SEATS = 20;

/** Every way to split up to `max` hidden rows or seats between two ends, fewest first. */
function splits(max: number): [number, number][] {
  const out: [number, number][] = [];
  for (let total = 0; total <= max; total++) for (let left = 0; left <= total; left++) out.push([left, total - left]);
  return out;
}
const ROW_SPLITS = splits(MAX_HIDDEN_ROWS);
const SEAT_SPLITS = splits(MAX_HIDDEN_SEATS);

/** Whether no row can hide between these two: they are neighbours, or their labels are (C, aisle, D). */
function nothingBetween(a: StoredSeat, b: StoredSeat): boolean {
  if (b.row - a.row === 1) return true;
  const [from, to] = [a.rowLabel ?? "", b.rowLabel ?? ""];
  return from.length === 1 && to.length === 1 && to.charCodeAt(0) - from.charCodeAt(0) === 1;
}

/**
 * The one room whose first scores are exactly the stored ones. Null when none fits, or more than one, or
 * when a row may be hidden: its width is unknown, and it could be the only row to reach one side.
 */
export function solveRoom(seats: readonly StoredSeat[]): Room | null {
  const byRow = Map.groupBy(seats, (s) => s.row);
  const front = Math.min(...byRow.keys());
  const back = Math.max(...byRow.keys());
  let found: Room | null = null;
  for (const [before, behind] of ROW_SPLITS) {
    const depth = { minRow: front - before, maxRow: back + behind, minCol: 0, maxCol: 0 };
    const rows = new Map<number, ColumnSpan>();
    let ambiguous = false;
    for (const [row, rowSeats] of byRow) {
      const left = Math.min(...rowSeats.map((s) => s.col));
      const right = Math.max(...rowSeats.map((s) => s.col));
      const fits = SEAT_SPLITS.map(([l, r]) => ({ minCol: left - l, maxCol: right + r })).filter((span) =>
        rowSeats.every((s) => firstScore(s, depth, span) === s.score),
      );
      if (!fits[0]) break;
      ambiguous ||= fits.length > 1;
      rows.set(row, fits[0]);
    }
    if (rows.size < byRow.size) continue;
    if (ambiguous || found) return null;
    const spans = [...rows.values()];
    const minCol = Math.min(...spans.map((s) => s.minCol));
    const maxCol = Math.max(...spans.map((s) => s.maxCol));
    found = { span: { ...depth, minCol, maxCol }, rows };
  }
  if (!found || found.span.minRow !== front || found.span.maxRow !== back) return null;
  const shown = [...byRow.values()].map((rowSeats) => rowSeats[0]!).sort((a, b) => a.row - b.row);
  return shown.every((seat, i) => i === 0 || nothingBetween(shown[i - 1]!, seat)) ? found : null;
}

interface Pooled {
  sessions: StoredSession[];
  seats: Map<string, StoredSeat>;
}

/** Sessions of one screen, pooled. Reading names no screen, so two rooms can share a key: a clash splits them. */
function poolSessions(sessions: readonly StoredSession[]): Pooled[] {
  const pools: Pooled[] = [];
  for (const session of [...sessions].sort((a, b) => b.seats.length - a.seats.length)) {
    let best: Pooled | null = null;
    let bestShared = -1;
    for (const pool of pools) {
      const known = session.seats.flatMap((s) => {
        const other = pool.seats.get(`${s.row}|${s.col}`);
        return other ? [other.score === s.score && other.seatId === s.seatId] : [];
      });
      if (known.every(Boolean) && known.length > bestShared) {
        best = pool;
        bestShared = known.length;
      }
    }
    if (!best) pools.push((best = { sessions: [], seats: new Map() }));
    best.sessions.push(session);
    for (const s of session.seats) best.seats.set(`${s.row}|${s.col}`, s);
  }
  return pools;
}

/** New scores by session id. A session whose room cannot be worked out is left out. */
export function rescoreSessions(sessions: readonly StoredSession[]): Map<string, { seatId: string; score: number }[]> {
  const out = new Map<string, { seatId: string; score: number }[]>();
  for (const cinema of Map.groupBy(sessions, (s) => JSON.stringify([s.chain, s.cinemaId])).values()) {
    const pools = [...Map.groupBy(cinema, (s) => JSON.stringify([s.screen, s.totalSeats])).values()].flatMap(poolSessions);
    for (const pool of pools) {
      if (!(pool.seats.size >= MIN_SEEN * (pool.sessions[0]!.totalSeats ?? Infinity))) continue;
      const room = solveRoom([...pool.seats.values()]);
      if (!room) continue;
      for (const session of pool.sessions) {
        out.set(
          session.id,
          session.seats.map((s) => ({
            seatId: s.seatId,
            score: scorePosition(
              { row: s.row, col: s.col, ...(s.areaKind ? { areaKind: s.areaKind } : {}) },
              room.span,
              room.rows.get(s.row)!,
            ),
          })),
        );
      }
    }
  }
  return out;
}

export interface RescoreResult {
  /** Sessions that still held scores of an older version. */
  found: number;
  rescored: number;
}

/**
 * Bring stored scores up to SCORE_VERSION in one transaction, so a reader never sees half of it. Safe
 * to repeat. Waits for a running refresh tick, and leaves `fetched_at` alone: the seats are as old as
 * before. A watch with its own scoring preference is left for its next refresh.
 */
export async function rescoreStoredSeats(pool: Pool, opts: { dryRun?: boolean } = {}): Promise<RescoreResult> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCK_KEY]);
    const { rows } = await client.query<StoredSession>(
      `SELECT s.id, s.chain, s.cinema_id AS "cinemaId", s.screen, s.total_seats AS "totalSeats",
              json_agg(json_build_object('seatId', x.seat_id, 'row', x.row, 'col', x.col,
                                         'rowLabel', x.row_label, 'areaKind', x.area_kind,
                                         'score', x.score)) AS seats
         FROM sessions s
         JOIN session_seats x ON x.session_id = s.id
         LEFT JOIN watches w ON w.id = s.watch_id
        WHERE s.date >= current_date - 1 AND x.score_version IS NULL AND w.scoring IS NULL
        GROUP BY s.id`,
    );
    const scores = rescoreSessions(rows);
    if (!opts.dryRun) {
      const flat = [...scores].flatMap(([id, seats]) => seats.map((s) => ({ id, ...s })));
      await client.query(
        `UPDATE session_seats AS x
            SET score = n.score, score_version = $4
           FROM UNNEST($1::text[], $2::text[], $3::int[]) AS n(session_id, seat_id, score)
          WHERE x.session_id = n.session_id AND x.seat_id = n.seat_id AND x.score_version IS NULL`,
        [flat.map((s) => s.id), flat.map((s) => s.seatId), flat.map((s) => s.score), SCORE_VERSION],
      );
    }
    await client.query("COMMIT");
    return { found: rows.length, rescored: scores.size };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
