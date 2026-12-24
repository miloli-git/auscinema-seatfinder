import { test, expect, type Page } from "@playwright/test";
import { catalogResponse, optionsResponse, seatmapResponse } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const VIEWPORTS = [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const;
const isoDay = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const [D3, D4, D5] = [isoDay(3), isoDay(4), isoDay(5)] as const;

const IMAX = { chain: "event", id: "96", name: "IMAX Sydney" };
const CITY = { chain: "event", id: "15", name: "George Street" };
const BROADWAY = { chain: "hoyts", id: "BROADW", name: "Broadway" };
const FAR = ["Burwood", "Macquarie", "Parramatta", "Rhodes"].map((name) => ({ chain: "event", id: name, name }));
const [DUNE, HEXED] = ["Dune: Part Three", "Hexed"] as const;

interface Setup {
  /** What the list says of every session with good seats. */
  score?: number;
  hoursOld?: number;
  /** The age of Hexed's last session, when it differs. */
  oldestHours?: number;
}

/** Dune at three cinemas and Hexed at IMAX. George Street has no good seats for Dune on the fourth day. */
async function install(page: Page, baseURL: string, { score = 84, hoursOld = 0, oldestHours = hoursOld }: Setup = {}): Promise<string[]> {
  await installRoutes(page, baseURL);
  const base = catalogResponse();
  const title = (movieKey: string, name: string) => ({
    ...base.titles[0]!,
    movieKey,
    title: name,
    chain: movieKey.split(":")[0],
  });
  await page.route("**/catalog*", (route) =>
    route.fulfill({
      json: {
        ...base,
        cinemas: [CITY, ...FAR, BROADWAY, IMAX],
        titles: [title("event:1", DUNE), title("hoyts:H1", DUNE), title("event:2", HEXED)],
      },
    }),
  );
  await page.route("**/options?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const answer = optionsResponse(Number(params.get("party")), Number(params.get("minScore")));
    const session = (movieKey: string, at: typeof IMAX, date: string, good = true, age = hoursOld) => ({
      ...answer.options[0]!,
      movieKey,
      chain: at.chain,
      cinemaId: at.id,
      cinemaName: at.name,
      sessionId: `${movieKey.split(":")[1]}-${at.id}-${date}`,
      date,
      startsAt: `${date}T18:30:00.000Z`,
      bestBlockScore: score,
      geometryConfidence: at.chain === "hoyts" ? "approximate" : "exact",
      freshness: { asOf: new Date(Date.now() - age * 3_600_000).toISOString(), state: "fresh" },
      ...(!good && { bestBlockScore: null, bestBlockSize: null, fitTier: "split", togetherCount: 1 }),
    });
    const all = [
      ...[D3, D4, D5].map((d) => session("event:1", IMAX, d)),
      ...[D3, D4, D5].map((d) => session("event:1", CITY, d, d !== D4)),
      ...[D3, D4].map((d) => session("hoyts:H1", BROADWAY, d)),
      ...[D3, D4].map((d) => session("event:2", IMAX, d, true, d === D4 ? oldestHours : hoursOld)),
    ];
    const [key, chain, cinemaId] = ["movieKey", "chain", "cinemaId"].map((n) => params.get(n));
    const options = all.filter((o) => (key ? o.movieKey === key : o.chain === chain && o.cinemaId === cinemaId));
    return route.fulfill({ json: { ...answer, options } });
  });
  // Chain requests the live search makes, in order.
  const asked: string[] = [];
  await page.route("**/cinemas?*", (route) => {
    asked.push("cinemas");
    return route.fulfill({ json: [{ chain: "event", id: "7", name: "Event Test Plaza" }] });
  });
  await page.route("**/movies?*", (route) => {
    asked.push("movies");
    // The live list has its own spelling and its own id.
    const movies = [
      { id: "77", name: HEXED },
      { id: "99", name: "Dune - Part Three" },
    ];
    return route.fulfill({ json: movies });
  });
  return asked;
}

