// One film across all its chains: fetch each chain, then merge what is still to come.
// Fetching and merging are separate so a page left open can drop sessions as they start.
//
// Requests per load: at most chains x (distinct headcounts + 1). One /options per headcount in use,
// and a single /availability, because everything in it that depends on the headcount is worked out from options.

import { isUpcoming, sydneyNow } from "../format";
import type { Chain } from "../types";
import {
  fetchAvailability as apiFetchAvailability,
  fetchOptions as apiFetchOptions,
  type AvailabilityQuery,
  type OptionsQuery,
} from "./api";
import { stablePartitionByDate } from "./byDate";
import { displayCinemaName } from "./present";
import type {
  AvailabilityDate,
  AvailabilityResponse,
  CatalogTitle,
  FitTier,
  Option,
  OptionsResponse,
} from "./types";

/** Requests in flight at once for one film. */
export const FILM_MAX_PARALLEL = 4;

export interface CinemaRef {
  chain: Chain;
  cinemaId: string;
}

export interface FilmCinema extends CinemaRef {
  name: string;
}

export const isCinema = (ref: CinemaRef | null, o: CinemaRef): boolean =>
  ref !== null && ref.chain === o.chain && ref.cinemaId === o.cinemaId;

export interface FilmQuery {
  entries: readonly Pick<CatalogTitle, "movieKey" | "chain">[];
  /** Headcount for every date without its own entry in `dayCounts`. */
  party: number;
  minScore: number;
  /** Plan-group headcounts by date. Leave out for one headcount. */
  dayCounts?: ReadonlyMap<string, number>;
}

interface FilmPart {
  chain: Chain;
  movieKey: string;
  byParty: Map<number, OptionsResponse>;
  failedParties: number[];
  error: string | null;
  /** null when its request failed. The film still shows: only sold figures and the horizon are lost. */
  availability: AvailabilityResponse | null;
}

/** Raw responses for one film. Pass to {@link buildFilm} with a clock. */
export interface FilmData {
  query: FilmQuery;
  parts: FilmPart[];
}

/**
 * - `ready`: has sessions still to come
 * - `all-started`: had sessions, and every one has started
 * - `empty`: covered, with no sessions for this film
 * - `not-covered`: the cache does not watch this chain, so it says nothing about the film
 * - `failed`: could not be loaded, so nothing is known
 */
export type FilmChainStatus = "ready" | "all-started" | "empty" | "not-covered" | "failed";

export interface FilmChain {
  chain: Chain;
  movieKeys: string[];
  status: FilmChainStatus;
  /** Set when any request for this chain failed, including when others worked (`status: "ready"`). */
  error: string | null;
  /** Headcounts whose request failed: this chain is missing from the dates that use them. */
  failedParties: number[];
  upcomingCount: number;
  startedCount: number;
}

/** Fits composeHeaderSummary and the date strip, for all chains together. */
export type FilmAvailability = Omit<AvailabilityResponse, "movieKey" | "cinemaId"> & {
  variesByDay: boolean;
  earliestParty: number | null;
};

export interface Film {
  /** Sessions still to come, "most together" first, each with its chain and `effectiveParty`. */
  options: Option[];
  chains: FilmChain[];
  /** Chains missing in whole or part. Name them beside any claim about seats. */
  failedChains: Chain[];
  /** Every cinema with a session, including one whose sessions have all started. By name. */
  cinemas: FilmCinema[];
  availability: FilmAvailability;
}

export interface FetchFilmDeps {
  fetchOptions?: (q: OptionsQuery) => Promise<OptionsResponse>;
  fetchAvailability?: (q: AvailabilityQuery) => Promise<AvailabilityResponse>;
  maxParallel?: number;
  /** Aborting stops requests that have not been sent yet. */
  signal?: AbortSignal;
}

async function runLimited(tasks: readonly (() => Promise<void>)[], limit: number, signal?: AbortSignal): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < tasks.length && !signal?.aborted) await tasks[next++]!();
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
}

