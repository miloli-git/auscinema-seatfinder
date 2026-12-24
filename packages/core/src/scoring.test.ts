import { test } from "node:test";
import assert from "node:assert/strict";
import type { Seat, SeatMap } from "./types.ts";
import { scoreSeat, rankSeats, bestSeatScore, isSeatEligible, scoreAvailableSeats, scorePosition, DEFAULT_MIN_SCORE } from "./scoring.ts";

/**
 * Build a synthetic 5-row x 5-col auditorium (rows 0..4 front->back, cols 0..4 left->right).
 * One "premium" area plus a separate "goldclass" area in the back-right corner.
 */
function makeMap(overrides: Partial<Seat>[] = []): SeatMap {
  const seats: Seat[] = [];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 5; col++) {
      seats.push({
        id: `r${row}c${col}`,
        rowLabel: String.fromCharCode(65 + row),
        row,
        col,
        status: "available",
        areaId: "main",
      });
    }
  }
  // Apply overrides by seat id.
  for (const o of overrides) {
    const i = seats.findIndex((s) => s.id === o.id);
    if (i >= 0) seats[i] = { ...seats[i]!, ...o };
  }
  return {
    chain: "event",
    sessionId: "s1",
    areas: [
      { id: "main", name: "Main", kind: "standard" },
      { id: "gold", name: "Gold Class", kind: "goldclass" },
    ],
    seats,
    geometryConfidence: "exact",
  };
}

test("centre ~2/3-back seat beats a front-corner seat", () => {
  const map = makeMap();
  // targetDepth 0.65 over rows 0..4 => depth ~0.67 at row 3? row3 depth=3/4=0.75; row2=0.5.
  // Centre col is 2. Mid-back centre seat: row 3, col 2. Front corner: row 0, col 0.
  const centreBack = map.seats.find((s) => s.id === "r3c2")!;
  const frontCorner = map.seats.find((s) => s.id === "r0c0")!;
  const cb = scoreSeat(centreBack, map);
  const fc = scoreSeat(frontCorner, map);
  assert.ok(cb > fc, `expected centre-back ${cb} > front-corner ${fc}`);
});

test("sold and spacer seats score 0", () => {
  const map = makeMap([
    { id: "r2c2", status: "sold" },
    { id: "r3c1", status: "spacer" },
  ]);
  assert.equal(scoreSeat(map.seats.find((s) => s.id === "r2c2")!, map), 0);
  assert.equal(scoreSeat(map.seats.find((s) => s.id === "r3c1")!, map), 0);
});

test("allowedAreaKinds zeroes a disallowed-area seat", () => {
  const map = makeMap([{ id: "r4c4", areaId: "gold" }]);
  const goldSeat = map.seats.find((s) => s.id === "r4c4")!;
  const mainSeat = map.seats.find((s) => s.id === "r3c2")!;
  // Only goldclass allowed: the standard-area seat must zero out.
  assert.equal(scoreSeat(mainSeat, map, { allowedAreaKinds: ["goldclass"] }), 0);
  assert.ok(scoreSeat(goldSeat, map, { allowedAreaKinds: ["goldclass"] }) > 0);
});

test("rankSeats excludes seats gated out by allowedAreaKinds", () => {
  const map = makeMap([{ id: "r4c4", areaId: "gold" }]);
  const pref = { allowedAreaKinds: ["goldclass" as const] };
  const gatedSeatId = "r3c2";

  const ranked = rankSeats(map, pref);
  const display = scoreAvailableSeats(map, pref);

  assert.equal(ranked.some(({ seat }) => seat.id === gatedSeatId), false);
  assert.equal(display.find(({ seat }) => seat.id === gatedSeatId)?.score, 0);
});

test("rankSeats excludes paired seats when avoidPaired is true", () => {
  const map = makeMap([{ id: "r3c2", paired: true }]);
  const pref = { avoidPaired: true };
  const pairedSeatId = "r3c2";

  const ranked = rankSeats(map, pref);
  const display = scoreAvailableSeats(map, pref);

  assert.equal(ranked.some(({ seat }) => seat.id === pairedSeatId), false);
  assert.equal(display.find(({ seat }) => seat.id === pairedSeatId)?.score, 0);
});

test("isSeatEligible returns false for sold spacer and gated seats", () => {
  const map = makeMap([
    { id: "r1c1", status: "sold" },
    { id: "r1c2", status: "spacer" },
    { id: "r4c4", areaId: "gold" },
  ]);

  assert.equal(isSeatEligible(map.seats.find((s) => s.id === "r1c1")!, map), false);
  assert.equal(isSeatEligible(map.seats.find((s) => s.id === "r1c2")!, map), false);
  assert.equal(isSeatEligible(map.seats.find((s) => s.id === "r3c2")!, map, { allowedAreaKinds: ["goldclass"] }), false);
  assert.equal(isSeatEligible(map.seats.find((s) => s.id === "r4c4")!, map, { allowedAreaKinds: ["goldclass"] }), true);
});

test("scoreAvailableSeats keeps gated available seats with score 0", () => {
  const map = makeMap([{ id: "r4c4", areaId: "gold" }]);
  const display = scoreAvailableSeats(map, { allowedAreaKinds: ["goldclass"] });

  assert.equal(display.length, 25);
  assert.equal(display.find(({ seat }) => seat.id === "r3c2")?.score, 0);
  assert.equal(display.some(({ seat, score }) => seat.id === "r4c4" && score > 0), true);
});

