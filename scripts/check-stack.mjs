/**
 * Calls every API route through Caddy on a seeded stack (deploy/ci) and expects JSON back.
 * A route missing from the Caddyfile falls through to the SPA and answers 200 with HTML, so the
 * status code alone proves nothing.
 *
 *   node scripts/check-stack.mjs http://localhost:8080
 */
import { readFileSync } from "node:fs";

const base = (process.argv[2] ?? "http://localhost:8080").replace(/\/$/, "");
const READY_TIMEOUT_MS = 60_000;
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// These handlers can call a cinema chain. Without parameters they answer 400 before any adapter runs.
const needsChain = {
  path: "",
  status: 400,
  check: (b) => b.error === "missing required query param: chain",
};
const notCached = (b) => b.freshness?.coverage?.event === "not_cached";

const EXPECTED = {
  "/healthz": { path: "", status: 200, check: (b) => b.ok === true && b.version === version },
  "/cinemas": needsChain,
  "/movies": needsChain,
  "/sessions": needsChain,
  "/seatmap": needsChain,
  "/best": needsChain,
  "/together": {
    path: "?chain=event&movieId=ci-film",
    status: 200,
    check: (b) => b.count === 2 && b.results.every((r) => r.block) && notCached(b),
  },
  "/catalog": {
    path: "",
    status: 200,
    check: (b) => b.titles?.[0]?.title === "CI Test Film" && b.titles[0].sessionCount === 2,
  },
  "/options": {
    path: "?movieKey=event:ci-film",
    status: 200,
    check: (b) => b.count === 2 && b.options.every((o) => o.fitTier === "together") && notCached(b),
  },
  "/availability": {
    path: "?movieKey=event:ci-film",
    status: 200,
    check: (b) => b.earliest?.state === "good-block" && b.earliestLeadDays === 1,
  },
};

/** The routes the API really declares, so a new one cannot be added without a check here. */
function declaredRoutes() {
  const source = readFileSync(new URL("../packages/api/src/index.ts", import.meta.url), "utf8");
  return [...source.matchAll(/\bapp\.(?:get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
}

/** Retries only while the stack is starting: Caddy down, or Caddy up with no API behind it. */
async function fetchWhenUp(url, deadline) {
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.status !== 502 || Date.now() > deadline) return res;
    } catch (err) {
      if (Date.now() > deadline) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

async function checkRoute(route, deadline) {
  const want = EXPECTED[route];
  if (!want) return "declared in packages/api/src/index.ts but has no check in this script";
  let res;
  try {
    res = await fetchWhenUp(`${base}${route}${want.path}`, deadline);
  } catch (err) {
    return `no answer: ${err.cause?.code ?? err.message}`;
  }
  const type = res.headers.get("content-type") ?? "none";
  const text = await res.text();
  if (!type.includes("application/json")) {
    return `expected JSON, got ${type} (status ${res.status}). Is it in the @api list in deploy/Caddyfile?`;
  }
  if (res.status !== want.status) return `expected ${want.status}, got ${res.status}: ${text.slice(0, 200)}`;
  if (!want.check(JSON.parse(text))) return `unexpected body: ${text.slice(0, 400)}`;
  return null;
}

const routes = declaredRoutes();
let failed = 0;
const report = (name, problem) => {
  if (problem) failed += 1;
  console.log(`${problem ? "FAIL" : "ok  "} ${name}${problem ? `: ${problem}` : ""}`);
};

const deadline = Date.now() + READY_TIMEOUT_MS;
for (const route of routes) report(route, await checkRoute(route, deadline));
for (const route of Object.keys(EXPECTED)) {
  if (!routes.includes(route)) report(route, "checked here but no longer declared by the API");
}

const page = await fetch(`${base}/`).catch(() => null);
const html = (await page?.text()) ?? "";
report("/ (web page)", html.includes('<div id="root">') ? null : "did not serve the app");
report("/ (web version)", html.includes(`<meta name="version" content="${version}"`) ? null : `is not ${version}`);

console.log(failed ? `${failed} failed` : `all ${routes.length} API routes answer JSON through Caddy`);
process.exitCode = failed ? 1 : 0;
