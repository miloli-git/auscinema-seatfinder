import { useEffect, useMemo, useRef, useState } from "react";
import { MinScoreControl } from "../components/MinScoreControl";
import { formatShortDate, sydneyNow } from "../format";
import { composeHeaderSummary, missingChainsNote } from "./availabilityPresent";
import { CinemaRow } from "./CinemaRow";
import { cinemaRows } from "./cinemaRows";
import { DateAvailabilityStrip } from "./DateAvailabilityStrip";
import type { Film } from "./film";
import { FilmControls } from "./FilmControls";
import type { TitleGroup } from "./grouping";
import type { Lens } from "./lenses";
import { OptionSeatMapPanel } from "./OptionSeatMapPanel";
import { dayNotice, displayMovieTitle } from "./present";
import type { Option } from "./types";
import { useFilm } from "./useFilm";

const MIN_GROUP = 2;

interface Props {
  film: TitleGroup;
  party: number;
  onPartyChange: (n: number) => void;
  minScore: number;
  onMinScoreChange: (n: number) => void;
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
export function FilmScreen({ film: group, party, onPartyChange, minScore, onMinScoreChange, onBack }: Props) {
  const [groupMode, setGroupMode] = useState(false);
  const [dayCounts, setDayCounts] = useState<ReadonlyMap<string, number>>(new Map());
  const [lens, setLens] = useState<Lens>("seats");
  const [moreOpen, setMoreOpen] = useState(false);
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const [selected, setSelected] = useState<Option | null>(null);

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

  const today = sydneyNow().date;
  const picked = pickedDay !== null && pickedDay >= today ? pickedDay : null;
  const day = picked ?? (shown && openingDay(shown));

  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  // The film list is long, so without this the film would open part way down.
  useEffect(() => {
    document.documentElement.scrollTop = 0;
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  // On one column the seat map sits below every cinema, so go to it.
  const selectedId = selected?.sessionId ?? null;
  useEffect(() => {
    const panel = panelRef.current;
    if (selectedId === null || !panel) return;
    const { top } = panel.getBoundingClientRect();
    if (top >= 0 && top < window.innerHeight / 2) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView?.({ behavior: still ? "auto" : "smooth", block: "start" });
  }, [selectedId]);

  const dayOptions = useMemo(() => film?.options.filter((o) => o.date === day) ?? [], [film, day]);
  const rows = useMemo(() => cinemaRows(dayOptions, lens), [dayOptions, lens]);

  const pickDay = (date: string): void => {
    setPickedDay(date);
    setSelected(null);
  };
  const pickSession = (option: Option): void => {
    setPickedDay(option.date);
    setSelected(option);
  };
  const closePanel = (): void => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-session]") ?? [])];
    buttons.find((b) => b.dataset.session === selectedId)?.focus();
    setSelected(null);
  };
  const changeParty = (n: number): void => {
    if (!groupMode) return onPartyChange(n);
    if (day === null) return;
    // The count belongs to this day, so a new "first good day" must not swap the day underneath it.
    setPickedDay(day);
    setDayCounts((prev) => new Map(prev).set(day, n));
  };
  const changeGroupMode = (on: boolean): void => {
    setGroupMode(on);
    setLens(on ? "together" : "seats");
  };

  const failure = film && failureNote(film);
  const dayRow = film?.availability.dates.find((d) => d.date === day);
  const dayMissing = dayRow ? (dayRow.missingChains ?? []) : (film?.failedChains ?? []);
  const notice = day && film ? dayNotice(dayOptions, film.availability.minScore) : null;

  return (
    <div className="movieforward">
      <div className="movieforward__head">
        <button type="button" className="btn btn--ghost" onClick={onBack}>
          ← Movies
        </button>
        <h2 className="movieforward__title" tabIndex={-1} ref={headingRef}>
          {displayMovieTitle(group.displayTitle, group.entries[0]!.chain)}
        </h2>
      </div>

      <FilmControls
        partyLabel={groupMode && day ? formatShortDate(day) : "Party"}
        party={day ? partyOn(day) : groupMode ? groupParty : party}
        minParty={groupMode ? MIN_GROUP : 1}
        onPartyChange={changeParty}
        lens={lens}
        onLensChange={setLens}
        groupMode={groupMode}
        onGroupModeChange={changeGroupMode}
      />

      <div className="filmsummary">
        <p className="movieforward__availability" role="status">
          {state.status === "loading" && "Finding sessions…"}
          {film && (
            <>
              {composeHeaderSummary(film.availability, undefined, film.availability)}.
              {picked === null && day !== null && day !== today && ` Showing ${formatShortDate(day)}, not today.`}
              {failure && <strong> {failure}</strong>}
            </>
          )}
        </p>
        <button
          type="button"
          className="btn btn--ghost"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((open) => !open)}
        >
          More
        </button>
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
        <div className="filmstage__panel" ref={panelRef} tabIndex={-1}>
          {selected ? (
            <OptionSeatMapPanel
              option={selected}
              party={partyOn(selected.date)}
              minScore={minScore}
              onClose={closePanel}
            />
          ) : (
            rows.length > 0 && <div className="empty">Pick a time to see its seats.</div>
          )}
        </div>
      </div>
    </div>
  );
}
