import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSeatMap } from "../api";
import type { Chain } from "../types";
import { fetchAvailability, fetchFilmCatalog, fetchOptions } from "./api";
import { MovieFirstView } from "./MovieFirstView";
import type { CatalogTitle, Option, OptionsResponse } from "./types";

vi.mock("./api", () => ({ fetchFilmCatalog: vi.fn(), fetchOptions: vi.fn(), fetchAvailability: vi.fn() }));
vi.mock("../api", async (importActual) => ({
  ...(await importActual<typeof import("../api")>()),
  fetchSeatMap: vi.fn(),
}));

const mockOptions = vi.mocked(fetchOptions);
const SETTLE = { timeout: 2000 };

const TITLES: CatalogTitle[] = [
  { movieKey: "event:1", chain: "event", title: "The Fixture", sessionCount: 3, posterUrl: null },
  { movieKey: "hoyts:1", chain: "hoyts", title: "The Fixture", sessionCount: 2, posterUrl: null },
];
const THU = "2026-12-24";
const FRI = "2026-12-25";
const SAT = "2026-12-26";

function option(chain: Chain, cinema: string, date: string, time: string, over: Partial<Option> = {}): Option {
  return {
    chain,
    cinemaId: cinema,
    cinemaName: cinema,
    sessionId: `${cinema}-${date}-${time}`,
    startsAt: `${date}T${time}:00.000Z`,
    date,
    format: "",
    isLargeFormat: false,
    formatRank: 0,
    bestBlockScore: 90,
    bestBlockSize: 1,
    fitTier: "together",
    togetherCount: 1,
    geometryConfidence: chain === "hoyts" ? "approximate" : "exact",
    freshness: { asOf: "2026-12-24T06:00:00.000Z", state: "fresh" },
    bookingUrl: `https://book.test/${cinema}-${time}`,
    ...over,
  };
}
const NO_SEATS: Partial<Option> = { fitTier: "split", togetherCount: 0, bestBlockScore: null, bestBlockSize: null };

type Sessions = Option[] | Error | ((party: number) => Option[]);

function serve(sessions: Partial<Record<Chain, Sessions>>): void {
  mockOptions.mockImplementation(async (q): Promise<OptionsResponse> => {
    const chain = q.movieKey.split(":")[0] as Chain;
    const found = sessions[chain] ?? [];
    if (found instanceof Error) throw found;
    const options = typeof found === "function" ? found(q.party!) : found;
    return {
      movieKey: q.movieKey,
      movieTitle: "The Fixture",
      party: q.party!,
      minScore: q.minScore!,
      count: options.length,
      options,
      freshness: { oldestFetchedAt: "", newestFetchedAt: "", lastSuccessfulIngestAt: "", coverage: { [chain]: "cached" } },
    };
  });
}

async function openFilm(): Promise<void> {
  render(<MovieFirstView onSearchLive={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: /The Fixture/ }));
  await waitFor(() => expect(screen.queryByText("Finding sessions…")).toBeNull());
}
const cinemas = (): (string | null)[] => screen.queryAllByRole("heading", { level: 3 }).map((h) => h.textContent);
const day = (name: RegExp): HTMLElement => within(screen.getByRole("group", { name: "Day" })).getByRole("button", { name });
const shownSessions = (): string[] =>
  [...document.querySelectorAll<HTMLElement>("[data-session]")].map((b) => b.dataset.session!);

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T07:00:00Z") }); // 6 PM Thursday in Sydney
  mockOptions.mockReset();
  vi.mocked(fetchFilmCatalog).mockResolvedValue({ titles: TITLES, cinemas: [], rare: [] });
  vi.mocked(fetchAvailability).mockRejectedValue(new Error("not needed"));
  vi.mocked(fetchSeatMap).mockResolvedValue({
    chain: "event",
    sessionId: "s",
    areas: [],
    seats: [],
    geometryConfidence: "exact",
    scored: [],
  });
});
afterEach(() => vi.useRealTimers());

