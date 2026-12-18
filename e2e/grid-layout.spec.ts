import { test, expect, Page, APIRequestContext } from '@playwright/test';
import { dropStubRoutes, installReplyingWebSocketStub } from './websocket-stub';

/**
 * The grid of every check on the Calendars page: collapsed behind "Show all checks" on a phone, open
 * from `md` up, laid out so the cards of one grid line start level whatever each item's step count,
 * and reachable from the failure bin's "Show in grid".
 */

test.afterEach(dropStubRoutes);

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/** A message as long as a schema error with a full JSON pointer gets, and with nowhere to break. */
const LONG_MESSAGE = `/litcal/${'x'.repeat(392)}`;

const apiBase = (): string =>
    `${process.env.API_PROTOCOL || 'http'}://${process.env.API_HOST || 'localhost'}:${process.env.API_PORT || '8000'}`;

/** Wrap the stub so its first `validates` reply of the run fails with `message`. */
const failFirstValidates = async (page: Page, message: string): Promise<void> => {
    await page.addInitScript((text) => {
        type Frame = { type?: string; step?: string; status?: string; text?: string };
        type StubCtor = new (url: string) => { deliver(frame: Frame): void };
        const w = window as unknown as { WebSocket: StubCtor };
        const Base = w.WebSocket;
        let injected = false;
        w.WebSocket = class extends Base {
            deliver(frame: Frame): void {
                if (!injected && frame.type === 'success' && frame.step === 'validates') {
                    injected = true;
                    super.deliver({ ...frame, type: 'error', status: 'fail', text });
                    return;
                }
                super.deliver(frame);
            }
        } as StubCtor;
    }, message);
};

const runToCompletion = async (page: Page): Promise<void> => {
    const startBtn = page.locator('#startTestRunnerBtn');
    await expect(startBtn).toBeEnabled({ timeout: 20000 });
    await startBtn.click();
    await expect(page.locator('#startTestRunnerBtnLbl')).toHaveText('Tests Complete', { timeout: 60000 });
};

const noHorizontalScroll = (page: Page): Promise<boolean> =>
    page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('at 390 px the grid is closed and the page has no horizontal scroll', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await installReplyingWebSocketStub(page);
    await failFirstValidates(page, LONG_MESSAGE);
    await page.goto('/index.php');
    await runToCompletion(page);

    await expect(page.locator('#allChecks')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Show all checks' })).toHaveAttribute('aria-expanded', 'false');

    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText(LONG_MESSAGE);
    expect(await noHorizontalScroll(page)).toBe(true);

    // And the grid itself fits once opened.
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(panel).toBeHidden();
    await page.getByRole('button', { name: 'Show all checks' }).click();
    await expect(page.locator('#allChecks')).toBeVisible();
    await page.locator('#sourceDataHeader button').click();
    await expect(page.locator('#sourceDataTests')).toBeVisible();
    expect(await noHorizontalScroll(page)).toBe(true);
});

test('at 1440 px the grid is open', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await installReplyingWebSocketStub(page);
    await page.goto('/index.php');
    await expect(page.locator('#startTestRunnerBtn')).toBeEnabled({ timeout: 20000 });

    await expect(page.locator('#allChecks')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show all checks' })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#sourceDataTests .step-exists').first()).toBeVisible();
});

/**
 * Serve the API's own inventory with exactly one item advertising four steps, every other three.
 * Before the subgrid a shorter column's label absorbed the spare height, pushing its cards down.
 */
const serveOneFourStepItem = async (page: Page, request: APIRequestContext): Promise<void> => {
    const response = await request.get(`${apiBase()}/validations`);
    expect(response.ok()).toBe(true);
    const { litcal_validations } = await response.json() as { litcal_validations: { id: string; steps: string[] }[] };
    expect(litcal_validations.length).toBeGreaterThan(0);
    const doctored = litcal_validations.map((item, i) => ({
        ...item,
        steps: i === 0 ? ['exists', 'parses', 'validates', 'covers'] : ['exists', 'parses', 'validates'],
    }));
    await page.route('**/validations', (route) =>
        route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ litcal_validations: doctored }),
        }));
};

test('the first step cards of one grid line share the same top', async ({ page, request }) => {
    await page.setViewportSize(DESKTOP);
    await installReplyingWebSocketStub(page);
    await serveOneFourStepItem(page, request);
    await page.goto('/index.php');
    await expect(page.locator('#startTestRunnerBtn')).toBeEnabled({ timeout: 20000 });
    await expect(page.locator('.sourcedata-tests .step-covers')).toHaveCount(1);

    // The four-step item and a three-step neighbour on the same line.
    const boxes = await page.evaluate(() => {
        const four = document.querySelector('.sourcedata-tests .step-covers')!.parentElement!;
        const neighbour = (four.previousElementSibling ?? four.nextElementSibling)!;
        const firstCard = (col: Element) => col.querySelector('[data-step-label]')!.getBoundingClientRect();
        return {
            fourSteps: four.querySelectorAll('[data-step-label]').length,
            neighbourSteps: neighbour.querySelectorAll('[data-step-label]').length,
            four: { x: firstCard(four).x, y: firstCard(four).y, h: firstCard(four).height },
            neighbour: { x: firstCard(neighbour).x, y: firstCard(neighbour).y },
            fourTop: four.getBoundingClientRect().y,
            neighbourTop: neighbour.getBoundingClientRect().y,
        };
    });
    expect(boxes.fourSteps).toBe(4);
    expect(boxes.neighbourSteps).toBe(3);
    // Side by side on one line...
    expect(boxes.neighbour.x).not.toBe(boxes.four.x);
    expect(Math.abs(boxes.fourTop - boxes.neighbourTop)).toBeLessThan(1);
    // ...and their first cards level.
    expect(Math.abs(boxes.four.y - boxes.neighbour.y)).toBeLessThan(1);
});

