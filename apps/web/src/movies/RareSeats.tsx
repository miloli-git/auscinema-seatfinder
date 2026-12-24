import { chainLabel, formatShortDate, formatTime, isUpcoming } from "../format";
import type { TitleGroup } from "./grouping";
import { displayMovieTitle } from "./present";
import type { CatalogCinema, RareSession } from "./types";

/** The API judges sessions by two good seats side by side. */
export const PAIR = 2;

interface Props {
  /** Rarest first. */
  sessions: readonly RareSession[];
  films: readonly TitleGroup[];
  cinemas: readonly CatalogCinema[];
  onSelect: (film: TitleGroup, session: RareSession) => void;
}

/** Sessions with a good pair that few like them have, or nothing at all when there are none. */
export function RareSeats({ sessions, films, cinemas, onSelect }: Props) {
  const cards = sessions.flatMap((s) => {
    const film = films.find((g) => g.entries.some((e) => e.movieKey === s.movieKey));
    // The page may have been open since before a session started.
    return film && isUpcoming(s.startsAt) ? [{ film, s }] : [];
  });
  if (cards.length === 0) return null;
  const cinemaName = (s: RareSession): string =>
    s.cinemaName.trim() ||
    cinemas.find((c) => c.chain === s.chain && c.id === s.cinemaId)?.name?.trim() ||
    chainLabel(s.chain);
  return (
    <section className="rareseats" aria-labelledby="rareseats-title">
      <div className="rareseats__head">
        <h2 id="rareseats-title">Rare seats</h2>
        <p>Few sessions like these have a good pair</p>
      </div>
      <ul className="rareseats__row">
        {cards.map(({ film, s }) => (
          <li key={`${s.chain}:${s.sessionId}`}>
            <button type="button" className="rarecard" data-place={`rare:${s.sessionId}`} onClick={() => onSelect(film, s)}>
              <span className="rarecard__title">
                {displayMovieTitle(film.displayTitle, film.entries[0]!.chain)}
              </span>
              <span>{cinemaName(s)}</span>
              <span>
                {formatShortDate(s.date)}, {formatTime(s.startsAt)}
              </span>
              <strong>
                Good pair left in {s.withPair} of {s.outOf}
              </strong>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