const query = (page: Page): string => new URL(page.url()).search;
const cinema = (page: Page, name: string | RegExp) => page.getByRole("group", { name: "Cinema" }).getByRole("button", { name });
const good = (page: Page) => page.getByRole("list", { name: "Next sessions with good seats" }).getByRole("button");
const seats = (page: Page) => page.getByRole("region", { name: "Seat map" });
const party = (page: Page) => page.getByRole("group", { name: "Party headcount" });
const more = (page: Page) => page.getByRole("button", { name: "Increase Party headcount" });
const film = (page: Page, name: string = DUNE) => page.getByRole("heading", { level: 2, name });
const day = (page: Page) => page.locator('.datestrip [aria-pressed="true"]');
const search = (page: Page) => page.getByRole("textbox", { name: "Search a film" });
const state = (page: Page) => page.evaluate(() => history.state as unknown);

for (const [name, viewport] of VIEWPORTS) {
  test(`${name}: the seat map says which film it is, in its header and beside Book`, async ({ page, baseURL }) => {
    await page.setViewportSize(viewport);
    await install(page, baseURL!);
    await page.goto(`/?film=dune-part-three&session=event:1-96-${D3}`);
    await expect(seats(page).getByRole("heading")).toContainText(DUNE);
    await expect(seats(page).getByRole("heading").getByText(DUNE)).toBeInViewport({ ratio: 1 });
    const bar = seats(page).locator(name === "phone" ? ".stickybook" : ".hero__head");
    await expect(bar.getByRole("link", { name: /^Book on/ })).toBeVisible();
    await expect(bar.getByText(DUNE)).toBeInViewport({ ratio: 1 });
  });
}

test("typing a cinema's name offers that cinema in one tap", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!);
  await page.goto("/");
  await search(page).fill("imax");
  const offer = page.getByRole("button", { name: "See what is on at IMAX Sydney" });
  await expect(offer).toBeInViewport({ ratio: 1 });
  await offer.click();
  await expect(page.getByRole("heading", { name: "On at IMAX Sydney" })).toBeFocused();
  await expect(search(page)).toHaveValue("");
  await expect(page.getByRole("heading", { level: 3 })).toHaveText([DUNE, HEXED]);
  await search(page).fill("hex");
  await expect(page.getByRole("button", { name: /^See what is on/ })).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 3 })).toHaveText([HEXED]);
});

for (const [name, viewport] of VIEWPORTS) {
  test(`${name}: Search another cinema starts with the film, the party and the day, and back keeps them`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize(viewport);
    const asked = await install(page, baseURL!);
    await page.goto("/");
    await page.getByRole("button", { name: new RegExp(DUNE) }).click();
    await page.locator(".datestrip__cell").nth(-1).click();
    await more(page).click();
    await page.getByRole("button", { name: "Search another cinema" }).click();
    const movie = page.getByRole("combobox", { name: "Movie" });
    await expect(movie).toContainText(DUNE);
    await expect(party(page)).toContainText("2");
    await expect(page.getByRole("textbox", { name: "Date" })).toHaveValue(D5);
    await page.waitForTimeout(300);
    expect(asked).toEqual(["cinemas"]);

    await page.getByRole("checkbox", { name: "Event Test Plaza" }).check();
    await expect(movie).toHaveValue("99");
    expect(asked).toEqual(["cinemas", "movies"]);
    await page.getByRole("button", { name: "Find best seats" }).click();
    await expect(page.locator(".seat--hi")).toHaveCount(2);

    await page.locator(".searchcrumb").click();
    await more(page).click();
    await expect(page.locator(".seat--hi")).toHaveCount(3);
    await page.getByRole("button", { name: "Back to film" }).click();
    await expect(film(page)).toBeVisible();
    await expect(party(page)).toContainText("3");
    await expect.poll(() => query(page)).toBe(`?film=dune-part-three&day=${D5}&party=3`);
    await more(page).click();
    await page.goForward();
    await expect(movie).toHaveValue("99");
    await expect(party(page)).toContainText("4");
  });
}

