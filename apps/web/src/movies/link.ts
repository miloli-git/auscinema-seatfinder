// The address of a view: docs/links.md is the contract. Every value read here is untrusted.

import { chainLabel, formatShortDate } from "../format";
import type { Chain } from "../types";
import type { CinemaRef } from "./film";
import { normalizeTitle, type TitleGroup } from "./grouping";
import { LENSES, type Lens } from "./lenses";

export const MIN_GROUP = 2;
const MAX_PARTY = 20;
const MAX_FILM_LENGTH = 200;
const MAX_ID_LENGTH = 100;
const MAX_DAY_COUNTS = 60;
const CHAINS: readonly Chain[] = ["event", "hoyts", "reading", "village"];

export interface SessionRef {
  chain: Chain;
  sessionId: string;
}

export interface FilmLink {
  /** A name from {@link nameFilms}, or whatever the address said until the film list has loaded. */
  film: string | null;
  /** null is all cinemas. */
  cinema: CinemaRef | null;
  /** null follows the film's opening day. */
  day: string | null;
  party: number;
  groupMode: boolean;
  dayCounts: ReadonlyMap<string, number>;
  sort: Lens;
  /** null is the site's default. */
  minScore: number | null;
  session: SessionRef | null;
}

export const defaultSort = (groupMode: boolean): Lens => (groupMode ? "together" : "seats");

export const EMPTY_LINK: FilmLink = {
  film: null,
  cinema: null,
  day: null,
  party: 1,
  groupMode: false,
  dayCounts: new Map(),
  sort: defaultSort(false),
  minScore: null,
  session: null,
};

export const isSession = (ref: SessionRef | null, o: SessionRef): boolean =>
  ref !== null && ref.chain === o.chain && ref.sessionId === o.sessionId;

function wholeNumber(raw: string, min: number, max: number): number | null {
  if (!/^\d{1,3}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= max ? n : null;
}

function isRealDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const ms = Date.parse(`${raw}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(raw);
}

/** "event:96", split at the first colon. */
function chainAndId(raw: string): { chain: Chain; id: string } | null {
  const colon = raw.indexOf(":");
  const chain = CHAINS.find((c) => c === raw.slice(0, colon));
  const id = raw.slice(colon + 1);
  return chain && id && id.length <= MAX_ID_LENGTH ? { chain, id } : null;
}

/**
 * Reads an address. `issues` says, for the reader, what could not be used. It never repeats the value, and
 * never names what is shown instead: the reader can change that while the message stays.
 */
export function parseLink(search: string, today: string): { link: FilmLink; issues: string[] } {
  const params = new URLSearchParams(search);
  const issues: string[] = [];
  const read = <T,>(name: string, parse: (raw: string) => T | null, issue: string): T | null => {
    const raw = params.get(name);
    if (raw === null) return null;
    const value = parse(raw);
    if (value === null) issues.push(issue);
    return value;
  };

  const cinema = read(
    "cinema",
    (raw): CinemaRef | null => {
      const ref = chainAndId(raw);
      return ref && { chain: ref.chain, cinemaId: ref.id };
    },
    "The cinema in this link could not be read, so all cinemas are shown.",
  );
  let day = read("day", (raw) => (isRealDate(raw) ? raw : null), "The day in this link could not be read.");
  if (day !== null && day < today) {
    issues.push(`The day in this link, ${formatShortDate(day)}, has passed.`);
    day = null;
  }
  const party = read("party", (raw) => wholeNumber(raw, 1, MAX_PARTY), "The party size in this link could not be used.");

  const group = params.get("group");
  const dayCounts = new Map<string, number>();
  if (group !== null && group !== "on") {
    const parts = group.split(",");
    for (const part of parts.slice(0, MAX_DAY_COUNTS)) {
      const [date = "", people = "", ...rest] = part.split(":");
      const count = wholeNumber(people, MIN_GROUP, MAX_PARTY);
      if (rest.length === 0 && count !== null && isRealDate(date) && date >= today) dayCounts.set(date, count);
    }
    if (dayCounts.size < parts.length) issues.push("Some of the day counts in this link have passed or could not be used.");
  }

  const sort = read(
    "sort",
    (raw) => LENSES.find((l) => l.value === raw)?.value ?? null,
    "The sort in this link is not one we have.",
  );
  const minScore = read(
    "min",
    (raw) => wholeNumber(raw, 0, 100),
    "The minimum score in this link could not be used.",
  );
  const session = read(
    "session",
    (raw): SessionRef | null => {
      const ref = chainAndId(raw);
      return ref && { chain: ref.chain, sessionId: ref.id };
    },
    "The session in this link could not be read.",
  );

  return {
    link: {
      film: params.get("film"),
      cinema,
      day,
      party: party ?? EMPTY_LINK.party,
      groupMode: group !== null,
      dayCounts,
      sort: sort ?? defaultSort(group !== null),
      minScore,
      session,
    },
    issues,
  };
}

/** The party for one day, which Plan group can set apart from the others. */
export const partyOn = ({ groupMode, dayCounts, party }: FilmLink, day: string | null): number =>
  groupMode ? ((day !== null && dayCounts.get(day)) || Math.max(MIN_GROUP, party)) : party;

/** The sort for the next film: one the reader chose, or that film's default. */
export const carriedSort = ({ sort, groupMode }: FilmLink): Lens =>
  sort === defaultSort(groupMode) ? defaultSort(false) : sort;

/** The part of a link that every page shares. Changed on one page, it is changed on all. */
export type Choices = Pick<FilmLink, "cinema" | "party" | "minScore">;

export const choicesOf = ({ cinema, party, minScore }: FilmLink): Choices => ({ cinema, party, minScore });

export const sameCinema = (a: CinemaRef | null, b: CinemaRef | null): boolean =>
  a === null || b === null ? a === b : a.chain === b.chain && a.cinemaId === b.cinemaId;

/**
 * The choices for a page someone goes back to. They are those on screen now, except that one the site made,
 * such as a rare card's party of two, gives way to what the page had.
 */
export function carryChoices(now: Choices, bySite: Partial<Choices>, had: Choices): Choices {
  return {
    cinema: bySite.cinema !== undefined && sameCinema(bySite.cinema, now.cinema) ? had.cinema : now.cinema,
    party: bySite.party === now.party ? had.party : now.party,
    minScore: bySite.minScore === now.minScore ? had.minScore : now.minScore,
  };
}

/** The query string for a view, with every default left out. The film list holds only the shared choices. */
export function formatLink(link: FilmLink): string {
  const params = new URLSearchParams();
  const onFilm = link.film !== null;
  if (link.film !== null) params.set("film", link.film);
  if (link.cinema) params.set("cinema", `${link.cinema.chain}:${link.cinema.cinemaId}`);
  if (onFilm && link.day !== null) params.set("day", link.day);
  if (link.party !== EMPTY_LINK.party) params.set("party", String(link.party));
  if (onFilm && link.groupMode) {
    const counts = [...link.dayCounts].sort(([a], [b]) => a.localeCompare(b)).map(([date, n]) => `${date}:${n}`);
    params.set("group", counts.join(",") || "on");
  }
  if (onFilm && link.sort !== defaultSort(link.groupMode)) params.set("sort", link.sort);
  if (link.minScore !== null) params.set("min", String(link.minScore));
  if (onFilm && link.session) params.set("session", `${link.session.chain}:${link.session.sessionId}`);
  // Both are legal in a query, and the link stays readable.
  const query = params.toString().replace(/%3A/g, ":").replace(/%2C/g, ",");
  return query && `?${query}`;
}

/**
 * A readable name per film, from its matched title. A chain's extra listing of the same title, or one
 * with no title, adds its chain ("dune.hoyts"), never its id: ids change.
 */
export function nameFilms(groups: readonly TitleGroup[]): Map<string, TitleGroup> {
  const names = new Map<string, TitleGroup>();
  const slug = (title: string): string => title.replace(/ /g, "-");
  const isExtra = (g: TitleGroup): boolean =>
    normalizeTitle(g.displayTitle) === "" || g.entries.some((e) => g.key.endsWith(`#${e.movieKey}`));

  for (const g of groups) if (!isExtra(g)) names.set(slug(g.key), g);
  const extras = groups.filter(isExtra).sort((a, b) => (a.key < b.key ? -1 : 1));
  for (const g of extras) {
    const base = `${slug(normalizeTitle(g.displayTitle) || "untitled")}.${g.entries[0]!.chain}`;
    let name = base;
    for (let n = 2; names.has(name); n++) name = `${base}.${n}`;
    names.set(name, g);
  }
  return names;
}

/** The title a group was made from, without the movieKey that sets a chain's extra listing apart. */
function sharedKey(g: TitleGroup): string {
  const extra = g.entries.find((e) => g.key.endsWith(`#${e.movieKey}`));
  return extra ? g.key.slice(0, -(extra.movieKey.length + 1)) : g.key;
}

/** One chain's movieKeys for the same title under other names, by name. */
export function otherListings(names: ReadonlyMap<string, TitleGroup>, group: TitleGroup, chain: Chain): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const [name, g] of names) {
    if (g.key === group.key || sharedKey(g) !== sharedKey(group)) continue;
    const keys = g.entries.filter((e) => e.chain === chain).map((e) => e.movieKey);
    if (keys.length > 0) found.set(name, keys);
  }
  return found;
}

