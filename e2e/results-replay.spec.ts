import { test, expect } from '@playwright/test';
import { seedStoredRun, removeSeededRuns, waitPastSeededSecond } from './storedRuns';
import { dropStubRoutes, installReplyingWebSocketStub } from './websocket-stub';

// Seeded run files are stored in the real results/ directory, which real users
// browse via the "Past Runs" dropdown — clean them up so e2e fixtures don't
// pollute the UI (they look like broken partial runs when replayed).
test.afterAll(removeSeededRuns);
test.afterEach(dropStubRoutes);

test('replays a stored calendars run onto the dashboard', async ({ page, request }) => {
    // Seed a small run with mixed statuses across all three phases.
    // scaffold.years = [1970] is intentionally different from the live page's global Years array
    // (~80 entries, 1970..currentYear+25). Under the old code, calDataTestTemplate used
    // Years.length (≈80) instead of cfg.years.length (1) to compute the year index, so the
    // rendered class was .year-<maxYear> while buildScaffolding queried .year-1970 → null →
    // TypeError crash. The calendar-data assertion below directly exercises that cross-year path.
    // No `timestamp` here: seedStoredRun() writes the fixture straight into results/, so the
    // 50-per-type retention cap in results.php never sees it (issue #65).
    const run = {
        schemaVersion: 1,
        runType: 'calendars',
        calendar: 'VA',
        calendarCategory: 'nationalcalendar',
        responseType: 'JSON',
        duration: 1000,
        counts: { successful: 3, failed: 1 },
        timings: { sourceData: 500, calendarData: 400, unitTests: 100 },
        scaffold: {
            sourceDataChecks: [
                { validate: 'proprium-de-sanctis-1970', sourceFile: 'EDITIO_TYPICA_1970', category: 'sourceDataCheck' },
                { validate: 'proprium-de-sanctis-2002', sourceFile: 'EDITIO_TYPICA_2002', category: 'sourceDataCheck' },
            ],
            years: [1970],
            unitTests: [
                { name: 'TestSeedReplay', description: 'seeded unit test', assertions: [{ year: 1970, assertion: 'seeded assertion', expected_value: null }] },
            ],
        },
        sourceDataResults: [
            { id: '.proprium-de-sanctis-1970.step-exists', selector: '.proprium-de-sanctis-1970.step-exists', status: 'success', message: null, test: null },
            { id: '.proprium-de-sanctis-2002.step-parses', selector: '.proprium-de-sanctis-2002.step-parses', status: 'error', message: 'seeded failure', test: null },
        ],
        calendarDataResults: [{ id: '.step-exists.calendar-va.year-1970', selector: '.step-exists.calendar-va.year-1970', status: 'success', message: null, test: null }],
        unitTestResults: [{ id: '.testseedreplay.year-1970.step-test-validates', selector: '.TestSeedReplay.year-1970.step-test-validates', status: 'success', message: null, test: 'TestSeedReplay' }],
    };
    const file = await seedStoredRun(request, run);

    await page.goto('/');
    await page.waitForSelector('#pastRunsSelect');
    // Wait for the live scaffold to finish building (setupPage runs after async
    // metadata fetches); selecting a past run earlier would let setupPage's
    // rebuild clobber the replayed counters afterwards.
    await page.waitForSelector('.sourcedata-tests > div');
    await page.selectOption('#pastRunsSelect', file);

    // Global counters come from the stored counts
    await expect(page.locator('#successfulCount')).toHaveText('3');
    await expect(page.locator('#failedCount')).toHaveText('1');
    // Per-phase Successful/Failed badges must be derived from the stored descriptors
    await expect(page.locator('#successfulSourceDataTestsCount')).toHaveText('1');
    await expect(page.locator('#failedSourceDataTestsCount')).toHaveText('1');
    await expect(page.locator('#successfulCalendarDataTestsCount')).toHaveText('1');
    await expect(page.locator('#failedCalendarDataTestsCount')).toHaveText('0');
    await expect(page.locator('#successfulUnitTestsCount')).toHaveText('1');
    await expect(page.locator('#failedUnitTestsCount')).toHaveText('0');
    // Per-unit-test badge (accordion header) for the seeded test
    await expect(page.locator('#successfultestseedreplayTestsCount')).toHaveText('1');
    // Totals: 2 source checks × 3 cards + 1 year × 3 cards + 1 assertion card = 10
    await expect(page.locator('#total-tests-count')).toHaveText('10');
    // The calendar-data `exists`-step card for year 1970 must be green (bg-success),
    // proving the fix: cfg.years=[1970] drove the render so .year-1970 was found in the DOM.
    await expect(page.locator('.step-exists.calendar-va.year-1970')).toHaveClass(/bg-success/);
    // The failed source-data card carries the stored error message as a tooltip
    await expect(page.locator('.proprium-de-sanctis-2002.step-parses .error-tooltip')).toHaveCount(1);
    await expect(page.locator('#startTestRunnerBtn')).toBeDisabled();
});

