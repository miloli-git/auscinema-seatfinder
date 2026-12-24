import { findAdjacentBlocks } from "./blocks";
import { BEST_PICK_MIN_SCORE } from "./format";
import type { ScoredSeat, Seat } from "./types";

/** The `n` highest-scoring free seats, leaving out any too poor to recommend. Never trusts input order. */
export function bestSeats(scored: readonly ScoredSeat[], n: number): ScoredSeat[] {
  return scored
    .filter((s) => s.score >= BEST_PICK_MIN_SCORE)
    .sort((a, b) => b.score - a.score)
    .slice(0, n);
}

export interface SeatPick {
  /** In order along the row. One seat for a party of one. */
  seats: Seat[];
  score: number;
}

/** What to outline for a party: the best single seat, or the best block that seats everyone in one row. */
export function pickFor(scored: readonly ScoredSeat[], party: number, minScore: number): SeatPick | null {
  if (party <= 1) {
    const best = bestSeats(scored, 1)[0];
    return best ? { seats: [best.seat], score: best.score } : null;
  }
  const block = findAdjacentBlocks(
    scored.map(({ seat, score }) => ({ id: seat.id, rowLabel: seat.rowLabel ?? "", row: seat.row, col: seat.col, score })),
    { minScore, size: party },
  )[0];
  if (!block) return null;
  const byId = new Map(scored.map(({ seat }) => [seat.id, seat]));
  return { seats: block.seatIds.map((id) => byId.get(id)!), score: block.minScore };
}

const seatName = (s: Seat): string => s.name ?? `${s.rowLabel}${s.col}`;

/** The line above the map. When no seat is worth outlining, it still names the best one left. */
export function pickLabel(
  scored: readonly ScoredSeat[],
  pick: SeatPick | null,
  party: number,
  minScore: number,
): string {
  if (party <= 1) {
    if (pick) return `Best seat: ${seatName(pick.seats[0]!)}, score ${pick.score}`;
    const left = [...scored].sort((a, b) => b.score - a.score)[0];
    return left
      ? `No good seat is free right now. The best one left is ${seatName(left.seat)}, score ${left.score}`
      : "No free seats right now";
  }
  if (!pick) return `No ${party} free seats together score ${minScore} or more right now`;
  return `Best ${party} together: ${seatName(pick.seats[0]!)} to ${seatName(pick.seats.at(-1)!)}, score ${pick.score}`;
}
