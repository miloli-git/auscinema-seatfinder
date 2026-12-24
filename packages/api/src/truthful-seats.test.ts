import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { EventCinemasAdapter } from "@auscinema/adapter-event";
import { HoytsAdapter } from "@auscinema/adapter-hoyts";
import { ReadingAdapter } from "@auscinema/adapter-reading";
import { VillageAdapter } from "@auscinema/adapter-village";
import type { Chain } from "@auscinema/core";
import { createPool, runRefreshTick, runSweep, type AdapterRegistry } from "@auscinema/ingester";
import { buildServer } from "./index.js";

// Acceptance tests for #133, #122 and #97: chain payload -> adapter -> ingester -> Postgres -> HTTP.
// Expected numbers were counted by hand from the raw fixture JSON, never from adapter output.

// Every adapter below gets an injected fetcher; a stray real request must fail, not reach a chain.
globalThis.fetch = async (input) => {
  throw new Error(`network is off in this test: ${String(input)}`);
};

type Pool = ReturnType<typeof createPool>;

const databaseUrl = process.env.DATABASE_URL;
const dbSkip = databaseUrl ? false : "DATABASE_URL is unset";
const schemaName = `lane_a_api_${process.pid}`;

let schemaSql = "";
let adminPool: Pool | undefined;
let pool: Pool | undefined;

function requirePool(): Pool {
  assert.ok(pool, "test database pool should be initialised");
  return pool;
}

async function resetSchema(): Promise<void> {
  assert.ok(adminPool);
  await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
  await adminPool.query(`CREATE SCHEMA ${schemaName}`);
}

