import type {
  ChainAdapter,
  SessionQuery,
  Cinema,
  Session,
  SeatMap,
  SeatArea,
  Seat,
  SeatStatus,
  ScreenFormat,
} from "@auscinema/core";
import { UpstreamError, createUpstreamRetry, isAbortError, localWallTime, safePosterUrl } from "@auscinema/core";

/**
 * Injectable HTTP-JSON fetcher so parsing can run against fixtures without network.
 * Village's read endpoints are all GET (no body, no auth) so the signature stays minimal,
 * mirroring Event/Hoyts.
 */
export type FetchJson = (url: string) => Promise<unknown>;

/**
 * Village Cinemas (AU) adapter - reverse-engineered.
 *
 * villagecinemas.com.au is a Next.js (App Router) site that *is* fronted by Cloudflare, but the
 * interstitial only guards the document routes - the JSON route handlers under `/api/...` answer a
 * plain browser `User-Agent` with no challenge, no auth, no subscription key. Three open feeds give
 * the whole chain:
 *
 *   - Sessions (the showtimes index): `GET /api/algolia/sessions/hits` - a server-side proxy over
 *     the site's Algolia "sessions" index. Unfiltered it returns ALL sessions (~11k, capped at 1000
 *     per call); facet filters narrow it server-side. Facet param = `f.<code>` where the codes are
 *     `c`=cinema.cinemaId, `m`=movie.movieHoCode, `d`=date, `x`=experience.vistaAttributeCode
 *     (mined from the bundle's `{accessibility:"a",cinemaIds:"c",dates:"d",...,movieHoCodes:"m"}`
 *     map and the `f.` prefix). Repeating a param ORs values within a facet; different facets AND.
 *     So one call with every `f.c`, plus `f.m` + `f.d`, returns exactly the wanted sessions. Each
 *     hit carries the full `cinema` object (id/name/state/suburb/coords) and `movie.movieHoCode` -
 *     so listCinemas just dedupes the cinema objects out of one unfiltered hits call (all 23 AU
 *     cinemas appear in the first 1000 hits).
 *
 *   - Seat map: `GET /api/session/seat-map?clientClass=WWW&cinemaId={id}&sessionId={id}` - returns a
 *     bare array of area objects, each `{ areaCategoryCode, areaNumber, description, rows:[ {
 *     physicalName, name, seats:[ Cell ] } ] }`. Without `clientClass` the route answers 400. The
 *     seat route needs BOTH cinemaId and sessionId, but
 *     ChainAdapter.getSeatMap only receives a session id - so Session.id is encoded as
 *     "{cinemaId}|{sessionId}" and split back here (cf. Hoyts/Reading).
 *
 * Cinema id is the Vista 3-digit site code (e.g. "027" = Albury, "272" = Airport West).
 * movieId is the Vista HO code (`movie.movieHoCode`, e.g. "HO00016727") - the portable movie id.
 *
 * GEOMETRY VERDICT: Village (Vista) EXPOSES explicit grid coordinates per seat - `position.row` and
 * `position.column` ints - true geometry, not array order. Vista numbers `position.row` front->back
 * DESCENDING (front row = highest) and `position.column` left->right DESCENDING, so we negate both
 * to honour the core contract (higher row = further back, col increases left->right; same encoding
 * as Event/Reading). `position.row` restarts in every area while columns share one grid, so
 * `stackRows` puts the areas behind one another. Structural gaps are emitted as cells with `status:-1` and an empty `seatId`
 * (e.g. id "A-empty-1") - we map those to `spacer` so column geometry stays aligned.
 */
export class VillageAdapter implements ChainAdapter {
  readonly chain = "village" as const;
  private readonly base = "https://villagecinemas.com.au";
  private readonly fetchJson: FetchJson;

  constructor(opts?: { fetchJson?: FetchJson }) {
    this.fetchJson = opts?.fetchJson ?? createDefaultFetchJson();
  }

  async listCinemas(): Promise<Cinema[]> {
    const raw = await this.fetchJson(`${this.base}/api/algolia/sessions/hits`);
    return parseCinemas(raw);
  }

  async listSessions(query: SessionQuery): Promise<Session[]> {
    const params = new URLSearchParams();
    for (const cinemaId of query.cinemaIds) params.append("f.c", cinemaId);
    if (query.movieId) params.append("f.m", query.movieId);
    if (query.date) params.append("f.d", query.date);
    const qs = params.toString();
    const raw = await this.fetchJson(`${this.base}/api/algolia/sessions/hits${qs ? `?${qs}` : ""}`);
    return parseSessions(raw, query, this.base);
  }

