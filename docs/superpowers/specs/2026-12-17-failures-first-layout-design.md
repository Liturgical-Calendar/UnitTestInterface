# Failures-first layout for the Calendars page

## Why

The Calendars page (`index.php`) is unusable on a phone. Every check is drawn as a `col-1` cell, eleven to a row, at
every width (`sourceDataCheckTemplate`, `calDataTestTemplate`, the per-test rows in `appendAccordionItem`), so at
390 px a column is about 30 px wide: headings break one syllable per line and the step cells are clipped. The fixed
footer also covers the grid. On desktop the grid drifts too: items with four steps and items with three share one
flow, so cells slide out from under their headings.

What a person wants from the page, on a phone above all, is **to find out what failed**. The maintainer's words: a
progress bar, with the tests scrolling out of sight below it, while the failures are collected in a red error bin
that shows the total; when the tests finish, open the bin and inspect each error.

## Goals

- A run is followed through **one progress bar** (done / total) and a **red error bin** with a running count of
  failures.
- Below the bar, the step that just finished is shown briefly and **scrolls out of sight**: a short live feed, not a
  record.
- The bin opens into a **list of failures**, one entry per failed step, naming the section (source data, calendar
  data, unit tests), the item (file, year, or test and year), the step, and the server's message in full.
- The bin can be opened **during** the run as well as after it (a decision of the design, not of the maintainer's
  words: a failure in the first seconds of a three-minute run is worth reading at once).
- The same layout at **every width**. The existing grid stays, as **"Show all checks"**: closed by default below the
  `md` breakpoint, open by default from `md` up.
- The grid's cells line up under their headings again.
- **Saved runs** (Past Runs) open into the same view: bar full, bin filled from the stored results.

## Non-goals

- `resources.php` keeps its current layout in this change (apart from the shared footer, below). It has the same grid problem; it can adopt the bar and bin
  in a follow-up once this has settled.
- No change to the WebSocket protocol, to `results.php`, or to the stored run format. The bin is built from what the
  page already receives and stores (`type`, `text`, the target cell, the phase).
- No new dependency or build step: native ES modules and Bootstrap 5, as now.

## Anti-goals

- A failure that is painted red in the grid but missing from the bin, or counted twice in it. The bin and the grid
  must agree, entry for card.
- A bin whose count disagrees with the "Failed" badges.
- A layout that hides failures behind hover: tooltips don't work on touch, so the message must be readable in the
  bin itself.

## Approaches considered

1. **This layout everywhere, the grid as an option (chosen).** One design at every width; the grid is kept as an
   overview behind a toggle and fixed. Failures-first helps on desktop too, and one layout means one thing to test in
   the Playwright checks.
2. **Phone layout only.** Below `md` the grid is replaced by bar and bin; desktop unchanged. Rejected: two layouts to
   maintain and test, and desktop keeps the drifting grid and the hover-only messages.
3. **Make the grid responsive and nothing else** (fewer columns on narrow screens). Rejected in conversation before the
   two above: it still asks the reader to scan hundreds of cells to find the red ones, which is the problem.

## Design

### Where failures come from

**The count wins.** The bin holds exactly one entry for every failure the Failed total counts, so it is fed where
failures are *counted* in `index.js` (the `type === "error"` branch of `handleWebSocketMessage()` and
`countUnattributableFailure()`), not where cards are painted. Most failures do paint a card, and their entry takes
its label from that card's place in the scaffold (section, column heading, step label; data attributes on the card
are fine), so nothing new has to be stored. The paths, and what each entry shows:

| Path                                                    | Card                                                    | Entry                                                   |
|---------------------------------------------------------|---------------------------------------------------------|---------------------------------------------------------|
| `error` frame, card found (`phaseRunner.paintResult()`) | painted red, as now                                     | section · item · step, and the server's message         |
| rejected request (`phaseRunner.handleProtocolError()`)  | each outstanding card painted red, as now               | one entry per card, with the rejection text             |
| watchdog give-up (`giveUpOnOutstandingRequests()`)      | **now painted red**, message "No reply from the server" | one entry per unanswered step, naming its card          |
| `error` frame whose card isn't registered               | none                                                    | phase and the server's message, item and step "unknown" |
| unparseable frame, unexpected `type`, handler exception | none                                                    | phase and "A reply from the server could not be read"   |

