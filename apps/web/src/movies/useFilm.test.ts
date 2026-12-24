import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchAvailability, fetchOptions } from "./api";
import type { FilmQuery } from "./film";
import type { Option } from "./types";
import { useFilm } from "./useFilm";

vi.mock("./api", () => ({ fetchOptions: vi.fn(), fetchAvailability: vi.fn() }));
const options = vi.mocked(fetchOptions);

const query = (over: Partial<FilmQuery> = {}): FilmQuery => ({
  entries: [{ chain: "event", movieKey: "event:1" }],
  party: 2,
  minScore: 74,
  ...over,
});
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-24T07:00:00Z")); // 6 PM in Sydney
  vi.mocked(fetchAvailability).mockRejectedValue(new Error("not needed"));
  options.mockReset();
  options.mockImplementation(async (q) => ({
    movieKey: q.movieKey,
    movieTitle: "Film",
    party: q.party!,
    minScore: q.minScore!,
    count: 1,
    options: [
      {
        chain: "event",
        cinemaId: "1",
        cinemaName: "George Street",
        sessionId: q.movieKey,
        startsAt: "2026-12-24T18:05:00.000Z",
        date: "2026-12-24",
        fitTier: "together",
        togetherCount: q.party!,
        bestBlockScore: 90,
        freshness: { asOf: "2026-12-24T06:00:00.000Z", state: "fresh" },
      } as Option,
    ],
    freshness: { oldestFetchedAt: "", newestFetchedAt: "", lastSuccessfulIngestAt: "", coverage: { event: "cached" } },
  }));
});
afterEach(() => vi.useRealTimers());

describe("useFilm", () => {
  it("loads a film at once with its own settings, and only once", async () => {
    const { result, rerender } = renderHook(({ q }) => useFilm(q), { initialProps: { q: null as FilmQuery | null } });
    expect(result.current.status).toBe("idle");
    rerender({ q: query() });
    expect(result.current.status).toBe("loading");
    await wait(0);
    expect(result.current.status).toBe("ready");
    await wait(1000);
    expect(options.mock.calls.map(([q]) => [q.party, q.minScore])).toEqual([[2, 74]]);
  });

  it("sends one request for a burst of changes, even right after opening", async () => {
    const { rerender } = renderHook(({ q }) => useFilm(q), { initialProps: { q: null as FilmQuery | null } });
    rerender({ q: query() });
    for (const minScore of [75, 76, 77, 78]) {
      await wait(50);
      rerender({ q: query({ minScore }) });
    }
    await wait(1000);
    expect(options.mock.calls.map(([q]) => q.minScore)).toEqual([74, 78]);
  });

  it("never shows one film's sessions under another", async () => {
    const { result, rerender } = renderHook(({ q }) => useFilm(q), { initialProps: { q: query() } });
    await wait(0);
    rerender({ q: query({ entries: [{ chain: "event", movieKey: "event:2" }] }) });
    expect(result.current.status).toBe("loading");
    await wait(0);
    expect(result.current).toMatchObject({ status: "ready", film: { options: [{ sessionId: "event:2" }] } });
  });

  it("drops a session that starts while the page is open, without a request", async () => {
    const { result } = renderHook(() => useFilm(query()));
    await wait(0);
    expect(result.current).toMatchObject({ film: { options: [{}] } });
    await wait(6 * 60_000);
    expect(result.current).toMatchObject({ film: { options: [], availability: { dates: [{ state: "all-started" }] } } });
    expect(options).toHaveBeenCalledTimes(1);
  });

  it("changes cinema without a request", async () => {
    const only = (cinemaId: string) => ({ chain: "event" as const, cinemaId });
    const { result, rerender } = renderHook(({ cinema }) => useFilm(query(), cinema), {
      initialProps: { cinema: only("1") as ReturnType<typeof only> | null },
    });
    await wait(0);
    rerender({ cinema: null });
    rerender({ cinema: only("2") });
    await wait(1000);
    // Not listed, so all cinemas: the screen says so and drops it.
    expect(result.current).toMatchObject({ status: "ready", film: { cinemas: [{ cinemaId: "1", name: "George Street" }] } });
    expect(options).toHaveBeenCalledTimes(1);
  });

  it("is an error only when every chain failed", async () => {
    options.mockRejectedValue(new Error("500: internal error"));
    const { result } = renderHook(() => useFilm(query()));
    await wait(0);
    expect(result.current).toEqual({ status: "error", error: "Couldn't load Event Cinemas" });
  });
});
