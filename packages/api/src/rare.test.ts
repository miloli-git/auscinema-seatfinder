import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SCORE_VERSION } from "@auscinema/core";
import { createPool } from "@auscinema/ingester";
import { buildServer } from "./index.js";
import { busyGroups, pickRare, type RareInput, type RareSession } from "./rare.js";

// A rare seats answer must come from the cache alone.
globalThis.fetch = async (input) => {
  throw new Error(`network is off in this test: ${String(input)}`);
};

const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(new Date());
const day = (offset: number): string =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);

const input = (id: string, over: Partial<RareInput> = {}): RareInput => ({
  id,
  chain: "event",
  movieId: "1",
  cinemaId: "96",
  cinemaName: "IMAX Test",
  date: day(2),
  startsAt: `${over.date ?? day(2)}T19:30:00.000Z`,
  format: "IMAX",
  totalSeats: 100,
  freeSeats: 20,
  current: true,
  ...over,
});

/** `count` sessions named `${prefix}0`, `${prefix}1` and so on. */
const many = (prefix: string, count: number, over: Partial<RareInput> = {}): RareInput[] =>
  Array.from({ length: count }, (_, i) => input(`${prefix}${i}`, over));

const rareOf = (sessions: RareInput[], pairs: Record<string, number>): RareSession[] =>
  pickRare(busyGroups(sessions, TODAY), new Map(Object.entries(pairs)));
const idsOf = (sessions: RareInput[], pairs: Record<string, number>): string[] =>
  rareOf(sessions, pairs).map((s) => s.sessionId);

describe("the rare seats rule", () => {
  test("a good pair left in 1 of 4 is rare, and in 2 of 5 is not", () => {
    const eight = many("a", 8);
    assert.deepEqual(
      rareOf(eight, { a0: 90, a1: 80 }).map((s) => [s.sessionId, s.pairScore, s.withPair, s.outOf]),
      [
        ["a0", 90, 2, 8],
        ["a1", 80, 2, 8],
      ],
    );
    assert.deepEqual(idsOf(many("a", 5), { a0: 90, a1: 80 }), []);
  });

  test("fewer than five sessions say nothing", () => {
    assert.deepEqual(idsOf(many("a", 4), { a0: 90 }), []);
    assert.deepEqual(idsOf(many("a", 5), { a0: 90 }), ["a0"]);
  });

  test("the sessions must be at least half taken on average", () => {
    assert.deepEqual(idsOf(many("a", 10, { freeSeats: 51 }), { a0: 90 }), []);
    assert.deepEqual(idsOf(many("a", 10, { freeSeats: 50 }), { a0: 90 }), ["a0"]);
  });

  test("a near-empty session among busy ones is not listed, but its pair is counted", () => {
    const busy = many("a", 9, { totalSeats: 400, freeSeats: 8 });
    const own = (freeSeats: number) => input("own", { totalSeats: 400, freeSeats });
    assert.deepEqual(idsOf([...busy, own(396)], { own: 90 }), []);
    assert.deepEqual(idsOf([...busy, own(321)], { own: 90 }), []);
    assert.deepEqual(idsOf([...busy, own(320)], { own: 90 }), ["own"]);
    assert.deepEqual(
      rareOf([...busy, own(396)], { own: 90, a0: 80 }).map((s) => [s.sessionId, s.withPair, s.outOf]),
      [["a0", 2, 10]],
    );
  });

  test("another film, cinema, format or week is not a session like it", () => {
    for (const other of [{ movieId: "2" }, { cinemaId: "7" }, { format: "" }, { chain: "hoyts" }, { date: day(7) }]) {
      assert.deepEqual(idsOf([...many("a", 4), ...many("b", 4, other)], { a0: 90 }), [], JSON.stringify(other));
    }
    assert.deepEqual(idsOf([...many("a", 4), ...many("b", 4, { date: day(6) })], { a0: 90 }), ["a0"]);
  });

  test("a session too old to judge is never rare, and may be hiding a pair", () => {
    const old = { current: false };
    assert.deepEqual(rareOf([...many("a", 8), ...many("old", 1, old)], { a0: 90, old0: 99 })[0]?.outOf, 8);
    assert.deepEqual(idsOf([...many("a", 8), ...many("old", 1, old)], { a0: 90, old0: 99 }), ["a0"]);
    assert.deepEqual(idsOf([...many("a", 8), ...many("old", 4, old)], { a0: 90 }), []);
  });

  test("rarest first, then the better pair", () => {
    const sessions = [...many("a", 5), ...many("b", 10, { cinemaId: "7", date: day(3) }), input("b10", { cinemaId: "7", date: day(4) })];
    assert.deepEqual(idsOf(sessions, { a0: 99, b0: 75, b10: 80 }), ["b10", "b0", "a0"]);
  });

  test("shows at most five, and other days before a second time of one day", () => {
    const busy = many("a", 40, { date: day(1) });
    const pairs: Record<string, number> = { a0: 99, a1: 98, a2: 97, a3: 96, a4: 95, a5: 94 };
    assert.deepEqual(idsOf(busy, pairs), ["a0", "a1", "a2", "a3", "a4"]);
    const mixed = [...busy, input("later", { date: day(2) }), input("last", { date: day(3) })];
    assert.deepEqual(idsOf(mixed, { ...pairs, later: 80, last: 75 }), ["a0", "a1", "a2", "later", "last"]);
  });
});

