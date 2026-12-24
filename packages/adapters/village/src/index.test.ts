import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { UpstreamError, rankSeats, scoreAvailableSeats, type Seat } from "@auscinema/core";
import { VillageAdapter, type FetchJson } from "./index.js";

// Compiled test lives in dist/; fixtures are committed at ../fixtures relative to the package root.
function loadFixture(name: string): unknown {
  const url = new URL(`../fixtures/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

/** Route the injected fetcher by URL so one adapter serves whichever feed the test exercises. */
function adapterRouting(routes: Record<string, string>): VillageAdapter {
  const fetchJson: FetchJson = async (url) => {
    for (const [needle, fixture] of Object.entries(routes)) {
      if (url.includes(needle)) return loadFixture(fixture);
    }
    throw new Error(`no fixture for url: ${url}`);
  };
  return new VillageAdapter({ fetchJson });
}

test("listCinemas: dedupes the cinema objects out of the hits feed", async () => {
  const adapter = adapterRouting({ "algolia/sessions/hits": "sessions.json" });
  const cinemas = await adapter.listCinemas();

  // sessions.json carries hits for two cinemas (027 Albury, 272 Airport West).
  assert.equal(cinemas.length, 2);
  const albury = cinemas.find((c) => c.id === "027");
  assert.ok(albury, "Albury present");
  assert.equal(albury.chain, "village");
  assert.equal(albury.name, "Albury");
  assert.equal(albury.region, "NSW");
  assert.equal(albury.url, undefined); // the order pages need a session, so there is no cinema link
});

test("listSessions: parses Algolia hits, composites the id, normalises time + allocation", async () => {
  const adapter = adapterRouting({ "algolia/sessions/hits": "sessions.json" });
  const sessions = await adapter.listSessions({
    movieId: "HO00016727",
    cinemaIds: ["027", "272"],
    date: "2026-06-24",
  });

  assert.equal(sessions.length, 5);
  const s = sessions.find((x) => x.id === "272|402548");
  assert.ok(s, "session 272|402548 present");
  assert.equal(s.chain, "village");
  assert.equal(s.movieId, "HO00016727");
  assert.equal(s.movieName, "Backrooms");
  assert.equal(s.cinemaId, "272");
  assert.equal(s.cinemaName, "Airport West");
  assert.equal(s.startTime, "2026-06-24T16:00:00"); // #133: wall time, microseconds and offset dropped
  assert.equal(s.format.kind, "standard");
  assert.equal(s.seatsAvailable, 114);
  assert.equal(s.seatAllocation, false);
  assert.equal(
    s.bookingUrl,
    "https://villagecinemas.com.au/order/seats?cinemaId=272&sessionId=402548",
  );
  assert.equal(
    s.posterUrl,
    "https://images.ctfassets.net/0scfp84lysj4/5uxR5fXg3uKnTy7Ro5D04R/4e0963b3f362d3d93931621121459be7/1bsw36t_BACKROOMS_Digi_1-Sheet_2025x3000_Renate_W6_FIN04_ANZ_500px.jpg",
  );

  // An allocated-seating session from the other cinema carries its own composite id.
  const alloc = sessions.find((x) => x.id === "027|400853");
  assert.ok(alloc, "allocated session present");
  assert.equal(alloc.seatAllocation, true);
});

test("listSessions: wrong movieId yields no sessions (defensive client-side filter)", async () => {
  const adapter = adapterRouting({ "algolia/sessions/hits": "sessions.json" });
  const sessions = await adapter.listSessions({
    movieId: "HO99999999",
    cinemaIds: ["027"],
    date: "2026-06-24",
  });
  assert.equal(sessions.length, 0);
});

// Counts below were taken from the raw fixture JSON, never from adapter output.

async function seatMapOf(fixture: string) {
  const map = await adapterRouting({ "session/seat-map": fixture }).getSeatMap("330|627883");
  const byId = new Map(map.seats.filter((s) => s.id).map((s) => [s.id, s]));
  const count = (status: Seat["status"]) => map.seats.filter((s) => s.status === status).length;
  return { map, byId, count };
}

test("getSeatMap: asks for the web client class, without which Village answers 400", async () => {
  const urls: string[] = [];
  const adapter = new VillageAdapter({
    fetchJson: async (url) => {
      urls.push(url);
      return [];
    },
  });
  await adapter.getSeatMap("027|400853");
  assert.deepEqual(urls, [
    "https://villagecinemas.com.au/api/session/seat-map?clientClass=WWW&cinemaId=027&sessionId=400853",
  ]);
});

test("getSeatMap: standard room, free, taken and held seats", async () => {
  const { map, byId, count } = await seatMapOf("seats.standard.json");
  assert.equal(map.chain, "village");
  assert.equal(map.sessionId, "330|627883");
  assert.equal(map.areas.length, 1);
  assert.equal(map.areas[0]?.id, "0000000001");
  assert.equal(map.areas[0]?.kind, "standard");

  assert.equal(count("available"), 54);
  assert.equal(count("sold"), 3);
  assert.equal(count("unavailable"), 6); // five with status 2, one with status 5
  assert.equal(count("companion"), 6);
  assert.equal(count("special"), 6);

  assert.equal(byId.get("A2")?.status, "available");
  assert.equal(byId.get("G6")?.status, "sold");
  assert.equal(byId.get("T1")?.status, "unavailable");
  assert.equal(byId.get("D1")?.status, "unavailable");
  assert.equal(byId.get("T6")?.status, "companion");
  assert.equal(byId.get("T7")?.status, "special");
  assert.equal(byId.get("T7")?.accessible, true);

  const [a2, a3, t1] = [byId.get("A2"), byId.get("A3"), byId.get("T1")];
  assert.ok(a2 && a3 && t1);
  assert.equal(a3.col, a2.col + 1, "columns increase left to right");
  assert.equal(t1.row - a2.row, 17, "row T is 17 rows behind row A");
  assert.ok(map.seats.filter((s) => s.status === "spacer").every((s) => s.id === ""));
});

test("getSeatMap: areas that each restart their row numbers stack front to back", async () => {
  const { map, byId, count } = await seatMapOf("seats.daybed-330-627883.json");
  assert.deepEqual(
    map.areas.map((a) => a.kind),
    ["daybed", "recliner", "standard"],
  );
  assert.equal(count("available"), 53); // 12 daybeds, 31 recliners, 10 standard
  assert.equal(count("sold"), 28); // 2 + 20 + 6
  assert.equal(count("unavailable"), 3);
  assert.equal(count("companion"), 4);
  assert.equal(count("special"), 4);

  const row = (id: string) => byId.get(id)?.row;
  // D7 is a recliner and D2 a wheelchair space in another area, in the same printed row.
  assert.deepEqual(["A1", "B1", "C1", "D7", "D2", "E1"].map(row), [0, 1, 2, 3, 3, 5]); // row 4 is the walkway
  assert.equal(byId.get("A1")?.paired, true);
  assert.equal(byId.get("B1")?.premium, true);

  const seats = map.seats.filter((s) => s.status !== "spacer");
  assert.equal(new Set(seats.map((s) => `${s.row}|${s.col}`)).size, seats.length, "no two seats share a place");
  const taken = new Set(seats.map((s) => `${s.row}|${s.col}`));
  assert.ok(
    map.seats.every((s) => s.status !== "spacer" || !taken.has(`${s.row}|${s.col}`)),
    "no gap covers a seat",
  );
});

test("getSeatMap: the order Village lists areas in does not move the rows", async () => {
  const listed = await seatMapOf("seats.daybed-330-627883.json");
  const raw = loadFixture("seats.daybed-330-627883.json") as unknown[];
  const adapter = new VillageAdapter({ fetchJson: async () => [...raw].reverse() });
  for (const s of (await adapter.getSeatMap("330|627883")).seats) {
    if (s.id) assert.equal(s.row, listed.byId.get(s.id)?.row, s.id);
  }
});

test("getSeatMap: bean bags in a Vjunior room are free single seats", async () => {
  const { map, byId, count } = await seatMapOf("seats.vjunior.json");
  assert.equal(count("available"), 30); // 18 bean bags, 12 standard
  assert.equal(count("sold"), 0);
  assert.equal(count("unavailable"), 0);
  assert.equal(count("companion"), 6);
  assert.equal(count("special"), 3);
  assert.deepEqual(map.areas.map((a) => a.kind), ["standard"]);
  assert.equal(byId.get("A1")?.status, "available");
  assert.equal(byId.get("A1")?.paired, undefined);
});

test("getSeatMap: walkway rows listed before the first lettered row stay in front of it", async () => {
  // Shape of Plenty Valley session 141984: unlettered rows at position -1, then rows E to H.
  const row = (name: string, pos: number) => ({
    name,
    seats: [
      name
        ? { seatId: `${name}1`, row: name, position: { row: pos, column: 0 }, status: 0, available: true, seatType: "standard" }
        : { seatId: "", row: "", position: { row: -1, column: 0 }, status: -1, available: false },
    ],
  });
  const gaps = (n: number) => Array.from({ length: n }, () => row("", -1));
  const rowsOf = async (areas: { rows: unknown[] }[]) => {
    const raw = areas.map((a, i) => ({ areaCategoryCode: String(i), description: "Standard", ...a }));
    const map = await new VillageAdapter({ fetchJson: async () => raw }).getSeatMap("027|1");
    return map.seats.map((s) => [s.id, s.row]);
  };
  const eToH = [row("E", 3), row("F", 2), row("G", 1), row("H", 0)];
  assert.deepEqual(await rowsOf([{ rows: [...gaps(6), ...eToH] }]), [
    ["", 0], ["", 1], ["", 2], ["", 3], ["", 4], ["", 5],
    ["E1", 6], ["F1", 7], ["G1", 8], ["H1", 9],
  ]);
  // In a later area the walkway falls between the two areas.
  assert.deepEqual(await rowsOf([{ rows: [row("A", 0)] }, { rows: [...gaps(1), row("B", 0)] }]), [
    ["A1", 0], ["", 1], ["B1", 2],
  ]);
});

test("carer and wheelchair seats are never a pick, even when every other seat is taken", async () => {
  const raw = JSON.parse(JSON.stringify(loadFixture("seats.standard.json")), (_key, v: unknown) =>
    typeof v === "object" && v !== null && (v as { seatType?: unknown }).seatType === "standard"
      ? { ...v, available: false }
      : v,
  ) as unknown;
  const map = await new VillageAdapter({ fetchJson: async () => raw }).getSeatMap("027|1");
  assert.equal(map.seats.filter((s) => s.status === "companion" || s.status === "special").length, 12);
  assert.deepEqual(rankSeats(map), []);
  assert.deepEqual(scoreAvailableSeats(map), []);
});

test("a seat is free only when available, status and seat type all say so", async () => {
  const cell = { seatId: "A1", row: "A", position: { row: 0, column: 1 }, status: 0, available: true, seatType: "standard" };
  const statusOf = async (change: Record<string, unknown>) => {
    const raw = [{ areaCategoryCode: "1", description: "Standard", rows: [{ name: "A", seats: [{ ...cell, ...change }] }] }];
    const map = await new VillageAdapter({ fetchJson: async () => raw }).getSeatMap("027|1");
    return map.seats[0]?.status;
  };
  assert.equal(await statusOf({}), "available");
  const notFree: Record<string, unknown>[] = [
    { available: undefined },
    { available: "true" },
    { available: undefined, seatStatus: "available", isStandard: true }, // the format before December 2026
    { seatType: undefined },
    { seatType: "hoverchair" },
    { status: undefined },
    { status: 1 },
    { status: 3 },
    { status: 99 },
  ];
  for (const change of notFree) assert.equal(await statusOf(change), "unavailable", JSON.stringify(change));
  assert.equal(await statusOf({ available: false }), "sold");
  assert.equal(await statusOf({ available: false, status: 99 }), "unavailable");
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
  const body = JSON.stringify(loadFixture("sessions.json"));
  const statuses: number[] = [];
  let failNext = 429;
  const stub = (async () => {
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
    const adapter = new VillageAdapter();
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
