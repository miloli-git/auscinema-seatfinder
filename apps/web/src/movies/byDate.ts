import type { Option } from "./types";

/** Stable partition by date: days ascending, existing order preserved within each day. */
export function stablePartitionByDate(options: readonly Option[]): Option[] {
  const byDate = new Map<string, Option[]>();
  for (const o of options) {
    const run = byDate.get(o.date);
    if (run) run.push(o);
    else byDate.set(o.date, [o]);
  }
  return [...byDate.keys()].sort().flatMap((date) => byDate.get(date)!);
}
