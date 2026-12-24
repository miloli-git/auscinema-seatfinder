import { test, expect, type Page } from "@playwright/test";
import { catalogResponse, CINEMA, DAY, MOVIE, optionsResponse, seatmapResponse } from "./fixtures/movies.fixture";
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

for (const how of ["Close", "Escape"] as const) {
  test(`390x844: the seat map covers the screen, and ${how} goes back to the same row`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installBusyDay(page, baseURL!);
    await openFilm(page);
    const time = page.locator('[data-session="Alpha-19"]');
    await time.scrollIntoViewIfNeeded();
    const before = { scroll: await page.evaluate(() => window.scrollY), box: await time.boundingBox() };
    expect(before.scroll).toBeGreaterThan(0);
    await time.click();

    const sheet = page.getByRole("dialog");
    expect(await sheet.boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 });
    expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement!.closest(".cinemarow"))).toBeNull();
    }

    if (how === "Escape") await page.keyboard.press("Escape");
    else await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toHaveCount(0);
    await expect(time).toBeFocused();
    expect({ scroll: await page.evaluate(() => window.scrollY), box: await time.boundingBox() }).toEqual(before);
  });
}

test("360px: a whole wide room fits, and a wider one scrolls inside the map, centred on the pick", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await installBusyDay(page, baseURL!);
  let seatsPerRow = 32;
  await page.route("**/seatmap*", (route) => route.fulfill({ json: seatmapResponse("s", seatsPerRow) }));
  await openFilm(page);
  const open = async () => {
    await page.locator("[data-session]").first().click();
    await expect(page.locator("[data-best]")).toHaveCount(1);
    return page.locator(".mapscroll").evaluate((box) => {
      const best = box.querySelector("[data-best]")!.getBoundingClientRect();
      const view = box.getBoundingClientRect();
      return {
        hidden: box.scrollWidth - box.clientWidth,
        seat: best.width,
        offCentre: Math.abs(best.left + best.width / 2 - (view.left + view.width / 2)),
        page: document.documentElement.scrollWidth,
      };
    });
  };
  const fits = await open();
  expect(fits.hidden).toBe(0);
  expect(fits.seat).toBeGreaterThanOrEqual(7);
  await page.keyboard.press("Escape");

  seatsPerRow = 60;
  const wide = await open();
  expect(wide.hidden).toBeGreaterThan(100);
  expect(wide.seat).toBeCloseTo(7, 1);
  expect(wide.offCentre).toBeLessThan(8);
  expect(wide.page).toBe(360);
});

test("one best seat is outlined for one person, and one block for a group", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installRoutes(page, baseURL!);
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(MOVIE.name) }).click();
  await page.locator("[data-session]").first().click();
  const picked = () =>
    page.locator("[data-best], .seat--hi").evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.seatId));
  await expect.poll(picked).toEqual(["E5"]);
  await page.getByRole("button", { name: "Plan group" }).click();
  await expect.poll(picked).toEqual(["E5", "E6"]);
  await page.getByRole("button", { name: /^Increase/ }).click();
  await page.getByRole("button", { name: /^Increase/ }).click();
  await expect.poll(picked).toEqual(["E4", "E5", "E6", "E7"]);
});

