import { test, expect, Page } from '@playwright/test';
import { deliverLateFrame, dropStubRoutes, installReplyingWebSocketStub, sentFrames } from './websocket-stub';

/**
 * The progress bar, live feed and failure bin on the Calendars page, fed by a live run.
 *
 * The replying stub answers every step with a pass, so failures are injected on top of it: the
 * first `validates` frame of the source-data phase is turned into an `error` frame carrying
 * {@link SERVER_MESSAGE}, and right after it one payload that is not JSON at all arrives. The
 * injection fires once per page, so a second run on the same page is clean.
 */

test.afterEach(dropStubRoutes);

const SERVER_MESSAGE = 'Schema validation error: /litcal/0/name must be string, found an integer';

/** Wrap the stub so its first `validates` reply fails and is followed by an unparseable frame. */
const injectFailuresOnce = async (page: Page): Promise<void> => {
    await page.addInitScript((message) => {
        type Frame = { type?: string; step?: string; status?: string; text?: string };
        type StubCtor = new (url: string) => { deliver(frame: Frame): void; pushRaw(data: string): void };
        const w = window as unknown as { WebSocket: StubCtor };
        const Base = w.WebSocket;
        let injected = false;
        w.WebSocket = class extends Base {
            deliver(frame: Frame): void {
                if (!injected && frame.type === 'success' && frame.step === 'validates') {
                    injected = true;
                    super.deliver({ ...frame, type: 'error', status: 'fail', text: message });
                    this.pushRaw('this is not JSON {');
                    return;
                }
                super.deliver(frame);
            }
        } as StubCtor;
    }, SERVER_MESSAGE);
};

const startRun = async (page: Page): Promise<void> => {
    const startBtn = page.locator('#startTestRunnerBtn');
    await expect(startBtn).toBeEnabled({ timeout: 20000 });
    await startBtn.click();
};

const runToCompletion = async (page: Page): Promise<void> => {
    await startRun(page);
    await expect(page.locator('#startTestRunnerBtnLbl')).toHaveText('Tests Complete', { timeout: 60000 });
};

const binCount = async (page: Page): Promise<number> => {
    const text = (await page.locator('#failureBinCount').textContent()) ?? '';
    return Number(/(\d+)/.exec(text)?.[1] ?? 'NaN');
};

test('a failing step appears in the bin with the server\'s message', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await injectFailuresOnce(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    await expect(page.locator('#failureBinButton')).toHaveClass(/btn-danger/);
    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toBeVisible();

    // Grouped under the source-data section heading, as the scaffold labels it.
    const group = panel.locator('[data-section="VALIDATE SOURCE DATA"]');
    await expect(group).toHaveCount(1);
    // The message is readable in the panel itself, not only in a tooltip on the card.
    await expect(group).toContainText(SERVER_MESSAGE);
    // Named by the card it failed on: some item, then the step.
    await expect(group).toContainText(/\S · validates/);
    await expect(group.getByRole('link', { name: 'Show in grid' })).toHaveCount(1);
});

test('after a run with one error frame and one unparseable frame the bin reads 2 failed and equals #failedCount', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await injectFailuresOnce(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    await expect(page.locator('#failureBinButton')).toContainText('2 failed');
    expect(await binCount(page)).toBe(Number(await page.locator('#failedCount').textContent()));

    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toBeVisible();
    // The unreadable frame has no card, so it is listed by its phase with the fixed message.
    await expect(panel).toContainText('A reply from the server could not be read');
    await expect(panel.getByRole('link', { name: 'Show in grid' })).toHaveCount(1);
});

test('the progress bar ends at total / total', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    const total = Number(await page.locator('#total-tests-count').textContent());
    expect(total).toBeGreaterThan(0);

    const bar = page.locator('#runProgress');
    await expect(bar).toHaveAttribute('role', 'progressbar');
    await expect(bar).toHaveAttribute('aria-valuemax', String(total));
    await expect(bar).toHaveAttribute('aria-valuenow', String(total));
    const formatted = new Intl.NumberFormat('en').format(total);
    await expect(page.locator('#runProgressText')).toHaveText(`${formatted} / ${formatted}`);

    // The feed shows the last few steps only, and is decoration for sighted users.
    const feed = page.locator('#runFeed');
    await expect(feed).toHaveAttribute('aria-hidden', 'true');
    const lines = await feed.locator('li').allTextContents();
    expect(lines.length).toBe(3);
    lines.forEach((line) => expect(line).toMatch(/ · .+ ✓$/));
});