test('"Show in grid" opens the grid and the item\'s section and scrolls the card into view', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await installReplyingWebSocketStub(page);
    await failFirstValidates(page, 'Schema validation error: /litcal/0/name must be string');
    await page.goto('/index.php');
    await runToCompletion(page);

    // The run ends in the unit-test section, so the failing source-data card's section is closed.
    await expect(page.locator('#allChecks')).toBeHidden();
    await expect(page.locator('#sourceDataTests')).not.toHaveClass(/\bshow\b/);

    await page.locator('#failureBinButton').click();
    const panel = page.locator('#failureBinPanel');
    await expect(panel).toBeVisible();
    await panel.getByRole('link', { name: 'Show in grid' }).click();

    // The bin steps aside: as a bottom sheet it would cover the card it just pointed at.
    await expect(panel).toBeHidden();
    await expect(page.locator('#allChecks')).toBeVisible();
    await expect(page.locator('#sourceDataTests')).toBeVisible();
    await expect(page.locator('#allChecksToggle')).toHaveAttribute('aria-expanded', 'true');
    const card = page.locator('#sourceDataTests .card-highlight');
    await expect(card).toHaveCount(1);
    await expect(card).toHaveClass(/bg-danger/);
    await expect(card).toBeInViewport();
    // Focus follows, so a keyboard or screen-reader user lands on the card, not back on the bin's button.
    // Found by its colour, since the highlight class is gone in two seconds.
    await expect(page.locator('#sourceDataTests .card.bg-danger')).toBeFocused();
    // The highlight is a moment's pointer, not a state.
    await expect(card).toHaveCount(0, { timeout: 4000 });
});

/**
 * The Resources page's grid: the same collapsed-on-a-phone, open-on-desktop behaviour, and a cell's
 * step cards level with its neighbours'. Its source-data labels are the long ones (file paths, ids).
 */
test('Resources at 390 px: the grid is closed, and once opened the page has no horizontal scroll', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await installReplyingWebSocketStub(page);
    await page.goto('/resources.php');
    await expect(page.locator('#startTestRunnerBtn')).toBeEnabled({ timeout: 20000 });
    await expect(page.locator('.sourcedata-tests > div').first()).toBeAttached();

    await expect(page.locator('#allChecks')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Show all checks' })).toHaveAttribute('aria-expanded', 'false');

    await page.getByRole('button', { name: 'Show all checks' }).click();
    await expect(page.locator('#allChecks')).toBeVisible();
    await expect(page.locator('#sourceDataTests')).toBeVisible();
    await page.locator('#resourceDataHeader button').click();
    await expect(page.locator('#resourceDataTests')).toBeVisible();
    await expect(page.locator('#sourceDataTests')).toBeHidden();
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.locator('#sourceDataHeader button').click();
    await expect(page.locator('#sourceDataTests')).toBeVisible();
    // The longest label really is long, and wraps inside its cell.
    const longest = await page.evaluate(() =>
        Math.max(...[...document.querySelectorAll('.sourcedata-tests > div > :first-child')].map((el) => (el.textContent ?? '').length)));
    expect(longest).toBeGreaterThan(20);
    expect(await noHorizontalScroll(page)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
});

test('Resources at 1440 px the grid is open', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await installReplyingWebSocketStub(page);
    await page.goto('/resources.php');
    await expect(page.locator('#startTestRunnerBtn')).toBeEnabled({ timeout: 20000 });

    await expect(page.locator('#allChecks')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Show all checks' })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#sourceDataTests .step-exists').first()).toBeVisible();
});

for (const container of ['.resourcedata-tests', '.sourcedata-tests']) {
    test(`Resources ${container}: cells on one grid line have their step cards on the same rows`, async ({ page }) => {
        await page.setViewportSize(DESKTOP);
        await installReplyingWebSocketStub(page);
        await page.goto('/resources.php');
        await expect(page.locator('#startTestRunnerBtn')).toBeEnabled({ timeout: 20000 });
        // Open the section holding the container (the resource-data one starts closed).
        const panel = page.locator(container).locator('xpath=ancestor::div[contains(@class,"accordion-collapse")]');
        if (!(await panel.evaluate((el) => el.classList.contains('show')))) {
            await panel.locator('xpath=preceding-sibling::h2//button').click();
        }
        await expect(panel).toBeVisible();
        // Measure once the accordion's transition is over, not while it is still animating.
        await expect(panel).not.toHaveClass(/\bcollapsing\b/);

        const rows = await page.evaluate((sel) => {
            const cells = [...document.querySelectorAll(`${sel} > div`)];
            // Group cells by their own top: those are one grid line.
            const lines = new Map<number, number[][]>();
            for (const cell of cells) {
                const top = Math.round(cell.getBoundingClientRect().y);
                const ys = [...cell.querySelectorAll('[data-step-label]')].map((c) => Math.round(c.getBoundingClientRect().y));
                lines.set(top, [...(lines.get(top) ?? []), ys]);
            }
            return [...lines.values()];
        }, container);
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.some((line) => line.length > 1)).toBe(true);
        // The stub normalises every inventory item to three steps (e2e/websocket-stub.ts), so cells
        // with mixed step counts are not exercised here.
        for (const line of rows) {
            const longest = line.reduce((a, b) => (b.length > a.length ? b : a));
            expect(longest.length).toBeGreaterThan(0);
            for (const ys of line) {
                expect(ys.length).toBeGreaterThan(0);
                expect(ys.length).toBe(longest.length);
                for (let i = 0; i < longest.length; i++) {
                    expect(Math.abs(ys[i] - longest[i])).toBeLessThanOrEqual(1);
                }
            }
        }
    });
}
