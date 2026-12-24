# Changelog

All notable changes to this project are documented here. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

## [1.1.0-rc.1] - 2026-12-24

A pre-release of 1.1.0, to test it before the full release.

### Added
- **Book on a phone.** The Book button stays at the bottom of the screen in Movies and Seats
  together, and names the session it books.
- Posters in the film list, with sorting by most sessions or A to Z.
- Format filters come from the sessions actually found, so formats such as LUX can be picked and
  formats a chain does not have no longer appear.
- Reading Rhodes in Sydney.
- Alerts can also tell you when a new session goes on sale, not only when a seat opens.
- The version is shown at the bottom of the page, in `/healthz` and in the refresh worker's log.
- For self-hosters: published images for each release, and `scripts/deploy.sh` to move every service
  to one version and back.

### Changed
- The seat map uses warm colours, from maroon for weak seats to gold for the best, and the booking
  panel takes the cinema chain's own colour.
- Most together lists equally good options in time order.
- When a chain is struggling, Seat Finder retries gently and then leaves it alone for a while. The
  other chains keep updating.
- Everything now runs on Node 24.

### Fixed
- Reading and Village session times are the times the cinema lists. They could be up to 11 hours out.
- Sold and held figures are counted from the seat map, so a nearly empty session no longer reads as
  full and a full one reads 100%.
- Sessions more than a week away are no longer marked stale while their data is still within its
  normal refresh time.
- Seats in Event's front section can no longer score as good seats, and no best pick is outlined when
  only weak seats are left.
- Links to the site show a title, description and picture when shared.

### Security
- Updated server packages with known vulnerabilities.
- The request limit counts each visitor separately, so one busy visitor no longer uses up everyone's
  allowance. Visitor addresses are accepted only from a proxy on a private network.
- Pages can no longer be shown inside another site's frame, and browsers get stricter security headers.
  A content security policy is being tried out: it reports problems and blocks nothing yet.
- Security problems can be reported privately through the repository's Security tab.

## [1.0.0] — 2026-07-06

First complete release, formally accepted against the canonical live test: the page and the
lead-time CLI independently agree on the earliest date a qualifying seat pair exists for
The Odyssey at IMAX Sydney.

### Chains and data
- Adapters for all four AU chains — Event, Hoyts, Reading, Village — each against the chain's own
  open JSON endpoints, no auth (#1–#8). True row/column geometry everywhere except Hoyts
  (index-based, flagged approximate in the UI, #52/#66).
- Sydney IMAX confirmed end-to-end via the Event adapter, including a lead-time / pair-availability
  finder CLI (#49/#58).
- Postgres session/seat cache ("Seats Together" ST-1/ST-2/ST-3, #26–#28): scored available seats
  stored per session, party size and minimum score tunable at query time.
- Rolling cache horizon with far-future first-ingest (#60/#62), tier-aware refresh with
  proximity-weighted due-selection and per-chain budgets (#46/#85), tier-aware staleness gating
  (#87), zombie-session tombstoning with debounce (#77/#78), scheduled Event cinema-snapshot
  refresh + CI (#51/#63), dead-man alerting (#64/#65).
- Name-quality hardening: blank-name healing from refresh discovery (#67/#72/#75), comma-joined
  Hoyts vistaId splitting (#79), DB query fix so blank names can never outrank real ones, with a
  web-side "never render a raw id" fallback (#84/#88).

### Seat quality
- Geometric seat scoring (0–100): row depth vs ideal viewing position and centrality, normalised
  per auditorium; 5-step heatmap ramp; top-N best-pick highlights.
- Adjacent-block finder for parties (together / nearby / split fit tiers).

### Product
- Movie-forward UX (the #47 reframe, built through a documented Double-Diamond process in
  `design/journey/`): movie list entry, tradeoff lenses (best seats / best screen / soonest /
  most together), group organiser mode with per-day headcounts (#80/#82), date-availability strip
  with honest freshness/coverage copy (#73/#74), centre-stage seat map, direction G
  (Glossier × Sydney Opera House) visual system (#83).
- Large-format badges (IMAX / V-Max / Xtremescreen) + large-format-only filter (#50/#56).
- Booking handoff deep-links live-verified on all four chains, including cold-load fixes for
  Reading (#53/#68).

### Infrastructure
- Fastify API + Vite/React web app, Docker Compose deploy behind Caddy on NAS, published at
  seatfinder.miloli.org; per-IP rate limiting protecting upstream chain endpoints (#9).
- CI: workspace tests + the web app's exact Docker typecheck (#71).

[Unreleased]: https://github.com/miloli-git/auscinema-seatfinder/compare/v1.1.0-rc.1...main
[1.1.0-rc.1]: https://github.com/miloli-git/auscinema-seatfinder/compare/v1.0.0...v1.1.0-rc.1
[1.0.0]: https://github.com/miloli-git/auscinema-seatfinder/releases/tag/v1.0.0
