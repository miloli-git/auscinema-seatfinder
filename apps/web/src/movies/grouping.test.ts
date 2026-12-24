import { describe, expect, it } from "vitest";
import { groupTitles, matchesSearch, normalizeTitle } from "./grouping";
import LIVE_TITLES from "./catalogTitles.live.json";
import { TITLE_OVERRIDES } from "./titleOverrides";
import type { CatalogTitle } from "./types";

function title(overrides: Partial<CatalogTitle>): CatalogTitle {
  return {
    movieKey: "event:1",
    chain: "event",
    title: "Dune: Part Two",
    sessionCount: 1,
    posterUrl: null,
    ...overrides,
  };
}

describe("normalizeTitle", () => {
  it("ignores case, spaces, punctuation, apostrophes and hyphens", () => {
    expect(normalizeTitle("  Dune:  Part   Two  ")).toBe("dune part two");
    expect(normalizeTitle("Disney\u2019s Hexed")).toBe(normalizeTitle("Disney's Hexed"));
    expect(normalizeTitle("Disney\u00b4s Hexed")).toBe(normalizeTitle("Disney's Hexed"));
    expect(normalizeTitle("Focker-in-Law")).toBe(normalizeTitle("Focker In-Law"));
    expect(normalizeTitle("Fast & Furious")).toBe(normalizeTitle("Fast and Furious"));
  });

  it("keeps letters outside English, and keeps a title made only of symbols", () => {
    expect(normalizeTitle("千と千尋の神隠し")).toBe("千と千尋の神隠し");
    expect(normalizeTitle("किंग")).toBe("किंग");
    expect(normalizeTitle("?!")).toBe("?!");
  });
});

describe("groupTitles", () => {
  it("groups trivially-equal normalised titles across chains into one row, preserving distinct movieKeys", () => {
    const titles = [
      title({ movieKey: "event:555", chain: "event", title: "Dune: Part Two" }),
      title({ movieKey: "village:555", chain: "village", title: "  dune: part two  " }),
      title({ movieKey: "hoyts:900", chain: "hoyts", title: "The Odyssey" }),
    ];
    const groups = groupTitles(titles);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.entries.map((e) => e.movieKey)).toEqual(["event:555", "village:555"]);
    expect(groups[1]?.entries.map((e) => e.movieKey)).toEqual(["hoyts:900"]);
  });

  it("does not group titles with different words (no fuzzy matching)", () => {
    const titles = [
      title({ movieKey: "event:1", title: "Dune: Part Two" }),
      title({ movieKey: "village:1", chain: "village", title: "Dune: Part Three" }),
    ];
    const groups = groupTitles(titles);
    expect(groups).toHaveLength(2);
  });

  it("is a display grouping only — grouped entries keep their own distinct movieKeys", () => {
    const titles = [
      title({ movieKey: "event:555", chain: "event" }),
      title({ movieKey: "village:555", chain: "village" }),
    ];
    const [group] = groupTitles(titles);
    expect(group?.entries[0]?.movieKey).not.toBe(group?.entries[1]?.movieKey);
  });
});

describe("groupTitles with entries from one chain", () => {
  const twice = [
    title({ movieKey: "event:1", sessionCount: 3 }),
    title({ movieKey: "event:2", sessionCount: 90 }),
    title({ movieKey: "hoyts:9", chain: "hoyts", sessionCount: 5 }),
  ];
  const keys = (titles: CatalogTitle[], ...rest: [] | [Parameters<typeof groupTitles>[1]]) =>
    groupTitles(titles, ...rest).map((g) => g.entries.map((e) => e.movieKey).sort());

  it("keeps them apart, and joins the busier one to the other chain in any order", () => {
    expect(keys(twice)).toEqual([["event:2", "hoyts:9"], ["event:1"]]);
    expect(keys([...twice].reverse())).toEqual([["event:2", "hoyts:9"], ["event:1"]]);
  });

  it("gives every group its own key", () => {
    const groups = groupTitles([...twice, title({ movieKey: "event:3", sessionCount: 1 })]);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
  });

  it("merges them when the override list says so", () => {
    expect(keys(twice, [{ titles: ["Dune: Part Two"], sameChain: true }])).toEqual([["event:1", "event:2", "hoyts:9"]]);
  });

  it("does not treat an ordinary override as permission", () => {
    expect(keys(twice, [{ titles: ["Dune: Part Two"] }])).toHaveLength(2);
  });

  it("never merges blank titles", () => {
    expect(
      groupTitles([title({ title: "" }), title({ movieKey: "hoyts:1", chain: "hoyts", title: " " })]),
    ).toHaveLength(2);
  });
});

