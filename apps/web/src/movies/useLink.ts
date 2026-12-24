import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sydneyNow } from "../format";
import { useDebouncedValue } from "../useDebouncedValue";
import {
  carriedSort,
  carryChoices,
  choicesOf,
  EMPTY_LINK,
  findFilm,
  FILM_GONE,
  formatLink,
  LISTING_GONE,
  MIN_GROUP,
  parseLink,
  sameCinema,
  type Choices,
  type FilmLink,
} from "./link";
import type { TitleGroup } from "./grouping";

const WRITE_MS = 300;
export const SEARCH_VIEW = "?view=search";

/** Kept in history.state, so it survives a reload. */
interface Entry {
  /** Steps back to the page this one was opened from. Missing when it was opened by a link. */
  up?: number;
  /** A seat map. The same film without it is one step back, unless `fromList` is set. */
  map?: boolean;
  /** A seat map opened straight from the film list, which is one step back. */
  fromList?: boolean;
  /** Choices the site made for this film, not the reader. */
  bySite?: Partial<Choices>;
  /** The live search, opened from a film and not from the film list. */
  fromFilm?: boolean;
}

/** How a seat map shows: over the whole page, or beside the film's sessions. */
export type MapPlace = "sheet" | "panel";

const entry = (): Entry => (window.history.state as Entry | null) ?? {};

/** Left out when empty: an entry that has it goes back to its own choices. */
const madeBySite = (made: Partial<Choices>): Entry => (Object.keys(made).length > 0 ? { bySite: made } : {});

function write(how: "pushState" | "replaceState", state: Entry, query: string): void {
  try {
    window.history[how](state, "", query || window.location.pathname);
  } catch {
    // Safari throws after about 100 writes in a few seconds. The view on screen is still right.
  }
}

/** Opens a page of this site on top of the current one. */
export function pushPage(query: string, fromFilm = false): void {
  write("pushState", { up: 1, ...(fromFilm && { fromFilm }) }, query);
}

export const openedFromFilm = (): boolean => entry().fromFilm === true;

/** Steps back to the page this one was opened from. False when there is none, as after opening a link. */
export function stepUp(): boolean {
  const { up } = entry();
  if (!up) return false;
  window.history.go(-up);
  return true;
}

/** A party set since the address of the page to open was written. */
export interface CarriedParty {
  party: number;
  /** Set in the live search, which in Plan group is for the day it was opened from. */
  bySearch: boolean;
}

function withParty(link: FilmLink, { party, bySearch }: CarriedParty): FilmLink {
  if (!bySearch || !link.groupMode || link.day === null) return { ...link, party };
  return { ...link, dayCounts: new Map(link.dayCounts).set(link.day, Math.max(MIN_GROUP, party)) };
}

const readAddress = () => parseLink(window.location.search, sydneyNow().date);

/**
 * Keeps the film view and the address in step. A film and a seat map each get a history entry.
 * Everything else rewrites the current one, so going back never replays a setting.
 */
