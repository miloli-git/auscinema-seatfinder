import type { Page } from "@playwright/test";
import {
  availabilityResponse,
  bestResponse,
  catalogResponse,
  CINEMA,
  MOVIE,
  optionsResponse,
  seatmapResponse,
} from "./movies.fixture";

/** Serve every API route from fixtures and stop anything that would leave this machine. */
export async function installRoutes(page: Page, baseURL: string): Promise<void> {
  await page.context().route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.host === "chain.example.test") {
      return route.fulfill({ contentType: "text/html", body: "<title>Chain booking page</title>" });
    }
    if (url.origin !== new URL(baseURL).origin) return route.abort();
    const party = Number(url.searchParams.get("party") ?? 2);
    const minScore = Number(url.searchParams.get("minScore") ?? 74);
    switch (url.pathname) {
      case "/catalog":
        return route.fulfill({ json: catalogResponse() });
      case "/options":
        return route.fulfill({ json: optionsResponse(party, minScore) });
      case "/availability":
        return route.fulfill({
          json: availabilityResponse(party, minScore, url.searchParams.get("cinemaId")),
        });
      case "/seatmap":
        return route.fulfill({ json: seatmapResponse(url.searchParams.get("sessionId") ?? "") });
      case "/cinemas":
        return route.fulfill({ json: [{ ...CINEMA, chain: "event" }] });
      case "/movies":
        return route.fulfill({ json: [MOVIE] });
      case "/best":
        return route.fulfill({ json: bestResponse() });
      default:
        return route.continue();
    }
  });
}
