import { test, expect } from '@playwright/test';
import { installReplyingWebSocketStub, dropStubRoutes } from './websocket-stub';
import { seedStoredRun, removeSeededRuns, waitPastSeededSecond } from './storedRuns';

// Clean up seeded run files so e2e fixtures don't pollute the real Past Runs dropdown.
test.afterAll(removeSeededRuns);
test.afterEach(dropStubRoutes);

test('replays a stored resources run onto the dashboard', async ({ page, request }) => {
    // Seed a minimal resources run.
    // resourceDataChecks[0].validate = 'calendars-path' → resourceTemplate produces cards with
    // class "calendars-path step-exists" (slugify preserves the already-lowercase hyphenated string).
    // sourceDataChecks[0].validate = 'memorials-from-decrees' → sourceTemplate produces
    // "memorials-from-decrees step-exists".
    // Both selectors are stored as-is; applyResultToDom runs them through slugifySelector, which
    // is a no-op for already-lowercase selectors.
    // No `timestamp` here: seedStoredRun() writes the fixture straight into results/, so the
    // 50-per-type retention cap in results.php never sees it (issue #65).
    const run = {
        schemaVersion: 1,
        runType: 'resources',
        duration: 1500,
        counts: { successful: 1, failed: 1 },
        timings: { apiPath: 800, sourceData: 700 },
        scaffold: {
            resourceDataChecks: [
                { validate: 'calendars-path', sourceFile: 'http://localhost:8001/calendars', category: 'resourceDataCheck' }
            ],
            sourceDataChecks: [
                { validate: 'memorials-from-decrees', sourceFile: 'jsondata/sourcedata/decrees/decrees.json', category: 'sourceDataCheck' }
            ],
        },
        apiPathResults: [
            { id: '.calendars-path.step-exists', selector: '.calendars-path.step-exists', status: 'success', message: null, test: null }
        ],
        sourceDataResults: [
            { id: '.memorials-from-decrees.step-parses', selector: '.memorials-from-decrees.step-parses', status: 'error', message: 'seeded failure', test: null }
        ],
    };
    const file = await seedStoredRun(request, run);

    await page.goto('/resources.php');
    await page.waitForSelector('#pastRunsSelect');
    // Wait for the live scaffold to finish rendering (loadAsyncData + setupPage run after
    // metadata/missals/tests fetches complete); selecting a past run before that would let
    // setupPage's rebuild clobber the replayed state.
    // Use the source-data container (#sourceDataTests is open by default with 'collapse show'),
    // not the collapsed resource-data accordion (#resourceDataTests starts collapsed).
    await page.waitForSelector('.sourcedata-tests > div');
    await page.selectOption('#pastRunsSelect', file);

    await expect(page.locator('#successfulCount')).toHaveText('1');
    await expect(page.locator('#failedCount')).toHaveText('1');
    // Per-phase Successful/Failed badges must be derived from the stored descriptors
    await expect(page.locator('#successfulResourceDataTestsCount')).toHaveText('1');
    await expect(page.locator('#failedResourceDataTestsCount')).toHaveText('0');
    await expect(page.locator('#successfulSourceDataTestsCount')).toHaveText('0');
    await expect(page.locator('#failedSourceDataTestsCount')).toHaveText('1');
    // Time badge total: (1 resource check + 1 source check) × 3 cards each = 6.
    // Populated by buildScaffolding, so live runs and replay both get it.
    await expect(page.locator('#total-tests-count')).toHaveText('6');
    // Per-section Time badge totals: 3 cards per seeded check in each section
    await expect(page.locator('#totalResourceDataTestsCount')).toHaveText('3');
    await expect(page.locator('#totalSourceDataTestsCount')).toHaveText('3');
    // The resource-data `exists`-step card for calendars-path must be green (bg-success)
    await expect(page.locator('.calendars-path.step-exists')).toHaveClass(/bg-success/);
    await expect(page.locator('#startTestRunnerBtn')).toBeDisabled();
});

/** A stored resources run: `counted` failures in `counts`, of which only `recorded` have descriptors. */
const resourcesRunWithFailures = (
    counted: number,
    recorded: { selector: string | null; message: string }[],
    phase: 'apiPathResults' | 'sourceDataResults' = 'sourceDataResults',
) => ({
    schemaVersion: 1,
    runType: 'resources',
    duration: 1500,
    counts: { successful: 1, failed: counted },
    timings: { apiPath: 800, sourceData: 700 },
    scaffold: {
        resourceDataChecks: [
            { validate: 'calendars-path', sourceFile: 'http://localhost:8001/calendars', category: 'resourceDataCheck' }
        ],
        sourceDataChecks: [
            { validate: 'memorials-from-decrees', sourceFile: 'jsondata/sourcedata/decrees/decrees.json', category: 'sourceDataCheck' }
        ],
    },
    apiPathResults: [
        { id: '.calendars-path.step-exists', selector: '.calendars-path.step-exists', status: 'success', message: null, test: null },
        ...(phase === 'apiPathResults' ? recorded.map((r) => ({ id: r.selector, selector: r.selector, status: 'error', message: r.message, test: null })) : []),
    ],
    sourceDataResults: phase === 'sourceDataResults'
        ? recorded.map((r) => ({ id: r.selector, selector: r.selector, status: 'error', message: r.message, test: null }))
        : [],
});

