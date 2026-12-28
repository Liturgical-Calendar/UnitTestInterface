import { test, expect, Page } from '@playwright/test';
import { removeSeededRuns, seedStoredRun } from './storedRuns';
import { deliverLateFrame, deliverRawFrame, dropStubRoutes, installReplyingWebSocketStub, sentFrames } from './websocket-stub';

// Abort the stub's in-flight `/validations` handler before the context is torn down,
// so a slow upstream fetch cannot be reported as a failure of this file's last test.
// See dropStubRoutes() in websocket-stub.ts.
test.afterEach(dropStubRoutes);
test.afterAll(removeSeededRuns);

/**
 * The Calendars runner attributes frames by `requestId` and ends phases on the terminal frame (#42).
 *
 * The stub addresses every frame at `.stub-addresses-nothing.<step>`, which matches no card on the
 * page. A run that paints its cards regardless can only be attributing frames some other way.
 */
const runToCompletion = async (page: Page): Promise<void> => {
    const startBtn = page.locator('#startTestRunnerBtn');
    await expect(startBtn).toBeEnabled({ timeout: 20000 });
    await startBtn.click();
    await expect(page.locator('#startTestRunnerBtnLbl')).toHaveText('Tests Complete', { timeout: 60000 });
};

test('source-data checks go out as validateSource with an opaque id', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    const frames = (await sentFrames(page)).map((raw) => JSON.parse(raw) as Record<string, unknown>);
    const sourceChecks = frames.filter((m) => m.action === 'validateSource');
    expect(sourceChecks.length).toBeGreaterThan(0);

    for (const message of sourceChecks) {
        expect(message.target).toMatchObject({ id: expect.any(String) });
        expect(typeof message.requestId).toBe('string');
        // The retired vocabulary must be gone: the server rejects these outright.
        expect(message).not.toHaveProperty('category');
        expect(message).not.toHaveProperty('validate');
        expect(message).not.toHaveProperty('sourceFile');
        expect(message).not.toHaveProperty('sourceFolder');
    }
    // No repo-relative path may cross the wire any more.
    expect(JSON.stringify(sourceChecks)).not.toContain('jsondata/');
});

test('every request carries a distinct requestId', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    const ids = (await sentFrames(page))
        .map((raw) => JSON.parse(raw) as Record<string, unknown>)
        .filter((m) => typeof m.requestId === 'string')
        .map((m) => m.requestId as string);

    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
});

test('the source-data cards are painted despite a selector that matches nothing', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    const cards = page.locator('#sourceDataTests .sourcedata-tests .card');
    await expect(cards).not.toHaveCount(0);
    // Every card left blue would mean the page still needs the server's selector to find it.
    await expect(page.locator('#sourceDataTests .sourcedata-tests .bg-info')).toHaveCount(0);
});

/** Trigger what the silence watchdog triggers, without waiting out its sixty-second clock. */
const giveUpNow = (page: Page): Promise<void> =>
    page.evaluate(async () => {
        const specifier = '/assets/js/index.js';
        const { giveUpOnOutstandingRequests } = (await import(specifier)) as { giveUpOnOutstandingRequests: () => void };
        giveUpOnOutstandingRequests();
    });

