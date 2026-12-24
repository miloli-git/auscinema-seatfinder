import { test, expect, type Page } from "@playwright/test";
import { catalogResponse, optionsResponse, seatmapResponse } from "./fixtures/movies.fixture";
import { installRoutes } from "./fixtures/routes";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const isoDay = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const [FIRST, SECOND, PAST, FAR] = [isoDay(3), isoDay(4), isoDay(-3), isoDay(300)] as const;
const FILM = "?film=the-fixture";

/** Two days of two sessions. Returns the sessions whose seat map was asked for. */
async function install(page: Page, baseURL: string): Promise<string[]> {
  const asked: string[] = [];
  await installRoutes(page, baseURL);
  await page.route("**/options?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const base = optionsResponse(Number(params.get("party")), Number(params.get("minScore")));
    const options = [FIRST, SECOND].flatMap((date) =>
      [14, 19].map((hour) => ({
        ...base.options[0]!,
        date,
        sessionId: `${date}-${hour}`,
        startsAt: `${date}T${hour}:30:00.000Z`,
        bestBlockScore: hour === 19 ? 92 : 81,
      })),
    );
    return route.fulfill({ json: { ...base, options } });
  });
  await page.route("**/seatmap?*", (route) => {
    const id = new URL(route.request().url()).searchParams.get("sessionId")!;
    asked.push(id);
    return route.fulfill({ json: seatmapResponse(id) });
  });
  return asked;
}

const query = (page: Page): string => new URL(page.url()).search;
const sheet = (page: Page) => page.getByRole("dialog");
const heading = (page: Page) => page.getByRole("heading", { name: "The Fixture" });

/** What a reader sees of a view. */
const view = (page: Page) =>
  page.evaluate(() => ({
    film: document.querySelector(".movieforward__title")?.textContent,
    day: document.querySelector('.datestrip [aria-pressed="true"]')?.textContent,
    party: document.querySelector(".stepper")?.textContent,
    sort: document.querySelector<HTMLSelectElement>(".filmcontrols select")?.value,
    group: document.querySelector('.filmcontrols > [aria-pressed]')?.getAttribute("aria-pressed"),
    session: document.querySelector('[data-session][aria-pressed="true"]')?.getAttribute("data-session"),
    pick: document.querySelector('.optionseatmap__pick[role="status"]')?.textContent,
    picked: [...document.querySelectorAll<HTMLElement>("[data-best], .seat--hi")].map((el) => el.dataset.seatId),
  }));

for (const [name, viewport] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  for (const group of [false, true]) {
    test(`${name}, ${group ? "Plan group" : "one party"}: a copied link opens the same view in a clean browser`, async ({
      page,
      browser,
      baseURL,
    }) => {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.setViewportSize(viewport);
      await install(page, baseURL!);
      await page.goto(baseURL!);
      await page.getByRole("button", { name: /The Fixture/ }).click();
      await page.locator(".datestrip__cell").nth(-1).click();
      if (group) await page.getByRole("button", { name: "Plan group" }).click();
      await page.getByRole("button", { name: /^Increase/ }).click();
      await page.getByRole("combobox", { name: "Sort" }).selectOption("soonest");
      await expect(page.locator("[data-session]")).toHaveCount(2);
      await page.locator(`[data-session="${SECOND}-14"]`).click();
      await expect(page.locator(".seat--hi")).toHaveCount(group ? 3 : 2);
      // The sheet covers the film screen, so on a phone the button has to be in the sheet itself.
      const within = name === "phone" ? sheet(page) : page.locator(".filmsummary");
      await within.getByRole("button", { name: "Copy link" }).click();
      await expect(within.getByRole("button", { name: "Copied" })).toBeVisible();
      const link = await page.evaluate(() => navigator.clipboard.readText());
      // The times leave the page while the new party loads.
      await expect(page.locator('[data-session][aria-pressed="true"]')).toHaveCount(1);
      const before = await view(page);
      expect(before.session).toBe(`${SECOND}-14`);

      const clean = await browser.newContext({ viewport });
      const other = await clean.newPage();
      const asked = await install(other, baseURL!);
      await other.goto(link);
      await expect(other.locator(".seat--hi")).toHaveCount(group ? 3 : 2);
      expect(await view(other)).toEqual(before);
      await expect(other.locator(".linknotice")).toHaveCount(0);
      expect(asked).toEqual([`${SECOND}-14`]);
      await clean.close();
    });
  }
}

