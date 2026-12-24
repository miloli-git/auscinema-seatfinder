import { test, expect, type Locator, type Page } from "@playwright/test";
import { catalogResponse, MOVIE, optionsResponse } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const PHONE = { width: 390, height: 844 };
const isoDay = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const BIG = { id: "96", name: "IMAX Sydney" };
const CITY = { id: "15", name: "George Street" };
const OTHERS = ["Auburn", "Broadway", "Entertainment Quarter", "Parramatta"];
const FULL = "Sold Out Film";
/** The big screen has good seats for two from day 6, and for more than two never. */
const FIRST_GOOD = 6;
const GOOD_ID = `96-${FIRST_GOOD}-14`;

interface Setup {
  /** Cinema requests that fail before one works. */
  failures?: number;
}

/** Returns every request for sessions, as its query. */
async function install(page: Page, baseURL: string, { failures = 0 }: Setup = {}): Promise<URLSearchParams[]> {
  const asked: URLSearchParams[] = [];
  let failuresLeft = failures;
  await installRoutes(page, baseURL);
  await page.route("**/catalog*", (route) => {
    const base = catalogResponse();
    const full = { ...base.titles[0]!, movieKey: "event:full", title: FULL };
    const cinemas = [CITY, ...OTHERS.map((name) => ({ id: name, name })), BIG];
    return route.fulfill({
      json: { ...base, cinemas: cinemas.map((c) => ({ ...c, chain: "event" })), titles: [...base.titles, full] },
    });
  });
  await page.route("**/options?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    asked.push(params);
    const party = Number(params.get("party"));
    const base = optionsResponse(party, Number(params.get("minScore")));
    const session = (movieKey: string, cinema: { id: string; name: string }, day: number, hour: number, good: boolean) => ({
      ...base.options[0]!,
      movieKey,
      cinemaId: cinema.id,
      cinemaName: cinema.name,
      sessionId: `${movieKey === "event:full" ? "full-" : ""}${cinema.id}-${day}-${hour}`,
      date: isoDay(day),
      startsAt: `${isoDay(day)}T${hour}:30:00.000Z`,
      format: cinema === BIG ? "IMAX" : "",
      isLargeFormat: cinema === BIG,
      bestBlockScore: 84,
      bookingUrl: `https://chain.example.test/book/${cinema.id}-${day}-${hour}`,
      ...(!good && { bestBlockScore: null, bestBlockSize: null, fitTier: "split", togetherCount: 1 }),
    });
    const days = Array.from({ length: 20 }, (_, i) => i + 2);
    const all = [
      ...days.map((day) => session(`event:${MOVIE.id}`, BIG, day, 14, party <= 2 && day >= FIRST_GOOD)),
      ...days.map((day) => session(`event:${MOVIE.id}`, CITY, day, 18, true)),
      ...[2, 3].map((day) => session("event:full", BIG, day, 20, false)),
    ];
    const cinemaId = params.get("cinemaId");
    if (cinemaId && failuresLeft-- > 0) return route.fulfill({ status: 500, json: { error: "down" } });
    const key = params.get("movieKey");
    return route.fulfill({
      json: { ...base, options: all.filter((o) => (cinemaId ? o.cinemaId === cinemaId : o.movieKey === key)) },
    });
  });
  return asked;
}

const query = (page: Page): string => new URL(page.url()).search;
const cinema = (page: Page, name: string | RegExp) =>
  page.getByRole("group", { name: "Cinema" }).getByRole("button", { name });
const party = (page: Page) => page.getByRole("group", { name: "Party headcount" });
const more = (page: Page) => page.getByRole("button", { name: "Increase Party headcount" });
const good = (page: Page) => page.getByRole("list", { name: "Next sessions with good seats" }).getByRole("button");
const seats = (page: Page) => page.getByRole("region", { name: "Seat map" });

