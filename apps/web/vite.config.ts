import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "../../package.json" with { type: "json" };
import { whatsNew } from "./whatsNew.ts";

// Vite puts VITE_* variables into the bundle and into %...% in index.html.
process.env.VITE_APP_VERSION = pkg.version;

// Web SPA for the seat-finder.
//
// The app makes same-origin requests by default (VITE_API_BASE empty); the dev
// and preview servers proxy the API routes to the running API. Override the
// proxy target with VITE_DEV_API_TARGET. To skip the proxy entirely and hit a
// CORS-enabled API directly, set VITE_API_BASE to its absolute URL.
const API_ROUTES = [
  "/cinemas",
  "/movies",
  "/sessions",
  "/seatmap",
  "/best",
  "/healthz",
  "/together",
  "/catalog",
  "/options",
  "/availability",
];

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const target = env.VITE_DEV_API_TARGET || "http://localhost:3001";
  const proxy = Object.fromEntries(
    API_ROUTES.map((route) => [route, { target, changeOrigin: true }]),
  );

  return {
    plugins: [react()],
    define: whatsNew,
    // Vite 5's defaults. The newer ones write media queries that Safari before 16.4 ignores.
    build: { target: ["es2020", "edge88", "firefox78", "chrome87", "safari14"] },
    server: { port: 5173, proxy },
    preview: { port: 4173, proxy },
  };
});
