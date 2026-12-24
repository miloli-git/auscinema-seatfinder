import { describe, expect, it } from "vitest";
import type { Chain } from "../types";
import { groupTitles } from "./grouping";
import { carryChoices, EMPTY_LINK, findFilm, formatLink, nameFilms, otherListings, parseLink, type FilmLink } from "./link";
import type { CatalogTitle } from "./types";

const TODAY = "2026-12-24";
const read = (search: string) => parseLink(search, TODAY);
const link = (over: Partial<FilmLink>): FilmLink => ({ ...EMPTY_LINK, film: "dune", ...over });

describe("the address of a view", () => {
  it("leaves every default out", () => {
    expect(formatLink(link({}))).toBe("?film=dune");
    expect(formatLink(link({ groupMode: true, sort: "together" }))).toBe("?film=dune&group=on");
    expect(formatLink(EMPTY_LINK)).toBe("");
    const list = { ...EMPTY_LINK, party: 4, cinema: { chain: "event", cinemaId: "96" } as const };
    expect(formatLink(list)).toBe("?cinema=event:96&party=4");
    expect(parseLink("?cinema=event:96&party=4", "2026-01-01").link).toEqual(list);
  });

  it("says the same thing after a round trip", () => {
    const views: [string, FilmLink][] = [
      [
        "?film=dune&cinema=event:96&day=2026-12-26&party=3&sort=soonest&min=80&session=event:12345",
        link({ cinema: { chain: "event", cinemaId: "96" }, day: "2026-12-26", party: 3, sort: "soonest", minScore: 80, session: { chain: "event", sessionId: "12345" } }),
      ],
      [
        "?film=dune&group=2026-12-26:6,2026-12-27:4&sort=seats",
        link({
          groupMode: true,
          dayCounts: new Map([
            ["2026-12-27", 4],
            ["2026-12-26", 6],
          ]),
          sort: "seats",
        }),
      ],
    ];
    for (const [address, view] of views) {
      expect(formatLink(view)).toBe(address);
      expect(read(address)).toEqual({ link: view, issues: [] });
    }
  });

  it.each([
    ["day=tomorrow", "The day in this link could not be read."],
    ["day=2026-02-31", "The day in this link could not be read."],
    ["day=2026-12-23", "The day in this link, Wed 23 Dec, has passed."],
    ["party=0", "The party size in this link could not be used."],
    ["party=1e1", "The party size in this link could not be used."],
    ["party=21", "The party size in this link could not be used."],
    ["sort=constructor", "The sort in this link is not one we have."],
    ["min=101", "The minimum score in this link could not be used."],
    ["cinema=imax", "The cinema in this link could not be read, so all cinemas are shown."],
    ["cinema=odeon:1", "The cinema in this link could not be read, so all cinemas are shown."],
    ["session=12345", "The session in this link could not be read."],
    ["session=odeon:1", "The session in this link could not be read."],
    [`session=event:${"9".repeat(101)}`, "The session in this link could not be read."],
  ])("falls back and says so for %s", (part, issue) => {
    expect(read(`?film=dune&${part}`)).toEqual({ link: link({}), issues: [issue] });
  });

  it("keeps the day counts it can use, and says some were dropped", () => {
    const { link: view, issues } = read("?film=dune&group=2026-12-26:6,2026-12-23:4,2026-12-27:99,x,2026-12-28:3:3");
    expect([...view.dayCounts]).toEqual([["2026-12-26", 6]]);
    expect(view).toMatchObject({ groupMode: true, sort: "together" });
    expect(issues).toEqual(["Some of the day counts in this link have passed or could not be used."]);
  });

  it("ignores parameters it does not know, and an address it cannot decode", () => {
    expect(read("?film=dune&utm_source=chat&__proto__=1")).toEqual({ link: link({}), issues: [] });
    expect(() => read("?film=%E0%A4%A&day=%")).not.toThrow();
  });
});

describe("the name of a film", () => {
  const title = (chain: Chain, id: string, name: string, sessionCount = 1): CatalogTitle => ({
    movieKey: `${chain}:${id}`,
    chain,
    title: name,
    sessionCount,
    posterUrl: null,
  });
  const films = nameFilms(
    groupTitles([
      title("event", "1", "Disney’s Hexed: Part Two", 9),
      title("hoyts", "2", "Disney's Hexed - Part Two", 9),
      title("hoyts", "3", "Disney's Hexed: Part Two", 2),
      title("event", "4", "BTS World Tour 'Arirang' in Jakarta"),
      title("hoyts", "5", "BTS WORLD TOUR 'ARIRANG' IN JAKARTA: LIVE VIEWING"),
      title("reading", "6", ""),
      title("event", "7", "???"),
    ]),
  );

  it("is readable, unique and never holds a chain's id", () => {
    expect([...films.keys()].sort()).toEqual(
      [
        "???",
        "bts-world-tour-arirang-in-jakarta",
        "disneys-hexed-part-two",
        "disneys-hexed-part-two.hoyts",
        "untitled.reading",
      ].sort(),
    );
    for (const name of films.keys()) expect(findFilm(films, name)).toEqual({ name, exact: true });
  });

  it("is found by any chain's spelling", () => {
    for (const spelling of ["Disney's Hexed: Part Two", "disneys hexed part two"]) {
      expect(findFilm(films, spelling)?.name).toBe("disneys-hexed-part-two");
    }
    expect(findFilm(films, "bts-world-tour-arirang-in-jakarta-live-viewing")?.name).toBe("bts-world-tour-arirang-in-jakarta");
  });

  it("knows a chain's other listings of the same title", () => {
    const main = films.get("disneys-hexed-part-two")!;
    const extra = films.get("disneys-hexed-part-two.hoyts")!;
    expect([...otherListings(films, main, "hoyts")]).toEqual([["disneys-hexed-part-two.hoyts", ["hoyts:3"]]]);
    expect([...otherListings(films, extra, "hoyts")]).toEqual([["disneys-hexed-part-two", ["hoyts:2"]]]);
    expect(otherListings(films, main, "event").size).toBe(0);
  });

  it("falls back to the main listing, and to nothing for a film that is not there", () => {
    expect(findFilm(films, "disneys-hexed-part-two.event.2")).toEqual({ name: "disneys-hexed-part-two", exact: false });
    for (const wanted of ["dune", "", "..", "event:1", "x".repeat(5000)]) expect(findFilm(films, wanted)).toBeNull();
  });
});

describe("carryChoices", () => {
  const imax = { chain: "event", cinemaId: "96" } as const;
  const had = { cinema: null, party: 4, minScore: null };

  it("takes the reader's choices back to the last page", () => {
    const now = { cinema: imax, party: 3, minScore: 80 };
    expect(carryChoices(now, {}, had)).toEqual(now);
    expect(carryChoices(now, { cinema: null, party: 2, minScore: null }, had)).toEqual(now);
  });

  it("does not take back what a rare card chose", () => {
    const card = { cinema: imax, party: 2, minScore: null };
    expect(carryChoices(card, card, { ...had, minScore: 60 })).toEqual({ ...had, minScore: 60 });
    expect(carryChoices({ ...card, party: 3 }, card, had)).toEqual({ ...had, party: 3 });
  });

  it("keeps a cinema that only a correction dropped", () => {
    expect(carryChoices({ ...had, cinema: null }, { cinema: null }, { ...had, cinema: imax }).cinema).toEqual(imax);
  });
});
