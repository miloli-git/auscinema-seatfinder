import { describe, expect, it, vi } from "vitest";
import type { Chain } from "../types";
import type { AvailabilityQuery, OptionsQuery } from "./api";
import { composeHeaderSummary } from "./availabilityPresent";
import { buildFilm, cinemaStanding, fetchFilm, onlyCinema, type FetchFilmDeps, type FilmQuery } from "./film";
import type { AvailabilityDate, AvailabilityResponse, Option, OptionsResponse } from "./types";

// The clock is always passed in, so these dates never age.
const TODAY = "2026-12-24";
const TOMORROW = "2026-12-25";
const SIX_PM = { date: TODAY, time: "18:00" };

const ENTRIES: FilmQuery["entries"] = [
  { chain: "event", movieKey: "event:1" },
  { chain: "hoyts", movieKey: "hoyts:1" },
  { chain: "reading", movieKey: "reading:1" },
];
const QUERY: FilmQuery = { entries: ENTRIES, party: 2, minScore: 74 };

function option(chain: Chain, date: string, time: string, over: Partial<Option> = {}): Option {
  return {
    chain,
    cinemaId: "1",
    cinemaName: `${chain} cinema`,
    sessionId: `${chain}-${date}-${time}`,
    startsAt: `${date}T${time}:00.000Z`,
    date,
    format: "",
    isLargeFormat: false,
    formatRank: 0,
    bestBlockScore: 90,
    bestBlockSize: 2,
    fitTier: "together",
    togetherCount: 2,
    geometryConfidence: "exact",
    freshness: { asOf: `${TODAY}T06:00:00.000Z`, state: "fresh" },
    bookingUrl: "https://book.test/",
    ...over,
  };
}
const NO_BLOCK: Partial<Option> = { fitTier: "split", togetherCount: 1, bestBlockScore: null, bestBlockSize: null };
const STALE: Partial<Option> = { freshness: { asOf: "2026-12-22T06:00:00.000Z", state: "stale" } };

function day(date: string, over: Partial<AvailabilityDate> = {}): AvailabilityDate {
  return { date, state: "good-block", leadDays: 0, bestBlockScore: 90, soldHeldPct: 40, asOf: `${TODAY}T06:00:00.000Z`, ...over };
}

/** A backend holding `sessions` by chain. An Error in place of the list makes that chain fail. */
function backend(
  sessions: Partial<Record<Chain, Option[] | Error | ((party: number) => Option[])>>,
  dates: Partial<Record<Chain, AvailabilityDate[] | Error>> = {},
  coverage = "cached",
) {
  const fetchOptions = vi.fn(async (q: OptionsQuery): Promise<OptionsResponse> => {
    const chain = q.movieKey.split(":")[0] as Chain;
    const found = sessions[chain] ?? [];
    if (found instanceof Error) throw found;
    const options = typeof found === "function" ? found(q.party!) : found;
    return {
      movieKey: q.movieKey,
      movieTitle: "Film",
      party: q.party!,
      minScore: q.minScore!,
      count: options.length,
      options,
      freshness: { oldestFetchedAt: "", newestFetchedAt: "", lastSuccessfulIngestAt: "", coverage: { [chain]: coverage } },
    };
  });
  const fetchAvailability = vi.fn(async (q: AvailabilityQuery): Promise<AvailabilityResponse> => {
    const found = dates[q.movieKey.split(":")[0] as Chain] ?? [];
    if (found instanceof Error) throw found;
    return {
      movieKey: q.movieKey,
      cinemaId: null,
      party: q.party!,
      minScore: q.minScore!,
      horizonDate: "2027-01-28",
      maxCachedDate: null,
      earliest: null,
      earliestLeadDays: null,
      earliestStale: null,
      dates: found,
    };
  });
  return { fetchOptions, fetchAvailability };
}

const load = async (deps: FetchFilmDeps, query = QUERY, now = SIX_PM) => buildFilm(await fetchFilm(query, deps), now);
const stateOn = (film: Awaited<ReturnType<typeof load>>, date: string) =>
  film.availability.dates.find((d) => d.date === date)?.state;

