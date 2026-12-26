import assert from "node:assert/strict";
import { test } from "node:test";
import { checkChains } from "./live-chains.mjs";

const NOW = new Date("2026-12-27T20:17:00Z"); // already Monday the 28th in Sydney
const HEALTHY = {
  "/cinemas": () => [{ id: "1", name: "First" }, { id: "2", name: "George Street" }],
  "/movies": () => [{ id: "m1", name: "Film" }],
  "/sessions": () => ["s1", "s2", "s3", "s4"].map((id) => ({ id, seatAllocation: true })),
  "/seatmap": () => ({ seats: [{ id: "", status: "spacer" }, { id: "A1", status: "sold" }, { id: "A2", status: "available" }] }),
};

/** Runs the check with some of one chain's answers replaced. The other chains stay healthy. */
async function run(answers = {}, chain = "village") {
  const asked = [];
  const get = async (address) => {
    const url = new URL(address);
    const params = Object.fromEntries(url.searchParams);
    const answer = (params.chain === chain && answers[url.pathname]) || HEALTHY[url.pathname];
    if (params.chain === chain) asked.push({ path: url.pathname, ...params });
    const body = answer(params);
    return body instanceof Response ? body : Response.json(body);
  };
  const results = await checkChains("https://site.example.test", get, NOW);
  assert.deepEqual(results.map((r) => r.chain), ["event", "hoyts", "reading", "village"]);
  assert.ok(results.every((r) => r.chain === chain || (r.ok && r.requests === 4)), "the other chains still pass");
  return { ...results.find((r) => r.chain === chain), asked, event: results[0] };
}

test("all four pass, at the busy cinema, from tomorrow in Sydney", async () => {
  const { ok, event, asked } = await run();
  assert.equal(ok, true);
  assert.equal(event.detail, "Film at George Street, 2026-12-29, 1 of 2 seats free");
  assert.deepEqual(asked.map((a) => a.path), ["/cinemas", "/movies", "/sessions", "/seatmap"]);
});

const soldOut = () => ({ seats: [{ id: "A1", status: "sold" }] });
const FAILURES = [
  ["a chain error, without a retry", { "/movies": () => Response.json({ error: "403" }, { status: 502 }) }, "films: status 502 (403)", 2],
  ["no answer", { "/cinemas": () => { throw new Error("timed out"); } }, "cinemas: no answer (timed out)", 1],
  ["no cinemas", { "/cinemas": () => [] }, "cinemas: status 200 with an empty list", 1],
  ["no films for a week", { "/movies": () => [] }, "films: status 200 with none at First for 7 days", 8],
  ["no sessions", { "/sessions": () => [] }, "sessions: status 200 with none to book at First on 2026-12-29", 3],
  ["three sold-out sessions", { "/seatmap": soldOut }, "seat map: sold out in all 3 sessions tried at First on 2026-12-29", 6],
  ["a map with only gaps", { "/seatmap": () => ({ seats: [{ id: "", status: "spacer" }] }) }, "seat map: status 200 with no seats", 4],
  ["a reply of the wrong shape", { "/seatmap": () => ({ seats: "none" }) }, "seat map: status 200 with an unexpected reply", 4],
  ["seats with no status", { "/seatmap": () => ({ seats: [{ id: "A1" }] }) }, "seat map: status 200 with an unexpected reply", 4],
  ["a web page instead of data", { "/cinemas": () => new Response("<html>") }, "cinemas: status 200 with an unexpected reply", 1],
];
for (const [name, village, detail, requests] of FAILURES) {
  test(`fails on ${name}`, async () => {
    const result = await run(village);
    assert.deepEqual([result.ok, result.detail, result.requests], [false, detail, requests]);
  });
}

test("moves on from a sold-out session", async () => {
  const { ok, requests } = await run({ "/seatmap": (p) => (p.sessionId === "s3" ? HEALTHY["/seatmap"]() : soldOut()) });
  assert.deepEqual([ok, requests], [true, 6]);
});

test("the longest search ends at the cap of 12 requests", async () => {
  const late = { "/movies": (p) => (p.date === "2027-01-04" ? HEALTHY["/movies"]() : []), "/seatmap": soldOut };
  const { ok, requests, asked } = await run(late);
  assert.deepEqual([ok, requests, asked.length], [false, 12, 12]);
});

const hoyts = (status) => () =>
  Response.json({ error: `Hoyts request failed: ${status} (https://chain.example.test/410 )` }, { status: 502 });

test("a Hoyts 410 is a sold-out session, and any other 502 fails at once", async () => {
  const one = await run({ "/seatmap": (p) => (p.sessionId === "s1" ? hoyts("410 Gone")() : HEALTHY["/seatmap"]()) }, "hoyts");
  assert.deepEqual([one.ok, one.requests], [true, 5]);
  const all = await run({ "/seatmap": hoyts("410 Gone") }, "hoyts");
  assert.deepEqual([all.ok, all.requests], [false, 6]);
  assert.match(all.detail, /^seat map: sold out in all 3 sessions tried/);
  const other = await run({ "/seatmap": hoyts("403 Forbidden") }, "hoyts");
  assert.deepEqual([other.ok, other.requests], [false, 4]);
  assert.match(other.detail, /^seat map: status 502 \(Hoyts request failed: 403 Forbidden/);
});

const manyFilms = () => Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, name: `Film ${i}` }));

test("a film with nothing to book is passed over for the next", async () => {
  const sessions = (p) => (p.movieId === "m0" ? [{ id: "s0", seatAllocation: false }] : HEALTHY["/sessions"]());
  const { ok, detail, requests } = await run({ "/movies": manyFilms, "/sessions": sessions });
  assert.deepEqual([ok, requests], [true, 5]);
  assert.match(detail, /^Film 1 at /);
});

test("at most three seat maps are asked for across films", async () => {
  const sessions = (p) => [{ id: p.movieId, seatAllocation: true }];
  const { ok, requests } = await run({ "/movies": manyFilms, "/sessions": sessions, "/seatmap": soldOut });
  assert.deepEqual([ok, requests], [false, 8]);
});

test("fails when the cap is reached without a seat map", async () => {
  const { ok, detail, requests, asked } = await run({ "/movies": manyFilms, "/sessions": () => [] });
  assert.deepEqual([ok, requests, asked.length], [false, 12, 12]);
  assert.equal(detail, "sessions: stopped at 12 requests without finding a free seat");
});