/** Loads every chain of one film. Never rejects: a chain that fails is recorded on its own part. */
export async function fetchFilm(query: FilmQuery, deps: FetchFilmDeps = {}): Promise<FilmData> {
  const fetchOptions = deps.fetchOptions ?? apiFetchOptions;
  const fetchAvailability = deps.fetchAvailability ?? apiFetchAvailability;
  const { minScore } = query;
  const dayCounts = query.dayCounts ?? new Map<string, number>();
  const dayParties = [...new Set(dayCounts.values())];
  const parties = dayParties.length > 0 ? dayParties : [query.party];
  // The largest headcount: a day that has no block for a smaller one has none for this either, so
  // its "sold-held-now" still holds.
  const largestParty = Math.max(query.party, ...parties);

  const parts: FilmPart[] = query.entries.map(({ chain, movieKey }) => ({
    chain,
    movieKey,
    byParty: new Map(),
    failedParties: [],
    error: null,
    availability: null,
  }));

  const loadOptions = (part: FilmPart, party: number) => async (): Promise<void> => {
    try {
      part.byParty.set(party, await fetchOptions({ movieKey: part.movieKey, party, minScore }));
    } catch (err) {
      part.failedParties.push(party);
      part.error = err instanceof Error ? err.message : String(err);
    }
  };
  const optionTasks = parts.flatMap((part) => parties.map((party) => loadOptions(part, party)));
  const availabilityTasks = parts.map((part) => async () => {
    try {
      part.availability = await fetchAvailability({ movieKey: part.movieKey, party: largestParty, minScore });
    } catch {
      part.availability = null;
    }
  });

  const limit = deps.maxParallel ?? FILM_MAX_PARALLEL;
  await runLimited([...optionTasks, ...availabilityTasks], limit, deps.signal);

  // Every answer lists every session, so any one of them shows whether a day needs the default count.
  const needsDefault = parts.filter((part) => {
    const answers = [...part.byParty.values()];
    return answers.length === 0 || answers.some((r) => r.options.some((o) => !dayCounts.has(o.date)));
  });
  if (!parties.includes(query.party)) {
    await runLimited(needsDefault.map((part) => loadOptions(part, query.party)), limit, deps.signal);
  }
  return { query, parts };
}

const TIER_RANK: Record<FitTier, number> = { together: 2, nearby: 1, split: 0 };

/** The API's own order for one chain (docs/47a-contract.md §1.5), applied again across chains. */
function byMostTogether(a: Option, b: Option): number {
  return (
    TIER_RANK[b.fitTier] - TIER_RANK[a.fitTier] ||
    b.togetherCount - a.togetherCount ||
    (a.startsAt < b.startsAt ? -1 : a.startsAt > b.startsAt ? 1 : 0)
  );
}

/** A session cached without a start time cannot be shown to have started, so its date decides. */
export function isStillToCome(o: Option, now: { date: string; time: string }): boolean {
  return o.startsAt ? isUpcoming(o.startsAt, now) : o.date >= now.date;
}

const utcMidnight = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const MS_PER_DAY = 86_400_000;

