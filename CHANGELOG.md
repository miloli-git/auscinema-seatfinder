# Changelog

All notable changes to this project are documented here. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

## [2.2.4] - 2026-12-26

**The film list loads much faster, most of all on a phone.**

### Fixed
- Hoyts posters now load at the size they are shown. The list used to download the full print files, up to
  16 MB for one poster.

## [2.2.3] - 2026-12-25

**Film cards now line up, row by row, on phones and on larger screens.**

### Fixed
- Film cards in the same row now line up at the top and the bottom, however long the title is. A card no
  longer stays slightly raised after a tap on a phone.

## [2.2.2] - 2026-12-25

**A maintenance release: there is nothing new to learn, and your links and choices work as before.**

### Changed
- For self-hosters: the API image, which the refresh worker uses too, is about 180 MB instead of about
  330 MB. It no longer contains development tools.
- The tools that build and test the app, and the packages the API uses for its database and request limit,
  are on newer versions. The browsers the web app is built for are the same.

### Security
- The request limit now counts all IPv6 addresses of one network (/64) as one visitor, so changing address
  within it no longer gives a new allowance. IPv4 visitors are counted as before.

### Good to know
- For self-hosters: there is no database, environment or proxy change.

## [2.2.1] - 2026-12-24

**The seat map now names its film, and what you choose stays with you from page to page.** Type a cinema's
name in the film search, such as "imax", to see what is on there.

### Added
- The seat map shows the film's name at the top and beside Book, in Search another cinema too.
- Type at least three letters of a covered cinema's name in the film search, and one tap opens what is on
  there.
- "Search another cinema" is on the film page too. It starts with that film, your party and the day.
- Search another cinema has a party size, and the seat map there marks the best seats together. Its
  sessions are still ranked by their best single seat.
- If the seat map is worse than the list said, it gives the list's score and its age, and says seats have
  likely sold since.
- The page for a Hoyts cinema says its seat positions are approximate.

### Changed
- A party you change in Search another cinema goes back to the film with you. In Plan group it changes the
  count for that day only.
- Changing the cinema and back keeps the day you chose. A sort you chose stays when you open another film.
- A cinema's page says when most of its sessions were checked, then the oldest check, so one old check no
  longer makes the whole list look old.

### Fixed
- A film card names only the chains with a session still to come. A film whose sessions have all started
  leaves the list.
- Going forward after choosing another cinema on the film list no longer jumps back a step or returns to
  the old cinema.
- On very narrow phones, "Not listed?" no longer overlaps "Search another cinema".

### Good to know
- For self-hosters: there is no database, environment or proxy change. The film card fix is in the API, so
  update it with the web app.

## [2.2.0] - 2026-12-24

**Choose a cinema and your party on the first page, and see what is on there and which sessions still
have good seats.** Choose a session to open its seat map.

### Added
- The covered cinemas are buttons at the top of the film list, with your party below them. Choose one to
  see its films, those with good seats first.
- Each film says how many of its sessions there have good seats for your party together, and lists the
  next five with day, time, format and score. If only one film is on, it lists up to twelve.
- A film with none says "No good seats left", or "No good seats when last checked" if a check is old. You
  can still open all its sessions.
- The film list has its own link, so you can save or share a cinema and party, such as
  `/?cinema=event:96&party=2`.

### Changed
- Your cinema, party and minimum score stay as you move between the film list, a film and Search another
  cinema.
- With a cinema chosen, a film names it under the title, with "See all cinemas" beside it.
- A rare seats card opens with its own cinema chosen. With a cinema chosen on the film list, only its rare
  seats show, below the films.
- On phones and tablets, closing a seat map opened from the film list returns you to the same place in the
  list.
- The film list keeps its place, search text and order while you look at a film.

### Good to know
- Scores in the list are from the last time each session was checked, and the page shows the age of the
  oldest check. The seat map is live, so its score can differ.
- For self-hosters: update the web and API together. The new page needs the new API. There is no
  database change.

## [2.1.0] - 2026-12-24

**Seats at the edge and in the front row no longer score as good seats, and you can now look at one
cinema at a time, such as IMAX Sydney.** Links reopen the same film, day and seat map, and going back
closes the seat map instead of leaving the site.

### Added
- Choose one cinema on the film screen. The days, the opening day, the summary and the times are then
  for that cinema alone.
- A Rare seats row at the top of the film list: up to five sessions that still have two good seats
  together when few sessions like them do. Each card says why, such as "Good pair left in 3 of 29", and
  opens the seat map for two. With nothing rare to show, there is no row.
- The page address keeps your film, cinema, day, party, sort, minimum score and open seat map, so a
  reload or a shared link opens the same view. Copy link is on the film screen and on the phone seat map.
