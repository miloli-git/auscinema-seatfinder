# Contributing

Bug reports and small fixes are welcome. For anything larger, open an issue first so we can agree on
the change before you build it.

## Make a change

1. Fork the repo, or branch from `main`.
2. Run `npm ci`, with Node 24.
3. Make the change, with a test that fails without it.
4. Run the checks below, then open a pull request that says what changed and how you checked it.

```bash
npm run typecheck
npm run lint
npm test
npm run docs:check
npx playwright install chromium            # once
npm run test:e2e -w @auscinema/web         # if you touched the web app
```

CI runs all of these, and also builds the full stack. It must be green before a merge.

The database tests skip themselves without `DATABASE_URL`, so a green run may not have covered them. To
run them, start a throwaway Postgres. The tests delete data, so never point them at one you care about.

```bash
docker run -d --rm --name seatfinder-test -p 5432:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=auscinema_test postgres:16-alpine
DATABASE_URL=postgres://postgres:postgres@localhost:5432/auscinema_test npm test
docker stop seatfinder-test
```

## Rules that matter here

- **Go easy on the cinemas.** Tests use saved responses and never call a chain. Do not add a loop or a
  CI job that does. `npm run smoke` calls all four for real: run it by hand, and rarely.
  Add `-- --chains=event,hoyts` to ask only the ones you need.
  The one exception is the [weekly live check](.github/workflows/live-check.yml), which asks
  Event and Hoyts. Never rerun it to see if a chain has changed its mind.
- **Say only what the data supports.** Old, missing or unmatched data must never be shown as "no seats".
- **Compute dates in tests from the current date.** Fixed dates have broken CI before.
- **Session times are local cinema time**, even where the string ends in `Z`. Never convert them as UTC.
- **Keep private details out.** `npm run docs:check` fails on private network addresses, drive paths,
  server paths, note links and broken links. Use a placeholder such as `<your-server>`.

A new chain is a new package under `packages/adapters/` that implements the `ChainAdapter` interface.
Start with [the architecture](docs/architecture.md) and copy the Event adapter's shape.

Security problems go through [`SECURITY.md`](SECURITY.md), not a public issue.
