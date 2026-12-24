import { test, expect, type Page } from "@playwright/test";
import { catalogResponse, optionsResponse } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const isoDay = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const BIG = { id: "96", name: "IMAX Sydney" };
const CITY = { id: "15", name: "George Street" };
/** The big screen has sessions for four weeks, and its first good seat is on day 6. The city is good from day 2. */
const LAST = 28;
const FIRST_GOOD = 6;
const FILM = "?film=the-fixture";
const AT_BIG = `${FILM}&cinema=event:96`;

interface Setup {
  bigNeverGood?: boolean;
  /** The chain that holds both cinemas is down, and Hoyts works. */
  eventDown?: boolean;
}

/** Returns every request for the film's sessions and days. */
async function install(page: Page, baseURL: string, { bigNeverGood = false, eventDown = false }: Setup = {}): Promise<string[]> {
  const asked: string[] = [];
  await installRoutes(page, baseURL);
  await page.route("**/catalog*", (route) => {
    const base = catalogResponse();
    const hoyts = { ...base.titles[0]!, chain: "hoyts", movieKey: "hoyts:1" };
    return route.fulfill({
      json: {
        ...base,
        cinemas: [BIG, CITY].map((c) => ({ ...c, chain: "event" })),
        titles: [...base.titles, ...(eventDown ? [hoyts] : [])],
      },
    });
  });
  await page.route("**/availability?*", async (route) => {
    asked.push(route.request().url());
    await route.fallback();
  });
  await page.route("**/options?*", (route) => {
    const url = new URL(route.request().url());
    asked.push(url.href);
    const base = optionsResponse(Number(url.searchParams.get("party")), Number(url.searchParams.get("minScore")));
    const session = (chain: string, cinema: { id: string; name: string }, day: number, hour: number, good: boolean) => ({
      ...base.options[0]!,
      chain,
      cinemaId: cinema.id,
      cinemaName: cinema.name,
      sessionId: `${cinema.id}-${day}-${hour}`,
      date: isoDay(day),
      startsAt: `${isoDay(day)}T${hour}:30:00.000Z`,
      bookingUrl: `https://chain.example.test/book/${cinema.id}-${day}-${hour}`,
      ...(!good && { bestBlockScore: null, bestBlockSize: null, fitTier: "split", togetherCount: 1 }),
    });
    if (url.searchParams.get("movieKey")!.startsWith("hoyts")) {
      return route.fulfill({ json: { ...base, options: [session("hoyts", { id: "B", name: "Broadway" }, 3, 18, true)] } });
    }
    if (eventDown) return route.fulfill({ status: 500, json: { error: "down" } });
    const options = [
      ...[2, 3, 4].flatMap((day) => [12, 18].map((hour) => session("event", CITY, day, hour, true))),
      ...Array.from({ length: LAST - 1 }, (_, i) => i + 2).flatMap((day) =>
        [14, 20].map((hour) => session("event", BIG, day, hour, !bigNeverGood && day >= FIRST_GOOD)),
      ),
    ];
    return route.fulfill({ json: { ...base, options } });
  });
  return asked;
}

const query = (page: Page): string => new URL(page.url()).search;
const picker = (page: Page) => page.getByRole("combobox", { name: "Cinema" });
const names = (page: Page) => page.locator(".cinemarow__name");
const pressedDay = (page: Page) => page.locator('.datestrip [aria-pressed="true"]');
const dayNumber = (offset: number): RegExp => new RegExp(`(^|\\D)${Number(isoDay(offset).slice(8))}(\\D|$)`);

for (const [name, viewport] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  test(`${name}: from the film to Book at one cinema, whose good day is not the first good day`, async ({
    page,
    browser,
    baseURL,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize(viewport);
    const asked = await install(page, baseURL!);
    await page.goto("/");
    await page.getByRole("button", { name: /The Fixture/ }).click();
    await expect(pressedDay(page)).toContainText(dayNumber(2));
    await expect(names(page)).toHaveCount(2);
    const before = asked.length;

    await picker(page).selectOption({ label: BIG.name });
    await expect(pressedDay(page)).toContainText(dayNumber(FIRST_GOOD));
    await expect(page.locator(".filmsummary")).toContainText(/^At IMAX Sydney, earliest 1 good seat: /);
    await expect(names(page)).toHaveText([BIG.name]);
    await expect(names(page)).toBeInViewport();
    await expect(page.locator('.datestrip [data-state="good-block"]')).toHaveCount(LAST - FIRST_GOOD + 1);

    await page.locator(`[data-session="96-${FIRST_GOOD}-20"]`).click();
    await expect(page.getByRole("region", { name: "Seat map" })).toContainText(BIG.name);
    const book = page.getByRole("link", { name: /^Book on/ });
    await expect(book).toHaveAttribute("href", `https://chain.example.test/book/96-${FIRST_GOOD}-20`);
    await expect(book).toBeInViewport({ ratio: 1 });
    await page.waitForTimeout(500);
    expect(asked).toHaveLength(before);

    const within = name === "phone" ? page.getByRole("dialog") : page.locator(".filmsummary");
    await within.getByRole("button", { name: "Copy link" }).click();
    await expect(within.getByRole("button", { name: "Copied" })).toBeVisible();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    const clean = await browser.newContext({ viewport });
    const other = await clean.newPage();
    await install(other, baseURL!);
    await other.goto(link);
    await expect(other.getByRole("region", { name: "Seat map" })).toContainText(BIG.name);
    await other.getByRole("button", { name: "Close" }).click();
    await expect(picker(other)).toHaveValue("event:96");
    await expect(names(other)).toHaveText([BIG.name]);
    await expect(other.locator(".linknotice")).toHaveCount(0);
    await clean.close();
  });
}

test("the last day on sale can be reached and booked", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!);
  await page.goto(`/${AT_BIG}`);
  const last = page.locator(".datestrip__cell").last();
  await expect(last).toContainText(dayNumber(LAST));
  await last.click();
  await expect(last).toBeInViewport({ ratio: 1 });
  await page.locator(`[data-session="96-${LAST}-14"]`).click();
  await expect(page.getByRole("link", { name: /^Book on/ })).toHaveAttribute("href", new RegExp(`/96-${LAST}-14$`));
});