test("a copied link names the day even when the address leaves it out", async ({ page, baseURL }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await install(page, baseURL!);
  await page.goto(`/${FILM}`);
  await expect(page.locator("[data-session]")).toHaveCount(2);
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${baseURL}/${FILM}&day=${FIRST}`);
  expect(query(page)).toBe(FILM);
});

test("without a clipboard, the link is shown to copy by hand", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await page.goto(`/${FILM}`);
  await expect(page.locator("[data-session]")).toHaveCount(2);
  const shown = new Promise<string>((resolve) =>
    page.once("dialog", (d) => {
      resolve(d.defaultValue());
      void d.dismiss();
    }),
  );
  await page.getByRole("button", { name: "Copy link" }).click();
  expect(await shown).toBe(`${baseURL}/${FILM}&day=${FIRST}`);
});

for (const [name, viewport] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  test(`${name}: back closes the map, then the film, and forward opens both again`, async ({ page, baseURL }) => {
    await page.setViewportSize(viewport);
    await install(page, baseURL!);
    await page.goto("/");
    await page.getByRole("button", { name: /The Fixture/ }).click();
    const time = page.locator(`[data-session="${FIRST}-14"]`);
    await time.click();
    const map = page.getByRole("region", { name: "Seat map" });
    await expect(map).toBeVisible();
    await expect.poll(() => query(page)).toContain("session=event:");

    await page.goBack();
    await expect(map).toHaveCount(0);
    await expect(sheet(page)).toHaveCount(0);
    await expect(heading(page)).toBeVisible();
    await expect(time).toBeFocused();
    await page.goBack();
    await expect(page.getByRole("textbox", { name: "Search a film" })).toBeVisible();
    expect(query(page)).toBe("");
    await page.goForward();
    await expect(heading(page)).toBeVisible();
    await expect(map).toHaveCount(0);
    await page.goForward();
    await expect(map).toBeVisible();
    await expect(time).toHaveAttribute("aria-pressed", "true");
  });
}

test("Close and ← Films step back, so they add nothing to the history", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!);
  await page.goto("/");
  const start = await page.evaluate(() => history.length);
  for (let i = 0; i < 3; i++) {
    await page.getByRole("button", { name: /The Fixture/ }).click();
    for (const hour of [14, 19]) {
      await page.locator(`[data-session="${FIRST}-${hour}"]`).click();
      await expect(sheet(page)).toBeVisible();
      await page.getByRole("button", { name: "Close" }).click();
      await expect(sheet(page)).toHaveCount(0);
    }
    await page.getByRole("button", { name: "Films" }).click();
    await expect(page.getByRole("textbox", { name: "Search a film" })).toBeVisible();
  }
  expect(await page.evaluate(() => history.length)).toBe(start + 2);
});

test("settings rewrite the address without filling the history, and survive closing the map", async ({ page, baseURL }) => {
  await page.setViewportSize(DESKTOP);
  await install(page, baseURL!);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Search a film" }).pressSequentially("fixture");
  await page.getByRole("button", { name: /The Fixture/ }).click();
  await page.locator(`[data-session="${FIRST}-14"]`).click();
  await expect.poll(() => query(page)).toContain("session=");
  const length = await page.evaluate(() => history.length);
  const up = page.getByRole("button", { name: /^Increase/ });
  for (let i = 0; i < 3; i++) await up.click();
  await page.getByRole("combobox", { name: "Sort" }).selectOption("soonest");
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("slider", { name: "Min score" }).fill("80");
  await expect.poll(() => query(page)).toBe(`${FILM}&day=${FIRST}&party=4&sort=soonest&min=80&session=event:${FIRST}-14`);
  expect(await page.evaluate(() => history.length)).toBe(length);

  await page.goBack();
  await expect(page.getByRole("region", { name: "Seat map" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Party headcount" })).toContainText("4");
  await expect.poll(() => query(page)).toBe(`${FILM}&day=${FIRST}&party=4&sort=soonest&min=80`);
  await page.reload();
  await expect(page.getByRole("group", { name: "Party headcount" })).toContainText("4");
  await expect(page.getByRole("combobox", { name: "Sort" })).toHaveValue("soonest");
});

test("a map opened by a link closes on back and stays on the site", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  const asked = await install(page, baseURL!);
  await page.goto("/og.png");
  await page.goto(`/${FILM}&day=${SECOND}&session=event:${SECOND}-19`);
  await expect(sheet(page)).toBeVisible();
  await page.reload();
  await expect(sheet(page)).toBeVisible();
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await expect(heading(page)).toBeVisible();
  await expect(page.locator(`[data-session="${SECOND}-14"]`)).toBeVisible();
  // Once per page load.
  expect(asked).toHaveLength(2);
  await page.goBack();
  await expect(page).toHaveURL(/og\.png$/);
});

const BROKEN: [name: string, query: string, notice: string, left: string][] = [
  [
    "a session that has gone",
    `${FILM}&day=${SECOND}&party=2&session=event:gone`,
    "That session has started or is no longer listed.",
    `${FILM}&day=${SECOND}&party=2`,
  ],
  ["a day that has passed", `${FILM}&day=${PAST}`, "has passed.", FILM],
  ["a day with nothing listed", `${FILM}&day=${FAR}`, "We have no sessions for", FILM],
  ["a day that is not one", `${FILM}&day=%3Cscript%3E`, "The day in this link could not be read.", FILM],
  ["a party that is not one", `${FILM}&party=9999`, "The party size in this link could not be used.", FILM],
  ["an unknown film", "?film=no-such-film&party=2&session=event:1", "The film in this link is not on the list now.", "?party=2"],
];
for (const [name, address, notice, left] of BROKEN) {
  test(`${name} opens the nearest view and says so`, async ({ page, baseURL }) => {
    await page.setViewportSize(PHONE);
    const asked = await install(page, baseURL!);
    await page.goto(`/${address}`);
    await expect(page.locator(".linknotice")).toContainText(notice);
    await expect.poll(() => query(page)).toBe(left);
    if (left.includes("film=")) await expect(page.locator("[data-session]")).toHaveCount(2);
    else await expect(page.getByRole("button", { name: /The Fixture/ })).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    expect(asked).toEqual([]);
  });
}

test("a part of the link that failed is named in the sheet as well", async ({ page, baseURL }) => {
  await page.setViewportSize(PHONE);
  await install(page, baseURL!);
  await page.goto(`/${FILM}&party=0&session=event:${FIRST}-14`);
  await expect(sheet(page)).toContainText("The party size in this link could not be used.");
  await page.goBack();
  await expect(page.locator(".linknotice")).toContainText("The party size in this link could not be used");
});

test("a chain that failed to load is not called a missing session", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.route("**/catalog*", (route) => {
    const base = catalogResponse();
    const titles = [...base.titles, { ...base.titles[0]!, chain: "hoyts", movieKey: "hoyts:1" }];
    return route.fulfill({ json: { ...base, titles } });
  });
  let down = true;
  await page.route("**/options?movieKey=hoyts*", (route) => {
    if (down) return route.fulfill({ status: 500, json: { error: "down" } });
    const base = optionsResponse(1, 74);
    const option = { ...base.options[0]!, chain: "hoyts", cinemaName: "Hoyts Test", sessionId: "h1", date: FIRST };
    return route.fulfill({ json: { ...base, options: [{ ...option, startsAt: `${FIRST}T18:00:00.000Z` }] } });
  });
  await page.goto(`/${FILM}&session=hoyts:h1`);
  await expect(page.locator(".linknotice")).toHaveText(
    "Hoyts could not be fully loaded, so the session in this link cannot be shown now.",
  );
  await page.waitForTimeout(500);
  expect(query(page)).toBe(`${FILM}&session=hoyts:h1`);
  down = false;
  await page.reload();
  await expect(page.getByRole("region", { name: "Seat map" })).toContainText("Hoyts Test");
  await expect(page.locator(".linknotice")).toHaveCount(0);
});

test("a session of a chain without data is not called gone", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto(`/${FILM}&session=village:123`);
  await expect(page.locator(".linknotice")).toHaveText(
    "We have no Village data for this film, so the session in this link could not be checked.",
  );
  await expect.poll(() => query(page)).toBe(FILM);
});

for (const down of [false, true]) {
  test(`a session in the chain's other listing ${down ? "that failed is not called gone" : "opens there"}`, async ({ page, baseURL }) => {
    await install(page, baseURL!);
    await page.route("**/catalog*", (route) => {
      const base = catalogResponse();
      const titles = [...base.titles, { ...base.titles[0]!, movieKey: "event:9", sessionCount: 1 }];
      return route.fulfill({ json: { ...base, titles } });
    });
    await page.route("**/options?movieKey=event%3A9*", (route) => {
      if (down) return route.fulfill({ status: 500, json: { error: "down" } });
      const base = optionsResponse(1, 74);
      const option = { ...base.options[0]!, sessionId: "moved", date: SECOND, startsAt: `${SECOND}T18:00:00.000Z` };
      return route.fulfill({ json: { ...base, options: [option] } });
    });
    await page.goto(`/${FILM}&session=event:moved`);
    if (down) {
      await expect(page.locator(".linknotice")).toContainText("could not be fully loaded, so the session in this link cannot be shown now.");
      await page.waitForTimeout(500);
      expect(query(page)).toBe(`${FILM}&session=event:moved`);
      return;
    }
    await expect(page.getByRole("region", { name: "Seat map" })).toBeVisible();
    await expect(page.locator(".linknotice")).toHaveCount(0);
    await expect.poll(() => query(page)).toBe(`${FILM}.event&day=${SECOND}&session=event:moved`);
  });
}

