// Presentation helpers for #47b (docs/47b-contract.md §6) — the movie header summary and the
// compact date strip. Kept separate from present.ts (47a's option-card helpers) since these consume
// AvailabilityResponse, a different response shape entirely; separable for testing the same reason
// present.ts is separate from the components.

import { chainLabel, formatShortDate, relativeTimeAgo } from "../format";
import type { Chain } from "../types";
import type { AvailabilityDate, AvailabilityResponse } from "./types";

/**
 * 47c fix #12: client-side guard alongside the server-side clamp in packages/api/src/availability.ts
 * — a negative (or over-100) sold/held percentage reads as broken math, not an honest data state.
 * Belt-and-braces: this module must never render a raw out-of-range value even if an unclamped
 * response reaches the client (a stale deploy, a different upstream, etc).
 */
function clampPct(pct: number): number {
  return Math.max(0, Math.min(100, pct));
}

/** "1 day" / "3 days" — PR #82 review point 4: "1 days out" / "next 1 days" read as broken copy. */
function pluralDays(n: number): string {
  return n === 1 ? `${n} day` : `${n} days`;
}

/** "today" / "3 days out" */
function daysOut(n: number): string {
  return n === 0 ? "today" : `${pluralDays(n)} out`;
}

/** "1 good seat" / "3 good seats" — PR #83 review copy nit: solo mode with party 1 used to render
 *  "Earliest 1 good seats" (the pluralizer covered days but not seats). */
function pluralGoodSeats(n: number): string {
  return n === 1 ? `${n} good seat` : `${n} good seats`;
}

/** Group-mode headcount-varies-by-day info for {@link composeHeaderSummary}, from film.ts.
 *  `earliestParty` is the headcount that actually produced
 *  `res.earliest` (may differ from `res.party`, the fallback/baseline party). */
export interface HeaderSummaryGroupInfo {
  variesByDay: boolean;
  earliestParty: number | null;
}

/**
 * Header summary string, exact form from the locked spec (contract §6):
 * "Earliest 2 good seats: Tue 16 Jul (14 days out) · 81% sold/held as of 2h ago"
 *
 * When `earliest.soldHeldPct` is null (pre-backfill row, contract §4.3), the sold/held clause is
 * dropped entirely — never "null% sold/held", never a fabricated 0. `now` is injectable for
 * deterministic tests.
 *
 * When `group.variesByDay` is set (group mode, differing per-day headcounts), the single scalar `res.party` no longer describes every day honestly, so the copy drops the "N good
 * seats" claim in favour of naming the actual headcount that produced the earliest date:
 * "Earliest good seats for your group: Tue 8 Jul (6 people, 3 days out) · ...".
 *
 * #86 fix: when `earliest` is null, the header used to always assert absence ("No good {party}-seat
 * block found...") — but that claim is only honest when NO qualifying data exists anywhere in the
 * horizon, fresh or stale. Three distinct null-`earliest` cases, in priority order:
 *   1. `res.earliestStale` is set (a stale-but-qualifying date exists) → surface THAT date with an
 *      honest "as of" qualifier — never claim absence when a qualifying row exists below, just
 *      stale. This is checked FIRST (PR #87 review BLOCKER): a single freshly-checked-and-
 *      disqualified date (e.g. today oversold) must not scope an absence claim over the WHOLE
 *      horizon while a stale-but-qualifying date sits 14 days out — that would be the exact #86
 *      false-absence bug again through a mixed-freshness combination.
 *   2. No stale-but-qualifying date, but at least one date was freshly examined and didn't qualify
 *      (`no-qualifying-block`/`sold-held-now` reachable in `dates[]`) → the absence claim is backed
 *      by fresh evidence; keep the original "No good {party}-seat block found" copy.
 *   3. Neither of the above (every date is `not-cached`, or stale-and-non-qualifying) → there is
 *      truly no data to judge from; say so plainly ("No fresh availability data...") rather than
 *      asserting a negative the cache can't actually back up.
 */