const replayResources = async (page: import('@playwright/test').Page, file: string): Promise<void> => {
    await page.goto('/resources.php');
    await page.waitForSelector('#pastRunsSelect');
    await page.waitForSelector('.sourcedata-tests > div');
    await page.selectOption('#pastRunsSelect', file);
};

test('a replayed resources run lists its two stored failures and draws the bar full', async ({ page, request }) => {
    const file = await seedStoredRun(request, resourcesRunWithFailures(2, [
        { selector: '.memorials-from-decrees.step-parses', message: 'seeded parse failure' },
        { selector: '.memorials-from-decrees.step-validates', message: 'seeded validate failure' },
    ]));
    await replayResources(page, file);

    await expect(page.locator('#failedCount')).toHaveText('2');
    await expect(page.locator('#failureBinCount')).toHaveText('2 failed');
    await expect(page.locator('#failureBinButton')).toHaveClass(/btn-danger/);
    const list = page.locator('#failureBinList');
    await expect(list).toContainText('seeded parse failure');
    await expect(list).toContainText('seeded validate failure');
    await expect(list.locator('a', { hasText: 'Show in grid' })).toHaveCount(2);
    await expect(page.locator('#runProgressText')).toHaveText('6 / 6');
    await expect(page.locator('#runProgress')).toHaveAttribute('aria-valuenow', '6');
    await expect(page.locator('#runProgress')).toHaveAttribute('aria-valuemax', '6');
    await expect(page.locator('#runFeed > li')).toHaveCount(0);
});

test('a replayed resources run with unrecorded failures shows the "N more" entry and its bin equals #failedCount', async ({ page, request }) => {
    const file = await seedStoredRun(request, resourcesRunWithFailures(4, [
        { selector: '.memorials-from-decrees.step-parses', message: 'seeded parse failure' },
        { selector: null, message: 'seeded cardless failure' },
    ]));
    await replayResources(page, file);

    await expect(page.locator('#failedCount')).toHaveText('4');
    const failedCount = (await page.locator('#failedCount').textContent())?.trim();
    await expect(page.locator('#failureBinCount')).toHaveText(`${failedCount} failed`);
    const list = page.locator('#failureBinList');
    await expect(list).toContainText('seeded cardless failure');
    await expect(list).toContainText('2 more failures were counted in this run but not recorded');
});

test('returning to Live empties the resources bin and feed', async ({ page, request }) => {
    const file = await seedStoredRun(request, resourcesRunWithFailures(3, [
        { selector: '.memorials-from-decrees.step-parses', message: 'seeded parse failure' },
    ]));
    await replayResources(page, file);
    await expect(page.locator('#failureBinCount')).toHaveText('3 failed');

    await page.selectOption('#pastRunsSelect', '');
    await expect(page.locator('#failedCount')).toHaveText('0');
    await expect(page.locator('#failureBinCount')).toHaveText('0 failed');
    await expect(page.locator('#failureBinButton')).toHaveClass(/btn-secondary/);
    await expect(page.locator('#failureBinList')).not.toContainText('seeded parse failure');
    await expect(page.locator('#failureBinList')).toContainText('No failures.');
    await expect(page.locator('#runFeed > li')).toHaveCount(0);
});

test('a second replay keeps none of the first replay\'s entries', async ({ page, request }) => {
    const first = await seedStoredRun(request, resourcesRunWithFailures(1, [
        { selector: '.memorials-from-decrees.step-parses', message: 'first run failure' },
    ]));
    const second = await seedStoredRun(request, resourcesRunWithFailures(1, [
        { selector: '.calendars-path.step-exists', message: 'second run failure' },
    ], 'apiPathResults'));
    await replayResources(page, first);
    await expect(page.locator('#failureBinList')).toContainText('first run failure');
    await page.selectOption('#pastRunsSelect', second);
    await expect(page.locator('#failureBinCount')).toHaveText('1 failed');
    await expect(page.locator('#failureBinList')).toContainText('second run failure');
    await expect(page.locator('#failureBinList')).not.toContainText('first run failure');
});

test('a replay after a live run shows the stored run alone: an empty feed and only its failures', async ({ page, request }) => {
    const file = await seedStoredRun(request, resourcesRunWithFailures(1, [
        { selector: '.memorials-from-decrees.step-parses', message: 'seeded parse failure' },
    ]));
    // The live run's save must not land in the seeded run's second and overwrite it.
    await waitPastSeededSecond(file);
    await installReplyingWebSocketStub(page);
    // The live run's first `parses` reply fails, so its bin has an entry the replay must not keep.
    await page.addInitScript(() => {
        type Frame = { type?: string; step?: string; status?: string; text?: string };
        type StubCtor = new (url: string) => { deliver(frame: Frame): void };
        const w = window as unknown as { WebSocket: StubCtor };
        const Base = w.WebSocket;
        let injected = false;
        w.WebSocket = class extends Base {
            deliver(frame: Frame): void {
                if (!injected && frame.type === 'success' && frame.step === 'parses') {
                    injected = true;
                    super.deliver({ ...frame, type: 'error', status: 'fail', text: 'live run failure' });
                    return;
                }
                super.deliver(frame);
            }
        } as StubCtor;
    });
    await page.goto('/resources.php');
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
    // The seeded run has one resource check and one source check, three steps each.
    await expect(page.locator('#runProgressText')).toHaveText('6 / 6');
});
