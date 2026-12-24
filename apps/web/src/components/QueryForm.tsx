import { useEffect, useMemo, useState } from "react";
import type { AreaKind, Cinema, Movie } from "../types";
import { SELECTABLE_AREA_KINDS } from "../types";
import { fetchCinemas, fetchMovies } from "../api";
import { normalizeTitle } from "../movies/grouping";
import { Stepper } from "../movies/Stepper";

export interface FormValues {
  chain: string;
  movieId: string;
  cinemaIds: string;
  date: string;
  from: string;
  to: string;
  topN: number;
  targetDepth: number;
  depthWeight: number;
  centralityWeight: number;
  allowedAreaKinds: AreaKind[];
  avoidPaired: boolean;
}

export const DEFAULTS: FormValues = {
  chain: "event",
  movieId: "",
  cinemaIds: "",
  date: "",
  from: "",
  to: "",
  topN: 5,
  targetDepth: 0.65,
  depthWeight: 0.5,
  centralityWeight: 0.5,
  allowedAreaKinds: [],
  avoidPaired: false,
};

/** A film to look for at any chain. Each has its own ids, and its own spelling of the title. */
export interface WantedFilm {
  name: string;
  titles: readonly string[];
  movieKeys: readonly string[];
}

/** What a film page hands to the live search. */
export interface SearchStart {
  film: WantedFilm;
  party: number;
  date: string | null;
}

function findWanted(movies: readonly Movie[], chain: string, wanted: WantedFilm): Movie | undefined {
  const titles = new Set(wanted.titles.map(normalizeTitle).filter(Boolean));
  return (
    movies.find((m) => wanted.movieKeys.includes(`${chain}:${m.id}`)) ??
    movies.find((m) => titles.has(normalizeTitle(m.name)))
  );
}

const CHAINS: { value: string; label: string }[] = [
  { value: "event", label: "Event Cinemas" },
  { value: "hoyts", label: "Hoyts" },
  { value: "reading", label: "Reading Cinemas" },
  { value: "village", label: "Village Cinemas" },
];

const AREA_LABEL: Record<AreaKind, string> = {
  standard: "Standard",
  recliner: "Recliner",
  premium: "Premium",
  goldclass: "Gold Class",
  daybed: "Daybed",
  companion: "Companion",
  frontsection: "Front Section",
  other: "Other",
};

