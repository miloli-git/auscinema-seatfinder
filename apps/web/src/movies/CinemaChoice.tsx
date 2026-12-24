import { useLayoutEffect, useRef } from "react";
import { chainLabel } from "../format";
import { isCinema, type CinemaRef } from "./film";
import { revealFocused } from "./revealFocused";
import type { CatalogCinema } from "./types";

interface Props {
  /** The cinemas the cache covers. */
  cinemas: readonly CatalogCinema[];
  /** null is all cinemas. */
  chosen: CinemaRef | null;
  onChange: (cinema: CinemaRef | null) => void;
}

export const refOf = (c: CatalogCinema): CinemaRef => ({ chain: c.chain, cinemaId: c.id });
export const nameOf = (c: CatalogCinema): string => c.name?.trim() || chainLabel(c.chain);
const isImax = (c: CatalogCinema): boolean => /\bimax\b/i.test(c.name ?? "");

/** All cinemas, or one of the covered ones. One sideways row on phones. */
export function CinemaChoice({ cinemas, chosen, onChange }: Props) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  // The row starts at its left end, which may leave the chosen cinema out of sight.
  useLayoutEffect(() => {
    const row = rowRef.current;
    const pressed = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!row || !pressed) return;
    const [outer, item] = [row.getBoundingClientRect(), pressed.getBoundingClientRect()];
    if (item.right > outer.right || item.left < outer.left) row.scrollLeft += item.left - outer.left - outer.width / 4;
  }, [chosen]);

  // People come for the biggest screen, so it shows at 360px without scrolling the row.
  const ordered = [...cinemas].sort((a, b) => Number(isImax(b)) - Number(isImax(a)));
  return (
    <div className="cinemachoice scrollrow" role="group" aria-label="Cinema" ref={rowRef} onFocus={revealFocused}>
      <button
        type="button"
        className={`movielist__sortbtn${chosen === null ? " is-active" : ""}`}
        aria-pressed={chosen === null}
        onClick={() => onChange(null)}
      >
        All cinemas
      </button>
      {ordered.map((c) => {
        const on = isCinema(chosen, refOf(c));
        return (
          <button
            key={`${c.chain}:${c.id}`}
            type="button"
            className={`movielist__sortbtn${on ? " is-active" : ""}`}
            aria-pressed={on}
            onClick={() => onChange(refOf(c))}
          >
            {nameOf(c)}
            {nameOf(c) !== chainLabel(c.chain) && <small>{chainLabel(c.chain)}</small>}
          </button>
        );
      })}
    </div>
  );
}
