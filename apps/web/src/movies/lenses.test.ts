import { describe, expect, it } from "vitest";
import { applyLens } from "./lenses";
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

const ids = (options: Option[]): string[] => options.map((o) => o.sessionId);

describe("applyLens", () => {
  it("together: keeps the order the sessions arrive in", () => {
    const options = [
      option({ sessionId: "c", bestBlockScore: 50 }),
      option({ sessionId: "a", bestBlockScore: 90 }),
      option({ sessionId: "b", bestBlockScore: null }),
    ];
    expect(ids(applyLens(options, "together"))).toEqual(["c", "a", "b"]);
  });

  for (const party of [4, 6]) {
    it(`seats: party of ${party}, everyone together comes before a higher score for part of them`, () => {
      const together = { fitTier: "together", togetherCount: party, effectiveParty: party } as const;
      const nearby = { fitTier: "nearby", togetherCount: 2, effectiveParty: party } as const;
      const options = [
        option({ sessionId: "none", effectiveParty: party }),
        option({ sessionId: "part-96", bestBlockScore: 96, ...nearby }),
        option({ sessionId: "all-80", bestBlockScore: 80, ...together }),
        option({ sessionId: "part-85", bestBlockScore: 85, ...nearby, togetherCount: party - 1 }),
        option({ sessionId: "all-95", bestBlockScore: 95, ...together }),
      ];
      expect(ids(applyLens(options, "seats"))).toEqual(["all-95", "all-80", "part-96", "part-85", "none"]);
      expect(ids(options)[0]).toBe("none");
    });
  }

  it("screen: the best format first, then the same order as seats", () => {
    const together = { fitTier: "together" } as const;
    const options = [
      option({ sessionId: "standard", formatRank: 0, bestBlockScore: 99, ...together }),
      option({ sessionId: "imax-part", formatRank: 2, bestBlockScore: 95, fitTier: "nearby" }),
      option({ sessionId: "imax-all", formatRank: 2, bestBlockScore: 90, ...together }),
      option({ sessionId: "vmax", formatRank: 1, bestBlockScore: 70, ...together }),
    ];
    expect(ids(applyLens(options, "screen"))).toEqual(["imax-all", "imax-part", "vmax", "standard"]);
  });

  it("soonest: by the clock alone, whether or not a session has good seats", () => {
    const options = [
      option({ sessionId: "unknown", startsAt: "", bestBlockScore: 99 }),
      option({ sessionId: "late", bestBlockScore: 80, startsAt: "2026-07-21T20:00:00.000Z" }),
      option({ sessionId: "early-none", bestBlockScore: null, startsAt: "2026-07-21T10:00:00.000Z" }),
      option({ sessionId: "middle", bestBlockScore: 75, startsAt: "2026-07-21T19:00:00.000Z" }),
    ];
    expect(ids(applyLens(options, "soonest"))).toEqual(["early-none", "middle", "late", "unknown"]);
  });
});
