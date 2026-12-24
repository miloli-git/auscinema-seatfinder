import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ListHarness } from "./MovieList.harness";
import type { CatalogCinema, CatalogTitle, CinemaOption } from "./types";

const TITLES: CatalogTitle[] = [
  {
    movieKey: "event:555",
    chain: "event",
    title: "Dune: Part Two",
    sessionCount: 12,
    posterUrl: "https://cdn.eventcinemas.com.au/poster.jpg",
  },
  { movieKey: "village:555", chain: "village", title: "dune: part two", sessionCount: 4, posterUrl: null },
  { movieKey: "hoyts:900", chain: "hoyts", title: "The Odyssey", sessionCount: 6, posterUrl: null },
];

const CINEMAS: CatalogCinema[] = [
  { id: "BROADW", chain: "hoyts", name: "Broadway" },
  { id: "15", chain: "event", name: "George Street" },
  { id: "96", chain: "event", name: "IMAX Sydney" },
];

function renderList(titles: CatalogTitle[]) {
  const onSelect = vi.fn();
  render(<ListHarness titles={titles} onSelect={onSelect} />);
  return onSelect;
}

describe("MovieList", () => {
  it("shows a film on two chains as one button that names both, and picks the whole film", () => {
    const onSelect = renderList(TITLES);
    // No space without the layout in styles.css. film.spec.ts checks the name a browser gives.
    fireEvent.click(screen.getByRole("button", { name: "Dune: Part TwoEvent Cinemas, Village" }));
    expect(onSelect.mock.calls[0]![0].entries.map((e: CatalogTitle) => e.movieKey)).toEqual(["event:555", "village:555"]);
    expect(document.querySelectorAll(".movielist__grid button")).toHaveLength(2);
  });

  it("offers the cinemas it was given, the biggest screen first, and links to the live search", () => {
    const onSearchLive = vi.fn();
    const onCinemaChange = vi.fn();
    const list = (cinemas: CatalogCinema[]) => (
      <ListHarness titles={TITLES} cinemas={cinemas} onCinemaChange={onCinemaChange} onSearchLive={onSearchLive} />
    );
    const { rerender } = render(list(CINEMAS));
    const choice = screen.getByRole("group", { name: "Cinema" });
    expect(within(choice).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "All cinemas",
      "IMAX SydneyEvent Cinemas",
      "BroadwayHoyts",
      "George StreetEvent Cinemas",
    ]);
    expect(within(choice).getByRole("button", { pressed: true })).toHaveTextContent("All cinemas");
    fireEvent.click(within(choice).getByRole("button", { name: /IMAX Sydney/ }));
    expect(onCinemaChange).toHaveBeenCalledWith({ chain: "event", cinemaId: "96" });
    fireEvent.click(screen.getByRole("button", { name: "Search another cinema" }));
    expect(onSearchLive).toHaveBeenCalled();

    rerender(list([]));
    expect(screen.queryByRole("group", { name: "Cinema" })).toBeNull();
    expect(screen.getByRole("button", { name: "Search another cinema" })).toBeInTheDocument();
  });

  it("shows non-matching titles as their own separate row", () => {
    renderList(TITLES);
    expect(screen.getByText("The Odyssey")).toBeInTheDocument();
  });

  it("text search narrows the same list (one surface, not a separate browse toggle)", () => {
    renderList(TITLES);
    fireEvent.change(screen.getByLabelText("Search a film"), { target: { value: "odyssey" } });
    expect(screen.getByText("The Odyssey")).toBeInTheDocument();
    expect(screen.queryByText(/Dune: Part Two/i)).toBeNull();
  });

  it("shows an honest empty state when the catalog has no titles", () => {
    renderList([]);
    expect(screen.getByText(/no films loaded yet/i)).toBeInTheDocument();
  });

  // #84: a blank cached title used to fall back to the raw movieKey (e.g. "hoyts:HO00010001");
  // it must degrade to an honest, chain-scoped placeholder instead.
  it("never renders the raw movieKey for a blank-titled single entry", () => {
    const blank: CatalogTitle[] = [
      { movieKey: "hoyts:HO00010001", chain: "hoyts", title: "", sessionCount: 3, posterUrl: null },
    ];
    renderList(blank);
    expect(screen.getByText("Untitled (Hoyts)")).toBeInTheDocument();
    expect(screen.queryByText(/HO00010001/)).toBeNull();
  });

  // SOH poster-card design brief: image on top when the group has one, first entry's poster wins
  // for a multi-chain group.
  it("renders a poster <img> for a group whose first entry has a posterUrl", () => {
    renderList(TITLES);
    const srcs = Array.from(document.querySelectorAll("img")).map((img) => img.getAttribute("src"));
    expect(srcs).toContain(TITLES[0]!.posterUrl);
  });

  // No poster anywhere in the group -> colour-block placeholder fills the card, never a broken <img>.
  it("renders no <img> for a title with no cached poster (colour-block placeholder)", () => {
    renderList(TITLES);
    const odysseyRow = screen.getByRole("button", { name: /The Odyssey/ });
    expect(odysseyRow.querySelector("img")).toBeNull();
  });

  // Sort control (movielist-posters-sort): "Most sessions" (total sessionCount desc) is the
  // default; "A-Z" reorders by displayTitle. Both are pure sorts over the SAME visible list.
  it("defaults to 'Most sessions' order, and 'A-Z' reorders the list", () => {
    renderList(TITLES);
    const titleOf = (el: Element) => el.textContent ?? "";
    const rowsInOrder = () => Array.from(document.querySelectorAll(".postercard__title")).map(titleOf);

    // Dune group (12+4=16) outranks The Odyssey (6) by total sessionCount.
    expect(rowsInOrder()).toEqual(["Dune: Part Two", "The Odyssey"]);

    fireEvent.click(screen.getByRole("button", { name: "A–Z" }));
    expect(rowsInOrder()).toEqual(["Dune: Part Two", "The Odyssey"]); // D before T alphabetically too

    fireEvent.click(screen.getByRole("button", { name: "Most sessions" }));
    expect(rowsInOrder()).toEqual(["Dune: Part Two", "The Odyssey"]);
  });

  it("'A-Z' actually changes order when session-count order and alphabetical order disagree", () => {
    const titles: CatalogTitle[] = [
      { movieKey: "event:1", chain: "event", title: "Zeta", sessionCount: 20, posterUrl: null },
      { movieKey: "event:2", chain: "event", title: "Alpha", sessionCount: 1, posterUrl: null },
    ];
    renderList(titles);
    const titleOf = (el: Element) => el.textContent ?? "";
    const rowsInOrder = () => Array.from(document.querySelectorAll(".postercard__title")).map(titleOf);

    expect(rowsInOrder()).toEqual(["Zeta", "Alpha"]); // default: most sessions first
    fireEvent.click(screen.getByRole("button", { name: "A–Z" }));
    expect(rowsInOrder()).toEqual(["Alpha", "Zeta"]);
  });
});

