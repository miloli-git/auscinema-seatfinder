/**
 * Clock time as the chain lists it: "2026-12-24T10:00:00.000000+11:00" -> "2026-12-24T10:00:00".
 * Cut from the string, never via Date: Date would shift it to the machine's or UTC's clock.
 * Anything that is not an ISO date-time comes back unchanged.
 */
export function localWallTime(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?/.exec(iso)?.[0] ?? iso;
}