describe("one film, one day, one row per cinema", () => {
  it("shows both chains' cinemas, and every session still to come that day", async () => {
    const event = [
      option("event", "George", THU, "17:00", { bestBlockScore: 99 }),
      option("event", "George", THU, "19:00", { bestBlockScore: 80 }),
      option("event", "George", THU, "21:00", { bestBlockScore: 95 }),
      option("event", "George", THU, "22:00", NO_SEATS),
      option("event", "George", FRI, "10:00"),
    ];
    serve({ event, hoyts: [option("hoyts", "Broadway", THU, "20:00", { bestBlockScore: 97 })] });
    await openFilm();
    expect(cinemas()).toEqual(["Broadway", "George"]);
    // The 5 PM session scores highest and has started.
    expect(shownSessions()).toEqual([
      `Broadway-${THU}-20:00`,
      `George-${THU}-21:00`,
      `George-${THU}-19:00`,
      `George-${THU}-22:00`,
    ]);
    expect(screen.getByText("Seat positions approximate")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "10:00 PM, No good seat" })).toBeInTheDocument();
  });

  it("says who a score is for when the party does not all sit together", async () => {
    const part: Partial<Option> = { fitTier: "nearby", togetherCount: 2, bestBlockScore: 92 };
    serve({
      event: (party) =>
        party < 3
          ? [option("event", "George", THU, "19:00", { togetherCount: party })]
          : [
              option("event", "George", THU, "19:00", part),
              option("event", "George", THU, "20:00", part),
              option("event", "George", THU, "21:00", { togetherCount: party, bestBlockScore: 80 }),
            ],
    });
    await openFilm();
    const up = screen.getByRole("button", { name: "Increase Party headcount" });
    fireEvent.click(up);
    fireEvent.click(up);
    expect(await screen.findByText("All 3 together", undefined, SETTLE)).toBeInTheDocument();
    expect(shownSessions()[0]).toBe(`George-${THU}-21:00`);
    expect(screen.getAllByText("92 for 2 of 3")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "7:00 PM, score 92, 2 together, not all 3" })).toBeInTheDocument();
  });

  it("follows the chosen sort", async () => {
    serve({
      event: [option("event", "George", THU, "19:00", { bestBlockScore: 80 })],
      hoyts: [option("hoyts", "Broadway", THU, "21:00", { bestBlockScore: 97 })],
    });
    await openFilm();
    expect(cinemas()).toEqual(["Broadway", "George"]);
    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), { target: { value: "soonest" } });
    expect(cinemas()).toEqual(["George", "Broadway"]);
  });

  it("opens on the first day with a good seat, and says it is not today", async () => {
    serve({ event: [option("event", "George", THU, "19:00", NO_SEATS), option("event", "George", FRI, "19:00")] });
    await openFilm();
    expect(day(/^Fri 25 Dec/)).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Earliest 1 good seat: Fri 25 Dec (1 day out). Showing Fri 25 Dec, not today.",
    );
    fireEvent.click(day(/^Thu 24 Dec/));
    expect(screen.getByRole("status")).not.toHaveTextContent("Showing");
  });

  it("lists the cinemas of a day with nothing above the minimum score, and says so", async () => {
    serve({ event: [option("event", "George", THU, "19:00", NO_SEATS)], hoyts: [option("hoyts", "Broadway", THU, "20:00", NO_SEATS)] });
    await openFilm();
    expect(cinemas()).toEqual(["George", "Broadway"]);
    expect(screen.getByText(/^No session has a seat scoring 74 or more\. Every session is still listed\./)).toBeInTheDocument();
  });

  it("says a day has started, not that it has no seats", async () => {
    serve({ event: [option("event", "George", THU, "17:00"), option("event", "George", FRI, "19:00")] });
    await openFilm();
    fireEvent.click(day(/^Thu 24 Dec/));
    expect(screen.getByText("Every session we know of on Thu 24 Dec has started.")).toBeInTheDocument();
    expect(cinemas()).toEqual([]);
  });

  it("names a chain that failed beside what it says about seats", async () => {
    serve({ event: [option("event", "George", THU, "19:00", NO_SEATS)], hoyts: new Error("500") });
    await openFilm();
    expect(screen.getByRole("status")).toHaveTextContent(/No good 1-seat block found.*Hoyts could not be loaded\./);
    expect(screen.getByText(/Hoyts could not be loaded, so Thu 24 Dec may have more sessions/)).toBeInTheDocument();
    expect(day(/Hoyts could not be loaded/)).toBeInTheDocument();
  });

  it("is an error, with no claim about seats, when every chain failed", async () => {
    serve({ event: new Error("500"), hoyts: new Error("500") });
    await openFilm();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load Event Cinemas, Hoyts.");
    expect(screen.queryByRole("group", { name: "Day" })).toBeNull();
  });

  it("never shows a movie id for a film with no title", async () => {
    vi.mocked(fetchFilmCatalog).mockResolvedValue({
      titles: [{ movieKey: "hoyts:HO1", chain: "hoyts", title: "", sessionCount: 1, posterUrl: null }],
      cinemas: [],
      rare: [],
    });
    serve({});
    render(<MovieFirstView onSearchLive={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /Untitled \(Hoyts\)/ }));
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Untitled (Hoyts)");
    expect(await screen.findByText(/No sessions still to come/)).toBeInTheDocument();
  });
});

