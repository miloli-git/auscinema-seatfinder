import { test, expect, type Page } from "@playwright/test";
import { MOVIE, seatmapResponse } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const help = (page: Page) => page.getByRole("dialog", { name: "How scores work" });

async function openSeatMap(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(MOVIE.name) }).click();
  await page.locator("[data-session]").first().click();
}

for (const viewport of [
  { width: 360, height: 740 },
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`the help fits one screen at ${viewport.width}px and gives focus back`, async ({ page, baseURL }) => {
    await page.setViewportSize(viewport);
    await installRoutes(page, baseURL!);
    await page.goto("/");
    const open = page.getByRole("banner").getByRole("button", { name: "How scores work" });
    const [name, button] = [await page.getByRole("heading", { level: 1 }).boundingBox(), await open.boundingBox()];
    expect(button!.y, "the button drops below the name").toBeLessThan(name!.y + name!.height);
    await open.click();
    await expect(help(page)).toBeVisible();
    const size = await help(page).evaluate((el) => ({
      over: Math.max(el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth),
      buttons: [...el.querySelectorAll("button")].map((b) => b.getBoundingClientRect().height),
    }));
    expect(size.over, "the help scrolls").toBeLessThanOrEqual(0);
    expect(Math.min(...size.buttons)).toBeGreaterThanOrEqual(43.5);

    await page.getByRole("button", { name: "What’s new" }).click();
    await expect(page.getByRole("dialog").getByRole("link", { name: /^Version \d/ })).toHaveCount(3);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(open).toBeFocused();
  });
}

test("on a phone, an approximate seat map opens the help on top and keeps its place", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installRoutes(page, baseURL!);
  await page.route("**/seatmap?*", (route) =>
    route.fulfill({ json: { ...seatmapResponse("s-evening"), geometryConfidence: "approximate" } }),
  );
  await openSeatMap(page);
  await page.getByRole("button", { name: /Seat positions approximate/ }).click();
  await help(page).getByRole("button", { name: "Close" }).click();
  await expect(help(page)).toHaveCount(0);
  await expect(page.locator(".sheet[open]")).toBeVisible();
});

test("going back closes the help", async ({ page, baseURL }) => {
  await installRoutes(page, baseURL!);
  await page.goto("/");
  await page.getByRole("button", { name: new RegExp(MOVIE.name) }).click();
  await page.getByRole("button", { name: "How scores work" }).click();
  await expect(help(page)).toBeVisible();
  await page.goBack();
  await expect(help(page)).toHaveCount(0);
});

test("a weak couples seat has no bright ring, and a good one keeps it", async ({ page, baseURL }) => {
  await installRoutes(page, baseURL!);
  await page.route("**/seatmap?*", (route) => {
    const map = seatmapResponse("s-evening");
    const scored = map.scored.map(({ seat, score }) => ({
      seat: { ...seat, paired: true },
      score: seat.row === 0 ? 20 : score,
    }));
    return route.fulfill({ json: { ...map, seats: scored.map((s) => s.seat), scored } });
  });
  await openSeatMap(page);
  const amber = /255, 170, 24/;
  await expect(page.locator('[data-paired][data-q="great"]').first()).toHaveCSS("box-shadow", amber);
  const weak = page.locator('[data-paired][data-q="weak"]').first();
  await expect(weak).toHaveCSS("box-shadow", /inset/);
  await expect(weak).not.toHaveCSS("box-shadow", amber);
});
