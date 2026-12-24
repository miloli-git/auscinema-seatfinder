import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DateAvailabilityStrip } from "./DateAvailabilityStrip";
import type { AvailabilityDate, AvailabilityResponse } from "./types";

function date(overrides: Partial<AvailabilityDate>): AvailabilityDate {
  return {
    date: "2026-07-16",
    state: "good-block",
    leadDays: 2,
    bestBlockScore: 91,
    soldHeldPct: 42,
    asOf: "2026-07-16T00:30:00.000Z",
    ...overrides,
  };
}

function response(dates: AvailabilityDate[]): AvailabilityResponse {
  return {
    movieKey: "event:555",
    cinemaId: null,
    party: 2,
    minScore: 74,
    horizonDate: "2026-08-18",
    maxCachedDate: "2026-07-30",
    earliest: dates.find((d) => d.state === "good-block") ?? null,
    earliestLeadDays: dates.find((d) => d.state === "good-block")?.leadDays ?? null,
    earliestStale: null,
    dates,
  };
}

const NONE = { bestBlockScore: null, soldHeldPct: null, asOf: null };

describe("DateAvailabilityStrip", () => {
  it("gives every day a word for its state, and the full wording to a screen reader", () => {
    const dates: AvailabilityDate[] = [
      date({ date: "2026-07-14", leadDays: 0, state: "all-started", ...NONE }),
      date({ date: "2026-07-15", state: "sold-held-now", ...NONE }),
      date({ date: "2026-07-16", state: "good-block" }),
      date({ date: "2026-07-17", state: "no-qualifying-block", ...NONE }),
      date({ date: "2026-07-18", state: "stale", ...NONE, missingChains: ["hoyts"] }),
      date({ date: "2026-08-01", state: "not-cached", ...NONE }),
    ];
    render(<DateAvailabilityStrip availability={response(dates)} selected="2026-07-16" onSelect={vi.fn()} />);
    const cells = screen.getAllByRole("button");
    expect(cells.map((c) => c.textContent)).toEqual([
      "Today14 JulStarted",
      "Wed15Sold",
      "Thu16Good",
      "Fri17None good",
      "Sat18Old",
      "Sat1 AugNone",
    ]);
    expect(cells[2]).toHaveAccessibleName(/^Thu 16 Jul: Good seats available/);
    expect(cells[4]).toHaveAccessibleName(/Stale data.*Hoyts could not be loaded/);
    expect(cells.map((c) => c.getAttribute("aria-pressed"))).toEqual(["false", "false", "true", "false", "false", "false"]);
  });

  it("picks a day", () => {
    const onSelect = vi.fn();
    render(<DateAvailabilityStrip availability={response([date({})])} selected={null} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button"));
    expect(onSelect).toHaveBeenCalledWith("2026-07-16");
  });

  it("claims nothing while new answers load, and prints each day's own count", () => {
    render(
      <DateAvailabilityStrip availability={response([date({})])} selected={null} onSelect={vi.fn()} checking countFor={() => 4} />,
    );
    const cell = screen.getByRole("button", { name: "Thu 16 Jul: checking, for 4 people" });
    expect(cell).not.toHaveAttribute("data-state");
    expect(cell).not.toHaveTextContent("Good");
    expect(cell).toHaveTextContent("for 4");
  });
});