function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let ms = utcMidnight(from); ms <= utcMidnight(to); ms += MS_PER_DAY) {
    out.push(new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}

interface Placed {
  part: FilmPart;
  option: Option;
}

function latest(values: readonly (string | null | undefined)[]): string | null {
  return values.reduce<string | null>((max, v) => (v && (max === null || v > max) ? v : max), null);
}

/**
 * One day's row, from the sessions still to come. Stricter than /availability on old data: a day only
 * says it has no good seats when every session left was checked recently.
 */
function buildDay(
  date: string,
  today: string,
  upcoming: readonly Placed[],
  hasStarted: boolean,
): { row: AvailabilityDate; staleScore: number | null } {
  const base = {
    date,
    leadDays: Math.round((utcMidnight(date) - utcMidnight(today)) / MS_PER_DAY),
    bestBlockScore: null,
    soldHeldPct: null,
    asOf: null,
  };
  if (upcoming.length === 0) {
    return { row: { ...base, state: hasStarted ? "all-started" : "not-cached" }, staleScore: null };
  }

  const bestScore = (state: "fresh" | "stale"): number | null =>
    upcoming.reduce<number | null>((best, { option: o }) => {
      if (o.freshness.state !== state || o.fitTier !== "together" || o.bestBlockScore === null) return best;
      return best === null ? o.bestBlockScore : Math.max(best, o.bestBlockScore);
    }, null);
  const freshScore = bestScore("fresh");
  const staleScore = bestScore("stale");

  // The API counts started sessions in these figures, so they are dropped once any has started. It
  // sends no seat totals, so percentages from several chains cannot be combined either.
  const rows = hasStarted
    ? []
    : [...new Set(upcoming.map((u) => u.part))].map((p) => p.availability?.dates.find((d) => d.date === date));
  const soldHeld = rows.length > 0 && rows.every((r) => r?.state === "sold-held-now");

  let state: AvailabilityDate["state"];
  if (freshScore !== null) state = "good-block";
  else if (upcoming.some((u) => u.option.freshness.state === "stale")) state = "stale";
  else state = soldHeld ? "sold-held-now" : "no-qualifying-block";

  return {
    row: {
      ...base,
      state,
      bestBlockScore: freshScore,
      soldHeldPct: rows.length === 1 ? (rows[0]?.soldHeldPct ?? null) : null,
      asOf: latest(upcoming.map((u) => u.option.freshness.asOf)),
    },
    staleScore,
  };
}

/** The same answers with every other cinema left out. Pass to {@link buildFilm} for a film at one cinema. */
export function onlyCinema(data: FilmData, cinema: CinemaRef): FilmData {
  const parts = data.parts
    .filter((part) => part.chain === cinema.chain)
    .map((part): FilmPart => {
      const answers = [...part.byParty];
      // /availability counts the whole chain, so its figure is this cinema's only on days no other one shows the film.
      const shared = new Set(
        answers.flatMap(([, res]) => res.options.filter((o) => !isCinema(cinema, o)).map((o) => o.date)),
      );
      return {
        ...part,
        byParty: new Map(
          answers.map(([party, res]) => [party, { ...res, options: res.options.filter((o) => isCinema(cinema, o)) }]),
        ),
        availability: part.availability && {
          ...part.availability,
          dates: part.availability.dates.filter((d) => !shared.has(d.date)),
        },
      };
    });
  return { ...data, parts };
}

/** `unknown` while its chain is missing in whole or part, so it is not called gone. */
export function cinemaStanding(whole: Film, cinema: CinemaRef): "listed" | "unknown" | "gone" {
  if (whole.cinemas.some((c) => isCinema(cinema, c))) return "listed";
  return whole.failedChains.includes(cinema.chain) ? "unknown" : "gone";
}

/** Merges a film's chains as they stand at `now`, leaving out every session that has started. */
export function buildFilm(data: FilmData, now: { date: string; time: string } = sydneyNow()): Film {
  const { query, parts } = data;
  const partyFor = (date: string): number => query.dayCounts?.get(date) ?? query.party;

  const upcoming: Placed[] = [];
  const started: Placed[] = [];
  for (const part of parts) {
    for (const [party, res] of part.byParty) {
      for (const o of res.options) {
        if (partyFor(o.date) !== party) continue;
        (isStillToCome(o, now) ? upcoming : started).push({ part, option: { ...o, effectiveParty: party } });
      }
    }
  }

  const chains = [...new Set(parts.map((p) => p.chain))].map((chain): FilmChain => {
    const own = parts.filter((p) => p.chain === chain);
    const upcomingCount = upcoming.filter((u) => u.part.chain === chain).length;
    const startedCount = started.filter((s) => s.part.chain === chain).length;
    const error = own.find((p) => p.error !== null)?.error ?? null;
    const covered = own.some((p) => [...p.byParty.values()].some((r) => r.freshness.coverage[chain] !== "not_cached"));
    let status: FilmChainStatus;
    if (upcomingCount > 0) status = "ready";
    else if (error !== null) status = "failed";
    else if (startedCount > 0) status = "all-started";
    else status = covered ? "empty" : "not-covered";
    return {
      chain,
      movieKeys: own.map((p) => p.movieKey),
      status,
      error,
      failedParties: [...new Set(own.flatMap((p) => p.failedParties))].sort((a, b) => a - b),
      upcomingCount,
      startedCount,
    };
  });
  const failedChains = chains.filter((c) => c.error !== null).map((c) => c.chain);

  const cinemas = new Map<string, FilmCinema>();
  for (const { option: o } of [...upcoming, ...started]) {
    const key = `${o.chain}:${o.cinemaId}`;
    if (!cinemas.get(key)?.name || o.cinemaName.trim()) {
      cinemas.set(key, { chain: o.chain, cinemaId: o.cinemaId, name: displayCinemaName(o) });
    }
  }

  const today = now.date;
  const maxCachedDate = latest(
    [...upcoming, ...started].map((p) => p.option.date).filter((d) => d >= today),
  );
  const dates: AvailabilityDate[] = [];
  let earliestStale: AvailabilityDate | null = null;
  for (const date of maxCachedDate === null ? [] : datesBetween(today, maxCachedDate)) {
    const party = partyFor(date);
    const missingChains = chains.filter((c) => c.failedParties.includes(party)).map((c) => c.chain);
    const { row: judged, staleScore } = buildDay(
      date,
      today,
      upcoming.filter((u) => u.option.date === date),
      started.some((s) => s.option.date === date),
    );
    // "No sessions" or "all started" would be a guess while a chain is missing, so the day is left out.
    if ((judged.state === "not-cached" || judged.state === "all-started") && missingChains.length > 0) continue;
    const row = missingChains.length > 0 ? { ...judged, missingChains } : judged;
    dates.push(row);
    if (earliestStale === null && row.state === "stale" && staleScore !== null) {
      earliestStale = { ...row, bestBlockScore: staleScore };
    }
  }
  const earliest = dates.find((d) => d.state === "good-block") ?? null;
  const headline = earliest ?? earliestStale;

  const partiesUsed = new Set([...upcoming, ...started].map((p) => partyFor(p.option.date)));
  const variesByDay = partiesUsed.size > 1;
  const onlyParty = partiesUsed.size === 1 ? [...partiesUsed][0]! : query.party;
  const ranked = upcoming.map((u) => u.option).sort(byMostTogether);

  return {
    // Counts from days with different headcounts do not compare, so rank within each day.
    options: variesByDay ? stablePartitionByDate(ranked) : ranked,
    chains,
    failedChains,
    cinemas: [...cinemas.values()].sort((a, b) => a.name.localeCompare(b.name)),
    availability: {
      party: headline ? partyFor(headline.date) : onlyParty,
      minScore: query.minScore,
      horizonDate: latest(parts.map((p) => p.availability?.horizonDate)) ?? maxCachedDate ?? today,
      maxCachedDate,
      earliest,
      earliestLeadDays: earliest?.leadDays ?? null,
      earliestStale,
      dates,
      variesByDay,
      earliestParty: headline ? partyFor(headline.date) : null,
    },
  };
}
