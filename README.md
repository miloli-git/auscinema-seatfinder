# AusCinema Seat Finder

[![CI](https://github.com/miloli-git/auscinema-seatfinder/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/miloli-git/auscinema-seatfinder/actions/workflows/ci.yml)

Cinema sites tell you which seats are free. This one tells you which free seats are **good**, across
Event, Hoyts, Reading and Village in Australia, then sends you to the cinema's own page to book.

**Live: [seatfinder.miloli.org](https://seatfinder.miloli.org)** ·
[Case study](https://miloli-git.github.io/auscinema-seatfinder/case-study.html) ·
[Design journey](design/journey/README.md)

![One film on one day: the best time at each cinema on the left, and on the right the chosen session's seat map, with every free seat shaded from poor to best and the best two together outlined](docs/images/seat-map.png)

- On the live site, the film search covers seven Sydney cinemas from Event, Hoyts and Reading. Village
  is available only through "Search another cinema", which asks a cinema directly.
- Every free seat gets a score from 0 to 100, based on how central it is and how far back.
  [How scoring works](docs/scoring.md).
- Pick a cinema to see what is on there, and each film's next sessions with good seats for your party.
- Pick a film and a day. Each cinema shows its best time for your party first. Sort by best seats, best
  screen, soonest, or most of your group together, and give each day its own headcount if you need to.
- "Copy link" gives you an address that opens the same film, day, party, sort and seat map for anyone.
- Pick a time to see its seats, with the best one outlined, or the best block for your party.
- Search results come from a cache and say how old they are. The seat map is read live from the cinema
  before you book.

> A personal, educational project. It reads the cinemas' own public web endpoints at a low request
> rate, needs no account, stores no personal data and never handles payment. It is not affiliated with
> or endorsed by any cinema chain.

## Run it

You need Docker with Compose.

```bash
git clone https://github.com/miloli-git/auscinema-seatfinder.git
cd auscinema-seatfinder/deploy
cp .env.example .env
```

Edit `.env` and fill in the two empty values that Compose insists on:

- `POSTGRES_PASSWORD`: any password of letters and numbers.
- `BASIC_AUTH_HASH`: any word, such as `unused`. The sign-in gate is off unless you add it to the
  `Caddyfile`.

Then start the site:

```bash
docker compose up -d --build db migrate api web
```

Open <http://localhost:8080>. The film list is empty until you tell the stack which cinemas to watch:
edit [`deploy/watches.json`](deploy/watches.json) if you want different ones, then load it and start
the refresh worker.

```bash
docker compose run --rm ingester node packages/ingester/dist/cli.js seed /config/watches.json
docker compose up -d --build refresh
```

The refresh worker calls the real cinema sites every 15 minutes, within a limit per chain. Films appear
after its first run, and the rest fill in over later runs. `docker compose down` stops everything and
keeps the data. Settings, alerts and access control are in [`deploy/README.md`](deploy/README.md).

## Work on it

You need Node 24, the version CI uses. The tests use saved responses and call no cinema.

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run docs:check
```

To run the web app with live reload, see [`apps/web/README.md`](apps/web/README.md). Before you open a
pull request, read [`CONTRIBUTING.md`](CONTRIBUTING.md). To report a security problem, read
[`SECURITY.md`](SECURITY.md).

## What is where

| Path | What it is |
|---|---|
| [`apps/web`](apps/web/README.md) | The website (Vite, React) |
| `packages/api` | The API (Fastify): live seat maps, and search over the cache |
| [`packages/core`](packages/core/README.md) | Seat scoring, finding seats together, and the interface every chain implements |
| `packages/adapters/*` | One adapter per chain: [Event](packages/adapters/event/README.md), [Hoyts](packages/adapters/hoyts/README.md), [Reading](packages/adapters/reading/README.md), [Village](packages/adapters/village/README.md) |
| [`packages/ingester`](packages/ingester/README.md) | Keeps the Postgres cache fresh |
| [`packages/watcher`](packages/watcher/README.md) | Optional alerts when a seat opens or a session is listed |
| `deploy`, `db` | The Compose stack and the database schema |

More reading: [architecture](docs/architecture.md), [links to a view](docs/links.md), [the chains' endpoints](docs/endpoints.md) and the
[changelog](CHANGELOG.md).

## How it was built

With AI coding agents, in public. Larger changes start from a written contract in [`docs/`](docs/) that
the tests are checked against, a second agent reviews the risky ones, and browser tests cover the path
to the booking link. The [design journey](design/journey/README.md) shows how the film-first layout was
chosen.

## Licence

MIT, see [LICENSE](LICENSE).
