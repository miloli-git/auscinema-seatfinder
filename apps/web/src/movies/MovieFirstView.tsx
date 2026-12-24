import { useEffect, useState } from "react";
import { DEFAULT_MIN_SCORE } from "../format";
import { fetchFilmCatalog, type FilmCatalog } from "./api";
import { FilmScreen } from "./FilmScreen";
import { groupTitles, type TitleGroup } from "./grouping";
import { nameFilms, type FilmLink } from "./link";
import { LinkNotice } from "./LinkNotice";
import { MovieList } from "./MovieList";
import { PAIR } from "./RareSeats";
import type { RareSession } from "./types";
import { useLink } from "./useLink";

type CatalogState =
  | { status: "loading" }
  | { status: "ready"; catalog: FilmCatalog; films: ReadonlyMap<string, TitleGroup> }
  | { status: "error"; error: string };

interface Props {
  /** Opens the live search, which reaches cinemas the cache does not cover. */
  onSearchLive: () => void;
}

/** The film list, then one film. */
export function MovieFirstView({ onSearchLive }: Props) {
  const [state, setState] = useState<CatalogState>({ status: "loading" });
  const films = state.status === "ready" ? state.films : null;
  const { link, notices, change, correct, clearNotices, openFilm, openList, setMapOpen } = useLink(films);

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
          <button type="button" className="linkbtn" onClick={onSearchLive}>
            Search another cinema
          </button>
        </p>
      </div>
    );
  }
  const film = link.film === null ? undefined : state.films.get(link.film);
  if (!film) {
    const { titles, cinemas, rare } = state.catalog;
    const select = (chosen: TitleGroup, at?: Partial<FilmLink>): void => {
      const name = [...state.films].find(([, g]) => g.key === chosen.key)?.[0];
      if (name !== undefined) openFilm(name, at);
    };
    // The card promises a good pair, so the map opens for two at the usual minimum score.
    const selectRare = (chosen: TitleGroup, s: RareSession): void =>
      select(chosen, {
        day: s.date,
        party: PAIR,
        minScore: null,
        session: { chain: s.chain, sessionId: s.sessionId },
      });
    return (
      <>
        <LinkNotice notices={notices} />
        <MovieList
          titles={titles}
          cinemas={cinemas}
          rare={rare}
          onSelect={select}
          onSelectRare={selectRare}
          onSearchLive={onSearchLive}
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
      minScore={link.minScore ?? DEFAULT_MIN_SCORE}
      onChange={change}
      onMinScoreChange={(n) => change({ minScore: n === DEFAULT_MIN_SCORE ? null : n })}
      onCorrect={correct}
      onMoveOn={clearNotices}
      onMapOpen={setMapOpen}
      onBack={openList}
    />
  );
}
