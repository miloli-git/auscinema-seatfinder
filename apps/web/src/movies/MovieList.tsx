import { useMemo, useState } from "react";
import { chainLabel } from "../format";
import { groupTitles, matchesSearch, type TitleGroup } from "./grouping";
import { blockTextColor, blockTokenFor } from "./palette";
import { displayMovieTitle } from "./present";
import { RareSeats } from "./RareSeats";
import { sortGroups, type SortMode } from "./sort";
import type { CatalogCinema, CatalogTitle, RareSession } from "./types";

interface Props {
  titles: CatalogTitle[];
  /** The cinemas the cache covers. */
  cinemas: CatalogCinema[];
  rare: RareSession[];
  onSelect: (film: TitleGroup) => void;
  onSelectRare: (film: TitleGroup, session: RareSession) => void;
  onSearchLive: () => void;
}

/** "Event Cinemas: George Street, Parramatta. Hoyts: Broadway" */
function coverageText(cinemas: readonly CatalogCinema[]): string {
  const byChain = new Map<CatalogCinema["chain"], string[]>();
  for (const c of cinemas) byChain.set(c.chain, [...(byChain.get(c.chain) ?? []), c.name?.trim() || "one unnamed cinema"]);
  return [...byChain].map(([chain, names]) => `${chainLabel(chain)}: ${names.join(", ")}`).join(". ");
}

/** CSS modifier suffix for a block token, e.g. "--block-crimson" -> "crimson". */
function blockModifier(token: ReturnType<typeof blockTokenFor>): string {
  return token.replace("--block-", "");
}

/** First non-null poster in a group — multi-chain rows use the first entry's poster (contract). */
function groupPosterUrl(group: TitleGroup): string | null {
  for (const e of group.entries) if (e.posterUrl) return e.posterUrl;
  return null;
}

/** Poster art box, or nothing — the caption block below fills the whole card when there's no art. */
function PosterArt({ url, alt }: { url: string | null; alt: string }) {
  if (!url) return null;
  return (
    <span className="postercard__art">
      <img src={url} alt={alt} loading="lazy" />
    </span>
  );
}

/**
 * Screen 0 — the movie list. Text search narrows the SAME list (one surface, not a separate
 * search/browse toggle): movie-first is primary, browse is co-equal (contract §"one single
 * surface"). A film shown by several chains is one card, and the whole card is the button.
 *
 * SOH poster-card design brief (design/iterations/extractions/soh-DESIGN.md "Cards and surfaces"):
 * poster on top, one saturated `block-*` colour caption underneath carrying the heavy title + meta
 * line. No poster in cache -> the colour block fills the whole card (placeholder spirit of the
 * brief's gradient/duotone note, without inventing fake artwork).
 */
export function MovieList({ titles, cinemas, rare, onSelect, onSelectRare, onSearchLive }: Props) {
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("sessions");
  const groups = useMemo(() => groupTitles(titles), [titles]);
  const visible = useMemo(
    () => sortGroups(groups.filter((g) => matchesSearch(g, query)), sortMode),
    [groups, query, sortMode],
  );

  return (
    <div className="movielist">
      <label className="field movielist__search">
        <span>See a film, well.</span>
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search a film…"
          autoFocus
          aria-label="Search a film"
        />
      </label>

      <p className="movielist__coverage">
        {cinemas.length > 0 && <>Covers {coverageText(cinemas)}. </>}
        <button type="button" className="linkbtn" onClick={onSearchLive}>
          Search another cinema
        </button>
      </p>

      {query.trim() === "" && <RareSeats sessions={rare} films={groups} cinemas={cinemas} onSelect={onSelectRare} />}

      {titles.length > 0 && (
        <div className="movielist__sort" role="group" aria-label="Sort films">
          <button
            type="button"
            className={`movielist__sortbtn${sortMode === "sessions" ? " is-active" : ""}`}
            aria-pressed={sortMode === "sessions"}
            onClick={() => setSortMode("sessions")}
          >
            Most sessions
          </button>
          <button
            type="button"
            className={`movielist__sortbtn${sortMode === "az" ? " is-active" : ""}`}
            aria-pressed={sortMode === "az"}
            onClick={() => setSortMode("az")}
          >
            A–Z
          </button>
        </div>
      )}

      {titles.length === 0 && <div className="empty">No films loaded yet. You can still search another cinema.</div>}

      {titles.length > 0 && visible.length === 0 && (
        <div className="empty">No titles match &ldquo;{query}&rdquo;.</div>
      )}

      {visible.length > 0 && (
        <ul className="movielist__grid">
          {visible.map((group) => {
            const posterUrl = groupPosterUrl(group);
            const token = blockTokenFor(group.key);
            const modifier = blockModifier(token);
            const textColor = blockTextColor(token);
            const captionClass =
              `postercard__caption postercard__caption--${modifier}` +
              (textColor === "ink" ? " postercard__caption--ink" : "");

            const chains = [...new Set(group.entries.map((e) => chainLabel(e.chain)))];

            return (
              <li key={group.key} className="movielist__row">
                <button type="button" className="postercard postercard--button" onClick={() => onSelect(group)}>
                  <PosterArt url={posterUrl} alt="" />
                  <span className={captionClass}>
                    <span className="postercard__title">
                      {displayMovieTitle(group.displayTitle, group.entries[0]!.chain)}
                    </span>
                    <span className="postercard__meta">{chains.join(", ")}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
