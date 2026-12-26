/**
 * Asks the live site, never a chain, for cinemas, films, sessions and a seat map from each chain in turn.
 * No retries. The most it can ask is 48 requests, and the site allows a visitor 120 a minute.
 *
 *   node scripts/live-chains.mjs https://seatfinder.miloli.org
 */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MAX_REQUESTS = 12;
const MAX_SEAT_MAPS = 3;
const DAYS_AHEAD = 7;
// A busy cinema for each chain. If the name goes, the first cinema listed is used.
const CHAINS = { event: "George Street", hoyts: "Chadstone", reading: "Auburn", village: "Crown" };

/** Sydney dates from tomorrow, so that no session has started whatever time this runs. */
function days(now) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(now);
  return Array.from({ length: DAYS_AHEAD }, (_, i) =>
    new Date(Date.parse(today) + (i + 1) * 86_400_000).toISOString().slice(0, 10),
  );
}

// Gaps between seats are listed too, with an empty id.
const realSeats = (map) => map.seats.filter((s) => s?.status !== "spacer");
const isMap = (m) => Array.isArray(m?.seats) && hasIds(realSeats(m)) && realSeats(m).every((s) => s.status);
const hasIds = (list) => Array.isArray(list) && list.every((x) => typeof x?.id === "string" && x.id !== "");

/** Hoyts answers 410 for a sold-out session. The site passes that on as a 502 with this text. */
const isSoldOut = (status, body) => status === 502 && /^Hoyts request failed: 410 /.test(body?.error);

/** Returns what passed. Throws with the step and the reason on anything else. */
async function checkChain(site, chain, get, now, count) {
  async function ask(step, path, params, valid) {
    if (count.requests >= MAX_REQUESTS) {
      throw new Error(`${step}: stopped at ${MAX_REQUESTS} requests without finding a free seat`);
    }
    count.requests += 1;
    const fail = (why) => new Error(`${step}: ${why}`);
    const res = await get(`${site}${path}?${new URLSearchParams({ chain, ...params })}`).catch((err) => {
      throw fail(`no answer (${err.cause?.code ?? err.message})`);
    });
    const body = await res.json().catch(() => null);
    if (step === "seat map" && isSoldOut(res.status, body)) return null;
    if (res.status !== 200) throw fail(`status ${res.status}${body?.error ? ` (${body.error})` : ""}`);
    if (!valid(body)) throw fail("status 200 with an unexpected reply");
    return body;
  }

  const cinemas = await ask("cinemas", "/cinemas", {}, hasIds);
  if (cinemas.length === 0) throw new Error("cinemas: status 200 with an empty list");
  const cinema = cinemas.find((c) => c.name?.includes(CHAINS[chain])) ?? cinemas[0];

  let films = [];
  let date;
  for (date of days(now)) {
    films = await ask("films", "/movies", { cinemaIds: cinema.id, date }, hasIds);
    if (films.length > 0) break;
  }
  if (films.length === 0) throw new Error(`films: status 200 with none at ${cinema.name} for ${DAYS_AHEAD} days`);

  let tried = 0;
  for (const film of films) {
    const params = { movieId: film.id, cinemaIds: cinema.id, date };
    const sessions = (await ask("sessions", "/sessions", params, hasIds)).filter((s) => s.seatAllocation === true);
    sessions.sort((a, b) => (b.seatsAvailable ?? 0) - (a.seatsAvailable ?? 0));
    for (const { id } of sessions.slice(0, MAX_SEAT_MAPS - tried)) {
      tried += 1;
      const map = await ask("seat map", "/seatmap", { sessionId: id }, isMap);
      if (map === null) continue;
      const seats = realSeats(map);
      if (seats.length === 0) throw new Error("seat map: status 200 with no seats");
      const free = seats.filter((s) => s.status === "available").length;
      if (free > 0) return `${film.name} at ${cinema.name}, ${date}, ${free} of ${seats.length} seats free`;
    }
    if (tried === MAX_SEAT_MAPS) break;
  }
  if (tried > 0) throw new Error(`seat map: sold out in all ${tried} sessions tried at ${cinema.name} on ${date}`);
  throw new Error(`sessions: status 200 with none to book at ${cinema.name} on ${date}`);
}

export async function checkChains(site, get, now = new Date()) {
  const results = [];
  for (const chain of Object.keys(CHAINS)) {
    const count = { requests: 0 };
    const [ok, detail] = await checkChain(site, chain, get, now, count).then(
      (text) => [true, text],
      (err) => [false, err.message],
    );
    results.push({ chain, ok, detail, requests: count.requests });
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const get = (url) => fetch(url, { signal: AbortSignal.timeout(45_000) });
  const results = await checkChains(process.argv[2] ?? "https://seatfinder.miloli.org", get);
  const lines = results.map((r) => `- ${r.ok ? "PASS" : "FAIL"} ${r.chain} - ${r.detail} (${r.requests} requests)`);
  const text = ["### Chains, asked through the site", "", ...lines, ""].join("\n");
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}