export function useLink(films: ReadonlyMap<string, TitleGroup> | null, party: CarriedParty | null = null) {
  const [opened] = useState(() => {
    const { link: read, issues } = readAddress();
    return { link: party === null ? read : withParty(read, party), issues };
  });
  const [link, setLink] = useState<FilmLink>(opened.link);
  const [notices, setNotices] = useState<readonly string[]>(opened.issues);
  const [mapOpen, setMapOpen] = useState<MapPlace | null>(null);
  const bySite = useRef<Partial<Choices>>(entry().bySite ?? {});
  /** The film last on screen. The next one keeps its sort, and the same one its Plan group too. */
  const lastFilm = useRef<FilmLink | null>(null);
  /** True from asking the browser to step back off a closed map until it has. */
  const steppingBack = useRef(false);
  const [steps, setSteps] = useState(0);
  const shownFilm = useRef(link.film);
  const shownCinema = useRef(link.cinema);

  // An empty list says nothing about any film, so the address stays as it was.
  const checked = films !== null && films.size > 0;
  if (checked && link.film !== null && !films.has(link.film)) {
    const found = findFilm(films, link.film);
    if (found) {
      setLink({ ...link, film: found.name });
      if (!found.exact) setNotices([LISTING_GONE, ...notices]);
    } else {
      setLink({ ...EMPTY_LINK, ...choicesOf(link) });
      setNotices([FILM_GONE]);
    }
  }

  useEffect(() => {
    shownFilm.current = link.film;
    shownCinema.current = link.cinema;
    if (link.film !== null) lastFilm.current = link;
  }, [link]);

  useEffect(() => {
    // Closing a map steps back, which would otherwise return the page to where it was when the map opened.
    window.history.scrollRestoration = "manual";
    const onPop = (): void => {
      if (steppingBack.current) {
        steppingBack.current = false;
        setSteps((n) => n + 1);
        return;
      }
      if (window.location.search === SEARCH_VIEW) return;
      const { link: target, issues } = readAddress();
      if (target.film !== null && target.film === shownFilm.current) {
        // Only the map opens or closes: the settings on screen stay, and so does what we said about the link.
        setLink((now) => ({ ...now, session: target.session }));
        return;
      }
      if (target.film === null) {
        const made = bySite.current;
        setLink((now) => ({ ...target, ...carryChoices(choicesOf(now), made, choicesOf(target)) }));
      } else if (entry().bySite) {
        setLink(target);
      } else {
        const { up, fromList } = entry();
        // The session is dropped below. Its film takes this entry, or closing the map would step back to the list.
        if (fromList && !sameCinema(shownCinema.current, target.cinema)) {
          write("replaceState", { ...(up && { up }) }, window.location.search);
        }
        // The day and session belong to the cinema this film had when it was left.
        setLink((now) => ({
          ...target,
          ...choicesOf(now),
          ...(!sameCinema(now.cinema, target.cinema) && { day: null, session: null }),
        }));
      }
      bySite.current = entry().bySite ?? {};
      setNotices(issues);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const query = checked ? formatLink(link) : null;
  const settled = useDebouncedValue(query, WRITE_MS);
  useEffect(() => {
    if (query === null || settled !== query || steppingBack.current) return;
    if (window.location.search !== query) write("replaceState", entry(), query);
  }, [query, settled, steps]);

  const { film, session } = link;
  const withoutMap = formatLink({ ...link, session: null });
  // In the same frame as the map, or a quick back would leave the site.
  useLayoutEffect(() => {
    if (film === null || query === null || steppingBack.current) return;
    const { up, map, fromList } = entry();
    if (session === null && map) {
      steppingBack.current = true;
      window.history.back();
    } else if (session !== null && (fromList ? mapOpen === "panel" : mapOpen && !map)) {
      // Also for a map opened by a link, so going back closes it before it leaves the site. Beside the
      // sessions, closing a map opened from the list leaves the film on screen, so it gets its own step too.
      const kept = madeBySite(bySite.current);
      write("replaceState", { ...kept, ...(up && { up }) }, withoutMap);
      write("pushState", { ...kept, map: true, ...(up && { up: up + 1 }) }, query);
    }
  }, [film, session, mapOpen, query, withoutMap, steps]);

  const change = useCallback((patch: Partial<FilmLink>) => setLink((now) => ({ ...now, ...patch })), []);
  /** Drops what the loaded film shows to be out of date, and says so. */
  const correct = useCallback((patch: Partial<FilmLink>, why: readonly string[]) => {
    if (patch.cinema !== undefined) bySite.current = { ...bySite.current, cinema: patch.cinema };
    // A session that has gone leaves its film on screen, not the list it was opened from.
    if (patch.session === null && entry().fromList) write("replaceState", { up: entry().up, ...madeBySite(bySite.current) }, window.location.search);
    setLink((now) => ({ ...now, ...patch }));
    setNotices((now) => [...new Set([...now, ...why])]);
  }, []);
  const clearNotices = useCallback(() => setNotices([]), []);
  /** Puts what is on screen in the address, for when this page is left. `day` is for a day the link leaves open. */
  const settle = useCallback(
    (day: string | null = link.day) => {
      const left = query === null ? null : formatLink({ ...link, day });
      if (left !== null && window.location.search !== left) write("replaceState", entry(), left);
    },
    [link, query],
  );
  /** Opens a film, or one of its sessions when `at` has one. Choices in `at` that differ are the site's. */
  const openFilm = useCallback(
    (name: string, at: Partial<FilmLink> = {}) => {
      settle();
      const last = lastFilm.current ?? EMPTY_LINK;
      const { groupMode, dayCounts, sort } =
        last.film === name && !at.session ? last : { ...EMPTY_LINK, sort: carriedSort(last) };
      const next: FilmLink = { ...EMPTY_LINK, groupMode, dayCounts, sort, ...choicesOf(link), ...at, film: name };
      const { cinema, party, minScore } = at;
      bySite.current = {
        ...(cinema !== undefined && { cinema }),
        ...(party !== undefined && { party }),
        ...(minScore !== undefined && { minScore }),
      };
      write("pushState", { up: 1, ...madeBySite(bySite.current), ...(at.session && { map: true, fromList: true }) }, formatLink(next));
      setLink(next);
      setNotices([]);
    },
    [link, settle],
  );
  const openList = useCallback(() => {
    if (stepUp()) return;
    const next = { ...EMPTY_LINK, ...choicesOf(link) };
    pushPage(formatLink(next));
    setLink(next);
    setNotices([]);
  }, [link]);
  const closeMap = useCallback(() => {
    if (entry().fromList) window.history.back();
    else change({ session: null });
  }, [change]);

  return { link, notices, change, correct, clearNotices, openFilm, openList, closeMap, settle, setMapOpen };
}
