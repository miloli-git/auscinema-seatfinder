import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EventCinemasAdapter, type FetchJson } from "@auscinema/adapter-event";
import {
  UpstreamError,
  type Chain,
  type ChainAdapter,
  type Cinema,
  type SeatMap,
  type Session,
  type SessionQuery,
} from "@auscinema/core";
import { buildServer } from "./index.js";

// --- Lightweight in-memory ChainAdapter for route-level tests (no fixtures, no network). -----

interface FakeAdapterOpts {
  chain?: Chain;
  cinemas?: Cinema[];
  sessions?: Session[];
  listSessions?: (q: SessionQuery) => Promise<Session[]>;
  getSeatMap?: (sessionId: string) => Promise<SeatMap>;
  seatMapCalls?: string[];
}

/** A one-available-seat map so the seat scorer has something to rank. */
function tinySeatMap(sessionId: string, chain: Chain): SeatMap {
  return {
    chain,
    sessionId,
    areas: [{ id: "1", name: "Standard", kind: "standard" }],
    seats: [
      { id: `${sessionId}-s1`, name: "A1", rowLabel: "A", row: 0, col: 0, status: "available", areaId: "1" },
      { id: `${sessionId}-s2`, name: "B1", rowLabel: "B", row: 1, col: 0, status: "available", areaId: "1" },
    ],
    geometryConfidence: "exact",
  };
}

function manySeatMap(sessionId: string, chain: Chain, count: number): SeatMap {
  return {
    chain,
    sessionId,
    areas: [{ id: "1", name: "Standard", kind: "standard" }],
    seats: Array.from({ length: count }, (_, i) => ({
      id: `${sessionId}-s${i + 1}`,
      name: `A${i + 1}`,
      rowLabel: "A",
      row: i,
      col: i,
      status: "available",
      areaId: "1",
    })),
    geometryConfidence: "exact",
  };
}

function makeSession(id: string, chain: Chain, seatsAvailable?: number): Session {
  return {
    chain,
    id,
    movieId: "m1",
    movieName: "Test Movie",
    cinemaId: "c1",
    cinemaName: "Test Cinema",
    startTime: "2026-07-21T09:30",
    format: { kind: "standard", raw: "Standard" },
    seatsAvailable,
    seatAllocation: true,
    bookingUrl: `https://example.test/book?sessionId=${id}`,
  };
}

function fakeAdapter(opts: FakeAdapterOpts = {}): ChainAdapter {
  const chain = opts.chain ?? "event";
  return {
    chain,
    async listCinemas(): Promise<Cinema[]> {
      return opts.cinemas ?? [];
    },
    async listSessions(q: SessionQuery): Promise<Session[]> {
      if (opts.listSessions) return opts.listSessions(q);
      return opts.sessions ?? [];
    },
    async getSeatMap(sessionId: string): Promise<SeatMap> {
      opts.seatMapCalls?.push(sessionId);
      if (opts.getSeatMap) return opts.getSeatMap(sessionId);
      return tinySeatMap(sessionId, chain);
    },
  };
}