test('a second run starts with an empty bin', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await injectFailuresOnce(page);
    await page.goto('/index.php');
    await runToCompletion(page);
    expect(await binCount(page)).toBe(2);

    const sentAfterFirst = (await sentFrames(page)).length;
    await startRun(page);
    // Reset is synchronous with the click: nothing of the previous run may survive into this one.
    expect(await binCount(page)).toBe(0);

    // The second run sends exactly what the first did; once it has, wait for it to finish.
    await expect.poll(async () => (await sentFrames(page)).length, { timeout: 60000 }).toBe(2 * sentAfterFirst);
    await expect(page.locator('#startTestRunnerBtnLbl')).toHaveText('Tests Complete', { timeout: 60000 });
    const total = Number(await page.locator('#total-tests-count').textContent());
    await expect(page.locator('#runProgress')).toHaveAttribute('aria-valuenow', String(total));

    await expect(page.locator('#failureBinButton')).toContainText('0 failed');
    await expect(page.locator('#failureBinButton')).toHaveClass(/btn-secondary/);
    expect(Number(await page.locator('#failedCount').textContent())).toBe(0);

    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toBeVisible();
    await expect(panel.locator('[data-section]')).toHaveCount(0);
});

test('rejected requests put one entry per red card in the bin, matching #failedCount', async ({ page }) => {
    // The other way a card goes red: the runner paints it and reports it through onAttributedFailure.
    await installReplyingWebSocketStub(page, { rejectActions: ['validateCalendar'] });
    await page.goto('/index.php');
    await runToCompletion(page);

    const red = await page.locator('.calendardata-tests .card.bg-danger').count();
    expect(red).toBeGreaterThan(0);
    expect(Number(await page.locator('#failedCount').textContent())).toBe(red);
    expect(await binCount(page)).toBe(red);

    await page.locator('#failureBinButton').click();
    const group = page.locator('#failureBinPanel [data-section^="VALIDATE CALENDAR DATA FOR YEARS FROM"]');
    await expect(group).toHaveCount(1);
    await expect(group.getByRole('link', { name: 'Show in grid' })).toHaveCount(red);
    await expect(group).toContainText('stub rejects this message');
});

test('the bin count is not a live region; the throttled announcement carries it at the end of a run', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await injectFailuresOnce(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    // Rewritten on every failure, so announcing it directly would queue one announcement per failure.
    await expect(page.locator('#failureBinButton [aria-live]')).toHaveCount(0);
    await expect(page.locator('#failureBinCount')).toHaveText('2 failed');

    // The throttled region catches up within its interval and ends on the final figures.
    const progress = (await page.locator('#runProgressText').textContent()) ?? '';
    const announce = page.locator('#runProgressAnnounce');
    await expect(announce).toHaveAttribute('aria-live', 'polite');
    await expect(announce).toHaveText(`${progress}, 2 failed`, { timeout: 10000 });
});

/** Trigger what the silence watchdog triggers, without waiting out its sixty-second clock. */
const giveUpNow = (page: Page): Promise<void> =>
    page.evaluate(async () => {
        const specifier = '/assets/js/index.js';
        const { giveUpOnOutstandingRequests } = (await import(specifier)) as { giveUpOnOutstandingRequests: () => void };
        giveUpOnOutstandingRequests();
    });

test('a watchdog give-up paints its waiting cards red with "No reply from the server" and lists each in the bin', async ({ page }) => {
    // Every request stops after its `exists` step, so the rest of its cards wait for a reply that never comes.
    await installReplyingWebSocketStub(page, { stopAfterStep: 'exists' });
    await page.goto('/index.php');
    await startRun(page);

    const sourceCards = page.locator('#sourceDataTests .sourcedata-tests .card');
    await expect.poll(async () => sourceCards.and(page.locator('.bg-success')).count(), { timeout: 20000 }).toBeGreaterThan(0);
    await page.waitForTimeout(200);
    const waiting = await sourceCards.and(page.locator('.bg-info')).count();
    expect(waiting).toBeGreaterThan(0);

    await giveUpNow(page);

    // No grey card is left beside a Failed total that counts it.
    await expect(sourceCards.and(page.locator('.bg-info'))).toHaveCount(0);
    const red = await page.locator('.card.bg-danger').count();
    expect(red).toBe(waiting);
    expect(Number(await page.locator('#failedCount').textContent())).toBe(red);
    expect(await binCount(page)).toBe(red);

    await page.locator('#failureBinButton').click();
    const group = page.locator('#failureBinPanel [data-section="VALIDATE SOURCE DATA"]');
    await expect(group).toHaveCount(1);
    // Each entry names its card, so each can be found in the grid.
    await expect(group.getByRole('link', { name: 'Show in grid' })).toHaveCount(red);
    await expect(group).toContainText('No reply from the server');
    await expect(sourceCards.and(page.locator('.bg-danger')).first().locator('.error-tooltip'))
        .toHaveAttribute('data-bs-title', 'No reply from the server');
});

/**
 * Wrap the stub so that, just before its first `validates` reply, it delivers one more frame:
 * `extra` laid over that reply (`over: true`), or `extra` alone with the run's token.
 */