describe("MovieList at one cinema", () => {
  const session = (movieKey: string, day: number, over: Partial<CinemaOption> = {}): CinemaOption => ({
    movieKey,
    chain: "event",
    cinemaId: "96",
    cinemaName: "IMAX Sydney",
    sessionId: `${movieKey}-${day}`,
    startsAt: `2099-01-0${day}T07:30:00.000Z`,
    date: `2099-01-0${day}`,
    format: "IMAX",
    isLargeFormat: true,
    formatRank: 2,
    bestBlockScore: 84,
    bestBlockSize: 2,
    fitTier: "together",
    togetherCount: 2,
    geometryConfidence: "exact",
    freshness: { asOf: new Date().toISOString(), state: "fresh" },
    bookingUrl: "",
    ...over,
  });
  const NONE = { fitTier: "nearby", togetherCount: 1, bestBlockScore: 99 } as const;
  const old = { asOf: new Date(Date.now() - 30 * 3_600_000).toISOString(), state: "stale" } as const;
  const films: CatalogTitle[] = ["Alpha", "Beta", "Gamma"].map((title) => ({
    movieKey: `event:${title}`,
    chain: "event",
    title,
    sessionCount: 1,
    posterUrl: null,
  }));
  const at = (options: CinemaOption[], over = {}) =>
    render(
      <ListHarness
        titles={films}
        cinemas={CINEMAS}
        cinema={{ chain: "event", cinemaId: "96" }}
        party={2}
        atCinema={{ status: "ready", options }}
        {...over}
      />,
    );
  const titles = () => screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);

  it("puts films with good seats first, and their next five good sessions soonest first", () => {
    const onSelectSession = vi.fn();
    at(
      [
        ...[1, 2, 3].map((d) => session("event:Alpha", d, NONE)),
        ...[7, 6, 5, 4, 3, 2].map((d) => session("event:Beta", d)),
        session("event:Beta", 1, NONE),
      ],
      { onSelectSession },
    );
    expect(titles()).toEqual(["Beta", "Alpha"]);
    const next = within(screen.getByRole("list", { name: "Next sessions with good seats" })).getAllByRole("button");
    expect(next.map((b) => b.getAttribute("aria-label")!.split(",")[0])).toEqual([
      "Fri 2 Jan",
      "Sat 3 Jan",
      "Sun 4 Jan",
      "Mon 5 Jan",
      "Tue 6 Jan",
    ]);
    expect(next[0]).toHaveAccessibleName("Fri 2 Jan, 7:30 AM, IMAX, score 84");
    expect(screen.getByText("Good seats in 6 of 7 sessions")).toBeInTheDocument();
    fireEvent.click(next[0]!);
    expect(onSelectSession.mock.calls[0]![1].sessionId).toBe("event:Beta-2");
  });

  it("says plainly when no good seats are left, and still opens the film", () => {
    const onSelect = vi.fn();
    at([session("event:Alpha", 1, NONE), session("event:Alpha", 4, NONE)], { onSelect });
    expect(screen.getByText("No good seats left")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "See all 2 sessions to Sun 4 Jan: Alpha" }));
    expect(onSelect.mock.calls[0]![0].displayTitle).toBe("Alpha");
  });

  it("does not say none are left, or that some are, on an old check alone", () => {
    at([
      session("event:Alpha", 1, { ...NONE, freshness: old }),
      session("event:Alpha", 2, NONE),
      session("event:Beta", 1, { freshness: old }),
    ]);
    expect(screen.getByText("No good seats when last checked, 30h ago")).toBeInTheDocument();
    expect(screen.getByText(/^Good seats in 1 of 1 session when last checked, 30h ago\. They may have gone/)).toBeInTheDocument();
    expect(screen.queryByText("No good seats left")).toBeNull();
    expect(screen.getByRole("button", { name: /checked 30h ago$/ })).toBeInTheDocument();
  });

  it("leaves out started sessions, and gives a film that is alone more room", () => {
    at([
      session("event:Alpha", 1, { sessionId: "started", date: "2020-01-01", startsAt: "2020-01-01T07:30:00.000Z" }),
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((d) => session("event:Alpha", d)),
    ]);
    expect(screen.getByText("Good seats in 8 of 8 sessions")).toBeInTheDocument();
    expect(document.querySelectorAll(".goodsess")).toHaveLength(8);
    expect(screen.queryByRole("group", { name: "Sort films" })).toBeNull();
  });

  it("does not call a cinema empty when it failed to load, or when its films are newer than the page", () => {
    const { unmount } = at([], { atCinema: { status: "error" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t load IMAX Sydney. This says nothing about whether there are seats.");
    unmount();
    at([session("event:New", 1)]);
    expect(screen.getByText(/newer than this page/)).toBeInTheDocument();
    expect(screen.queryByText(/know of no sessions/)).toBeNull();
  });

  it("says when a search matches nothing there, with a way to every cinema", () => {
    const onCinemaChange = vi.fn();
    at([session("event:Alpha", 1)], { query: "gamma", onCinemaChange });
    expect(screen.getByText(/No film at IMAX Sydney matches/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "See all cinemas" }));
    expect(onCinemaChange).toHaveBeenCalledWith(null);
  });
});