test('rebuilds a live scaffold when returning to "— Live —" after a replay', async ({ page, request }) => {
    // Seed a run for Italy (1 sourceDataCheck) — deliberately smaller than any live scaffold, so
    // "the replayed cards are still on screen" is distinguishable from "a live scaffold was rebuilt".
    //
    // **Which** live scaffold changed with the replay-control sync, and this test changed with it.
    // It used to assert the General Roman one, because a replay left the controls alone and
    // returning to Live re-derived state from the untouched selects. `syncControlsToStoredRun()`
    // now points them at the run being shown, so leaving a replay lands on that run's calendar —
    // the deliberate consequence of having the controls describe what is on screen, and the reason
    // nothing stashes a pre-replay selection. What the test is really about is unchanged: the
    // replayed scaffold must be replaced by a live one built from the controls, not left standing.
    //
    // Counts stay measured rather than written down. The live General Roman figure was once
    // hardcoded to 11 and #61 part 2 moved it to 22; pinning a number here only ever bought a
    // second place to edit whenever coverage changed.
    // As above, the timestamp is supplied by seedStoredRun() rather than hardcoded.
    const run = {
        schemaVersion: 1,
        runType: 'calendars',
        calendar: 'IT',
        calendarCategory: 'nationalcalendar',
        responseType: 'JSON',
        duration: 500,
        counts: { successful: 0, failed: 0 },
        timings: { sourceData: 0, calendarData: 0, unitTests: 0 },
        scaffold: {
            sourceDataChecks: [{ validate: 'national-calendar-IT', sourceFile: 'IT', category: 'sourceDataCheck' }],
            years: [],
            unitTests: [],
        },
        sourceDataResults: [],
        calendarDataResults: [],
        unitTestResults: [],
    };
    const file = await seedStoredRun(request, run);

    await page.goto('/');
    await page.waitForSelector('#pastRunsSelect');
    // Wait for live scaffold to be built before replaying (avoids a race where setupPage()
    // fires after selectOption and clobbers the replayed state before we can check it).
    await page.waitForSelector('.sourcedata-tests > div');
    const liveCheckCount = await page.locator('.sourcedata-tests > div').count();
    // Guard the guard: a live scaffold of 1 would make the assertions below indistinguishable from
    // the replayed state, and the test would pass without restoring anything.
    expect(liveCheckCount).toBeGreaterThan(1);

    // Replay the IT run — scaffold should now show 1 source-data check
    await page.selectOption('#pastRunsSelect', file);
    await expect(page.locator('.sourcedata-tests > div')).toHaveCount(1);

    // The controls describe the run while it is on screen, and are inert for as long as it is.
    await expect(page.locator('#APICalendarSelect')).toHaveValue('IT');
    await expect(page.locator('#APICalendarSelect')).toBeDisabled();
    await expect(page.locator('#riteSelect')).toBeDisabled();
    await expect(page.locator('#APIResponseSelect')).toBeDisabled();

    // Return to "— Live —" — resyncLiveStateFromDom() must rebuild a live scaffold from the controls
    await page.selectOption('#pastRunsSelect', '');
    // Rebuilt, not left standing: the replayed scaffold was 1 check and every live one is larger.
    // The exact figure is Italy's live coverage, which is not this test's subject.
    await expect
        .poll(() => page.locator('.sourcedata-tests > div').count(), { timeout: 30_000 })
        .toBeGreaterThan(1);
    // Italy, because that is what the controls now read — not the General Roman calendar this
    // assertion named before the sync landed.
    await expect(page.locator('#APICalendarSelect')).toHaveValue('IT');
    await expect(page.locator('.currentSelectedCalendar').first()).toContainText('IT');
    // And handed back, since this user may run tests.
    await expect(page.locator('#APICalendarSelect')).toBeEnabled();
    await expect(page.locator('#riteSelect')).toBeEnabled();
    await expect(page.locator('#APIResponseSelect')).toBeEnabled();
});

