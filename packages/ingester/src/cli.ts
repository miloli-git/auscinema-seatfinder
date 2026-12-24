#!/usr/bin/env node
/**
 * Ingester CLI. Modes:
 *
 *   auscinema-ingest seed [watches.json]   seed the watches table (idempotent)
 *   auscinema-ingest ingest --once         one sweep, then exit (the checkpoint entrypoint)
 *   auscinema-ingest ingest                loop on INGEST_INTERVAL_MS (default hourly), backing off
 *   auscinema-ingest rescore [--dry-run]   bring cached scores up to the current curve, no chain calls
 *
 * DATABASE_URL is read from the environment. watches.json path: argv[3] -> $INGEST_WATCHES ->
 * ./watches.json.
 */
import { pathToFileURL } from "node:url";
import { appVersion } from "@auscinema/core";
import { createPool, type Pool } from "./db.js";
import { defaultRegistry } from "./registry.js";
import { runSweep, shouldBackoff } from "./sweep.js";
import { runRefreshTick } from "./refresh.js";
import { createDeadManWebhookPoster, type DeadManAlertState } from "./deadman.js";
import { runRefreshLoopIteration } from "./refresh-loop.js";
import { rescoreStoredSeats } from "./rescore.js";
import { loadWatchesFile, seedWatches } from "./seed.js";

const DEFAULT_WATCHES = "watches.json";
const DEFAULT_INTERVAL_MS = 60 * 60_000; // hourly
const DEFAULT_REFRESH_INTERVAL_MS = 15 * 60_000; // tiered refresh tick cadence
const DEFAULT_BUDGET_PER_CHAIN = 30;
const DEFAULT_TOMBSTONE_RETENTION_MS = 7 * 86_400_000; // keep tombstones 7 days, then purge

function refreshBudget(): number {
  return Number(process.env.REFRESH_BUDGET_PER_CHAIN) || DEFAULT_BUDGET_PER_CHAIN;
}

function tombstoneRetentionMs(): number {
  return Number(process.env.REFRESH_TOMBSTONE_RETENTION_MS) || DEFAULT_TOMBSTONE_RETENTION_MS;
}

const DEFAULT_DEAD_MAN_THRESHOLD_MS = 2 * 60 * 60_000; // 2h with no successful ingest = dead-man
const DEFAULT_DEAD_MAN_DEDUPE_MS = 60 * 60_000; // re-alert at most hourly while stale

function deadManThresholdMs(): number {
  return Number(process.env.REFRESH_DEAD_MAN_THRESHOLD_MS) || DEFAULT_DEAD_MAN_THRESHOLD_MS;
}

function deadManDedupeMs(): number {
  return Number(process.env.REFRESH_DEAD_MAN_DEDUPE_MS) || DEFAULT_DEAD_MAN_DEDUPE_MS;
}

