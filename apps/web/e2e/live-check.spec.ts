import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, expect, type Page } from "@playwright/test";
import { checkSite, linkProblem, MAX_BYTES, type SiteResult } from "../../../scripts/live-site";
import { EVENING, MATINEE, optionsResponse } from "./fixtures/movies.fixture";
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
    // A real server: the browser counts an answer made up by page.route as 0 bytes.
    // The image must be valid, or the browser stops the download early.
    const image = `<svg xmlns="http://www.w3.org/2000/svg"><!--${"x".repeat(MAX_BYTES)}--></svg>`;
    const server = createServer((_req, res) => res.setHeader("content-type", "image/svg+xml").end(image));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const huge = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    await page.route(huge, (route) => route.continue());
    await page.addInitScript((src) => {
      new Image().src = src;
      setTimeout(() => {
        throw new Error("broken on purpose");
      });
    }, huge);
    const result = await checkSite(page, baseURL!).finally(() => server.close());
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
