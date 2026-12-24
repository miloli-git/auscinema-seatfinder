import { describe, expect, it } from "vitest";
import { stablePartitionByDate } from "./byDate";
import type { Option } from "./types";

function option(overrides: Partial<Option>): Option {
  return {
    chain: "event",
    cinemaId: "1",
    cinemaName: "Test Cinema",
    sessionId: overrides.sessionId ?? "s1",
    startsAt: "2026-07-21T19:00:00.000Z",
    date: "2026-07-21",
    format: "",
    isLargeFormat: false,
    formatRank: 0,
    bestBlockScore: null,
    bestBlockSize: null,
    fitTier: "split",
    togetherCount: 1,
    geometryConfidence: "exact",
    freshness: { asOf: "2026-07-21T01:00:00.000Z", state: "fresh" },
    bookingUrl: "https://example.test/book",
    ...overrides,
  };
}

describe("stablePartitionByDate", () => {
  it("makes each day one contiguous run (days ascending), preserving input order within each day", () => {
    const options = [
      option({ sessionId: "tue-hi", date: "2026-07-21", bestBlockScore: 95 }),
      option({ sessionId: "mon-hi", date: "2026-07-20", bestBlockScore: 90 }),
      option({ sessionId: "tue-lo", date: "2026-07-21", bestBlockScore: 60 }),
      option({ sessionId: "mon-lo", date: "2026-07-20", bestBlockScore: 55 }),
    ];
    const out = stablePartitionByDate(options);
    expect(out.map((o) => o.sessionId)).toEqual(["mon-hi", "mon-lo", "tue-hi", "tue-lo"]);
    expect(out).not.toBe(options); // never mutates/returns the input array
  });

  it("empty input -> empty output", () => {
    expect(stablePartitionByDate([])).toEqual([]);
  });
});
