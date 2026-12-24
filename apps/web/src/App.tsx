import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { HelpDialog, OpenHelp } from "./components/HelpDialog";
import { QueryForm, DEFAULTS, type FormValues, type SearchStart, type WantedFilm } from "./components/QueryForm";
import { SessionCard } from "./components/SessionCard";
import { SeatMapView } from "./components/SeatMapView";
import { SiteFooter } from "./components/SiteFooter";
import { StickyBook } from "./components/StickyBook";
import { MovieFirstView } from "./movies/MovieFirstView";
import { openedFromFilm, pushPage, SEARCH_VIEW, stepUp, type CarriedParty } from "./movies/useLink";
import { fetchBest, fetchSeatMap, type ScoringParams } from "./api";
import type { BestResponse, ScoredSeatMap, Session } from "./types";
import { pickFor, pickLabel } from "./seatPick";
import { chainLabel, DEFAULT_MIN_SCORE, formatLabel, formatTime, largeFormatOnly, withinWindow } from "./format";

function scoringOf(v: FormValues): ScoringParams {
  return {
    targetDepth: v.targetDepth,
    depthWeight: v.depthWeight,
    centralityWeight: v.centralityWeight,
    allowedAreaKinds: v.allowedAreaKinds,
    avoidPaired: v.avoidPaired,
  };
}

type Mode = "films" | "search";

const modeInAddress = (): Mode => (window.location.search === SEARCH_VIEW ? "search" : "films");

