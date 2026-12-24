/** The curve and the one-off rescore, on saved seat maps of real rooms from all four chains. */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DEFAULT_MIN_SCORE, scoreAvailableSeats, type Seat, type SeatMap } from "@auscinema/core";
import { createPool, type Pool } from "./db.js";
import { upsertSessionWithSeats } from "./persist.js";
import { defaultRegistry, resolveAdapter } from "./registry.js";
import { firstScore, rescoreSessions, rescoreStoredSeats, solveRoom, type StoredSession } from "./rescore.js";
import { countSeatableTotal } from "./sweep.js";

const dbSkip: string | false = process.env.DATABASE_URL ? false : "DATABASE_URL not set; skipping db tests";

/** The web page outlines nothing below this (BEST_PICK_MIN_SCORE in apps/web/src/format.ts). */
const BEST_PICK = 58;

const adapters = new URL("../../adapters/", import.meta.url);
const fixture = (path: string) => readFile(new URL(path, adapters), "utf8");

async function room(chain: SeatMap["chain"], path: string): Promise<SeatMap> {
  const body = await fixture(`${chain}/fixtures/${path}`);
  const settings = await fixture("reading/fixtures/settings.json");
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(String(url).includes("/settings") ? settings : body);
  try {
    return await resolveAdapter(defaultRegistry(), chain).getSeatMap("1:2:3");
  } finally {
    globalThis.fetch = realFetch;
  }
}

const WIDE: [SeatMap["chain"], string][] = [
  ["event", "getseating.imax-frontsection.json"],
  ["event", "getseating.session-15433720.json"],
  ["hoyts", "seats.midcin-58337.json"],
  ["hoyts", "seats.broadw-456373.json"],
  ["reading", "seats.auburn-128342.json"],
  ["reading", "seats.belmont-190163.json"],
  ["village", "seats.daybed-330-627883.json"],
  ["village", "seats.standard.json"],
];

const realSeats = (map: SeatMap) => map.seats.filter((s) => s.status !== "spacer");
/** The same room with every seat free, so the test covers seats that happened to be sold. */
const emptied = (map: SeatMap): SeatMap => ({
  ...map,
  seats: map.seats.map((s) => (s.status === "spacer" ? s : { ...s, status: "available" })),
});
const span = (seats: { col: number }[]) => {
  const cols = seats.map((s) => s.col);
  return { minCol: Math.min(...cols), maxCol: Math.max(...cols) };
};

for (const [chain, path] of WIDE) {
  test(`${chain} ${path}: no edge or front seat is a pick, and good seats remain`, async () => {
    const map = emptied(await room(chain, path));
    const scored = scoreAvailableSeats(map);
    const front = Math.min(...scored.map((s) => s.seat.row));
    const whole = span(scored.map((s) => s.seat));
    const roomHalf = (whole.maxCol - whole.minCol) / 2;
    let edges = 0;
    for (const { seat, score } of scored) {
      const row = span(scored.filter((s) => s.seat.row === seat.row).map((s) => s.seat));
      const half = (row.maxCol - row.minCol) / 2;
      const share = Math.abs(seat.col - (row.minCol + row.maxCol) / 2) / half;
      // A shorter row ends nearer the middle of the room, so its last seats may be fair ones.
      if (half >= 6 && half >= 0.75 * roomHalf && share >= 0.75) {
        edges++;
        assert.ok(score < BEST_PICK, `${seat.name} in the outer quarter scored ${score}`);
      }
      if (Math.abs(seat.col - (whole.minCol + whole.maxCol) / 2) >= 0.75 * roomHalf) {
        assert.ok(score < DEFAULT_MIN_SCORE, `${seat.name} in the outer quarter of the room scored ${score}`);
      }
      if (seat.row === front) assert.ok(score < BEST_PICK, `${seat.name} in the front row scored ${score}`);
    }
    assert.ok(edges > 0, "the room has a wide row");
    assert.ok(scored.filter((s) => s.score >= DEFAULT_MIN_SCORE).length >= 4);
  });
}

