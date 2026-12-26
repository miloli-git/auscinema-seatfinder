import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { test, expect, type Page } from "@playwright/test";
import { checkSite, linkProblem, MAX_BYTES, type SiteResult } from "../../../scripts/live-site";
import { availabilityResponse, catalogResponse, EVENING, MATINEE, optionsResponse } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const bookingUrl = (id: string): string => `https://www.eventcinemas.com.au/orders/tickets#sessionId=${id}`;

/** The fixture site with real-looking booking links, which are never opened. */
async function serve(page: Page, baseURL: string, link = bookingUrl): Promise<void> {
  await installRoutes(page, baseURL);
  await page.route("**/options?*", (route) => {
    const body = optionsResponse(2, 74);
    return route.fulfill({
      json: { ...body, options: body.options.map((o) => ({ ...o, bookingUrl: link(o.sessionId) })) },
    });
  });
}

/** An image host on another address. page.route cannot stand in: the browser counts its answers as 0 bytes. */
async function withImageHost(
  page: Page,
  answer: (res: ServerResponse) => void,
  run: (poster: string) => Promise<void>,
): Promise<void> {
  const server = createServer((_req, res) => answer(res.setHeader("content-type", "image/svg+xml")));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const poster = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  await page.route(poster, (route) => route.continue());
  await page.addInitScript((src) => {
    new Image().src = src;
  }, poster);
  try {
    await run(poster);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

// The image must be valid, or the browser stops the download early.
const SVG_START = '<svg xmlns="http://www.w3.org/2000/svg"><!--';
const OVERSIZED = `${SVG_START}${"x".repeat(MAX_BYTES)}`;

const isoDay = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Films in the order the page lists them, each with its sessions as [chain, day from today]. */
async function serveFilms(page: Page, baseURL: string, films: Array<{ chains: string[]; sessions: [string, number][] }>) {
  await installRoutes(page, baseURL);
  const asked: string[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname === "/seatmap") asked.push(url.searchParams.get("chain") ?? "none");
  });
  const catalog = catalogResponse();
  const titles = films.flatMap(({ chains }, i) =>
    chains.map((chain) => ({
      ...catalog.titles[0]!,
      movieKey: `${chain}:film${i}`,
      chain,
      title: `Film ${"ABCDEF"[i]}`,
      sessionCount: 100 - i * 10,
    })),
  );
  const sessionsOf = (url: string) => {
    const [chain, film] = new URL(url).searchParams.get("movieKey")!.split(":");
    return films[Number(film!.slice(4))]!.sessions.filter(([c]) => c === chain).map(([, offset]) => isoDay(offset));
  };
  await page.route("**/catalog", (route) => route.fulfill({ json: { ...catalog, titles } }));
  await page.route("**/options?*", (route) => {
    const chain = new URL(route.request().url()).searchParams.get("movieKey")!.split(":")[0]!;
    const body = optionsResponse(2, 74);
    const options = sessionsOf(route.request().url()).map((date) => ({
      ...body.options[0]!,
      chain,
      cinemaId: `${chain}-1`,
      cinemaName: `${chain} cinema`,
      sessionId: `${chain}-${date}`,
      date,
      startsAt: `${date}T19:30:00.000Z`,
      bookingUrl: bookingUrl(`${chain}-${date}`),
    }));
    return route.fulfill({ json: { ...body, count: options.length, options } });
  });
  await page.route("**/availability?*", (route) => {
    const body = availabilityResponse(2, 74, null);
    const dates = sessionsOf(route.request().url()).map((date) => ({ ...body.dates[0]!, date }));
    return route.fulfill({ json: { ...body, dates, earliest: dates[0] ?? null, maxCachedDate: dates.at(-1)?.date ?? null } });
  });
  return asked;
}

const failures = (result: SiteResult): string[] => result.checks.filter((c) => !c.ok).map((c) => c.name);