  async getSeatMap(sessionId: string, _opts?: { preview?: boolean }): Promise<SeatMap> {
    const { cinemaId, sid } = decodeSessionId(sessionId);
    const url =
      `${this.base}/api/session/seat-map` +
      `?clientClass=WWW&cinemaId=${encodeURIComponent(cinemaId)}&sessionId=${encodeURIComponent(sid)}`;
    const raw = await this.fetchJson(url);
    return parseSeatMap(sessionId, raw);
  }
}

// --- session id codec -------------------------------------------------------

/** "{cinemaId}|{sessionId}". Tolerates a bare session id (no cinema). */
function decodeSessionId(id: string): { cinemaId: string; sid: string } {
  const parts = id.split("|");
  if (parts.length >= 2) return { cinemaId: parts[0] ?? "", sid: parts[1] ?? "" };
  return { cinemaId: "", sid: id };
}

// --- HTTP -------------------------------------------------------------------

const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "application/json",
};

/**
 * Real network call: 15s timeout, jittered retries on timeout/network failure and HTTP
 * 429/502/503. One per adapter instance, so retry suspension is tracked per chain.
 */
function createDefaultFetchJson(): FetchJson {
  const withRetry = createUpstreamRetry();
  return async (url) => {
    const attempt = async (): Promise<unknown> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const res = await fetch(url, { headers: BROWSER_HEADERS, signal: controller.signal });
        if (!res.ok) {
          throw new UpstreamError(`Village request failed: ${res.status} ${res.statusText} (${url})`, {
            kind: "http",
            status: res.status,
          });
        }
        try {
          return await res.json();
        } catch (err) {
          throw new UpstreamError(`Village response was not valid JSON (${url})`, {
            kind: "parse",
            cause: err,
          });
        }
      } catch (err) {
        if (err instanceof UpstreamError) throw err;
        if (isAbortError(err)) {
          throw new UpstreamError(`Village request timed out (${url})`, { kind: "timeout", cause: err });
        }
        throw err; // raw network error retried below, then normalised
      } finally {
        clearTimeout(timer);
      }
    };
    try {
      return await withRetry(attempt);
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      throw new UpstreamError(`Village request failed (${url})`, { kind: "unknown", cause: err });
    }
  };
}

// --- Parsing ----------------------------------------------------------------

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

/** Algolia hits envelope: `{ hits:[...] }`. Tolerates a bare array too. */
function hits(raw: unknown): Json[] {
  const list = isObj(raw) ? arr(raw.hits) : arr(raw);
  return list.filter(isObj);
}

function mapFormat(attr: string, label: string): ScreenFormat {
  const raw = label || attr;
  const k = (attr || label).toLowerCase().replace(/[\s-]/g, "");
  let kind: ScreenFormat["kind"];
  if (k.includes("gold")) kind = "goldclass";
  else if (k.includes("imax")) kind = "imax";
  else if (k.includes("vmax")) kind = "vmax";
  else if (k.includes("vpremium") || k.includes("premium") || k.includes("suite")) kind = "premium";
  else if (k.includes("standard")) kind = "standard";
  else kind = "other"; // 4DX / Europa / Vjunior / Drive-In / VR Cinema - no core bucket
  return { kind, raw };
}

