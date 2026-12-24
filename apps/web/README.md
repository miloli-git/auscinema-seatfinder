# @auscinema/web

The website: Vite, React and TypeScript. It finds sessions and seats, then links to the cinema's own
booking page. It never books.

## Run it locally

From the repo root, start the API in one terminal:

```bash
npm ci
npm run build -w @auscinema/api
PORT=3001 node packages/api/dist/index.js
```

Then the site in another, at <http://localhost:5173>:

```bash
npm run dev -w @auscinema/web
```

The film pages and Seats Together read the Postgres cache, so they need `DATABASE_URL` set for the API and
a filled database. Without one, the dev server fills the film pages with **sample data** and logs a
warning in the browser console, Seats Together stays empty, and **Best seat** works because it reads the
cinemas live. For real data everywhere, run the Compose stack from the
[main README](../../README.md#run-it).

## Settings

Copy `.env.example` to `.env` in this folder to change them.

| Variable | Default | What it does |
|---|---|---|
| `VITE_API_BASE` | empty | Empty sends API calls to the same address, which the dev server passes on. Set a full URL only if that API allows cross-origin requests. |
| `VITE_DEV_API_TARGET` | `http://localhost:3001` | Where the dev and preview servers pass API calls on to |

## Check it

```bash
npm test -w @auscinema/web          # unit and component tests
npm run typecheck -w @auscinema/web
npm run test:e2e -w @auscinema/web  # browser tests with saved answers; PW_PORT changes the port (4173)
npm run build -w @auscinema/web     # production build in apps/web/dist
```
