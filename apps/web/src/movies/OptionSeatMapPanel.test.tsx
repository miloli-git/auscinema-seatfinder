import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OptionSeatMapPanel } from "./OptionSeatMapPanel";
import type { Option } from "./types";
import { useSeatMap } from "./useSeatMap";
import type { ScoredSeatMap, Seat } from "../types";

function seat(over: Partial<Seat> & { id: string; row: number; col: number }): Seat {
  return { rowLabel: "A", status: "available", areaId: "area1", ...over };
}

/** Row A is one good seat between poor ones. Row B holds the only good run of three. */
function scoredMap(): ScoredSeatMap {
  const row = (label: string, index: number, scores: number[]) =>
    scores.map((score, i) => ({
      seat: seat({ id: `${label}${i + 1}`, rowLabel: label, row: index, col: i + 1 }),
      score,
    }));
  const scored = [...row("A", 0, [60, 95, 60, 60]), ...row("B", 1, [70, 80, 85, 90])];
  return {
    chain: "event",
    sessionId: "evt-9001",
    areas: [{ id: "area1", name: "Stalls", kind: "standard" }],
    seats: scored.map((s) => s.seat),
    geometryConfidence: "exact",
    scored,
  };
}

const OPTION: Option = {
  chain: "event",
  cinemaId: "C1",
  cinemaName: "Event George Street",
  sessionId: "evt-9001",
  startsAt: "2026-08-10T19:00:00.000Z",
  date: "2026-08-10",
  format: "",
  isLargeFormat: false,
  formatRank: 0,
  bestBlockScore: null,
  bestBlockSize: null,
  fitTier: "together",
  togetherCount: 1,
  geometryConfidence: "exact",
  freshness: { asOf: "2026-08-01T00:00:00.000Z", state: "fresh" },
  bookingUrl: "https://example.test/book",
};

type Fetcher = Parameters<typeof useSeatMap>[1];
type PanelProps = Omit<ComponentProps<typeof OptionSeatMapPanel>, "seats" | "filmTitle"> & { fetchSeatMap: Fetcher };

/** The panel with its map, as the film screen puts them together. */
function Panel({ fetchSeatMap, ...props }: PanelProps) {
  return <OptionSeatMapPanel filmTitle="Dune" {...props} seats={useSeatMap(props.option, fetchSeatMap)} />;
}

describe("OptionSeatMapPanel", () => {
  const outlined = (container: HTMLElement): string[] =>
    [...container.querySelectorAll<HTMLElement>("[data-best], [data-highlight]")].map((el) => el.dataset.seatId!);

  it("outlines one best seat for one person and the best block for more, without another request", async () => {
    // Every /seatmap call reaches the cinema chain.
    const fetchSeatMap = vi.fn().mockResolvedValue(scoredMap());
    const panel = (party: number, minScore: number) => (
      <Panel option={OPTION} party={party} minScore={minScore} onClose={() => {}} fetchSeatMap={fetchSeatMap} />
    );
    const { container, rerender } = render(panel(1, 74));
    expect(await screen.findByText("Best seat: A2, score 95")).toBeInTheDocument();
    expect(outlined(container)).toEqual(["A2"]);

    rerender(panel(3, 74));
    expect(screen.getByRole("status")).toHaveTextContent("Best 3 together: B2 to B4, score 80");
    expect(outlined(container)).toEqual(["B2", "B3", "B4"]);

    rerender(panel(4, 74));
    expect(screen.getByRole("status")).toHaveTextContent("No 4 free seats together score 74 or more right now");
    expect(outlined(container)).toEqual([]);

    rerender(panel(4, 70));
    expect(outlined(container)).toEqual(["B1", "B2", "B3", "B4"]);
    expect(fetchSeatMap).toHaveBeenCalledTimes(1);
  });

  it("names the best seat left when none is good, without calling it a pick", async () => {
    const map = scoredMap();
    const poor = { ...map, scored: map.scored.map((s, i) => ({ ...s, score: 20 + i })) };
    const { container } = render(
      <Panel
        option={OPTION}
        party={1}
        minScore={74}
        onClose={() => {}}
        fetchSeatMap={vi.fn().mockResolvedValue(poor)}
      />,
    );
    expect(
      await screen.findByText("No good seat is free right now. The best one left is B4, score 27"),
    ).toBeInTheDocument();
    expect(outlined(container)).toEqual([]);
  });

  it("asks again for another session, and never shows the last one's map or link meanwhile", async () => {
    const fetchSeatMap = vi.fn().mockResolvedValueOnce(scoredMap()).mockReturnValueOnce(new Promise(() => {}));
    const panel = (option: Option) => (
      <Panel option={option} party={1} minScore={74} onClose={() => {}} fetchSeatMap={fetchSeatMap} />
    );
    const { container, rerender } = render(panel(OPTION));
    await screen.findByText(/^Best seat/);
    rerender(panel({ ...OPTION, sessionId: "evt-9002", bookingUrl: "https://example.test/other" }));
    expect(screen.getByRole("status")).toHaveTextContent("Loading seat map…");
    expect(container.querySelector(".grid")).toBeNull();
    for (const link of screen.getAllByRole("link")) expect(link).toHaveAttribute("href", "https://example.test/other");
    expect(fetchSeatMap).toHaveBeenLastCalledWith("event", "evt-9002", expect.anything());
  });

  it("keeps Book when the map fails, and makes no claim about seats", async () => {
    const fetchSeatMap = vi.fn().mockRejectedValue(new Error("502"));
    render(<Panel option={OPTION} party={2} minScore={74} onClose={() => {}} fetchSeatMap={fetchSeatMap} />);
    expect(await screen.findByText("Seat map failed: 502")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Book on Event Cinemas/ })[0]).toHaveAttribute("href", OPTION.bookingUrl);
  });
});
