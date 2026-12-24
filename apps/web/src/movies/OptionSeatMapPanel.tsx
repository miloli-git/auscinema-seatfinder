import { useEffect, useMemo, useState } from "react";
import { DEFAULT_SCORING, fetchSeatMap as apiFetchSeatMap, type ScoringParams } from "../api";
import { SeatMapView } from "../components/SeatMapView";
import { StickyBook } from "../components/StickyBook";
import { chainLabel, formatShortDate, formatTime } from "../format";
import { pickFor, pickLabel } from "../seatPick";
import type { ScoredSeatMap } from "../types";
import { displayCinemaName } from "./present";
import type { Option } from "./types";

export const SEAT_PANEL_TITLE_ID = "seat-panel-title";

type SeatMapFetcher = (chain: string, sessionId: string, scoring: ScoringParams) => Promise<ScoredSeatMap>;

interface Props {
  option: Option;
  /** The headcount for this session's own day, used to pick the seats to outline. */
  party: number;
  minScore: number;
  onClose: () => void;
  /** Injectable for tests; defaults to the live /seatmap call. */
  fetchSeatMap?: SeatMapFetcher;
  scoring?: ScoringParams;
}

type State =
  | { status: "loading" }
  | { status: "ok"; map: ScoredSeatMap }
  | { status: "error"; message: string };

/** One session's live seat map and its Book button: a side panel, or the content of SeatSheet. */
export function OptionSeatMapPanel({
  option,
  party,
  minScore,
  onClose,
  fetchSeatMap = apiFetchSeatMap,
  scoring = DEFAULT_SCORING,
}: Props) {
  const [state, setState] = useState<State>({ status: "loading" });

  // Every /seatmap call reaches the cinema chain, so party and minScore must not be dependencies.
  useEffect(() => {
    let live = true;
    setState({ status: "loading" });
    fetchSeatMap(option.chain, option.sessionId, scoring)
      .then((map) => {
        if (live) setState({ status: "ok", map });
      })
      .catch((err: unknown) => {
        if (live) setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      live = false;
    };
  }, [option.chain, option.sessionId, fetchSeatMap, scoring]);

  const map = state.status === "ok" ? state.map : null;
  const pick = useMemo(() => map && pickFor(map.scored, party, minScore), [map, party, minScore]);
  const blockIds = useMemo(() => (party > 1 ? pick?.seats.map((s) => s.id) : undefined), [pick, party]);

  return (
    <section className="hero optionseatmap" data-chain={option.chain} aria-label="Seat map">
      <div className="hero__head">
        <h3 className="hero__title" id={SEAT_PANEL_TITLE_ID} tabIndex={-1}>
          {displayCinemaName(option)} · <span className="nowrap">{formatShortDate(option.date)}</span> ·{" "}
          <span className="nowrap">{formatTime(option.startsAt)}</span>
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
      <p className="optionseatmap__pick" role="status">
        {state.status === "loading" && "Loading seat map…"}
        {state.status === "error" && `Seat map failed: ${state.message}`}
        {map && pickLabel(map.scored, pick, party, minScore)}
      </p>
      <div className="optionseatmap__body">
        {map && <SeatMapView map={map} topN={party > 1 ? 0 : 1} highlightSeatIds={blockIds} />}
      </div>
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