test("a cinema with no good seats says so, and shows no other cinema", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!, { bigNeverGood: true });
  await page.goto(`/${AT_BIG}`);
  await expect(page.locator(".filmsummary")).toContainText("At IMAX Sydney, no good 1-seat block found");
  await expect(page.getByText("No session at IMAX Sydney has a seat scoring 74 or more.")).toBeVisible();
  await expect(names(page)).toHaveText([BIG.name]);
  await expect(page.locator('.datestrip [data-state="good-block"]')).toHaveCount(0);
});

test("a chosen day stays only when the new cinema has good seats on it, and comes back with the old one", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto(`/${FILM}&day=${isoDay(3)}`);
  await expect(names(page)).toHaveCount(2);
  await picker(page).selectOption({ label: CITY.name });
  await expect(pressedDay(page)).toContainText(dayNumber(3));
  await expect(page.locator(".datestrip__cell").last()).toContainText(dayNumber(4));
  await picker(page).selectOption({ label: BIG.name });
  await expect(pressedDay(page)).toContainText(dayNumber(FIRST_GOOD));
  await expect.poll(() => query(page)).toBe(AT_BIG);
  await picker(page).selectOption({ label: "All cinemas" });
  await expect(pressedDay(page)).toContainText(dayNumber(3));
  await expect.poll(() => query(page)).toBe(`${FILM}&day=${isoDay(3)}`);
});

test("Plan group keeps to the chosen cinema", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto(`/${AT_BIG}`);
  await page.getByRole("button", { name: "Plan group" }).click();
  await page.getByRole("button", { name: /^Increase/ }).click();
  await expect(page.locator(".filmsummary")).toContainText("At IMAX Sydney, earliest good seats for your group:");
  await expect(names(page)).toHaveText([BIG.name]);
  await expect(pressedDay(page)).toContainText("for 3");
});

for (const [name, address, notice] of [
  ["a cinema that is not listed", `${FILM}&cinema=event:999`, "We have no sessions for this film at the cinema asked for"],
  ["a cinema of a chain without this film", `${FILM}&cinema=village:1`, "We have no sessions for this film at the cinema asked for"],
  ["a cinema that cannot be read", `${FILM}&cinema=imax`, "The cinema in this link could not be read"],
  ["a session at another cinema", `${AT_BIG}&session=event:15-2-12`, "That session is at another cinema"],
] as const) {
  test(`${name} opens all cinemas and says so`, async ({ page, baseURL }) => {
    await page.setViewportSize(DESKTOP);
    await install(page, baseURL!);
    await page.goto(`/${address}`);
    await expect(page.locator(".linknotice")).toContainText(`${notice}`);
    await expect(page.locator(".linknotice")).toContainText("all cinemas are shown.");
    await expect(picker(page)).toHaveValue("");
    await expect(names(page)).toHaveCount(2);
    await expect.poll(() => query(page)).not.toContain("cinema=");
    await picker(page).selectOption({ label: BIG.name });
    await expect(page.locator(".linknotice")).toHaveCount(0);
  });
}

test("when the chosen cinema's chain is down, it stays chosen and no other cinema stands in", async ({ page, baseURL }) => {
  await install(page, baseURL!, { eventDown: true });
  await page.goto(`/${AT_BIG}`);
  await expect(page.getByRole("alert")).toContainText("Couldn't load Event Cinemas. This says nothing about whether there are seats.");
  await expect(picker(page)).toHaveValue("event:96");
  await expect(picker(page).locator("option:checked")).toHaveText(BIG.name);
  await expect(names(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(query(page)).toBe(AT_BIG);
  await picker(page).selectOption({ label: "Broadway" });
  await expect(names(page)).toHaveText(["Broadway"]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

for (const width of [360, 390]) {
  test(`${width}px: the picker fits, and the first cinema is still on a phone's first screen`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 844 });
    await install(page, baseURL!);
    for (const address of [FILM, AT_BIG]) {
      await page.goto(`/${address}`);
      await expect(page.locator(".cinemarow").first()).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      const box = (await picker(page).boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThan(120);
      const more = (await page.getByRole("button", { name: "More", exact: true }).boundingBox())!;
      expect(more.x + more.width).toBeLessThanOrEqual(width - 16);
      expect(more.y).toBe(box.y);
    }
  });
}