test('Resume retries only unfinished requests and keeps each result once in the saved run', async ({ page, request }) => {
    // The metadata request finishes. Hold the inventory check after two steps, one with no card.
    await installReplyingWebSocketStub(page, { answerOnly: ['executeValidation', 'validateCalendar', 'runTest'] });
    await page.route('**/validations', (route) => route.fulfill({ json: { litcal_validations: [
        { id: 'temporale:roman', label: 'Temporale', steps: ['exists', 'extra', 'parses', 'validates'] },
    ] } }));
    await page.route('**/results.php', (route) => route.request().method() === 'POST'
        ? route.fulfill({ json: { ok: true } }) : route.continue());
    await page.goto('/index.php');
    const start = page.locator('#startTestRunnerBtn');
    const resume = page.locator('#resumeTestRunnerBtn');
    await expect(start).toBeEnabled({ timeout: 20000 });
    await start.click();
    await expect(page.locator('#successfulCount')).toHaveText('3');
    const check = (await sentFrames(page)).map(raw => JSON.parse(raw)).find(m => m.action === 'validateSource');
    await deliverLateFrame(page, { ...check, type: 'error', step: 'exists', text: 'missing file' });
    await deliverLateFrame(page, { ...check, type: 'error', step: 'extra', text: 'unrendered step' });
    await expect(page.locator('#failedCount')).toHaveText('2');
    await start.click();
    await expect(resume).toBeVisible();
    await expect(start).toHaveText('Restart');
    await expect(page.locator('#resumedRunNotice')).toBeHidden();
    await giveUpNow(page); // A watchdog callback after Stop must leave the pending steps alone.
    await expect(page.locator('#runProgress')).toHaveAttribute('aria-valuenow', '5');

    const stoppedAt = (await sentFrames(page)).length;
    await resume.click();
    await expect(resume).toBeHidden();
    await expect(page.locator('#resumedRunNotice')).toContainText('5');
    await expect(page.locator('.sourcedata-tests .retained-result')).toHaveCount(4);
    await expect(page.locator('#pastRunsSelect')).toBeDisabled();
    const retried = (await sentFrames(page)).slice(stoppedAt).map(raw => JSON.parse(raw));
    expect(retried).toHaveLength(1);
    expect(retried[0]).toMatchObject({ action: 'validateSource', target: check.target });
    expect(retried[0].runToken).not.toBe(check.runToken);

    // Neither a straggler from the cancelled token nor a repeated step may replace a booked result.
    await deliverLateFrame(page, { ...check, type: 'error', step: 'parses', text: 'late reply' });
    const saved = page.waitForRequest(req => req.url().endsWith('/results.php') && req.method() === 'POST');
    for (const step of ['exists', 'extra', 'parses', 'validates', 'complete']) {
        await deliverLateFrame(page, { ...retried[0], type: 'success', step });
    }
    await expect(page.locator('#startTestRunnerBtnLbl')).toHaveText('Tests Complete', { timeout: 60000 });
    await expect(page.locator('#failedCount')).toHaveText('2');
    await expect(page.locator('#failureBinCount')).toHaveText('2 failed');
    await expect(page.locator('.sourcedata-tests .card.bg-danger')).toHaveCount(1);
    const payload = (await saved).postDataJSON();
    const total = Number(await page.locator('#total-tests-count').textContent());
    // The extra failure is a recorded result but has no card in the scaffold total.
    expect(payload.counts).toEqual({ successful: total - 1, failed: 2 });
    await expect(page.locator('#successfulCount')).toHaveText(String(total - 1));
    expect(payload.sourceDataResults).toHaveLength(7);
    expect(payload.sourceDataResults).toContainEqual(expect.objectContaining({ status: 'error', message: 'missing file' }));
    expect(payload.sourceDataResults).toContainEqual(expect.objectContaining({ selector: null, status: 'error', message: 'unrendered step' }));
    expect(payload.resumptions).toEqual([{ stoppedAt: expect.any(String), resumedAt: expect.any(String), retainedResults: 5 }]);

    // Replay the same payload through the public list and detail routes.
    const file = await seedStoredRun(request, payload);
    await page.reload();
    await expect(start).toBeEnabled({ timeout: 20000 });
    await expect(page.locator(`#pastRunsSelect option[value="${file}"]`)).toContainText('Resumed');
    await page.selectOption('#pastRunsSelect', file);
    await expect(page.locator('#resumedRunNotice')).toContainText('5');
    await expect(page.locator('.sourcedata-tests .retained-result')).toHaveCount(4);
    await expect(page.locator('.temporale-roman.step-exists .retained-result')).toHaveCount(1);
    await expect(page.locator('.temporale-roman.step-parses .retained-result')).toHaveCount(0);
    await expect(page.locator('#failedCount')).toHaveText('2');
    await page.selectOption('#pastRunsSelect', '');
    await expect(page.locator('#resumedRunNotice')).toBeHidden();
});

