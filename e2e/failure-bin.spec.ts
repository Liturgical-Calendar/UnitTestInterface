import { test, expect, Page } from '@playwright/test';

/**
 * The failure bin (assets/js/failureBin.js): a button with a live count and a list of every failed
 * step with its message. The module is imported directly in the page, as result-painting.spec.ts
 * does; the button and list are built here because the page markup arrives separately.
 */

const strings = {
    failed: '%d failed',
    unreadable: 'unreadable',
    noReply: 'no reply',
    unrecorded: '%d not recorded',
    showInGrid: 'Show in grid',
    empty: 'Nothing failed',
    unknown: 'unknown',
};

type Fixture = { text: string; btnClass: string; live: string | null; groups: number; list: string; count: number };

/** Build button + list, create a bin, run `body` against it, and report what the DOM looks like. */
const run = async (page: Page, body: string): Promise<Fixture> =>
    page.evaluate(
        async ({ s, code }) => {
            const specifier = '/assets/js/failureBin.js';
            const mod = (await import(specifier)) as {
                createFailureBin: (o: { button: Element; list: Element; strings: typeof s }) => {
                    add: (e: unknown) => void;
                    addUnrecorded: (n: number) => void;
                    reset: () => void;
                    count: () => number;
                };
            };
            const button = document.createElement('button');
            button.className = 'btn btn-secondary';
            const list = document.createElement('div');
            document.body.append(button, list);
            const bin = mod.createFailureBin({ button, list, strings: s });
            const entry = (section: string, item: string) => ({
                phase: 'sourceData',
                section,
                item,
                step: 'validates',
                message: 'boom',
                card: null,
            });
            new Function('bin', 'entry', code)(bin, entry);
            return {
                text: button.textContent ?? '',
                btnClass: button.className,
                live: button.querySelector('[aria-live]')?.getAttribute('aria-live') ?? null,
                groups: list.querySelectorAll('[data-section]').length,
                list: list.textContent ?? '',
                count: bin.count(),
            };
        },
        { s: strings, code: body },
    );

test.beforeEach(async ({ page }) => {
    await page.goto('/');
});

test('a new bin reads "0 failed", is grey, and shows the empty line', async ({ page }) => {
    const r = await run(page, '');
    expect(r.text).toContain('0 failed');
    expect(r.btnClass).toContain('btn-secondary');
    expect(r.btnClass).not.toContain('btn-danger');
    expect(r.list).toContain('Nothing failed');
    expect(r.live).toBe('polite');
});

test('adding two entries in two sections renders two groups and reads "2 failed" in red', async ({ page }) => {
    const r = await run(page, 'bin.add(entry("A","x")); bin.add(entry("B","y"));');
    expect(r.groups).toBe(2);
    expect(r.text).toContain('2 failed');
    expect(r.btnClass).toContain('btn-danger');
    expect(r.btnClass).not.toContain('btn-secondary');
    expect(r.list).not.toContain('Nothing failed');
});

test('addUnrecorded(3) adds one entry and the count grows by 3', async ({ page }) => {
    const r = await run(page, 'bin.addUnrecorded(3);');
    expect(r.count).toBe(3);
    expect(r.text).toContain('3 failed');
    expect(r.list).toContain('3 not recorded');
});

test('reset() empties it back to 0', async ({ page }) => {
    const r = await run(page, 'bin.add(entry("A","x")); bin.reset();');
    expect(r.count).toBe(0);
    expect(r.text).toContain('0 failed');
    expect(r.btnClass).toContain('btn-secondary');
    expect(r.groups).toBe(0);
    expect(r.list).toContain('Nothing failed');
});

test('a message containing <b> is shown as text', async ({ page }) => {
    const html = await page.evaluate(async (s) => {
        const specifier = '/assets/js/failureBin.js';
        const { createFailureBin } = (await import(specifier)) as {
            createFailureBin: (o: unknown) => { add: (e: unknown) => void };
        };
        const button = document.createElement('button');
        const list = document.createElement('div');
        createFailureBin({ button, list, strings: s }).add({
            phase: null,
            section: 'S',
            item: 'i',
            step: 'st',
            message: '<b>bold</b>',
            card: null,
        });
        return { bold: list.querySelectorAll('b').length, text: list.textContent ?? '' };
    }, strings);
    expect(html.bold).toBe(0);
    expect(html.text).toContain('<b>bold</b>');
});

