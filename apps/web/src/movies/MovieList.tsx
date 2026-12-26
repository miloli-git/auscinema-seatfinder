import { useMemo, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ApproximateNote } from "../components/ApproximateNote";
import { chainLabel, DEFAULT_MIN_SCORE } from "../format";
import { CinemaChoice, cinemasNamed, nameOf, refOf } from "./CinemaChoice";
import { CinemaFilmList } from "./CinemaFilmList";
import { checkedLine, cinemaFilms } from "./cinemaFilms";
import { isCinema, type CinemaRef } from "./film";
import { groupTitles, matchesSearch, type TitleGroup } from "./grouping";
import { blockTextColor, blockTokenFor } from "./palette";
import { cardPosterUrl, displayMovieTitle } from "./present";
import { RareSeats } from "./RareSeats";
import { sortGroups, type SortMode } from "./sort";
import { Stepper } from "./Stepper";
import type { CatalogCinema, CatalogTitle, CinemaOption, RareSession } from "./types";
import type { CinemaOptionsState } from "./useCinemaOptions";
import { useSydneyNow } from "./useFilm";

interface Props {
  titles: CatalogTitle[];
  /** The cinemas the cache covers. */
  cinemas: CatalogCinema[];
  rare: RareSession[];
  /** null is all cinemas. */
  cinema: CinemaRef | null;
  party: number;
  minScore: number;
  /** Every session at the chosen cinema. */
  atCinema: CinemaOptionsState;
  query: string;
  sortMode: SortMode;
  onCinemaChange: (cinema: CinemaRef | null) => void;
  onPartyChange: (party: number) => void;
  onMinScoreReset: () => void;
  onQueryChange: (query: string) => void;
  onSortChange: (mode: SortMode) => void;
  onRetry: () => void;
  onSelect: (film: TitleGroup) => void;
  onSelectSession: (film: TitleGroup, session: CinemaOption) => void;
  onSelectRare: (film: TitleGroup, session: RareSession) => void;
  onSearchLive: () => void;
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
      <img src={cardPosterUrl(url)} alt={alt} loading="lazy" />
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
export function MovieList({
  titles,
  cinemas,
  rare,
  cinema,
  party,
  minScore,
  atCinema,
  query,
  sortMode,
  onCinemaChange,
  onPartyChange,
  onMinScoreReset,
  onQueryChange,
  onSortChange,
  onRetry,
  onSelect,
  onSelectSession,
  onSelectRare,
  onSearchLive,
}: Props) {
  const now = useSydneyNow();
  const groups = useMemo(() => groupTitles(titles), [titles]);
  const visible = useMemo(
    () => sortGroups(groups.filter((g) => matchesSearch(g, query)), sortMode),
    [groups, query, sortMode],
  );
  const options = atCinema.status === "ready" ? atCinema.options : atCinema.status === "loading" ? atCinema.last : null;
  const there = useMemo(() => options && cinemaFilms(groups, options, now, sortMode), [groups, options, now, sortMode]);
  const checked = there && checkedLine(there.checks);
  const found = there?.films.filter((f) => matchesSearch(f.film, query)) ?? [];
  const place = cinema && cinemas.find((c) => isCinema(cinema, refOf(c)));
  const placeName = place ? nameOf(place) : "this cinema";
  const together = party === 1 ? "for 1" : `for ${party} together`;

  const named = cinemasNamed(cinemas, query).filter((c) => !isCinema(cinema, refOf(c)));
  const pickNamed = (c: CatalogCinema): void => {
    // The words named the cinema, so left in place they would hide its films.
    flushSync(() => {
      onQueryChange("");
      onCinemaChange(refOf(c));
    });
    document.getElementById("at-cinema")?.focus({ preventScroll: true });
  };

  const seeAll = (
    <button type="button" className="linkbtn" onClick={() => onCinemaChange(null)}>
      See all cinemas
    </button>
  );
  const sorting = (
    <div className="movielist__sort" role="group" aria-label="Sort films">
      {(
        [
          ["sessions", "Most sessions"],
          ["az", "A–Z"],
        ] as const
      ).map(([mode, label]) => (
        <button
          key={mode}
          type="button"
          className={`movielist__sortbtn${sortMode === mode ? " is-active" : ""}`}
          aria-pressed={sortMode === mode}
          onClick={() => onSortChange(mode)}
        >
          {label}
        </button>
      ))}
    </div>
  );

  const cinemaPart = (): ReactNode => {
    if (atCinema.status === "error") {
      return (
        <div className="banner banner--error" role="alert">
          <strong>Couldn&rsquo;t load {placeName}.</strong> This says nothing about whether there are seats.{" "}
          <button type="button" className="linkbtn" onClick={onRetry}>
            Try again
          </button>
        </div>
      );
    }
    if (there === null) return null;
    return (
      <>
        {there.films.length > 1 && sorting}
        {there.films.length === 0 && !there.unlisted && (
          <div className="empty">We know of no sessions still to come at {placeName}. {seeAll}</div>
        )}
        {there.films.length > 0 && found.length === 0 && (
          <div className="empty">
            No film at {placeName} matches &ldquo;{query}&rdquo;. {seeAll}
          </div>
        )}
        {there.unlisted && <div className="banner banner--honest">Some films here are newer than this page. Reload it to see them.</div>}
        {found.length > 0 && (
          <CinemaFilmList
            films={found}
            alone={there.films.length === 1}
            onSelect={onSelect}
            onSelectSession={onSelectSession}
          />
        )}
      </>
    );
  };

  return (
    <div className="movielist">
      <label className="field movielist__search">
        <span>See a film, well.</span>
        <input
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder="Search a film…"
          autoFocus
          aria-label="Search a film"
        />
      </label>

      {named.length > 0 && (
        <ul className="cinemahits" aria-label="Cinemas with this name">
          {named.map((c) => (
            <li key={`${c.chain}:${c.id}`}>
              <button type="button" className="btn btn--ghost" onClick={() => pickNamed(c)}>
                See what is on at {nameOf(c)}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="movielist__where">
        {cinemas.length > 0 && <CinemaChoice cinemas={cinemas} chosen={cinema} onChange={onCinemaChange} />}
        <div className="movielist__party">
          <Stepper label="Party" value={party} onChange={onPartyChange} ariaLabelPrefix="Party" />
          <p className="movielist__coverage">
            {cinemas.length > 0 && <span>Not listed? </span>}
            <button type="button" className="linkbtn" onClick={onSearchLive}>
              Search another cinema
            </button>
          </p>
        </div>
      </div>

      {cinema && (
        <section className="movielist__at" aria-labelledby="at-cinema" aria-busy={atCinema.status === "loading"}>
          <div>
            <h2 id="at-cinema" tabIndex={-1}>On at {placeName}</h2>
            <p role="status">
              {atCinema.status === "loading"
                ? `Checking seats ${together}…`
                : atCinema.status === "ready" && `Good seats ${together} score ${minScore} or more.`}
              {atCinema.status === "ready" && checked && ` ${checked}`}
            </p>
            {minScore !== DEFAULT_MIN_SCORE && (
              <button type="button" className="linkbtn" onClick={onMinScoreReset}>
                Use the usual {DEFAULT_MIN_SCORE}
              </button>
            )}
            {options?.some((o) => o.geometryConfidence === "approximate") && <ApproximateNote />}
          </div>
          {cinemaPart()}
        </section>
      )}

      {query.trim() === "" && (
        <RareSeats
          sessions={cinema ? rare.filter((s) => isCinema(cinema, s)) : rare}
          films={groups}
          cinemas={cinemas}
          onSelect={onSelectRare}
        />
      )}

      {!cinema && titles.length > 0 && sorting}

      {titles.length === 0 && <div className="empty">No films loaded yet. You can still search another cinema.</div>}

      {!cinema && titles.length > 0 && visible.length === 0 && (
        <div className="empty">No titles match &ldquo;{query}&rdquo;.</div>
      )}

      {!cinema && visible.length > 0 && (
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
                <button
                  type="button"
                  className="postercard postercard--button"
                  data-place={`film:${group.key}`}
                  onClick={() => onSelect(group)}
                >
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
