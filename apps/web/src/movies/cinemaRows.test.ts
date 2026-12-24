import { describe, expect, it } from "vitest";
import { cinemaRows } from "./cinemaRows";
import type { Option } from "./types";

const session = (cinemaId: string, time: string, score: number | null, over: Partial<Option> = {}): Option =>
  ({
    chain: "event",
    cinemaId,
    sessionId: `${cinemaId}-${time}`,
    startsAt: `2026-12-25T${time}:00.000Z`,
    date: "2026-12-25",
    formatRank: 0,
    bestBlockScore: score,
    fitTier: score === null ? "split" : "together",
    ...over,
  }) as Option;

// In the server's order, best fit first.
const DAY = [
  session("A", "21:00", 80),
  session("A", "10:00", 95),
  session("B", "09:00", 90, { formatRank: 2 }),
  session("A", "08:00", null),
  session("B", "20:00", 99),
];
const leads = (lens: Parameters<typeof cinemaRows>[1]) => cinemaRows(DAY, lens).map((r) => r.lead.sessionId);

describe("cinemaRows", () => {
  it("orders rows and leads by the chosen sort", () => {
    expect(leads("together")).toEqual(["A-21:00", "B-09:00"]);
    expect(leads("seats")).toEqual(["B-20:00", "A-10:00"]);
    expect(leads("screen")).toEqual(["B-09:00", "A-10:00"]);
    expect(leads("soonest")).toEqual(["A-08:00", "B-09:00"]);
  });

  for (const party of [4, 6]) {
    it(`party of ${party}: a session for everyone leads its row, and its row leads the day`, () => {
      const part = { fitTier: "nearby", togetherCount: 2, effectiveParty: party } as const;
      const day = [
        session("Partial", "11:00", 97, part),
        session("Mixed", "11:20", 96, part),
        session("Mixed", "15:00", 95),
        session("Full", "12:00", 90),
      ];
      expect(cinemaRows(day, "seats").map((r) => r.lead.sessionId)).toEqual(["Mixed-15:00", "Full-12:00", "Partial-11:00"]);
    });
  }

  it("keeps every session, the others by time", () => {
    for (const lens of ["together", "seats", "screen", "soonest"] as const) {
      const ids = cinemaRows(DAY, lens).flatMap((r) => [r.lead, ...r.others].map((o) => o.sessionId));
      expect(ids.sort()).toEqual(DAY.map((o) => o.sessionId).sort());
    }
    expect(cinemaRows(DAY, "seats")[1]!.others.map((o) => o.sessionId)).toEqual(["A-08:00", "A-21:00"]);
  });

  it("does not join two chains that use the same cinema id", () => {
    expect(cinemaRows([session("A", "10:00", 90), session("A", "11:00", 90, { chain: "hoyts" })], "seats")).toHaveLength(2);
  });
});