// Fixtures are committed in the event adapter package. Compiled test runs from
// packages/api/dist/, so ../../adapters/event/fixtures/ resolves to packages/adapters/event/fixtures/.
function loadFixture(name: string): unknown {
  const url = new URL(`../../adapters/event/fixtures/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

/**
 * Build a real EventCinemasAdapter whose injected fetchJson routes to the committed fixtures
 * by URL, so the server exercises the genuine adapter parsing with zero network.
 */
function stubEventAdapter(): EventCinemasAdapter {
  const sessions = loadFixture("getsessions.burwood.odyssey.json");
  const seating = loadFixture("getseating.session-15433720.json");
  const fetchJson: FetchJson = async (url) => {
    if (url.includes("/Cinemas/GetSessions")) return sessions;
    if (url.includes("/Ticketing/Order/GetSeating")) return seating;
    if (url.includes("/api/cinemas/JsonLd")) return [];
    throw new Error(`unexpected url in stub: ${url}`);
  };
  return new EventCinemasAdapter({ fetchJson });
}

function app() {
  return buildServer({ adapters: { event: stubEventAdapter() }, logger: false });
}

test("GET /healthz -> 200 with the root package.json version", async () => {
  const server = app();
  const res = await server.inject({ method: "GET", url: "/healthz" });
  assert.equal(res.statusCode, 200);
  const root = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  assert.deepEqual(res.json(), { ok: true, version: root.version });
});

test("GET /sessions returns fixture sessions; missing param -> 400", async () => {
  const server = app();
  const ok = await server.inject({
    method: "GET",
    url: "/sessions?chain=event&movieId=19797&cinemaIds=58&date=2026-07-21",
  });
  assert.equal(ok.statusCode, 200);
  const sessions = ok.json() as Array<{ id: string; movieName: string }>;
  assert.equal(sessions.length, 8);
  assert.equal(sessions[0]!.id, "15433720");
  assert.equal(sessions[0]!.movieName, "The Odyssey");

  const missing = await server.inject({ method: "GET", url: "/sessions?chain=event&movieId=19797" });
  assert.equal(missing.statusCode, 400);
  assert.ok((missing.json() as { error: string }).error.length > 0);
});

test("GET /seatmap returns scored seats sorted desc, scores in 0..100", async () => {
  const server = app();
  const res = await server.inject({
    method: "GET",
    url: "/seatmap?chain=event&sessionId=15433720",
  });
  assert.equal(res.statusCode, 200);
  const body = res.json() as {
    sessionId: string;
    seats: unknown[];
    scored: Array<{ seat: { name?: string }; score: number }>;
  };
  assert.equal(body.sessionId, "15433720");
  assert.ok(body.scored.length > 0, "expected scored seats");
  for (const { score } of body.scored) {
    assert.ok(score >= 0 && score <= 100, `score ${score} out of range`);
  }
  // Sorted best-first.
  for (let i = 1; i < body.scored.length; i++) {
    assert.ok(body.scored[i - 1]!.score >= body.scored[i]!.score, "scored not sorted desc");
  }
});

test("GET /best orders sessions by best seat; unknown chain -> 400", async () => {
  const server = app();
  const res = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=19797&cinemaIds=58&date=2026-07-21",
  });
  assert.equal(res.statusCode, 200);
  const body = res.json() as {
    sessions: Array<{ bestScore: number; bookingUrl: string; topSeats: unknown[] }>;
    skipped: unknown[];
  };
  assert.ok(body.sessions.length > 0, "expected scored sessions");
  for (let i = 1; i < body.sessions.length; i++) {
    assert.ok(
      body.sessions[i - 1]!.bestScore >= body.sessions[i]!.bestScore,
      "sessions not ordered by best seat desc",
    );
  }
  assert.ok(body.sessions[0]!.bookingUrl.includes("sessionId="));
  assert.ok(body.sessions[0]!.topSeats.length <= 5);

  const unknown = await server.inject({
    method: "GET",
    url: "/best?chain=nope&movieId=1&cinemaIds=1&date=2026-07-21",
  });
  assert.equal(unknown.statusCode, 400);
});

// --- /movies route (distinct movies, deduped + sorted) ---------------------

test("/movies dedupes by movieId and sorts by name; missing param -> 400", async () => {
  const seen: SessionQuery[] = [];
  const sessions: Session[] = [
    { ...makeSession("s1", "event", 100), movieId: "m-zoo", movieName: "Zootopia" },
    { ...makeSession("s2", "event", 90), movieId: "m-zoo", movieName: "Zootopia" },
    { ...makeSession("s3", "event", 80), movieId: "m-alien", movieName: "Alien" },
  ];
  const adapter = fakeAdapter({
    listSessions: async (q) => {
      seen.push(q);
      return sessions;
    },
  });
  const server = buildServer({ adapters: { event: adapter }, logger: false });

  const ok = await server.inject({
    method: "GET",
    url: "/movies?chain=event&cinemaIds=c1,c2&date=2026-07-21",
  });
  assert.equal(ok.statusCode, 200);
  const body = ok.json() as Array<{ id: string; name: string }>;
  assert.deepEqual(body, [
    { id: "m-alien", name: "Alien" },
    { id: "m-zoo", name: "Zootopia" },
  ]);
  // Called with empty movieId (all movies) and the parsed cinemaIds.
  assert.equal(seen[0]!.movieId, "");
  assert.deepEqual(seen[0]!.cinemaIds, ["c1", "c2"]);

  const missing = await server.inject({ method: "GET", url: "/movies?chain=event&date=2026-07-21" });
  assert.equal(missing.statusCode, 400);
  assert.ok((missing.json() as { error: string }).error.length > 0);
});

// --- Gap 1: rate limiting ---------------------------------------------------

test("rate limit: Nth request over the limit -> 429 with {error} shape", async () => {
  const server = buildServer({
    adapters: { event: stubEventAdapter() },
    rateLimit: { max: 3, windowMs: 60_000 },
    logger: false,
  });
  const codes: number[] = [];
  for (let i = 0; i < 4; i++) {
    const res = await server.inject({ method: "GET", url: "/healthz" });
    codes.push(res.statusCode);
  }
  // First 3 allowed, 4th rejected.
  assert.deepEqual(codes.slice(0, 3), [200, 200, 200]);
  assert.equal(codes[3], 429);

  const limited = await server.inject({ method: "GET", url: "/healthz" });
  assert.equal(limited.statusCode, 429);
  const body = limited.json() as { error?: string };
  assert.equal(typeof body.error, "string");
  assert.ok((body.error ?? "").length > 0, "429 keeps the central {error} shape");
});

test("rate limit: disabled (rateLimit:false) lets many requests through", async () => {
  const server = buildServer({
    adapters: { event: stubEventAdapter() },
    rateLimit: false,
    logger: false,
  });
  for (let i = 0; i < 20; i++) {
    const res = await server.inject({ method: "GET", url: "/healthz" });
    assert.equal(res.statusCode, 200);
  }
});

test("rate limit: forwarded clients behind Caddy get separate buckets", async () => {
  const server = buildServer({
    adapters: { event: stubEventAdapter() },
    rateLimit: { max: 1, windowMs: 60_000 },
    logger: false,
  });

  const firstClient = { "x-forwarded-for": "203.0.113.10" };
  const secondClient = { "x-forwarded-for": "203.0.113.11" };

  const first = await server.inject({ method: "GET", url: "/healthz", headers: firstClient });
  assert.equal(first.statusCode, 200);

  const sameClient = await server.inject({ method: "GET", url: "/healthz", headers: firstClient });
  assert.equal(sameClient.statusCode, 429);

  const otherClient = await server.inject({ method: "GET", url: "/healthz", headers: secondClient });
  assert.equal(otherClient.statusCode, 200);
});

test("rate limit: IPv6 visitors share a bucket per /64, IPv4 visitors get one each", async () => {
  const server = buildServer({
    adapters: { event: stubEventAdapter() },
    rateLimit: { max: 1, windowMs: 60_000 },
    logger: false,
  });
  const statusFor = async (visitor: string) => {
    const headers = { "x-forwarded-for": visitor };
    return (await server.inject({ method: "GET", url: "/healthz", headers })).statusCode;
  };

  assert.equal(await statusFor("2001:db8:1:1::1"), 200);
  assert.equal(await statusFor("2001:db8:1:1::2"), 429, "same /64");
  assert.equal(await statusFor("2001:db8:1:2::1"), 200, "another /64");
  assert.equal(await statusFor("203.0.113.10"), 200);
  assert.equal(await statusFor("203.0.113.11"), 200, "another IPv4 address");
});

test("trust proxy: forwarded addresses count only when a private proxy sends them", async () => {
  const server = buildServer({
    adapters: { event: stubEventAdapter() },
    rateLimit: { max: 1, windowMs: 60_000 },
    logger: false,
  });
  const seen: string[] = [];
  server.addHook("onRequest", async (req) => {
    seen.push(req.ip);
  });
  const statusFor = async (remoteAddress: string, forwardedFor: string) => {
    const headers = { "x-forwarded-for": forwardedFor };
    return (await server.inject({ method: "GET", url: "/healthz", remoteAddress, headers })).statusCode;
  };

  const proxy = "172.18.0.5";
  assert.equal(await statusFor(proxy, "203.0.113.10"), 200);
  assert.equal(await statusFor(proxy, "203.0.113.11"), 200);
  assert.equal(await statusFor(proxy, "203.0.113.10"), 429);

  // A public peer that changes the header on each request stays in its own single bucket.
  const direct = "198.51.100.7";
  assert.equal(await statusFor(direct, "203.0.113.20"), 200);
  assert.equal(await statusFor(direct, "203.0.113.21"), 429);

  assert.deepEqual(seen, ["203.0.113.10", "203.0.113.11", "203.0.113.10", direct, direct]);
});

// --- Gap 2: /best session cap (no silent truncation) ------------------------

test("/best caps fan-out to maxSessions and reports droppedSessions", async () => {
  const seatMapCalls: string[] = [];
  const sessions = [
    makeSession("s-lo", "event", 10),
    makeSession("s-hi", "event", 200),
    makeSession("s-mid", "event", 120),
    makeSession("s-unknown", "event", undefined),
  ];
  const adapter = fakeAdapter({ sessions, seatMapCalls });
  const server = buildServer({ adapters: { event: adapter }, maxSessions: 2, logger: false });

  const res = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21",
  });
  assert.equal(res.statusCode, 200);
  const body = res.json() as {
    sessions: Array<{ session: { id: string } }>;
    consideredSessions: number;
    droppedSessions: number;
  };
  // 4 allocatable candidates, capped to 2 -> 2 dropped, only 2 seat maps fetched.
  assert.equal(body.consideredSessions, 2);
  assert.equal(body.droppedSessions, 2);
  assert.equal(seatMapCalls.length, 2);
  // Cap keeps the highest-availability sessions (200 and 120), not the low/undefined ones.
  assert.deepEqual([...seatMapCalls].sort(), ["s-hi", "s-mid"]);
});

test("/best ?maxSessions= query override can lower the server cap", async () => {
  const seatMapCalls: string[] = [];
  const sessions = [
    makeSession("a", "event", 50),
    makeSession("b", "event", 40),
    makeSession("c", "event", 30),
  ];
  const adapter = fakeAdapter({ sessions, seatMapCalls });
  const server = buildServer({ adapters: { event: adapter }, maxSessions: 40, logger: false });

  const res = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21&maxSessions=1",
  });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { consideredSessions: number; droppedSessions: number };
  assert.equal(body.consideredSessions, 1);
  assert.equal(body.droppedSessions, 2);
  assert.equal(seatMapCalls.length, 1);
});

test("/best ?maxSessions= cannot exceed the server cap and ignores junk", async () => {
  const seatMapCalls: string[] = [];
  const sessions = [
    makeSession("a", "event", 50),
    makeSession("b", "event", 40),
    makeSession("c", "event", 30),
  ];
  const adapter = fakeAdapter({ sessions, seatMapCalls });
  const server = buildServer({ adapters: { event: adapter }, maxSessions: 2, logger: false });

  const huge = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21&maxSessions=10000",
  });
  assert.equal(huge.statusCode, 200);
  const hugeBody = huge.json() as { consideredSessions: number; droppedSessions: number };
  assert.equal(hugeBody.consideredSessions, 2);
  assert.equal(hugeBody.droppedSessions, 1);
  assert.equal(seatMapCalls.length, 2);

  seatMapCalls.length = 0;
  const junk = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21&maxSessions=bogus",
  });
  assert.equal(junk.statusCode, 200);
  const junkBody = junk.json() as { consideredSessions: number; droppedSessions: number };
  assert.equal(junkBody.consideredSessions, 2);
  assert.equal(junkBody.droppedSessions, 1);
  assert.equal(seatMapCalls.length, 2);
});

test("/best clamps topN to the supported range", async () => {
  const adapter = fakeAdapter({
    sessions: [makeSession("s1", "event", 100)],
    getSeatMap: async (sessionId) => manySeatMap(sessionId, "event", 25),
  });
  const server = buildServer({ adapters: { event: adapter }, logger: false });

  const low = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21&topN=-1",
  });
  assert.equal(low.statusCode, 200);
  const lowBody = low.json() as { sessions: Array<{ topSeats: unknown[] }> };
  assert.equal(lowBody.sessions[0]!.topSeats.length, 1);

  const fractional = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21&topN=2.8",
  });
  assert.equal(fractional.statusCode, 200);
  const fractionalBody = fractional.json() as { sessions: Array<{ topSeats: unknown[] }> };
  assert.equal(fractionalBody.sessions[0]!.topSeats.length, 2);

  const high = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21&topN=10000",
  });
  assert.equal(high.statusCode, 200);
  const highBody = high.json() as { sessions: Array<{ topSeats: unknown[] }> };
  assert.equal(highBody.sessions[0]!.topSeats.length, 20);
});

// --- Gap 3: UpstreamError -> 502/503 mapping --------------------------------

test("UpstreamError(kind:http) from adapter -> 502, not 500", async () => {
  const adapter = fakeAdapter({
    listSessions: async () => {
      throw new UpstreamError("upstream 503", { kind: "http", status: 503 });
    },
  });
  const server = buildServer({ adapters: { event: adapter }, logger: false });
  const res = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21",
  });
  assert.equal(res.statusCode, 502);
  assert.equal(typeof (res.json() as { error?: string }).error, "string");
});

test("/best records seat map failures and continues scoring other sessions", async () => {
  const adapter = fakeAdapter({
    getSeatMap: async (sessionId) => {
      if (sessionId === "bad") {
        throw new UpstreamError("upstream timed out", { kind: "timeout" });
      }
      return tinySeatMap(sessionId, "event");
    },
    sessions: [makeSession("bad", "event", 100), makeSession("good", "event", 90)],
  });
  const server = buildServer({ adapters: { event: adapter }, logger: false });
  const res = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21",
  });
  assert.equal(res.statusCode, 200);
  const body = res.json() as {
    sessions: Array<{ session: { id: string } }>;
    skipped: Array<{ sessionId: string; reason: string }>;
    errors: Array<{ sessionId: string; error: string }>;
  };
  assert.deepEqual(
    body.sessions.map((s) => s.session.id),
    ["good"],
  );
  assert.deepEqual(body.errors, [{ sessionId: "bad", error: "upstream timed out" }]);
  assert.deepEqual(body.skipped, [
    { sessionId: "bad", reason: "seat map failed: upstream timed out" },
  ]);
});

test("a non-UpstreamError still maps to 500", async () => {
  const adapter = fakeAdapter({
    listSessions: async () => {
      throw new Error("some other bug");
    },
  });
  const server = buildServer({ adapters: { event: adapter }, logger: false });
  const res = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21",
  });
  assert.equal(res.statusCode, 500);
});

// --- Gap 4: /cinemas route (injected stub adapter) --------------------------

test("/cinemas -> 200 + array of cinemas; unknown chain -> 400", async () => {
  const cinemas: Cinema[] = [
    { chain: "event", id: "58", name: "Event Cinemas Burwood", region: "NSW" },
    { chain: "event", id: "16", name: "Event Cinemas Bondi Junction", region: "NSW" },
  ];
  const server = buildServer({ adapters: { event: fakeAdapter({ cinemas }) }, logger: false });

  const ok = await server.inject({ method: "GET", url: "/cinemas?chain=event" });
  assert.equal(ok.statusCode, 200);
  const body = ok.json() as Cinema[];
  assert.ok(Array.isArray(body));
  assert.equal(body.length, 2);
  assert.equal(body[0]!.chain, "event");
  assert.equal(typeof body[0]!.id, "string");
  assert.equal(body[0]!.name, "Event Cinemas Burwood");

  const bad = await server.inject({ method: "GET", url: "/cinemas?chain=nope" });
  assert.equal(bad.statusCode, 400);

  const missing = await server.inject({ method: "GET", url: "/cinemas" });
  assert.equal(missing.statusCode, 400);
});

test("/best counts free seats in the seat map, not in the listing feed (#122)", async () => {
  const sessions = [makeSession("mapped", "event", 999), makeSession("empty-map", "event", 204)];
  const adapter = fakeAdapter({
    sessions,
    getSeatMap: async (id) => {
      const map = tinySeatMap(id, "event");
      return id === "empty-map" ? { ...map, seats: [] } : map;
    },
  });
  const server = buildServer({ adapters: { event: adapter }, logger: false });

  const res = await server.inject({
    method: "GET",
    url: "/best?chain=event&movieId=m1&cinemaIds=c1&date=2026-07-21",
  });
  const body = res.json() as { sessions: Array<{ session: { id: string; seatsAvailable?: number } }> };
  const free = new Map(body.sessions.map((s) => [s.session.id, s.session.seatsAvailable]));
  const expected = tinySeatMap("mapped", "event").seats.filter((s) => s.status === "available").length;
  assert.equal(free.get("mapped"), expected);
  assert.equal(free.get("empty-map"), undefined, "an empty map is unknown, not 0 free");
  assert.equal(sessions[0]!.seatsAvailable, 999, "the shared listing object is not changed");
});
