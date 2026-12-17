import { test, expect } from '@playwright/test';
import { dropStubRoutes } from './websocket-stub';

test.afterEach(dropStubRoutes);

/**
 * Every script and stylesheet of this site is requested at a versioned address (`?v=<mtime>`), so
 * a browser can never pair a new page with a cached copy of an older script. The page script's
 * imports are reached through the import map, which is what versions them.
 */
for (const pageName of ['index', 'resources']) {
    test(`${pageName}.php requests its own scripts and stylesheets only at versioned addresses`, async ({ page }) => {
        const own: string[] = [];
        page.on('request', request => {
            const url = new URL(request.url());
            if (/^\/assets\/(js|css)\/[^/]+\.(js|css)$/.test(url.pathname)) {
                own.push(url.pathname + url.search);
            }
        });
        await page.goto(`/${pageName}.php`);
        await page.waitForLoadState('networkidle');

        // The page script and at least one module it imports, plus the shared stylesheet.
        expect(own).toContainEqual(expect.stringMatching(new RegExp(`^/assets/js/${pageName}\\.js\\?v=\\d+$`)));
        expect(own).toContainEqual(expect.stringMatching(/^\/assets\/js\/common\.js\?v=\d+$/));
        expect(own).toContainEqual(expect.stringMatching(/^\/assets\/css\/common\.css\?v=\d+$/));
        expect(own.filter(address => !/\?v=\d+$/.test(address))).toEqual([]);
    });
}
