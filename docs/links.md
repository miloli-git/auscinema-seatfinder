# Links to a view

The address of a page is enough to open the same view again: the film, cinema, day, party, sort and seat map.
The film list has an address too: `/?cinema=event:96&party=2` shows what is on at one cinema, for two.
"Copy link" on the film screen and on the seat map copies it. Anything that can write a link, such as a
chat command or a QR code, can build one from this page.

```
/?film=dune-part-three&cinema=event:96&day=2026-12-27&party=3&sort=soonest&session=event:12345
```

The code is in [`apps/web/src/movies/link.ts`](../apps/web/src/movies/link.ts).

## Parameters

Everything is optional. The site leaves a value out when it is the default. `cinema`, `party` and `min` are
shared by every page, the film list included. The others need a `film`.

| Name | Value | When left out |
|---|---|---|
| `film` | The film's title in lower case, with hyphens for spaces, no punctuation, and `and` for &. Any chain's spelling of the title works too | The film list |
| `cinema` | `chain:id`, split at the first colon, with the same chains as `session`. The page then speaks for that cinema alone | All cinemas |
| `day` | `YYYY-MM-DD`, in Sydney | The first day with good seats at the cinemas shown |
| `party` | 1 to 20 people | 1 |
| `group` | Turns on Plan group. `on`, or a count for each day: `2026-12-26:6,2026-12-27:4`. Counts are 2 to 20, for up to 60 days. A day without one uses `party`, and at least 2 | Off |
| `sort` | `seats`, `screen`, `soonest` or `together` | `seats`, or `together` in Plan group |
| `min` | Minimum score, 0 to 100 | The site's usual minimum |
| `session` | `chain:id`, split at the first colon, where the chain is `event`, `hoyts`, `reading` or `village`. Opens that session's seat map, on its own day | No seat map |

`/?view=search` opens "Search another cinema". What you fill in there is not in the address. Opened from a
film, it starts with that film, party and day, and a party changed there goes back with you.
In Plan group it goes back as the count for that day, at least 2, and the other days keep theirs.

- **No chain ids for films.** They change, and each chain has its own. When a chain lists the same title
  twice, the listing with more sessions has the plain name, and the other adds its chain: `dune.hoyts`,
  then `dune.hoyts.2`. A film with no title is `untitled.hoyts`.
- **The day.** The first day with good seats moves as seats sell. The address leaves the day out until
  you choose one, and "Copy link" always adds the day on screen.
- **The seat map is live.** A link opens the same session, but the best seats may have changed.

## When a link cannot be followed

The page opens the nearest view it can and says what changed. It never repeats text from the link.

| In the link | What opens |
|---|---|
| A film that is not on the list | The film list |
| A listing that is gone, such as `dune.hoyts` | The film's main listing |
| A cinema with no sessions for the film | All cinemas |
| A cinema that the film list does not cover, with no film | The film list, with all cinemas |
| A cinema whose chain did not load | An error for that cinema, which stays chosen. No other cinema stands in for it |
| A session at another cinema than `cinema` | That session, with all cinemas |
| A day that has passed, or has no sessions | The first day with good seats |
| A session in the chain's other listing of the same title | That listing, with the seat map |
| A session that has started or is no longer listed | The same day, with no seat map |
| A session from a chain we have no data from for the film | The same day, with no seat map. It says the session could not be checked |
| A session from a chain that did not load | The film, with the session kept in the address, so a reload tries again |
| Any other value that cannot be used | The default for that value |

Unknown parameters are ignored and removed. If the film list cannot load, the address stays as it was.

## Back and forward

- Opening a film, a seat map or the search adds a step to the history. Going back closes the seat map,
  then the film. This also holds for a seat map opened by a link.
- A session opened from the film list on a phone covers the whole page, so closing it returns to the list,
  at the same place. From 980px the film stays on screen beside it, and is a step of its own.
- The cinema, party and minimum score on screen go along to the page you go back or forward to. The
  exception is a rare seats card, which sets its own cinema and a party of two: going back to the list
  brings back what the list had, unless you changed them on the way.
- Going forward to a seat map opened from the list, after choosing another cinema there, opens the film at
  that cinema with no map: the session was at the other one.
- Settings, another day and another time rewrite the current step, so going back never replays them, and
  closing the seat map keeps them. Closing it also stays on the day of its session.