describe("one film across chains", () => {
  it("merges every chain, keeping each option's chain, best fit first", async () => {
    const film = await load(
      backend({
        event: [option("event", TOMORROW, "20:00"), option("event", TOMORROW, "21:00", NO_BLOCK)],
        hoyts: [option("hoyts", TOMORROW, "19:00")],
        reading: [option("reading", TOMORROW, "18:00", { ...NO_BLOCK, fitTier: "nearby" })],
      }),
    );
    expect(film.options.map((o) => o.chain)).toEqual(["hoyts", "event", "reading", "event"]);
    expect(film.chains.map((c) => [c.chain, c.status])).toEqual([
      ["event", "ready"],
      ["hoyts", "ready"],
      ["reading", "ready"],
    ]);
    expect(film.failedChains).toEqual([]);
  });

  it("keeps two chains when the third returns a 500, and names it", async () => {
    const film = await load(
      backend({
        event: [option("event", TOMORROW, "20:00")],
        hoyts: new Error("500: internal error"),
        reading: [option("reading", TOMORROW, "18:00")],
      }),
    );
    expect(film.options.map((o) => o.chain)).toEqual(["reading", "event"]);
    expect(film.failedChains).toEqual(["hoyts"]);
    expect(film.chains[1]).toMatchObject({ chain: "hoyts", status: "failed", error: "500: internal error" });
  });

  it("tells an empty chain from one that is not covered", async () => {
    const query = { ...QUERY, entries: ENTRIES.slice(0, 1) };
    expect((await load(backend({}), query)).chains[0]?.status).toBe("empty");
    expect((await load(backend({}, {}, "not_cached"), query)).chains[0]?.status).toBe("not-covered");
  });

  it("leaves a day with no sessions out while a chain is missing", async () => {
    const sessions = { event: [option("event", "2026-12-26", "20:00")] };
    const whole = await load(backend(sessions));
    expect(whole.availability.dates.map((d) => d.state)).toEqual(["not-cached", "not-cached", "good-block"]);
    const partial = await load(backend({ ...sessions, hoyts: new Error("500") }));
    expect(partial.availability.dates.map((d) => d.date)).toEqual(["2026-12-26"]);
  });

  it("does not say a day has all started while a chain is missing", async () => {
    const event = [option("event", TODAY, "17:00"), option("event", TOMORROW, "19:00")];
    const film = await load(backend({ event, hoyts: new Error("500") }));
    expect(film.availability.dates.map((d) => [d.date, d.missingChains])).toEqual([[TOMORROW, ["hoyts"]]]);
  });

  it("still shows a chain whose /availability failed", async () => {
    const film = await load(backend({ event: [option("event", TOMORROW, "20:00")] }, { event: new Error("500") }));
    expect(film.options).toHaveLength(1);
    expect(film.failedChains).toEqual([]);
    expect(stateOn(film, TOMORROW)).toBe("good-block");
  });
});

describe("sessions that have started (#134)", () => {
  it("at 6 PM drops the 5 PM session and keeps the 7 PM one", async () => {
    const film = await load(
      backend({ event: [option("event", TODAY, "17:00", { bestBlockScore: 99 }), option("event", TODAY, "19:00")] }),
    );
    expect(film.options.map((o) => o.startsAt.slice(11, 16))).toEqual(["19:00"]);
    expect(film.availability.earliest).toMatchObject({ date: TODAY, bestBlockScore: 90 });
  });

  it("drops a session as it starts, from the same responses", async () => {
    const data = await fetchFilm(QUERY, backend({ event: [option("event", TODAY, "19:00")] }));
    expect(buildFilm(data, { date: TODAY, time: "19:00" }).options).toHaveLength(1);
    expect(buildFilm(data, { date: TODAY, time: "19:01" }).options).toHaveLength(0);
  });

  it("says a day has started, whatever /availability says, and makes no claim about seats", async () => {
    const film = await load(backend({ event: [option("event", TODAY, "17:00")] }, { event: [day(TODAY)] }));
    expect(film.availability.dates).toMatchObject([{ date: TODAY, state: "all-started", bestBlockScore: null, soldHeldPct: null }]);
    expect(film.chains[0]?.status).toBe("all-started");
    expect(composeHeaderSummary(film.availability)).toBe("All sessions we know of have already started");
  });

  it("tells that apart from sessions to come with no good seats", async () => {
    const film = await load(
      backend({ event: [option("event", TODAY, "17:00"), option("event", TODAY, "19:00", NO_BLOCK)] }, { event: [day(TODAY)] }),
    );
    expect(stateOn(film, TODAY)).toBe("no-qualifying-block");
    expect(composeHeaderSummary(film.availability)).toBe("No good 2-seat block found in the next 1 day");
  });

  it("moves the earliest day on once today has started", async () => {
    const film = await load(backend({ event: [option("event", TODAY, "17:00"), option("event", TOMORROW, "19:00")] }));
    expect(film.availability.earliest?.date).toBe(TOMORROW);
    expect(film.availability.earliestLeadDays).toBe(1);
  });

  it("does not call a session with no start time started", async () => {
    const film = await load(backend({ event: [option("event", TODAY, "17:00", { startsAt: "" })] }));
    expect(film.options).toHaveLength(1);
  });
});

