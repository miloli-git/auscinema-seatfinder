import { chainLabel, formatTime, seatQuality } from "../format";
import type { CinemaRowData } from "./cinemaRows";
import {
  displayCinemaName,
  fitTierLabel,
  freshnessLabel,
  hasGoodSeats,
  noGoodSeatsLabel,
  optionFormatBadge,
} from "./present";
import { revealFocused } from "./revealFocused";
import type { Option } from "./types";

interface Props {
  row: CinemaRowData;
  selectedSessionId: string | null;
  onSelect: (option: Option, fromKeyboard: boolean) => void;
}

const partyOf = (o: Option): number => o.effectiveParty ?? 1;

/** Filled when the whole party sits together. "92 for 2 of 4" is a score for part of the party. */
function Score({ option }: { option: Option }) {
  if (option.bestBlockScore === null) return <span className="score score--none">–</span>;
  if (!hasGoodSeats(option)) {
    return (
      <span className="score score--part">
        {option.bestBlockScore} for {option.togetherCount} of {partyOf(option)}
      </span>
    );
  }
  return (
    <span className="score" data-q={seatQuality(option.bestBlockScore)}>
      {option.bestBlockScore}
    </span>
  );
}

function spokenChip(o: Option): string {
  const parts = [formatTime(o.startsAt)];
  const badge = optionFormatBadge(o);
  if (badge) parts.push(badge.label);
  parts.push(o.bestBlockScore === null ? noGoodSeatsLabel(partyOf(o)) : `score ${o.bestBlockScore}`);
  if (o.bestBlockScore !== null && !hasGoodSeats(o)) parts.push(fitTierLabel(o, partyOf(o)) ?? "");
  if (o.freshness.state === "stale") parts.push(freshnessLabel(o.freshness));
  return parts.filter(Boolean).join(", ");
}

export function CinemaRow({ row, selectedSessionId, onSelect }: Props) {
  const { lead, others } = row;
  const name = displayCinemaName(lead);
  const badge = optionFormatBadge(lead);
  const fit = lead.bestBlockScore === null ? noGoodSeatsLabel(partyOf(lead)) : fitTierLabel(lead, partyOf(lead));

  return (
    <li className="cinemarow">
      <div className="cinemarow__head">
        <h3 className="cinemarow__name">{name}</h3>
        {name !== chainLabel(lead.chain) && <span className="cinemarow__chain">{chainLabel(lead.chain)}</span>}
        {lead.geometryConfidence === "approximate" && (
          <span
            className="confidence-chip"
            title={`${chainLabel(lead.chain)} doesn't publish seat coordinates; positions are inferred from order.`}
          >
            Seat positions approximate
          </span>
        )}
      </div>
      <button
        type="button"
        className="sess cinemarow__lead"
        data-session={lead.sessionId}
        aria-pressed={selectedSessionId === lead.sessionId}
        onClick={(e) => onSelect(lead, e.detail === 0)}
      >
        <span className="cinemarow__main">
          <span className="sess__time">{formatTime(lead.startsAt)}</span>
          <span className="sess__meta">
            {badge ? (
              <span className="tag tag--format" data-premium="true">
                {badge.label}
              </span>
            ) : (
              <span className="tag">Standard</span>
            )}
            {fit && <span className="tag">{fit}</span>}
          </span>
          <span className="sess__sub">{freshnessLabel(lead.freshness)}</span>
        </span>
        <Score option={lead} />
      </button>
      {others.length > 0 && (
        <ul className="times scrollrow" aria-label={`${others.length} more at ${name}`} onFocus={revealFocused}>
          {others.map((o) => {
            const format = optionFormatBadge(o);
            return (
              <li key={o.sessionId}>
                <button
                  type="button"
                  className="time"
                  data-session={o.sessionId}
                  data-old={o.freshness.state === "stale" || undefined}
                  aria-pressed={selectedSessionId === o.sessionId}
                  aria-label={spokenChip(o)}
                  onClick={(e) => onSelect(o, e.detail === 0)}
                >
                  <span className="time__clock">{formatTime(o.startsAt)}</span>
                  {format && <span className="time__format">{format.label}</span>}
                  {o.freshness.state === "stale" && <span className="time__format">old</span>}
                  <Score option={o} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </li>
  );
}
