# Failures-first Calendars page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement
> this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Calendars page (`index.php`) show a run as a progress bar, a short live feed and a red error bin listing every failure,
with the existing grid kept behind "Show all checks" and fixed so it lines up and fits a phone.

**Architecture:** A new ES module `assets/js/failureBin.js` owns the bin (its entries, count, rendering) and a pure `describeCard()` that
reads an entry's labels from a card's place in the scaffold. `index.js` feeds it at the points where failures are *counted*, so the bin's
count equals the Failed total by construction; `wsRunner.js` gains one callback so a watchdog give-up paints and reports the cards it
abandons. Replay fills the bin from stored descriptors plus one "N more" entry. Layout changes are markup in `index.php` and CSS in
`assets/css/index.css` / `common.css`.

**Tech Stack:** PHP 8.1 + gettext, native ES modules, Bootstrap 5.3.8 (collapse, offcanvas), Font Awesome 7, Playwright (TypeScript) e2e.

**Spec:** `docs/superpowers/specs/2026-12-17-failures-first-layout-design.md`

## Global Constraints

- No change to the WebSocket protocol, `results.php`, or the stored run format.
- No new dependency or build step.
- `resources.php` keeps its layout; only the shared footer changes there.
- The bin holds exactly one entry per failure counted in the Failed total (`#failedCount`); its count always equals that badge.
- Failure messages are readable in the bin itself, never only in a hover tooltip.
- New user-facing strings go through gettext: PHP `_()`, and for JS through the config object in `layout/footer.php` (the
  `riteSelectLabel` pattern), as one `failureBinStrings` object.
- Exact strings: "Show all checks", "No reply from the server", "A reply from the server could not be read",
  "%d more failures were counted in this run but not recorded", "Show in grid", "%d failed", "%1$s / %2$s".
- CI gates: `vendor/bin/phpcs`, `npm run lint:js`, `npm run typecheck`, markdownlint, `npm run test:ci:chromium`.

## Review Focus

1. **A second run on the same page:** the bin, bar and feed must start empty again (no entries left from the run before). Test in Task 3.
2. **Switching from a replayed run back to "— Live —" or to another stored run:** the bin must show only what is on screen. Test in Task 5.
3. **A run with zero failures:** the bin stays grey, reads "0 failed", and opening it shows an empty-state line rather than nothing.
   Test in Task 2.
4. **A very long server message** (a schema error can be several hundred characters): it wraps inside the panel at 390 px, no horizontal
   scroll. Test in Task 6.
5. **"Show in grid" while the grid section and the item's accordion are both collapsed:** both open before scrolling. Test in Task 6.

---

### Task 1: Footer that never covers the page

**Files:**