test('describeCard reads section, item and step from data attributes and returns "" for missing ones', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const specifier = '/assets/js/failureBin.js';
        const { describeCard } = (await import(specifier)) as {
            describeCard: (c: Element) => { section: string; item: string; step: string };
        };
        const root = document.createElement('div');
        root.innerHTML =
            '<div class="accordion-item" data-section-label="Sec"><div data-item-label="Itm">' +
            '<div id="full" data-step-label="Stp"></div><div id="bare"></div></div></div>';
        document.body.append(root);
        return {
            full: describeCard(root.querySelector('#full') as Element),
            bare: describeCard(document.createElement('div')),
        };
    });
    expect(r.full).toEqual({ section: 'Sec', item: 'Itm', step: 'Stp' });
    expect(r.bare).toEqual({ section: '', item: '', step: '' });
});

test('"Show in grid" appears only with a card and dispatches failurebin:showcard', async ({ page }) => {
    const r = await page.evaluate(async (s) => {
        const specifier = '/assets/js/failureBin.js';
        const { createFailureBin } = (await import(specifier)) as {
            createFailureBin: (o: unknown) => { add: (e: unknown) => void };
        };
        const list = document.createElement('div');
        const bin = createFailureBin({ button: document.createElement('button'), list, strings: s });
        const card = document.createElement('div');
        bin.add({ phase: null, section: 'S', item: 'i', step: 'a', message: 'm', card: null });
        const without = list.querySelectorAll('a, button').length;
        bin.add({ phase: null, section: 'S', item: 'i', step: 'b', message: 'm', card });
        let got: Element | null = null;
        document.addEventListener('failurebin:showcard', (e) => {
            got = (e as CustomEvent).detail.card;
        });
        (list.querySelector('a, button') as HTMLElement).click();
        return { without, links: list.querySelectorAll('a, button').length, same: got === card };
    }, strings);
    expect(r.without).toBe(0);
    expect(r.links).toBe(1);
    expect(r.same).toBe(true);
});

test('addUnrecorded ignores zero, negative and non-numeric counts', async ({ page }) => {
    const r = await run(page, 'bin.addUnrecorded(0); bin.addUnrecorded(-2); bin.addUnrecorded(NaN); bin.addUnrecorded("3");');
    expect(r.count).toBe(0);
    expect(r.text).toContain('0 failed');
    expect(r.list).not.toContain('not recorded');
    expect(r.list).toContain('Nothing failed');
});

test('the unrecorded entry is its message alone, under no section heading', async ({ page }) => {
    const r = await run(page, 'bin.addUnrecorded(2);');
    expect(r.groups).toBe(0);
    expect(r.list).not.toContain('unknown');
    expect(r.list.trim()).toBe('2 not recorded');
});

test('an entry with no message renders an empty message, not "undefined"', async ({ page }) => {
    const r = await run(page, 'const e = entry("A","x"); delete e.message; bin.add(e);');
    expect(r.list).not.toContain('undefined');
    expect(r.count).toBe(1);
});

test('a count string may be a function of the count, for plural forms', async ({ page }) => {
    const r = await page.evaluate(async (s) => {
        const specifier = '/assets/js/failureBin.js';
        const { createFailureBin } = (await import(specifier)) as {
            createFailureBin: (o: unknown) => { add: (e: unknown) => void; addUnrecorded: (n: number) => void };
        };
        const button = document.createElement('button');
        const list = document.createElement('div');
        const bin = createFailureBin({
            button,
            list,
            strings: { ...s, failed: (n: number) => `${n} F${n === 1 ? '' : 's'}`, unrecorded: (n: number) => `${n} U${n === 1 ? '' : 's'}` },
        });
        bin.addUnrecorded(1);
        return { button: button.textContent ?? '', list: list.textContent ?? '' };
    }, strings);
    expect(r.button).toBe('1 F');
    expect(r.list.trim()).toBe('1 U');
});

test('the page gives each plural category of its locale its own form', async ({ page, baseURL }) => {
    // Polish has one, few and many for whole numbers, which a singular/plural pair cannot cover.
    await page.context().addCookies([{ name: 'currentLocale', value: 'pl', url: baseURL ?? 'http://127.0.0.1:3013' }]);
    await page.goto('/');
    const forms = await page.evaluate(() => {
        const config = (window as unknown as { LitCalConfig: { failureBinStrings: Record<string, unknown> } }).LitCalConfig;
        return { failed: config.failureBinStrings.failed, unrecorded: config.failureBinStrings.unrecorded };
    });
    for (const f of [forms.failed, forms.unrecorded]) {
        expect(Object.keys(f as object)).toEqual(expect.arrayContaining(['one', 'few', 'many', 'other']));
    }
});