before(async () => {
  schemaSql = await readFile(new URL("../../../db/schema.sql", import.meta.url), "utf8");
  if (!databaseUrl) return;
  const parsed = new URL(databaseUrl);
  assert.notEqual(parsed.pathname.replace(/^\//, ""), "seatfinder", "refusing to run against the live database");
  adminPool = createPool(databaseUrl);
  parsed.searchParams.set("options", `-c search_path=${schemaName}`);
  pool = createPool(parsed.toString());
});

beforeEach(async () => {
  if (!pool) return;
  await resetSchema();
  await pool.query(schemaSql);
});

after(async () => {
  await pool?.end();
  await adminPool?.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`).catch(() => undefined);
  await adminPool?.end();
});

/** Sydney today + 5 days: far enough ahead that no session is filtered out as past. */
function futureDate(): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());
  return new Date(Date.parse(`${today}T00:00:00Z`) + 5 * 86_400_000).toISOString().slice(0, 10);
}

const DATE = futureDate();

/** Raw fixture text with its capture date moved to DATE; clock times and offsets are untouched. */
async function fixtureText(chain: Chain, name: string): Promise<string> {
  const text = await readFile(new URL(`../../adapters/${chain}/fixtures/${name}`, import.meta.url), "utf8");
  return CAPTURE_DATES[chain] ? text.replaceAll(CAPTURE_DATES[chain], DATE) : text;
}

const CAPTURE_DATES: Record<Chain, string> = {
  event: "2026-07-21",
  hoyts: "2026-06-24",
  reading: "2026-06-25",
  village: "2026-06-24",
};

type Edit = (raw: string) => string;

interface ChainFixture {
  movieId: string;
  cinemaId: string;
  /** URL fragment -> fixture file. */
  routes: Record<string, string>;
  /** The route whose payload is the seat map. */
  seatRoute: string;
  /** Wall-clock times of the seat-allocated sessions, as printed in the raw listing. */
  times: string[];
}

const CHAINS: Record<Chain, ChainFixture> = {
  event: {
    movieId: "19797",
    cinemaId: "58",
    routes: { GetSessions: "getsessions.burwood.odyssey.json", GetSeating: "getseating.imax-frontsection.json" },
    seatRoute: "GetSeating",
    times: ["09:30", "10:15", "13:15", "14:00", "17:00", "17:40", "20:40", "21:20"],
  },
  hoyts: {
    movieId: "HO00008574",
    cinemaId: "MIDCIN",
    routes: {
      "/ticket/seats/": "seats.broadw-456373.json",
      "/sessions/": "sessions.midcin.json",
      "/cinemas": "cinemas.json",
      "/movies": "movies.json",
    },
    seatRoute: "/ticket/seats/",
    times: ["10:30", "10:30", "11:30", "13:00", "13:00", "14:00", "15:30", "15:30"],
  },
  reading: {
    movieId: "HO00004380",
    cinemaId: "belmont",
    routes: {
      "/settings/": "settings.json",
      "/getcinemas": "cinemas.json",
      "/films": "sessions.belmont.json",
      "/ticketing/tickettypes": "seats.belmont-190163.json",
    },
    seatRoute: "/ticketing/tickettypes",
    times: ["10:00", "12:30", "13:30"],
  },
  village: {
    movieId: "HO00016727",
    cinemaId: "027",
    routes: { "algolia/sessions/hits": "sessions.json", "/seat": "seats.standard.json" },
    seatRoute: "/seat",
    times: ["15:30", "18:30", "21:15"],
  },
};

/** One chain's real adapter over fixtures. `edits` rewrite a route's raw payload before parsing. */
function registryFor(chain: Chain, edits: Record<string, Edit> = {}, swaps: Record<string, string> = {}): AdapterRegistry {
  const fetchJson = async (url: string): Promise<unknown> => {
    for (const [fragment, file] of Object.entries(CHAINS[chain].routes)) {
      if (!url.includes(fragment)) continue;
      const raw = await fixtureText(chain, swaps[fragment] ?? file);
      return JSON.parse(edits[fragment]?.(raw) ?? raw);
    }
    throw new Error(`no fixture for url: ${url}`);
  };
  switch (chain) {
    case "event":
      return { event: new EventCinemasAdapter({ fetchJson }) };
    case "hoyts":
      return { hoyts: new HoytsAdapter({ fetchJson }) };
    case "reading":
      return { reading: new ReadingAdapter({ fetchJson }) };
    case "village":
      return { village: new VillageAdapter({ fetchJson }) };
  }
}

async function addWatch(chain: Chain): Promise<void> {
  await requirePool().query(
    `INSERT INTO watches (chain, cinema_ids, date_from, date_to, movie_id) VALUES ($1, $2, $3, $3, $4)`,
    [chain, [CHAINS[chain].cinemaId], DATE, CHAINS[chain].movieId],
  );
}

async function ingest(chain: Chain, edits: Record<string, Edit> = {}): Promise<void> {
  await addWatch(chain);
  const result = await runSweep({ pool: requirePool(), registry: registryFor(chain, edits) });
  assert.deepEqual(result.errors, []);
}

async function get<T>(path: string): Promise<T> {
  const server = buildServer({ pool: requirePool(), rateLimit: false, logger: false });
  const res = await server.inject({ method: "GET", url: path });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as T;
}

interface Option {
  startsAt: string;
  date: string;
  sessionId: string;
}

async function optionsFor(chain: Chain): Promise<Option[]> {
  return (await get<{ options: Option[] }>(`/options?movieKey=${chain}:${CHAINS[chain].movieId}`)).options;
}

interface DateRow {
  date: string;
  state: string;
  soldHeldPct: number | null;
}

async function availabilityOn(chain: Chain, party = 2): Promise<DateRow> {
  const { dates } = await get<{ dates: DateRow[] }>(
    `/availability?movieKey=${chain}:${CHAINS[chain].movieId}&party=${party}`,
  );
  const row = dates.find((d) => d.date === DATE);
  assert.ok(row, `no availability row for ${DATE}`);
  return row;
}

const clockTimes = (options: Option[]): string[] => options.map((o) => o.startsAt.slice(11, 16)).sort();

describe("#133 session times through Postgres and /options", () => {
  for (const chain of ["reading", "village", "event", "hoyts"] as const) {
    test(`${chain}: every session shows the clock time in the chain's own listing`, { skip: dbSkip }, async () => {
      await ingest(chain);
      const options = await optionsFor(chain);
      assert.deepEqual(clockTimes(options), CHAINS[chain].times);
      for (const o of options) {
        assert.equal(o.startsAt.slice(0, 10), DATE);
        assert.equal(o.date, DATE);
      }
    });
  }

  test("reading: Sydney summer time morning, afternoon and late sessions, none moved into the small hours", { skip: dbSkip }, async () => {
    await ingest("reading", {
      "/films": (raw) =>
        raw
          .replaceAll("T12:30:00+08:00", "T15:45:00+11:00")
          .replaceAll("T10:00:00+08:00", "T10:00:00+11:00")
          .replaceAll("T13:30:00+08:00", "T23:15:00+11:00"),
    });
    const options = await optionsFor("reading");
    assert.deepEqual(clockTimes(options), ["10:00", "15:45", "23:15"]);
    assert.deepEqual([...new Set(options.map((o) => o.startsAt.slice(0, 10)))], [DATE]);
  });

  test("reading: a session the chain really lists after midnight keeps that time", { skip: dbSkip }, async () => {
    await ingest("reading", { "/films": (raw) => raw.replaceAll("T13:30:00+08:00", "T00:20:00+11:00") });
    assert.deepEqual(clockTimes(await optionsFor("reading")), ["00:20", "10:00", "12:30"]);
  });

  test("reading: the time survives a later refresh of the cached row", { skip: dbSkip }, async () => {
    await addWatch("reading");
    await refreshTwice("reading");
    assert.deepEqual(clockTimes(await optionsFor("reading")), CHAINS.reading.times);
  });
});