export function composeHeaderSummary(
  res: Omit<AvailabilityResponse, "movieKey" | "cinemaId">,
  now: number = Date.now(),
  group?: HeaderSummaryGroupInfo,
): string {
  const { earliest } = res;
  const variesByDay = group?.variesByDay ?? false;
  if (!earliest) {
    const stale = res.earliestStale;
    if (stale) {
      const leadDays = stale.leadDays;
      const asOfSuffix = stale.asOf ? ` (as of ${relativeTimeAgo(stale.asOf, now)})` : "";
      return variesByDay
        ? `Earliest good seats for your group${asOfSuffix}: ${formatShortDate(stale.date)} (${group?.earliestParty ?? res.party} people, ${daysOut(leadDays)})`
        : `Earliest ${pluralGoodSeats(res.party)}${asOfSuffix}: ${formatShortDate(stale.date)} (${daysOut(leadDays)})`;
    }
    // A day whose sessions have all started was never judged, so it is not part of the claims below.
    const judgedDays = res.dates.filter((d) => d.state !== "all-started");
    if (judgedDays.length < res.dates.length && judgedDays.every((d) => d.state === "not-cached")) {
      return "All sessions we know of have already started";
    }
    // Days are left out while a chain is missing, so the range runs to the last day, not the row count.
    const lastJudged = judgedDays[judgedDays.length - 1];
    if (!lastJudged) return "No sessions still to come that we know of";
    const range = `in the next ${pluralDays(lastJudged.leadDays + 1)}`;
    const hasFreshCheckedDate = res.dates.some(
      (d) => d.state === "no-qualifying-block" || d.state === "sold-held-now",
    );
    if (hasFreshCheckedDate) {
      return variesByDay
        ? `No good seats found for your group ${range}`
        : `No good ${res.party}-seat block found ${range}`;
    }
    return variesByDay
      ? `No fresh availability data for your group ${range}`
      : `No fresh availability data ${range}`;
  }
  const leadDays = res.earliestLeadDays ?? earliest.leadDays;
  const summaryLead = variesByDay
    ? `Earliest good seats for your group: ${formatShortDate(earliest.date)} (${group?.earliestParty ?? res.party} people, ${daysOut(leadDays)})`
    : `Earliest ${pluralGoodSeats(res.party)}: ${formatShortDate(earliest.date)} (${daysOut(leadDays)})`;
  let summary = summaryLead;
  if (earliest.soldHeldPct !== null && earliest.asOf) {
    summary += ` · ${clampPct(earliest.soldHeldPct)}% sold/held as of ${relativeTimeAgo(earliest.asOf, now)}`;
  }
  return summary;
}

/** Sub-case of the `not-cached` state, computed client-side from fields already in the payload
 *  (contract §3.1) — NOT a 6th state string; the API only ever sends the 5 exhaustive states. */
export type NotCachedSubState = "beyond-horizon" | "not-yet-ingested" | "no-sessions";

export function notCachedSubState(
  d: AvailabilityDate,
  res: Pick<AvailabilityResponse, "horizonDate" | "maxCachedDate">,
): NotCachedSubState {
  if (d.date > res.horizonDate) return "beyond-horizon";
  if (res.maxCachedDate === null || d.date > res.maxCachedDate) return "not-yet-ingested";
  return "no-sessions";
}

const NOT_CACHED_COPY: Record<NotCachedSubState, string> = {
  "beyond-horizon": "beyond current cache horizon",
  "not-yet-ingested": "not yet checked",
  "no-sessions": "no sessions",
};

const STATE_COPY: Record<Exclude<AvailabilityDate["state"], "not-cached">, string> = {
  "good-block": "Good seats available",
  "no-qualifying-block": "No qualifying block",
  "sold-held-now": "Sold/held now",
  stale: "Stale data",
  "all-started": "All sessions have started",
};

const SHORT_COPY: Record<AvailabilityDate["state"], string> = {
  "good-block": "Good",
  "no-qualifying-block": "None good",
  "sold-held-now": "Sold",
  stale: "Old",
  "all-started": "Started",
  "not-cached": "None",
};

/** The word printed on a day. The accessible label carries the full wording. */
export function cellShortLabel(d: AvailabilityDate): string {
  return SHORT_COPY[d.state];
}

/** "Hoyts and Reading could not be loaded" */
export function missingChainsNote(chains: readonly Chain[]): string {
  const names = chains.map(chainLabel);
  const last = names.pop();
  return `${names.length > 0 ? `${names.join(", ")} and ${last}` : last} could not be loaded`;
}

/** Full wording for a day's state. */
export function cellStateLabel(
  d: AvailabilityDate,
  res: Pick<AvailabilityResponse, "horizonDate" | "maxCachedDate">,
): string {
  if (d.state === "not-cached") return NOT_CACHED_COPY[notCachedSubState(d, res)];
  return STATE_COPY[d.state];
}

/** Full accessible label for a strip cell: date, state, lead days, and (when present) the
 *  block/sold-held numbers — contract §6's "tooltip/label showing leadDays and, when present,
 *  bestBlockScore/soldHeldPct." */
export function cellAccessibleLabel(
  d: AvailabilityDate,
  res: Pick<AvailabilityResponse, "horizonDate" | "maxCachedDate">,
  now: number = Date.now(),
): string {
  const parts = [`${formatShortDate(d.date)}: ${cellStateLabel(d, res)}`, `${daysOut(d.leadDays)}`];
  if (d.bestBlockScore !== null) parts.push(`best block score ${d.bestBlockScore}`);
  if (d.soldHeldPct !== null && d.asOf) {
    parts.push(`${clampPct(d.soldHeldPct)}% sold/held as of ${relativeTimeAgo(d.asOf, now)}`);
  }
  return parts.join(" · ");
}
