/**
 * Live end-to-end integration smoke (GitHub issue #11).
 *
 * NOT part of CI, which tests it with fake adapters only (smoke.test.mjs). This is a runnable script that hits the REAL
 * chain backends for a CURRENT date (computed from the system clock) and exercises the whole
 * pipeline per chain: listCinemas -> listSessions -> getSeatMap -> rankSeats. It catches
 * real-world drift the date-bound offline fixtures can't.
 *
 * Run:  npm run smoke                            (builds the workspaces, then asks all four chains)
 *       npm run smoke -- --chains=event,hoyts    (asks only these)
 *
 * Behaviour:
 *   - Each chain runs independently; one chain failing does not abort the others.
 *   - Exit code is non-zero if ANY chain failed, so it can gate a deploy.
 *   - Polite: one cinema and at most a few sessions per chain; the adapters' own 15s timeout
 *     + single retry apply; no hammering.
 *   - Discovers ids dynamically (no hardcoded, expiry-prone fixture ids).
 */
import { pathToFileURL } from "node:url";
import { EventCinemasAdapter } from "@auscinema/adapter-event";
import { HoytsAdapter } from "@auscinema/adapter-hoyts";
import { ReadingAdapter } from "@auscinema/adapter-reading";
import { VillageAdapter } from "@auscinema/adapter-village";
import { rankSeats, type ChainAdapter, type Cinema, type Session } from "@auscinema/core";

// --- knobs ------------------------------------------------------------------

const DATE_HORIZON_DAYS = 7; // today .. today+7
const MAX_SESSIONS_PER_CHAIN = 4; // seat maps fetched at most, to stay polite
const MAX_DATES_WITH_SESSIONS = 1; // stop date-scan at the first date that yields usable sessions

/** Substrings that flag a major-metro cinema, so the smoke prefers a busy site with live sessions. */
const METRO_HINTS = [
  "sydney",
  "george st",
  "bondi",
  "burwood",
  "castle hill",
  "parramatta",
  "macquarie",
  "melbourne",
  "crown",
  "chadstone",
  "jam factory",
  "brisbane",
  "carindale",
  "indooroopilly",
  "chermside",
  "robina",
  "newmarket",
  "auburn",
  "charlestown",
  "perth",
  "innaloo",
];

// --- date helpers -----------------------------------------------------------