/** Parse the comma-separated cinemaIds string into a clean id list. */
function idList(cinemaIds: string): string[] {
  return cinemaIds
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

interface Props {
  values: FormValues;
  onChange: (v: FormValues) => void;
  onSubmit: () => void;
  loading: boolean;
  /** Chosen again by itself whenever the movie list has it. */
  film: WantedFilm | null;
  onFilmChange: (film: WantedFilm | null) => void;
  party: number;
  onPartyChange: (party: number) => void;
  /** Reports a one-line crumb summary of the current search for the collapsed bar. */
  onSummary?: (summary: string) => void;
}

export function QueryForm({
  values,
  onChange,
  onSubmit,
  loading,
  film,
  onFilmChange,
  party,
  onPartyChange,
  onSummary,
}: Props) {
  const [cinemas, setCinemas] = useState<Cinema[]>([]);
  const [cinemaError, setCinemaError] = useState<string | null>(null);
  const [cinemaFilter, setCinemaFilter] = useState("");

  const [movies, setMovies] = useState<Movie[]>([]);
  const [moviesLoading, setMoviesLoading] = useState(false);
  const [movieError, setMovieError] = useState<string | null>(null);

  const set = <K extends keyof FormValues>(key: K, val: FormValues[K]) =>
    onChange({ ...values, [key]: val });

  const selectedIds = useMemo(() => idList(values.cinemaIds), [values.cinemaIds]);

  // Refetch cinemas whenever the chain changes.
  useEffect(() => {
    let live = true;
    setCinemas([]);
    fetchCinemas(values.chain)
      .then((list) => {
        if (live) {
          setCinemas(list);
          setCinemaError(null);
        }
      })
      .catch((err: unknown) => {
        if (live) setCinemaError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      live = false;
    };
  }, [values.chain]);

  // Fetch the movie list once chain + at least one cinema + date are chosen.
  useEffect(() => {
    if (!values.chain || selectedIds.length === 0 || !values.date) {
      setMovies([]);
      setMovieError(null);
      setMoviesLoading(false);
      return;
    }
    let live = true;
    setMoviesLoading(true);
    setMovieError(null);
    fetchMovies(values.chain, selectedIds.join(","), values.date)
      .then((list) => {
        if (!live) return;
        setMovies(list);
        setMoviesLoading(false);
      })
      .catch((err: unknown) => {
        if (!live) return;
        setMovies([]);
        setMovieError(err instanceof Error ? err.message : String(err));
        setMoviesLoading(false);
      });
    return () => {
      live = false;
    };
  }, [values.chain, selectedIds, values.date]);

  // A new list keeps the selected movie, else finds the wanted film in it.
  useEffect(() => {
    if (movies.length === 0 || movies.some((m) => m.id === values.movieId)) return;
    const found = (film && findWanted(movies, values.chain, film)?.id) ?? "";
    if (found !== values.movieId) set("movieId", found);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [movies]);

  const chainLabelOf = (chain: string) => CHAINS.find((c) => c.value === chain)?.label ?? chain;
  const cinemaName = (id: string): string => cinemas.find((x) => x.id === id)?.name ?? id;
  const movieName = (id: string): string => movies.find((m) => m.id === id)?.name ?? "";

  // Report a crumb summary upward whenever the selection resolves.
  useEffect(() => {
    const movie = movieName(values.movieId) || (film?.name ?? "");
    const cine =
      selectedIds.length === 0
        ? ""
        : selectedIds.length === 1
          ? cinemaName(selectedIds[0]!)
          : `${selectedIds.length} cinemas`;
    const parts = [movie, chainLabelOf(values.chain), cine, values.date].filter(Boolean);
    onSummary?.(parts.join("  ·  "));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values.chain, values.movieId, values.cinemaIds, values.date, movies, cinemas, film]);

  const switchChain = (chain: string) => {
    onChange({ ...values, chain, cinemaIds: "", movieId: "" });
    setCinemaFilter("");
    setMovies([]);
  };

  const toggleCinema = (id: string) => {
    const ids = selectedIds.includes(id)
      ? selectedIds.filter((c) => c !== id)
      : [...selectedIds, id];
    onChange({ ...values, cinemaIds: ids.join(", "), movieId: "" });
  };

  const toggleArea = (kind: AreaKind) => {
    const next = values.allowedAreaKinds.includes(kind)
      ? values.allowedAreaKinds.filter((k) => k !== kind)
      : [...values.allowedAreaKinds, kind];
    set("allowedAreaKinds", next);
  };

  const pickMovie = (id: string) => {
    const name = movieName(id);
    onFilmChange(name ? { name, titles: [name], movieKeys: [`${values.chain}:${id}`] } : null);
    set("movieId", id);
  };

  const moviePrompt = (): string => {
    if (selectedIds.length === 0 || !values.date) {
      if (!film) return "Pick cinemas and a date first";
      return `${film.name} (pick a ${selectedIds.length > 0 ? "date" : values.date ? "cinema" : "cinema and date"})`;
    }
    if (moviesLoading) return "Loading movies…";
    if (movies.length === 0) return "No movies playing - try another date/cinema";
    return film && !findWanted(movies, values.chain, film) ? `Not listed there that day: ${film.name}` : "Pick a movie…";
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    onSubmit();
  };

  const filteredCinemas = useMemo(() => {
    const q = cinemaFilter.trim().toLowerCase();
    if (!q) return cinemas;
    return cinemas.filter(
      (c) =>
        c.name.toLowerCase().includes(q) || (c.region ? c.region.toLowerCase().includes(q) : false),
    );
  }, [cinemas, cinemaFilter]);

  const ready =
    Boolean(values.chain) &&
    selectedIds.length > 0 &&
    Boolean(values.date) &&
    Boolean(values.movieId);

  return (
    <form className="form" onSubmit={submit}>
      <label className="field">
        <span>Chain</span>
        <select value={values.chain} onChange={(e) => switchChain(e.target.value)}>
          {CHAINS.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span>Date</span>
        <input type="date" value={values.date} onChange={(e) => set("date", e.target.value)} />
      </label>

      <Stepper label="Party" value={party} onChange={onPartyChange} ariaLabelPrefix="Party" />

      <fieldset className="field fieldset cinemas span-2">
        <legend>Cinemas</legend>
        {selectedIds.length > 0 && (
          <div className="chips">
            {selectedIds.map((id) => (
              <button
                type="button"
                key={id}
                className="chip chip--on"
                onClick={() => toggleCinema(id)}
                title="Remove"
              >
                {cinemaName(id)} ✕
              </button>
            ))}
          </div>
        )}
        {cinemaError && <p className="hint hint--warn">Cinema list unavailable: {cinemaError}</p>}
        {!cinemaError && cinemas.length === 0 && <p className="hint">Loading cinemas…</p>}
        {cinemas.length > 0 && (
          <>
            <input
              type="text"
              placeholder="Filter cinemas by name…"
              value={cinemaFilter}
              onChange={(e) => setCinemaFilter(e.target.value)}
            />
            <div className="checklist">
              {filteredCinemas.map((c) => (
                <label key={c.id} className="checklist__item">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(c.id)}
                    onChange={() => toggleCinema(c.id)}
                  />
                  <span>
                    {c.name}
                    {c.region ? ` (${c.region})` : ""}
                  </span>
                </label>
              ))}
              {filteredCinemas.length === 0 && <p className="hint">No cinemas match that filter.</p>}
            </div>
          </>
        )}
      </fieldset>

      <label className="field span-2">
        <span>Movie</span>
        <select
          value={values.movieId}
          onChange={(e) => pickMovie(e.target.value)}
          disabled={selectedIds.length === 0 || !values.date || moviesLoading}
        >
          <option value="">{moviePrompt()}</option>
          {movies.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        {movieError && <p className="hint hint--warn">Movie list failed: {movieError}</p>}
      </label>

      <label className="field">
        <span>From</span>
        <input type="time" value={values.from} onChange={(e) => set("from", e.target.value)} />
      </label>
      <label className="field">
        <span>To</span>
        <input type="time" value={values.to} onChange={(e) => set("to", e.target.value)} />
      </label>

      <h3 className="form__sub span-2">Seat preferences</h3>

      <label className="field span-2">
        <span>
          How far back <em>{Math.round(values.targetDepth * 100)}%</em>
          <small>front → back</small>
        </span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={values.targetDepth}
          onChange={(e) => set("targetDepth", Number(e.target.value))}
        />
      </label>

      <label className="field span-2">
        <span>
          Aisle ↔ centre <em>{Math.round(values.centralityWeight * 100)}% centre</em>
        </span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={values.centralityWeight}
          onChange={(e) => {
            const c = Number(e.target.value);
            onChange({ ...values, centralityWeight: c, depthWeight: Number((1 - c).toFixed(2)) });
          }}
        />
      </label>

      <fieldset className="field fieldset span-2">
        <legend>Seat classes</legend>
        <div className="chips">
          {SELECTABLE_AREA_KINDS.map((kind) => (
            <button
              type="button"
              key={kind}
              className={`chip${values.allowedAreaKinds.includes(kind) ? " chip--on" : ""}`}
              aria-pressed={values.allowedAreaKinds.includes(kind)}
              onClick={() => toggleArea(kind)}
            >
              {AREA_LABEL[kind]}
            </button>
          ))}
        </div>
        <small className="hint">None selected = all classes allowed.</small>
      </fieldset>

      <label className="field field--check">
        <input
          type="checkbox"
          checked={values.avoidPaired}
          onChange={(e) => set("avoidPaired", e.target.checked)}
        />
        <span>Avoid paired / couple seats</span>
      </label>

      <label className="field">
        <span>Top seats per session</span>
        <input
          type="number"
          min={1}
          max={20}
          value={values.topN}
          onChange={(e) => set("topN", Math.max(1, Number(e.target.value) || 1))}
        />
      </label>

      <button type="submit" className="btn btn--primary" disabled={loading || !ready}>
        {loading ? "Searching…" : "Find best seats"}
      </button>
    </form>
  );
}