describe("groupTitles on the live catalogue of 24 Dec 2026", () => {
  const groups = groupTitles(LIVE_TITLES as CatalogTitle[]);
  const chainsOf = (movieKey: string) =>
    groups.find((g) => g.entries.some((e) => e.movieKey === movieKey))?.entries.map((e) => e.chain).sort();

  it.each([
    ["Avengers: Doomsday", "event:17264"],
    ["Disney's Hexed, one with a curly apostrophe", "event:20461"],
    ["Focker-in-Law, three spellings", "event:20462"],
  ])("gives one film with three chains for %s", (_name, movieKey) => {
    expect(chainsOf(movieKey)).toEqual(["event", "hoyts", "reading"]);
  });

  it.each([
    ["a subtitled version", "event:21795", ["event"]],
    ["a version with subtitles in its name", "hoyts:HO00011253", ["hoyts"]],
    ["the same language version at two chains", "event:21447", ["event", "reading"]],
    ["an older film in the series", "reading:HO00003856", ["reading"]],
    ["one concert under two names (override)", "event:21672", ["event", "hoyts"]],
  ])("groups %s correctly", (_name, movieKey, chains) => {
    expect(chainsOf(movieKey)).toEqual(chains);
  });

  it("keeps every entry exactly once and never joins two from one chain", () => {
    expect(groups.flatMap((g) => g.entries.map((e) => e.movieKey)).sort()).toEqual(
      LIVE_TITLES.map((t) => t.movieKey).sort(),
    );
    for (const g of groups) expect(new Set(g.entries.map((e) => e.chain)).size).toBe(g.entries.length);
  });

  it.each([
    "Avengers: Doomsday (Hindi)",
    "Avengers: Doomsday (Eng Sub)",
    "Avengers: Doomsday Marathon",
    "Avengers: Doomsday + Live Q&A",
  ])("keeps %s apart from the main film", (version) => {
    const all = groupTitles([...(LIVE_TITLES as CatalogTitle[]), title({ movieKey: "village:1", chain: "village", title: version })]);
    expect(all.find((g) => g.entries.some((e) => e.movieKey === "village:1"))?.entries).toHaveLength(1);
  });

  it("lists each title under one override only", () => {
    const all = TITLE_OVERRIDES.flatMap((o) => [...new Set(o.titles.map(normalizeTitle))]);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("matchesSearch", () => {
  it("finds a film by any chain's spelling, with or without punctuation", () => {
    const [group] = groupTitles([
      title({ title: "Focker-In-Law" }),
      title({ movieKey: "hoyts:1", chain: "hoyts", title: "Focker In-Law" }),
    ]);
    for (const q of ["focker in law", "focker-in", "Focker In-Law"]) expect(matchesSearch(group!, q)).toBe(true);
    expect(matchesSearch(groupTitles([title({ title: "Disney\u2019s Hexed" })])[0]!, "disney's")).toBe(true);
  });

  it("matches case-insensitively as a substring", () => {
    const [group] = groupTitles([title({ title: "Dune: Part Two" })]);
    if (!group) throw new Error("expected a group");
    expect(matchesSearch(group, "dune")).toBe(true);
    expect(matchesSearch(group, "PART TWO")).toBe(true);
    expect(matchesSearch(group, "odyssey")).toBe(false);
  });

  it("treats an empty/whitespace query as matching everything", () => {
    const [group] = groupTitles([title({})]);
    if (!group) throw new Error("expected a group");
    expect(matchesSearch(group, "")).toBe(true);
    expect(matchesSearch(group, "   ")).toBe(true);
  });
});