/**
 * A stored calendars run with two source-data checks and one year, so its total is 2 × 3 + 3 = 9
 * cards. `failed` failures are counted; the `error` descriptors given are all that were recorded.
 */
const runWithFailures = (failed: number, errors: Array<{ selector: string | null; message: string }>) => ({
    schemaVersion: 1,
    runType: 'calendars',
    calendar: 'VA',
    calendarCategory: 'nationalcalendar',
    responseType: 'JSON',
    duration: 1000,
    counts: { successful: 1, failed },
    timings: { sourceData: 500, calendarData: 400, unitTests: 100 },
    scaffold: {
        sourceDataChecks: [
            { validate: 'proprium-de-sanctis-1970', sourceFile: 'EDITIO_TYPICA_1970', category: 'sourceDataCheck' },
            { validate: 'proprium-de-sanctis-2002', sourceFile: 'EDITIO_TYPICA_2002', category: 'sourceDataCheck' },
        ],
        years: [1970],
        unitTests: [],
    },
    sourceDataResults: [
        { id: '.proprium-de-sanctis-1970.step-exists', selector: '.proprium-de-sanctis-1970.step-exists', status: 'success', message: null, test: null },
        ...errors.map((e, i) => ({ id: e.selector ?? `unaddressed-${i}`, selector: e.selector, status: 'error', message: e.message, test: null })),
    ],
    calendarDataResults: [],
    unitTestResults: [],
});

const replay = async (page: import('@playwright/test').Page, file: string): Promise<void> => {
    await page.goto('/');
    await page.waitForSelector('#pastRunsSelect');
    await page.waitForSelector('.sourcedata-tests > div');
    await page.selectOption('#pastRunsSelect', file);
};

test('a replayed run lists its stored failures', async ({ page, request }) => {
    const file = await seedStoredRun(request, runWithFailures(1, [
        { selector: '.proprium-de-sanctis-2002.step-parses', message: 'seeded parse failure' },
    ]));
    await replay(page, file);

    await expect(page.locator('#failedCount')).toHaveText('1');
    await expect(page.locator('#failureBinCount')).toHaveText('1 failed');
    await expect(page.locator('#failureBinButton')).toHaveClass(/btn-danger/);
    const list = page.locator('#failureBinList');
    await expect(list).toContainText('seeded parse failure');
    // Found its card, so it carries the card's labels and a way back to it.
    await expect(list).toContainText('proprium-de-sanctis-2002 · parses');
    await expect(list.locator('a', { hasText: 'Show in grid' })).toHaveCount(1);
    await expect(list.locator('[data-section]')).toHaveAttribute('data-section', 'VALIDATE SOURCE DATA');
    // The bar is full and the feed stays empty: a saved run is finished, not running.
    await expect(page.locator('#total-tests-count')).toHaveText('9');
    await expect(page.locator('#runProgressText')).toHaveText('9 / 9');
    await expect(page.locator('#runProgress')).toHaveAttribute('aria-valuenow', '9');
    await expect(page.locator('#runProgress')).toHaveAttribute('aria-valuemax', '9');
    await expect(page.locator('#runFeed > li')).toHaveCount(0);
});

