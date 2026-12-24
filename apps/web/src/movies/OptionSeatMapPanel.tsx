import { useMemo } from "react";
import { CopyLink } from "../components/CopyLink";
import { SeatMapView } from "../components/SeatMapView";
import { StickyBook } from "../components/StickyBook";
import { chainLabel, formatShortDate, formatTime } from "../format";
import { pickFor, pickLabel } from "../seatPick";
import { displayCinemaName } from "./present";
import type { Option } from "./types";
import type { SeatMapState } from "./useSeatMap";

export const SEAT_PANEL_TITLE_ID = "seat-panel-title";

interface Props {
  option: Option;
  /** The headcount for this session's own day, used to pick the seats to outline. */
  party: number;
  minScore: number;
  onClose: () => void;
  /** From useSeatMap, held by the screen so that moving between panel and sheet asks the chain nothing. */
  seats: SeatMapState;
  /** In the sheet, which covers the film screen's own link button and messages. */
  shareUrl?: string;
  notices?: readonly string[];
}

/** One session's live seat map and its Book button: a side panel, or the content of SeatSheet. */
export function OptionSeatMapPanel({ option, party, minScore, onClose, seats, shareUrl, notices = [] }: Props) {
  const map = seats.status === "ok" ? seats.map : null;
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
          {shareUrl && <CopyLink url={shareUrl} />}
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
      {notices.length > 0 && <p className="optionseatmap__pick">{notices.join(" ")}</p>}
      <p className="optionseatmap__pick" role="status">
        {seats.status === "loading" && "Loading seat map…"}
        {seats.status === "error" && `Seat map failed: ${seats.message}`}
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
