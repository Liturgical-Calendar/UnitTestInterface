# Failures-first Resources page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement
> this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the Resources page (`resources.php`) the Calendars page's progress bar, live feed, failure bin and "Show all checks" grid, from
code and markup the two pages share.

**Architecture:** The run-summary code now inside `assets/js/index.js` moves to a new module `assets/js/runSummary.js`: the bin strings and
plural helper, the bar, feed and throttled announcement, `noteResult()`, the reset, stored-run bin filling and the `failurebin:showcard`
handler. Each page creates one summary, handing it its own counters and section panels. The markup moves into PHP partials under `layout/`
that both pages include, and the grid CSS from `index.css` to `common.css`. `resources.js` then feeds the summary where it counts, exactly as
`index.js` does.

**Tech Stack:** PHP 8.1 + gettext, native ES modules, Bootstrap 5.3.8 (collapse, offcanvas), Playwright (TypeScript) e2e.

**Spec:** `docs/superpowers/specs/2026-12-17-resources-failures-first-design.md` (extends `2026-12-17-failures-first-layout-design.md`)

## Global Constraints

- No change to the WebSocket protocol, `results.php`, or the stored run format.
- No new dependency or build step.
- The Calendars page behaves and looks exactly as before: every existing e2e spec passes unchanged, except where a task names the change.
- On both pages the bin holds exactly one entry per failure counted in `#failedCount`, and its count always equals that badge.
- Failure messages are readable in the bin itself, never only in a hover tooltip; server text is inserted as text, never as HTML.
- No new user-facing string: reuse `failureBinStrings` and the existing gettext strings ("Show all checks", "Failures", …).
- Element ids are identical on both pages: `#runProgress`, `#runProgressText`, `#runFeed`, `#runProgressAnnounce`, `#failureBinButton`,
  `#failureBinCount`, `#failureBinPanel`, `#failureBinList`, `#allChecksToggle`, `#allChecks`.
- CI gates: `vendor/bin/phpcs`, `npm run lint:js`, `npm run typecheck`, markdownlint, `npm run test:ci:chromium`.

## Review Focus

