/**
 * Calls every API route through Caddy on a seeded stack (deploy/ci) and expects JSON back.
 * A route missing from the Caddyfile falls through to the SPA and answers 200 with HTML, so the
 * status code alone proves nothing. Also checks the security headers and the per-visitor rate limit.
 *
 *   node scripts/check-stack.mjs http://localhost:8080
 */
import { randomInt } from "node:crypto";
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
    check: (b) => b.titles?.[0]?.title === "CI Test Film" && b.titles[0].sessionCount === 2 && b.cinemas.length === 0,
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

async function checkRoute(route, deadline, want = EXPECTED[route]) {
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

const oneCinema = {
  path: "?chain=event&cinemaId=ci-cinema",
  status: 200,
  check: (b) => b.count === 2 && b.movieKey === null && b.options.every((o) => o.movieKey === "event:ci-film"),
};
report("/options (one cinema)", await checkRoute("/options", deadline, oneCinema));

// One real poster address per chain, as the adapters return them. Never fetched here.
const POSTERS = {
  event: "https://cdn.eventcinemas.com.au/cdn/resources/movies/19797/images/largeposter.jpg",
  hoyts: "https://imgix.hoyts.com.au/mx/posters/au/avengers-doomsday---payoff-one-sheet-v2.jpg",
  reading: "https://d2apwscfoijj3f.cloudfront.net/wpdata/images/113077-m.jpg",
  village:
    "https://images.ctfassets.net/0scfp84lysj4/1EHqq3mEUm7mzFpYixnFYT/518d0ccfd8c5e85b7ea6207da1501550/1koaim6_VN2_INTL_ONE_SHEET_TEASER_AUS-Digital_StdRes_500px.jpg",
};

/** Either header name passes: the policy starts as report-only and is enforced by renaming it. */
const policyOf = (res) =>
  res.headers.get("content-security-policy") ?? res.headers.get("content-security-policy-report-only") ?? "";

function directive(policy, name) {
  const parts = policy.split(";").map((d) => d.trim().split(/\s+/));
  return parts.find((d) => d[0] === name)?.slice(1) ?? [];
}

const nonceOf = (policy) =>
  directive(policy, "script-src").find((v) => /^'nonce-[A-Za-z0-9+/_-]{16,}={0,2}'$/.test(v));

function commonHeaderProblem(res) {
  const want = {
    "x-content-type-options": "nosniff",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-frame-options": "DENY",
  };
  for (const [name, value] of Object.entries(want)) {
    if (res.headers.get(name) !== value) return `expected ${name}: ${value}, got ${res.headers.get(name)}`;
  }
  return null;
}

function pageProblem(res, html) {
  if (!html.includes('<div id="root">')) return "did not serve the app";
  if (res.headers.get("cache-control") !== "no-store") return "the page can be stored, but its nonce is for one use";
  const policy = policyOf(res);
  if (!nonceOf(policy)) return `no usable script nonce in the policy: ${policy || "none"}`;
  if (directive(policy, "script-src").includes("'unsafe-inline'")) return "the policy allows inline scripts";
  if (!directive(policy, "frame-ancestors").includes("'none'")) return "the policy allows framing";
  for (const [chain, url] of Object.entries(POSTERS)) {
    if (!directive(policy, "img-src").includes(new URL(url).origin)) return `the policy blocks ${chain} posters`;
  }
  return commonHeaderProblem(res);
}

async function checkHeaders() {
  const first = await fetch(`${base}/`);
  const html = await first.text();
  report("/ (web page)", pageProblem(first, html));
  report("/ (web version)", html.includes(`<meta name="version" content="${version}"`) ? null : `is not ${version}`);

  // A 304 here would pair a new nonce with the page the browser already holds.
  const again = await fetch(`${base}/`, {
    headers: {
      "if-none-match": first.headers.get("etag") ?? "*",
      "if-modified-since": first.headers.get("last-modified") ?? new Date().toUTCString(),
    },
  });
  report("/ (repeat visit)", again.status === 200 ? pageProblem(again, await again.text()) : `got ${again.status}`);
  const changes = nonceOf(policyOf(first)) !== nonceOf(policyOf(again));
  report("nonce changes per request", changes ? null : "same nonce twice, or none");

  const deep = await fetch(`${base}/some/client/route`);
  report("/some/client/route (SPA fallback)", pageProblem(deep, await deep.text()));

  const script = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  if (!script) return report("asset headers", "no script found in the page");
  const asset = await fetch(`${base}${script}`);
  const cacheable = !asset.headers.get("cache-control")?.includes("no-store");
  report("asset headers", asset.ok ? commonHeaderProblem(asset) : `got ${asset.status}`);
  report("assets stay cacheable", cacheable ? null : "sent no-store");
  // A missing font would come back as the page with status 200, and the app would quietly use another.
  const font = html.match(/href="(\/assets\/[^"]+\.woff2)"/)?.[1];
  const sent = font && Buffer.from(await (await fetch(`${base}${font}`)).arrayBuffer());
  report("heading font", sent?.subarray(0, 4).toString("latin1") === "wOF2" ? null : `no font at ${font ?? "the page"}`);
  report("API headers", commonHeaderProblem(await fetch(`${base}/healthz`)));
}

/** Uses /healthz: it counts towards the limit and reaches no chain. */
async function checkRateLimit() {
  const get = (headers) => fetch(`${base}/healthz`, { headers });
  const left = (res) => Number(res.headers.get("x-ratelimit-remaining"));
  // New addresses each run, so a second run inside the window starts with full allowances.
  const net = `2001:db8:${randomInt(1, 65536).toString(16)}`;
  const visitor = (n) => ({ "cf-connecting-ip": `${net}:${n}::1` });

  const first = await get(visitor(1));
  const limit = Number(first.headers.get("x-ratelimit-limit"));
  if (!limit || left(first) !== limit - 1) {
    return report("rate limit", `a new visitor should have ${limit - 1} left, got ${left(first)}`);
  }
  for (let i = 1; i < limit; i += 1) await get(visitor(1));
  const over = await get(visitor(1));
  report("over the limit gets 429", over.status === 429 ? null : `got ${over.status} after ${limit} requests`);

  const other = await get(visitor(2));
  const separate = other.status === 200 && left(other) === limit - 1;
  report("a second visitor has a separate allowance", separate ? null : `got ${other.status}, ${left(other)} left`);

  const forged = { "x-forwarded-for": "203.0.113.9", "x-real-ip": "203.0.113.9", forwarded: "for=203.0.113.9" };
  const spoofed = await get({ ...visitor(1), ...forged });
  report("a forged forwarded header buys nothing", spoofed.status === 429 ? null : `got ${spoofed.status}`);

  const peer = await get({ "x-forwarded-for": `${net}:3::1` });
  const samePeer = await get({ "x-forwarded-for": `${net}:4::1` });
  const shared = left(samePeer) === left(peer) - 1;
  report("without Cloudflare's header the peer address counts", shared ? null : `${left(peer)}, then ${left(samePeer)}`);
}

for (const check of [checkHeaders, checkRateLimit]) {
  await check().catch((err) => report(check.name, err.cause?.code ?? err.message));
}

console.log(failed ? `${failed} failed` : `all ${routes.length} API routes answer JSON through Caddy; headers and rate limit hold`);
process.exitCode = failed ? 1 : 0;
