# Seat scoring

Every free seat gets a score from 0 to 100 for how much you would want to sit there, from its place in
the room. The code is `scorePosition` in `packages/core/src/scoring.ts`.

`score = 100 x depth x side`

Both parts run from 0 to 1 and are multiplied, so a good row cannot rescue an edge seat and a centre
seat cannot rescue the front row. Each part is nearly flat close to the ideal, is worth a half at the
half distance, and falls steeply after it: `1 / (1 + (distance / half distance)^4)`.

| Part | Ideal | Half distance | Never less than |
|---|---|---|---|
| Depth, towards the screen | 65% of the way back | half the depth of the room | 1.5 rows |
| Depth, towards the back wall | 65% of the way back | 43% of the depth of the room | 1.5 rows |
| Side | the middle | 55% of the way from the middle to the wall | 3.5 seats |

The floors keep small rooms sensible: in a six-seat row every seat is close to the middle.

What that gives in a wide room:

| Seat | Score |
|---|---|
| Best row, middle third | 88 or more |
| Best row, halfway to the wall | 59 |
| Best row, outer quarter | 22 or less |
| Centre of the front row | 26 |
| Centre of the back row | 70 |

## Which middle

No chain says where the screen is. A row that is shifted or cut short has its own middle, which may not
be the middle of the room. The side is measured against both, and the worse one counts, so a good seat is
near the middle of each. Rows and columns come from the real seats only, never from aisles.

Hoyts sends the order of its seats and gaps, not positions. Every row in the saved Hoyts maps fills the
same grid, so the order works as a position, but the page still marks those maps as approximate.

## Limits on a score

- A seat that is not free, or that the preference rules out (`allowedAreaKinds`, `avoidPaired`), scores 0.
- Front section seats are capped at 45. The chain sells them as a poorer view.
- `targetDepth` moves the ideal row. `depthWeight` and `centralityWeight` change how much each part counts;
  0 ignores that part.

## Seats together

A block of seats is worth its poorest seat, so good seats cannot hide an edge one. `minScore` on a block
is that score. `avgScore` only breaks ties.

## The steps

| Score | Step | Used for |
|---|---|---|
| 88 | Elite | the middle third of the best row |
| 74 | Great | the default minimum: what counts as a good seat, a good time and a good day |
| 58 | Good | the lowest seat that is outlined as the best pick |
| 40 | OK | the lowest seat drawn in colour |
| under 40 | Weak | drawn as an empty outline |

74 is `DEFAULT_MIN_SCORE` in core, used by the API, the watch seed and `scripts/lead-time.ts`. The page has
its own copy in `apps/web/src/format.ts`, and a test keeps the two equal. The other steps live only there.

## Changing the curve

The cache stores scores, so raise `SCORE_VERSION` with the curve. `session_seats.score_version` records
which curve wrote a score. `packages/ingester/src/rescore.ts` moves cached scores from the first curve to
this one without asking a chain. It knows only the first curve, so a later change needs its own way over.
