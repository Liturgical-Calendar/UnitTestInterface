import { test, expect, Page } from '@playwright/test';

/**
 * A unit test's `excludes` keeps it off the calendars it names.
 *
 * The API renamed the legacy `filter` to `excludes` (API #767), but the page went on reading only
 * `filter`, so the first test to use `excludes` (Mary Mother of the Church, excluded for Poland)
 * still ran on the calendar it was taken off, and failed there. The pure scope logic is pinned in
 * ws-protocol.spec.ts; this pins the page against what the live API really serves.
 */

const apiBase = `${process.env.API_PROTOCOL || 'http'}://${process.env.API_HOST || 'localhost'}:${process.env.API_PORT || '8000'}`;

const renderedTests = async (page: Page): Promise<string[]> =>
    page.locator('#specificUnitTestsAccordion > .accordion-item').evaluateAll(
        (items) => items.map((item) => (item as HTMLElement).dataset.itemLabel ?? '')
    );

test('a test excluded for a nation is not scaffolded for that nation', async ({ page, request }) => {
    const tests = (await (await request.get(`${apiBase}/tests`)).json()).litcal_tests;
    const excluded = tests.find((t: any) =>
        'string' === typeof t.excludes?.national_calendar
        && undefined === (t.applies_to?.national_calendar ?? t.applies_to?.national_calendars)
        && 'roman' === (t.applies_to?.rite ?? 'roman')
    );
    test.skip(undefined === excluded, 'the API serves no Roman test that excludes a single nation');
    const nation: string = excluded.excludes.national_calendar;
    const metadata = (await (await request.get(`${apiBase}/calendars`)).json()).litcal_metadata;
    const nations: string[] = metadata.national_calendars.map((n: { calendar_id: string }) => n.calendar_id);
    test.skip(false === nations.includes(nation), `the API has no national calendar ${nation}`);
    const other = nations.find((n) => n !== nation && 'VA' !== n);
    test.skip(undefined === other, 'no second national calendar to compare against');

    await page.goto('/');
    // Attached, not visible: the section starts collapsed.
    await page.waitForSelector('#specificUnitTestsAccordion > .accordion-item', { state: 'attached', timeout: 15000 });

    await page.selectOption('#APICalendarSelect', other as string);
    await expect.poll(() => renderedTests(page)).toContain(excluded.name);

    await page.selectOption('#APICalendarSelect', nation);
    await expect.poll(() => renderedTests(page)).not.toContain(excluded.name);
    expect((await renderedTests(page)).length).toBeGreaterThan(0);
});
