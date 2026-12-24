import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MovieList } from "./MovieList";
import type { CatalogCinema, CatalogTitle } from "./types";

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

function renderList(titles: CatalogTitle[]) {
  const onSelect = vi.fn();
  render(<MovieList titles={titles} cinemas={[]} rare={[]} onSelect={onSelect} onSelectRare={vi.fn()} onSearchLive={vi.fn()} />);
  return onSelect;
}

describe("MovieList", () => {
  it("shows a film on two chains as one button that names both, and picks the whole film", () => {
    const onSelect = renderList(TITLES);
    fireEvent.click(screen.getByRole("button", { name: "Dune: Part Two Event Cinemas, Village" }));
    expect(onSelect.mock.calls[0]![0].entries.map((e: CatalogTitle) => e.movieKey)).toEqual(["event:555", "village:555"]);
    expect(document.querySelectorAll(".movielist__grid button")).toHaveLength(2);
  });

  it("names the cinemas it was given, by chain, and links to the live search", () => {
    const cinemas: CatalogCinema[] = [
      { id: "15", chain: "event", name: "George Street" },
      { id: "BROADW", chain: "hoyts", name: "Broadway" },
      { id: "66", chain: "event", name: "Parramatta" },
    ];
    const onSearchLive = vi.fn();
    const { rerender } = render(
      <MovieList titles={TITLES} cinemas={cinemas} rare={[]} onSelect={vi.fn()} onSelectRare={vi.fn()} onSearchLive={onSearchLive} />,
    );
    expect(screen.getByText(/Covers Event Cinemas: George Street, Parramatta\. Hoyts: Broadway\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Search another cinema" }));
    expect(onSearchLive).toHaveBeenCalled();

    rerender(<MovieList titles={TITLES} cinemas={cinemas.slice(0, 1)} rare={[]} onSelect={vi.fn()} onSelectRare={vi.fn()} onSearchLive={onSearchLive} />);
    expect(screen.queryByText(/Broadway/)).toBeNull();
    rerender(<MovieList titles={TITLES} cinemas={[]} rare={[]} onSelect={vi.fn()} onSelectRare={vi.fn()} onSearchLive={onSearchLive} />);
    expect(screen.queryByText(/Covers/)).toBeNull();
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