/** Finds a film by its name in a link, or by any chain's spelling of the title. `exact` is false for a stand-in. */
export function findFilm(names: ReadonlyMap<string, TitleGroup>, wanted: string): { name: string; exact: boolean } | null {
  if (wanted.length > MAX_FILM_LENGTH) return null;
  if (names.has(wanted)) return { name: wanted, exact: true };
  const byTitle = (raw: string): string | null => {
    const title = normalizeTitle(raw);
    if (title === "") return null;
    for (const [name, g] of names) {
      if (g.key === title || g.entries.some((e) => normalizeTitle(e.title) === title)) return name;
    }
    return null;
  };
  const same = byTitle(wanted);
  if (same !== null) return { name: same, exact: true };
  const main = /^(.+?)\.(?:event|hoyts|reading|village)(?:\.\d+)?$/.exec(wanted)?.[1];
  const standIn = main === undefined ? null : byTitle(main);
  return standIn === null ? null : { name: standIn, exact: false };
}

export const FILM_GONE =
  "The film in this link is not on the list now. It may have finished, or its title may have changed.";
export const LISTING_GONE = "The listing in this link is gone. This is the film's main listing.";
export const SESSION_GONE = "That session has started or is no longer listed.";
export const CINEMA_GONE = "We have no sessions for this film at the cinema asked for, so all cinemas are shown.";
export const CINEMA_UNCOVERED = "The film list does not cover the cinema asked for, so all cinemas are shown.";
export const CINEMA_OTHER = "That session is at another cinema, so all cinemas are shown.";
export const sessionUnchecked = (chain: Chain): string =>
  `We have no ${chainLabel(chain)} data for this film, so the session in this link could not be checked.`;
export const sessionUnknown = (chain: Chain): string =>
  `${chainLabel(chain)} could not be fully loaded, so the session in this link cannot be shown now.`;