test("a short row in the middle of the IMAX room scores like the longer row behind it", async () => {
  const scored = scoreAvailableSeats(emptied(await room("event", "getseating.imax-frontsection.json")));
  const row = (label: string) => scored.filter((s) => s.seat.rowLabel === label);
  // The best seat of a row is at the middle of the room, so it shows what the depth alone costs.
  const depthGap = row("F")[0]!.score - row("E")[0]!.score;
  let shared = 0;
  for (const { seat, score } of row("E")) {
    const behind = row("F").find((s) => s.seat.col === seat.col);
    if (!behind) continue;
    shared++;
    const gap = Math.abs(behind.score - score - depthGap);
    assert.ok(gap <= 10, `${seat.name} scored ${score}, the seat behind it ${behind.score}`);
  }
  assert.ok(shared >= 10);
});

/** What the first release stored for a map: its free seats, with the first curve's scores. */
function storedBefore(map: SeatMap, id: string, free: (index: number, seat: Seat) => boolean): StoredSession {
  const real = realSeats(map);
  const rows = real.map((s) => s.row);
  const box = { minRow: Math.min(...rows), maxRow: Math.max(...rows), ...span(real) };
  // Some saved maps leave rows out, so letter the rows that are there, as a whole room would.
  const order = [...new Set(rows)].sort((a, b) => a - b);
  const seats = real
    .filter((s, i) => free(i, s))
    .map((s) => {
      const areaKind = map.areas.find((a) => a.id === s.areaId)?.kind ?? null;
      const at = { row: s.row, col: s.col, areaKind };
      const rowLabel = String.fromCharCode(65 + order.indexOf(s.row));
      return { seatId: s.id, ...at, rowLabel, score: firstScore(at, box, span(real.filter((r) => r.row === s.row))) };
    });
  return { id, chain: map.chain, cinemaId: "c", screen: "1", totalSeats: real.length, seats };
}

for (const [chain, path] of WIDE) {
  test(`${chain} ${path}: old scores alone give back the new ones`, async () => {
    const map = emptied(await room(chain, path));
    const expected = new Map(scoreAvailableSeats(map).map((s) => [s.seat.id, s.score]));
    // Neither session has every seat free, and the second is nearly full.
    const sessions = [storedBefore(map, "a", (i) => i % 4 !== 0), storedBefore(map, "b", (i) => i % 9 === 0)];
    const out = rescoreSessions(sessions);
    for (const { id, seats } of sessions) {
      assert.equal(out.get(id)?.length, seats.length);
      for (const s of out.get(id)!) assert.equal(s.score, expected.get(s.seatId), `${id} ${s.seatId}`);
    }
  });
}

test("two rooms that share a key are told apart, and unexplained scores are left alone", async () => {
  const a = storedBefore(emptied(await room("reading", "seats.auburn-128342.json")), "a", () => true);
  const b = storedBefore(emptied(await room("reading", "seats.belmont-190163.json")), "b", () => true);
  const odd = { ...a, id: "odd", cinemaId: "other", seats: a.seats.map((s) => ({ ...s, score: 90 })) };
  const same = { screen: null, totalSeats: 100 };
  const out = rescoreSessions([{ ...a, ...same }, { ...b, ...same }, odd]);
  assert.deepEqual(out.get("a"), rescoreSessions([a]).get("a"));
  assert.deepEqual(out.get("b"), rescoreSessions([b]).get("b"));
  assert.equal(out.has("odd"), false);
});

test("a session that shows too little of its room keeps its old scores", async () => {
  const map = emptied(await room("event", "getseating.session-15433720.json"));
  const thin = storedBefore(map, "thin", (i) => i % 10 === 0);
  assert.equal(rescoreSessions([thin]).size, 0);
  assert.equal(rescoreSessions([{ ...thin, totalSeats: null }]).size, 0, "nor is an unknown size a pass");
  const full = storedBefore(map, "full", (i) => i % 10 !== 0);
  assert.deepEqual([...rescoreSessions([thin, full]).keys()].sort(), ["full", "thin"], "a fuller session settles both");
});