/** Local YYYY-MM-DD for `today + offset` days, derived from the system clock at runtime. */
function localDate(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function candidateDates(): string[] {
  const out: string[] = [];
  for (let i = 0; i <= DATE_HORIZON_DAYS; i++) out.push(localDate(i));
  return out;
}

// --- per-chain smoke --------------------------------------------------------

interface ChainResult {
  chain: string;
  ok: boolean;
  line: string;
}

function pickCinema(cinemas: Cinema[]): Cinema {
  const metro = cinemas.find((c) => {
    const hay = `${c.name} ${c.region ?? ""}`.toLowerCase();
    return METRO_HINTS.some((h) => hay.includes(h));
  });
  return metro ?? cinemas[0]!;
}

/** A session is worth trying if it has allocated seating and isn't known-empty. */
function usable(s: Session): boolean {
  if (!s.seatAllocation) return false;
  if (typeof s.seatsAvailable === "number" && s.seatsAvailable <= 0) return false;
  return true;
}

async function smokeChain(name: string, adapter: ChainAdapter): Promise<ChainResult> {
  const fail = (reason: string): ChainResult => ({ chain: name, ok: false, line: `FAIL ${name} - ${reason}` });
  try {
    // 1. cinemas
    const cinemas = await adapter.listCinemas();
    if (cinemas.length === 0) return fail("listCinemas() returned 0 cinemas");
    const cinema = pickCinema(cinemas);

    // 2. + 3. near date -> sessions (movieId discovered from the feed itself; empty movieId
    // pulls the unfiltered feed so we never depend on an expired fixture id).
    let chosenDate = "";
    let sessions: Session[] = [];
    let datesWithSessions = 0;
    for (const date of candidateDates()) {
      let pulled: Session[];
      try {
        pulled = await adapter.listSessions({ movieId: "", cinemaIds: [cinema.id], date });
      } catch {
        continue; // a single bad date shouldn't abort the chain's date scan
      }
      const candidates = pulled.filter(usable);
      if (candidates.length > 0) {
        if (datesWithSessions === 0) {
          chosenDate = date;
          sessions = candidates;
        }
        datesWithSessions += 1;
        if (datesWithSessions >= MAX_DATES_WITH_SESSIONS) break;
      }
    }
    if (sessions.length === 0) {
      return fail(`no allocated-seating sessions at ${cinema.name} in the next ${DATE_HORIZON_DAYS} days`);
    }

    // 4. seat map + scoring - try a few sessions in case the first is genuinely sold out.
    const tried = sessions.slice(0, MAX_SESSIONS_PER_CHAIN);
    let lastReason = "no seat map with available seats";
    for (const session of tried) {
      let map;
      try {
        map = await adapter.getSeatMap(session.id);
      } catch (err) {
        lastReason = `getSeatMap failed: ${(err as Error).message}`;
        continue;
      }
      const realSeats = map.seats.filter((s) => s.status !== "spacer");
      if (realSeats.length === 0) {
        lastReason = "seat map had 0 real seats";
        continue;
      }
      const ranked = rankSeats(map);
      if (ranked.length === 0) {
        lastReason = `seat map fully sold out (${realSeats.length} seats, 0 available)`;
        continue; // genuinely sold out - try another session
      }
      const top = ranked[0]!.score;
      const where = session.movieName ? `${cinema.name} (${session.movieName})` : cinema.name;
      return {
        chain: name,
        ok: true,
        line:
          `PASS ${name} - ${cinemas.length} cinemas, ${sessions.length} sessions @ ${where} ${chosenDate}, ` +
          `${realSeats.length}-seat map, top score ${top}`,
      };
    }
    return fail(lastReason);
  } catch (err) {
    return fail((err as Error).message);
  }
}

// --- runner -----------------------------------------------------------------

type AdapterMakers = Record<string, () => ChainAdapter>;

const ADAPTERS: AdapterMakers = {
  event: () => new EventCinemasAdapter(),
  hoyts: () => new HoytsAdapter(),
  reading: () => new ReadingAdapter(),
  village: () => new VillageAdapter(),
};

/** The chains to ask. Throws on anything unclear, so a typo never passes with nothing checked. */
export function chosenChains(args: string[], known: string[]): string[] {
  const flag = "--chains=";
  const usage = `Use ${flag}<names> with one or more of: ${known.join(", ")}`;
  const stray = args.find((a) => !a.startsWith(flag));
  if (stray !== undefined) throw new Error(`unknown argument "${stray}". ${usage}`);
  if (args.length > 1) throw new Error(`${flag} was given more than once. ${usage}`);
  if (args.length === 0) return known;

  const names = args[0]!.slice(flag.length).split(",");
  names.forEach((name, i) => {
    if (name === "") throw new Error(`empty chain name in "${args[0]}". ${usage}`);
    if (!known.includes(name)) throw new Error(`unknown chain "${name}". ${usage}`);
    if (names.indexOf(name) !== i) throw new Error(`chain "${name}" is listed twice. ${usage}`);
  });
  return names;
}

/** npm keeps `npm run smoke --chains=event` for itself, and the script would then ask all four. */
function refuseSwallowedOption(env: NodeJS.ProcessEnv): void {
  const swallowed = env.npm_config_chains;
  if (swallowed === undefined) return;
  const names = swallowed === "" || swallowed === "true" ? "<names>" : swallowed;
  throw new Error(`npm took --chains for itself. Put -- before it: npm run smoke -- --chains=${names}`);
}

/** Returns the exit code. */
export async function runSmoke(
  args: string[],
  adapters: AdapterMakers = ADAPTERS,
  log: (line: string) => void = console.log,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let names: string[];
  try {
    refuseSwallowedOption(env);
    names = chosenChains(args, Object.keys(adapters));
  } catch (err) {
    log(`smoke not started: ${(err as Error).message}`);
    return 1;
  }

  const now = new Date();
  log(`auscinema live smoke - ${now.toISOString()} (dates ${localDate(0)} .. ${localDate(DATE_HORIZON_DAYS)})\n`);

  // Run the chains in parallel but independently; one failure can't abort the others.
  const results = await Promise.all(names.map((name) => smokeChain(name, adapters[name]!())));

  for (const r of results) log(r.line);

  const passed = results.filter((r) => r.ok).length;
  log(`\n${passed}/${results.length} passed`);
  return passed < results.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runSmoke(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`smoke crashed: ${(err as Error).stack ?? err}`);
      process.exitCode = 1;
    });
}
