import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { sydneyNow } from "../format";
import { useDebouncedValue } from "../useDebouncedValue";
import { EMPTY_LINK, findFilm, FILM_GONE, formatLink, LISTING_GONE, parseLink, type FilmLink } from "./link";
import type { TitleGroup } from "./grouping";

const WRITE_MS = 300;
export const SEARCH_VIEW = "?view=search";

/** Kept in history.state, so it survives a reload. */
interface Entry {
  /** Steps back to the page this one was opened from. Missing when it was opened by a link. */
  up?: number;
  /** A seat map, with the same film without it one step back. */
  map?: boolean;
}

const entry = (): Entry => (window.history.state as Entry | null) ?? {};

function write(how: "pushState" | "replaceState", state: Entry, query: string): void {
  try {
    window.history[how](state, "", query || window.location.pathname);
  } catch {
    // Safari throws after about 100 writes in a few seconds. The view on screen is still right.
  }
}

/** Opens a page of this site on top of the current one. */
export function pushPage(query: string): void {
  write("pushState", { up: 1 }, query);
}

/** Steps back to the page this one was opened from. False when there is none, as after opening a link. */
export function stepUp(): boolean {
  const { up } = entry();
  if (!up) return false;
  window.history.go(-up);
  return true;
}

const readAddress = () => parseLink(window.location.search, sydneyNow().date);

/**
 * Keeps the film view and the address in step. A film and a seat map each get a history entry.
 * Everything else rewrites the current one, so going back never replays a setting.
 */
export function useLink(films: ReadonlyMap<string, TitleGroup> | null) {
  const [opened] = useState(readAddress);
  const [link, setLink] = useState<FilmLink>(opened.link);
  const [notices, setNotices] = useState<readonly string[]>(opened.issues);
  const [mapOpen, setMapOpen] = useState(false);
  /** True from asking the browser to step back off a closed map until it has. */
  const steppingBack = useRef(false);
  const [steps, setSteps] = useState(0);
  const shownFilm = useRef(link.film);

  // An empty list says nothing about any film, so the address stays as it was.
  const checked = films !== null && films.size > 0;
  if (checked && link.film !== null && !films.has(link.film)) {
    const found = findFilm(films, link.film);
    if (found) {
      setLink({ ...link, film: found.name });
      if (!found.exact) setNotices([LISTING_GONE, ...notices]);
    } else {
      setLink({ ...EMPTY_LINK, party: link.party, minScore: link.minScore });
      setNotices([FILM_GONE]);
    }
  }

  useEffect(() => {
    shownFilm.current = link.film;
  }, [link.film]);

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
      setLink((now) => (target.film === null ? { ...target, party: now.party, minScore: now.minScore } : target));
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
    if (session === null && entry().map) {
      steppingBack.current = true;
      window.history.back();
    } else if (session !== null && mapOpen && !entry().map) {
      // Also for a map opened by a link, so going back closes it before it leaves the site.
      const { up } = entry();
      write("replaceState", entry(), withoutMap);
      write("pushState", { map: true, ...(up && { up: up + 1 }) }, query);
    }
  }, [film, session, mapOpen, query, withoutMap, steps]);

  const change = useCallback((patch: Partial<FilmLink>) => setLink((now) => ({ ...now, ...patch })), []);
  /** Drops what the loaded film shows to be out of date, and says so. */
  const correct = useCallback((patch: Partial<FilmLink>, why: readonly string[]) => {
    setLink((now) => ({ ...now, ...patch }));
    setNotices((now) => [...new Set([...now, ...why])]);
  }, []);
  const clearNotices = useCallback(() => setNotices([]), []);
  const openFilm = useCallback(
    (name: string, at: Partial<FilmLink> = {}) => {
      const next: FilmLink = { ...EMPTY_LINK, party: link.party, minScore: link.minScore, ...at, film: name };
      pushPage(formatLink(next));
      setLink(next);
      setNotices([]);
    },
    [link.party, link.minScore],
  );
  const openList = useCallback(() => {
    if (stepUp()) return;
    pushPage("");
    setLink((now) => ({ ...EMPTY_LINK, party: now.party, minScore: now.minScore }));
    setNotices([]);
  }, []);

  return { link, notices, change, correct, clearNotices, openFilm, openList, setMapOpen };
}
