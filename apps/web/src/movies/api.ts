// Thin typed client for /options and the /catalog `titles` extension (docs/47a-contract.md).
// Both endpoints are being built in parallel by another agent — there is no live implementation
// yet. In dev mode, a network failure (or a /catalog response with no `titles` yet) falls back to
// the contract's fixture data so `npm run dev` and screenshots work without a live backend. In
// production this fallback never fires — a real failure surfaces as a real error to the caller.

import { API_BASE, fetchCatalog } from "../api";
import type { Chain } from "../types";
import type { AvailabilityResponse, CatalogCinema, CatalogTitle, CinemaOption, OptionsResponse, RareSession } from "./types";
import {
  AVAILABILITY_FIXTURE,
  AVAILABILITY_FIXTURES_BY_CHAIN,
  CATALOG_CINEMAS_FIXTURE,
  CATALOG_TITLES_FIXTURE,
  datedFromTomorrow,
  NO_GOOD_SEATS_AVAILABILITY_FIXTURE,
  NO_GOOD_SEATS_OPTIONS_FIXTURE,
  OPTIONS_FIXTURE,
  OPTIONS_FIXTURES_BY_CHAIN,
} from "./fixture";

async function getJson<T>(path: string, qs: URLSearchParams): Promise<T> {
  const query = qs.toString();
  const url = `${API_BASE}${path}${query ? `?${query}` : ""}`;
  const res = await fetch(url);
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) detail = body.error;
    } catch {
      /* non-JSON error body - keep statusText */
    }
    throw new Error(`${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export interface OptionsQuery {
  movieKey: string;
  party?: number;
  minScore?: number;
}

const isDev = (): boolean => {
  try {
    return Boolean((import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV);
  } catch {
    return false;
  }
};

/** Picks the matching dev-mode fixture by movieKey, so Screen 0's "No Great Seats Tonight" mock
 *  title actually renders the honest no-good-seats state rather than the Dune fixture. Every real
 *  /options call returns exactly one chain's options (contract §3/§6) — so the fixture must be
 *  selected (and never mixed) per the requested movieKey's chain, not a shared multi-chain blob. */
function fixtureFor(movieKey: string): OptionsResponse {
  if (movieKey === NO_GOOD_SEATS_OPTIONS_FIXTURE.movieKey) return datedFromTomorrow(NO_GOOD_SEATS_OPTIONS_FIXTURE);
  const chain = movieKey.split(":")[0];
  const fixture = (chain ? OPTIONS_FIXTURES_BY_CHAIN[chain] : undefined) ?? OPTIONS_FIXTURE;
  return { ...datedFromTomorrow(fixture), movieKey: movieKey || fixture.movieKey };
}

/** GET /options?movieKey&party&minScore. Falls back to the fixture in dev mode on any failure. */
export async function fetchOptions(q: OptionsQuery): Promise<OptionsResponse> {
  const qs = new URLSearchParams({ movieKey: q.movieKey });
  if (q.party !== undefined) qs.set("party", String(q.party));
  if (q.minScore !== undefined) qs.set("minScore", String(q.minScore));
  try {
    return await getJson<OptionsResponse>("/options", qs);
  } catch (err) {
    if (isDev()) {
      console.warn("[/options] live API unavailable, using contract fixture mock data", err);
      return fixtureFor(q.movieKey);
    }
    throw err;
  }
}

export interface CinemaOptionsQuery {
  chain: Chain;
  cinemaId: string;
  party: number;
  minScore: number;
}

/** GET /options for every film at one cinema, from the cache. Sample sessions in dev mode when it fails. */
export async function fetchCinemaOptions(q: CinemaOptionsQuery): Promise<{ options: CinemaOption[] }> {
  const qs = new URLSearchParams({
    chain: q.chain,
    cinemaId: q.cinemaId,
    party: String(q.party),
    minScore: String(q.minScore),
  });
  try {
    return await getJson<{ options: CinemaOption[] }>("/options", qs);
  } catch (err) {
    if (!isDev()) throw err;
    console.warn("[/options] live API unavailable, using contract fixture mock data", err);
    const films = CATALOG_TITLES_FIXTURE.filter((t) => t.chain === q.chain);
    return {
      options: films.flatMap(({ movieKey }) =>
        fixtureFor(movieKey)
          .options.filter((o) => o.cinemaId === q.cinemaId)
          .map((o) => ({ ...o, movieKey, sessionId: `${movieKey}-${o.sessionId}` })),
      ),
    };
  }
}

/** What the film list shows: every film with sessions, the cinemas the cache covers, and rare seats. */
export interface FilmCatalog {
  titles: CatalogTitle[];
  cinemas: CatalogCinema[];
  rare: RareSession[];
}

/** GET /catalog for the film list. Falls back to sample films in dev mode when there is no cache. */
export async function fetchFilmCatalog(): Promise<FilmCatalog> {
  const sample: FilmCatalog = { titles: CATALOG_TITLES_FIXTURE, cinemas: CATALOG_CINEMAS_FIXTURE, rare: [] };
  try {
    const res = (await fetchCatalog()) as Partial<FilmCatalog>;
    if (isDev() && !res.titles?.length) return sample;
    return { titles: res.titles ?? [], cinemas: res.cinemas ?? [], rare: res.rare ?? [] };
  } catch (err) {
    if (isDev()) {
      console.warn("[/catalog titles] live API unavailable, using contract fixture mock data", err);
      return sample;
    }
    throw err;
  }
}

export interface AvailabilityQuery {
  movieKey: string;
  party?: number;
  minScore?: number;
  cinemaId?: string;
  chain?: string;
}

/** Picks the matching dev-mode fixture by movieKey, mirroring fixtureFor() above (never mixing
 *  chains into one response). `cinemaId` is echoed onto the fixture per the contract's "echoes the
 *  request; null when unscoped" rule (§1.2) — the fixture itself is always cinema-unscoped. */
function fixtureForAvailability(movieKey: string, cinemaId?: string): AvailabilityResponse {
  const base =
    movieKey === NO_GOOD_SEATS_AVAILABILITY_FIXTURE.movieKey
      ? NO_GOOD_SEATS_AVAILABILITY_FIXTURE
      : (AVAILABILITY_FIXTURES_BY_CHAIN[movieKey.split(":")[0] ?? ""] ?? AVAILABILITY_FIXTURE);
  return { ...base, movieKey: movieKey || base.movieKey, cinemaId: cinemaId ?? null };
}

/** GET /availability?movieKey&party&minScore[&cinemaId|chain] (docs/47b-contract.md §1.1). Falls
 *  back to the contract fixture in dev mode on any failure — the same pattern fetchOptions uses,
 *  since /availability is being built in parallel by another agent and has no live implementation
 *  yet either. */
export async function fetchAvailability(q: AvailabilityQuery): Promise<AvailabilityResponse> {
  const qs = new URLSearchParams({ movieKey: q.movieKey });
  if (q.party !== undefined) qs.set("party", String(q.party));
  if (q.minScore !== undefined) qs.set("minScore", String(q.minScore));
  if (q.cinemaId !== undefined) qs.set("cinemaId", q.cinemaId);
  if (q.chain !== undefined) qs.set("chain", q.chain);
  try {
    return await getJson<AvailabilityResponse>("/availability", qs);
  } catch (err) {
    if (isDev()) {
      console.warn("[/availability] live API unavailable, using contract fixture mock data", err);
      return fixtureForAvailability(q.movieKey, q.cinemaId);
    }
    throw err;
  }
}
