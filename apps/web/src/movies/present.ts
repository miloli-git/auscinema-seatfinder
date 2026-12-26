// Small presentation helpers for the option cards. Kept separate from the API-shape module
// (types.ts) so display formatting can be unit-tested without dragging in components.

import { chainLabel, relativeTimeAgo } from "../format";
import type { SeatPick } from "../seatPick";
import type { Chain, ScoredSeat } from "../types";
import type { Option, OptionFreshness } from "./types";

/** Hoyts links the print file, up to 16 MB. Its image host resizes on request; 600 px covers a card on a 3x phone. */
export function cardPosterUrl(url: string): string {
  if (!url.startsWith("https://imgix.hoyts.com.au/")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}w=600&fit=max&auto=format,compress`;
}

/**
 * Contract §5's "cinemaName never empty" holds only in steady state — the API's blank-name
 * backfill is a cache-only COALESCE onto the most recent non-blank name per (chain, cinemaId), so
 * Hoyts/Reading rows can still arrive with `cinemaName: ""` during a transition window (pre-first-
 * post-fix-ingest). Degrade gracefully to the chain label rather than rendering blank.
 */
export function displayCinemaName(o: Option): string {
  return o.cinemaName.trim() || chainLabel(o.chain);
}

/**
 * #84 defense-in-depth: even with the server-side title-resolution fix (the `/options` +
 * `/catalog` movieTitle self-heal), a blank title can still reach the client during a transition
 * window (a movie genuinely never named upstream, or not yet re-ingested post-fix) — same
 * transitional gap `displayCinemaName` above already accepts for cinemaName. A raw `chain:movieId`
 * key (e.g. `hoyts:HO00010001`) must never stand in for a title, so this degrades to an honest
 * "Untitled" label scoped by chain instead — mirrors `displayCinemaName`'s fallback-to-chain-label
 * shape, never leaks the numeric id.
 */
export function displayMovieTitle(title: string, chain: Chain): string {
  return title.trim() || `Untitled (${chainLabel(chain)})`;
}

/** Parses the `<chain>:<movieId>` movieKey's chain prefix (contract §3 shape) for display-only use
 *  (e.g. `displayMovieTitle`'s fallback) — never used to reconstruct or expose the numeric id. */
export function chainFromMovieKey(movieKey: string): Chain {
  return movieKey.slice(0, movieKey.indexOf(":")) as Chain;
}

/** Format badge for an Option (contract §1.4's classifier already ran server-side — this just
 *  renders the result). Mirrors ../format.ts's formatBadge() shape for the shared .tag--format CSS. */
export function optionFormatBadge(o: Option): { label: string; premium: boolean } | null {
  if (!o.isLargeFormat) return null;
  const label = o.format.trim() || (o.formatRank === 2 ? "IMAX" : "Large format");
  return { label, premium: true };
}

/**
 * Fit-tier readout (docs/47a-contract.md §1.5's together/nearby/split algorithm).
 *
 * 47c fixes #10/#11: "N nearby" was ambiguous (seats? people? party?) and "N of {party}" repeated
 * the exact "only N can attend" misread the 2026-06-26 review flagged — both are about SEAT
 * adjacency, never headcount/attendance, so the copy now says "seats" explicitly and states plainly
 * whether they're together or not:
 * - nearby: a smaller adjacent block than the full party was found (§1.5 step 2) — togetherCount
 *   seats ARE together, just not the whole party.
 * - split: no adjacent run of 2+ was found (§1.5 step 3) — togetherCount is individual, non-adjacent
 *   seats, capped at party; explicitly "(not adjacent)" so it can't be misread as an attendance cap.
 *
 * `party` is the effective party for the option's own list context; 47c fix #3's group-mode fan-out
 * stamps `o.effectiveParty` on each option with the headcount that actually produced its fitTier —
 * that always wins over the list-level `party` fallback so a card's claim is honest for its own day.
 *
 * Returns null (no chip at all) for a solo party's "together" fit — "All 1 together" states nothing
 * about a single seat, so the card drops the chip rather than render a tautology (#99).
 */
export function fitTierLabel(o: Option, party: number): string | null {
  const effectiveParty = o.effectiveParty ?? party;
  switch (o.fitTier) {
    case "together":
      return effectiveParty === 1 ? null : `All ${o.togetherCount} together`;
    case "nearby":
      return `${o.togetherCount} together, not all ${effectiveParty}`;
    case "split":
      return `${o.togetherCount} of ${effectiveParty} seats (not adjacent)`;
  }
}

/** Seats for the whole party together, all above the minimum score. */
export function hasGoodSeats(o: Option): boolean {
  return o.fitTier === "together" && o.bestBlockScore !== null;
}

/** Why the live map is worse than the score in the list, or null when it is not or the two do not compare. */
export function soldSinceNote(
  option: Option,
  scored: readonly ScoredSeat[],
  pick: SeatPick | null,
  party: number,
  minScore: number,
  now: number = Date.now(),
): string | null {
  const listed = option.bestBlockScore;
  // A change of party or minimum shows at once, before the list has its scores for it.
  if (listed === null || !hasGoodSeats(option) || (option.effectiveParty ?? 1) !== party || listed < minScore) return null;
  const left = pick ? pick.score : party <= 1 ? Math.max(0, ...scored.map((s) => s.score)) : 0;
  if (left >= listed) return null;
  return `The list said ${listed}, checked ${relativeTimeAgo(option.freshness.asOf, now)}. Seats have likely sold since`;
}

export function noGoodSeatsLabel(party: number): string {
  return party === 1 ? "No good seat" : `No good seats for ${party} together`;
}

/**
 * What to say above a day's cinemas when none of its sessions is known to have good seats now.
 * `cinema` is the one the list is limited to.
 */
export function dayNotice(
  dayOptions: readonly Option[],
  minScore: number,
  now: number = Date.now(),
  cinema: string | null = null,
): string | null {
  const first = dayOptions[0];
  if (!first) return null;
  const good = dayOptions.filter(hasGoodSeats);
  if (good.some((o) => o.freshness.state === "fresh")) return null;
  if (good.length > 0) {
    const newest = good.map((o) => o.freshness.asOf).sort().at(-1)!;
    return `The good seats here were last checked ${relativeTimeAgo(newest, now)}, so they may have gone.`;
  }
  const party = first.effectiveParty ?? 1;
  const seats = party === 1 ? "a seat" : `${party} seats together`;
  const session = cinema === null ? "No session" : `No session at ${cinema}`;
  return dayOptions.some((o) => o.freshness.state === "stale")
    ? `${session} had ${seats} scoring ${minScore} or more when last checked, and some of those checks are old. Every session is still listed.`
    : `${session} has ${seats} scoring ${minScore} or more. Every session is still listed.`;
}

/**
 * Honest per-card freshness readout (contract §1.3: per-card state is only "fresh" or "stale" —
 * "not-cached" is reserved for the whole-response coverage object and can never appear here).
 * `now` is injectable for deterministic tests.
 */
export function freshnessLabel(f: OptionFreshness, now: number = Date.now()): string {
  const ms = Math.max(0, now - new Date(f.asOf).getTime());
  const hours = Math.round(ms / 3_600_000);
  const asOfText = hours < 1 ? "moments ago" : `${hours}h ago`;
  return f.state === "stale" ? `Stale · as of ${asOfText}` : `As of ${asOfText}`;
}