for (const action of ['validateCalendar', 'runTest']) {
    test(`Resume continues ${action} while Restart and a format change discard progress`, async ({ page }) => {
        const answerOnly = ['executeValidation', 'validateSource'];
        if (action === 'runTest') {
            answerOnly.push('validateCalendar');
        }
        await installReplyingWebSocketStub(page, { answerOnly });
        await page.goto('/index.php');
        const start = page.locator('#startTestRunnerBtn');
        const resume = page.locator('#resumeTestRunnerBtn');
        const frames = async () => (await sentFrames(page)).map(raw => JSON.parse(raw) as Record<string, unknown>);
        await expect(start).toBeEnabled({ timeout: 20000 });
        await start.click();
        await expect.poll(async () => (await frames()).at(-1)?.action, { timeout: 20000 }).toBe(action);

        // Complete a request out of order. Neither a year nor a (test, year) pair already
        // finished should be retried, even though earlier requests are still outstanding.
        const checks = (await frames()).filter(m => m.action === action);
        expect(checks.length).toBeGreaterThan(1);
        const done = checks.pop()!;
        const steps = action === 'runTest' ? ['validates'] : ['exists', 'parses', 'validates'];
        const count = page.locator(action === 'runTest' ? '#successfulUnitTestsCount' : '#successfulCalendarDataTestsCount');
        for (const step of [...steps, 'complete']) {
            await deliverLateFrame(page, { ...done, type: 'success', step });
        }
        await expect(count).toHaveText(String(steps.length));
        await start.click();
        const stoppedAt = (await frames()).length;
        await resume.click();
        const retry = (await frames()).slice(stoppedAt);
        const target = (m: Record<string, unknown>) => [m.action, m.test, m.year];
        expect(retry.map(target)).toEqual(checks.map(target));
        await expect(count).toHaveText(String(steps.length));
        const phase = action === 'runTest' ? '#specificUnitTests' : '#calendarDataTests';
        await expect(page.locator(`${phase} .retained-result`)).toHaveCount(steps.length);

        await start.click();
        const beforeRestart = (await frames()).length;
        await start.click(); // Restart
        expect((await frames())[beforeRestart].action).toBe('executeValidation');
        await expect(page.locator('#resumedRunNotice')).toBeHidden();
        await expect(page.locator('#testSuiteAccordion .retained-result')).toHaveCount(0);
        await expect(count).toHaveText('0');
        await start.click();
        await expect(resume).toBeVisible();
        await page.selectOption('#APIResponseSelect', 'XML');
        await expect(resume).toBeHidden();
        await expect(start).toHaveText('Run Tests');
    });
}

test('Resume retries every request of a phase whose sends failed while the socket was reconnecting', async ({ page }) => {
    // Hold the source-data phase open, so the next phase starts only when the test says so.
    await installReplyingWebSocketStub(page, { answerOnly: ['executeValidation'] });
    await page.goto('/index.php');
    const start = page.locator('#startTestRunnerBtn');
    await expect(start).toBeEnabled({ timeout: 20000 });
    await start.click();
    await expect(page.locator('#successfulCount')).toHaveText('3');

    // A browser's `send()` throws while its socket is still CONNECTING.
    await page.evaluate(() => {
        const stub = (window as unknown as { __wsStub: { readyState: number; send: (data: string) => void } }).__wsStub;
        const send = stub.send.bind(stub);
        stub.readyState = WebSocket.CONNECTING;
        stub.send = (data) => {
            if (stub.readyState === WebSocket.CONNECTING) {
                throw new DOMException('Still in CONNECTING state.', 'InvalidStateError');
            }
            send(data);
        };
    });
    await giveUpNow(page); // Moves on to the calendar-data phase, none of whose requests can be sent.
    await start.click(); // Stop
    await page.evaluate(() => {
        (window as unknown as { __wsStub: { readyState: number } }).__wsStub.readyState = WebSocket.OPEN;
    });

    const beforeResume = (await sentFrames(page)).length;
    await page.locator('#resumeTestRunnerBtn').click();
    const retried = (await sentFrames(page)).slice(beforeResume).map(raw => JSON.parse(raw) as Record<string, unknown>);
    const years = await page.locator('.calendardata-tests .card.step-exists').count();
    expect(years).toBeGreaterThan(1);
    expect(retried).toHaveLength(years);
    expect(retried.every(m => m.action === 'validateCalendar' && typeof m.requestId === 'string')).toBe(true);
    expect(new Set(retried.map(m => m.year)).size).toBe(years);
});