function parseSessions(raw: unknown, query: SessionQuery, base: string): Session[] {
  const out: Session[] = [];
  const wantCinemas = new Set(query.cinemaIds);
  for (const hit of hits(raw)) {
    const cinema = isObj(hit.cinema) ? hit.cinema : {};
    const movie = isObj(hit.movie) ? hit.movie : {};
    const experience = isObj(hit.experience) ? hit.experience : {};
    const cinemaId = str(cinema.cinemaId) ?? "";
    const movieId = str(movie.movieHoCode) ?? "";
    const date = str(hit.date) ?? "";
    // Defensive client-side filter - the feed is authoritative, but never trust a proxy blindly.
    if (wantCinemas.size && cinemaId && !wantCinemas.has(cinemaId)) continue;
    if (query.movieId && movieId && movieId !== query.movieId) continue;
    if (query.date && date && !date.startsWith(query.date)) continue;

    const sessionId = String(str(hit.sessionId) ?? num(hit.sessionId) ?? "");
    const attr = str(experience.vistaAttributeCode) ?? "";
    const label = str(experience.label) ?? "";
    const attributes = [...arr(hit.seatingAttributes), ...arr(hit.secondaryAttributes)]
      .map((a) => (isObj(a) ? str(a.code) ?? str(a.label) : str(a)))
      .filter((a): a is string => !!a);
    // Algolia hit carries the movie's poster as a nested Contentful asset; absolute ctfassets URL.
    const poster = isObj(movie.poster) ? movie.poster : {};
    const posterImage = isObj(poster.image) ? poster.image : {};
    const posterUrl = safePosterUrl(str(posterImage.url));

    out.push({
      chain: "village",
      // Composite so getSeatMap can rebuild the seat-route request (needs cinemaId + sessionId).
      id: `${cinemaId}|${sessionId}`,
      movieId,
      movieName: str(movie.title) ?? "",
      cinemaId,
      cinemaName: str(cinema.name) ?? "",
      startTime: localWallTime(str(hit.showtime) ?? "") || date,
      format: mapFormat(attr, label),
      seatsAvailable: num(hit.seatsAvailable),
      seatAllocation: hit.isAllocatedSeating === true,
      bookingUrl: `${base}/order/seats?cinemaId=${encodeURIComponent(
        cinemaId,
      )}&sessionId=${encodeURIComponent(sessionId)}`,
      ...(attributes.length ? { attributes } : {}),
      ...(posterUrl ? { posterUrl } : {}),
    });
  }
  return out;
}

// No `url`: Village's order pages need a session, and the feed carries no cinema page address.
function parseCinemas(raw: unknown): Cinema[] {
  const seen = new Map<string, Cinema>();
  for (const hit of hits(raw)) {
    const cinema = isObj(hit.cinema) ? hit.cinema : undefined;
    if (!cinema) continue;
    const id = str(cinema.cinemaId) ?? "";
    if (!id || seen.has(id)) continue;
    const name = str(cinema.name) ?? str(cinema.suburb) ?? "";
    const region = str(cinema.state);
    seen.set(id, {
      chain: "village",
      id,
      name,
      ...(region ? { region } : {}),
    });
  }
  return [...seen.values()];
}

function mapAreaKind(description: unknown): SeatArea["kind"] {
  const c = (str(description) ?? "").toLowerCase().replace(/\s/g, ""); // Village writes "Day Bed"
  if (c.includes("gold")) return "goldclass";
  if (c.includes("premium") || c.includes("platinum") || c.includes("suite")) return "premium";
  if (c.includes("daybed") || c.includes("bean")) return "daybed";
  if (c.includes("recliner") || c.includes("lounge") || c.includes("sofa")) return "recliner";
  if (c.includes("companion") || c.includes("carer")) return "companion";
  if (c.includes("standard")) return "standard";
  return "other";
}

/** A cell with no real `seatId` (or Vista status -1) is a structural gap/aisle, not a seat. */
function isSpacerCell(cell: Json): boolean {
  return num(cell.status) === -1 || !str(cell.seatId);
}

const seatTypeOf = (cell: Json): string => str(cell.seatType)?.toLowerCase() ?? "";

/** Seat types anyone may book. A new type stays not free until it is added here. */
const BOOKABLE_TYPES = new Set(["standard", "recliner", "daybed", "bean-bag"]);

/** Vista codes for plain, wheelchair and carer seats. Any other code is a seat Village holds back. */
const SEAT_CODES = new Set([0, 3, 7]);

/** Free only when `available`, the status code and the seat type all say so. */
function mapSeatStatus(cell: Json): SeatStatus {
  if (isSpacerCell(cell)) return "spacer";
  const code = num(cell.status);
  if (cell.available === false) {
    return code !== undefined && SEAT_CODES.has(code) ? "sold" : "unavailable";
  }
  if (cell.available !== true) return "unavailable";
  const type = seatTypeOf(cell);
  if (type === "carer") return "companion";
  if (type === "wheelchair") return "special"; // "available" would let it become a best pick
  return code === 0 && BOOKABLE_TYPES.has(type) ? "available" : "unavailable";
}

interface PlacedRow {
  /** Core row: higher = further back. */
  row: number;
  cells: Json[];
}

function firstRowLabel(area: Json): string | undefined {
  return arr(area.rows)
    .map((r) => (isObj(r) ? str(r.name) : undefined))
    .find((name) => !!name);
}

