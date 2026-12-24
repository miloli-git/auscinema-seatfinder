import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// A route missing here gets the page instead of JSON, and the dev build then quietly shows sample data.
it("the dev server passes every API route on", () => {
  const api = readFileSync("../../packages/api/src/index.ts", "utf8");
  const routes = [...api.matchAll(/\bapp\.get\("(\/[^"]+)"/g)].map((m) => m[1]);
  expect(routes).toContain("/availability");
  const config = readFileSync("vite.config.ts", "utf8");
  for (const route of routes) expect(config).toContain(`"${route}"`);
});
