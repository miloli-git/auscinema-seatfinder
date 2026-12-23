import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { UpstreamError } from "@auscinema/core";
import { ReadingAdapter, type FetchJson } from "./index.js";

// Compiled test lives in dist/; fixtures are committed at ../fixtures relative to the package root.
function loadFixture(name: string): unknown {
  const url = new URL(`../fixtures/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

/**
 * Route the injected fetcher by URL so a single adapter can satisfy the token bootstrap
 * (/settings) plus the data route under test - no network.
 */
function adapterRouting(routes: Record<string, string>): ReadingAdapter {
  const fetchJson: FetchJson = async (url) => {
    for (const [needle, fixture] of Object.entries(routes)) {
      if (url.includes(needle)) return loadFixture(fixture);
    }
    throw new Error(`no fixture for url: ${url}`);
  };
  return new ReadingAdapter({ fetchJson });
}

function settingsWithToken(token: string): unknown {
  return { data: { settings: { token } } };
}

function fakeJwt(expSeconds: number): string {
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds }), "utf8").toString("base64url");
  return `header.${payload}.sig`;
}

function jwtExpiringIn(seconds: number): string {
  return fakeJwt(Math.floor(Date.now() / 1000) + seconds);
}

test("token: reuses valid cached bootstrap token", async () => {
  const token = jwtExpiringIn(60 * 60);
  let settingsFetches = 0;
  const dataTokens: string[] = [];
  const fetchJson: FetchJson = async (url, init) => {
    if (url.includes("/settings/")) {
      settingsFetches += 1;
      return settingsWithToken(token);
    }
    if (url.includes("getcinemas")) {
      dataTokens.push(init?.token ?? "");
      return loadFixture("cinemas.json");
    }
    throw new Error(`unexpected url: ${url}`);
  };
  const adapter = new ReadingAdapter({ fetchJson });

  await adapter.listCinemas();
  await adapter.listCinemas();

  assert.equal(settingsFetches, 1);
  assert.deepEqual(dataTokens, [token, token]);
});

test("token: refreshes a near-expiry cached bootstrap token", async () => {
  const nearExpiryToken = jwtExpiringIn(30);
  const freshToken = jwtExpiringIn(60 * 60);
  const settingsTokens = [nearExpiryToken, freshToken];
  let settingsFetches = 0;
  const dataTokens: string[] = [];
  const fetchJson: FetchJson = async (url, init) => {
    if (url.includes("/settings/")) {
      const token = settingsTokens[settingsFetches];
      settingsFetches += 1;
      assert.ok(token, "expected settings token");
      return settingsWithToken(token);
    }
    if (url.includes("getcinemas")) {
      dataTokens.push(init?.token ?? "");
      return loadFixture("cinemas.json");
    }
    throw new Error(`unexpected url: ${url}`);
  };
  const adapter = new ReadingAdapter({ fetchJson });

  await adapter.listCinemas();
  await adapter.listCinemas();

  assert.equal(settingsFetches, 2);
  assert.deepEqual(dataTokens, [nearExpiryToken, freshToken]);
});

test("auth retry: refreshes token and retries data request once", async () => {
  const expiredToken = jwtExpiringIn(-60);
  const freshToken = jwtExpiringIn(60 * 60);
  const settingsTokens = [expiredToken, freshToken];
  let settingsFetches = 0;
  let dataFetches = 0;
  const dataTokens: string[] = [];
  const dataUrls: string[] = [];
  const fetchJson: FetchJson = async (url, init) => {
    if (url.includes("/settings/")) {
      const token = settingsTokens[settingsFetches];
      settingsFetches += 1;
      assert.ok(token, "expected settings token");
      return settingsWithToken(token);
    }
    if (url.includes("getcinemas")) {
      dataFetches += 1;
      dataTokens.push(init?.token ?? "");
      dataUrls.push(url);
      if (dataFetches === 1) {
        throw new UpstreamError("expired token", { kind: "auth", status: 401 });
      }
      return loadFixture("cinemas.json");
    }
    throw new Error(`unexpected url: ${url}`);
  };
  const adapter = new ReadingAdapter({ fetchJson });

  const cinemas = await adapter.listCinemas();

  assert.ok(cinemas.length > 0);
  assert.equal(settingsFetches, 2);
  assert.equal(dataFetches, 2);
  assert.deepEqual(dataTokens, [expiredToken, freshToken]);
  assert.equal(dataUrls[1], dataUrls[0]);
});

test("auth retry: second auth failure propagates", async () => {
  const expiredToken = jwtExpiringIn(-60);
  const freshToken = jwtExpiringIn(60 * 60);
  const settingsTokens = [expiredToken, freshToken];
  let settingsFetches = 0;
  let dataFetches = 0;
  const fetchJson: FetchJson = async (url) => {
    if (url.includes("/settings/")) {
      const token = settingsTokens[settingsFetches];
      settingsFetches += 1;
      assert.ok(token, "expected settings token");
      return settingsWithToken(token);
    }
    if (url.includes("getcinemas")) {
      dataFetches += 1;
      throw new UpstreamError("expired token", { kind: "auth", status: 401 });
    }
    throw new Error(`unexpected url: ${url}`);
  };
  const adapter = new ReadingAdapter({ fetchJson });

  await assert.rejects(
    () => adapter.listCinemas(),
    (err: unknown) => err instanceof UpstreamError && err.kind === "auth",
  );
  assert.equal(settingsFetches, 2);
  assert.equal(dataFetches, 2);
});

test("listCinemas: bootstraps token then normalises id(slug), name, region, url", async () => {
  const adapter = adapterRouting({
    "/settings/": "settings.json",
    getcinemas: "cinemas.json",
  });
  const cinemas = await adapter.listCinemas();

  assert.ok(cinemas.length >= 1);
  const auburn = cinemas.find((c) => c.id === "auburn");
  assert.ok(auburn, "auburn present");
  assert.equal(auburn.chain, "reading");
  assert.equal(auburn.name, "Auburn");
  assert.equal(auburn.region, "NSW");
  assert.equal(auburn.url, "https://readingcinemas.com.au/cinemas/auburn");
});

test("listSessions: filters per-cinema feed by movieId(ScheduledFilmId) + date, composites the id", async () => {
  const adapter = adapterRouting({
    "/settings/": "settings.json",
    getcinemas: "cinemas.json",
    films: "sessions.belmont.json",
  });
  const sessions = await adapter.listSessions({
    movieId: "HO00004380",
    cinemaIds: ["belmont"],
    date: "2026-06-25",
  });

  // 2 Standard + 1 Gold showtime, all the same Vista film id.
  assert.equal(sessions.length, 3);
  const first = sessions[0];
  assert.ok(first);
  assert.equal(first.chain, "reading");
  assert.equal(first.id, "belmont|190222|Standard|1"); // cinemaId|sessionId|screenType|reservedSeating
  assert.equal(first.movieId, "HO00004380");
  assert.equal(first.movieName, "Minions & Monsters");
  assert.equal(first.cinemaId, "belmont");
  // #67: cinemaName resolved from listCinemas() (fixture: "belmont" -> "Belmont"), no longer blank.
  assert.equal(first.cinemaName, "Belmont");
  assert.equal(first.startTime, "2026-06-25T10:00:00"); // #133: wall time, offset dropped
  assert.equal(first.format.kind, "standard");
  assert.equal(first.seatsAvailable, 304);
  assert.equal(first.seatAllocation, true);
  // Cold-load verified format: /cinemas/{cinemaSlug}/sessions/{sessionId}/{VistaFilmId}.
  assert.equal(
    first.bookingUrl,
    "https://readingcinemas.com.au/cinemas/belmont/sessions/190222/HO00004380",
  );
  // Movie-level artwork, medium size preferred; carried onto every one of this movie's showtimes.
  assert.equal(first.posterUrl, "https://d2apwscfoijj3f.cloudfront.net/wpdata/images/113077-m.jpg");

  // Gold showtime normalises to the "goldclass" bucket and carries its own composite id.
  const gold = sessions.find((s) => s.format.raw === "Gold");
  assert.ok(gold, "a Gold session present");
  assert.equal(gold.format.kind, "goldclass");
  assert.equal(gold.id, "belmont|190482|Gold|1");
});

test("listSessions: wrong movieId yields no sessions", async () => {
  const adapter = adapterRouting({
    "/settings/": "settings.json",
    getcinemas: "cinemas.json",
    films: "sessions.belmont.json",
  });
  const sessions = await adapter.listSessions({
    movieId: "HO99999999",
    cinemaIds: ["belmont"],
    date: "2026-06-25",
  });
  assert.equal(sessions.length, 0);
});

test("listSessions: #47 memoizes the cinema-list (and its token check) across repeated calls within the TTL", async () => {
  const token = jwtExpiringIn(60 * 60);
  let settingsFetches = 0;
  let cinemaFetches = 0;
  const fetchJson: FetchJson = async (url) => {
    if (url.includes("/settings/")) {
      settingsFetches += 1;
      return settingsWithToken(token);
    }
    if (url.includes("getcinemas")) {
      cinemaFetches += 1;
      return loadFixture("cinemas.json");
    }
    if (url.includes("films")) return loadFixture("sessions.belmont.json");
    throw new Error(`unexpected url: ${url}`);
  };
  const adapter = new ReadingAdapter({ fetchJson });
  const query = { movieId: "HO00004380", cinemaIds: ["belmont"], date: "2026-06-25" };

  await adapter.listSessions(query);
  await adapter.listSessions(query);
  await adapter.listSessions(query);

  assert.equal(cinemaFetches, 1, "repeated listSessions calls reuse the memoized cinema list");
  assert.equal(settingsFetches, 1, "the bearer-token check is also reused, not re-run per call");

  // Concurrent calls (same tick) must also collapse to a single upstream cinema-list fetch.
  settingsFetches = 0;
  cinemaFetches = 0;
  const fresh = new ReadingAdapter({ fetchJson });
  await Promise.all([fresh.listSessions(query), fresh.listSessions(query), fresh.listSessions(query)]);
  assert.equal(cinemaFetches, 1, "concurrent listSessions calls collapse to one cinema-list fetch");
});

test("listSessions: #47 memoization expires after the TTL and re-fetches the cinema list", async () => {
  const token = jwtExpiringIn(60 * 60);
  let cinemaFetches = 0;
  const fetchJson: FetchJson = async (url) => {
    if (url.includes("/settings/")) return settingsWithToken(token);
    if (url.includes("getcinemas")) {
      cinemaFetches += 1;
      return loadFixture("cinemas.json");
    }
    if (url.includes("films")) return loadFixture("sessions.belmont.json");
    throw new Error(`unexpected url: ${url}`);
  };
  const adapter = new ReadingAdapter({ fetchJson, cinemaListTtlMs: 1 });
  const query = { movieId: "HO00004380", cinemaIds: ["belmont"], date: "2026-06-25" };

  await adapter.listSessions(query);
  await new Promise((r) => setTimeout(r, 5));
  await adapter.listSessions(query);

  assert.equal(cinemaFetches, 2, "expired cache re-fetches the cinema list");
});

test("getSeatMap: maps all seat statuses, area, and negated grid geometry", async () => {
  const adapter = adapterRouting({
    "/settings/": "settings.json",
    tickettypes: "seats.belmont-190163.json",
  });
  // Session.id is the composite; getSeatMap decodes it to rebuild the seatPlan request.
  const map = await adapter.getSeatMap("belmont|190163|Premium|1");

  assert.equal(map.chain, "reading");
  assert.equal(map.sessionId, "belmont|190163|Premium|1");
  assert.ok(map.seats.length > 0, "expected seats");

  // Single standard area, keyed by Vista areaCategoryCode.
  assert.equal(map.areas.length, 1);
  const area = map.areas[0];
  assert.ok(area);
  assert.equal(area.id, "0000000002");
  assert.equal(area.kind, "standard");

  const byId = new Map(map.seats.filter((s) => s.id).map((s) => [s.id, s]));

  // A1: available "Empty" seat. Vista row 7 (front) -> core -7; column 20 -> core -20.
  const a1 = byId.get("A1");
  assert.ok(a1, "A1 present");
  assert.equal(a1.status, "available");
  assert.equal(a1.rowLabel, "A");
  assert.equal(a1.row, -7);
  assert.equal(a1.col, -20);
  assert.equal(a1.areaId, "0000000002");

  // Status vocabulary: Sold/Companion/Special/Broken all distinct.
  assert.equal(byId.get("F5")?.status, "sold"); // isBooked + seatType "Sold"
  assert.equal(byId.get("C5")?.status, "companion");
  assert.equal(byId.get("C6")?.status, "special");
  assert.equal(byId.get("D8")?.status, "unavailable"); // "Broken"

  // Higher core row = further back: F5 (Vista row 2 -> -2) sits behind A1 (-7).
  const f5 = byId.get("F5");
  assert.ok(f5);
  assert.ok(f5.row > a1.row, "row F further back than row A");

  // Aisles preserved as spacers so column geometry stays aligned.
  const spacers = map.seats.filter((s) => s.status === "spacer");
  assert.ok(spacers.length > 0, "aisles preserved as spacers");
});

test("getSeatMap: simple standard auditorium parses cleanly", async () => {
  const adapter = adapterRouting({
    "/settings/": "settings.json",
    tickettypes: "seats.auburn-128342.json",
  });
  const map = await adapter.getSeatMap("auburn|128342|Standard|1");
  assert.ok(map.seats.some((s) => s.status === "available"), "has available seats");
  assert.ok(map.seats.some((s) => s.status === "spacer"), "has aisle spacers");
  // Every non-spacer seat carries a label and an opaque id for the booking flow.
  for (const s of map.seats) {
    if (s.status === "spacer") continue;
    assert.ok(s.id, "seat has id");
    assert.ok(s.rowLabel, "seat has rowLabel");
  }
});

// --- default HTTP path --------------------------------------------------------

/** Run `fn` with globalThis.fetch swapped for `stub`, always restoring the original. */
async function withFetch(stub: typeof fetch, fn: () => Promise<void>): Promise<void> {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("#112 default fetch: a 429 is retried, a 404 fails fast", async () => {
  const body = JSON.stringify(loadFixture("cinemas.json"));
  const statuses: number[] = [];
  let failNext = 429;
  const stub = (async (input: unknown) => {
    const url = String(input);
    if (url.includes("/settings/")) {
      return new Response(JSON.stringify(loadFixture("settings.json")), { status: 200 });
    }
    if (failNext !== 0) {
      statuses.push(failNext);
      const status = failNext;
      if (status === 429) failNext = 0;
      return new Response("nope", { status });
    }
    statuses.push(200);
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  await withFetch(stub, async () => {
    const adapter = new ReadingAdapter();
    const cinemas = await adapter.listCinemas();
    assert.ok(cinemas.length >= 1);
    assert.deepEqual(statuses, [429, 200]);

    statuses.length = 0;
    failNext = 404;
    await assert.rejects(
      () => adapter.listCinemas(),
      (err: unknown) => err instanceof UpstreamError && err.kind === "http" && err.status === 404,
    );
    assert.deepEqual(statuses, [404]);
  });
});

/** The Belmont listing with its first showtime (session 190222) replaced by `dateTime`. */
function adapterWithFirstShowtime(dateTime: string): ReadingAdapter {
  const fetchJson: FetchJson = async (url) => {
    if (url.includes("/settings/")) return loadFixture("settings.json");
    if (url.includes("getcinemas")) return loadFixture("cinemas.json");
    if (url.includes("films")) {
      const text = JSON.stringify(loadFixture("sessions.belmont.json"));
      return JSON.parse(text.replaceAll("2026-06-25T10:00:00+08:00", dateTime));
    }
    throw new Error(`no fixture for url: ${url}`);
  };
  return new ReadingAdapter({ fetchJson });
}

const BELMONT_QUERY = { movieId: "HO00004380", cinemaIds: ["belmont"], date: "2026-06-25" };

test("#133 listSessions: startTime is the listed wall time for every Australian offset", async () => {
  for (const [listed, expected] of [
    ["2026-06-25T10:00:00+11:00", "2026-06-25T10:00:00"],
    ["2026-06-25T10:00:00+10:00", "2026-06-25T10:00:00"],
    ["2026-06-25T10:00:00+09:30", "2026-06-25T10:00:00"],
    ["2026-06-25T00:20:00+10:00", "2026-06-25T00:20:00"],
    ["2026-06-25T23:45:00+08:00", "2026-06-25T23:45:00"],
    ["2026-06-25T10:00:00", "2026-06-25T10:00:00"],
  ] as const) {
    const sessions = await adapterWithFirstShowtime(listed).listSessions(BELMONT_QUERY);
    assert.equal(sessions.find((s) => s.id === "belmont|190222|Standard|1")?.startTime, expected, listed);
  }
});

test("#133 listSessions: startTime does not depend on the machine's time zone", async (t) => {
  const original = process.env.TZ;
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  for (const tz of ["UTC", "Australia/Sydney", "America/Los_Angeles"]) {
    process.env.TZ = tz;
    const [first] = await adapterWithFirstShowtime("2026-06-25T10:00:00+11:00").listSessions(BELMONT_QUERY);
    assert.equal(first?.startTime, "2026-06-25T10:00:00", tz);
  }
});

test("#133 a listed session still finds its own date and seat map", async () => {
  const bodies: unknown[] = [];
  const fetchJson: FetchJson = async (url, init) => {
    if (url.includes("/settings/")) return loadFixture("settings.json");
    if (url.includes("getcinemas")) return loadFixture("cinemas.json");
    if (url.includes("films")) return loadFixture("sessions.belmont.json");
    if (url.includes("tickettypes")) {
      bodies.push(init?.body);
      return loadFixture("seats.belmont-190163.json");
    }
    throw new Error(`no fixture for url: ${url}`);
  };
  const adapter = new ReadingAdapter({ fetchJson });

  assert.deepEqual(await adapter.listSessions({ ...BELMONT_QUERY, date: "2026-06-24" }), []);
  const sessions = await adapter.listSessions(BELMONT_QUERY);
  const gold = sessions.find((s) => s.format.raw === "Gold");
  assert.ok(gold);
  const map = await adapter.getSeatMap(gold.id);

  assert.equal(map.seats.filter((s) => s.status === "available").length, 105); // "Empty" cells in the fixture
  const [body] = bodies as Array<Record<string, unknown>>;
  assert.equal(body?.cinemaId, "belmont");
  assert.equal(body?.sessionId, "190482");
  assert.equal(body?.screenType, "Gold");
  assert.equal(body?.reservedSeating, 1);
});
