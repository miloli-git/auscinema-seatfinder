import { test, expect, type Locator, type Page } from "@playwright/test";
import * as together from "./fixtures/together.fixture";
import {
  availabilityResponse,
  bestResponse,
  catalogResponse,
  CINEMA,
  DAY,
  EVENING,
  MOVIE,
  optionsResponse,
  seatmapResponse,
} from "./fixtures/movies.fixture";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/** Serve every API route from fixtures and stop anything that would leave this machine. */
async function installRoutes(page: Page, baseURL: string): Promise<void> {
  await page.context().route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.host === "chain.example.test") {
      return route.fulfill({ contentType: "text/html", body: "<title>Chain booking page</title>" });
    }
    if (url.origin !== new URL(baseURL).origin) return route.abort();
    const party = Number(url.searchParams.get("party") ?? 2);
    const minScore = Number(url.searchParams.get("minScore") ?? 74);
    switch (url.pathname) {
      case "/catalog":
        return route.fulfill({ json: catalogResponse() });
      case "/options":
        return route.fulfill({ json: optionsResponse(party, minScore) });
      case "/availability":
        return route.fulfill({
          json: availabilityResponse(party, minScore, url.searchParams.get("cinemaId")),
        });
      case "/seatmap":
        return route.fulfill({ json: seatmapResponse(url.searchParams.get("sessionId") ?? "") });
      case "/cinemas":
        return route.fulfill({ json: [{ ...CINEMA, chain: "event" }] });
      case "/movies":
        return route.fulfill({ json: [MOVIE] });
      case "/best":
        return route.fulfill({ json: bestResponse() });
      default:
        return route.continue();
    }
  });
}

/** Click Book like a person would, and check it opens the chain's page in a new tab. */
async function expectBookOpens(page: Page, book: Locator, url: string): Promise<void> {
  const popup = page.waitForEvent("popup");
  await book.click();
  const tab = await popup;
  await expect(tab).toHaveURL(url);
  await tab.close();
}

async function pickMovieOption(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(MOVIE.name) }).click();
  await page.getByRole("button", { name: new RegExp(EVENING.label) }).click();
  await expect(page.getByRole("region", { name: "Seat map" })).toBeVisible();
}

test.describe("Movies to Book", () => {
  test("phone 390px: Book is on screen as soon as an option is picked", async ({ page, baseURL }) => {
    await page.setViewportSize(PHONE);
    await installRoutes(page, baseURL!);
    await pickMovieOption(page);

    // By role, so a hidden button does not count and any later redesign can still pass.
    const book = page.getByRole("link", { name: "Book on Event Cinemas" });
    await expect(book).toHaveCount(1);
    await expect(book).toBeInViewport({ ratio: 1 });
    await expectBookOpens(page, book, EVENING.bookingUrl);
  });

  test("desktop 1440px: Book stays in the seat map header", async ({ page, baseURL }) => {
    await page.setViewportSize(DESKTOP);
    await installRoutes(page, baseURL!);
    await pickMovieOption(page);

    const book = page.getByRole("link", { name: "Book on Event Cinemas" });
    await expect(book).toHaveCount(1);
    await expect(page.locator(".hero__head").getByRole("link", { name: /^Book on/ })).toBeVisible();
    await expectBookOpens(page, book, EVENING.bookingUrl);
  });
});

async function scanTogether(page: Page, baseURL: string): Promise<void> {
  await installRoutes(page, baseURL);
  await page.route("**/catalog*", (route) => route.fulfill({ json: together.catalogResponse() }));
  await page.route("**/together*", (route) => route.fulfill({ json: together.togetherResponse(74) }));
  await page.route("**/seatmap*", (route) => route.fulfill({ json: together.seatmapResponse() }));

  await page.goto("/");
  await page.getByRole("tab", { name: "Seats together" }).click();
  await page.getByRole("combobox", { name: "Movie" }).selectOption({ label: "Supergirl" });
  await page.getByRole("button", { name: "Scan" }).click();
}

const openCell = (page: Page, cinema: string, date: string): Promise<void> =>
  page.locator(`td[data-cinema="${cinema}"][data-date="${date}"] button`).click();

test("Seats together on a phone: Book is on screen once the block is confirmed", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize(PHONE);
  await scanTogether(page, baseURL!);
  await openCell(page, "A", "2099-06-27");
  await expect(page.locator(".stickybook")).toHaveCount(0);
  await page.locator("[data-session-row]").click();

  const book = page.locator(".stickybook").getByRole("link", { name: "Book on Event Cinemas" });
  await expect(book).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".stickybook .lbl")).toHaveText("Sat 27 Jun · 7:30 PM IMAX Sydney");
  await expectBookOpens(page, book, "https://chain.example.test/book/A-27-imax");
});

for (const [name, size, scope] of [
  ["phone 390px", PHONE, ".stickybook"],
  ["desktop 1440px", DESKTOP, ".drillin__confirm-head"],
] as const) {
  test(`Seats together, ${name}: another cell never keeps the last cell's Book`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize(size);
    await scanTogether(page, baseURL!);
    const book = page.locator(scope).getByRole("link", { name: /^Book on/ });
    const anyBook = page.locator('a[href^="https://chain.example.test/"]');

    await openCell(page, "A", "2099-06-27");
    await page.locator("[data-session-row]").click();
    await expect(book).toHaveAttribute("href", /A-27-imax$/);

    for (const [cinema, date, id, label] of [
      ["A", "2099-06-29", "A-29-std", "Mon 29 Jun · 2:00 PM IMAX Sydney"],
      ["B", "2099-06-28", "B-28-imax", "Sun 28 Jun · 7:00 PM Event George St"],
    ] as const) {
      await openCell(page, cinema, date);
      await expect(page.getByRole("dialog")).toContainText(date);
      await expect(anyBook).toHaveCount(0);
      await page.locator("[data-session-row]").click();
      await expect(page.locator(".stickybook .lbl")).toHaveText(label);
      await expectBookOpens(page, book, `https://chain.example.test/book/${id}`);
    }
  });
}

for (const [name, size, bar] of [
  ["phone 390px: the bottom bar", PHONE, ".stickybook"],
  ["desktop 1440px: the header", DESKTOP, ".hero__head"],
] as const) {
  test(`Best seat, ${name} books the top session`, async ({ page, baseURL }) => {
    await page.setViewportSize(size);
    await installRoutes(page, baseURL!);
    await page.goto("/");
    await page.getByRole("tab", { name: "Best seat" }).click();
    await page.getByRole("textbox", { name: "Date" }).fill(DAY);
    await page.getByRole("checkbox", { name: CINEMA.name }).check();
    await page.getByRole("combobox", { name: "Movie" }).selectOption({ label: MOVIE.name });
    await page.getByRole("button", { name: "Find best seats" }).click();

    const book = page.getByRole("link", { name: /^Book/ });
    await expect(book).toHaveCount(1);
    await expect(page.locator(bar).getByRole("link", { name: /^Book/ })).toBeVisible();
    await expectBookOpens(page, book, EVENING.bookingUrl);
  });
}
