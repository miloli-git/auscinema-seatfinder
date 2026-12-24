import { applyLens, type Lens } from "./lenses";
import type { Option } from "./types";

export interface CinemaRowData {
  key: string;
  /** This cinema's best session under the chosen sort. */
  lead: Option;
  /** Every other session that day, by start time. */
  others: Option[];
}

/** One row per cinema for one day's sessions. The sort picks each lead, and the leads order the rows. */
export function cinemaRows(dayOptions: readonly Option[], lens: Lens): CinemaRowData[] {
  const rows = new Map<string, CinemaRowData>();
  for (const o of applyLens([...dayOptions], lens).options) {
    const key = `${o.chain}:${o.cinemaId}`;
    const row = rows.get(key);
    if (row) row.others.push(o);
    else rows.set(key, { key, lead: o, others: [] });
  }
  for (const row of rows.values()) row.others.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return [...rows.values()];
}
