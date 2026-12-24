import { test, expect, type Locator, type Page } from "@playwright/test";
import { CINEMA, DAY, EVENING, MATINEE, MOVIE } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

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
  test("phone 390px: film, time and Book are three taps", async ({ page, baseURL }) => {
    await page.setViewportSize(PHONE);
    await installRoutes(page, baseURL!);
    await pickMovieOption(page);

    // By role, so a hidden button does not count and any later redesign can still pass.
    const book = page.getByRole("link", { name: "Book on Event Cinemas" });
    await expect(book).toHaveCount(1);
    await expect(book).toBeInViewport({ ratio: 1 });
    const { bottom, height } = await page.locator(".sheet .stickybook").evaluate((el) => ({
      bottom: el.getBoundingClientRect().bottom,
      height: window.innerHeight,
    }));
    expect(bottom).toBe(height);
    await expectBookOpens(page, book, EVENING.bookingUrl);
  });

  test("another time never keeps the last one's Book", async ({ page, baseURL }) => {
    await page.setViewportSize(DESKTOP);
    await installRoutes(page, baseURL!);
    await pickMovieOption(page);
    const book = page.getByRole("link", { name: "Book on Event Cinemas" });
    await expect(book).toHaveAttribute("href", EVENING.bookingUrl);
    // The second map never arrives, so only the click can have changed the link.
    await page.route("**/seatmap*", () => {});
    await page.locator(`[data-session="${MATINEE.id}"]`).click();
    await expect(page.getByRole("region", { name: "Seat map" }).getByRole("heading")).toContainText("2:00 PM");
    await expect(page.locator(".grid")).toHaveCount(0);
    await expectBookOpens(page, book, MATINEE.bookingUrl);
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

/** Every focus stop a Tab reaches, until `wanted` has the focus. */
async function tabTo(page: Page, wanted: Locator): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (await wanted.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the control");
}

for (const [name, size] of [
  ["phone 390px", PHONE],
  ["desktop 1440px", DESKTOP],
] as const) {
  test(`${name}: keyboard only, from the film to Book and back to the same time`, async ({ page, baseURL }) => {
    await page.setViewportSize(size);
    await installRoutes(page, baseURL!);
    await page.goto("/");
    const film = page.getByRole("button", { name: new RegExp(MOVIE.name) });
    await expect(film).toBeVisible();
    await tabTo(page, film);
    await page.keyboard.press("Enter");

    const time = page.locator(`[data-session="${EVENING.id}"]`);
    await expect(time).toBeVisible();
    await tabTo(page, time);
    await page.keyboard.press("Enter");

    const panel = page.getByRole("region", { name: "Seat map" });
    await expect(panel.getByRole("heading")).toBeFocused();
    await expect(panel.getByRole("status")).toHaveText(/^Best seat/);
    const book = page.getByRole("link", { name: "Book on Event Cinemas" });
    await tabTo(page, book);
    const popup = page.waitForEvent("popup");
    await page.keyboard.press("Enter");
    await expect(await popup).toHaveURL(EVENING.bookingUrl);

    const close = panel.getByRole("button", { name: "Close" });
    await close.focus();
    await page.keyboard.press("Enter");
    await expect(panel).toHaveCount(0);
    await expect(time).toBeFocused();
  });
}

for (const [name, size, bar] of [
  ["phone 390px: the bottom bar", PHONE, ".stickybook"],
  ["desktop 1440px: the header", DESKTOP, ".hero__head"],
] as const) {
  test(`Search another cinema, ${name} books the top session`, async ({ page, baseURL }) => {
    await page.setViewportSize(size);
    await installRoutes(page, baseURL!);
    await page.goto("/");
    await page.getByRole("button", { name: "Search another cinema" }).click();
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