/** Front to back by printed row letter, A..Z before AA. */
function compareAreas(a: Json, b: Json): number {
  const x = firstRowLabel(a);
  const y = firstRowLabel(b);
  if (x === undefined || y === undefined) return 0;
  return x.length - y.length || (x < y ? -1 : x > y ? 1 : 0);
}

/**
 * Give every row of every area one core row. Vista restarts `position.row` at 0 in each area, so
 * areas go behind one another, and a row printed with the same letter in two areas is one row.
 */
function stackRows(areas: Json[]): Map<Json, PlacedRow[]> {
  const placed = new Map<Json, PlacedRow[]>();
  const rowByLabel = new Map<string, number>();
  let next = 0;
  for (const area of [...areas].sort(compareAreas)) {
    const rows = arr(area.rows)
      .filter(isObj)
      .map((r) => {
        const cells = arr(r.seats).filter(isObj);
        const pos = cells
          .map((c) => (isObj(c.position) ? num(c.position.row) : undefined))
          .find((n) => n !== undefined && n >= 0);
        return { label: str(r.name) ?? "", cells, pos };
      });
    const front = Math.max(...rows.map((r) => r.pos ?? 0), 0);
    // A walkway row is sent as position -1: it goes right behind the row listed before it, and any
    // listed before the first real row go in front of it.
    let depth = -1 - Math.max(rows.findIndex((r) => r.pos !== undefined), 0);
    const local = rows.map((r) => {
      depth = r.pos !== undefined ? front - r.pos : depth + 1;
      return { ...r, depth };
    });
    const frontmost = Math.min(...local.map((r) => r.depth), 0);
    const shared = local.find((r) => r.label && rowByLabel.has(r.label));
    const offset = shared ? (rowByLabel.get(shared.label) ?? 0) - shared.depth : next - frontmost;
    placed.set(
      area,
      local.map((r) => {
        const row = offset + r.depth;
        if (r.label && !rowByLabel.has(r.label)) rowByLabel.set(r.label, row);
        next = Math.max(next, row + 1);
        return { row, cells: r.cells };
      }),
    );
  }
  return placed;
}

function parseSeatMap(sessionId: string, raw: unknown): SeatMap {
  const areasRaw = arr(raw).filter(isObj);
  const seats: Seat[] = [];
  const areaSeen = new Map<string, SeatArea>();
  const rowsByArea = stackRows(areasRaw);

  for (const area of areasRaw) {
    const areaCode = str(area.areaCategoryCode) ?? "";
    const description = str(area.description) ?? "";
    if (areaCode && !areaSeen.has(areaCode)) {
      areaSeen.set(areaCode, {
        id: areaCode,
        name: description || areaCode,
        ...(description ? { code: description } : {}),
        kind: mapAreaKind(description),
      });
    }
    for (const { row: coreRow, cells } of rowsByArea.get(area) ?? []) {
      for (const cell of cells) {
        const status = mapSeatStatus(cell);
        // Vista counts columns right to left, so negate to make col increase left->right.
        const physCol = isObj(cell.position) ? num(cell.position.column) : undefined;
        const coreCol = physCol !== undefined ? -physCol : 0;

        if (status === "spacer") {
          seats.push({
            id: "",
            rowLabel: str(cell.row) ?? "",
            row: coreRow,
            col: coreCol,
            status: "spacer",
            areaId: areaCode,
          });
          continue;
        }

        const seatId = str(cell.seatId) ?? "";
        const type = seatTypeOf(cell);
        seats.push({
          id: seatId,
          name: seatId || undefined,
          rowLabel: str(cell.row) ?? "",
          row: coreRow,
          col: coreCol,
          status,
          areaId: str(cell.areaCategoryCode) ?? areaCode,
          ...(type === "recliner" ? { premium: true } : {}),
          ...(type === "wheelchair" ? { accessible: true } : {}),
          ...(type === "daybed" ? { paired: true } : {}),
        });
      }
    }
  }

  // Where two areas share a printed row, each fills the other's seats with gaps: the seat wins.
  const seatAt = new Set(seats.filter((s) => s.status !== "spacer").map((s) => `${s.row}|${s.col}`));

  return {
    chain: "village",
    sessionId,
    areas: [...areaSeen.values()],
    seats: seats.filter((s) => s.status !== "spacer" || !seatAt.has(`${s.row}|${s.col}`)),
    geometryConfidence: "exact",
  };
}
