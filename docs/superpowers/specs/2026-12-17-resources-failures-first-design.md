# Failures-first Resources page — design

Short design. It extends `2026-12-17-failures-first-layout-design.md` (the Calendars page, shipped in #104) to `resources.php`; everything that
document decides about the bar, the feed, the bin and the grid holds here unless this one says otherwise.

## Intent

The Resources page has the same problem the Calendars page had: on a phone its eleven-per-row `col-1` grid is unreadable, and what a person
wants from it is to find out what failed. The user asked for "the same layout" on this page.

## Goals

- The Resources page shows a run as the Calendars page does: a progress bar, a three-line live feed, and the red failure bin whose count
  always equals `#failedCount`, opening as a bottom sheet below `md` and an end panel from `md` up, with "Show in grid".
- "Show all checks" holds the page's two sections ("API Paths", "Source data"): closed below `md`, open from `md` up, laid out with the same
  subgrid `.check-grid`.
- A saved Resources run opens into its bin, with the bar full and one "N more" entry for failures counted but not recorded.
- A step the watchdog gives up on is painted red with "No reply from the server" and gets its own bin entry, as on the Calendars page.
  (Today the Resources page leaves those cards grey and counts them only.)

## Non-goals

- No change to the WebSocket protocol, `results.php` or the stored run format.
- No change to what the Calendars page does or looks like.

## Approach (chosen by the user: share, not copy)

- **Share (chosen):** the bar/feed/announcement logic, the bin strings, stored-run bin filling and the "Show in grid" handler move out of
  `index.js` into one module both pages use; the markup into PHP partials both pages include. A larger diff that touches the Calendars page
  again, covered by its existing e2e tests; a later fix lands once.
- **Copy:** faster and leaves the Calendars page alone, but two copies to keep in step; the #106 fix showed the value of one shared path.

## Decisions

- New module `assets/js/runSummary.js`; `failureBin.js` and `wsRunner.js` stay as they are apart from what the move needs.
- Markup partials under `layout/` for the summary block (bar, feed, live region, bin button), the bin's offcanvas panel, and the
  "Show all checks" toggle; both pages include them, so ids are identical on both.
- The grid CSS (`.check-grid`, `.card-highlight`, `.failure-bin-panel`) moves from `index.css` to `common.css`, which both pages load.
- Section labels: the Resources page's two accordion items carry `data-section-label`; cells carry `data-item-label` (the path or source
  label) and step cards `data-step-label`, as on the Calendars page, so `describeCard()` works unchanged.

## Left to the builder

The module's exact function boundaries, and how each page supplies its own counters and section panels to it.
