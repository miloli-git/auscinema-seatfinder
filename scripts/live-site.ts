/**
 * Follows one visitor's path on the live site at phone size: films, a film, a session, its seat map.
 * Never opens a Book link or a chain's page. The site's own server asks Event or Hoyts for one seat map.
 *
 *   npx tsx scripts/live-site.ts https://seatfinder.miloli.org
 */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "@playwright/test";

const PHONE = { width: 390, height: 844 };
const STEP_MS = 20_000;
const SEAT_MAP_MS = 45_000; // the server's own chain call may take 15 s twice
const RETRY_AFTER_MS = 60_000;
const MAX_FILMS = 10; // each film opened costs a few requests of the site's limit per visitor
/** About three times a normal visit with every poster loaded (1.01 MB on 26 Dec 2026). One full-size poster can break it. */
export const MAX_BYTES = 3_000_000;

const CHAINS: Record<string, { label: string; host: string }> = {
  event: { label: "Event Cinemas", host: "eventcinemas.com.au" },
  hoyts: { label: "Hoyts", host: "hoyts.com.au" },
  reading: { label: "Reading", host: "readingcinemas.com.au" },
  village: { label: "Village", host: "villagecinemas.com.au" },
};

/** The chains this check may cause a request to. The others refuse GitHub and are checked elsewhere. */
const MAY_ASK = ["event", "hoyts"];

interface Option {
  chain: string;
  sessionId: string;
  startsAt: string;
  bookingUrl: string;
}

export interface Check {
  name: string;
  /** null: not reached, because an earlier step failed. */
  ok: boolean | null;
  detail: string;
}

export interface SiteResult {
  ok: boolean;
  /** The site did not answer properly, so a second try is fair. A wrong page is not an outage. */
  outage: boolean;
  checks: Check[];
}

const NAMES = {
  home: "Film list shows",
  film: "Film page shows sessions",
  map: "Seat map shows",
  book: "Book is visible and on screen",
  link: "Book link goes to the right chain and session",
  time: "Shown time matches the session chosen",
  requests: "No failed requests to our site",
  console: "No console errors from our code",
  weight: "Page weight is under the limit",
};

const mb = (bytes: number): string => `${(bytes / 1e6).toFixed(2)} MB`;
const firstLine = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split("\n")[0]!;