test('giving up counts one failure per card left grey', async ({ page }) => {
    // A request that died partway. Its remaining cards stay unpainted, and each one must be counted
    // or the totals badge reads lower than the number of cards on the page.
    await installReplyingWebSocketStub(page, { stopAfterStep: 'exists' });
    await page.goto('/index.php');

    const startBtn = page.locator('#startTestRunnerBtn');
    await expect(startBtn).toBeEnabled({ timeout: 20000 });
    await startBtn.click();

    await expect.poll(async () => page.locator('#sourceDataTests .sourcedata-tests .card.bg-success').count(), { timeout: 20000 })
        .toBeGreaterThan(0);
    await page.waitForTimeout(200);

    const greyBefore = await page.locator('#sourceDataTests .sourcedata-tests .card.bg-info').count();
    expect(greyBefore).toBeGreaterThan(0);

    // The calendar-data phase has not started yet: its accordion section is still collapsed
    // (`index.php` renders it `class="accordion-collapse collapse"`, no `show`).
    await expect(page.locator('#calendarDataTests')).not.toHaveClass(/show/);

    await giveUpNow(page);

    // Exactly one failure per grey card — not "at least", which would also pass the over-count
    // `summariseAbandoned()` exists to prevent (every stub frame here is `status: 'pass'`, so
    // nothing else touches `#failedCount` in this window).
    expect(Number(await page.locator('#failedCount').textContent())).toBe(greyBefore);

    // Giving up must also advance the run, not just count the failures: `runTests()`'s
    // `ExecutingValidations` case calls `safeCollapseShow('#calendarDataTests')` when the phase's
    // outstanding set is cleared, so the run having moved on to the calendar-data phase is
    // observable as that accordion section opening.
    await expect(page.locator('#calendarDataTests')).toHaveClass(/show/, { timeout: 5000 });
});

test('calendar validation goes out with a typed calendar and no retired properties', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    const calendarChecks = (await sentFrames(page))
        .map((raw) => JSON.parse(raw) as Record<string, unknown>)
        .filter((m) => m.action === 'validateCalendar');

    expect(calendarChecks.length).toBeGreaterThan(0);
    for (const message of calendarChecks) {
        expect(message.calendar).toMatchObject({ kind: expect.any(String), rite: expect.any(String) });
        expect(message.responseFormat).toBe('JSON');
        expect(typeof message.requestId).toBe('string');
        // Retired on the typed shape; the server rejects the message outright if present.
        expect(message).not.toHaveProperty('category');
        expect(message).not.toHaveProperty('rite');
        expect(message).not.toHaveProperty('responsetype');
    }
    // The stub addresses every frame at `.stub-addresses-nothing.<step>`, matching no card on the
    // page — a green calendar card can only be attributed by requestId, not by the server's selector.
    await expect(page.locator('#calendarDataTests .calendardata-tests .bg-info')).toHaveCount(0);
});

test('unit tests go out as runTest with a typed calendar', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    const frames = (await sentFrames(page)).map((raw) => JSON.parse(raw) as Record<string, unknown>);
    expect(frames.some((m) => m.action === 'executeUnitTest')).toBe(false);

    const testRuns = frames.filter((m) => m.action === 'runTest');
    expect(testRuns.length).toBeGreaterThan(0);
    for (const message of testRuns) {
        expect(typeof message.test).toBe('string');
        expect(message.calendar).toMatchObject({ kind: expect.any(String), rite: expect.any(String) });
        expect(typeof message.year).toBe('number');
        expect(typeof message.requestId).toBe('string');
        expect(message).not.toHaveProperty('category');
        expect(message).not.toHaveProperty('rite');
    }

    // Proof cards were actually rendered and painted, not just that the wire shape is right: the
    // stub addresses every frame at `.stub-addresses-nothing.<step>`, matching no card on the page,
    // so a card painted green/red can only be attributed by requestId, not by the server's selector.
    // Left blue (`.bg-info`, the pending state `appendAccordionItem()` renders every card in) would
    // mean this phase still needs a selector the server composed — the same drift #42 removes for
    // the other two phases, checked here from the unit-test side.
    const cards = page.locator('#specificUnitTests .step-test-validates');
    await expect(cards).not.toHaveCount(0);
    await expect(page.locator('#specificUnitTests .bg-info')).toHaveCount(0);
});

test('per-test accordion counters resolve the test name from target.id, not the retired test property', async ({ page }) => {
    // The server never sends a `test` property on any frame (absent from the published
    // `WebSocketFrame.json` schema); a test-run frame's `target.id` is the real source
    // (`Health::sendTestResult()` builds `target` via `frameTarget($test, [...])`). The stub mirrors
    // that: it derives `target.id` from the outgoing message's own `test` field rather than echoing
    // one back, and sends no `test` property at all — so a page that still read `responseData.test`
    // would leave every per-test counter at "0" here.
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    await runToCompletion(page);

    const mismatches = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('#specificUnitTestsAccordion .accordion-item'));
        return items
            .map((item) => ({
                id: item.id,
                total: Number(document.getElementById(`total${item.id}TestsCount`)?.textContent ?? 'NaN'),
                successful: Number(document.getElementById(`successful${item.id}TestsCount`)?.textContent ?? 'NaN'),
            }))
            .filter((entry) => entry.total !== entry.successful);
    });

    // The happy-path stub answers every check with `status: 'pass'`, so every rendered test's
    // successful count should equal its total — a mismatch means the per-test counter for that
    // accordion item never updated, i.e. `#specificUnitTest-undefined` was being queried instead.
    expect(mismatches).toEqual([]);

    const totalTestsRendered = await page.locator('#specificUnitTestsAccordion .accordion-item').count();
    expect(totalTestsRendered).toBeGreaterThan(0);
});

