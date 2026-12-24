import type { BestResponse, Cinema, Movie, ScoredSeatMap, AreaKind } from "./types";

// Empty => same-origin relative requests, served via the Vite dev/preview proxy
// (see vite.config.ts) or a reverse proxy in production. Set VITE_API_BASE to an
// absolute, CORS-enabled API URL to talk to it directly instead.
export const API_BASE: string = (
  (import.meta.env.VITE_API_BASE as string | undefined) ?? ""
).replace(/\/$/, "");

/** Seat-preference / scoring controls shared by /best and /seatmap. */
export interface ScoringParams {
  targetDepth: number;
  depthWeight: number;
  centralityWeight: number;
  allowedAreaKinds: AreaKind[];
  avoidPaired: boolean;
}

/**
 * Default scoring profile. Mirrors QueryForm DEFAULTS, so a session's seat map scores the same
 * from the film screen as from a search of its cinema.
 */
export const DEFAULT_SCORING: ScoringParams = {
  targetDepth: 0.65,
  depthWeight: 0.5,
  centralityWeight: 0.5,
  allowedAreaKinds: [],
  avoidPaired: false,
};

export interface BestQuery extends ScoringParams {
  chain: string;
  movieId: string;
  cinemaIds: string; // comma-separated, as typed
  date: string; // YYYY-MM-DD
  topN: number;
}

function scoringToParams(p: ScoringParams, qs: URLSearchParams): void {
  qs.set("targetDepth", String(p.targetDepth));
  qs.set("depthWeight", String(p.depthWeight));
  qs.set("centralityWeight", String(p.centralityWeight));
  qs.set("avoidPaired", String(p.avoidPaired));
  if (p.allowedAreaKinds.length > 0) {
    qs.set("allowedAreaKinds", p.allowedAreaKinds.join(","));
  }
}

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

export function fetchCinemas(chain: string): Promise<Cinema[]> {
  const qs = new URLSearchParams({ chain });
  return getJson<Cinema[]>("/cinemas", qs);
}

/** A movie cached in the catalog for a chain. `name` may be null when unresolved. */
export interface CatalogMovie {
  id: string;
  name: string | null;
  chain: string;
}

/** GET /catalog response. The film list reads its `titles` and `cinemas` (movies/api.ts). */
export interface CatalogResponse {
  movies: CatalogMovie[];
  cinemas: CatalogMovie[];
  dates: string[];
}

/** GET /catalog[?chain=]. Throws (via getJson) on non-2xx, incl. 503 when the API has no DB pool. */
export function fetchCatalog(chain?: string): Promise<CatalogResponse> {
  const qs = new URLSearchParams();
  if (chain) qs.set("chain", chain);
  return getJson<CatalogResponse>("/catalog", qs);
}

export function fetchMovies(
  chain: string,
  cinemaIds: string,
  date: string,
): Promise<Movie[]> {
  const qs = new URLSearchParams({ chain, cinemaIds, date });
  return getJson<Movie[]>("/movies", qs);
}

export function fetchBest(q: BestQuery): Promise<BestResponse> {
  const qs = new URLSearchParams({
    chain: q.chain,
    movieId: q.movieId,
    cinemaIds: q.cinemaIds,
    date: q.date,
    topN: String(q.topN),
  });
  scoringToParams(q, qs);
  return getJson<BestResponse>("/best", qs);
}

export function fetchSeatMap(
  chain: string,
  sessionId: string,
  scoring: ScoringParams,
): Promise<ScoredSeatMap> {
  const qs = new URLSearchParams({ chain, sessionId });
  scoringToParams(scoring, qs);
  return getJson<ScoredSeatMap>("/seatmap", qs);
}
