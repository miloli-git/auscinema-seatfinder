import { test, expect, type Page } from "@playwright/test";
import { catalogResponse, CINEMA, DAY, MOVIE, optionsResponse } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const CINEMAS = ["Alpha", "Beta", "Gamma"];
const HOURS = [9, 11, 13, 15, 17, 19, 21];
const TITLE = "Supercalifragilisticexpialidocious";

/** Three cinemas with seven sessions each, all on one day. */
async function installBusyDay(page: Page, baseURL: string): Promise<void> {
  await installRoutes(page, baseURL);
  await page.route("**/catalog*", (route) => {
    const base = catalogResponse();
    return route.fulfill({ json: { ...base, titles: [{ ...base.titles[0]!, title: TITLE }] } });
  });
  await page.route("**/options?*", (route) => {
    const base = optionsResponse(1, 74);
    const options = CINEMAS.flatMap((cinemaName, c) =>
      HOURS.map((hour, h) => ({
        ...base.options[0]!,
        cinemaId: cinemaName,
        cinemaName,
        sessionId: `${cinemaName}-${hour}`,
        startsAt: `${DAY}T${String(hour).padStart(2, "0")}:00:00.000Z`,
        bestBlockScore: 75 + c * 7 + h,
      })),
    );
    return route.fulfill({ json: { ...base, options, count: options.length } });
  });
}

const openFilm = async (page: Page): Promise<void> => {
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(TITLE) }).click();
  await expect(page.locator(".cinemarow")).toHaveCount(CINEMAS.length);
};

/** Titles whose text runs past their own box or a box that hides the overflow. */
const cutTitles = (page: Page) =>
  page.locator(".postercard__title, .movieforward__title").evaluateAll((els) =>
    els
      .filter((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const outer = (el.closest(".postercard") ?? document.documentElement).getBoundingClientRect();
        return range.getBoundingClientRect().right > Math.min(outer.right, el.getBoundingClientRect().right) + 0.5;
      })
      .map((el) => el.textContent),
  );

test("390x844: the first cinema shows without scrolling, and every session is on its cinema's row", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installBusyDay(page, baseURL!);
  await openFilm(page);
  const first = page.locator(".cinemarow").first();
  await expect(first).toBeInViewport({ ratio: 1 });
  await expect(first.getByRole("heading")).toHaveText("Gamma");
  for (const name of CINEMAS) {
    await expect(page.locator(".cinemarow", { hasText: name }).locator("[data-session]")).toHaveCount(HOURS.length);
  }
  const last = page.locator('[data-session="Alpha-19"]');
  await last.click();
  await expect(last).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Seat map" })).toBeInViewport();
  await expect(page.locator(".stickybook .lbl")).toContainText("7:00 PM Alpha");
});

test("360px: a long one-word title is not cut, on the card or the film screen", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await installBusyDay(page, baseURL!);
  await page.goto("/");
  await expect(page.locator(".postercard__title")).toBeVisible();
  expect(await cutTitles(page)).toEqual([]);
  await openFilm(page);
  expect(await cutTitles(page)).toEqual([]);
});

test("360px: the focus ring shows whole on every day and time", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await installBusyDay(page, baseURL!);
  await openFilm(page);
  const targets = await page.locator(".scrollrow button").count();
  expect(targets).toBeGreaterThan(18);
  // Tab from the control before the strip, so focus moves as it does for a keyboard user.
  await page.getByRole("button", { name: "More", exact: true }).focus();
  let checked = 0;
  for (let i = 0; i < targets + CINEMAS.length; i++) {
    await page.keyboard.press("Tab");
    const clipped = await page.evaluate(() => {
      const el = document.activeElement!;
      const box = el.closest(".scrollrow");
      if (!box) return null;
      const style = getComputedStyle(el);
      const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      const a = el.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const room = Math.min(a.left - b.left, b.right - a.right, a.top - b.top, b.bottom - a.bottom);
      return ring < 4 || room < ring - 0.5 ? `${el.textContent}: ring ${ring}, room ${room}` : "";
    });
    if (clipped === null) continue;
    expect(clipped).toBe("");
    checked++;
  }
  expect(checked).toBe(targets);
});

test("desktop: the seat map opens beside the cinemas", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installBusyDay(page, baseURL!);
  await openFilm(page);
  await page.locator("[data-session]").first().click();
  const panel = page.getByRole("region", { name: "Seat map" });
  await expect(panel).toBeInViewport();
  const [list, map] = [await page.locator(".cinemarows").boundingBox(), await panel.boundingBox()];
  expect(map!.x).toBeGreaterThan(list!.x + list!.width);
});

test("the film list names the cached cinemas and leads to a search that has Village", async ({ page, baseURL }) => {
  await installRoutes(page, baseURL!);
  await page.goto("/");
  await expect(page.getByText(`Covers Event Cinemas: ${CINEMA.name}.`)).toBeVisible();
  await expect(page.getByRole("button", { name: new RegExp(MOVIE.name) })).toBeVisible();
  await page.getByRole("button", { name: "Search any other cinema" }).click();
  await expect(page.getByRole("tab", { name: "Best seat" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("combobox", { name: "Chain" }).selectOption({ label: "Village Cinemas" });
  await expect(page.getByRole("checkbox").first()).toBeVisible();
});