for (const [name, viewport] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  for (const how of ["Close", "back"] as const) {
    test(`${name}, ${how}: a link with a session and no day stays on that day`, async ({ page, baseURL }) => {
      await page.setViewportSize(viewport);
      await install(page, baseURL!);
      await page.goto(`/${FILM}&session=event:${SECOND}-14`);
      const map = page.getByRole("region", { name: "Seat map" });
      await expect(map).toBeVisible();
      if (how === "Close") await page.getByRole("button", { name: "Close" }).click();
      else await page.goBack();
      await expect(map).toHaveCount(0);
      await expect(page.locator(`[data-session="${SECOND}-14"]`)).toBeFocused();
      await expect.poll(() => query(page)).toBe(`${FILM}&day=${SECOND}`);
    });
  }
}

test("what is said about a link stays true after the settings change", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto(`/${FILM}&day=${FAR}&party=99&sort=x&min=999`);
  const notice = page.locator(".linknotice");
  await expect(notice).toContainText("We have no sessions for");
  // Nothing here may name the party, sort, score or day on screen: those change while the notice stays.
  await expect(notice).toHaveText(
    /^The party size in this link could not be used\. The sort in this link is not one we have\. The minimum score in this link could not be used\. We have no sessions for \w+ \d+ \w+\.$/,
  );
});

