import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CopyLink } from "../components/CopyLink";
import { MinScoreControl } from "../components/MinScoreControl";
import { formatShortDate, sydneyNow } from "../format";
import { useMediaQuery } from "../useMediaQuery";
import { composeHeaderSummary, missingChainsNote } from "./availabilityPresent";
import { CinemaRow } from "./CinemaRow";
import { CinemaPicker } from "./CinemaPicker";
import { cinemaRows } from "./cinemaRows";
import { DateAvailabilityStrip } from "./DateAvailabilityStrip";
import { cinemaStanding, isCinema, type CinemaRef, type Film } from "./film";
import { FilmControls } from "./FilmControls";
import type { TitleGroup } from "./grouping";
import {
  CINEMA_GONE,
  CINEMA_OTHER,
  defaultSort,
  formatLink,
  isSession,
  MIN_GROUP,
  otherListings,
  partyOn as partyOnDay,
  sameCinema as isSameCinema,
  SESSION_GONE,
  sessionUnchecked,
  sessionUnknown,
  type FilmLink,
} from "./link";
import { LinkNotice } from "./LinkNotice";
import { OptionSeatMapPanel, SEAT_PANEL_TITLE_ID } from "./OptionSeatMapPanel";
import { dayNotice, displayMovieTitle, hasGoodSeats } from "./present";
import { SeatSheet } from "./SeatSheet";
import type { CatalogCinema, Option } from "./types";
import { useFilm } from "./useFilm";
import type { MapPlace } from "./useLink";
import { useOtherListing } from "./useOtherListing";
import { useSeatMap } from "./useSeatMap";

// Same width as the .filmstage columns in styles.css.
const SIDE_BY_SIDE = "(min-width: 980px)";

interface Props {
  film: TitleGroup;
  /** Every film by its name in a link. */
  films: ReadonlyMap<string, TitleGroup>;
  /** Names a chosen cinema whose own chain did not load. */
  catalogCinemas: readonly CatalogCinema[];
  /** Everything the address holds: the day, party, sort and session on screen. */
  link: FilmLink;
  /** What the link asked for and could not have. */
  notices: readonly string[];
  minScore: number;
  onChange: (patch: Partial<FilmLink>) => void;
  onMinScoreChange: (n: number) => void;
  /** Drops a part of the link that the loaded film shows to be out of date. */
  onCorrect: (patch: Partial<FilmLink>, why: readonly string[]) => void;
  /** The reader has chosen a cinema, a day or a time, so the notices are done with. */
  onMoveOn: () => void;
  onMapOpen: (place: MapPlace | null) => void;
  /** Steps back to the page the map was opened from: this one, or the film list. */
  onCloseMap: () => void;
  onBack: () => void;
  /** Opens the live search for this film on the day on screen. */
  onSearchLive: (day: string | null) => void;
}

/** The first day with good seats, else the first with good seats when last checked, else the first with sessions. */
function openingDay({ availability, options }: Film): string | null {
  const day = availability.earliest ?? availability.earliestStale;
  if (day) return day.date;
  const dates = options.map((o) => o.date).sort();
  return dates[0] ?? availability.dates[0]?.date ?? null;
}

function failureNote(film: Film): string | null {
  const whole = film.chains.filter((c) => c.status === "failed").map((c) => c.chain);
  const part = film.failedChains.filter((c) => !whole.includes(c));
  const notes = [
    whole.length > 0 && missingChainsNote(whole),
    part.length > 0 && `${missingChainsNote(part)} for some days`,
  ].filter(Boolean);
  return notes.length > 0 ? `${notes.join(". ")}.` : null;
}

const at = (cinema: { name: string } | null): string => (cinema ? ` at ${cinema.name}` : "");

const atStart = (cinema: { name: string } | null, sentence: string): string =>
  cinema ? `At ${cinema.name}, ${sentence[0]!.toLowerCase()}${sentence.slice(1)}` : sentence;

