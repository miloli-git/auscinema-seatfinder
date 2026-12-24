import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SearchStart } from "../components/QueryForm";
import { DEFAULT_MIN_SCORE } from "../format";
import { fetchFilmCatalog, type FilmCatalog } from "./api";
import { refOf } from "./CinemaChoice";
import { FilmScreen } from "./FilmScreen";
import { groupTitles, type TitleGroup } from "./grouping";
import { CINEMA_UNCOVERED, nameFilms, partyOn, sameCinema, type FilmLink } from "./link";
import { LinkNotice } from "./LinkNotice";
import { MovieList } from "./MovieList";
import { displayMovieTitle } from "./present";
import { PAIR } from "./RareSeats";
import type { SortMode } from "./sort";
import type { CinemaOption, RareSession } from "./types";
import { useCinemaOptions } from "./useCinemaOptions";
import { useLink, type CarriedParty } from "./useLink";

type CatalogState =
  | { status: "loading" }
  | { status: "ready"; catalog: FilmCatalog; films: ReadonlyMap<string, TitleGroup> }
  | { status: "error"; error: string };

interface Props {
  /** Opens the live search, which reaches cinemas the cache does not cover. A film page says what to start with. */
  onSearchLive: (start?: SearchStart) => void;
  /** The party last chosen, here or in the live search. null goes by the address. */
  party?: CarriedParty | null;
  /** Tells the live search the party, and the one on screen, for when someone goes forward to it. */
  onParty?: (party: CarriedParty, shown: number) => void;
}

/** The film list, then one film. */
export function MovieFirstView({ onSearchLive, party = null, onParty }: Props) {
  const [state, setState] = useState<CatalogState>({ status: "loading" });
  const films = state.status === "ready" ? state.films : null;
  const { link, notices, change, correct, clearNotices, openFilm, openList, closeMap, settle, setMapOpen } = useLink(films, party);
  const partyShown = partyOn(link, link.day);
  useEffect(() => onParty?.({ party: link.party, bySearch: false }, partyShown), [onParty, link.party, partyShown]);
  const [query, setQuery] = useState("");
  const [sortMode, setSortMode] = useState<SortMode>("sessions");

  const film = link.film === null ? undefined : films?.get(link.film);
  const onList = films !== null && film === undefined;
  const minScore = link.minScore ?? DEFAULT_MIN_SCORE;
  const cinemas = state.status === "ready" ? state.catalog.cinemas : null;
  const covered = useMemo(
    () => link.cinema === null || !cinemas?.length || cinemas.some((c) => sameCinema(refOf(c), link.cinema)),
    [cinemas, link.cinema],
  );
  const atCinema = useCinemaOptions(link.cinema, link.party, minScore, onList && covered);
  // Before paint, so the list never shows a cinema it cannot speak for.
  useLayoutEffect(() => {
    if (onList && !covered) correct({ cinema: null }, [CINEMA_UNCOVERED]);
  }, [onList, covered, correct]);

  /** Where the list was left, so coming back from a film finds the same place. */
  const left = useRef<{ top: number; place: string | undefined; cinema: FilmLink["cinema"] } | null>(null);
  const cinemaNow = useRef(link.cinema);
  useLayoutEffect(() => {
    cinemaNow.current = link.cinema;
  }, [link.cinema]);
  useLayoutEffect(() => {
    if (!onList || left.current === null) return;
    const { top, place, cinema } = left.current;
    left.current = null;
    const same = sameCinema(cinema, cinemaNow.current);
    document.documentElement.scrollTop = same ? top : 0;
    const from = [...document.querySelectorAll<HTMLElement>("[data-place]")].find((el) => el.dataset.place === place);
    if (same) from?.focus({ preventScroll: true });
  }, [onList]);

  useEffect(() => {
    let live = true;
    fetchFilmCatalog()
      .then((catalog) => {
        if (live) setState({ status: "ready", catalog, films: nameFilms(groupTitles(catalog.titles)) });
      })
      .catch((err: unknown) => {
        if (live) setState({ status: "error", error: err instanceof Error ? err.message : String(err) });
      });
    return () => {
      live = false;
    };
  }, []);

  // The live search needs no film list, so it must stay reachable when the list is slow or down.
  if (state.status !== "ready") {
    return (
      <div className="movielist">
        {state.status === "loading" ? (
          <div className="empty">Loading titles…</div>
        ) : (
          <div className="banner banner--error" role="alert">
            <strong>Couldn&rsquo;t load the movie list.</strong> {state.error}
          </div>
        )}
        <p className="movielist__coverage">
          {state.status === "error" && "You can still ask a cinema directly. "}
          <button type="button" className="linkbtn" onClick={() => onSearchLive()}>
            Search another cinema
          </button>
        </p>
      </div>
    );
  }
  if (!film) {
    const { titles, cinemas, rare } = state.catalog;
    const select = (chosen: TitleGroup, at?: Partial<FilmLink>): void => {
      const name = [...state.films].find(([, g]) => g.key === chosen.key)?.[0];
      if (name === undefined) return;
      const top = document.documentElement.scrollTop;
      left.current = { top, place: (document.activeElement as HTMLElement | null)?.dataset.place, cinema: link.cinema };
      openFilm(name, at);
    };
    // The card promises a good pair, so the map opens for two at the usual minimum score.
    const selectRare = (chosen: TitleGroup, s: RareSession): void =>
      select(chosen, {
        day: s.date,
        party: PAIR,
        minScore: null,
        cinema: { chain: s.chain, cinemaId: s.cinemaId },
        session: { chain: s.chain, sessionId: s.sessionId },
      });
    const selectSession = (chosen: TitleGroup, o: CinemaOption): void =>
      select(chosen, { day: o.date, session: { chain: o.chain, sessionId: o.sessionId } });
    return (
      <>
        <LinkNotice notices={notices} />
        <MovieList
          titles={titles}
          cinemas={cinemas}
          rare={rare}
          cinema={link.cinema}
          party={link.party}
          minScore={minScore}
          atCinema={atCinema.state}
          query={query}
          sortMode={sortMode}
          onCinemaChange={(cinema) => {
            clearNotices();
            change({ cinema });
          }}
          onPartyChange={(party) => change({ party })}
          onMinScoreReset={() => change({ minScore: null })}
          onQueryChange={setQuery}
          onSortChange={setSortMode}
          onRetry={atCinema.retry}
          onSelect={(chosen) => select(chosen)}
          onSelectSession={selectSession}
          onSelectRare={selectRare}
          onSearchLive={() => {
            settle();
            onSearchLive();
          }}
        />
      </>
    );
  }
  return (
    <FilmScreen
      key={film.key}
      film={film}
      films={state.films}
      catalogCinemas={state.catalog.cinemas}
      link={link}
      notices={notices}
      minScore={minScore}
      onChange={change}
      onMinScoreChange={(n) => change({ minScore: n === DEFAULT_MIN_SCORE ? null : n })}
      onCorrect={correct}
      onMoveOn={clearNotices}
      onMapOpen={setMapOpen}
      onCloseMap={closeMap}
      onBack={openList}
      onSearchLive={(day) => {
        // A party set in the search comes back to this day, which the address may not name yet.
        settle(link.groupMode ? day : undefined);
        const titles = film.entries.map((e) => e.title);
        const name = displayMovieTitle(film.displayTitle, film.entries[0]!.chain);
        onSearchLive({
          film: { name, titles, movieKeys: film.entries.map((e) => e.movieKey) },
          party: partyOn(link, day),
          date: day,
        });
      }}
    />
  );
}