test("the live search opened from the list has the list's party, and its search names the film", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!);
  await page.goto("/?party=2");
  await page.getByRole("button", { name: "Search another cinema" }).click();
  await expect(party(page)).toContainText("2");
  await page.getByRole("textbox", { name: "Date" }).fill(D3);
  await page.getByRole("checkbox", { name: "Event Test Plaza" }).check();
  await page.getByRole("combobox", { name: "Movie" }).selectOption({ label: HEXED });
  await page.getByRole("button", { name: "Find best seats" }).click();
  await expect(seats(page).getByRole("heading")).toContainText("The Fixture");
  await expect(page.locator(".stickybook")).toContainText("The Fixture");
  await page.getByRole("button", { name: "Films" }).click();
  await expect(search(page)).toBeVisible();
  expect(query(page)).toBe("?party=2");
});

test("changing the cinema and back keeps the day that was chosen", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto("/?film=dune-part-three&cinema=event:96");
  const pick = page.getByRole("combobox", { name: "Cinema" });
  await page.locator(".datestrip__cell").nth(-2).click();
  await expect.poll(() => query(page)).toContain(`day=${D4}`);
  const chosen = await day(page).textContent();
  await pick.selectOption({ label: CITY.name });
  await expect(day(page)).not.toHaveText(chosen!);
  await pick.selectOption({ label: IMAX.name });
  await expect(day(page)).toHaveText(chosen!);
  await pick.selectOption({ label: CITY.name });
  await pick.selectOption({ label: "All cinemas" });
  await expect(day(page)).toHaveText(chosen!);

  // A day without good seats, chosen all the same, comes back too.
  await pick.selectOption({ label: CITY.name });
  await page.locator(".datestrip__cell").nth(-2).click();
  await pick.selectOption({ label: IMAX.name });
  await pick.selectOption({ label: CITY.name });
  await expect.poll(() => query(page)).toBe(`?film=dune-part-three&cinema=event:15&day=${D4}`);
});

test("a sort that was chosen stays when another film is opened", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto("/");
  const sort = page.getByRole("combobox", { name: "Sort" });
  await page.getByRole("button", { name: new RegExp(DUNE) }).click();
  await sort.selectOption("soonest");
  await page.getByRole("button", { name: "Films" }).click();
  await page.getByRole("button", { name: new RegExp(HEXED) }).click();
  await expect(film(page, HEXED)).toBeVisible();
  await expect(sort).toHaveValue("soonest");
  // Plan group brings its own sort, which nobody chose.
  await page.getByRole("button", { name: "Plan group" }).click();
  await expect(sort).toHaveValue("together");
  await page.getByRole("button", { name: "Films" }).click();
  await page.getByRole("button", { name: new RegExp(DUNE) }).click();
  await expect(sort).toHaveValue("seats");
});

test("a map worse than its list says that seats have sold, and one as good does not", async ({ page, baseURL }) => {
  await install(page, baseURL!, { score: 99, hoursOld: 5 });
  const best = seatmapResponse("s").scored[0]!;
  await page.goto(`/?film=dune-part-three&session=event:1-96-${D3}`);
  const line = seats(page).getByRole("status");
  await expect(line).toHaveText(
    `Best seat: ${best.seat.name}, score ${best.score}. The list said 99, checked 5h ago. Seats have likely sold since`,
  );
  await page.route("**/seatmap?*", (route) => {
    const map = seatmapResponse("s");
    return route.fulfill({ json: { ...map, scored: map.scored.map((s) => ({ ...s, score: 99 })) } });
  });
  await page.reload();
  await expect(line).toHaveText(/^Best seat: \w+, score 99$/);
});

test("a Hoyts cinema's list says its seat positions are approximate, and an Event one does not", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!);
  await page.goto("/?cinema=hoyts:BROADW");
  await page.getByRole("button", { name: "Seat positions approximate" }).click();
  await expect(page.getByRole("dialog")).toContainText("Hoyts");
  await page.keyboard.press("Escape");
  await cinema(page, /IMAX Sydney/).click();
  await expect(good(page)).not.toHaveCount(0);
  await expect(page.getByText("Seat positions approximate")).toHaveCount(0);
});