Painting the watchdog's cards red is a visible change to the grid, made on purpose: a step the server never answered
failed, and a grey card next to a Failed total that counts it is the disagreement this design removes. The give-up
already counts those steps; painting them adds no count.

**Saved runs.** The stored format is unchanged, and it does not record every failure: cardless and watchdog failures
were counted in `run.counts.failed` but never written as descriptors, and some `error` descriptors have
`selector: null`. So on replay the bin lists every stored `error` descriptor (with its card's labels when the
selector finds one, otherwise its phase and stored message), and when `run.counts.failed` is larger than the number
of those, one last entry says "N more failures were counted in this run but not recorded". The bin's count shows
`run.counts.failed`, so it still equals the Failed badge.

### The view

```text
[Rite ▾] [Calendar ▾] [Format ▾] [Past runs ▾]   [Run Tests]
█████████████░░░░░░░░░  3,412 / 5,060   ⏱ 1:42
✓ 3,408 passed                ┌──────────────────────┐
                              │ ✗ 4 failed        ▸  │   ← the bin, red when > 0
                              └──────────────────────┘
  Europe lectionary · validates ✓                      ← live feed: the last few steps,
  MaryMotherChurchTest · 2016 ✓                          each fading as the next arrives
[ Show all checks ▸ ]                                   ← the existing grid, fixed
```

- **Progress bar:** done / total, where the total is the card count the page already computes
  (`total-tests-count`). The three per-section badge rows stay inside "Show all checks"; the top row shows the
  overall figures only.
- **Live feed:** the last three finished steps, newest on top, each line fading out. It is decoration: it is not
  announced to screen readers (`aria-hidden`), while the bar and the bin count are (`aria-live="polite"`, throttled
  so a screen reader isn't flooded).
- **The bin:** a button showing the failure count; grey with "0 failed" while there are none, red from the first
  failure. Opening it shows the list in a Bootstrap offcanvas panel from the bottom on a phone and from the right on
  desktop, so the bar stays in view. Entries are grouped by section, in the order they arrived; each shows item,
  step and the full message, and has a "Show in grid" link that opens the grid, scrolls to the card and highlights it.
- **Saved runs:** replaying fills the bar to its total and the bin from the stored descriptors; the feed stays empty.
- **Footer:** no longer fixed, on every page: `layout/disclaimer.php` drops `fixed-bottom` and sits after the
  content, so it can't cover anything. A fixed disclaimer over content is a fault on `resources.php` too, and a
  per-page switch would keep it there. The toast comment in `assets/css/common.css` that assumes a fixed footer is
  updated, and the resources e2e specs are re-run.

### The grid ("Show all checks")

- A collapsible section after the bin, closed by default below `md` and open from `md` up. The choice is not
  remembered between visits.
- Cell widths become responsive instead of `col-1` at every size (`row-cols-*` on the container, so the offset
  arithmetic `idx % 11` goes away), and each item's steps are one column of cells under its own heading, so an item
  with four steps and one with three no longer push each other out of line.
- The failure message stays in the cell's tooltip on desktop; the bin is where it is read on touch.

## Constraints

- PHP 8.1+, PSR-12 (`vendor/bin/phpcs`), ESLint, markdownlint and Playwright are the four CI checks. The Playwright
  suite runs with a stubbed WebSocket (`e2e/websocket-stub.ts`) and no components-js symlink.
- New strings go through gettext (`_()` in PHP, the page's existing translation route in JS) so Weblate picks them up.
- Existing e2e specs that address cards in the grid (`result-painting`, `results-replay`, `calendars-correlation`,
  `replay-controls`, `scaffold-advertised-steps`) must keep passing; the grid is still in the DOM when closed.

## Left to the builder

- The exact markup and class names, the fade timing of the feed, and the throttle interval for announcements.
- How an entry reads its section, item and step labels from the scaffold (data attributes on the card are fine).
- New Playwright specs: a failing frame appears in the bin with its message; the bin count equals the Failed badge
  after a run with failures, a rejection, a watchdog give-up and an unattributable frame; a replayed run whose
  `counts.failed` exceeds its stored `error` descriptors shows the "N more failures" entry; at 390 px the grid
  is closed and nothing overflows horizontally; "Show in grid" reaches the card.