// --- From the database to /catalog -------------------------------------------------------------------

type Pool = ReturnType<typeof createPool>;
const databaseUrl = process.env.DATABASE_URL;
const schemaName = `rare_api_${process.pid}`;
let schemaSql = "";
let adminPool: Pool | undefined;
let pool: Pool | undefined;

interface Stored {
  id: string;
  date?: string;
  time?: string;
  total?: number | null;
  /** Free seats that are not good, each on its own. */
  plain?: number;
  /** Good seats as [row, col, area]. */
  good?: [number, number, string?][];
  hoursOld?: number;
  gone?: boolean;
  scoreVersion?: number | null;
}

async function store(s: Stored): Promise<void> {
  assert.ok(pool);
  const date = s.date ?? day(3);
  await pool.query(
    `INSERT INTO sessions (id, chain, movie_id, movie_name, cinema_id, cinema_name, date, start_time, format,
                           total_seats, fetched_at, disappeared_at)
     VALUES ($1, 'event', '1', 'The Fixture', '96', 'IMAX Test', $2, $3, 'IMAX', $4,
             now() - make_interval(hours => $5), $6)`,
    [
      s.id,
      date,
      `${date}T${s.time ?? "19:30"}:00Z`,
      s.total === undefined ? 100 : s.total,
      s.hoursOld ?? 0,
      s.gone ? new Date().toISOString() : null,
    ],
  );
  const seats = [
    ...Array.from({ length: s.plain ?? 0 }, (_, i) => [0, i * 2, "standard", 30] as const),
    ...(s.good ?? []).map(([row, col, area]) => [row, col, area ?? "standard", 80 + (col % 10)] as const),
  ];
  for (const [i, [row, col, area, score]] of seats.entries()) {
    await pool.query(
      `INSERT INTO session_seats (session_id, seat_id, row_label, row, col, area_kind, score, score_version)
       VALUES ($1, $2, 'A', $3, $4, $5, $6, $7)`,
      [s.id, `seat-${i}`, row, col, area, score, s.scoreVersion === undefined ? SCORE_VERSION : s.scoreVersion],
    );
  }
}

const PAIR: [number, number][] = [
  [5, 10],
  [5, 11],
];

/** Sessions with no good pair, `plain` of their 100 seats free. */
async function storeLikeIt(count: number, plain = 10): Promise<void> {
  for (let i = 0; i < count; i++) await store({ id: `like-${i}`, plain });
}

async function rareFromCatalog(query = ""): Promise<RareSession[]> {
  const app = buildServer({ pool: pool!, rateLimit: false });
  try {
    const res = await app.inject({ method: "GET", url: `/catalog${query}` });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().rare;
  } finally {
    await app.close();
  }
}

