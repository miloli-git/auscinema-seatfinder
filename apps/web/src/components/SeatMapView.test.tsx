import { fireEvent, render } from "@testing-library/react";
import { OpenHelp } from "./HelpDialog";
import { SeatMapView } from "./SeatMapView";
import type { ScoredSeatMap, Seat } from "../types";

function seat(over: Partial<Seat> & { id: string; row: number; col: number }): Seat {
  return {
    rowLabel: "A",
    status: "available",
    areaId: "area1",
    ...over,
  };
}

function map(): ScoredSeatMap {
  const seats: Seat[] = [
    seat({ id: "A1", rowLabel: "A", row: 0, col: 1 }),
    seat({ id: "A2", rowLabel: "A", row: 0, col: 2 }),
    seat({ id: "A3", rowLabel: "A", row: 0, col: 3 }),
    seat({ id: "A4", rowLabel: "A", row: 0, col: 4, status: "sold" }),
  ];
  return {
    chain: "event",
    sessionId: "s1",
    areas: [{ id: "area1", name: "Stalls", kind: "standard" }],
    seats,
    geometryConfidence: "exact",
    scored: [
      { seat: seats[0]!, score: 90 },
      { seat: seats[1]!, score: 80 },
      { seat: seats[2]!, score: 70 },
    ],
  };
}

describe("SeatMapView geometry confidence chip (#52)", () => {
  it("shows a chip that opens the help when confidence is 'approximate'", () => {
    const openHelp = vi.fn();
    const { container, getByRole } = render(
      <OpenHelp.Provider value={openHelp}>
        <SeatMapView map={{ ...map(), chain: "hoyts", geometryConfidence: "approximate" }} topN={3} />
      </OpenHelp.Provider>,
    );
    const chip = getByRole("button", { name: "Seat positions approximate ?" });
    expect(chip).toHaveAttribute(
      "title",
      "Hoyts doesn't publish seat coordinates; positions are inferred from order.",
    );
    fireEvent.click(chip);
    expect(openHelp).toHaveBeenCalledOnce();
    expect(container.querySelectorAll(".confidence-chip")).toHaveLength(1);
    expect(container.querySelector(".grid")?.getAttribute("aria-label")).toContain(
      "Seat positions are approximate",
    );
  });

  it("renders no chip when confidence is 'exact'", () => {
    const { container } = render(<SeatMapView map={map()} topN={3} />);
    expect(container.querySelectorAll(".confidence-chip")).toHaveLength(0);
    expect(container.querySelector(".grid")?.getAttribute("aria-label")).not.toContain(
      "approximate",
    );
  });
});

describe("SeatMapView best-pick score floor (#91)", () => {
  it("near-sellout: all available seats score below 58 -> zero best-pick outlines", () => {
    const m: ScoredSeatMap = {
      ...map(),
      scored: [
        { seat: map().seats[0]!, score: 45 },
        { seat: map().seats[1]!, score: 30 },
        { seat: map().seats[2]!, score: 20 },
      ],
    };
    const { container } = render(<SeatMapView map={m} topN={3} />);
    expect(container.querySelectorAll("[data-best]")).toHaveLength(0);
  });

  it("mixed: only seats scoring >=58 get the best-pick outline, even within top-N", () => {
    const m: ScoredSeatMap = {
      ...map(),
      scored: [
        { seat: map().seats[0]!, score: 90 },
        { seat: map().seats[1]!, score: 57 }, // just under the floor - excluded
        { seat: map().seats[2]!, score: 20 },
      ],
    };
    const { container } = render(<SeatMapView map={m} topN={3} />);
    const outlined = [...container.querySelectorAll("[data-best]")].map((el) =>
      el.getAttribute("data-seat-id"),
    );
    expect(outlined).toEqual(["A1"]);
  });

  it("outlines the highest score, not the first seat it was given", () => {
    const m = map();
    const { container } = render(<SeatMapView map={{ ...m, scored: [...m.scored].reverse() }} topN={1} />);
    const outlined = [...container.querySelectorAll("[data-best]")].map((el) => el.getAttribute("data-seat-id"));
    expect(outlined).toEqual(["A1"]);
  });
});

describe("SeatMapView highlightSeatIds (L3.4 / #36)", () => {
  it("L3.4 applies the highlight class to exactly the seats in highlightSeatIds", () => {
    const { container } = render(<SeatMapView map={map()} topN={3} highlightSeatIds={["A2", "A3"]} />);
    const hi = [...container.querySelectorAll(".seat--hi")];
    const ids = hi.map((el) => el.getAttribute("data-seat-id")).sort();
    expect(ids).toEqual(["A2", "A3"]);
  });

  it("L3.4 no highlightSeatIds -> no seat carries the highlight class (existing behaviour intact)", () => {
    const { container } = render(<SeatMapView map={map()} topN={3} />);
    expect(container.querySelectorAll(".seat--hi")).toHaveLength(0);
    // still renders the heatmap seats
    expect(container.querySelector('[data-seat-id="A1"]')).not.toBeNull();
  });

  it("L3.4 highlight ids that are not present simply highlight nothing extra", () => {
    const { container } = render(<SeatMapView map={map()} topN={3} highlightSeatIds={["ZZ"]} />);
    expect(container.querySelectorAll(".seat--hi")).toHaveLength(0);
  });
});

it("the legend explains the empty outline and what the hatch covers", () => {
  const { container } = render(<SeatMapView map={map()} topN={1} />);
  const legend = container.querySelector(".legend");
  expect(legend).toHaveTextContent("free, low score");
  expect(legend).toHaveTextContent("sold or set aside");
});