test('a replayed run with unrecorded failures shows the "N more" entry and its bin equals #failedCount', async ({ page, request }) => {
    // Four counted, two recorded — one of them with no selector, as cardless failures were stored.
    const file = await seedStoredRun(request, runWithFailures(4, [
        { selector: '.proprium-de-sanctis-2002.step-parses', message: 'seeded parse failure' },
        { selector: null, message: 'seeded cardless failure' },
    ]));
    await replay(page, file);

    await expect(page.locator('#failedCount')).toHaveText('4');
    const failedCount = (await page.locator('#failedCount').textContent())?.trim();
    await expect(page.locator('#failureBinCount')).toHaveText(`${failedCount} failed`);
    const list = page.locator('#failureBinList');
    await expect(list).toContainText('seeded parse failure');
    // No card: its phase and stored message, with "unknown" for what a card would have told.
    await expect(list).toContainText('seeded cardless failure');
    await expect(list).toContainText('unknown · unknown');
    await expect(list.locator('a', { hasText: 'Show in grid' })).toHaveCount(1);
    await expect(list).toContainText('2 more failures were counted in this run but not recorded');
    await expect(page.locator('#runProgressText')).toHaveText('9 / 9');
});

test('returning to Live empties the bin', async ({ page, request }) => {
    const file = await seedStoredRun(request, runWithFailures(3, [
        { selector: '.proprium-de-sanctis-2002.step-parses', message: 'seeded parse failure' },
    ]));
    await replay(page, file);
    await expect(page.locator('#failureBinCount')).toHaveText('3 failed');

    await page.selectOption('#pastRunsSelect', '');
    await expect(page.locator('#failureBinCount')).toHaveText('0 failed');
    await expect(page.locator('#failureBinButton')).toHaveClass(/btn-secondary/);
    await expect(page.locator('#failureBinList')).not.toContainText('seeded parse failure');
    await expect(page.locator('#failureBinList')).toContainText('No failures.');
});

test('one unrecorded failure reads in the singular', async ({ page, request }) => {
    const file = await seedStoredRun(request, runWithFailures(2, [
        { selector: '.proprium-de-sanctis-2002.step-parses', message: 'seeded parse failure' },
    ]));
    await replay(page, file);

    await expect(page.locator('#failureBinCount')).toHaveText('2 failed');
    await expect(page.locator('#failureBinList')).toContainText('1 more failure was counted in this run but not recorded');
});

test('a replay after a live run shows the stored run alone: an empty feed and only its failures', async ({ page, request }) => {
    const file = await seedStoredRun(request, runWithFailures(1, [
        { selector: '.proprium-de-sanctis-2002.step-parses', message: 'seeded parse failure' },
    ]));
    // The live run's save must not land in the seeded run's second and overwrite it.
    await waitPastSeededSecond(file);
    await installReplyingWebSocketStub(page);
    // The live run's first `validates` reply fails, so its bin has an entry the replay must not keep.
    await page.addInitScript(() => {
        type Frame = { type?: string; step?: string; status?: string; text?: string };
        type StubCtor = new (url: string) => { deliver(frame: Frame): void };
        const w = window as unknown as { WebSocket: StubCtor };
        const Base = w.WebSocket;
        let injected = false;
        w.WebSocket = class extends Base {
            deliver(frame: Frame): void {
                if (!injected && frame.type === 'success' && frame.step === 'validates') {
                    injected = true;
                    super.deliver({ ...frame, type: 'error', status: 'fail', text: 'live run failure' });
                    return;
                }
                super.deliver(frame);
            }
        } as StubCtor;
    });
    await page.goto('/');
    const startBtn = page.locator('#startTestRunnerBtn');
    await expect(startBtn).toBeEnabled({ timeout: 20000 });
    await startBtn.click();
    await expect(page.locator('#startTestRunnerBtnLbl')).toHaveText('Tests Complete', { timeout: 60000 });
    await expect(page.locator('#runFeed > li')).toHaveCount(3);
    await expect(page.locator('#failureBinList')).toContainText('live run failure');

    await page.selectOption('#pastRunsSelect', file);
    await expect(page.locator('#failedCount')).toHaveText('1');
    await expect(page.locator('#failureBinCount')).toHaveText('1 failed');
    await expect(page.locator('#runFeed > li')).toHaveCount(0);
    await expect(page.locator('#failureBinList')).toContainText('seeded parse failure');
    await expect(page.locator('#failureBinList')).not.toContainText('live run failure');
});
