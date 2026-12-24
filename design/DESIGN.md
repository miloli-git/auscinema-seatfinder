---
house-floors: yes
surface: phone
visibility: shared
exceptions: none
---

# Seat Finder design

A white page, black type, one berry accent, a header in the cinema chain's red, and a dark auditorium
where the best seats glow. The values live in the `:root` block of
[`apps/web/src/styles.css`](../apps/web/src/styles.css). That file is the only copy: change a value
there, and change this page when a rule changes.

`house-floors` means the shared accessibility, motion, metadata and layout minimums apply. The ones
that shape this app are listed under [Floors](#floors). The look is Seat Finder's own.

## Colour

| Part | Tokens | Rule |
|---|---|---|
| Page | `--paper` `#ffffff`, `--cloud` `#f7f7f7` | White page. Cloud for controls and quiet panels |
| Text | `--ink` `#000000`, `--ink-2` `#333333`, `--muted` `#666666` | Reading, second line, labels |
| Lines | `--line`, `--line-2` | Black at 10% and 18%. No solid hex on a border |
| Selected | `--berry` `#a8133a`, with `--blush` `#f6e3e6` behind a selected card | Berry marks the selected item and nothing else. Links, focus, values and scores are not berry |
| Highlight | `--accent` `#ffaa18` | Primary button hover, premium format tags |
| Chain | `--chain-event` `#d61023`, `--chain-hoyts` `#cd242c`, `--chain-reading` `#e03131`, `--chain-village` `#e5181f` | Seat map header and its Book button. White text reaches 4.5:1 on each |
| Auditorium | `--pit` `#14171a`, `--pit-text`, `--pit-muted` | The only dark area: screen, seats and legend |
| Poster captions | `--block-*` | One colour per film, always the same one. White text, black on mustard |

### Seat ramp

Five steps, warm and brighter as the seat gets better. The score comes from the server; the page only
picks the step.

| Step | On the dark map | On the white page |
|---|---|---|
| Elite | `#ffdf66`, wide glow | `#7c1d1d` |
| Great | `#ff9e4d`, glow | `#c23f3f` |
| Good | `#d95f3b`, faint glow | `#f2a0a0` |
| OK | `#9c5030` | `#f6e3e6` |
| Weak | `#755551`, outline only | `#f7f7f7` |

- Weak seats can be booked but are not worth choosing: an empty outline, where a sold seat is filled and
  hatched. The outline must stay visible: at least 2.68:1 on the room and 2.13:1 against a sold seat. `apps/web/src/ramp.test.ts` checks both.
- A sold seat is grey with a diagonal hatch, never red, so it does not depend on colour. Seats set aside,
  such as for carers, look the same, and the legend says so.
- Paired seats, such as couples seats, have an amber inner ring. On a weak seat the ring is a faint
  brown, so it does not stand out more than a better seat.
- One pick is outlined in white: the best seat for one person, or the best block for a party, never
  both. The line above the screen names the seats. A search of another cinema outlines as many single
  seats as its form asks for.
- The top step on white is maroon, not berry, so a high score never looks selected.

## Type

| Use | Font | Weights |
|---|---|---|
| Headings, times, scores, main buttons | Jost | 600 to 800 |
| Everything else | Hanken Grotesk | 400 to 700 |

- Both are variable fonts under the SIL Open Font License, served by the site itself from
  [`apps/web/src/fonts`](../apps/web/src/fonts), with their licences beside them. They are cut down to
  Latin letters, about 24 KB each. Other scripts use the system font.
- The heading font is preloaded. Resized system fonts hold the space until both arrive, so the page
  does not jump.
- Sizes: 12 labels, 14 controls, 16 body, 20, 25. At 560px and below, controls are 15 and body is 17.
- Fields use the body size, because iOS zooms the page for anything under 16.

## Layout

- One column on phones. The page never scrolls sideways at 360px; the seat map and the day strip
  scroll inside their own box.
- Day strips stay on one scrolling line.
- The film screen shows one day, with one row per cinema: its best session under the chosen sort, then
  the other times by the clock. Each time carries its format and score. A dashed score such as "80 for
  2 of 4" is for a smaller block than the party, and a dash means no good seats. On phones the other times scroll
  on one line. From 980px they wrap, and the seat map sits beside the cinemas.
- The cinema picker sits under the summary, on the line of Copy link and More, right above the days it
  changes. With a cinema chosen, the summary names it, and the days, times and messages are for it alone.
- Below 980px a chosen time opens its seats in a full-screen dialog. Close and Escape return to where the
  session was chosen, on the film screen or on the film list, and so does going back. From 980px
  choosing a time never moves the page, so in a short window the map may start partly below it.
- There Book is fixed to the bottom, with the session it books. Wider screens have it in the header.
- The whole room fits the width. Seat tiles are 22px at most, wider for recliners and daybeds, and never
  under 7px: a wider room scrolls sideways inside the map and opens centred on the pick. A
  room taller than its box opens scrolled to the pick, and the line that names it stays above the map.
  Seats are a picture, not buttons.
- The address holds the view, as [`docs/links.md`](../docs/links.md) sets out. A film and a seat map are
  steps back; settings are not. "Copy link" sits by the film's summary, and in the dialog, which covers it.
- A link that cannot be followed exactly opens the nearest view, and a quiet panel says what changed.
- "?" in the header opens the help: how scores work, and what's new. The scores page fits one screen at
  360x740. On an approximate seat map the chip opens it too, because on phones that map covers the header.
- There are no tabs. The film list is the one way in. Under its search box are the covered cinemas, one
  choice in a row that scrolls sideways on phones, then the party. IMAX comes first, so it is in sight at
  360px. "Search another cinema" is a plain link, so it does not look like one more choice.
- With a cinema chosen, the list shows its films, those with good seats first. Each has its next five
  sessions with good seats, with day, time, format and score. A film that is alone there gets a large
  poster and twelve. The film screen then names that cinema under the title, with "See all cinemas".

## Floors

- Every control is at least 44px tall (`--tap`).
- The focus ring is black with a white gap, so it shows on white, red and the dark map.
- State is never colour alone: selected items also change weight or fill and say so to a screen reader,
  and date cells differ by border and label.
- Motion is limited to short colour changes and a 2px lift on posters, and is off for people who ask for
  reduced motion. No `will-change`, no scroll listeners.
- Gradients name their colour space (`in oklab`). The sold hatch has hard stops and does not need one.
- Status text is honest: old, unmatched or uncovered data never reads as "no seats".

## History

The look grew from Direction G in [the seven explorations](iterations/README.md).
[`mock-v1.html`](mock-v1.html) is the first, dark version, kept as a record.