/** Moves with Tab alone, as a keyboard user has to, and presses Enter. */
async function pressByKeyboard(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  for (let i = 0; i < 60; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never reached the control");
}

for (const how of ["touch", "keyboard"] as const) {
  test.describe(how, () => {
    test.use({ viewport: PHONE, hasTouch: how === "touch" });

    test("from the first page to Book at IMAX Sydney for two, and back to the same place", async ({ page, baseURL }) => {
      const asked = await install(page, baseURL!);
      const press = (target: Locator) => (how === "touch" ? target.tap() : pressByKeyboard(page, target));
      await page.goto("/");
      await expect(cinema(page, /IMAX Sydney/)).toBeInViewport({ ratio: 1 });
      await press(cinema(page, /IMAX Sydney/));
      if (how === "keyboard") await page.getByRole("textbox", { name: "Search a film" }).focus();
      await press(more(page));
      await expect(page.getByRole("heading", { name: "On at IMAX Sydney" })).toBeVisible();
      await expect(page.getByText(/^Good seats for 2 together score 74 or more\./)).toBeVisible();
      await expect(good(page)).toHaveCount(5);
      await expect(good(page).first()).toBeInViewport({ ratio: 1 });
      await expect(good(page).first()).toHaveAccessibleName(/, 2:30 PM, IMAX, score 84$/);
      await expect.poll(() => query(page)).toBe("?cinema=event:96&party=2");

      await press(good(page).first());
      await expect(page.getByRole("dialog")).toContainText(BIG.name);
      await expect(page.locator(".seat--hi")).toHaveCount(2);
      await expect(page.getByRole("link", { name: /^Book on/ })).toHaveAttribute("href", new RegExp(`/${GOOD_ID}$`));
      expect(query(page)).toContain("cinema=event:96");
      expect(query(page)).toContain("party=2");

      const before = asked.length;
      await press(page.getByRole("button", { name: "Close" }));
      await expect(seats(page)).toHaveCount(0);
      await expect(good(page)).toHaveCount(5);
      await expect(cinema(page, /IMAX Sydney/)).toHaveAttribute("aria-pressed", "true");
      await expect(party(page)).toContainText("2");
      expect(query(page)).toBe("?cinema=event:96&party=2");
      if (how === "keyboard") await expect(good(page).first()).toBeFocused();
      await page.waitForTimeout(500);
      expect(asked).toHaveLength(before);
    });
  });
}

test("choosing a cinema is one request, and steps of the party are one more", async ({ page, baseURL }) => {
  const asked = await install(page, baseURL!);
  await page.goto("/");
  await cinema(page, /IMAX Sydney/).click();
  await expect(good(page)).toHaveCount(5);
  expect(asked.map(String)).toEqual(["chain=event&cinemaId=96&party=1&minScore=74"]);
  for (let i = 0; i < 3; i++) await more(page).click();
  await expect(page.getByText("No good seats left")).toHaveCount(2);
  expect(asked.map(String).slice(1)).toEqual(["chain=event&cinemaId=96&party=4&minScore=74"]);
});

test("a film with no good seats says so, and its sessions still open at that cinema", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!);
  await page.goto("/?cinema=event:96&party=2");
  await expect(page.getByRole("heading", { level: 3 })).toHaveText([MOVIE.name, FULL]);
  await expect(page.getByText("No good seats left")).toHaveCount(1);
  await page.getByRole("button", { name: `See all 2 sessions to`, exact: false }).click();
  await expect(page.getByRole("heading", { name: FULL })).toBeVisible();
  await expect(page.locator(".movieforward__at")).toContainText(`At ${BIG.name}`);
  await expect(party(page)).toContainText("2");
  await page.locator('[data-session="full-96-2-20"]').click();
  await expect(seats(page)).toContainText(BIG.name);
});

for (const [name, viewport] of [
  ["phone", PHONE],
  ["desktop", { width: 1440, height: 900 }],
] as const) {
  test(`${name}: the cinema and the party changed on the film are changed on the list`, async ({ page, baseURL }) => {
    await page.setViewportSize(viewport);
    await install(page, baseURL!);
    await page.goto("/");
    await cinema(page, /IMAX Sydney/).click();
    // The list has not written this step to the address yet.
    await more(page).click();
    await page.getByRole("button", { name: new RegExp(`^See all 20 .*${MOVIE.name}$`) }).click();
    await expect(page.locator(".cinemarow__name")).toHaveText([BIG.name]);
    await expect(party(page)).toContainText("2");
    await page.getByRole("button", { name: "Films" }).click();
    await expect(cinema(page, /IMAX Sydney/)).toHaveAttribute("aria-pressed", "true");
    await expect(party(page)).toContainText("2");

    await page.goForward();
    await more(page).click();
    await page.getByRole("button", { name: "See all cinemas" }).click();
    await expect(page.locator(".movieforward__at")).toHaveCount(0);
    await page.getByRole("button", { name: "Films" }).click();
    await expect(cinema(page, "All cinemas")).toHaveAttribute("aria-pressed", "true");
    await expect(party(page)).toContainText("3");
    await expect.poll(() => query(page)).toBe("?party=3");

    // The other way: forward to a film that was left with another cinema and party.
    await cinema(page, /George Street/).click();
    await expect.poll(() => query(page)).toBe("?cinema=event:15&party=3");
    await page.goForward();
    await expect(page.locator(".cinemarow__name")).toHaveText([CITY.name]);
    await expect(party(page)).toContainText("3");
  });
}

test("beside the film, Close keeps the film and back leads to the list", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await install(page, baseURL!);
  await page.goto("/?cinema=event:96&party=2");
  const start = await page.evaluate(() => history.length);
  await good(page).nth(1).click();
  await expect(seats(page)).toContainText(BIG.name);
  await page.getByRole("button", { name: "Close" }).click();
  await expect(seats(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { name: MOVIE.name })).toBeVisible();
  await page.goBack();
  await expect(good(page)).toHaveCount(5);
  expect(query(page)).toBe("?cinema=event:96&party=2");
  expect(await page.evaluate(() => history.length)).toBe(start + 2);
});