function need(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** "Sat 26 Dec" and "3:15 PM". The Z in startsAt is false: it is local cinema time. */
function shownAs(startsAt: string): { day: string; time: string } {
  const at = new Date(startsAt);
  const day = at
    .toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    .replace(",", "");
  const hour = at.getUTCHours();
  const minute = String(at.getUTCMinutes()).padStart(2, "0");
  return { day, time: `${hour % 12 || 12}:${minute} ${hour < 12 ? "AM" : "PM"}` };
}

/** Null when the link is right. Session ids look like "123", "CINEMA:123" or "cinema|123|Standard|1". */
export function linkProblem(href: string, option: Option): string | null {
  const chain = CHAINS[option.chain];
  if (!chain) return `unknown chain ${option.chain}`;
  const url = new URL(href);
  if (url.protocol !== "https:" || !(url.hostname === chain.host || url.hostname.endsWith(`.${chain.host}`))) {
    return `goes to ${url.origin}, expected ${chain.host}`;
  }
  const parts = decodeURIComponent(href).split(/[^\w-]+/);
  const missing = option.sessionId.split(/[|:]/).slice(0, 2).filter((id) => !parts.includes(id));
  if (missing.length > 0) return `does not name session ${option.sessionId}: ${href}`;
  return href === option.bookingUrl ? null : `differs from the session's own link: ${href}`;
}

/** `downloadWaitMs` is how long a step waits for downloads before it goes on without them. */
export async function checkSite(page: Page, site: string, downloadWaitMs = STEP_MS): Promise<SiteResult> {
  const origin = new URL(site).origin;
  // Cloudflare serves its own scripts from /cdn-cgi/ on our address. They are not our code.
  const cloudflares = (url: string): boolean => url.startsWith(`${origin}/cdn-cgi/`);
  const ours = (url: string): boolean => URL.canParse(url) && new URL(url).origin === origin && !cloudflares(url);
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string): void => void checks.push({ name, ok, detail });

  const failed: string[] = [];
  const errors: string[] = [];
  const options = new Map<string, Option>();
  let reading: Promise<void>[] = [];
  let outage = false;

  page.on("requestfailed", (req) => {
    if (!ours(req.url())) return;
    outage = true;
    failed.push(`${new URL(req.url()).pathname}: ${req.failure()?.errorText ?? "failed"}`);
  });
  page.on("response", (res) => {
    if (!ours(res.url())) return;
    const { pathname } = new URL(res.url());
    if (res.status() >= 400) {
      const challenge = res.headers()["cf-mitigated"];
      if (res.status() >= 500 && !challenge) outage = true;
      failed.push(`${pathname}: status ${res.status()}${challenge ? ` (Cloudflare ${challenge})` : ""}`);
    } else if (pathname === "/options") {
      const read = async (): Promise<void> => {
        const body = (await res.json()) as { options: Option[] };
        for (const o of body.options) options.set(o.sessionId, o);
      };
      reading.push(read().catch(() => undefined));
    }
  });
  page.on("console", (msg) => {
    if (msg.type() === "error" && ours(msg.location().url)) errors.push(msg.text().split("\n")[0]!);
  });

  // The browser's own count of bytes received, which includes posters from the chains' image hosts.
  const downloads = new Map<string, { url: string; bytes: number; done: boolean; waitedFor: boolean }>();
  const all = () => [...downloads.values()];
  // Cloudflare's usage reports are sent without waiting for an answer, so they never count as finished.
  const open = () => all().filter((d) => !d.done && !cloudflares(d.url));
  const totalBytes = (): number => all().reduce((sum, d) => sum + d.bytes, 0);
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Network.requestWillBeSent", (e) => {
    downloads.set(e.requestId, { url: e.request.url, bytes: 0, done: false, waitedFor: false });
  });
  cdp.on("Network.dataReceived", (e) => {
    const download = downloads.get(e.requestId);
    if (download) download.bytes += Math.max(e.encodedDataLength, e.dataLength);
  });
  cdp.on("Network.loadingFailed", (e) => {
    const download = downloads.get(e.requestId);
    if (download) download.done = true;
  });
  cdp.on("Network.loadingFinished", (e) => {
    const download = downloads.get(e.requestId);
    if (download) Object.assign(download, { bytes: e.encodedDataLength, done: true });
  });
  // Not page.on("pageerror"), which does not say which script threw.
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails: e }) => {
    const script = e.stackTrace?.callFrames[0]?.url || e.url;
    if (!script || ours(script)) errors.push(firstLine(e.exception?.description ?? e.text));
  });
  await cdp.send("Network.enable");
  await cdp.send("Runtime.enable");

  /** Waits for downloads to end, but only once for any one of them, and not after the limit is passed. */
  const settle = async (): Promise<void> => {
    const deadline = Date.now() + downloadWaitMs;
    const waiting = () => open().filter((d) => !d.waitedFor);
    for (let quiet = 0; quiet < 5 && Date.now() < deadline && totalBytes() <= MAX_BYTES; ) {
      await page.waitForTimeout(100);
      quiet = waiting().length === 0 ? quiet + 1 : 0;
    }
    for (const d of waiting()) d.waitedFor = true;
  };

  const sessions = page.locator("button[data-session]:visible");
  /** The first session on screen that belongs to a chain we may ask. */
  const allowedOnScreen = async (): Promise<Option | undefined> => {
    const ids = await sessions.evaluateAll((els) => els.map((el) => el.getAttribute("data-session") ?? ""));
    const found = ids.map((id) => {
      const option = options.get(id);
      need(option, `session ${id} is on the page but not in the site's own data`);
      return option;
    });
    return found.find((o) => MAY_ASK.includes(o.chain));
  };
  /** The day the film opens on, then its other days in order. */
  const allowedInFilm = async (): Promise<Option | undefined> => {
    const onOpening = await allowedOnScreen();
    if (onOpening || ![...options.values()].some((o) => MAY_ASK.includes(o.chain))) return onOpening;
    const days = page.locator(".datestrip__cell");
    for (let i = 0; i < (await days.count()); i += 1) {
      await days.nth(i).click();
      await page.locator('.datestrip__cell[aria-pressed="true"]').waitFor();
      const option = await allowedOnScreen();
      if (option) return option;
    }
    return undefined;
  };

  let step = NAMES.home;
  try {
    await page.setViewportSize(PHONE);
    page.setDefaultTimeout(STEP_MS);
    await page.goto(site, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch((err: unknown) => {
      outage = true;
      throw err;
    });
    const films = page.locator("button.postercard");
    await films.first().waitFor();
    const count = await films.count();
    const version = await page.locator('meta[name="version"]').getAttribute("content");
    // Posters load as they come into view, and the heaviest may be last on the list.
    for (let i = 0; i < count; i += 2) {
      await films.nth(i).scrollIntoViewIfNeeded();
      await page.waitForTimeout(50);
    }
    await settle();
    add(step, true, `${count} films, version ${version}`);

    step = NAMES.film;
    const names = MAY_ASK.map((chain) => CHAINS[chain]!.label);
    const listed = films.filter({ has: page.locator(".postercard__meta", { hasText: new RegExp(names.join("|")) }) });
    const tries = Math.min(await listed.count(), MAX_FILMS);
    let title = "";
    let option: Option | undefined;
    for (let i = 0; i < tries && !option; i += 1) {
      if (i > 0) {
        await page.getByRole("button", { name: "← Films" }).click();
        await films.first().waitFor();
      }
      options.clear();
      reading = [];
      title = (await listed.nth(i).locator(".postercard__title").innerText()).trim();
      await listed.nth(i).click();
      const answered = page.locator(".movieforward__availability").filter({ hasText: /\S/, hasNotText: "Finding" });
      await answered.or(page.locator(".movieforward .banner--error")).first().waitFor();
      await settle();
      await Promise.all(reading);
      option = await allowedInFilm();
    }
    need(option, `no ${names.join(" or ")} session found in the ${tries} films tried, so no seat map was opened`);
    const id = option.sessionId;
    const session = page.locator(`button[data-session=${JSON.stringify(id)}]:visible`).first();
    const tapped = (await session.locator(".sess__time, .time__clock").innerText()).trim();
    add(step, true, `${title}, ${await sessions.count()} sessions`);

    step = NAMES.map;
    await session.click();
    const panel = page.getByRole("region", { name: "Seat map" });
    const seats = panel.locator('.seat:not([data-q="gap"])');
    const problem = panel.getByText(/Seat map failed|No seat geometry/);
    await seats.first().or(problem).first().waitFor({ timeout: SEAT_MAP_MS });
    need((await problem.count()) === 0, firstLine(await problem.allInnerTexts().then((t) => t.join(" "))));
    add(step, true, `${await seats.count()} seats, ${CHAINS[option.chain]?.label ?? option.chain}`);

    step = NAMES.book;
    // By role, so a hidden button does not count.
    const book = panel.getByRole("link", { name: /^Book on / });
    await book.first().waitFor({ timeout: 5_000 }).catch(() => undefined);
    const links = await book.count();
    const box = links === 1 ? await book.boundingBox() : null;
    const inside =
      box !== null && box.x >= 0 && box.y >= 0 && box.x + box.width <= PHONE.width && box.y + box.height <= PHONE.height;
    const onTop =
      inside &&
      (await book.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }));
    if (links !== 1) add(step, false, `found ${links} visible Book buttons, expected 1`);
    else add(step, onTop, onTop ? "nothing covers it" : inside ? "something covers it" : "it is off screen");

    if (links === 1) {
      step = NAMES.link;
      const wrong = linkProblem((await book.getAttribute("href")) ?? "", option);
      const label = CHAINS[option.chain]?.label ?? option.chain;
      const text = (await book.innerText()).trim();
      const mislabelled = text.includes(label) ? null : `the button says "${text}", expected ${label}`;
      add(step, !wrong && !mislabelled, wrong ?? mislabelled ?? `${label}, session ${id} (not opened)`);
    }

    step = NAMES.time;
    const want = shownAs(option.startsAt);
    const shown = {
      "tapped button": tapped === want.time,
      heading: (await panel.locator(".hero__session").innerText()).includes(`${want.day} · ${want.time}`),
      "Book bar": (await panel.locator(".stickybook").innerText()).includes(`${want.day} · ${want.time}`),
    };
    const off = Object.entries(shown).filter(([, ok]) => !ok).map(([where]) => where);
    const when = `${want.day}, ${want.time}`;
    add(step, off.length === 0, off.length ? `expected ${when}, not shown in: ${off.join(", ")}` : when);
    await settle();
  } catch (err) {
    add(step, false, firstLine(err));
  }

  const unfinished = open();
  const hung = unfinished.filter((d) => ours(d.url));
  if (hung.length > 0) outage = true;
  failed.push(...hung.map((d) => `${new URL(d.url).pathname}: did not finish`));
  add(NAMES.requests, failed.length === 0, [...new Set(failed)].slice(0, 5).join("; ") || "none");
  add(NAMES.console, errors.length === 0, [...new Set(errors)].slice(0, 5).join("; ") || "none");
  const total = totalBytes();
  const largest = all().sort((a, b) => b.bytes - a.bytes)[0];
  const largestText = largest ? `, largest ${mb(largest.bytes)} from ${largest.url.split("?")[0]}` : "";
  // A slow image host is not our fault, so it is reported and does not fail the check.
  const slow = unfinished.filter((d) => !hung.includes(d)).map((d) => `${d.url.split("?")[0]} (${mb(d.bytes)} so far)`);
  const slowText = slow.length > 0 ? `. ${slow.length} not finished: ${slow.slice(0, 5).join(", ")}` : "";
  add(NAMES.weight, total <= MAX_BYTES, `${mb(total)} of ${mb(MAX_BYTES)}${largestText}${slowText}`);

  const results = Object.values(NAMES).map(
    (name) => checks.find((c) => c.name === name) ?? { name, ok: null, detail: "not reached" },
  );
  return { ok: results.every((c) => c.ok), outage, checks: results };
}

export function report(site: string, result: SiteResult, attempt: number): string {
  const word = (ok: boolean | null): string => (ok === null ? "Not reached" : ok ? "Pass" : "**Fail**");
  const cell = (text: string): string => text.replace(/\|/g, "\\|");
  return [
    `### Site: ${result.ok ? "pass" : "fail"}`,
    "",
    `${site} at ${PHONE.width}x${PHONE.height}, attempt ${attempt} of 2 at most.`,
    "",
    "| Check | Result | Detail |",
    "|---|---|---|",
    ...result.checks.map((c) => `| ${c.name} | ${word(c.ok)} | ${cell(c.detail)} |`),
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const site = process.argv[2] ?? "https://seatfinder.miloli.org";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const browser = await chromium.launch();
    const result = await checkSite(await browser.newPage(), site).finally(() => browser.close());
    const text = report(site, result, attempt);
    console.log(text);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
    if (result.ok) return;
    if (!result.outage || attempt === 2) break;
    console.log(`The site did not answer properly. One more try in ${RETRY_AFTER_MS / 1000} s.`);
    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
  }
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