/** Discover on tick one, then refresh the now-known rows once they are due again. */
async function refreshTwice(chain: Chain, first: Record<string, string> = {}, second: Record<string, string> = {}): Promise<void> {
  const sessions = CHAINS[chain].times.length;
  for (const [swaps, nowInstant] of [
    [first, new Date()],
    [second, new Date(Date.now() + 40 * 60 * 60_000)],
  ] as const) {
    const run = await runRefreshTick({
      pool: requirePool(),
      registry: registryFor(chain, {}, swaps),
      nowInstant,
      budgetPerChain: 30,
      log: () => undefined,
    });
    assert.equal(run.outcome, "ok");
    assert.equal(run.sessions_refreshed, sessions);
  }
}

// Seats counted in the raw seat maps. total = free + sold + not for sale; companion, special and
// gaps are outside capacity.
//   event   getseating.imax-frontsection: 152 Available, 27 Booked
//   hoyts   seats.broadw-456373: 29 recliners free, 2 sold (1 free wheelchair space left out)
//   reading seats.belmont-190163: 105 Empty, 4 Sold, 2 Broken
//   village seats.standard: 54 free, 3 sold, 6 held (6 carer and 6 wheelchair seats left out)
const COUNTS: Record<Chain, { free: number; total: number; pct: number }> = {
  event: { free: 152, total: 179, pct: 15 },
  hoyts: { free: 29, total: 31, pct: 6 },
  reading: { free: 105, total: 111, pct: 5 },
  village: { free: 54, total: 63, pct: 14 },
};

