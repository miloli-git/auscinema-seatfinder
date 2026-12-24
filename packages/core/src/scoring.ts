import type { Seat, SeatMap, SeatArea } from "./types.js";

/** Stored with every cached score. Raise it when the curve changes, so old scores can be told apart. */
export const SCORE_VERSION = 2;

/** The lowest score called a good seat: about the middle two fifths of the best row. */
export const DEFAULT_MIN_SCORE = 74;

const FRONT_SECTION_CAP = 45;
const DEFAULT_TARGET_DEPTH = 0.65;

// How far from the ideal a part of the score halves. The first figure is a share of the room or row, the
// second a floor in columns or rows, so a few seats from the centre is no edge in a small room.
const HALF_SIDE = { share: 0.55, floor: 3.5 };
const HALF_FORWARD = { share: 0.5, floor: 1.5 };
const HALF_BACK = { share: 0.43, floor: 1.5 };

// A row narrower than this share of the room is judged as if it were this wide, or its end seats would
// count as an edge right behind good seats of a longer row.
const MIN_ROW_SHARE = 0.84;

/** What the user considers a good seat. */
export interface SeatPreference {
  /**
   * Preferred viewing depth as a fraction of the auditorium from screen (0) to back (1).
   * ~0.6–0.7 is the usual "best" zone. Default 0.65.
   */
  targetDepth?: number;
  /** How much the side position counts against the depth. 0..1, default 0.5; 0 ignores it. */
  centralityWeight?: number;
  /** How much the depth counts against the side position. 0..1, default 0.5; 0 ignores it. */
  depthWeight?: number;
  /** If set, only seats in these area `kind`s score above zero (e.g. ["recliner"]). */
  allowedAreaKinds?: SeatArea["kind"][];
  /** Avoid paired/couple seats when seated solo. Default false. */
  avoidPaired?: boolean;
}

export interface ScoredSeat {
  seat: Seat;
  /** 0–100; higher is better. 0 for unavailable or filtered-out seats. */
  score: number;
}

/** Whether a seat is eligible for ranked recommendations. */
export function isSeatEligible(seat: Seat, map: SeatMap, pref?: SeatPreference): boolean {
  if (seat.status !== "available") return false;

  const allowedAreaKinds = pref?.allowedAreaKinds;
  if (allowedAreaKinds && allowedAreaKinds.length > 0) {
    const kind = areaKind(map, seat.areaId);
    if (kind === undefined || !allowedAreaKinds.includes(kind)) return false;
  }

  return !(pref?.avoidPaired && seat.paired);
}

/** First and last column with a real seat in it. */
export interface ColumnSpan {
  minCol: number;
  maxCol: number;
}

/** The box around every real seat in a room. */
export interface RoomSpan extends ColumnSpan {
  minRow: number;
  maxRow: number;
}

/** 1 at the ideal, nearly flat close to it, 0.5 at the half distance, then a steep fall. */
function falloff(distance: number, half: { share: number; floor: number }, size: number): number {
  return 1 / (1 + (distance / Math.max(half.share * size, half.floor)) ** 4);
}

/**
 * Score a position 0-100: depth times side, so a good row cannot rescue an edge seat. The side is the
 * distance from the middle of the room, because a row cut short on one side has its own middle elsewhere.
 * How far is too far follows the width of the row, but never less than most of the room's width.
 */
export function scorePosition(
  seat: { row: number; col: number; areaKind?: string },
  room: RoomSpan,
  ownRow: ColumnSpan,
  pref?: SeatPreference,
): number {
  const rowSpan = room.maxRow - room.minRow;
  // With one row there is no better row to pick, so depth costs nothing.
  const rowsBehindIdeal =
    rowSpan === 0 ? 0 : seat.row - room.minRow - (pref?.targetDepth ?? DEFAULT_TARGET_DEPTH) * rowSpan;
  const depth = falloff(Math.abs(rowsBehindIdeal), rowsBehindIdeal < 0 ? HALF_FORWARD : HALF_BACK, rowSpan);
  const offCentre = Math.abs(seat.col - (room.minCol + room.maxCol) / 2);
  const width = Math.max(ownRow.maxCol - ownRow.minCol, MIN_ROW_SHARE * (room.maxCol - room.minCol));
  const side = falloff(offCentre, HALF_SIDE, width / 2);

  const depthWeight = pref?.depthWeight ?? 0.5;
  const sideWeight = pref?.centralityWeight ?? 0.5;
  const mean = (depthWeight + sideWeight) / 2;
  const [depthPower, sidePower] = mean > 0 ? [depthWeight / mean, sideWeight / mean] : [1, 1];
  const score = Math.round(100 * depth ** depthPower * side ** sidePower);

  // Sold by the chain as a poorer view, wherever it sits (#90).
  return seat.areaKind === "frontsection" ? Math.min(score, FRONT_SECTION_CAP) : score;
}

/** Score a single seat 0-100. Only real seats set the size of the room, never aisles. */
export function scoreSeat(seat: Seat, map: SeatMap, pref?: SeatPreference): number {
  if (!isSeatEligible(seat, map, pref)) return 0;

  const room: RoomSpan = { minRow: Infinity, maxRow: -Infinity, minCol: Infinity, maxCol: -Infinity };
  const ownRow: ColumnSpan = { minCol: Infinity, maxCol: -Infinity };
  for (const s of map.seats) {
    if (s.status === "spacer") continue;
    room.minRow = Math.min(room.minRow, s.row);
    room.maxRow = Math.max(room.maxRow, s.row);
    for (const span of s.row === seat.row ? [room, ownRow] : [room]) {
      span.minCol = Math.min(span.minCol, s.col);
      span.maxCol = Math.max(span.maxCol, s.col);
    }
  }
  const kind = areaKind(map, seat.areaId);
  return scorePosition({ row: seat.row, col: seat.col, ...(kind ? { areaKind: kind } : {}) }, room, ownRow, pref);
}

/** Resolve a seat's normalised area kind via the map's area list. */
function areaKind(map: SeatMap, areaId: string): SeatArea["kind"] | undefined {
  return map.areas.find((a) => a.id === areaId)?.kind;
}

/**
 * Score every eligible seat in a map and return them best-first.
 */
export function rankSeats(map: SeatMap, pref?: SeatPreference): ScoredSeat[] {
  return map.seats
    .filter((seat) => isSeatEligible(seat, map, pref))
    .map((seat) => ({ seat, score: scoreSeat(seat, map, pref) }))
    .sort((a, b) => b.score - a.score);
}

/**
 * Score every available seat in a map for display and return them best-first.
 */
export function scoreAvailableSeats(map: SeatMap, pref?: SeatPreference): ScoredSeat[] {
  return map.seats
    .filter((seat) => seat.status === "available")
    .map((seat) => ({ seat, score: scoreSeat(seat, map, pref) }))
    .sort((a, b) => b.score - a.score);
}

/**
 * Best single seat score for a session - used to rank sessions against each other.
 */
export function bestSeatScore(map: SeatMap, pref?: SeatPreference): number {
  const ranked = rankSeats(map, pref);
  return ranked.length > 0 ? ranked[0]!.score : 0;
}
