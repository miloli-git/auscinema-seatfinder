/**
 * Local mirror of packages/core/src/blocks.ts's `findAdjacentBlocks` (same "local mirror" pattern
 * as types.ts — kept independent of @auscinema/core so the web build does not couple to the package
 * graph; apps/web has no dependency on @auscinema/core, see its package.json).
 *
 * #46 fix (item 4): OptionSeatMapPanel used to ask the SERVER to recompute the adjacency block on
 * every minScore/party change (a live `/seatmap` call, including a real upstream chain fetch every
 * time — the RCA's 429 source). Per-seat `score` is independent of both party and minScore (only the
 * scoring preference affects it), so once `scored` is fetched, the block/blocks derivation is pure
 * local computation over already-fetched data and needs no new upstream call at all. This module lets
 * the panel recompute the "together" block client-side, in sync with `packages/core`'s algorithm.
 */

/** Minimal per-seat info the adjacency walk needs. */
export interface BlockSeat {
  id: string;
  rowLabel: string;
  /** Normalised coords: higher row = further back; col increases left->right. */
  row: number;
  col: number;
  /** 0-100 quality score for this seat. */
  score: number;
}

export interface SeatBlock {
  row: number;
  rowLabel: string;
  startCol: number;
  /** Seat ids in left->right order; length === requested size. */
  seatIds: string[];
  /** Mean score across the block, rounded. */
  avgScore: number;
  /** Lowest seat score in the block, and the score to show for it. */
  minScore: number;
}

export interface BlockOptions {
  /** Minimum per-seat score to count as in-zone. */
  minScore: number;
  /** Party size: number of adjacent in-zone seats required (>= 1). */
  size: number;
}

/**
 * Find the best contiguous, all-in-zone block of `size` seats per run, across all rows.
 * A block is worth its poorest seat, so good seats cannot hide an edge one. Returns blocks sorted
 * best-first (minScore desc, then avgScore, row and startCol). Empty when no row has
 * a qualifying run. Mirrors packages/core/src/blocks.ts exactly.
 */
export function findAdjacentBlocks(seats: readonly BlockSeat[], opts: BlockOptions): SeatBlock[] {
  const size = Math.floor(opts.size);
  if (size < 1 || seats.length === 0) return [];

  // Group by row.
  const byRow = new Map<number, BlockSeat[]>();
  for (const s of seats) {
    let arr = byRow.get(s.row);
    if (!arr) {
      arr = [];
      byRow.set(s.row, arr);
    }
    arr.push(s);
  }

  const blocks: SeatBlock[] = [];
  for (const rowSeats of byRow.values()) {
    rowSeats.sort((a, b) => a.col - b.col);

    // Build maximal runs of in-zone seats with strictly contiguous columns.
    let run: BlockSeat[] = [];
    const flush = () => {
      if (run.length >= size) blocks.push(bestWindow(run, size));
      run = [];
    };
    for (const seat of rowSeats) {
      if (seat.score < opts.minScore) {
        flush(); // below-zone seat breaks the run and starts nothing
        continue;
      }
      const prev = run[run.length - 1];
      if (prev && seat.col === prev.col + 1) {
        run.push(seat); // contiguous: extend
      } else {
        flush(); // gap (sold/aisle) or first: start a fresh run at this seat
        run = [seat];
      }
    }
    flush();
  }

  blocks.sort((a, b) => b.minScore - a.minScore || b.avgScore - a.avgScore || a.row - b.row || a.startCol - b.startCol);
  return blocks;
}

/** The window of `size` seats whose poorest seat is best; ties go to the higher average. */
function bestWindow(run: readonly BlockSeat[], size: number): SeatBlock {
  let best = run.slice(0, size);
  let bestMin = -1;
  let bestSum = -1;
  for (let i = 0; i + size <= run.length; i++) {
    const window = run.slice(i, i + size);
    const min = Math.min(...window.map((s) => s.score));
    const sum = window.reduce((total, s) => total + s.score, 0);
    if (min > bestMin || (min === bestMin && sum > bestSum)) {
      best = window;
      bestMin = min;
      bestSum = sum;
    }
  }
  return {
    row: best[0]!.row,
    rowLabel: best[0]!.rowLabel,
    startCol: best[0]!.col,
    seatIds: best.map((s) => s.id),
    avgScore: Math.round(bestSum / size),
    minScore: bestMin,
  };
}
