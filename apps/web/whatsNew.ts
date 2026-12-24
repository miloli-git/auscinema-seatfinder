import { readFileSync } from "node:fs";
import { newestReleases } from "./src/changelog.ts";

const VERSIONS_SHOWN = 3;

/** Puts the newest changelog summaries into the bundle. A missing changelog fails the build. */
export const whatsNew = {
  __RELEASES__: JSON.stringify(
    newestReleases(readFileSync(new URL("../../CHANGELOG.md", import.meta.url), "utf8"), VERSIONS_SHOWN),
  ),
};