const deliverBeforeFirstValidates = async (page: Page, extra: Record<string, unknown>, over: boolean): Promise<void> => {
    await page.addInitScript(({ extra, over }) => {
        type Frame = { type?: string; step?: string; runToken?: string };
        type StubCtor = new (url: string) => { deliver(frame: unknown): void };
        const w = window as unknown as { WebSocket: StubCtor };
        const Base = w.WebSocket;
        let injected = false;
        w.WebSocket = class extends Base {
            deliver(frame: Frame): void {
                if (!injected && frame.type === 'success' && frame.step === 'validates') {
                    injected = true;
                    super.deliver(over ? { ...frame, ...extra } : { ...extra, runToken: frame.runToken });
                }
                super.deliver(frame);
            }
        } as StubCtor;
    }, { extra, over });
};

test('an unexpected frame type that carries server text lands in the bin with that text', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await deliverBeforeFirstValidates(page, { type: 'echobot', text: 'Invalid message' }, false);
    await page.goto('/index.php');
    await runToCompletion(page);

    expect(await binCount(page)).toBe(1);
    expect(await binCount(page)).toBe(Number(await page.locator('#failedCount').textContent()));
    const list = page.locator('#failureBinList');
    await expect(list).toContainText('Invalid message');
    await expect(list).not.toContainText('A reply from the server could not be read');
});

test('an error frame for a card that is not registered lands in the bin as unknown, with its message', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await deliverBeforeFirstValidates(page, { type: 'error', status: 'fail', requestId: 'no-such-request', text: 'Orphan failure' }, true);
    await page.goto('/index.php');
    await runToCompletion(page);

    expect(await binCount(page)).toBe(1);
    expect(await binCount(page)).toBe(Number(await page.locator('#failedCount').textContent()));
    const group = page.locator('#failureBinList [data-section="VALIDATE SOURCE DATA"]');
    await expect(group).toContainText('unknown · unknown');
    await expect(group).toContainText('Orphan failure');
    await expect(group.getByRole('link', { name: 'Show in grid' })).toHaveCount(0);
});

test('with no run, nothing is announced', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    await expect(page.locator('#startTestRunnerBtn')).toBeEnabled({ timeout: 20000 });
    // Past the announcement's throttle interval, which is when a deferred one would have landed.
    await page.waitForTimeout(6000);
    await expect(page.locator('#runProgressAnnounce')).toHaveText('');
});

test('the bin button says it opens the list of failures', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    const button = page.locator('#failureBinButton');
    await expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(page.getByRole('button', { name: /^0 failed\s*Show failures$/ })).toHaveCount(1);
});

test('a rejected unit-test request is saved under its test name, so a replay can credit the test', async ({ page }) => {
    // A rejection names no test; without the name the saved run stores `test: null` for each card.
    await installReplyingWebSocketStub(page, { rejectActions: ['runTest'] });
    await page.goto('/index.php');
    const saved = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/results.php'), { timeout: 90000 });
    await runToCompletion(page);

    const payload = (await saved).postDataJSON() as { unitTestResults: { status: string; test: string | null }[] };
    const failed = payload.unitTestResults.filter(r => r.status === 'error');
    expect(failed.length).toBeGreaterThan(0);
    const names = await page.locator('#specificUnitTestsAccordion > .accordion-item').evaluateAll(
        items => items.map(item => (item as HTMLElement).dataset.itemLabel)
    );
    for (const result of failed) {
        expect(names).toContain(result.test);
    }
});

test('a late reply to a step already given up on is neither counted nor listed again (#106)', async ({ page }) => {
    await installReplyingWebSocketStub(page, { stopAfterStep: 'exists' });
    await page.goto('/index.php');
    await startRun(page);

    const sourceCards = page.locator('#sourceDataTests .sourcedata-tests .card');
    await expect.poll(async () => sourceCards.and(page.locator('.bg-success')).count(), { timeout: 20000 }).toBeGreaterThan(0);
    await page.waitForTimeout(200);
    const request = (await sentFrames(page))
        .map(raw => JSON.parse(raw) as Record<string, unknown>)
        .find(message => message.action === 'validateSource' || message.action === 'executeValidation');
    expect(request).toBeDefined();

    await giveUpNow(page);
    const failedAfterGiveUp = Number(await page.locator('#failedCount').textContent());
    expect(failedAfterGiveUp).toBeGreaterThan(0);
    expect(await binCount(page)).toBe(failedAfterGiveUp);

    // The server recovers and answers the step the page already booked as "No reply from the server",
    // by now in a later phase.
    for (const type of ['error', 'success']) {
        await deliverLateFrame(page, {
            type,
            text: 'late answer from a recovered server',
            target: { id: 'late' },
            step: 'parses',
            status: 'error' === type ? 'fail' : 'pass',
            runToken: request?.runToken,
            runId: request?.runToken,
            requestId: request?.requestId,
        });
    }
    await page.waitForTimeout(300);

    expect(Number(await page.locator('#failedCount').textContent())).toBe(failedAfterGiveUp);
    expect(await binCount(page)).toBe(failedAfterGiveUp);
    await page.locator('#failureBinButton').click();
    await expect(page.locator('#failureBinPanel')).not.toContainText('late answer from a recovered server');
});