describe("the day summary", () => {
  it("never says there are no good seats when some of the data is old", async () => {
    const film = await load(
      backend({ event: [option("event", TOMORROW, "19:00", NO_BLOCK)], hoyts: [option("hoyts", TOMORROW, "19:00", { ...NO_BLOCK, ...STALE })] }),
    );
    expect(stateOn(film, TOMORROW)).toBe("stale");
    expect(film.availability.earliestStale).toBeNull();
  });

  it("offers old good seats as old, not as good", async () => {
    const film = await load(backend({ event: [option("event", TOMORROW, "19:00", STALE)] }));
    expect(film.availability.earliest).toBeNull();
    expect(film.availability.dates[1]).toMatchObject({ state: "stale", bestBlockScore: null });
    expect(film.availability.earliestStale).toMatchObject({ date: TOMORROW, bestBlockScore: 90 });
  });

  it("gives a sold figure for one chain, and none when two chains share the day", async () => {
    const event = [option("event", TOMORROW, "19:00", NO_BLOCK)];
    const hoyts = [option("hoyts", TOMORROW, "19:00", NO_BLOCK)];
    const sold = [day(TOMORROW, { state: "sold-held-now", soldHeldPct: 95 })];
    const one = await load(backend({ event }, { event: sold }));
    expect(one.availability.dates[1]).toMatchObject({ state: "sold-held-now", soldHeldPct: 95 });
    const both = await load(backend({ event, hoyts }, { event: sold, hoyts: sold }));
    expect(both.availability.dates[1]).toMatchObject({ state: "sold-held-now", soldHeldPct: null });
    const mixed = await load(backend({ event, hoyts }, { event: sold, hoyts: [day(TOMORROW, { state: "no-qualifying-block" })] }));
    expect(stateOn(mixed, TOMORROW)).toBe("no-qualifying-block");
  });
});

describe("one cinema", () => {
  const BIG = { chain: "event" as const, cinemaId: "96" };
  const big: Partial<Option> = { cinemaId: "96", cinemaName: "IMAX Sydney", sessionId: "big" };
  const at = async (deps: FetchFilmDeps, cinema = BIG) => buildFilm(onlyCinema(await fetchFilm(QUERY, deps), cinema), SIX_PM);

  it("answers for that cinema alone, up to its own last day", async () => {
    const film = await at(
      backend({
        event: [
          option("event", TODAY, "20:00"),
          option("event", TOMORROW, "20:00", { ...big, ...NO_BLOCK }),
          option("event", "2026-12-26", "20:00", big),
          option("event", "2026-12-28", "20:00"),
        ],
        // The same id at another chain is another cinema.
        hoyts: [option("hoyts", TOMORROW, "19:00", { cinemaId: "96" })],
      }),
    );
    expect(film.options.map((o) => o.date)).toEqual(["2026-12-26", TOMORROW]);
    expect(film.availability.dates.map((d) => d.state)).toEqual(["not-cached", "no-qualifying-block", "good-block"]);
    expect(film.availability).toMatchObject({ maxCachedDate: "2026-12-26", earliest: { date: "2026-12-26" } });
    expect(film.cinemas).toEqual([{ ...BIG, name: "IMAX Sydney" }]);
  });

  it("gives a sold figure only on days the chain shows the film nowhere else", async () => {
    const sold = { state: "sold-held-now" as const, soldHeldPct: 95 };
    const film = await at(
      backend(
        {
          event: [
            option("event", TOMORROW, "18:00", NO_BLOCK),
            option("event", TOMORROW, "20:00", { ...big, ...NO_BLOCK }),
            option("event", "2026-12-26", "20:00", { ...big, ...NO_BLOCK }),
          ],
        },
        { event: [day(TOMORROW, sold), day("2026-12-26", sold)] },
      ),
    );
    expect(film.availability.dates.slice(1)).toMatchObject([
      { state: "no-qualifying-block", soldHeldPct: null },
      { state: "sold-held-now", soldHeldPct: 95 },
    ]);
  });

  it("is not affected by another chain's failure, and is not called gone when its own chain failed", async () => {
    const hoytsDown = backend({ event: [option("event", TOMORROW, "20:00", big)], hoyts: new Error("500") });
    expect((await at(hoytsDown)).failedChains).toEqual([]);
    expect(cinemaStanding(await load(hoytsDown), BIG)).toBe("listed");
    expect(cinemaStanding(await load(hoytsDown), { chain: "event", cinemaId: "1" })).toBe("gone");
    expect(cinemaStanding(await load(hoytsDown), { chain: "hoyts", cinemaId: "1" })).toBe("unknown");
  });

  it("stays listed once its sessions have started", async () => {
    const film = await load(backend({ event: [option("event", TODAY, "17:00", { ...big, cinemaName: "" })] }));
    expect(film.cinemas).toEqual([{ ...BIG, name: "Event Cinemas" }]);
  });
});

