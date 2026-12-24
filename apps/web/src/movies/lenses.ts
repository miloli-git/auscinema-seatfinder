import { hasGoodSeats } from "./present";
import type { Option } from "./types";

export type Lens = "together" | "seats" | "screen" | "soonest";

export const LENSES: { value: Lens; label: string }[] = [
  { value: "together", label: "Together" },
  { value: "seats", label: "Best seats" },
  { value: "screen", label: "Best screen" },
  { value: "soonest", label: "Soonest" },
];

/** 2 seats the whole party together, 1 seats part of it together, 0 has no block to score. */
function fitRank(o: Option): number {
  if (hasGoodSeats(o)) return 2;
  return o.bestBlockScore === null ? 0 : 1;
}

/** A score for part of the party does not compare with one for all of it, so fit comes first. */
function byBestSeats(a: Option, b: Option): number {
  return fitRank(b) - fitRank(a) || (b.bestBlockScore ?? 0) - (a.bestBlockScore ?? 0);
}

/** Re-orders a day's sessions and drops none. "together" is the order they arrive in (film.ts). */
export function applyLens(options: readonly Option[], lens: Lens): Option[] {
  switch (lens) {
    case "together":
      return [...options];
    case "seats":
      return [...options].sort(byBestSeats);
    case "screen":
      return [...options].sort((a, b) => b.formatRank - a.formatRank || byBestSeats(a, b));
    case "soonest":
      // A session cached without a start time goes last.
      return [...options].sort((a, b) => (a.startsAt || "9999").localeCompare(b.startsAt || "9999"));
  }
}
