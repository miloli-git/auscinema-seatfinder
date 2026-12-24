import { fireEvent, render, screen, within } from "@testing-library/react";
import { computeFitTier } from "../../../../packages/core/src/fit-tier.ts";
import { scorePosition, type SeatPreference } from "../../../../packages/core/src/scoring.ts";
import { seatQuality } from "../format";
import { HelpDialog } from "./HelpDialog";

beforeAll(() => {
  // jsdom has no showModal.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
});

const ROOM = { minRow: 0, maxRow: 100, minCol: 0, maxCol: 40 };
const score = (row: number, col: number, areaKind?: string, pref?: SeatPreference): number =>
  scorePosition({ row, col, ...(areaKind ? { areaKind } : {}) }, ROOM, ROOM, pref);

describe("what the help says about scores is true of the scorer", () => {
  it("quotes the thresholds the page uses", () => {
    render(<HelpDialog onClose={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: "How scores work" });
    expect(dialog).toHaveTextContent("74 or more counts as good");
    expect(dialog).toHaveTextContent("under 58 is never picked");
    expect(dialog).toHaveTextContent("empty outline is free but scores under 40");
    expect([seatQuality(39), seatQuality(40)]).toEqual(["weak", "ok"]);
    expect(dialog).toHaveTextContent("Front section seats get 45 at most");
    expect(dialog).toHaveTextContent("will change as we tune them");
  });

  it("the best row is about two thirds back, and front section seats stop at 45", () => {
    const rows = Array.from({ length: 101 }, (_, row) => row);
    // Scores are rounded, so several rows share the 100.
    const best = rows.filter((row) => score(row, 20) === 100);
    const middle = (best[0]! + best.at(-1)!) / 2;
    expect(middle).toBeGreaterThanOrEqual(60);
    expect(middle).toBeLessThanOrEqual(70);
    expect(score(65, 20, "frontsection")).toBe(45);
  });

  it("a good row does not rescue a seat by the wall", () => {
    expect(score(65, 0)).toBeLessThan(40);
  });

  it("the search sliders change both rules", () => {
    render(<HelpDialog onClose={() => {}} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("The sliders in Search another cinema change this");
    expect(score(20, 20, undefined, { targetDepth: 0.2 })).toBe(100);
    expect(score(65, 0, undefined, { centralityWeight: 0, depthWeight: 1 })).toBe(100);
  });

  it("a group is scored by its worst seat, and split has no score to show", () => {
    const seat = (col: number, value: number) => ({ id: `${col}`, rowLabel: "A", row: 0, col, score: value });
    expect(computeFitTier([seat(1, 95), seat(2, 80)], 74, 2)).toMatchObject({ fitTier: "together", bestBlockScore: 80 });
    expect(computeFitTier([seat(1, 95), seat(2, 92)], 74, 4)).toMatchObject({ fitTier: "nearby", togetherCount: 2 });
    expect(computeFitTier([seat(1, 95), seat(3, 92)], 74, 2)).toMatchObject({ fitTier: "split", bestBlockScore: null });
  });
});

it("What's new links the newest three versions to their releases", () => {
  render(<HelpDialog onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "What’s new" }));
  const links = within(screen.getByRole("dialog", { name: "What’s new" })).getAllByRole("link");
  expect(links.map((a) => a.getAttribute("href"))).toEqual(
    __RELEASES__.map((r) => `https://github.com/miloli-git/auscinema-seatfinder/releases/tag/v${r.version}`),
  );
  expect(links).toHaveLength(3);
});