for (const [name, viewport] of VIEWPORTS) {
  test(`${name}: forward to a map from the list, after another cinema was chosen, opens the film there and takes no extra step`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize(viewport);
    await install(page, baseURL!);
    await page.goto("/?cinema=event:96&party=2");
    await good(page).first().click();
    await expect(seats(page)).toBeVisible();
    await page.goBack();
    // Beside the film, the map is a step of its own.
    if (name === "desktop") await page.goBack();
    await expect(good(page)).not.toHaveCount(0);
    await cinema(page, /George Street/).click();
    await expect.poll(() => query(page)).toBe("?cinema=event:15&party=2");
    const length = await page.evaluate(() => history.length);

    await page.goForward();
    await expect(film(page)).toBeVisible();
    await expect(seats(page)).toHaveCount(0);
    await expect.poll(() => query(page)).toBe("?film=dune-part-three&cinema=event:15&party=2");
    await page.waitForTimeout(500);
    expect(await state(page)).toMatchObject({ up: 1 });
    expect(await page.evaluate(() => history.length)).toBe(length);

    await page.goBack();
    await expect(page.getByRole("heading", { name: "On at George Street" })).toBeVisible();
    await page.waitForTimeout(500);
    expect(query(page)).toBe("?cinema=event:15&party=2");
    await page.goForward();
    await expect(film(page)).toBeVisible();
    await page.getByRole("button", { name: "Films" }).click();
    await expect(page.getByRole("heading", { name: "On at George Street" })).toBeVisible();
    expect(await page.evaluate(() => history.length)).toBe(length);
  });
}

test("360px by keyboard: the chosen cinema is in sight again after tabbing past the others", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await install(page, baseURL!);
  await page.goto("/?cinema=event:96");
  await cinema(page, "All cinemas").focus();
  await page.keyboard.press("Tab");
  await expect(cinema(page, /IMAX Sydney/)).toBeFocused();
  for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
  await expect(cinema(page, /IMAX Sydney/)).not.toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Tab");
  await expect(more(page)).toBeFocused();
  await expect(cinema(page, /IMAX Sydney/)).toBeInViewport({ ratio: 1 });
});

test("one old check does not make the whole cinema's list read as old", async ({ page, baseURL }) => {
  await install(page, baseURL!, { oldestHours: 24 });
  await page.goto("/?cinema=event:96");
  const status = page.locator(".movielist__at").getByRole("status");
  await expect(status).toHaveText("Good seats for 1 score 74 or more. Most checked in the last hour, the oldest 24h ago.");
});

for (const width of [320, 340, 350, 359, 360, 390]) {
  test(`${width}px: "Not listed?" is clear of "Search another cinema"`, async ({ page, baseURL }) => {
    await page.setViewportSize({ width, height: 740 });
    await install(page, baseURL!);
    await page.goto("/");
    const link = page.getByRole("button", { name: "Search another cinema" });
    await expect(link).toBeInViewport({ ratio: 1 });
    // The words themselves: the link's box is taller than its text, to be easy to tap.
    const words = (el: Element) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].map((r) => ({ top: r.top, bottom: r.bottom }));
    };
    const above = await page.getByText("Not listed?").evaluate(words);
    const below = await link.evaluate(words);
    expect(below).toHaveLength(1);
    expect(above[0]!.bottom).toBeLessThanOrEqual(below[0]!.top);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test("Plan group: a party changed in the live search goes back to its day alone", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto(`/?film=dune-part-three&day=${D5}&group=${D4}:3,${D5}:4`);
  const count = page.locator(".filmcontrols .stepper__value");
  await expect(count).toHaveText("4");
  await page.getByRole("button", { name: "Search another cinema" }).click();
  await expect(party(page)).toContainText("4");
  await more(page).click();
  await more(page).click();
  await page.getByRole("button", { name: "Back to film" }).click();
  await expect(count).toHaveText("6");
  await expect.poll(() => query(page)).toBe(`?film=dune-part-three&day=${D5}&group=${D4}:3,${D5}:6`);
  await page.goForward();
  await expect(party(page)).toContainText("6");

  // The day on screen may be one the address does not name.
  await page.goto("/?film=dune-part-three&group=on");
  await expect(day(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Search another cinema" }).click();
  await expect(party(page)).toContainText("2");
  await page.reload();
  await more(page).click();
  await more(page).click();
  await page.getByRole("button", { name: "Back to film" }).click();
  await expect(count).toHaveText("3");
  await expect.poll(() => query(page)).toBe(`?film=dune-part-three&day=${D3}&group=${D3}:3`);
});