test("the list keeps its search and its place while a film is open", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await install(page, baseURL!);
  await page.goto("/?cinema=event:96&party=2");
  await page.getByRole("textbox", { name: "Search a film" }).fill("fixture");
  await good(page).last().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("textbox", { name: "Search a film" })).toHaveValue("fixture");
  await expect(good(page).last()).toBeInViewport();
  await expect(good(page).last()).toBeFocused();
});

test("a sheet reloaded after booking still closes to the list", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!);
  await page.goto("/?cinema=event:96&party=2");
  await good(page).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(good(page)).toHaveCount(5);
  expect(query(page)).toBe("?cinema=event:96&party=2");
});

test("a session that has gone since the list loaded leaves its film on screen and says so", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!);
  await page.goto("/?cinema=event:96&party=2");
  await expect(good(page)).toHaveCount(5);
  await page.route("**/options?movieKey=*", (route) => {
    const base = optionsResponse(2, 74);
    const left = { ...base.options[0]!, cinemaId: BIG.id, cinemaName: BIG.name, sessionId: "left" };
    return route.fulfill({ json: { ...base, options: [left] } });
  });
  await good(page).first().click();
  await expect(page.locator(".linknotice")).toContainText("That session has started or is no longer listed.");
  await expect(page.getByRole("heading", { name: MOVIE.name })).toBeVisible();
  await page.goBack();
  await expect(good(page)).toHaveCount(5);
});

test("a cinema that fails to load says nothing about its seats, and can be tried again", async ({ page, baseURL }) => {
  await install(page, baseURL!, { failures: 1 });
  await page.goto("/?cinema=event:96");
  await expect(page.getByRole("alert")).toContainText("Couldn’t load IMAX Sydney. This says nothing about whether there are seats.");
  await expect(page.getByText(/No good seats/)).toHaveCount(0);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(good(page)).toHaveCount(5);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a cinema the list does not cover opens all cinemas and says so", async ({ page, baseURL }) => {
  const asked = await install(page, baseURL!);
  await page.goto("/?cinema=event:999&party=2");
  await expect(page.locator(".linknotice")).toHaveText("The film list does not cover the cinema asked for, so all cinemas are shown.");
  await expect(cinema(page, "All cinemas")).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => query(page)).toBe("?party=2");
  expect(asked).toEqual([]);
  await cinema(page, /IMAX Sydney/).click();
  await expect(page.locator(".linknotice")).toHaveCount(0);
});

test("the live search and back keep the cinema and the party", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto("/");
  await cinema(page, /IMAX Sydney/).click();
  await more(page).click();
  await page.getByRole("button", { name: "Search another cinema" }).click();
  await page.getByRole("button", { name: "Films" }).click();
  await expect(cinema(page, /IMAX Sydney/)).toHaveAttribute("aria-pressed", "true");
  await expect(party(page)).toContainText("2");
});

test("Plan group is still there when the same film is opened again", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto("/?cinema=event:96&party=2");
  const open = page.getByRole("button", { name: new RegExp(`^See all 20 .*${MOVIE.name}$`) });
  await open.click();
  await page.getByRole("button", { name: "Plan group" }).click();
  await page.getByRole("button", { name: /^Increase/ }).click();
  await expect(page.locator(".stepper__value")).toHaveText("3");
  await page.getByRole("button", { name: "Films" }).click();
  await expect(party(page)).toContainText("2");
  await open.click();
  await expect(page.getByRole("button", { name: "Plan group" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('.datestrip')).toContainText("for 3");
});

for (const width of [360, 390]) {
  test(`${width}px: the choice is one row, IMAX Sydney is in sight, and the page does not scroll sideways`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize({ width, height: 740 });
    await install(page, baseURL!);
    await page.goto("/");
    await expect(cinema(page, /IMAX Sydney/)).toBeInViewport({ ratio: 1 });
    await cinema(page, /Parramatta/).click();
    await expect(cinema(page, /Parramatta/)).toBeInViewport({ ratio: 1 });
    await expect.poll(() => query(page)).toBe("?cinema=event:Parramatta");
    await page.reload();
    await expect(cinema(page, /Parramatta/)).toBeInViewport({ ratio: 1 });
    await expect(page.getByText("We know of no sessions still to come at Parramatta.")).toBeVisible();
    await cinema(page, /IMAX Sydney/).click();
    await expect(good(page)).toHaveCount(5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    for (const b of await page.locator(".cinemachoice button, .goodsess, .cinemafilm__all").all()) {
      expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
  });
}