1. **A second Resources run on the same page:** bin, bar and feed start empty. Test in Task 3.
2. **A replayed Resources run, then "— Live —":** the bin shows only what is on screen. Test in Task 4.
3. **Watchdog give-up on the Resources page:** abandoned cards turn red with "No reply from the server", each with one bin entry, and the
   bin equals `#failedCount`. The existing `resources-correlation.spec.ts` test "a frame arriving after its phase was given up on paints
   nothing (#64)" asserts cards stay grey after a give-up; Task 3 updates that assertion, the only intended change to an existing spec.
4. **A source-data item with a long label at 390 px:** the grid cell wraps and the page has no horizontal scroll. Test in Task 2.
5. **The Calendars page after the extraction:** live run, replay and "Show in grid" unchanged. Covered by the existing specs in Task 1.

---

### Task 1: Extract the shared run summary, Calendars page unchanged

**Files:**

- Create: `assets/js/runSummary.js`, `layout/runSummary.php` (bar, feed, live region, bin button), `layout/failureBinPanel.php`
  (offcanvas), `layout/allChecksToggle.php` (toggle button only; each page keeps its own `#allChecks` wrapper)
- Modify: `assets/js/index.js`, `index.php`, `assets/css/index.css` → `assets/css/common.css` (move `.check-grid`, `.card-highlight`,
  `.failure-bin-panel` rules)
- Test: existing `e2e/failure-bin.spec.ts`, `failure-bin-live.spec.ts`, `results-replay.spec.ts`, `grid-layout.spec.ts`

**Interfaces:**

- Produces `createRunSummary({ strings, locale, counts, sectionPanels })` in `runSummary.js`, where `strings` is the merged bin strings,
  `counts()` returns `{ successful: number, failed: number }`, and `sectionPanels` maps a phase key to its panel selector. It returns
  `{ binStrings, pluralString, noteResult(passed, entry), reset(), renderProgress({ complete }), announceNow(), sectionLabelFor(phase),
  fillFromStoredRun(phaseDescriptors, countedFailed, cardFor) }`, where `phaseDescriptors` is `[phase, descriptors][]` and `cardFor(phase,
  selector)` returns `?Element`.
- Produces `installShowInGrid()`, the `failurebin:showcard` handler, called once per page.
- Each page still owns its counters, `countFailure()`, `binPhaseForState()` and `labelsForFrame()`.

- [ ] **Step 1: Run the four Calendars specs** on `main` to record the baseline: all pass.
- [ ] **Step 2: Move** the code and markup named above, without changing behaviour; `index.js` builds one summary and calls it where it
  called the moved functions.
- [ ] **Step 3: Run** the four specs and `e2e/footer-layout.spec.ts`: all pass unchanged. Run `lint:js`, `typecheck`, `phpcs`.
- [ ] **Step 4: Commit** `refactor: move the run summary into a module both runner pages can use`.

### Task 2: The Resources page's markup and grid

**Files:**

- Modify: `resources.php` (include the three partials; wrap the accordion in `<div id="allChecks" class="collapse">`, opened from 768 px up
  as on `index.php`; `data-section-label` on both accordion items), `assets/js/resources.js` (`resourceTemplate()` and `sourceTemplate()`
  drop `col-1`/`offset-1` and carry `data-item-label`; their step cards carry `data-step-label`; the two containers become
  `check-grid`), `assets/css/common.css` (drop the `.resourcedata-tests` / `.sourcedata-tests` fixed-width rules the grid replaces)
- Test: `e2e/grid-layout.spec.ts` (extend)

- [ ] **Step 1: Write the failing tests** for `/resources.php`: at 390×844 `#allChecks` is closed and `document.documentElement.scrollWidth
  <= 390` once opened; at 1440×900 it is open; every cell in `.resourcedata-tests` and `.sourcedata-tests` has its step cards on the same
  rows as its neighbours (same `boundingBox().y` per step row), as the Calendars test checks.
- [ ] **Step 2: Run** them: FAIL.
- [ ] **Step 3: Implement** the markup, templates and CSS.
- [ ] **Step 4: Run** the new tests and `e2e/resources-*.spec.ts`, `e2e/scaffold-advertised-steps.spec.ts`: PASS.
- [ ] **Step 5: Commit** `feat: the Resources grid behind "Show all checks", lined up and fitting a phone`.

### Task 3: The Resources live run feeds the bar, feed and bin

**Files:**

- Modify: `assets/js/resources.js` (create its summary; split `countUnattributableFailure()` into `countFailure()` plus a card-less entry;
  `noteResult()` beside every count in the success and error branches; `onAttributedFailure` and a new `onAbandonedCard` record, count and
  add one carded entry; reset the summary when a run starts and when the scaffold is rebuilt; `announceNow()` at the end of a run)
- Modify: `e2e/resources-correlation.spec.ts` (the #64 test: abandoned cards are now red, with the "No reply from the server" tooltip)
- Test: `e2e/failure-bin-live.spec.ts` (extend, or a new `e2e/resources-failure-bin.spec.ts`)

- [ ] **Step 1: Write the failing tests** on `/resources.php` with the WebSocket stub: (a) a run with rejected requests: bin count equals
  `#failedCount` and equals the red cards, each entry has "Show in grid"; (b) one unparseable frame: one card-less entry with
  "A reply from the server could not be read"; (c) a give-up: every waiting card red with "No reply from the server", one entry each;
  (d) a second run starts with "0 failed", an empty feed and the bar at 0; (e) the bar reaches `N / N` at the end.
- [ ] **Step 2: Run** them: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the new tests and every `e2e/resources-*.spec.ts`: PASS.
- [ ] **Step 5: Commit** `feat: progress bar, live feed and failure bin on the Resources page`.

### Task 4: A saved Resources run opens into its bin

**Files:**

- Modify: `assets/js/resources.js` (`replayResourcesRun()` resets the summary, fills the bin with `fillFromStoredRun()` from
  `apiPathResults` and `sourceDataResults`, draws the bar full, announces once; returning to live resets it)
- Test: `e2e/results-replay-resources.spec.ts` (extend)

- [ ] **Step 1: Write the failing tests**: replaying a stored run with two failures shows "2 failed" and two entries; a stored run whose
  `counts.failed` exceeds its recorded failures shows the "N more" entry and the bin equals `#failedCount`; then choosing "— Live —"
  shows "0 failed" and an empty bin.
- [ ] **Step 2: Run** them: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `e2e/results-replay-resources.spec.ts` and `e2e/replay-controls.spec.ts`: PASS.
- [ ] **Step 5: Commit** `feat: a saved Resources run opens into its failure bin`.

### Task 5: Finish

- [ ] **Step 1:** Full chromium suite, `phpcs`, `lint:js`, `typecheck`, markdownlint.
- [ ] **Step 2:** Screenshots of `/resources.php` at 390×844 (during a run, bin open) and 1440×900.
- [ ] **Step 3:** Push and open the PR against `main`.