describe("controls", () => {
  it("keeps the minimum score behind More", async () => {
    serve({ event: [option("event", "George", THU, "19:00")] });
    await openFilm();
    expect(screen.queryByRole("slider")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.change(screen.getByRole("slider", { name: "Min score" }), { target: { value: "90" } });
    await waitFor(() => expect(mockOptions).toHaveBeenLastCalledWith(expect.objectContaining({ minScore: 90 })), SETTLE);
  });

  it("sends one round of requests for a burst of party changes", async () => {
    serve({ event: [option("event", "George", THU, "19:00")] });
    await openFilm();
    const up = screen.getByRole("button", { name: "Increase Party headcount" });
    for (let i = 0; i < 3; i++) fireEvent.click(up);
    await waitFor(() => expect(mockOptions).toHaveBeenLastCalledWith(expect.objectContaining({ party: 4 })), SETTLE);
    expect(mockOptions.mock.calls.map(([q]) => q.party)).toEqual([1, 1, 4, 4]);
  });

  it("ranks each day by its own count in Plan group", async () => {
    // Saturday's early session seats two together but not six; the late one seats six.
    serve({
      event: (party) => [
        option("event", "George", FRI, "19:00", { togetherCount: party }),
        option("event", "George", SAT, "18:00", party > 2 ? NO_SEATS : { bestBlockScore: 99, togetherCount: party }),
        option("event", "George", SAT, "21:00", { bestBlockScore: 80, togetherCount: party }),
      ],
    });
    await openFilm();
    fireEvent.click(screen.getByRole("button", { name: "Plan group" }));
    fireEvent.click(day(/^Sat 26 Dec/));
    await waitFor(() => expect(shownSessions()[0]).toBe(`George-${SAT}-18:00`), SETTLE);

    const up = screen.getByRole("button", { name: "Increase Sat 26 Dec headcount" });
    for (let i = 0; i < 4; i++) fireEvent.click(up);
    await waitFor(() => expect(shownSessions()[0]).toBe(`George-${SAT}-21:00`), SETTLE);
    expect(screen.getByText("All 6 together")).toBeInTheDocument();
    expect(day(/^Sat 26 Dec.*for 6 people/)).toBeInTheDocument();

    fireEvent.click(day(/^Fri 25 Dec.*for 2 people/));
    expect(screen.getByText("All 2 together")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Fri 25 Dec headcount" })).toHaveTextContent("2");
  });
});

describe("when the film list is not there", () => {
  it("keeps the live search reachable while the list loads and after it fails", async () => {
    let fail = (_: Error): void => {};
    vi.mocked(fetchFilmCatalog).mockReturnValue(new Promise((_, reject) => (fail = reject)));
    const onSearchLive = vi.fn();
    render(<MovieFirstView onSearchLive={onSearchLive} />);
    expect(screen.getByText("Loading titles…")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Search another cinema" }));
    expect(onSearchLive).toHaveBeenCalledTimes(1);

    fail(new Error("503: database not configured"));
    expect(await screen.findByRole("alert")).toHaveTextContent("503: database not configured");
    fireEvent.click(screen.getByRole("button", { name: "Search another cinema" }));
    expect(onSearchLive).toHaveBeenCalledTimes(2);
  });
});

describe("the seat map", () => {
  it("opens the chosen session, and Close goes back to its button", async () => {
    serve({ event: [option("event", "George", THU, "19:00"), option("event", "George", THU, "21:00", { bestBlockScore: 80 })] });
    await openFilm();
    const chip = screen.getByRole("button", { name: "9:00 PM, score 80" });
    fireEvent.click(chip);
    const panel = await screen.findByRole("region", { name: "Seat map" });
    expect(within(panel).getByRole("heading")).toHaveTextContent(/George · Thu 24 Dec · 9:00 PM/);
    for (const link of within(panel).getAllByRole("link", { name: /Book on Event Cinemas/ })) {
      expect(link).toHaveAttribute("href", "https://book.test/George-21:00");
    }
    expect(chip).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(panel).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("region", { name: "Seat map" })).toBeNull();
    expect(chip).toHaveFocus();
  });
});