/** A cached row whose seat map gave no usable capacity, whatever the listing feed claimed. */
async function insertUnusableRow(chain: Chain, id: string, totalSeats: number | null, listingCount: number | null): Promise<void> {
  await requirePool().query(
    `INSERT INTO sessions (id, chain, movie_id, cinema_id, date, start_time, seats_available, total_seats)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, chain, CHAINS[chain].movieId, CHAINS[chain].cinemaId, DATE, `${DATE}T12:00:00`, listingCount, totalSeats],
  );
}

describe("#122 sold/held comes from the seat map", () => {
  for (const chain of ["event", "hoyts", "reading", "village"] as const) {
    const { free, total, pct } = COUNTS[chain];

    test(`${chain}: ${total - free} of ${total} seats taken reads ${pct}%`, { skip: dbSkip }, async () => {
      await ingest(chain);
      assert.equal((await availabilityOn(chain)).soldHeldPct, pct);
    });

    test(`${chain}: every free seat in the map is cached (${free} of ${total})`, { skip: dbSkip }, async () => {
      await ingest(chain);
      const { rows } = await requirePool().query<{ free: number; total: number }>(
        `SELECT DISTINCT s.total_seats AS total,
                (SELECT count(*)::int FROM session_seats x WHERE x.session_id = s.id) AS free
           FROM sessions s`,
      );
      assert.deepEqual(rows, [{ total, free }]);
    });
  }

  test("hoyts: a date with free seats but no block for the party is not called sold out", { skip: dbSkip }, async () => {
    await ingest("hoyts");
    const row = await availabilityOn("hoyts", 50);
    assert.equal(row.soldHeldPct, 6);
    assert.equal(row.state, "no-qualifying-block");
  });

  test("a house with no free seat reads 100% even when the listing still counts free seats", { skip: dbSkip }, async () => {
    // 105 Empty -> Sold leaves 109 sold + 2 broken = 111 of 111. The listing says 304, 127 and 46 free.
    await ingest("reading", {
      "/ticketing/tickettypes": (raw) =>
        JSON.stringify(JSON.parse(raw), (_key, v: unknown) =>
          typeof v === "object" && v !== null && (v as { seatType?: unknown }).seatType === "Empty"
            ? { ...v, seatType: "Sold", isBooked: true, isAvailable: false }
            : v,
        ),
    });
    const row = await availabilityOn("reading");
    assert.equal(row.soldHeldPct, 100);
    assert.equal(row.state, "sold-held-now");
  });

  test("a refresh of cached rows moves the figure to the newest seat map", { skip: dbSkip }, async () => {
    // First seats.midcin-58337: 48 + 10 free, 1 unavailable = 1 of 59. Then broadw: 2 of 31.
    await addWatch("hoyts");
    await refreshTwice("hoyts", { "/ticket/seats/": "seats.midcin-58337.json" });
    assert.equal((await availabilityOn("hoyts")).soldHeldPct, 6);
  });

  for (const [label, totalSeats, listingCount] of [
    ["total of 0 with 204 listed free", 0, 204],
    ["no total with 204 listed free", null, 204],
    ["no total and no listing count", null, null],
  ] as const) {
    test(`unusable count (${label}) gives null, not 0 or 100`, { skip: dbSkip }, async () => {
      await insertUnusableRow("hoyts", "MIDCIN:unusable", totalSeats, listingCount);
      const row = await availabilityOn("hoyts");
      assert.equal(row.soldHeldPct, null);
      assert.notEqual(row.state, "sold-held-now");
    });

    test(`unusable count (${label}) does not change the date's other sessions`, { skip: dbSkip }, async () => {
      await ingest("hoyts");
      await insertUnusableRow("hoyts", "MIDCIN:unusable", totalSeats, listingCount);
      assert.equal((await availabilityOn("hoyts")).soldHeldPct, 6);
    });
  }
});

test("db/schema.sql can be applied again without touching cached rows", { skip: dbSkip }, async () => {
  await ingest("hoyts");
  const snapshot = async (): Promise<unknown[]> =>
    (
      await requirePool().query(
        `SELECT to_jsonb(s) AS session, (SELECT count(*)::int FROM session_seats x WHERE x.session_id = s.id) AS seats
           FROM sessions s ORDER BY id`,
      )
    ).rows;
  const before = await snapshot();
  assert.equal(before.length, CHAINS.hoyts.times.length);
  await requirePool().query(schemaSql);
  assert.deepEqual(await snapshot(), before);
});