// The weekly live check is only worth running if it fails when the site is wrong.
test.describe("weekly live check", () => {
  test("passes on a healthy site", async ({ page, baseURL }) => {
    await serve(page, baseURL!);
    const result = await checkSite(page, baseURL!);
    expect(result.checks.filter((c) => !c.ok)).toEqual([]);
    expect(result.outage).toBe(false);
  });

  test("fails when Book is hidden", async ({ page, baseURL }) => {
    await serve(page, baseURL!);
    await page.addInitScript(() => {
      document.addEventListener("DOMContentLoaded", () => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(".stickybook .btn { display: none !important }");
        document.adoptedStyleSheets = [sheet];
      });
    });
    const result = await checkSite(page, baseURL!);
    expect(failures(result)).toEqual(expect.arrayContaining(["Book is visible and on screen"]));
    expect(result.outage).toBe(false);
  });

  test("fails when Book names another session", async ({ page, baseURL }) => {
    await serve(page, baseURL!, (id) => bookingUrl(id === EVENING.id ? MATINEE.id : EVENING.id));
    expect(failures(await checkSite(page, baseURL!))).toEqual(["Book link goes to the right chain and session"]);
  });

  test("fails on one oversized download, a server error and a script error", async ({ page, baseURL }) => {
    await serve(page, baseURL!);
    await page.route("**/seatmap?*", (route) => route.fulfill({ status: 502, json: { error: "upstream" } }));
    await page.addInitScript(() => {
      setTimeout(() => {
        throw new Error("broken on purpose");
      });
    });
    await withImageHost(page, (res) => res.end(`${OVERSIZED}--></svg>`), async () => {
      const result = await checkSite(page, baseURL!);
      expect(failures(result)).toEqual([
        "Seat map shows",
        "Book is visible and on screen",
        "Book link goes to the right chain and session",
        "Shown time matches the session chosen",
        "No failed requests to our site",
        "No console errors from our code",
        "Page weight is under the limit",
      ]);
      expect(result.outage).toBe(true);
    });
  });

  test("a hung poster is reported and does not fail the run", async ({ page, baseURL }) => {
    await serve(page, baseURL!);
    await withImageHost(page, (res) => res.write(SVG_START), async (poster) => {
      const result = await checkSite(page, baseURL!, 1_000);
      expect(failures(result)).toEqual([]);
      expect(result.checks.at(-1)!.detail).toContain(`1 not finished: ${poster} (0.00 MB so far)`);
    });
  });

  test("fails on an oversized poster that is still downloading", async ({ page, baseURL }) => {
    await serve(page, baseURL!);
    await withImageHost(page, (res) => res.write(OVERSIZED), async (poster) => {
      const result = await checkSite(page, baseURL!);
      expect(failures(result)).toEqual(["Page weight is under the limit"]);
      expect(result.checks.at(-1)!.detail).toContain(`1 not finished: ${poster}`);
    });
  });

  for (const [script, expected] of [
    ["/cdn-cgi/challenge.js", []],
    ["/assets/ours.js", ["No console errors from our code"]],
  ] as const) {
    test(`an exception from ${script} ${expected.length ? "fails" : "does not count"}`, async ({ page, baseURL }) => {
      await serve(page, baseURL!);
      await page.route(`**${script}`, (route) =>
        route.fulfill({
          contentType: "text/javascript",
          body: 'window.ran = true; Promise.reject(new Error("later")); throw new Error("now");',
        }),
      );
      await page.addInitScript((src) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.head.append(Object.assign(document.createElement("script"), { src }));
        });
      }, script);
      const result = await checkSite(page, baseURL!);
      expect(await page.evaluate("window.ran")).toBe(true);
      expect(failures(result)).toEqual([...expected]);
    });
  }

  test("passes over Village and Reading to a later film and day, and never asks them", async ({ page, baseURL }) => {
    const asked = await serveFilms(page, baseURL!, [
      { chains: ["village"], sessions: [["village", 1]] },
      { chains: ["reading", "hoyts"], sessions: [["reading", 1]] },
      { chains: ["village", "reading", "event"], sessions: [["village", 1], ["reading", 1], ["reading", 2], ["event", 3]] },
    ]);
    const result = await checkSite(page, baseURL!);
    expect(result.checks.filter((c) => !c.ok)).toEqual([]);
    expect(result.checks[1]!.detail).toContain("Film C");
    expect(asked).toEqual(["event"]);
  });

  test("fails and says so when only Village and Reading have sessions", async ({ page, baseURL }) => {
    const asked = await serveFilms(page, baseURL!, [
      { chains: ["village", "reading"], sessions: [["village", 1], ["reading", 2]] },
      { chains: ["reading", "event"], sessions: [["reading", 1]] },
    ]);
    const result = await checkSite(page, baseURL!);
    expect(result.checks[1]).toMatchObject({ ok: false });
    expect(result.checks[1]!.detail).toContain("no Event Cinemas or Hoyts session found");
    expect(result.outage).toBe(false);
    expect(asked).toEqual([]);
  });

  test("knows each chain's own link", () => {
    const problem = (chain: string, sessionId: string, url: string): string | null =>
      linkProblem(url, { chain, sessionId, startsAt: "", bookingUrl: url });
    expect(problem("event", "15823284", bookingUrl("15823284"))).toBeNull();
    const hoyts = "https://www.hoyts.com.au/orders/tickets?cinemaId=BROADW&sessionId=465226";
    expect(problem("hoyts", "BROADW:465226", hoyts)).toBeNull();
    const reading = "https://readingcinemas.com.au/cinemas/rhodes/sessions/110621/HO00004610";
    expect(problem("reading", "rhodes|110621|Standard|1", reading)).toBeNull();
    expect(problem("event", "BROADW:465226", hoyts)).toContain("expected eventcinemas.com.au");
    expect(problem("event", "1", "https://eventcinemas.com.au.example.test/1")).toContain("expected");
  });
});