test("with the film list down, the address keeps the link", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.route("**/catalog*", (route) => route.fulfill({ status: 503, json: { error: "down" } }));
  await page.goto(`/${FILM}&party=3`);
  await expect(page.getByRole("alert")).toBeVisible();
  await page.waitForTimeout(500);
  expect(query(page)).toBe(`${FILM}&party=3`);
  await page.getByRole("button", { name: "Search another cinema" }).click();
  await page.goBack();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(query(page)).toBe(`${FILM}&party=3`);
});

test("the search of another cinema has an address, and back and forward work", async ({ page, baseURL }) => {
  await install(page, baseURL!);
  await page.goto("/");
  await page.getByRole("button", { name: "Search another cinema" }).click();
  const search = page.getByRole("heading", { name: "Search another cinema" });
  await expect(search).toBeFocused();
  expect(query(page)).toBe("?view=search");
  await page.goBack();
  await expect(page.getByRole("button", { name: /The Fixture/ })).toBeVisible();
  await page.goForward();
  await expect(search).toBeFocused();
  await page.reload();
  await expect(search).toBeVisible();
  await page.getByRole("button", { name: "Films" }).click();
  await expect(page.getByRole("button", { name: /The Fixture/ })).toBeVisible();
});

test("turning the phone shows the pick again, and crossing 980px asks the chain once", async ({ page, baseURL }) => {
  const asked = await install(page, baseURL!);
  await page.route("**/seatmap?*", (route) => {
    asked.push("tall");
    const map = seatmapResponse("s", 60);
    const front = Array.from({ length: 24 }, (_, i) => ({
      ...map.seats[0]!,
      id: `front${i}`,
      rowLabel: "-",
      row: i - 24,
      status: "sold",
    }));
    return route.fulfill({ json: { ...map, seats: [...front, ...map.seats] } });
  });
  await page.setViewportSize(PHONE);
  await page.goto(`/${FILM}&session=event:${FIRST}-19`);
  const best = page.locator("[data-best]");
  await expect(best).toBeInViewport({ ratio: 1 });
  for (const size of [
    { width: 844, height: 390 },
    PHONE,
    { width: 1180, height: 820 },
    { width: 820, height: 1180 },
  ]) {
    // Moves the map off the pick first, so only the turn can bring it back.
    await page.evaluate(() => {
      document.querySelector(".mapscroll")!.scrollLeft = 0;
      document.querySelector(".optionseatmap__body")!.scrollTop = 0;
    });
    await page.setViewportSize(size);
    // Beside the list the panel can start below the window, and choosing a time never moves the page.
    if (size.width >= 980) {
      await expect(sheet(page)).toHaveCount(0);
      await page.mouse.wheel(0, 2000);
    }
    await expect(best).toBeInViewport({ ratio: 1 });
    await expect(sheet(page)).toHaveCount(size.width < 980 ? 1 : 0);
  }
  expect(asked).toEqual(["tall"]);
  await expect(page).toHaveURL(/session=event:/);
});
