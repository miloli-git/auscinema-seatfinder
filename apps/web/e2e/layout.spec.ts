import { test, expect, type Locator, type Page } from "@playwright/test";
import { availabilityResponse, catalogResponse, CINEMA, DAY, MOVIE, optionsResponse } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const TAP = 44;
const DAYS = 14;

const dayAfter = (offset: number): string =>
  new Date(Date.parse(DAY) + offset * 86_400_000).toISOString().slice(0, 10);

/** Two weeks of sessions, so the day strips are wider than any phone. */
async function installTwoWeeks(page: Page, baseURL: string): Promise<void> {
  await installRoutes(page, baseURL);
  await page.route("**/options?*", (route) => {
    const base = optionsResponse(2, 74);
    const options = Array.from({ length: DAYS }, (_, i) => ({
      ...base.options[0]!,
      sessionId: `s-${i}`,
      date: dayAfter(i),
      startsAt: `${dayAfter(i)}T19:30:00.000Z`,
    }));
    return route.fulfill({ json: { ...base, options, count: DAYS } });
  });
  await page.route("**/availability?*", (route) => {
    const base = availabilityResponse(2, 74, CINEMA.id);
    const states = ["good-block", "sold-held-now", "stale", "no-qualifying-block", "not-cached"];
    const dates = Array.from({ length: DAYS }, (_, i) => ({
      ...base.dates[0]!,
      date: dayAfter(i),
      state: states[i % states.length],
    }));
    return route.fulfill({ json: { ...base, dates } });
  });
}

async function expectFits(page: Page): Promise<void> {
  const { content, view } = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    view: document.documentElement.clientWidth,
  }));
  expect(content, "the page scrolls sideways").toBeLessThanOrEqual(view);
  await expect(page.locator("body")).not.toContainText("API ·");
}

/** Every visible control is tall enough to tap, and its label fits inside it. */
async function expectTappable(page: Page): Promise<void> {
  const small = await page
    .locator('button, select, a.btn, input:not([type="checkbox"]), .checklist__item, .field--check')
    .evaluateAll((els, tap) =>
      els
        .filter((el) => el.checkVisibility())
        .filter((el) => el.getBoundingClientRect().height < tap - 0.5 || el.scrollWidth > el.clientWidth + 1)
        .map((el) => `${el.className || el.tagName}: ${el.textContent}`), TAP);
  expect(small).toEqual([]);
}

async function expectOneScrollingLine(strip: Locator): Promise<void> {
  const box = await strip.evaluate((el) => ({
    tops: new Set([...el.children].map((c) => Math.round(c.getBoundingClientRect().top))).size,
    scrolls: el.scrollWidth > el.clientWidth,
  }));
  expect(box).toEqual({ tops: 1, scrolls: true });
}

for (const width of [360, 390]) {
  test.describe(`phone ${width}px`, () => {
    test.use({ viewport: { width, height: 740 } });

    test("films, film screen and seat map fit, with targets of 44px", async ({ page, baseURL }) => {
      await installTwoWeeks(page, baseURL!);
      await page.goto("/");
      await expect(page.getByRole("button", { name: new RegExp(MOVIE.name) })).toBeVisible();
      await expectFits(page);
      await expectTappable(page);

      await page.getByRole("button", { name: new RegExp(MOVIE.name) }).click();
      await expectOneScrollingLine(page.getByRole("group", { name: "Day" }));
      await expectFits(page);
      await expectTappable(page);

      await page.locator("[data-session]").first().click();
      const seat = page.locator('.seat[data-class="standard"]').first();
      await expect(seat).toHaveCSS("width", "22px");
      await expect(seat).toHaveCSS("height", "22px");
      await expectFits(page);
      await expectTappable(page);
      await page.getByRole("button", { name: "Close" }).click();

      await page.getByRole("button", { name: "Plan group" }).click();
      await page.getByRole("button", { name: "More", exact: true }).click();
      await expect(page.getByRole("slider", { name: "Min score" })).toBeVisible();
      await expectOneScrollingLine(page.getByRole("group", { name: "Day" }));
      await expectFits(page);
      await expectTappable(page);
    });

    test("Search another cinema fits, with targets of 44px", async ({ page, baseURL }) => {
      await installRoutes(page, baseURL!);
      await page.goto("/");
      await page.getByRole("button", { name: "Search another cinema" }).click();
      await page.getByRole("textbox", { name: "Date" }).fill(DAY);
      await page.getByRole("checkbox", { name: CINEMA.name }).check();
      await expectFits(page);
      await expectTappable(page);

      await page.getByRole("combobox", { name: "Movie" }).selectOption({ label: MOVIE.name });
      await page.getByRole("button", { name: "Find best seats" }).click();
      await expect(page.locator(".stickybook")).toBeVisible();
      await expectFits(page);
      await expectTappable(page);
    });
  });
}

test("both fonts come from the site, and the text barely moves when they arrive", async ({ page, baseURL }) => {
  await installRoutes(page, baseURL!);
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/*.woff2", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/", { waitUntil: "commit" });
  const film = page.getByRole("button", { name: new RegExp(MOVIE.name) });
  await expect(film).toBeVisible();
  const before = await film.boundingBox();

  release();
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() =>
    [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replaceAll('"', "")),
  );
  expect(loaded).toEqual(expect.arrayContaining(["Jost", "Hanken Grotesk"]));
  const after = await film.boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);
});

for (const width of [390, 768, 1280]) {
  test(`film cards in a row share a top and a bottom at ${width}px`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 900 });
    await installRoutes(page, baseURL!);
    const names = ["Up", "A Film With a Title Long Enough to Take Several Lines on Any Card", "No Poster", "Heat"];
    await page.route("**/catalog", (route) =>
      route.fulfill({
        json: {
          ...catalogResponse(),
          titles: names.map((title, i) => ({
            movieKey: `event:row-${i}`,
            chain: "event",
            title,
            sessionCount: 9 - i,
            posterUrl: title === "No Poster" ? null : "/favicon.svg",
          })),
        },
      }),
    );
    await page.goto("/");
    await expect(page.locator(".postercard")).toHaveCount(names.length);
    const uneven = await page.locator(".postercard").evaluateAll((cards) => {
      const rows = new Map<number, Set<number>>();
      for (const card of cards) {
        const { top } = card.closest("li")!.getBoundingClientRect();
        const caption = card.querySelector(".postercard__caption")!.getBoundingClientRect();
        if (Math.abs(card.getBoundingClientRect().top - top) > 0.5) return "a card is off its row";
        rows.set(Math.round(top), (rows.get(Math.round(top)) ?? new Set()).add(Math.round(caption.bottom)));
      }
      return [...rows.values()].filter((bottoms) => bottoms.size > 1).length;
    });
    expect(uneven).toBe(0);
  });
}