describe("headcounts by day and request volume", () => {
  const dayCounts = new Map([
    [TODAY, 2],
    [TOMORROW, 6],
  ]);
  const bothDays = (party: number) => [
    option("event", TODAY, "20:00", { togetherCount: party }),
    option("event", TOMORROW, "20:00", party > 2 ? NO_BLOCK : { togetherCount: party }),
    option("event", "2026-12-26", "20:00", { togetherCount: party }),
  ];

  it("judges each day by its own headcount, and a day without one by the default", async () => {
    const film = await load(backend({ event: bothDays }), { ...QUERY, dayCounts });
    expect(film.options.map((o) => [o.date, o.effectiveParty])).toEqual([
      [TODAY, 2],
      [TOMORROW, 6],
      ["2026-12-26", 2],
    ]);
    expect(stateOn(film, TOMORROW)).toBe("no-qualifying-block");
    expect(film.availability).toMatchObject({ variesByDay: true, earliestParty: 2 });
  });

  it("names a chain that failed for one headcount and keeps its other days", async () => {
    const film = await load(
      backend({
        event: (party) => {
          if (party === 6) throw new Error("429: rate limit exceeded");
          return bothDays(party);
        },
      }),
      { ...QUERY, dayCounts },
    );
    expect(film.options.map((o) => o.date)).toEqual([TODAY, "2026-12-26"]);
    expect(film.chains[0]).toMatchObject({ status: "ready", failedParties: [6], error: "429: rate limit exceeded" });
    expect(film.failedChains).toEqual(["event"]);
    expect(stateOn(film, TOMORROW)).toBeUndefined();
  });

  it("asks for the default headcount only when a day has no count of its own", async () => {
    const query = { ...QUERY, entries: ENTRIES.slice(0, 1) };
    const all = backend({ event: bothDays });
    const everyDay = new Map([TODAY, TOMORROW, "2026-12-26"].map((d) => [d, 5]));
    const film = await load(all, { ...query, dayCounts: everyDay });
    expect(all.fetchOptions.mock.calls.map(([q]) => q.party)).toEqual([5]);
    expect(film.availability).toMatchObject({ variesByDay: false, party: 5 });

    const some = backend({ event: bothDays });
    const mixed = await load(some, { ...query, dayCounts: new Map([[TODAY, 5]]) });
    expect(some.fetchOptions.mock.calls.map(([q]) => q.party)).toEqual([5, 2]);
    expect(mixed.options.map((o) => o.effectiveParty)).toEqual([5, 2, 2]);
  });

  it("names the count every day uses when none has good seats", async () => {
    const deps = backend({ event: [option("event", TODAY, "20:00", NO_BLOCK)] });
    const film = await load(deps, { ...QUERY, dayCounts: new Map([[TODAY, 5]]) });
    expect(composeHeaderSummary(film.availability)).toBe("No good 5-seat block found in the next 1 day");
  });

  it("sends chains x (distinct headcounts + 1) requests, four at a time", async () => {
    let running = 0;
    let most = 0;
    const slow = <A, R>(fn: (a: A) => Promise<R>) => async (a: A): Promise<R> => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return fn(a);
    };
    const { fetchOptions, fetchAvailability } = backend({});
    await fetchFilm({ ...QUERY, dayCounts }, { fetchOptions: slow(fetchOptions), fetchAvailability: slow(fetchAvailability) });
    expect(fetchOptions).toHaveBeenCalledTimes(6);
    expect(fetchAvailability).toHaveBeenCalledTimes(3);
    expect(fetchAvailability.mock.calls.every(([q]) => q.party === 6)).toBe(true);
    expect(most).toBe(4);
  });

  it("sends nothing more once aborted", async () => {
    const abort = new AbortController();
    const deps = backend({});
    const done = fetchFilm(QUERY, { ...deps, maxParallel: 1, signal: abort.signal });
    abort.abort();
    await done;
    expect(deps.fetchOptions).toHaveBeenCalledTimes(1);
    expect(deps.fetchAvailability).not.toHaveBeenCalled();
  });
});
