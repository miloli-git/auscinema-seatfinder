// What is on at one cinema, film by film. It uses the film screen's own rules for "good" and "still to
// come", so the two pages cannot disagree.

import { relativeTimeAgo } from "../format";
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
  /** When each session still to come was checked, latest first. */
  checks: string[];
}

const HOUR = 3_600_000;

/** Rounded up, so "in the last" stays true. */
function inTheLast(iso: string, now: number): string {
  const hours = Math.max(1, Math.ceil((now - Date.parse(iso)) / HOUR));
  if (hours === 1) return "in the last hour";
  return hours <= 48 ? `in the last ${hours} hours` : `in the last ${Math.ceil(hours / 24)} days`;
}

/** How old the checks are, so that one old check does not speak for the whole list. `checks` is latest first. */
export function checkedLine(checks: readonly string[], now: number = Date.now()): string | null {
  const oldest = checks.at(-1);
  if (oldest === undefined) return null;
  // The first position that covers more than half.
  const most = inTheLast(checks[Math.floor(checks.length / 2)]!, now);
  return most === inTheLast(oldest, now) ? `Checked ${most}.` : `Most checked ${most}, the oldest ${relativeTimeAgo(oldest, now)}.`;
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
  const checks: string[] = [];
  for (const o of options) {
    if (!isStillToCome(o, now)) continue;
    checks.push(o.freshness.asOf);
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
  return { films, unlisted, checks: checks.sort().reverse() };
}
