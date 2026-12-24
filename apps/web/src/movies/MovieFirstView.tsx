import { useEffect, useState } from "react";
import { DEFAULT_MIN_SCORE } from "../format";
import { fetchFilmCatalog, type FilmCatalog } from "./api";
import { FilmScreen } from "./FilmScreen";
import type { TitleGroup } from "./grouping";
import { MovieList } from "./MovieList";

const DEFAULT_PARTY = 1;

type CatalogState =
  | { status: "loading" }
  | { status: "ready"; catalog: FilmCatalog }
  | { status: "error"; error: string };

interface Props {
  /** Opens the live search, which reaches cinemas the cache does not cover. */
  onSearchLive: () => void;
}

/** The film list, then one film. */
export function MovieFirstView({ onSearchLive }: Props) {
  const [state, setState] = useState<CatalogState>({ status: "loading" });
  const [film, setFilm] = useState<TitleGroup | null>(null);
  // Kept here so they carry over from one film to the next.
  const [party, setParty] = useState(DEFAULT_PARTY);
  const [minScore, setMinScore] = useState(DEFAULT_MIN_SCORE);

  useEffect(() => {
    let live = true;
    fetchFilmCatalog()
      .then((catalog) => {
        if (live) setState({ status: "ready", catalog });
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
  if (!film) {
    const { titles, cinemas } = state.catalog;
    return <MovieList titles={titles} cinemas={cinemas} onSelect={setFilm} onSearchLive={onSearchLive} />;
  }
  return (
    <FilmScreen
      key={film.key}
      film={film}
      party={party}
      onPartyChange={setParty}
      minScore={minScore}
      onMinScoreChange={setMinScore}
      onBack={() => setFilm(null)}
    />
  );
}