for (const [chain, path] of WIDE) {
  test(`${chain} ${path}: with whole rows hidden no session is rescored`, async () => {
    const map = emptied(await room(chain, path));
    const rows = [...new Set(realSeats(map).map((s) => s.row))].sort((a, b) => a - b);
    const hide = (...hidden: (number | undefined)[]) => {
      const session = storedBefore(map, "a", (_, seat) => !hidden.includes(seat.row));
      // The size that just passes the share test, so only the hidden rows can stop it.
      return rescoreSessions([{ ...session, totalSeats: Math.floor(session.seats.length / 0.75) }]).size;
    };
    assert.equal(hide(), 1);
    assert.equal(hide(rows[0]), 0, "the front row");
    assert.equal(hide(rows[0], rows[1]), 0, "the two front rows");
    assert.equal(hide(rows.at(-1)), 0, "the back row");
    assert.equal(hide(rows.at(-1), rows.at(-2)), 0, "the two back rows");
    assert.equal(hide(rows[2]), 0, "a row in the middle");
  });
}

test("scores that more than one room explains give no room", () => {
  const seat = { seatId: "a", row: 5, col: 5, rowLabel: "F", areaKind: null };
  const wide = { minRow: 0, maxRow: 9, minCol: 0, maxCol: 10 };
  assert.equal(solveRoom([{ ...seat, score: firstScore(seat, wide, wide) }]), null);
});

let pool: Pool;
before(async () => {
  if (dbSkip) return;
  assert.notEqual(
    new URL(process.env.DATABASE_URL!).pathname.replace(/^\//, ""),
    "seatfinder",
    "refusing to run destructive rescore tests against the live seatfinder database",
  );
  pool = createPool();
  await pool.query(await readFile(new URL("../../../db/schema.sql", import.meta.url), "utf8"));
});
after(async () => {
  if (!dbSkip) await pool.end();
});

test("rescoreStoredSeats updates old scores once and touches nothing else", { skip: dbSkip }, async () => {
  await pool.query("TRUNCATE session_seats, sessions, watches RESTART IDENTITY CASCADE");
  const map = emptied(await room("event", "getseating.session-15433720.json"));
  const { rows } = await pool.query<{ day: string }>("SELECT (current_date + 3)::text AS day");
  const old = storedBefore(map, "old", () => true);
  const base = { watchId: null, chain: "event", movieId: "m", cinemaId: "c", date: rows[0]!.day, screen: "1" };
  for (const id of ["old", "new"]) {
    await upsertSessionWithSeats(pool, { ...base, id, totalSeats: countSeatableTotal(map) } as never, old.seats as never);
  }
  // The version older code leaves behind, on a session it wrote yesterday.
  await pool.query("UPDATE session_seats SET score_version = NULL WHERE session_id = 'old'");
  await pool.query("UPDATE sessions SET fetched_at = now() - interval '1 day'");
  const state = async () =>
    (await pool.query("SELECT session_id, seat_id, score FROM session_seats ORDER BY 1, 2")).rows as {
      session_id: string;
      seat_id: string;
      score: number;
    }[];
  const fetched = async () => (await pool.query("SELECT id, fetched_at FROM sessions ORDER BY id")).rows;

  const [seatsBefore, fetchedBefore] = [await state(), await fetched()];
  assert.deepEqual(await rescoreStoredSeats(pool, { dryRun: true }), { found: 1, rescored: 1 });
  assert.deepEqual(await state(), seatsBefore);

  assert.deepEqual(await rescoreStoredSeats(pool), { found: 1, rescored: 1 });
  const expected = new Map(scoreAvailableSeats(map).map((s) => [s.seat.id, s.score]));
  const seatsAfter = await state();
  for (const s of seatsAfter.filter((r) => r.session_id === "old")) assert.equal(s.score, expected.get(s.seat_id));
  assert.deepEqual(
    seatsAfter.filter((r) => r.session_id === "new"),
    seatsBefore.filter((r) => r.session_id === "new"),
  );
  assert.deepEqual(await fetched(), fetchedBefore);

  assert.deepEqual(await rescoreStoredSeats(pool), { found: 0, rescored: 0 });
});
