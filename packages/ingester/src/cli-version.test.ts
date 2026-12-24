import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the refresh worker logs its version before anything else", () => {
  const env = { ...process.env };
  // No database, so the worker stops before its first tick and calls no chain.
  delete env.DATABASE_URL;
  const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
  const run = spawnSync(process.execPath, [cli, "refresh"], { env, encoding: "utf8", timeout: 20_000 });
  const { version } = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  assert.ok(run.stdout.split("\n")[0]?.endsWith(`refresh worker starting, version ${version}`), run.stdout);
  assert.match(run.stderr, /DATABASE_URL is not set/);
});
