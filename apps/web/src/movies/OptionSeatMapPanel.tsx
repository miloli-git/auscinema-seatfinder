import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_SCORING, fetchSeatMap as apiFetchSeatMap, type ScoringParams } from "../api";
import { findAdjacentBlocks, type BlockSeat } from "../blocks";
import { SeatMapView } from "../components/SeatMapView";
import { StickyBook } from "../components/StickyBook";
import { chainLabel, formatShortDate, formatTime } from "../format";
import type { ScoredSeatMap } from "../types";
import { displayCinemaName } from "./present";
import type { Option } from "./types";

// #46 fix (item 4): no `options` (party/minScore) param — the seat map is fetched once per session
// and never re-fetched for a party/minScore change, so there is nothing left to pass through here.
type SeatMapFetcher = (chain: string, sessionId: string, scoring: ScoringParams) => Promise<ScoredSeatMap>;

interface Props {
  option: Option;
  /** The headcount for this session's own day, used to pick the seats to highlight. */
  party: number;
  minScore: number;
  onClose: () => void;
  /** Injectable for tests; defaults to the live /seatmap call. */
  fetchSeatMap?: SeatMapFetcher;
  scoring?: ScoringParams;
  topN?: number;
}

type State =
  | { status: "loading" }
  | { status: "ok"; map: ScoredSeatMap }
  | { status: "error"; message: string };

/**
 * Tap-through target for an option card: reuses the EXISTING seat-map hero view (SeatMapView) and
 * the existing "Book on <chain>" CTA pattern — wiring only, no rebuild. Mirrors
 * components/TogetherDrillIn.tsx's fetch/confirm shape, simplified to a single already-picked
 * session (no in-panel list to pick from).
 */
export function OptionSeatMapPanel({
  option,
  party,
  minScore,
  onClose,
  fetchSeatMap = apiFetchSeatMap,
  scoring = DEFAULT_SCORING,
  topN = 5,
}: Props) {
  const [state, setState] = useState<State>({ status: "loading" });
  const reqRef = useRef(0);

  // #46 fix (item 4): fetch the seat map ONCE per selected session (chain + sessionId). `party` and
  // `minScore` used to be live dependencies here too — any debounced slider tweak re-fired this
  // effect, and the server's `/seatmap` unconditionally re-hits the upstream chain on every request
  // (the RCA's live-call-per-interaction 429 source). Per-seat `score` doesn't depend on party or
  // minScore (only the scoring preference does), so the "together" block for the CURRENT party/
  // minScore is now derived client-side below (`clientBlock`/`clientBlocks`) from the same fetched
  // `scored` seats — no new upstream call needed when the slider or party moves.
  useEffect(() => {
    let live = true;
    const token = ++reqRef.current;
    setState({ status: "loading" });
    fetchSeatMap(option.chain, option.sessionId, scoring)
      .then((map) => {
        if (live && reqRef.current === token) setState({ status: "ok", map });
      })
      .catch((err: unknown) => {
        if (live && reqRef.current === token) {
          setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
        }
      });
    return () => {
      live = false;
    };
  }, [option.chain, option.sessionId, fetchSeatMap, scoring]);

  // #46 fix (item 4): re-score/re-derive the best adjacency block locally whenever party/minScore
  // change, instead of re-fetching. Pure and synchronous — no loading flash, no upstream call.
  const clientBlocks = useMemo(() => {
    if (state.status !== "ok") return [];
    const blockSeats: BlockSeat[] = state.map.scored.map((s) => ({
      id: s.seat.id,
      rowLabel: s.seat.rowLabel ?? "",
      row: s.seat.row,
      col: s.seat.col,
      score: s.score,
    }));
    return findAdjacentBlocks(blockSeats, { minScore, size: Math.max(1, party) });
  }, [state, minScore, party]);
  const clientBlock = clientBlocks[0] ?? null;

  return (
    <section className="hero optionseatmap" data-chain={option.chain} aria-label="Seat map">
      <div className="hero__head">
        <h3 className="hero__title">
          {/* 47c fix #4: the booking handoff must show the full selected session identity — the
             heading used to omit the date entirely, so the CTA was reached without on-screen
             confirmation of which calendar date was being booked. */}
          {displayCinemaName(option)} · {formatShortDate(option.date)} · {formatTime(option.startsAt)}
          <small>{chainLabel(option.chain)}</small>
        </h3>
        <div className="optionseatmap__actions">
          <a
            className="btn btn--primary hero__book"
            href={option.bookingUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Book on {chainLabel(option.chain)} ↗
          </a>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      {state.status === "loading" && <p className="hero__msg hint">Loading seat map…</p>}
      {state.status === "error" && (
        <p className="hero__msg hint hint--warn">Seat map failed: {state.message}</p>
      )}
      {state.status === "ok" && (
        <SeatMapView map={state.map} topN={topN} highlightSeatIds={clientBlock?.seatIds} />
      )}
      <StickyBook
        bookingUrl={option.bookingUrl}
        label={
          <>
            <b>
              {formatShortDate(option.date)} · {formatTime(option.startsAt)}
            </b>{" "}
            {displayCinemaName(option)}
          </>
        }
        cta={`Book on ${chainLabel(option.chain)}`}
        stacked
      />
    </section>
  );
}
