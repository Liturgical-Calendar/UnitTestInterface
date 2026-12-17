import { test, expect } from '@playwright/test';

/**
 * The disclaimer footer must flow after the page content. It used to be `fixed-bottom`, which
 * pinned it over the last rows of the results (and over the failure bin that now lives there).
 */
const VIEWPORTS = [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
];

for (const path of ['/', '/resources.php']) {
    for (const viewport of VIEWPORTS) {
        test(`the footer starts below the end of the main content on ${path} at ${viewport.width}x${viewport.height}`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await page.goto(path);
            // The page grows as its datasets arrive; measure only once it has settled.
            await expect(page.locator('#startTestRunnerBtn')).toBeEnabled({ timeout: 20000 });
            const footer = page.locator('footer');
            await footer.scrollIntoViewIfNeeded();
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));

            const position = await footer.evaluate((el) => getComputedStyle(el).position);
            expect(position).not.toBe('fixed');

            // One evaluate, so main and footer are measured in the same layout.
            const { mainBottom, footerTop } = await page.evaluate(() => ({
                mainBottom: document.querySelector('main')!.getBoundingClientRect().bottom,
                footerTop: document.querySelector('footer')!.getBoundingClientRect().top,
            }));
            expect(footerTop).toBeGreaterThanOrEqual(mainBottom);
        });
    }
}
