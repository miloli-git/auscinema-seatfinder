import { useEffect, useMemo, useState } from "react";
import { chainLabel, sydneyNow } from "../format";
import { useDebouncedValue } from "../useDebouncedValue";
import { buildFilm, fetchFilm, type Film, type FilmData, type FilmQuery } from "./film";

const DEBOUNCE_MS = 350;
const CLOCK_MS = 30_000;

export type FilmState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; film: Film }
  /** Every chain failed. One failing chain is `ready`, with the chain in `film.failedChains`. */
  | { status: "error"; error: string };

/** Sydney wall time that moves on while the page is open, so sessions leave the list as they start. */
function useSydneyNow(): { date: string; time: string } {
  const [now, setNow] = useState(() => sydneyNow());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow((prev) => {
        const next = sydneyNow();
        return next.date === prev.date && next.time === prev.time ? prev : next;
      });
    }, CLOCK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * Loads one film across its chains. Headcounts and min score are debounced here, so pass raw values.
 * A new film loads at once. Identity of `query` does not matter: only its values start a request.
 */
export function useFilm(query: FilmQuery | null): FilmState {
  const entriesKey = JSON.stringify(query?.entries.map(({ chain, movieKey }) => ({ chain, movieKey })) ?? []);
  const currentSettings = JSON.stringify({
    party: query?.party ?? 1,
    minScore: query?.minScore ?? 0,
    dayCounts: [...(query?.dayCounts ?? [])].sort(([a], [b]) => a.localeCompare(b)),
  });
  // Until the debounce has seen this film, use the settings it opened with. The debounced ones still
  // belong to the last film, and the current ones would send a request per step of a drag.
  const [opened, setOpened] = useState({ entriesKey, settings: currentSettings });
  if (opened.entriesKey !== entriesKey) setOpened({ entriesKey, settings: currentSettings });
  const settled = useDebouncedValue(`${entriesKey}|${currentSettings}`, DEBOUNCE_MS);
  const settingsKey = settled.startsWith(`${entriesKey}|`) ? settled.slice(entriesKey.length + 1) : opened.settings;
  const requestKey = `${entriesKey}|${settingsKey}`;
  const [loaded, setLoaded] = useState<{ key: string; data: FilmData } | null>(null);
  const now = useSydneyNow();

  useEffect(() => {
    const entries = JSON.parse(entriesKey) as FilmQuery["entries"];
    if (entries.length === 0) return;
    const { party, minScore, dayCounts } = JSON.parse(settingsKey) as {
      party: number;
      minScore: number;
      dayCounts: [string, number][];
    };
    const abort = new AbortController();
    void fetchFilm({ entries, party, minScore, dayCounts: new Map(dayCounts) }, { signal: abort.signal }).then((data) => {
      if (!abort.signal.aborted) setLoaded({ key: `${entriesKey}|${settingsKey}`, data });
    });
    return () => abort.abort();
  }, [entriesKey, settingsKey]);

  const data = loaded?.key === requestKey ? loaded.data : null;
  return useMemo((): FilmState => {
    if (entriesKey === "[]") return { status: "idle" };
    if (!data) return { status: "loading" };
    const film = buildFilm(data, now);
    if (film.chains.every((c) => c.status === "failed")) {
      return { status: "error", error: `Couldn't load ${film.chains.map((c) => chainLabel(c.chain)).join(", ")}` };
    }
    return { status: "ready", film };
  }, [entriesKey, data, now]);
}
