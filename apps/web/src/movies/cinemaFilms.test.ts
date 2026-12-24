import { describe, expect, it } from "vitest";
import { checkedLine } from "./cinemaFilms";

const NOW = Date.parse("2026-07-21T12:00:00.000Z");
const ago = (...hours: number[]): string[] => hours.map((h) => new Date(NOW - h * 3_600_000).toISOString());

describe("checkedLine", () => {
  it.each([
    ["one old check does not speak for the rest", [0, 0, 0.1, 0.5, 24], "Most checked in the last hour, the oldest 24h ago."],
    ["half is not most", [0, 0, 5, 24], "Most checked in the last 5 hours, the oldest 24h ago."],
    ["all alike", [2.1, 2.5, 3], "Checked in the last 3 hours."],
    ["a clock slightly ahead", [-0.1], "Checked in the last hour."],
    ["days", [49, 60], "Checked in the last 3 days."],
  ])("%s", (_, hours, line) => expect(checkedLine(ago(...hours), NOW)).toBe(line));

  it("says nothing with no sessions", () => expect(checkedLine([], NOW)).toBeNull());
});