- If a link points to something that has gone, such as a past day or a session that has started, the
  page opens the nearest view and says what changed.
- A "?" at the top of the page explains how scores work and shows what's new.

### Changed
- A score now needs both a good row and a place near the middle, so a good row no longer makes up for a
  seat by the wall. Expect different scores from before. Only in very small rooms can a front-row or end
  seat still score well.
- A group's score is now its worst seat, not the average.
- Free seats with a low score are empty outlines on the seat map. Sold seats stay filled and hatched.
- When no good single seat is left, the line above the map names the best one still free.
- Going back closes the seat map, then the film.
- Turning a phone keeps the suggested seats in view.
- Scores in Search another cinema have a colour for each of the five steps, including low ones.

### Fixed
- Free wheelchair and carer spaces at Hoyts are no longer suggested as best seats or counted in a good
  pair. The seat map shows them as set aside.

### Good to know
- Seat maps are right straight away. For a day or so after the update, some times in the list can still
  show an old score or count a Hoyts wheelchair space, until that session is next refreshed.
- For self-hosters: the refresh worker moves most cached scores to the new scoring when it starts. Save
  the database before you update, because a clean way back needs that copy. `docs/scoring.md` explains why.
- For self-hosters: alert watches keep their minimum score, but scores mean something new, so check any
  value you set yourself. `scripts/lead-time.ts` now uses 74 unless you say otherwise, not 60.

## [2.0.0] - 2026-12-24

**Pick a film and see it at every covered chain together: one day at a time, one row per cinema.** On a
phone, choosing a time opens its seat map on the full screen, with Book at the bottom.

### Added
- One card per film. Event, Hoyts and Reading sessions appear together, even when the chains spell the
  title differently, and search finds a film by any chain's spelling.
- The film list names the cinemas it covers. "Search another cinema" asks a chain directly, so it also
  works for Village and for cinemas the list does not cover, even when the film list cannot load.
- A line above the seat map names the best seat, or the best seats together for your party, or says
  there are none.
- If a chain fails to load, the page names it, so missing sessions are not mistaken for no seats.

### Changed
- Each cinema's row starts with its best session for the sort you chose, then lists the day's other
  times with their scores.
- A film opens on the first day with good seats for your party, and says so when that is not today.
- Best seats puts sessions that seat your whole party together first. A score for only part of the
  party says so, such as "92 for 2 of 4". Soonest now sorts by start time alone.
- On phones and tablets the seat map fills the screen, and Close returns you to the same time in the
  list. Use Close, not your browser's back button: going back still leaves the site.
- On wide screens the seat map opens beside the list, and choosing a time no longer moves the page.
- The map outlines one best seat, or one block for a party, and opens with it in view where the room
  is too big for the screen. On a wide screen you may still need to scroll down in a tall room.
- In Plan group, pick a day and set how many are coming. Each day shows its own count.
- Minimum score is now behind More.
- New lettering that looks the same on every device, bigger buttons, days on one line that scrolls
  sideways, and no animation if your device asks for reduced motion.

### Removed
- **The Seats together screen**, with its grid of all cinemas by all dates and its format, evening and
  weekend filters. The film screen does not have those filters yet. Search another cinema still has a
  time range and a large format filter.
- The Movies, Seats together and Best seat tabs. The film list is now the start, and Best seat is
  what "Search another cinema" opens.
- Session counts on the film cards.

### Fixed
- Sessions that have already started are no longer offered on the film screen.
- Village seat maps and Book links work again after Village changed its site. Carer and wheelchair
  seats there are never suggested, and rooms that mix daybeds, recliners and standard seats show every
  row in the right place.

## [1.1.0] - 2026-12-24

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
  A content security policy blocks scripts and images from places the site does not use.
- Security problems can be reported privately through the repository's Security tab.

## [1.0.0] — 2026-07-06

First complete release: it finds the earliest date with two good seats together, checked live on
The Odyssey at IMAX Sydney, where the page and a separate command-line tool gave the same date.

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

[Unreleased]: https://github.com/miloli-git/auscinema-seatfinder/compare/v2.2.3...main
[2.2.3]: https://github.com/miloli-git/auscinema-seatfinder/compare/v2.2.2...v2.2.3
[2.2.2]: https://github.com/miloli-git/auscinema-seatfinder/compare/v2.2.1...v2.2.2
[2.2.1]: https://github.com/miloli-git/auscinema-seatfinder/compare/v2.2.0...v2.2.1
[2.2.0]: https://github.com/miloli-git/auscinema-seatfinder/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/miloli-git/auscinema-seatfinder/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/miloli-git/auscinema-seatfinder/compare/v1.1.0...v2.0.0
[1.1.0]: https://github.com/miloli-git/auscinema-seatfinder/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/miloli-git/auscinema-seatfinder/releases/tag/v1.0.0
