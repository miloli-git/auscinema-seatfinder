import { chainLabel } from "../format";
import type { Chain } from "../types";
import type { CinemaRef, FilmCinema } from "./film";

interface Props {
  cinemas: readonly FilmCinema[];
  /** Chains whose cinemas could not be loaded, so the list may lack them. */
  missingChains: readonly Chain[];
  /** null is all cinemas. */
  chosen: FilmCinema | null;
  onChange: (cinema: CinemaRef | null) => void;
}

const keyOf = (c: CinemaRef): string => `${c.chain}:${c.cinemaId}`;

/** All cinemas, or one of those that show the film. */
export function CinemaPicker({ cinemas, missingChains, chosen, onChange }: Props) {
  // A chosen cinema whose chain is missing stays chosen, so the page never moves to others unasked.
  const listed = chosen && !cinemas.some((c) => keyOf(c) === keyOf(chosen)) ? [...cinemas, chosen] : cinemas;
  const chains = [...new Set(listed.map((c) => c.chain))].sort();
  return (
    <select
      className="cinemapicker"
      aria-label="Cinema"
      value={chosen ? keyOf(chosen) : ""}
      onChange={(e) => onChange(listed.find((c) => keyOf(c) === e.target.value) ?? null)}
    >
      <option value="">All cinemas</option>
      {chains.map((chain) => (
        <optgroup key={chain} label={chainLabel(chain)}>
          {listed
            .filter((c) => c.chain === chain)
            .map((c) => (
              <option key={keyOf(c)} value={keyOf(c)}>
                {c.name}
              </option>
            ))}
        </optgroup>
      ))}
      {missingChains.map((chain) => (
        <option key={chain} disabled value={`missing:${chain}`}>
          {chainLabel(chain)} could not be fully loaded
        </option>
      ))}
    </select>
  );
}
