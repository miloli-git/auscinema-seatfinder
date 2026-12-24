/**
 * Films that chains name differently in ways normalising cannot fix. Titles, not ids: ids change
 * with each season. Only list the same screening content: never a language, subtitle, marathon or
 * live-event version beside the main film.
 */
export interface TitleOverride {
  /** Every title that means this film, as the chains write them. */
  titles: readonly string[];
  /** Also join two entries from ONE chain. Off by default: a chain that lists two ids means two things. */
  sameChain?: boolean;
}

export const TITLE_OVERRIDES: readonly TitleOverride[] = [
  // One concert relay, listed for the same date and time by Event and Hoyts.
  { titles: ["BTS World Tour 'Arirang' in Jakarta", "BTS WORLD TOUR 'ARIRANG' IN JAKARTA: LIVE VIEWING"] },
];