- Modify: `layout/disclaimer.php` (drop `fixed-bottom`), `assets/css/common.css` (the toast comment that says the anchor "can sit over the
  fixed footer"), `index.php` and `resources.php` (`main` keeps `pb-5`; nothing else)
- Test: `e2e/footer-layout.spec.ts` (new)

**Interfaces:** Produces nothing later tasks use.

- [ ] **Step 1: Write the failing test** `the footer starts below the end of the main content` — for `/` and `/resources.php`, at
  viewports 390×844 and 1440×900: `footer.boundingBox().y >= main.boundingBox().y + main.boundingBox().height` after scrolling to the bottom,
  and `getComputedStyle(footer).position !== 'fixed'`.
- [ ] **Step 2: Run** `npx playwright test e2e/footer-layout.spec.ts --project=chromium` — expected FAIL (position is `fixed`).
- [ ] **Step 3: Implement**: remove `fixed-bottom` from the footer, keep `bg-white`, add `mt-auto py-2`; update the CSS comment to say
  toasts are anchored to the viewport and the footer is in flow.
- [ ] **Step 4: Run** the spec, then `e2e/toast-overlay.spec.ts` — expected PASS for both.
- [ ] **Step 5: Commit** `fix(layout): the disclaimer footer flows after the content instead of covering it`.

### Task 2: The failure bin module

**Files:**

- Create: `assets/js/failureBin.js`
- Test: `e2e/failure-bin.spec.ts` (new; imports the module in the page as `result-painting.spec.ts` does)

**Interfaces:**

- Produces:
  - `describeCard(card: Element): { section: string, item: string, step: string }` — `section` from the closest `.accordion-item`'s
    `[data-section-label]`, `item` from the closest `[data-item-label]`, `step` from the card's own `[data-step-label]`; any missing
    attribute yields `''`.
  - `createFailureBin({ button: Element, list: Element, strings: FailureBinStrings }): FailureBin`
  - `FailureBin` = `{ add(entry: FailureEntry): void, addUnrecorded(n: number): void, reset(): void, count(): number }`
  - `FailureEntry` = `{ phase: 'sourceData'|'calendarData'|'unitTests'|null, section: string, item: string, step: string, message: string,
    card: Element|null }`
  - `FailureBinStrings` = `{ failed: string /* "%d failed" */, unreadable: string, noReply: string, unrecorded: string, showInGrid: string,
    empty: string, unknown: string }`
- `add()` appends an entry to its section group (groups in first-seen order), updates the button text from `strings.failed`, and toggles
  the button between `btn-secondary` (0) and `btn-danger` (> 0). The button's count element has `aria-live="polite"`.
- Each entry renders item · step as a heading and the message in a `<pre class="text-wrap">`-like block (`white-space: pre-wrap;
  overflow-wrap: anywhere`), plus a "Show in grid" link only when `card` is non-null; the link dispatches a `failurebin:showcard` event on
  `document` with `detail: { card }` (Task 6 listens).
- Text is inserted with `textContent`, never `innerHTML` (messages come from the server).

- [ ] **Step 1: Write failing tests**: `a new bin reads "0 failed", is grey, and shows the empty line`; `adding two entries in two
  sections renders two groups and reads "2 failed" in red`; `addUnrecorded(3) adds one entry and the count grows by 3`;
  `reset() empties it back to 0`; `a message containing <b> is shown as text`; `describeCard reads section, item and step from data
  attributes and returns '' for missing ones`.
- [ ] **Step 2: Run** `npx playwright test e2e/failure-bin.spec.ts --project=chromium` — expected FAIL (module not found).
- [ ] **Step 3: Implement** `failureBin.js` to the interface above.
- [ ] **Step 4: Run** the spec — expected PASS; `npm run lint:js` clean.
- [ ] **Step 5: Commit** `feat: a failure bin that lists every failed step with its message`.

### Task 3: Bar, feed and bin on the page, fed by a live run

**Files:**

- Modify: `index.php` (new block after the controls row, before `#testSuiteAccordion`), `layout/footer.php` (`failureBinStrings`),
  `assets/js/wsProtocol.js` (`stepCardsHtml` emits `data-step-label` on each card), `assets/js/index.js` (templates emit
  `data-item-label` on each item column; each `.accordion-item` gets `data-section-label`; feeding; reset), `assets/css/index.css`
- Test: `e2e/failure-bin-live.spec.ts` (new; uses `installReplyingWebSocketStub` from `e2e/websocket-stub.ts`)

**Interfaces:**

- Consumes: Task 2's `createFailureBin`, `describeCard`.
- Produces in `index.php`: `#runProgress` (Bootstrap `.progress` with `role="progressbar"`, `aria-valuenow/max`), `#runProgressText`
  (`"%1$s / %2$s"`), `#runFeed` (`aria-hidden="true"`, holds at most 3 lines, newest first), `#failureBinButton` (opens
  `#failureBinPanel`, a Bootstrap offcanvas: `offcanvas-bottom` below `md`, `offcanvas-end` from `md` up, switched on `matchMedia` change).
- Feeding, in `index.js`:
  - `error` branch of `handleWebSocketMessage()`: after painting, `bin.add({ phase, ...describeCard(card), message: responseData.text,
    card })` where `card` is the element `phaseRunner.selectorFor(...)` resolves to; when none, `item`/`step` = `strings.unknown`.
  - `onAttributedFailure(frame, selector, card)`: `bin.add` with `describeCard(card)` and `frame.text`.
  - `countUnattributableFailure(message = strings.unreadable)`: gains the parameter and adds a card-less entry for the current phase.
  - Every success and failure: advance the bar to `successfulTests + failedTests` of `#total-tests-count`, and push
    `item · step ✓/✗` onto the feed.
  - `resetTestUI()` calls `bin.reset()`, zeroes the bar and clears the feed.

- [ ] **Step 1: Write failing tests**: `a failing step appears in the bin with the server's message`; `after a run with one error frame
  and one unparseable frame the bin reads 2 failed and equals #failedCount`; `the progress bar ends at total / total`; `a second run
  starts with an empty bin` (Review Focus 1). Drive the stub with `answerOnly`/`deliverRawFrame` as the existing correlation specs do.
- [ ] **Step 2: Run** the spec — expected FAIL (no `#failureBinButton`).
- [ ] **Step 3: Implement** the markup, the data attributes and the feeding above.
- [ ] **Step 4: Run** the spec plus `calendars-correlation`, `result-painting`, `scaffold-advertised-steps` — expected PASS.
- [ ] **Step 5: Commit** `feat: progress bar, live feed and failure bin on the Calendars page`.

### Task 4: The watchdog paints and reports the cards it abandons

**Files:**

- Modify: `assets/js/wsRunner.js` (`giveUpOnOutstandingRequests`, options doc), `assets/js/index.js` (pass the callback)
- Test: extend `e2e/failure-bin-live.spec.ts`

**Interfaces:**

- New option `onAbandonedCard(card: Element, selector: string): void` on `createPhaseRunner`. In the give-up loop, for each unpainted step
  whose card is found: `paintCard(card, false, strings.noReply)` is done by the runner, then `onAbandonedCard(card, selector)`; steps whose
  card is not found still call `onUnattributableFailure()`. Each abandoned step is counted once, either way.
- `index.js`'s `onAbandonedCard` records it with `resultCollector.record(phaseForState(), { type: 'error', text: strings.noReply }, selector)`,
  counts it through `countUnattributableFailure(strings.noReply)`'s arithmetic **without** adding a card-less entry, and adds a carded entry.

- [ ] **Step 1: Write failing test** `a watchdog give-up paints its waiting cards red with "No reply from the server" and lists each in
  the bin`: use `stopAfterStep: 'exists'`, then call the exported `giveUpOnOutstandingRequests()`; assert red cards count == bin count ==
  `#failedCount`.
- [ ] **Step 2: Run** — expected FAIL (cards stay `bg-info`).
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** the spec and all specs that mention the watchdog (`grep -l giveUp e2e/`) — expected PASS.
- [ ] **Step 5: Commit** `feat: a step the server never answered is painted red and listed in the bin`.

### Task 5: Saved runs fill the bin

**Files:**

- Modify: `assets/js/index.js` (`replayCalendarsRun`, `returnToLiveView`)
- Test: extend `e2e/results-replay.spec.ts` (uses `e2e/storedRuns.ts` fixtures; add one fixture whose `counts.failed` exceeds its `error`
  descriptors and has one `selector: null` descriptor)

**Interfaces:** Consumes Task 2's `add`, `addUnrecorded`, `reset`; Task 3's bar.

- Replay: `bin.reset()`, then one `add` per stored `error` descriptor (with `describeCard` of the card its selector finds, else phase +
  stored message and `strings.unknown`), then `addUnrecorded(run.counts.failed - errorDescriptors)` when positive. Bar set to total/total,
  feed empty. `returnToLiveView()` resets the bin.

- [ ] **Step 1: Write failing tests** `a replayed run lists its stored failures`; `a replayed run with unrecorded failures shows the
  "N more" entry and its bin equals #failedCount`; `returning to Live empties the bin` (Review Focus 2).
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** `results-replay`, `replay-controls`, `past-runs-auth` — expected PASS.
- [ ] **Step 5: Commit** `feat: a saved run opens into its failure bin`.

### Task 6: "Show all checks" and a grid that lines up and fits a phone

**Files:**

- Modify: `index.php` (wrap `#testSuiteAccordion` in a collapse `#allChecks` with a toggle button "Show all checks"), `assets/js/index.js`
  (drop `col-1` and the `offset-1` / `idx % 11` / `idx % 10` / `idy % 11` arithmetic from the three templates; open `#allChecks` on load
  when `matchMedia('(min-width: 768px)')` matches; listen for `failurebin:showcard`), `assets/css/common.css`, `assets/css/index.css`
- Test: `e2e/grid-layout.spec.ts` (new)

**Interfaces:** Consumes Task 2's `failurebin:showcard` event.

- Grid: each section container becomes a CSS grid, `grid-template-columns: repeat(auto-fill, minmax(7rem, 1fr))`; each item column is
  `display: grid; grid-row: span 5; grid-template-rows: subgrid` (label row + up to four step rows), so labels and steps of one grid line
  share rows whatever each item's step count. This replaces the flex rule on `.sourcedata-tests > div`; `.resourcedata-tests` keeps its
  current rule.
- `failurebin:showcard`: show `#allChecks` and the card's `.accordion-collapse` (Bootstrap `Collapse.getOrCreateInstance(...).show()`),
  then `card.scrollIntoView({ block: 'center' })` and add a `card-highlight` class for 2 s.

- [ ] **Step 1: Write failing tests**: `at 390 px the grid is closed and the page has no horizontal scroll`
  (`document.documentElement.scrollWidth <= innerWidth`, with a 400-character message in the bin opened — Review Focus 4); `at 1440 px
  the grid is open`; `the first step cards of one grid line share the same top` (an item with 4 steps beside one with 3);
  `"Show in grid" opens the grid and the item's section and scrolls the card into view` (Review Focus 5).
- [ ] **Step 2: Run** — expected FAIL.
- [ ] **Step 3: Implement** as above.
- [ ] **Step 4: Run** the spec and `scaffold-advertised-steps`, `rite-selection`, `calendars-correlation` — expected PASS.
- [ ] **Step 5: Commit** `feat: show all checks on demand, in a grid that lines up and fits a phone`.

### Task 7: Finish

- [ ] **Step 1:** `vendor/bin/phpcs`, `npm run lint:js`, `npm run typecheck`, `npx --yes markdownlint-cli "**/*.md" --ignore node_modules
  --ignore vendor` — all clean.
- [ ] **Step 2:** `npm run test:ci:chromium` — all pass.
- [ ] **Step 3:** Screenshots of `/` at 390×844 and 1440×900, before a run, during one (stub) and with the bin open; send them to the
  maintainer.
- [ ] **Step 4:** Regenerate the `.pot` the repository's way if it keeps one in `i18n/`, then push the branch and open the PR against `main`.
