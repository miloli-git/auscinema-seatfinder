# Deploying / self-hosting

A single Docker Compose stack runs the whole thing anywhere Docker runs (a NAS, a VPS, a
laptop): the API, the web UI, Postgres cache, refresh worker, and optional alert worker.
Booking is always handed off to the cinema's own site, so this never handles payment.

## Quick start

```bash
cd deploy
cp .env.example .env
# fill in POSTGRES_PASSWORD and BASIC_AUTH_HASH, then:
docker compose up -d --build
```

Compose refuses to start while either is empty. `POSTGRES_PASSWORD` can be any password of letters and
numbers. `BASIC_AUTH_HASH` can be any word, such as `unused`, until you turn on an
[access gate](#access-gate-open-now-proxy-auth-later).

Open `http://localhost:8080` (or whatever `SITE_ADDRESS` / `WEB_PORT` you set).

That builds the images from your checkout. To run a published release instead, set
`SEATFINDER_VERSION` in `.env` to one of the
[releases](https://github.com/miloli-git/auscinema-seatfinder/releases) and leave out `--build`. The
published images are for x86-64; on ARM, build from source. If you deploy with the script below, leave
`SEATFINDER_VERSION` out of `.env`: the script keeps the version itself.

The bottom of the page shows the running version, and so do `/healthz` and the first line
`docker compose logs refresh` prints after a start.

## Deploying a version to a server

One command, run from your own machine. It needs SSH access to the server, where this repo is cloned
and `deploy/.env` is filled in.

```bash
export SEATFINDER_HOST=user@server
export SEATFINDER_PATH=/path/to/seatfinder   # the clone on the server
bash scripts/deploy.sh 1.1.0
```

**A deploy always covers `api`, `web` and `refresh` together, because they share code.** Rebuilding
only some of them leaves the others running old behaviour without any error. If you use the optional
`watcher`, recreate it afterwards from `deploy/` on the server:
`docker compose --profile alerts up -d --no-deps watcher`.

What the script does, in order:

1. Notes which version is running, in `deploy/.deployed`.
2. Pulls the two images. If the pull is refused, it builds them on the server from the same tag.
3. Moves the server's checkout to the tag and applies the schema.
4. Pins the version in `deploy/docker-compose.override.yml`, recreates `api`, `refresh` and `web`,
   and checks that all three report the new version and then run for 30 seconds without a restart.

If anything fails before step 4, the running site is untouched. If step 4 fails, the script exits
non-zero and prints the command that goes back.

- **Rolling back** is the same command with the older version. The database and its cache stay as they
  are: schema changes only ever add, so older code runs on a newer schema.
- Running the same deploy twice recreates nothing.
- **After changing `.env`**, run the same deploy again, or `docker compose up -d` in `deploy/` on the
  server. Both stay on the deployed version, because Compose reads the pin file by itself. Even
  `--build` does not leave the release: delete the pin file first to build from source.
- If you have an override file of your own, the script leaves it alone and cannot pin the version. It
  says so. Then apply `.env` changes with the script only.
- The checkout is left on the tag, not on a branch. Your `.env`, `refdata/` and untracked files are
  never touched, and an edited tracked file stops the deploy.
- The health check asks the `web` container on port 8080 without signing in. Keep
  `SITE_ADDRESS=:8080`, and let `/`, `/healthz` and `/catalog` through for `127.0.0.1` if you add an
  access gate.
- Old images stay on the server so that going back is quick. Remove one with `docker image rm`.
- `SEATFINDER_PROJECT` sets another Compose project name, for a rehearsal next to the live site. Give
  that clone its own `WEB_PORT`. The rehearsal's `refresh` calls the real cinema chains.
  In that clone, every `docker compose` command you type by hand needs `-p <project>`, because the
  compose file fixes the project name to the live one.

## Publishing a release

1. Set the version in the root `package.json` with `npm version 1.1.0 --no-git-tag-version`, which
   also updates the lockfile. It is the only place the version is written.
2. In `CHANGELOG.md`, rename the Unreleased section to `## [1.1.0] - YYYY-MM-DD` and start a new empty
   one above it. That section becomes the release notes. "What's new" on the site shows its opening
   paragraph, or the first sentence of its first three entries, so start with one or two plain sentences.
3. Merge that to `main`, then tag the merge commit `v1.1.0` and push the tag.

The release workflow stops if the tag and `package.json` differ or the changelog has no section for
the version. It then runs the full CI, builds and pushes both images, and publishes the GitHub release
last. A version such as `1.1.0-rc.1` needs its own changelog section and becomes a pre-release.

## How it fits together

- **api** (Fastify): talks to the cinema backends server-side (so the browser never does,
  which sidesteps CORS and bot walls). In-memory session cache + per-visitor rate limit.
- **web** (Caddy): serves the static SPA and reverse-proxies the API routes on the same
  origin. Any future access gate belongs here, at the proxy layer.
- **db** (Postgres): internal-only cache for the film pages.
- **refresh** (same image as api): keeps the cached discovery index fresh under an advisory lock.
- **watcher** (optional, `--profile alerts`): polls saved queries and webhooks you when a
  seat above your score threshold opens or an entirely new session is listed.

## Discord session alerts (Odyssey / IMAX Sydney example)

The webhook is a secret: put it in `deploy/.env`, not in the JSON config.

```bash
cd deploy
cp ../packages/watcher/watch.odyssey-imax-sydney.json.example watch.config.json
# set WATCHER_WEBHOOK=https://discord.com/api/webhooks/... in .env
docker compose --profile alerts up -d --build watcher
```

The first successful poll is intentionally silent while every date in the rolling window is
baselined. This config sends a Discord message only when a later poll finds a previously unseen
session id with a positive available-seat count and an HTTPS booking link. If a session is listed
before sales open, it remains pending and alerts when those purchase-ready fields appear.
The named `watcher-state` volume preserves that baseline and de-duplication across container
restarts. Deleting the volume resets the baseline.

## Access gate: open now, proxy auth later

The public deployment is currently open. The Fastify rate limit still protects upstream cinema
calls. If you want to re-gate it, add one `basic_auth` block or a `forward_auth` block in
`Caddyfile`; the app and API do not change.

Prefer not to expose a port at all? Point a Cloudflare Tunnel (or Tailscale) at the `web`
container and leave `SITE_ADDRESS=:8080`.

## Production note

For a single user or a small group this stack is complete. If you grow it into a hosted,
multi-user alerts service, the one piece to replace is the watcher's local JSON state file
(swap for a database), and you would move the stateless `api` container onto a managed
container host. The API is built to make that lift clean.

## Event cinema snapshot refresh (#51)

Event's cinema list only exists in their `/Cinemas` page HTML, so the adapter ships a dated
snapshot. In production a host cron re-captures it weekly into `deploy/refdata/cinemas.au.json`
(gitignored), which is mounted read-only at `/refdata` into `api`, `refresh`, and `ingester`;
`EVENT_CINEMAS_PATH` points the adapter at it. Missing or invalid file = automatic fallback to
the bundled snapshot, so a failed capture can never take `listCinemas` down. Containers read it
at call time; no rebuild or restart needed after a refresh.

Cron line (weekly; only Docker required, the capture runs in a disposable node container):

```
cd /path/to/seatfinder && mkdir -p deploy/refdata && \
  docker run --rm -v "$PWD":/app -w /app node:24-alpine \
  npx -y tsx scripts/capture-event-cinemas.ts --out deploy/refdata/cinemas.au.json
```

The script refuses to write if it parses fewer than 45 cinemas (page format change guard,
exit 2). `--compare <path>` diffs a fresh capture against an existing snapshot (exit 3 on
drift) — useful for alert-only runs. Wrap the cron in the standard error-alert webhook so a
capture failure pings Discord.