export function App() {
  const [mode, setMode] = useState<Mode>(modeInAddress);
  const [values, setValues] = useState<FormValues>(DEFAULTS);
  const [film, setFilm] = useState<WantedFilm | null>(null);
  const [party, setParty] = useState(1);
  /** The party for the film pages, where a day in Plan group can have its own. null until one is known. */
  const [filmsParty, setFilmsParty] = useState<CarriedParty | null>(null);
  const keepParty = useCallback((forFilms: CarriedParty, shown: number) => {
    setFilmsParty(forFilms);
    setParty(shown);
  }, []);
  const [fromFilm, setFromFilm] = useState(openedFromFilm);
  const [result, setResult] = useState<BestResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refineOpen, setRefineOpen] = useState(true);
  const [summary, setSummary] = useState("");
  const [largeOnly, setLargeOnly] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [seatMap, setSeatMap] = useState<ScoredSeatMap | null>(null);
  const [seatLoading, setSeatLoading] = useState(false);
  const [seatError, setSeatError] = useState<string | null>(null);

  // Snapshot of the scoring used for the last search - seat maps reuse it.
  const [lastScoring, setLastScoring] = useState<ScoringParams>(scoringOf(DEFAULTS));
  const [lastTopN, setLastTopN] = useState(DEFAULTS.topN);

  const withinTime = useMemo(() => {
    if (!result) return [];
    return result.sessions.filter((r) => withinWindow(r.session, values.from, values.to));
  }, [result, values.from, values.to]);

  const visibleSessions = useMemo(
    () => largeFormatOnly(withinTime, largeOnly),
    [withinTime, largeOnly],
  );

  const selectedRanked = useMemo(
    () => visibleSessions.find((r) => r.session.id === selectedId) ?? null,
    [visibleSessions, selectedId],
  );

  // Sequence token for seat-map requests. Only the most recent open commits
  // seat state, so an older in-flight fetch can't overwrite a newer selection.
  const seatReqRef = useRef(0);

  // Load (or switch to) a session's seat map. Hero model: always select, never toggle closed.
  const openSession = async (session: Session, scoring: ScoringParams) => {
    if (selectedId === session.id) return;
    const token = ++seatReqRef.current;
    setSelectedId(session.id);
    setSeatMap(null);
    setSeatError(null);
    setSeatLoading(true);
    try {
      const map = await fetchSeatMap(session.chain, session.id, scoring);
      if (seatReqRef.current !== token) return;
      setSeatMap(map);
    } catch (err) {
      if (seatReqRef.current !== token) return;
      setSeatError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seatReqRef.current === token) setSeatLoading(false);
    }
  };

  // Reconcile selection whenever the visible set changes (e.g. toggling the
  // large-format filter). If the selected session is no longer visible, open
  // the first visible one; if none remain, clear selection + seat-map state.
  useEffect(() => {
    if (!result) return;
    const stillVisible =
      selectedId !== null && visibleSessions.some((r) => r.session.id === selectedId);
    if (stillVisible) return;
    const firstVisible = visibleSessions[0];
    if (firstVisible) {
      void openSession(firstVisible.session, lastScoring);
    } else if (selectedId !== null || seatMap !== null || seatError !== null || seatLoading) {
      seatReqRef.current++; // invalidate any in-flight seat fetch so it can't commit after clear
      setSelectedId(null);
      setSeatMap(null);
      setSeatError(null);
      setSeatLoading(false);
    }
    // openSession is stable in behaviour; intentionally excluded to avoid loops.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, visibleSessions, selectedId, lastScoring]);

  // Only the latest search commits, so one left running cannot answer for the next film.
  const searchRef = useRef(0);
  const clearResult = (): void => {
    searchRef.current++;
    setLoading(false);
    setError(null);
    setResult(null);
    seatReqRef.current++; // abandon any in-flight seat fetch from the prior result
    setSelectedId(null);
    setSeatMap(null);
    setSeatError(null);
    setSeatLoading(false);
  };

  const runSearch = async () => {
    clearResult();
    const token = searchRef.current;
    setLoading(true);
    const scoring = scoringOf(values);
    setLastScoring(scoring);
    setLastTopN(values.topN);
    try {
      const res = await fetchBest({
        chain: values.chain,
        movieId: values.movieId.trim(),
        cinemaIds: values.cinemaIds.trim(),
        date: values.date.trim(),
        topN: values.topN,
        ...scoring,
      });
      if (searchRef.current !== token) return;
      // Reset selection + seat state so the reconciliation effect is the sole
      // auto-select path. It derives the first visible session from the CURRENT
      // filters (largeOnly/time window), avoiding a stale-closure mis-select and
      // ensuring exactly one /seatmap fetch per search.
      setSelectedId(null);
      setSeatMap(null);
      setSeatError(null);
      setResult(res);
      setRefineOpen(false);
    } catch (err) {
      if (searchRef.current === token) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (searchRef.current === token) setLoading(false);
    }
  };

  const searchHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const showSearch = (): void => {
    flushSync(() => {
      setFromFilm(openedFromFilm());
      setMode("search");
    });
    document.documentElement.scrollTop = 0;
    searchHeadingRef.current?.focus({ preventScroll: true });
  };
  const openSearch = (start?: SearchStart): void => {
    pushPage(SEARCH_VIEW, start !== undefined);
    if (start) {
      clearResult();
      setRefineOpen(true);
      setFilm(start.film);
      setParty(start.party);
      setValues((v) => ({ ...v, movieId: "", date: start.date ?? v.date }));
    }
    showSearch();
  };
  const openFilms = (): void => {
    if (stepUp()) return;
    pushPage("");
    setMode("films");
  };
  useEffect(() => {
    const onPop = (): void => (modeInAddress() === "search" ? showSearch() : setMode("films"));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const [helpOpen, setHelpOpen] = useState(false);
  const openHelp = useCallback(() => setHelpOpen(true), []);

  const sel = selectedRanked?.session;
  const pick = useMemo(
    () => (seatMap && party > 1 ? pickFor(seatMap.scored, party, DEFAULT_MIN_SCORE) : null),
    [seatMap, party],
  );
  const pickIds = useMemo(() => pick?.seats.map((s) => s.id), [pick]);

  return (
    <OpenHelp.Provider value={openHelp}>
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">◐</span>
          <h1 className="brand__name">
            AusCinema <b>Seat Finder</b>
          </h1>
        </div>
        <button type="button" className="btn btn--ghost helpbtn" aria-label="How scores work" onClick={openHelp}>
          ?
        </button>
      </header>

      {mode === "films" && <MovieFirstView onSearchLive={openSearch} party={filmsParty} onParty={keepParty} />}

      {mode === "search" && (
        <>
      <div className="movieforward__head searchhead">
        <button type="button" className="btn btn--ghost" onClick={openFilms}>
          {fromFilm ? "← Back to film" : "← Films"}
        </button>
        <h2 className="movieforward__title" tabIndex={-1} ref={searchHeadingRef}>
          Search another cinema
        </h2>
      </div>
      <button
        type="button"
        className="btn btn--ghost searchcrumb"
        aria-expanded={refineOpen}
        onClick={() => setRefineOpen((o) => !o)}
      >
        <span className="crumb">{summary || "Set up a search"}</span>
        <span aria-hidden="true">· Refine {refineOpen ? "▴" : "▾"}</span>
      </button>
      <div className="refine" hidden={!refineOpen}>
        <QueryForm
          values={values}
          onChange={setValues}
          onSubmit={runSearch}
          loading={loading}
          film={film}
          onFilmChange={setFilm}
          party={party}
          onPartyChange={(n) => keepParty({ party: n, bySearch: true }, n)}
          onSummary={setSummary}
        />
        <label className="field field--check">
          <input
            type="checkbox"
            checked={largeOnly}
            onChange={(e) => setLargeOnly(e.target.checked)}
          />
          <span>Large format only</span>
        </label>
      </div>

      {error && (
        <div className="banner banner--error" role="alert">
          <strong>Search failed.</strong> {error}
        </div>
      )}

      {loading && <div className="empty">Searching sessions…</div>}

      {!loading && !result && !error && (
        <div className="empty">
          <p>
            <strong>Find a great seat.</strong>
          </p>
          <p className="hint">
            This asks the cinema directly, so it also works for Village and for cinemas the film list does
            not cover. Pick a chain, one or more cinemas, a date and a movie above, then search.
          </p>
        </div>
      )}

      {!loading && result && (
        <div className="stage">
          <section aria-label="Ranked sessions">
            <div className="rail__head">
              <h2>
                {visibleSessions.length} session{visibleSessions.length === 1 ? "" : "s"}
              </h2>
              <span className="sub">{party > 1 ? "best single seat, ranked" : "best seat, ranked"}</span>
            </div>
            {visibleSessions.length === 0 ? (
              <p className="hint">
                {largeOnly && withinTime.length > 0
                  ? "No large-format sessions match the current filters."
                  : "No sessions match the time window."}
              </p>
            ) : (
              <div className="rail">
                {visibleSessions.map((r) => (
                  <SessionCard
                    key={r.session.id}
                    ranked={r}
                    selected={selectedId === r.session.id}
                    onSelect={(s) => void openSession(s, lastScoring)}
                  />
                ))}
              </div>
            )}
            {result.skipped.length > 0 && (
              <p className="hint">{result.skipped.length} skipped (no seat allocation)</p>
            )}
          </section>

          <section className="hero" data-chain={sel?.chain} aria-label="Seat map">
            {sel ? (
              <>
                <div className="hero__head">
                  <h3 className="hero__title">
                    {sel.movieName && <span className="hero__film">{sel.movieName}</span>}{" "}
                    {formatTime(sel.startTime)} · {formatLabel(sel.format)}
                    <small>
                      {sel.cinemaName || sel.cinemaId}
                      {sel.screenName ? ` · Screen ${sel.screenName}` : ""}
                      {typeof sel.seatsAvailable === "number" ? ` · ${sel.seatsAvailable} seats free` : ""}
                    </small>
                  </h3>
                  <a
                    className="btn btn--primary hero__book"
                    href={sel.bookingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Book on {chainLabel(sel.chain)} ↗
                  </a>
                </div>
                {seatLoading && <p className="hero__msg hint">Loading seat map…</p>}
                {seatError && <p className="hero__msg hint hint--warn">Seat map failed: {seatError}</p>}
                {seatMap && !seatLoading && party > 1 && (
                  <p className="optionseatmap__pick" role="status">
                    {pickLabel(seatMap.scored, pick, party, DEFAULT_MIN_SCORE)}
                  </p>
                )}
                {seatMap && !seatLoading && (
                  <SeatMapView map={seatMap} topN={party > 1 ? 0 : lastTopN} highlightSeatIds={pickIds} />
                )}
              </>
            ) : (
              <div className="empty">Pick a session to see its seat map.</div>
            )}
          </section>
        </div>
      )}

      {sel && (
        <StickyBook
          bookingUrl={sel.bookingUrl}
          label={
            <>
              {sel.movieName && <span className="stickybook__film">{sel.movieName}</span>}
              Best seat <b>{selectedRanked?.bestScore}</b> · {formatTime(sel.startTime)}
            </>
          }
          cta="Book"
        />
      )}
        </>
      )}

      <SiteFooter />
      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}
    </div>
    </OpenHelp.Provider>
  );
}
