import { test, expect, Page } from '@playwright/test';
import { dropStubRoutes, installReplyingWebSocketStub } from './websocket-stub';

/**
 * The progress bar, live feed and failure bin on the Resources page, fed by a live run.
 *
 * Mirrors failure-bin-live.spec.ts: the replying stub answers every step with a pass, so failures
 * are injected on top of it.
 */

test.afterEach(dropStubRoutes);

const SERVER_MESSAGE = 'Schema validation error: /litcal/0/name must be string, found an integer';

/** Wrap the stub so its first `validates`/`exists` reply fails and is followed by an unparseable frame. */
const injectFailuresOnce = async (page: Page): Promise<void> => {
    await page.addInitScript((message) => {
        type Frame = { type?: string; step?: string; status?: string; text?: string };
        type StubCtor = new (url: string) => { deliver(frame: Frame): void; pushRaw(data: string): void };
        const w = window as unknown as { WebSocket: StubCtor };
        const Base = w.WebSocket;
        let injected = false;
        w.WebSocket = class extends Base {
            deliver(frame: Frame): void {
                if (!injected && frame.type === 'success' && frame.step === 'parses') {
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

/** Trigger what the silence watchdog triggers, without waiting out its sixty-second clock. */
const giveUpNow = (page: Page): Promise<void> =>
    page.evaluate(async () => {
        const specifier = '/assets/js/resources.js';
        const { giveUpOnOutstandingRequests } = (await import(specifier)) as { giveUpOnOutstandingRequests: () => void };
        giveUpOnOutstandingRequests();
    });

test('rejected requests put one entry per red card in the bin, matching #failedCount', async ({ page }) => {
    await installReplyingWebSocketStub(page, { rejectActions: ['executeValidation'] });
    await page.goto('/resources.php');
    await runToCompletion(page);

    const red = await page.locator('.resourcedata-tests .card.bg-danger').count();
    expect(red).toBeGreaterThan(0);
    expect(Number(await page.locator('#failedCount').textContent())).toBe(await page.locator('.card.bg-danger').count());
    expect(await binCount(page)).toBe(Number(await page.locator('#failedCount').textContent()));

    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('stub rejects this message');
    await expect(panel.getByRole('link', { name: 'Show in grid' })).toHaveCount(red);
});

test('an unparseable frame is one card-less entry, and the bin equals #failedCount', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await injectFailuresOnce(page);
    await page.goto('/resources.php');
    await runToCompletion(page);

    expect(await binCount(page)).toBe(2);
    expect(await binCount(page)).toBe(Number(await page.locator('#failedCount').textContent()));

    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toContainText(SERVER_MESSAGE);
    await expect(panel).toContainText('A reply from the server could not be read');
    await expect(panel.getByRole('link', { name: 'Show in grid' })).toHaveCount(1);
});

test('a watchdog give-up paints waiting cards red with "No reply from the server" and lists each in the bin', async ({ page }) => {
    await installReplyingWebSocketStub(page, { stopAfterStep: 'exists' });
    await page.goto('/resources.php');
    await startRun(page);

    const cards = page.locator('.resourcedata-tests .card');
    await expect.poll(async () => cards.and(page.locator('.bg-success')).count(), { timeout: 20000 }).toBeGreaterThan(0);
    await page.waitForTimeout(200);
    const waiting = await cards.and(page.locator('.bg-info')).count();
    expect(waiting).toBeGreaterThan(0);

    await giveUpNow(page);

    await expect(cards.and(page.locator('.bg-info'))).toHaveCount(0);
    expect(await cards.and(page.locator('.bg-danger')).count()).toBe(waiting);
    const dangerCards = cards.and(page.locator('.bg-danger'));
    for (let i = 0; i < waiting; i++) {
        await expect(dangerCards.nth(i).locator('.error-tooltip')).toHaveAttribute('data-bs-title', 'No reply from the server');
    }
    const failed = Number(await page.locator('#failedCount').textContent());
    expect(failed).toBe(waiting);
    expect(await binCount(page)).toBe(failed);

    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toContainText('No reply from the server');
    await expect(panel.getByRole('link', { name: 'Show in grid' })).toHaveCount(failed);
});

test('a second run starts with 0 failed, an empty feed and the bar at 0', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await injectFailuresOnce(page);
    await page.goto('/resources.php');
    await runToCompletion(page);
    expect(await binCount(page)).toBe(2);
    await expect(page.locator('#runFeed li')).toHaveCount(3);

    await expect(page.locator('#startTestRunnerBtn')).toBeEnabled();
    // Reset is synchronous with the click, and the stub answers in the next tick: read the page in
    // the same task as the click, before a single frame of the second run can arrive.
    const afterClick = await page.evaluate(() => {
        (document.querySelector('#startTestRunnerBtn') as HTMLElement).click();
        return {
            bin: document.querySelector('#failureBinCount')?.textContent ?? '',
            failed: document.querySelector('#failedCount')?.textContent ?? '',
            feed: document.querySelectorAll('#runFeed li').length,
            now: document.querySelector('#runProgress')?.getAttribute('aria-valuenow') ?? '',
        };
    });
    expect(Number(afterClick.bin.match(/\d+/)?.[0])).toBe(0);
    expect(afterClick.failed).toBe('0');
    expect(afterClick.feed).toBe(0);
    expect(afterClick.now).toBe('0');

    await expect(page.locator('#startTestRunnerBtnLbl')).toHaveText('Tests Complete', { timeout: 60000 });
    expect(await binCount(page)).toBe(0);
    expect(Number(await page.locator('#failedCount').textContent())).toBe(0);
});

test('the progress bar ends at N / N and the feed shows the last three steps', async ({ page }) => {
    await installReplyingWebSocketStub(page);
    await page.goto('/resources.php');
    await runToCompletion(page);

    const total = Number(await page.locator('#total-tests-count').textContent());
    expect(total).toBeGreaterThan(0);
    const bar = page.locator('#runProgress');
    await expect(bar).toHaveAttribute('aria-valuemax', String(total));
    await expect(bar).toHaveAttribute('aria-valuenow', String(total));
    const formatted = new Intl.NumberFormat('en').format(total);
    await expect(page.locator('#runProgressText')).toHaveText(`${formatted} / ${formatted}`);
    await expect(page.locator('#runFeed li')).toHaveCount(3);
});

/** A label as long as a URL with a long path, and with nowhere to break. */
const LONG_LABEL = `https://example.invalid/api/dev/${'x'.repeat(90)}`;

test('long unbroken labels wrap in the feed and the bin on a phone: the page does not scroll sideways', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installReplyingWebSocketStub(page, { rejectActions: ['executeValidation'] });
    await page.goto('/resources.php');
    await expect(page.locator('#startTestRunnerBtn')).toBeEnabled({ timeout: 20000 });
    // The scaffold is already built; give every item a label that cannot break.
    await page.evaluate((label) => {
        document.querySelectorAll('[data-item-label]').forEach((el) => el.setAttribute('data-item-label', label));
    }, LONG_LABEL);
    await runToCompletion(page);

    await expect(page.locator('#runFeed li').first()).toContainText(LONG_LABEL);
    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(LONG_LABEL);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const overflow = await panel.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.client);
});

test('"Show in grid" reaches a card in the closed resource-data section on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installReplyingWebSocketStub(page, { rejectActions: ['executeValidation'] });
    await page.goto('/resources.php');
    await runToCompletion(page);

    // A run opens the section it is working through, so close it again: the point is that
    // "Show in grid" reopens both it and the closed #allChecks around it. Bootstrap ignores
    // hide() while the opening transition is still running, so wait for that to finish first.
    await expect(page.locator('#resourceDataTests')).toHaveClass(/\bshow\b/);
    await expect(page.locator('#resourceDataTests')).not.toHaveClass(/\bcollapsing\b/);
    await page.evaluate(() => {
        const section = document.querySelector('#resourceDataTests');
        const w = window as unknown as { bootstrap: { Collapse: { getOrCreateInstance(el: Element, opts: object): { hide(): void } } } };
        if (section) {
            w.bootstrap.Collapse.getOrCreateInstance(section, { toggle: false }).hide();
        }
    });
    await expect(page.locator('#resourceDataTests')).not.toHaveClass(/\b(show|collapsing)\b/);

    await expect(page.locator('#allChecks')).toBeHidden();

    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toBeVisible();
    await panel.getByRole('link', { name: 'Show in grid' }).first().click();

    await expect(panel).toBeHidden();
    await expect(page.locator('#allChecks')).toHaveClass(/\bshow\b/);
    await expect(page.locator('#resourceDataTests')).toHaveClass(/\bshow\b/);
    const card = page.locator('#resourceDataTests .card-highlight');
    await expect(card).toHaveCount(1);
    await expect(card).toHaveClass(/bg-danger/);
    await expect(card).toBeInViewport();
    await expect(page.locator('#resourceDataTests .card.bg-danger').first()).toBeFocused();
});

test('changing the response format after a failed run empties the bin with the cards it named', async ({ page }) => {
    await installReplyingWebSocketStub(page, { rejectActions: ['executeValidation'] });
    await page.goto('/resources.php');
    await runToCompletion(page);
    expect(await binCount(page)).toBeGreaterThan(0);

    // The format change rebuilds every card, so nothing the bin listed exists any more.
    await page.selectOption('#APIResponseSelect', 'YML');
    await expect.poll(() => binCount(page)).toBe(0);
    await expect(page.locator('#failedCount')).toHaveText('0');
    await expect(page.locator('#runFeed > li')).toHaveCount(0);
    await expect(page.locator('#failureBinList')).not.toContainText('Show in grid');
});
