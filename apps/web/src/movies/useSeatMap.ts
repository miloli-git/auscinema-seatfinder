import { useEffect, useState } from "react";
import { DEFAULT_SCORING, fetchSeatMap as apiFetchSeatMap, type ScoringParams } from "../api";
import type { ScoredSeatMap } from "../types";
import type { Option } from "./types";

type SeatMapFetcher = (chain: string, sessionId: string, scoring: ScoringParams) => Promise<ScoredSeatMap>;

export type SeatMapState =
  | { status: "loading" }
  | { status: "ok"; map: ScoredSeatMap }
  | { status: "error"; message: string };

const LOADING: SeatMapState = { status: "loading" };

/**
 * One session's live seat map. Every request reaches the cinema chain, so only another session, or
 * opening one again, sends one. The arguments after `option` are for tests and must be stable.
 */
export function useSeatMap(
  option: Pick<Option, "chain" | "sessionId"> | null,
  fetchSeatMap: SeatMapFetcher = apiFetchSeatMap,
  scoring: ScoringParams = DEFAULT_SCORING,
): SeatMapState {
  const chain = option?.chain;
  const sessionId = option?.sessionId;
  const key = `${chain}:${sessionId}`;
  const [answer, setAnswer] = useState<{ key: string; state: SeatMapState } | null>(null);

  useEffect(() => {
    if (chain === undefined || sessionId === undefined) return;
    let live = true;
    fetchSeatMap(chain, sessionId, scoring)
      .then((map): SeatMapState => ({ status: "ok", map }))
      .catch((err: unknown): SeatMapState => ({ status: "error", message: err instanceof Error ? err.message : String(err) }))
      .then((state) => {
        if (live) setAnswer({ key: `${chain}:${sessionId}`, state });
      });
    return () => {
      live = false;
      setAnswer(null);
    };
  }, [chain, sessionId, fetchSeatMap, scoring]);

  return answer?.key === key ? answer.state : LOADING;
}