/** One film: a day at a time, one row per cinema. */
export function FilmScreen({
  film: group,
  films,
  catalogCinemas,
  link,
  notices,
  minScore,
  onChange,
  onMinScoreChange,
  onCorrect,
  onMoveOn,
  onMapOpen,
  onCloseMap,
  onBack,
  onSearchLive,
}: Props) {
  const { party, groupMode, dayCounts, sort: lens, session, cinema } = link;
  const [moreOpen, setMoreOpen] = useState(false);

  const groupParty = Math.max(MIN_GROUP, party);
  const partyOn = (date: string): number => partyOnDay(link, date);

  const state = useFilm(
    {
      entries: group.entries,
      party: groupMode ? groupParty : party,
      minScore,
      dayCounts: groupMode ? dayCounts : undefined,
    },
    cinema,
  );
  const film = state.status === "ready" ? state.film : null;
  const whole = (state.status !== "idle" && state.status !== "loading" && state.whole) || null;
  // Keeps the day strip and the cinemas in place while a change of party or score loads.
  const [last, setLast] = useState<{ film: Film; whole: Film; cinema: CinemaRef | null } | null>(null);
  if (state.status === "ready" && film !== last?.film) setLast({ film: state.film, whole: state.whole, cinema });
  const sameCinema = last !== null && (cinema === null ? last.cinema === null : isCinema(last.cinema, cinema));
  const shown = film ?? (sameCinema ? last.film : null);
  const listing = whole ?? last?.whole ?? null;

  const standing = whole && cinema ? cinemaStanding(whole, cinema) : null;
  const chosen =
    cinema === null || standing === "gone"
      ? null
      : (listing?.cinemas.find((c) => isCinema(cinema, c)) ?? {
          ...cinema,
          name: catalogCinemas.find((c) => c.chain === cinema.chain && c.id === cinema.cinemaId)?.name || "Chosen cinema",
        });

  // Held while the list loads again, and after the session starts.
  const [held, setHeld] = useState<Option | null>(null);
  const listed = whole?.options.find((o) => isSession(session, o));
  if (listed && listed !== held) setHeld(listed);
  const selected = held && isSession(session, held) ? held : null;
  const seats = useSeatMap(selected);

  const today = sydneyNow().date;
  const picked = link.day !== null && link.day >= today ? link.day : null;
  const opening = shown && openingDay(shown);
  const day = (selected && selected.date >= today ? selected.date : null) ?? picked ?? opening;

  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const sideBySide = useMediaQuery(SIDE_BY_SIDE);

  // The film list is long, so without this the film would open part way down.
  useEffect(() => {
    document.documentElement.scrollTop = 0;
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const selectedId = selected?.sessionId ?? null;
  const dayOptions = useMemo(() => film?.options.filter((o) => o.date === day) ?? [], [film, day]);
  const rows = useMemo(() => cinemaRows(dayOptions, lens), [dayOptions, lens]);

  const mapPlace = selected === null ? null : sideBySide ? "panel" : "sheet";
  useLayoutEffect(() => {
    onMapOpen(mapPlace);
    return () => onMapOpen(null);
  }, [mapPlace, onMapOpen]);

  // While a chain is missing, neither the session nor the day is known to be gone.
  const missingSession = whole !== null && !selected ? session : null;
  const sessionChainFailed = missingSession !== null && whole !== null && whole.failedChains.includes(missingSession.chain);
  const listings = useMemo(
    () => (session ? otherListings(films, group, session.chain) : null),
    [films, group, session],
  );
  const lookFor =
    missingSession && listings && listings.size > 0 && !sessionChainFailed ? { session: missingSession, listings } : null;
  const openListing = useCallback((name: string) => onChange({ film: name }), [onChange]);
  const lookup = useOtherListing(lookFor, { party, minScore }, openListing);
  // The other listing may have the link's cinema and day too, so nothing is judged until it has answered.
  const looking = lookFor !== null && lookup === "looking";
  const sessionUnavailable = sessionChainFailed || (lookFor !== null && lookup === "failed");
  const sessionLost = missingSession !== null && !sessionUnavailable && !looking ? missingSession.chain : null;
  const lostChain = whole?.chains.find((c) => c.chain === sessionLost);
  const sessionChecked = lookFor !== null || (lostChain !== undefined && lostChain.status !== "not-covered");
  const cinemaLost = standing === "gone" && !looking;
  const sessionElsewhere = cinema !== null && standing !== "gone" && selected !== null && !isCinema(cinema, selected);
  const dayGone =
    film !== null &&
    picked !== null &&
    !selected &&
    !looking &&
    film.failedChains.length === 0 &&
    !film.availability.dates.some((d) => d.date === picked);
  const dayGoneNote = dayGone ? `We have no sessions for ${formatShortDate(picked)}${at(chosen)}.` : null;
  // Before paint, so a view that is about to be corrected never shows.
  useLayoutEffect(() => {
    if (sessionLost) onCorrect({ session: null }, [sessionChecked ? SESSION_GONE : sessionUnchecked(sessionLost)]);
    if (cinemaLost) onCorrect({ cinema: null }, [CINEMA_GONE]);
    if (sessionElsewhere) onCorrect({ cinema: null }, [CINEMA_OTHER]);
    if (dayGoneNote) onCorrect({ day: null }, [dayGoneNote]);
  }, [sessionLost, sessionChecked, cinemaLost, sessionElsewhere, dayGoneNote, onCorrect]);
  const allNotices = sessionUnavailable && session ? [...notices, sessionUnknown(session.chain)] : notices;

  // A link may name a session and not its day, and closing the map must not leave that day.
  const listedDay = listed?.date ?? null;
  const dayToKeep = listedDay !== null && listedDay !== link.day ? listedDay : null;
  useEffect(() => {
    if (dayToKeep !== null) onChange({ day: dayToKeep });
  }, [dayToKeep, onChange]);

  // The day the reader chose and the cinema it was chosen at, so changing back brings it back.
  const chosenDay = useRef<{ day: string; cinema: CinemaRef | null } | null>(null);
  const pickCinema = (next: CinemaRef | null): void => {
    const inNext = (o: Option): boolean => next === null || isCinema(next, o);
    // A day chosen for its good seats stays only if this cinema has some too.
    if (picked !== null && picked !== chosenDay.current?.day) chosenDay.current = { day: picked, cinema };
    const mine = chosenDay.current;
    const keepDay =
      mine !== null &&
      (next === null ||
        isSameCinema(next, mine.cinema) ||
        listing?.options.some((o) => o.date === mine.day && inNext(o) && hasGoodSeats(o)));
    onMoveOn();
    onChange({
      cinema: next && { chain: next.chain, cinemaId: next.cinemaId },
      ...(!(selected && inNext(selected)) && { session: null, day: keepDay ? mine.day : null }),
    });
  };
  const pickDay = (date: string): void => {
    onMoveOn();
    chosenDay.current = { day: date, cinema };
    onChange({ day: date, session: null });
  };
  const pickSession = (option: Option, fromKeyboard: boolean): void => {
    chosenDay.current = { day: option.date, cinema };
    flushSync(() => {
      onMoveOn();
      onChange({ day: option.date, session: { chain: option.chain, sessionId: option.sessionId } });
    });
    // The panel comes after every other time in tab order. A mouse user is still comparing times.
    if (sideBySide && fromKeyboard) document.getElementById(SEAT_PANEL_TITLE_ID)?.focus({ preventScroll: true });
  };
  // However the map was closed, going back included, focus returns to its time.
  const lastOpenId = useRef<string | null>(null);
  useEffect(() => {
    const closedId = lastOpenId.current;
    lastOpenId.current = selectedId;
    // A sheet opened by a link gives focus back to the title, which held it before.
    const focusIsFree = document.activeElement === document.body || document.activeElement === headingRef.current;
    if (selectedId !== null || closedId === null || !focusIsFree) return;
    const buttons = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-session]") ?? [])];
    // Behind the sheet the list has not moved, so it must not scroll now either.
    buttons.find((b) => b.dataset.session === closedId)?.focus({ preventScroll: !sideBySide });
  }, [selectedId, sideBySide]);
  const changeParty = (n: number): void => {
    if (!groupMode) return onChange({ party: n });
    if (day === null) return;
    // The count belongs to this day, so a new "first good day" must not swap the day underneath it.
    onChange({ day, dayCounts: new Map(dayCounts).set(day, n) });
  };
  const changeGroupMode = (on: boolean): void => onChange({ groupMode: on, sort: defaultSort(on) });

  const title = displayMovieTitle(group.displayTitle, group.entries[0]!.chain);
  // The opening day moves as seats sell, so a copied link names the day on screen.
  const shareUrl = `${window.location.origin}${window.location.pathname}${formatLink({ ...link, day })}`;
  const seatPanel = (option: Option, onClose: () => void, inSheet: boolean) => (
    <OptionSeatMapPanel
      filmTitle={title}
      option={option}
      party={partyOn(option.date)}
      minScore={minScore}
      onClose={onClose}
      seats={seats}
      {...(inSheet && { shareUrl, notices: allNotices })}
    />
  );

  const failure = film && failureNote(film);
  const dayRow = film?.availability.dates.find((d) => d.date === day);
  const dayMissing = dayRow ? (dayRow.missingChains ?? []) : (film?.failedChains ?? []);
  const notice = day && film ? dayNotice(dayOptions, film.availability.minScore, undefined, chosen?.name) : null;

  return (
    <div className="movieforward">
      <div className="movieforward__head">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          ← Films
        </button>
        <div>
          <h2 className="movieforward__title" tabIndex={-1} ref={headingRef}>
            {title}
          </h2>
          {chosen && (
            <p className="movieforward__at">
              <span>
                At <b>{chosen.name}</b>
              </span>
              <button type="button" className="linkbtn" onClick={() => pickCinema(null)}>
                See all cinemas
              </button>
            </p>
          )}
        </div>
      </div>

      <LinkNotice notices={allNotices} />

      <FilmControls
        partyLabel={groupMode && day ? formatShortDate(day) : "Party"}
        party={day ? partyOn(day) : groupMode ? groupParty : party}
        minParty={groupMode ? MIN_GROUP : 1}
        onPartyChange={changeParty}
        lens={lens}
        onLensChange={(sort) => onChange({ sort })}
        groupMode={groupMode}
        onGroupModeChange={changeGroupMode}
      />

      <div className="filmsummary">
        <p className="movieforward__availability" role="status">
          {state.status === "loading" && "Finding sessions…"}
          {film && (
            <>
              {atStart(chosen, composeHeaderSummary(film.availability, undefined, film.availability))}.
              {day !== null && day === opening && day !== today && ` Showing ${formatShortDate(day)}, not today.`}
              {failure && <strong> {failure}</strong>}
            </>
          )}
        </p>
        <div className="filmsummary__actions">
          <CinemaPicker
            cinemas={listing?.cinemas ?? []}
            missingChains={whole?.failedChains ?? []}
            chosen={chosen}
            onChange={pickCinema}
          />
          <CopyLink url={shareUrl} />
          <button
            type="button"
            className="btn btn--ghost"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            More
          </button>
        </div>
      </div>
      {moreOpen && <MinScoreControl value={minScore} onMinScoreChange={onMinScoreChange} />}
      {groupMode && <p className="hint">Each day has its own count. Pick a day, then set how many are coming.</p>}

      {state.status === "error" ? (
        <div className="banner banner--error" role="alert">
          <strong>{state.error}.</strong> This says nothing about whether there are seats. Try again in a minute.
        </div>
      ) : (
        shown &&
        shown.availability.dates.length > 0 && (
          <DateAvailabilityStrip
            availability={shown.availability}
            selected={day}
            onSelect={pickDay}
            checking={film === null}
            countFor={groupMode ? partyOn : undefined}
          />
        )
      )}

      <div className="filmstage">
        <div className="filmstage__list">
          {film && day && dayMissing.length > 0 && (
            <div className="banner banner--honest">
              {missingChainsNote(dayMissing)}, so {formatShortDate(day)} may have more sessions than are listed here.
            </div>
          )}
          {film && day && dayOptions.length === 0 && dayMissing.length === 0 && (
            <div className="empty">
              {dayRow?.state === "all-started"
                ? `Every session we know of on ${formatShortDate(day)}${at(chosen)} has started.`
                : chosen
                  ? `No sessions that we know of on ${formatShortDate(day)}${at(chosen)}.`
                  : `No sessions on ${formatShortDate(day)} at the cinemas we cover.`}
            </div>
          )}
          {notice && <div className="banner banner--honest">{notice}</div>}
          {rows.length > 0 && (
            <ul className="cinemarows" ref={listRef}>
              {rows.map((row) => (
                <CinemaRow key={row.key} row={row} selectedSessionId={selectedId} onSelect={pickSession} />
              ))}
            </ul>
          )}
          <p className="movielist__coverage">
            Not listed?{" "}
            <button type="button" className="linkbtn" onClick={() => onSearchLive(day)}>
              Search another cinema
            </button>
          </p>
        </div>
        {sideBySide && (
          <div className="filmstage__panel">
            {selected
              ? seatPanel(selected, onCloseMap, false)
              : rows.length > 0 && <div className="empty">Pick a time to see its seats.</div>}
          </div>
        )}
      </div>
      {!sideBySide && selected && (
        <SeatSheet onClose={onCloseMap}>{(close) => seatPanel(selected, close, true)}</SeatSheet>
      )}
    </div>
  );
}
