import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MovieList } from "./MovieList";
import type { CatalogCinema, CatalogTitle, RareSession } from "./types";

const TITLES: CatalogTitle[] = [
  { movieKey: "event:1", chain: "event", title: "The Fixture", sessionCount: 3, posterUrl: null },
  { movieKey: "hoyts:1", chain: "hoyts", title: "The Fixture", sessionCount: 9, posterUrl: null },
];
const CINEMAS: CatalogCinema[] = [{ id: "96", chain: "event", name: "IMAX Test" }];

const rare = (over: Partial<RareSession> = {}): RareSession => ({
  chain: "event",
  movieKey: "event:1",
  cinemaId: "96",
  cinemaName: "IMAX Test",
  sessionId: "s1",
  date: "2027-01-03",
  startsAt: "2027-01-03T07:30:00.000Z",
  format: "IMAX",
  pairScore: 90,
  withPair: 3,
  outOf: 29,
  ...over,
});

function renderList(sessions: RareSession[]) {
  const onSelectRare = vi.fn();
  render(
    <MovieList
      titles={TITLES}
      cinemas={CINEMAS}
      rare={sessions}
      onSelect={vi.fn()}
      onSelectRare={onSelectRare}
      onSearchLive={vi.fn()}
    />,
  );
  return onSelectRare;
}
const cards = (): (string | null)[] => [...document.querySelectorAll(".rarecard")].map((c) => c.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T07:00:00Z") }); // 6 PM Thursday in Sydney
});
afterEach(() => vi.useRealTimers());

describe("rare seats on the film list", () => {
  it("says which film, where, when and why, and hands over that session", () => {
    const session = rare();
    const onSelectRare = renderList([session]);
    const card = screen.getByRole("button", { name: /Good pair left in 3 of 29/ });
    expect(card).toHaveTextContent("The FixtureIMAX TestSun 3 Jan, 7:30 AMGood pair left in 3 of 29");
    fireEvent.click(card);
    expect(onSelectRare.mock.calls[0]![0].entries).toHaveLength(2);
    expect(onSelectRare.mock.calls[0]![1]).toBe(session);
  });

  it("shows no row and no heading when nothing qualifies", () => {
    renderList([]);
    expect(screen.queryByText("Rare seats")).toBeNull();
    expect(document.querySelector(".rareseats")).toBeNull();
  });

  it("drops a session that has started since the page loaded, and one whose film is not listed", () => {
    renderList([
      rare({ date: "2026-12-24", startsAt: "2026-12-24T17:59:00.000Z" }),
      rare({ sessionId: "s2", movieKey: "event:2" }),
    ]);
    expect(screen.queryByText("Rare seats")).toBeNull();
  });

  it("names the cinema from the covered list, then by chain, when the session has no name", () => {
    renderList([rare({ cinemaName: "" }), rare({ sessionId: "s2", cinemaId: "7", cinemaName: "" })]);
    expect(cards()[0]).toContain("IMAX Test");
    expect(cards()[1]).toContain("Event Cinemas");
  });

  it("makes way for the results of a search", () => {
    renderList([rare()]);
    fireEvent.change(screen.getByLabelText("Search a film"), { target: { value: "fix" } });
    expect(screen.queryByText("Rare seats")).toBeNull();
  });
});
