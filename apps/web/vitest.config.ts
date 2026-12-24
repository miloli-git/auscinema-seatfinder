import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import pkg from "../../package.json" with { type: "json" };
import { whatsNew } from "./whatsNew.ts";

process.env.VITE_APP_VERSION = pkg.version;

// Test harness for the web app (ST-4 #40). DOM tests (Layer 3) need jsdom;
// the pure-logic Layer 2 suites don't, but a single jsdom env keeps config flat.
export default defineConfig({
  plugins: [react()],
  define: whatsNew,
  test: {
    globals: true,
    environment: "jsdom",
    // Without this a stylesheet imports as an empty string, and ramp.test.ts reads the real one.
    css: true,
    setupFiles: ["./vitest.setup.ts"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