test('a rejected request paints its own cards and ends, instead of stalling the phase (#70)', async ({ page }) => {
    // Every `validateCalendar` message is refused outright, the way production refused all 82 of a
    // General Roman run's ("calendar.id is required for kind rite."). Each rejection names the
    // request it refused and arrives instantly, so the phase has everything it needs to end at once.
    await installReplyingWebSocketStub(page, { rejectActions: ['validateCalendar'] });
    await page.goto('/index.php');

    const startBtn = page.locator('#startTestRunnerBtn');
    await expect(startBtn).toBeEnabled({ timeout: 20000 });
    await startBtn.click();

    // Well inside the sixty-second silence watchdog: before #70 the phase could only end by waiting
    // it out, so a run that finishes this quickly is the fix itself, not merely its side effect.
    await expect(page.locator('#startTestRunnerBtnLbl')).toHaveText('Tests Complete', { timeout: 25000 });

    // Not one card left grey: a rejection is an answer for every step the request registered, and
    // the reason is carried onto each of them.
    await expect(page.locator('.calendardata-tests .bg-info')).toHaveCount(0);
    const rejected = await page.locator('.calendardata-tests .bg-danger').count();
    expect(rejected).toBeGreaterThan(0);

    // One failure per red card — not the single unattributable failure a rejection used to book for
    // a request whose scaffold rendered three of them.
    expect(Number(await page.locator('#failedCalendarDataTestsCount').textContent())).toBe(rejected);
});

test('an unparseable frame costs one failure and does not abandon the phase', async ({ page }) => {
    // The parse-failure branch is the only thing between a garbled frame and a run that wedges with
    // the spinner still turning and nothing in the UI to say why (#43). Nothing reached it before
    // this test, on either page.
    //
    // What it must NOT do is give up on the phase. A frame that cannot be parsed cannot be
    // attributed either — it names no requestId, because there was nothing to read one out of — so
    // the honest cost is one unattributable failure. Abandoning the phase instead would mark every
    // request still in flight as failed on the strength of one bad frame, including the ones the
    // server is answering perfectly well; the silence watchdog is what exists for a phase that has
    // genuinely stopped being answered.
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));

    // `omitComplete` holds the first phase open, which is what makes the assertions below
    // deterministic: the phase cannot end on its own, so if it ends, the malformed frame ended it.
    await installReplyingWebSocketStub(page, { omitComplete: true });
    await page.goto('/index.php');

    const startBtn = page.locator('#startTestRunnerBtn');
    await expect(startBtn).toBeEnabled({ timeout: 20000 });
    await startBtn.click();

    // Every step of the source phase answered, no terminal frame: the phase is fully painted and
    // still outstanding.
    await expect.poll(async () => page.locator('.sourcedata-tests .card.bg-info').count(), { timeout: 20000 })
        .toBe(0);

    const failedBefore = Number(await page.locator('#failedCount').textContent());
    const sentBefore = (await sentFrames(page)).length;

    await deliverRawFrame(page, 'this is not JSON {');

    // Exactly one failure, not one per outstanding step.
    await expect.poll(async () => Number(await page.locator('#failedCount').textContent()), { timeout: 10000 })
        .toBe(failedBefore + 1);

    // The phase did not advance: advancing would begin the calendar-data phase and send its
    // messages, so the sent count is the observable that would move if the run had given up.
    await page.waitForTimeout(1000);
    expect((await sentFrames(page)).length).toBe(sentBefore);
    await expect(page.locator('#startTestRunnerBtnLbl')).not.toHaveText('Tests Complete');

    // And the handler did not throw on the way: an exception escaping it means runTests() is never
    // called again, which is the wedge this branch exists to prevent.
    expect(pageErrors).toEqual([]);
});
