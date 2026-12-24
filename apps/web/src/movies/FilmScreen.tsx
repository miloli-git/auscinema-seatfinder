import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { CopyLink } from "../components/CopyLink";
import { MinScoreControl } from "../components/MinScoreControl";
import { formatShortDate, sydneyNow } from "../format";
import { useMediaQuery } from "../useMediaQuery";
import { composeHeaderSummary, missingChainsNote } from "./availabilityPresent";
import { CinemaRow } from "./CinemaRow";
import { cinemaRows } from "./cinemaRows";
import { DateAvailabilityStrip } from "./DateAvailabilityStrip";
import type { Film } from "./film";
import { FilmControls } from "./FilmControls";
import type { TitleGroup } from "./grouping";
import { defaultSort, formatLink, isSession, MIN_GROUP, SESSION_GONE, sessionUnknown, type FilmLink } from "./link";
import { LinkNotice } from "./LinkNotice";
import { OptionSeatMapPanel, SEAT_PANEL_TITLE_ID } from "./OptionSeatMapPanel";
import { dayNotice, displayMovieTitle } from "./present";
import { SeatSheet } from "./SeatSheet";
import type { Option } from "./types";
import { useFilm } from "./useFilm";
import { useSeatMap } from "./useSeatMap";

// Same width as the .filmstage columns in styles.css.
const SIDE_BY_SIDE = "(min-width: 980px)";

interface Props {
  film: TitleGroup;
  /** Everything the address holds: the day, party, sort and session on screen. */
  link: FilmLink;
  /** What the link asked for and could not have. */
  notices: readonly string[];
  minScore: number;
  onChange: (patch: Partial<FilmLink>) => void;
  onMinScoreChange: (n: number) => void;
  /** Drops a part of the link that the loaded film shows to be out of date. */
  onCorrect: (patch: Partial<FilmLink>, why: readonly string[]) => void;
  /** The reader has chosen a day or a time, so the notices are done with. */
  onMoveOn: () => void;
  onMapOpen: (open: boolean) => void;
  onBack: () => void;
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

/** One film: a day at a time, one row per cinema. */
export function FilmScreen({
  film: group,
  link,
  notices,
  minScore,
  onChange,
  onMinScoreChange,
  onCorrect,
  onMoveOn,
  onMapOpen,
  onBack,
}: Props) {
  const { party, groupMode, dayCounts, sort: lens, session } = link;
  const [moreOpen, setMoreOpen] = useState(false);

  const groupParty = Math.max(MIN_GROUP, party);
  const partyOn = (date: string): number => (groupMode ? (dayCounts.get(date) ?? groupParty) : party);

  const state = useFilm({
    entries: group.entries,
    party: groupMode ? groupParty : party,
    minScore,
    dayCounts: groupMode ? dayCounts : undefined,
  });
  const film = state.status === "ready" ? state.film : null;
  // Keeps the day strip in place while a change of party or score loads.
  const [lastFilm, setLastFilm] = useState<Film | null>(null);
  if (film && film !== lastFilm) setLastFilm(film);
  const shown = film ?? lastFilm;

  // Held while the list loads again, and after the session starts.
  const [held, setHeld] = useState<Option | null>(null);
  const listed = film?.options.find((o) => isSession(session, o));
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

  const mapOpen = selected !== null;
  useLayoutEffect(() => {
    onMapOpen(mapOpen);
    return () => onMapOpen(false);
  }, [mapOpen, onMapOpen]);

  // While a chain is missing, neither the session nor the day is known to be gone.
  const sessionPending = film !== null && session !== null && !selected;
  const sessionChainFailed = sessionPending && film.failedChains.includes(session.chain);
  const sessionGone = sessionPending && !sessionChainFailed;
  const dayGone =
    film !== null &&
    picked !== null &&
    !selected &&
    film.failedChains.length === 0 &&
    !film.availability.dates.some((d) => d.date === picked);
  useEffect(() => {
    if (sessionGone) onCorrect({ session: null }, [SESSION_GONE]);
    if (dayGone) {
      const instead = opening ? ` Showing ${formatShortDate(opening)} instead.` : "";
      onCorrect({ day: null }, [`We have no sessions for ${formatShortDate(picked)}.${instead}`]);
    }
  }, [sessionGone, dayGone, picked, opening, onCorrect]);
  const allNotices = sessionChainFailed ? [...notices, sessionUnknown(session.chain)] : notices;

  const pickDay = (date: string): void => {
    onMoveOn();
    onChange({ day: date, session: null });
  };
  const pickSession = (option: Option, fromKeyboard: boolean): void => {
    flushSync(() => {
      onMoveOn();
      onChange({ day: option.date, session: { chain: option.chain, sessionId: option.sessionId } });
    });
    // The panel comes after every other time in tab order. A mouse user is still comparing times.
    if (sideBySide && fromKeyboard) document.getElementById(SEAT_PANEL_TITLE_ID)?.focus({ preventScroll: true });
  };
  const closePanel = (): void => onChange({ session: null });
  // However the map was closed, going back included, focus returns to its time.
  const lastOpenId = useRef<string | null>(null);
  useEffect(() => {
    const closedId = lastOpenId.current;
    lastOpenId.current = selectedId;
    if (selectedId !== null || closedId === null || document.activeElement !== document.body) return;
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

  // The opening day moves as seats sell, so a copied link names the day on screen.
  const shareUrl = `${window.location.origin}${window.location.pathname}${formatLink({ ...link, day })}`;
  const seatPanel = (option: Option, onClose: () => void, inSheet: boolean) => (
    <OptionSeatMapPanel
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
  const notice = day && film ? dayNotice(dayOptions, film.availability.minScore) : null;

  return (
    <div className="movieforward">
      <div className="movieforward__head">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          ← Films
        </button>
        <h2 className="movieforward__title" tabIndex={-1} ref={headingRef}>
          {displayMovieTitle(group.displayTitle, group.entries[0]!.chain)}
        </h2>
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
              {composeHeaderSummary(film.availability, undefined, film.availability)}.
              {day !== null && day === opening && day !== today && ` Showing ${formatShortDate(day)}, not today.`}
              {failure && <strong> {failure}</strong>}
            </>
          )}
        </p>
        <div className="filmsummary__actions">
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
                ? `Every session we know of on ${formatShortDate(day)} has started.`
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
        </div>
        {sideBySide && (
          <div className="filmstage__panel">
            {selected
              ? seatPanel(selected, closePanel, false)
              : rows.length > 0 && <div className="empty">Pick a time to see its seats.</div>}
          </div>
        )}
      </div>
      {!sideBySide && selected && (
        <SeatSheet onClose={closePanel}>{(close) => seatPanel(selected, close, true)}</SeatSheet>
      )}
    </div>
  );
}