test("raising the minimum score asks the cache again and updates the list", async ({ page, baseURL }) => {
  await installRoutes(page, baseURL!);
  const asked: string[] = [];
  await page.route("**/options?*", (route) => {
    const minScore = Number(new URL(route.request().url()).searchParams.get("minScore"));
    asked.push(String(minScore));
    const base = optionsResponse(1, minScore);
    const options = base.options.map((o) =>
      o.bestBlockScore >= minScore ? o : { ...o, bestBlockScore: null, bestBlockSize: null, fitTier: "split", togetherCount: 0 },
    );
    return route.fulfill({ json: { ...base, options } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(MOVIE.name) }).click();
  await expect(page.getByRole("button", { name: "2:00 PM, score 81" })).toBeVisible();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("slider", { name: "Min score" }).fill("90");
  await expect(page.getByRole("button", { name: "2:00 PM, No good seat" })).toBeVisible();
  expect([...new Set(asked)]).toEqual(["74", "90"]);
});

test("desktop: choosing and changing a time never moves the page or the list", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await installBusyDay(page, baseURL!);
  await openFilm(page);
  const last = page.locator('[data-session="Alpha-21"]');
  await last.scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 2000);
  await page.waitForTimeout(300);
  const where = () =>
    page.evaluate(() => ({
      scroll: window.scrollY,
      height: document.documentElement.scrollHeight,
      times: [...document.querySelectorAll("[data-session]")].map((el) => {
        const { x, y, width } = el.getBoundingClientRect();
        return [x, y, width];
      }),
    }));
  const before = await where();
  expect(before.scroll).toBeGreaterThan(0);
  for (const id of ["Alpha-21", "Alpha-9", "Beta-13"]) {
    await page.locator(`[data-session="${id}"]`).click();
    expect(await where()).toEqual(before);
    await expect(page.locator("[data-best]")).toHaveCount(1);
    expect(await where()).toEqual(before);
  }
  await expect(page.getByRole("link", { name: /^Book on/ })).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("region", { name: "Seat map" })).toHaveCount(0);
  expect(await where()).toEqual(before);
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
  await expect(page.getByRole("group", { name: "Cinema" }).getByRole("button", { name: `${CINEMA.name} Event Cinemas` })).toBeVisible();
  await expect(page.getByRole("button", { name: `${MOVIE.name} Event Cinemas`, exact: true })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);
  await page.getByRole("button", { name: "Search another cinema" }).click();
  await expect(page.getByRole("heading", { name: "Search another cinema" })).toBeFocused();
  await page.getByRole("combobox", { name: "Chain" }).selectOption({ label: "Village Cinemas" });
  await expect(page.getByRole("checkbox").first()).toBeVisible();
  await page.getByRole("button", { name: "Films" }).click();
  await expect(page.getByRole("button", { name: new RegExp(MOVIE.name) })).toBeVisible();
});

for (const [width, height] of [
  [844, 390],
  [1000, 700],
  [1440, 600],
] as const) {
  test(`${width}x${height}: a room taller than its box opens with the pick and its name in view`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height });
    await installBusyDay(page, baseURL!);
    await page.route("**/seatmap*", (route) => {
      const map = seatmapResponse("s", 10);
      const front = Array.from({ length: 14 }, (_, i) => ({
        ...map.seats[0]!,
        id: `front${i}`,
        rowLabel: "-",
        row: i - 14,
        status: "sold",
      }));
      return route.fulfill({ json: { ...map, seats: [...front, ...map.seats] } });
    });
    await openFilm(page);
    await page.locator("[data-session]").first().click();
    const best = page.locator("[data-best]");
    await expect(best).toHaveCount(1);
    expect(await page.locator(".optionseatmap__body").evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(50);
    // Choosing a time never moves the page, so on wide screens the panel may start partly below the window.
    if (width >= 980) await page.mouse.wheel(0, 2000);
    await expect(best).toBeInViewport({ ratio: 1 });
    await expect(page.locator(".optionseatmap__pick")).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("link", { name: /^Book on/ })).toBeInViewport({ ratio: 1 });
  });
}

test("with the film list down, the live search still leads to Book", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installRoutes(page, baseURL!);
  await page.route("**/catalog*", (route) => route.fulfill({ status: 503, json: { error: "database not configured" } }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Couldn’t load the movie list.");
  await page.getByRole("button", { name: "Search another cinema" }).click();
  await page.getByRole("textbox", { name: "Date" }).fill(DAY);
  await page.getByRole("checkbox", { name: CINEMA.name }).check();
  await page.getByRole("combobox", { name: "Movie" }).selectOption({ label: MOVIE.name });
  await page.getByRole("button", { name: "Find best seats" }).click();
  await expect(page.getByRole("link", { name: /^Book/ })).toBeVisible();
});