describe("rare seats in /catalog", { skip: databaseUrl ? false : "DATABASE_URL is unset" }, () => {
  before(async () => {
    schemaSql = await readFile(new URL("../../../db/schema.sql", import.meta.url), "utf8");
    const parsed = new URL(databaseUrl!);
    assert.notEqual(parsed.pathname.replace(/^\//, ""), "seatfinder", "refusing to run against the live database");
    adminPool = createPool(databaseUrl!);
    parsed.searchParams.set("options", `-c search_path=${schemaName}`);
    pool = createPool(parsed.toString());
  });
  beforeEach(async () => {
    await adminPool!.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    await adminPool!.query(`CREATE SCHEMA ${schemaName}`);
    await pool!.query(schemaSql);
  });
  after(async () => {
    await pool?.end();
    await adminPool?.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`).catch(() => undefined);
    await adminPool?.end();
  });

  test("a good pair that sessions like it lack is listed with its count, its time and the poorer seat's score", async () => {
    await storeLikeIt(3);
    await store({ id: "full" });
    await store({ id: "pair", plain: 5, good: PAIR });
    const expected = {
      chain: "event",
      movieKey: "event:1",
      cinemaId: "96",
      cinemaName: "IMAX Test",
      sessionId: "pair",
      date: day(3),
      startsAt: `${day(3)}T19:30:00.000Z`,
      format: "IMAX",
      pairScore: 80,
      withPair: 1,
      outOf: 5,
    };
    assert.deepEqual(await rareFromCatalog(), [expected]);
    assert.deepEqual(await rareFromCatalog("?chain=event"), [expected]);
    assert.deepEqual(await rareFromCatalog("?chain=hoyts"), []);
  });

  test("a near-empty room with an awkward shape is never listed", async () => {
    await storeLikeIt(9, 90);
    await store({ id: "pair", plain: 88, good: PAIR });
    assert.deepEqual(await rareFromCatalog(), []);
  });

  test("a near-empty session among busy ones is never listed", async () => {
    await storeLikeIt(9);
    await store({ id: "pair", plain: 88, good: PAIR });
    assert.deepEqual(await rareFromCatalog(), []);
    await pool!.query("DELETE FROM session_seats WHERE session_id = 'pair' AND score < 74 AND col >= 100");
    assert.deepEqual((await rareFromCatalog()).map((s) => [s.sessionId, s.withPair, s.outOf]), [["pair", 1, 10]]);
  });

  test("two good seats make a pair only side by side, in one row and one area", async () => {
    await storeLikeIt(8);
    await store({ id: "gap", good: [[5, 10], [5, 12]] });
    await store({ id: "rows", good: [[5, 10], [6, 11]] });
    await store({ id: "areas", good: [[5, 10, "standard"], [5, 11, "daybed"]] });
    assert.deepEqual(await rareFromCatalog(), []);
  });

  test("leaves out started, unlisted, uncounted, old and old-score sessions", async () => {
    await storeLikeIt(20);
    await store({ id: "gone", good: PAIR, gone: true });
    await store({ id: "no-total", good: PAIR, total: null });
    await store({ id: "empty-map", good: PAIR, total: 0 });
    // Three days out is checked every 6 hours, and is old after 9.
    await store({ id: "old", good: PAIR, hoursOld: 10 });
    await store({ id: "old-scores", good: PAIR, scoreVersion: null });
    await store({ id: "started", good: PAIR, date: TODAY, time: "00:00" });
    await store({ id: "yesterday", good: PAIR, date: day(-1) });
    assert.deepEqual(await rareFromCatalog(), []);
    await store({ id: "recent", good: PAIR, hoursOld: 8 });
    const rare = await rareFromCatalog();
    assert.deepEqual(rare.map((s) => [s.sessionId, s.withPair, s.outOf]), [["recent", 1, 21]]);
  });

  test("the film list still loads when the rare seats cannot be worked out", async () => {
    await storeLikeIt(1);
    await pool!.query("DROP TABLE session_seats");
    assert.deepEqual(await rareFromCatalog(), []);
  });
});
