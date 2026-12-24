import { readFileSync } from "node:fs";

/** The release this code belongs to. Root package.json is the only place it is written. */
export function appVersion(): string {
  const root = new URL("../../../package.json", import.meta.url);
  return (JSON.parse(readFileSync(root, "utf8")) as { version: string }).version;
}