test("#90: frontsection seats are capped below the good band even at the geometric best position", () => {
  const map = makeMap();
  map.areas.push({ id: "front", name: "Front Section View", kind: "frontsection" });
  // Give the geometrically-best seat (centre, target depth) the frontsection area - it would
  // otherwise be the single highest score in the map.
  const best = map.seats.find((s) => s.id === "r3c2")!;
  best.areaId = "front";
  const uncapped = scoreSeat({ ...best, areaId: "main" }, map);
  assert.ok(uncapped > 45, `expected the geometric best to exceed 45 uncapped, got ${uncapped}`);
  assert.ok(scoreSeat(best, map) <= 45, "frontsection seat must be capped at 45");
});

test("#90: frontsection cap flows through scoreAvailableSeats/rankSeats without special-casing", () => {
  const map = makeMap();
  map.areas.push({ id: "front", name: "Front Section View", kind: "frontsection" });
  const best = map.seats.find((s) => s.id === "r3c2")!;
  best.areaId = "front";

  const ranked = rankSeats(map);
  const frontRanked = ranked.find(({ seat }) => seat.id === "r3c2");
  assert.ok(frontRanked, "frontsection seat still ranked (not zeroed)");
  assert.ok(frontRanked.score <= 45);

  const display = scoreAvailableSeats(map);
  const frontDisplay = display.find(({ seat }) => seat.id === "r3c2");
  assert.ok(frontDisplay && frontDisplay.score <= 45);

  // A standard mid-house seat should now rank ahead of the capped front-section seat.
  const standardTop = ranked.find(({ seat }) => seat.id !== "r3c2");
  assert.ok(standardTop && standardTop.score > frontRanked.score);
});

test("bestSeatScore is 0 when no seats available", () => {
  const map = makeMap();
  for (const s of map.seats) s.status = "sold";
  assert.equal(bestSeatScore(map), 0);
  assert.equal(rankSeats(map).length, 0);
});

test("rankSeats returns available seats best-first", () => {
  const map = makeMap();
  const ranked = rankSeats(map);
  assert.equal(ranked.length, 25);
  for (let i = 1; i < ranked.length; i++) {
    assert.ok(ranked[i - 1]!.score >= ranked[i]!.score);
  }
});

const WIDE = { minRow: 0, maxRow: 20, minCol: 0, maxCol: 40 };
const FULL_ROW = { minCol: 0, maxCol: 40 };
const IDEAL_ROW = 13;
const at = (row: number, col: number, pref?: Parameters<typeof scorePosition>[3]) =>
  scorePosition({ row, col }, WIDE, FULL_ROW, pref);

test("in the best row of a wide room the score holds in the middle and falls to nothing at the wall", () => {
  assert.equal(at(IDEAL_ROW, 20), 100);
  assert.ok(at(IDEAL_ROW, 26) >= 85, "edge of the middle third");
  assert.ok(at(IDEAL_ROW, 30) <= 60, "halfway to the wall");
  assert.ok(at(IDEAL_ROW, 35) <= 30, "start of the outer quarter");
  assert.ok(at(IDEAL_ROW, 40) <= 10, "at the wall");
});

test("the centre of the front row is poor and the centre of the back row is fair", () => {
  assert.ok(at(0, 20) <= 35);
  assert.ok(at(20, 20) >= 65 && at(20, 20) < DEFAULT_MIN_SCORE);
});

test("a row cut short on one side is judged from the middle of the room, not its own", () => {
  const shifted = { minCol: 0, maxCol: 24 };
  const score = (col: number) => scorePosition({ row: IDEAL_ROW, col }, WIDE, shifted);
  assert.ok(score(3) < 20, "at the wall of the room");
  assert.ok(score(24) >= 85, "the end of its row, but near the middle of the room");
  assert.equal(score(16), score(24), "the same distance either side of the middle");
});

test("a short row in the middle of a wide room is judged by the room, not by its own ends", () => {
  const short = { minCol: 11, maxCol: 29 };
  const score = (col: number) => scorePosition({ row: IDEAL_ROW, col }, WIDE, short);
  assert.ok(at(IDEAL_ROW, 27) - score(27) <= 12, "near the end of the short row");
  assert.ok(score(29) >= 40, "its last seat, not halfway to the wall");
});

test("in a six-seat row even the end seats are not an edge", () => {
  const room = { minRow: 0, maxRow: 3, minCol: 0, maxCol: 5 };
  for (let col = 0; col <= 5; col++) assert.ok(scorePosition({ row: 2, col }, room, room) >= DEFAULT_MIN_SCORE);
  assert.ok(scorePosition({ row: 0, col: 2 }, room, room) < DEFAULT_MIN_SCORE, "the front row still is");
});

test("a weight of zero ignores that part, and two zeros mean the default", () => {
  assert.equal(at(IDEAL_ROW, 0, { centralityWeight: 0 }), 100);
  assert.equal(at(0, 20, { depthWeight: 0 }), 100);
  assert.equal(at(5, 30, { depthWeight: 0, centralityWeight: 0 }), at(5, 30));
});
