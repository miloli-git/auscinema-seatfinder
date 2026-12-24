import { useEffect, useRef } from "react";
import { formatShortDate } from "../format";
import { cellAccessibleLabel, cellShortLabel, missingChainsNote } from "./availabilityPresent";
import { revealFocused } from "./revealFocused";
import type { AvailabilityDate, AvailabilityResponse } from "./types";

interface Props {
  availability: Pick<AvailabilityResponse, "dates" | "horizonDate" | "maxCachedDate">;
  selected: string | null;
  onSelect: (date: string) => void;
  /** New answers are on their way, so the states on hand are for other settings: show none. */
  checking?: boolean;
  /** Plan group: the headcount to print on each day. */
  countFor?: (date: string) => number;
}

/** "Today", else the weekday. */
function topLine(d: AvailabilityDate): string {
  return d.leadDays === 0 ? "Today" : formatShortDate(d.date).split(" ")[0]!;
}

/** The month only where it changes, so a strip that crosses into January still reads. */
function dayNumber(d: AvailabilityDate, first: boolean): string {
  const [, day, month] = formatShortDate(d.date).split(" ");
  return first || day === "1" ? `${day} ${month}` : day!;
}

/** The film's days on one scrolling line. */
export function DateAvailabilityStrip({ availability, selected, onSelect, checking = false, countFor }: Props) {
  const strip = useRef<HTMLDivElement | null>(null);

  // Sets scrollLeft, not scrollIntoView, which could also move the page.
  useEffect(() => {
    const box = strip.current;
    const cell = box?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!box || !cell) return;
    const boxRect = box.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    if (cellRect.left < boxRect.left || cellRect.right > boxRect.right) {
      box.scrollLeft += cellRect.left - boxRect.left - (boxRect.width - cellRect.width) / 2;
    }
  }, [selected]);

  return (
    <div className="datestrip scrollrow" role="group" aria-label="Day" ref={strip} onFocus={revealFocused}>
      {availability.dates.map((d, i) => {
        const people = countFor ? `, for ${countFor(d.date)} people` : "";
        const missing = d.missingChains ? ` · ${missingChainsNote(d.missingChains)}` : "";
        const label = checking
          ? `${formatShortDate(d.date)}: checking`
          : `${cellAccessibleLabel(d, availability)}${missing}`;
        return (
          <button
            key={d.date}
            type="button"
            className="datestrip__cell"
            data-state={checking ? undefined : d.state}
            aria-pressed={d.date === selected}
            aria-label={label + people}
            onClick={() => onSelect(d.date)}
          >
            <span className="datestrip__label">{topLine(d)}</span>
            <span className="datestrip__daynum">{dayNumber(d, i === 0)}</span>
            <span className="datestrip__label">{checking ? "…" : cellShortLabel(d)}</span>
            {countFor && <span className="datestrip__label">for {countFor(d.date)}</span>}
          </button>
        );
      })}
    </div>
  );
}