/** Australia/Sydney calendar date "YYYY-MM-DD" for a true UTC instant (matches refresh.ts liveness). */
function sydneyDate(instant: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function logRefresh(row: { id: number; outcome: string; sessions_due: number; sessions_refreshed: number; sessions_new: number; sessions_skipped_budget: number; errors: number }): void {
  log(
    `refresh #${row.id}: ${row.outcome} due=${row.sessions_due} refreshed=${row.sessions_refreshed} ` +
      `new=${row.sessions_new} skipped_budget=${row.sessions_skipped_budget} errors=${row.errors}`,
  );
}

function log(msg: string): void {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function resolveWatchesPath(argv: string[]): string {
  return argv[3] ?? process.env.INGEST_WATCHES ?? DEFAULT_WATCHES;
}

async function doSeed(argv: string[]): Promise<void> {
  const path = resolveWatchesPath(argv);
  const pool = createPool();
  try {
    const seeds = await loadWatchesFile(path);
    const { inserted, reEnabled, disabled, unchanged } = await seedWatches(pool, seeds);
    log(
      `seed: ${inserted} inserted, ${reEnabled} re-enabled, ${disabled} disabled, ` +
        `${unchanged} unchanged from ${path}`,
    );
  } finally {
    await pool.end();
  }
}

async function doIngestOnce(): Promise<void> {
  const pool = createPool();
  try {
    const res = await runSweep({ registry: defaultRegistry(), pool });
    log(
      `sweep #${res.runId}: ${res.watches} watch(es), ${res.sessionsUpserted} session(s) upserted, ` +
        `${res.seatmapsFetched} seat map(s), ${res.errors.length} error(s)`,
    );
    for (const e of res.errors) {
      const subj = e.sessionId ? `watch ${e.watchId} session ${e.sessionId}` : `watch ${e.watchId}`;
      log(`  ${subj} error: ${e.error}`);
    }
  } finally {
    await pool.end();
  }
}

async function doIngestLoop(): Promise<never> {
  const baseInterval = Number(process.env.INGEST_INTERVAL_MS) || DEFAULT_INTERVAL_MS;
  const maxBackoff = baseInterval * 8;
  let backoff = baseInterval;
  const registry = defaultRegistry();
  const pool = createPool();

  while (true) {
    try {
      const res = await runSweep({ registry, pool });
      log(
        `sweep #${res.runId}: ${res.watches} watch(es), ${res.sessionsUpserted} upserted, ` +
          `${res.seatmapsFetched} seat map(s), ${res.errors.length} error(s)`,
      );
      if (shouldBackoff(res, res.watches)) {
        log(`majority of watches failed; backing off ${Math.round(backoff / 1000)}s`);
        await sleep(backoff);
        backoff = Math.min(backoff * 2, maxBackoff);
        continue;
      }
      backoff = baseInterval; // reset on success
    } catch (err) {
      log(`sweep failed: ${(err as Error).message}; backing off ${Math.round(backoff / 1000)}s`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, maxBackoff);
      continue;
    }
    await sleep(baseInterval);
  }
}

async function rescore(pool: Pool, dryRun: boolean): Promise<void> {
  const { found, rescored } = await rescoreStoredSeats(pool, { dryRun });
  log(`rescore${dryRun ? " (dry run)" : ""}: ${rescored} of ${found} session(s) with old scores, rest at their next refresh`);
}

async function doRescore(argv: string[]): Promise<void> {
  const pool = createPool();
  try {
    await rescore(pool, argv.includes("--dry-run"));
  } finally {
    await pool.end();
  }
}

async function doRefreshOnce(): Promise<void> {
  const pool = createPool();
  try {
    const row = await runRefreshTick({
      pool,
      registry: defaultRegistry(),
      nowInstant: new Date(),
      budgetPerChain: refreshBudget(),
      log,
    });
    logRefresh(row);
  } finally {
    await pool.end();
  }
}

async function doRefreshLoop(): Promise<never> {
  log(`refresh worker starting, version ${appVersion()}`);
  const interval = Number(process.env.REFRESH_TICK_INTERVAL_MS) || DEFAULT_REFRESH_INTERVAL_MS;
  const registry = defaultRegistry();
  const pool = createPool();

  // Before the first tick, so cached scores never mix two curves for longer than a restart.
  try {
    await rescore(pool, false);
  } catch (err) {
    log(`rescore failed (non-fatal): ${(err as Error).message}`);
  }

  // P30.3 dead-man: dedupe state held in memory across ticks; one poster reused for the loop.
  const deadManState: DeadManAlertState = {};
  const deadManPoster = createDeadManWebhookPoster(process.env.REFRESH_DEAD_MAN_WEBHOOK);

  while (true) {
    // #64: dead-man check runs BEFORE the tick (inside runRefreshLoopIteration) so it measures
    // staleness against the last PREVIOUS successful ingest, never the row this iteration's own
    // tick is about to write.
    await runRefreshLoopIteration({
      pool,
      registry,
      budgetPerChain: refreshBudget(),
      tombstoneRetentionMs: tombstoneRetentionMs(),
      deadMan: {
        thresholdMs: deadManThresholdMs(),
        dedupeWindowMs: deadManDedupeMs(),
        state: deadManState,
        postWebhook: deadManPoster,
      },
      log,
      logRefresh,
      sydneyDateOf: sydneyDate,
    });
    await sleep(interval);
  }
}

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode === "seed") {
    await doSeed(process.argv);
    return;
  }
  if (mode === "ingest") {
    if (process.argv.includes("--once")) {
      await doIngestOnce();
    } else {
      await doIngestLoop();
    }
    return;
  }
  if (mode === "refresh") {
    if (process.argv.includes("--once")) {
      await doRefreshOnce();
    } else {
      await doRefreshLoop();
    }
    return;
  }
  if (mode === "rescore") {
    await doRescore(process.argv);
    return;
  }
  console.error("usage: auscinema-ingest <seed [watches.json] | ingest [--once] | refresh [--once] | rescore [--dry-run]>");
  process.exitCode = 2;
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`fatal: ${(err as Error).message}`);
    process.exit(1);
  });
}
