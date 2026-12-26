import { formatShortDate, formatTime, relativeTimeAgo, seatQuality } from "../format";
import type { CinemaFilm } from "./cinemaFilms";
import type { TitleGroup } from "./grouping";
import { cardPosterUrl, displayMovieTitle, optionFormatBadge } from "./present";
import type { CinemaOption } from "./types";

const NEXT_SHOWN = 5;
/** One film has the page to itself. */
const NEXT_SHOWN_ALONE = 12;

interface Props {
  films: readonly CinemaFilm[];
  /** Only one film is on at this cinema, rather than one left by a search. */
  alone: boolean;
  onSelect: (film: TitleGroup) => void;
  onSelectSession: (film: TitleGroup, session: CinemaOption) => void;
}

const count = (n: number): string => (n === 1 ? "1 session" : `${n} sessions`);
const isOld = (o: CinemaOption): boolean => o.freshness.state === "stale";
const newestCheck = (sessions: readonly CinemaOption[]): string =>
  relativeTimeAgo(sessions.map((o) => o.freshness.asOf).sort().at(-1)!);

function seatsLine({ sessions, good }: CinemaFilm): string {
  if (good.length > 0) {
    const line = `Good seats in ${good.length} of ${count(sessions.length)}`;
    return good.every(isOld) ? `${line} when last checked, ${newestCheck(good)}. They may have gone` : line;
  }
  // An old check cannot say that none are left now.
  const old = sessions.filter(isOld);
  return old.length > 0 ? `No good seats when last checked, ${newestCheck(old)}` : "No good seats left";
}

function SessionButton({ session: o, onClick }: { session: CinemaOption; onClick: () => void }) {
  const format = optionFormatBadge(o)?.label ?? "Standard";
  const day = formatShortDate(o.date);
  // A session cached without a start time still has a day.
  const time = o.startsAt ? formatTime(o.startsAt) : "Time not known";
  const old = isOld(o) ? `checked ${relativeTimeAgo(o.freshness.asOf)}` : null;
  return (
    <button
      type="button"
      className="goodsess"
      data-place={`${o.chain}:${o.sessionId}`}
      aria-label={[day, time, format, `score ${o.bestBlockScore}`, old].filter(Boolean).join(", ")}
      onClick={onClick}
    >
      <span className="goodsess__when">
        {day} <b>{time}</b>
      </span>
      <span className="goodsess__format">{[format, old].filter(Boolean).join(" · ")}</span>
      <span className="score" data-q={seatQuality(o.bestBlockScore!)}>
        {o.bestBlockScore}
      </span>
    </button>
  );
}

/** Each film at one cinema, with its next sessions that have good seats. */
export function CinemaFilmList({ films, alone, onSelect, onSelectSession }: Props) {
  const shown = alone ? NEXT_SHOWN_ALONE : NEXT_SHOWN;
  return (
    <ul className={`cinemafilms${alone ? " cinemafilms--alone" : ""}`}>
      {films.map((entry) => {
        const { film, sessions, good } = entry;
        const poster = film.entries.find((e) => e.posterUrl)?.posterUrl;
        const title = displayMovieTitle(film.displayTitle, film.entries[0]!.chain);
        const [first, last] = [sessions[0]!.date, sessions.at(-1)!.date];
        const all =
          (sessions.length === 1 ? "See the session" : `See all ${count(sessions.length)}`) +
          (first === last ? ` on ${formatShortDate(last)}` : ` to ${formatShortDate(last)}`);
        return (
          <li key={film.key} className="cinemafilm">
            {poster && (
              <span className="cinemafilm__art">
                <img src={cardPosterUrl(poster)} alt="" loading="lazy" />
              </span>
            )}
            <div className="cinemafilm__body">
              <h3 className="cinemafilm__title">{title}</h3>
              <p className="cinemafilm__seats" data-none={good.length === 0 || undefined}>
                {seatsLine(entry)}
              </p>
              {good.length > 0 && (
                <ul className="goodsessions" aria-label="Next sessions with good seats">
                  {good.slice(0, shown).map((o) => (
                    <li key={o.sessionId}>
                      <SessionButton session={o} onClick={() => onSelectSession(film, o)} />
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                className="btn btn--ghost cinemafilm__all"
                data-place={`film:${film.key}`}
                aria-label={`${all}: ${title}`}
                onClick={() => onSelect(film)}
              >
                {all}
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
