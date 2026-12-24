import { test, expect, type Page } from "@playwright/test";
import { catalogResponse, CINEMA, DAY, MATINEE, MOVIE } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/** As long as the live list of cinemas, which sits above the cards. */
const CINEMA_NAMES = ["Bondi Junction", "Burwood", "George Street", "IMAX Sydney", "Macquarie", "Parramatta", "Broadway"];

const rare = (n: number) => ({
  chain: "event",
  movieKey: `event:${MOVIE.id}`,
  cinemaId: CINEMA.id,
  cinemaName: CINEMA.name,
  sessionId: n === 0 ? MATINEE.id : `s-other-${n}`,
  date: DAY,
  startsAt: MATINEE.startTime,
  format: "",
  pairScore: 81,
  withPair: 3,
  outOf: 29,
});

async function install(page: Page, baseURL: string, count: number): Promise<string[]> {
  await installRoutes(page, baseURL);
  const base = catalogResponse();
  await page.route("**/catalog*", (route) =>
    route.fulfill({
      json: {
        ...base,
        cinemas: CINEMA_NAMES.map((name, i) => ({ id: String(i), chain: "event", name })),
        titles: ["", " Two", " Three"].map((more, i) => ({
          ...base.titles[0]!,
          movieKey: i === 0 ? `event:${MOVIE.id}` : `event:x${i}`,
          title: `${MOVIE.name}${more}`,
          posterUrl: "/favicon.svg",
        })),
        rare: Array.from({ length: count }, (_, n) => rare(n)),
      },
    }),
  );
  const maps: string[] = [];
  page.on("request", (r) => {
    const url = new URL(r.url());
    if (url.pathname === "/seatmap") maps.push(url.searchParams.get("sessionId")!);
  });
  return maps;
}

for (const [name, viewport] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  test(`${name}: a rare card opens that session's seat map with the pair marked, and back returns to the list`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize(viewport);
    const maps = await install(page, baseURL!, 5);
    await page.goto("/");
    const card = page.getByRole("button", { name: /Good pair left in 3 of 29/ }).first();
    await expect(card).toBeVisible();
    expect(maps).toEqual([]);

    await card.click();
    await expect(page.getByRole("region", { name: "Seat map" })).toBeVisible();
    await expect(page.locator(".seat--hi")).toHaveCount(2);
    expect(maps).toEqual([MATINEE.id]);
    await expect
      .poll(() => new URL(page.url()).search)
      .toBe(`?film=the-fixture&cinema=event:${CINEMA.id}&day=${DAY}&party=2&session=event:${MATINEE.id}`);

    await page.goBack();
    await expect(page.getByRole("region", { name: "Seat map" })).toHaveCount(0);
    // On a phone the seats cover the page, so the list is one step back. Beside the film they are a step of their own.
    if (name === "desktop") await page.goBack();
    await expect(card).toBeVisible();
    // The card chose a cinema and a party of two. The reader did not.
    expect(new URL(page.url()).search).toBe("");
    await expect(page.getByRole("group", { name: "Party headcount" })).toContainText("1");
  });
}

for (const width of [360, 390]) {
  test(`${width}px: the cards scroll sideways in one line, and the page does not`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 740 });
    await install(page, baseURL!, 5);
    await page.goto("/");
    const row = page.locator(".rareseats__row");
    await expect(row).toBeVisible();
    const box = await row.evaluate((el) => ({
      tops: new Set([...el.children].map((c) => Math.round(c.getBoundingClientRect().top))).size,
      scrolls: el.scrollWidth > el.clientWidth,
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      headLines: el.previousElementSibling!.getBoundingClientRect().height,
    }));
    expect(box).toMatchObject({ tops: 1, scrolls: true, page: 0 });
    expect(box.headLines).toBeLessThan(30);
  });
}

test("the first posters are still on a phone's first screen", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!, 5);
  await page.goto("/");
  const poster = page.locator(".postercard__art").first();
  await expect(poster).toBeVisible();
  const { top, height } = await poster.evaluate((el) => el.getBoundingClientRect().toJSON());
  expect(PHONE.height - top).toBeGreaterThan(height / 2);
});

test("no row and no heading when nothing is rare", async ({ page, baseURL }) => {
  await install(page, baseURL!, 0);
  await page.goto("/");
  await expect(page.locator(".postercard").first()).toBeVisible();
  await expect(page.getByText("Rare seats")).toHaveCount(0);
});
