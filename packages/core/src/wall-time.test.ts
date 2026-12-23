import { test } from "node:test";
import assert from "node:assert/strict";
import { localWallTime } from "./wall-time.ts";

test("localWallTime keeps the listed clock time and drops fraction and offset", () => {
  for (const [listed, expected] of [
    ["2026-12-24T10:00:00+11:00", "2026-12-24T10:00:00"],
    ["2026-12-24T00:20:00.000000+09:30", "2026-12-24T00:20:00"],
    ["2026-12-24T23:45+08:00", "2026-12-24T23:45"],
    ["2026-12-24T10:00:00", "2026-12-24T10:00:00"],
    ["2026-12-24", "2026-12-24"],
    ["", ""],
  ] as const) {
    assert.equal(localWallTime(listed), expected, listed);
  }
});
