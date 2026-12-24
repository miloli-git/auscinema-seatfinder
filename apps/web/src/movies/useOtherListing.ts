import { useEffect, useState } from "react";
import { sydneyNow } from "../format";
import { fetchOptions } from "./api";
import { isStillToCome } from "./film";
import { isSession, type SessionRef } from "./link";

export type Lookup = "looking" | "absent" | "failed";

/**
 * Looks for a link's session in a chain's other listings of the same title. Names swap between listings
 * as their session counts change, so an older link can open the wrong one.
 */
export function useOtherListing(
  /** null when there is nothing to look for. Listings are movieKeys by film name. */
  wanted: { session: SessionRef; listings: ReadonlyMap<string, readonly string[]> } | null,
  settings: { party: number; minScore: number },
  onFound: (filmName: string) => void,
): Lookup {
  const key = wanted && JSON.stringify([wanted.session, [...wanted.listings]]);
  const [answer, setAnswer] = useState<{ key: string; result: Lookup } | null>(null);
  const { party, minScore } = settings;
  const settled = answer !== null && answer.key === key;

  useEffect(() => {
    if (key === null || settled) return;
    const [session, listings] = JSON.parse(key) as [SessionRef, [string, string[]][]];
    let live = true;
    const look = async (): Promise<void> => {
      let result: Lookup = "absent";
      for (const [name, movieKeys] of listings) {
        for (const movieKey of movieKeys) {
          try {
            const { options } = await fetchOptions({ movieKey, party, minScore });
            if (!live) return;
            if (options.some((o) => isSession(session, o) && isStillToCome(o, sydneyNow()))) return onFound(name);
          } catch {
            result = "failed";
          }
        }
      }
      if (live) setAnswer({ key, result });
    };
    void look();
    return () => {
      live = false;
    };
  }, [key, settled, party, minScore, onFound]);

  return settled ? answer.result : "looking";
}
