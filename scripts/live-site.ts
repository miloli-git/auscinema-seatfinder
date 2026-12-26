/**
 * Follows one visitor's path on the live site at phone size: films, a film, a session, its seat map.
 * Never opens a Book link or a chain's page. The site's own server asks one chain for one seat map.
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
/** About three times a normal visit with every poster loaded (1.01 MB on 26 Dec 2026). One full-size poster can break it. */
export const MAX_BYTES = 3_000_000;

const CHAINS: Record<string, { label: string; host: string }> = {
  event: { label: "Event Cinemas", host: "eventcinemas.com.au" },
  hoyts: { label: "Hoyts", host: "hoyts.com.au" },
  reading: { label: "Reading", host: "readingcinemas.com.au" },
  village: { label: "Village", host: "villagecinemas.com.au" },
};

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

export async function checkSite(page: Page, site: string): Promise<SiteResult> {
  const origin = new URL(site).origin;
  // Cloudflare serves its own scripts from /cdn-cgi/ on our address. They are not our code.
  const ours = (url: string): boolean =>
    URL.canParse(url) && new URL(url).origin === origin && !new URL(url).pathname.startsWith("/cdn-cgi/");
  const checks: Check[] = [];
  const add = (name: string, ok: boolean, detail: string): void => void checks.push({ name, ok, detail });

  const failed: string[] = [];
  const errors: string[] = [];
  const options = new Map<string, Option>();
  const reading: Promise<void>[] = [];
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
  page.on("pageerror", (err) => errors.push(firstLine(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error" && ours(msg.location().url)) errors.push(msg.text().split("\n")[0]!);
  });

  // The browser's own count of bytes received, which includes posters from the chains' image hosts.
  const pending = new Map<string, string>();
  const sizes: Array<{ url: string; bytes: number }> = [];
  const cdp = await page.context().newCDPSession(page);
  cdp.on("Network.requestWillBeSent", (e) => void pending.set(e.requestId, e.request.url));
  cdp.on("Network.loadingFailed", (e) => void pending.delete(e.requestId));
  cdp.on("Network.loadingFinished", (e) => {
    sizes.push({ url: pending.get(e.requestId) ?? "", bytes: e.encodedDataLength });
    pending.delete(e.requestId);
  });
  await cdp.send("Network.enable");
  const settle = async (): Promise<void> => {
    const deadline = Date.now() + STEP_MS;
    for (let quiet = 0; quiet < 5 && Date.now() < deadline; quiet = pending.size === 0 ? quiet + 1 : 0) {
      await page.waitForTimeout(100);
    }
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
    const film = films.first();
    const title = (await film.locator(".postercard__title").innerText()).trim();
    await film.click();
    const session = page.locator("button[data-session]:visible").first();
    await session.waitFor();
    await settle();
    await Promise.all(reading);
    const id = (await session.getAttribute("data-session")) ?? "";
    const tapped = (await session.locator(".sess__time, .time__clock").innerText()).trim();
    const option = options.get(id);
    need(option, "the session on the page is not in the site's own data");
    add(step, true, `${title}, ${await page.locator("button[data-session]:visible").count()} sessions`);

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

  add(NAMES.requests, failed.length === 0, [...new Set(failed)].slice(0, 5).join("; ") || "none");
  add(NAMES.console, errors.length === 0, [...new Set(errors)].slice(0, 5).join("; ") || "none");
  const total = sizes.reduce((sum, s) => sum + s.bytes, 0);
  const largest = [...sizes].sort((a, b) => b.bytes - a.bytes)[0];
  const largestText = largest ? `, largest ${mb(largest.bytes)} from ${largest.url.split("?")[0]}` : "";
  const waiting = pending.size > 0 ? `, ${pending.size} downloads still not finished` : "";
  add(NAMES.weight, total <= MAX_BYTES && !waiting, `${mb(total)} of ${mb(MAX_BYTES)}${largestText}${waiting}`);

  const all = Object.values(NAMES).map(
    (name) => checks.find((c) => c.name === name) ?? { name, ok: null, detail: "not reached" },
  );
  return { ok: all.every((c) => c.ok), outage, checks: all };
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
