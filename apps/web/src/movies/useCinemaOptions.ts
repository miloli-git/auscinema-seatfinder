import { useCallback, useEffect, useState } from "react";
import { useDebouncedValue } from "../useDebouncedValue";
import { fetchCinemaOptions } from "./api";
import { isCinema, type CinemaRef } from "./film";
import type { CinemaOption } from "./types";

const DEBOUNCE_MS = 350;
/** Coming back from a film within this shows what was there, and asks nothing. */
const KEEP_MS = 5 * 60_000;

export type CinemaOptionsState =
  /** `last` is this cinema's answer for the settings before, to hold the page still. */
  | { status: "loading"; last: CinemaOption[] | null }
  | { status: "ready"; options: CinemaOption[] }
  | { status: "error" };

interface Answer {
  key: string;
  cinema: CinemaRef;
  at: number;
  /** null when the request failed. */
  options: CinemaOption[] | null;
}

/** Every session at one cinema. While `active` is false it asks nothing and keeps the last answer. */
export function useCinemaOptions(
  cinema: CinemaRef | null,
  party: number,
  minScore: number,
  active: boolean,
): { state: CinemaOptionsState; retry: () => void } {
  const keyFor = (settings: string): string | null => cinema && `${settings}|${cinema.chain}|${cinema.cinemaId}`;
  const settings = `${party}|${minScore}`;
  // Only steps of the party count wait for the last one. Another cinema loads at once.
  const key = keyFor(useDebouncedValue(settings, DEBOUNCE_MS));
  const [answer, setAnswer] = useState<Answer | null>(null);
  const loadedAt = answer !== null && answer.key === key && answer.options !== null ? answer.at : null;
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!active || key === null || (loadedAt !== null && Date.now() - loadedAt < KEEP_MS)) return;
    const [p, min, chain, ...id] = key.split("|");
    const at: CinemaRef = { chain: chain as CinemaRef["chain"], cinemaId: id.join("|") };
    let live = true;
    fetchCinemaOptions({ ...at, party: Number(p), minScore: Number(min) })
      .then((res) => res.options)
      .catch(() => null)
      .then((options) => {
        if (live) setAnswer({ key, cinema: at, at: Date.now(), options });
      });
    return () => {
      live = false;
    };
  }, [active, key, loadedAt, tries]);

  const retry = useCallback(() => {
    setAnswer(null);
    setTries((n) => n + 1);
  }, []);

  let state: CinemaOptionsState;
  if (answer !== null && answer.key === keyFor(settings)) {
    state = answer.options === null ? { status: "error" } : { status: "ready", options: answer.options };
  } else {
    const same = answer !== null && cinema !== null && isCinema(cinema, answer.cinema);
    state = { status: "loading", last: same ? answer.options : null };
  }
  return { state, retry };
}
