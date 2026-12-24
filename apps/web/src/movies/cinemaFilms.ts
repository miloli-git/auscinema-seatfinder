// What is on at one cinema, film by film. It uses the film screen's own rules for "good" and "still to
// come", so the two pages cannot disagree.

import { isStillToCome } from "./film";
import type { TitleGroup } from "./grouping";
import { hasGoodSeats } from "./present";
import type { SortMode } from "./sort";
import type { CinemaOption } from "./types";

export interface CinemaFilm {
  film: TitleGroup;
  /** Sessions still to come, soonest first. */
  sessions: CinemaOption[];
  /** Those with good seats for the whole party together, soonest first. */
  good: CinemaOption[];
}

export interface CinemaFilms {
  films: CinemaFilm[];
  /** True when a session's film is not on the page's list, as when the page has been open for long. */
  unlisted: boolean;
  /** When the session checked longest ago was checked. null when there are none. */
  oldestCheck: string | null;
}

const startOf = (o: CinemaOption): string => o.startsAt || `${o.date}T99`;

/** Films with good seats first, each part in the chosen order. */
export function cinemaFilms(
  groups: readonly TitleGroup[],
  options: readonly CinemaOption[],
  now: { date: string; time: string },
  sort: SortMode,
): CinemaFilms {
  const groupOf = new Map(groups.flatMap((g) => g.entries.map((e) => [e.movieKey, g] as const)));
  const byFilm = new Map<TitleGroup, CinemaOption[]>();
  let unlisted = false;
  let oldestCheck: string | null = null;
  for (const o of options) {
    if (!isStillToCome(o, now)) continue;
    if (oldestCheck === null || o.freshness.asOf < oldestCheck) oldestCheck = o.freshness.asOf;
    const group = groupOf.get(o.movieKey);
    if (group) byFilm.set(group, [...(byFilm.get(group) ?? []), o]);
    else unlisted = true;
  }
  const films = [...byFilm].map(([film, all]): CinemaFilm => {
    const sessions = all.sort((a, b) => (startOf(a) < startOf(b) ? -1 : 1));
    return { film, sessions, good: sessions.filter(hasGoodSeats) };
  });
  films.sort(
    (a, b) =>
      Number(b.good.length > 0) - Number(a.good.length > 0) ||
      (sort === "sessions" ? b.sessions.length - a.sessions.length : 0) ||
      a.film.displayTitle.toLowerCase().localeCompare(b.film.displayTitle.toLowerCase()),
  );
  return { films, unlisted, oldestCheck };
}
