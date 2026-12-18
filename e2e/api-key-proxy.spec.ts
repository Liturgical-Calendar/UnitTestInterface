import { test, expect, Page } from '@playwright/test';
import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';

/**
 * With the API requiring keys (`REQUIRE_API_KEY=true`), every keyed request either runner page makes
 * must travel through `api-proxy.php`, which attaches the system key server-side.
 *
 * The upstream is a stub that answers 401 to anything without the right `X-Api-Key` and 200 otherwise
 * (see `fixtures/keyed-upstream-stub.php`), so a request that bypassed the proxy could not succeed,
 * and the stub's log says which routes arrived and whether they were keyed. The key itself must never
 * reach the browser: not the HTML, and not any script this origin serves.
 *
 * As in `api-proxy-upstream.spec.ts`, each test spawns its own app server with
 * `-d variables_order=EGPCS`, because behaviour is decided by the environment the app starts with.
 */

const REPO_ROOT = path.resolve(__dirname, '..');
const STUB = path.join(__dirname, 'fixtures', 'keyed-upstream-stub.php');
// A dummy in the real key format: litcal_(live|test)_ + 32 lowercase hex.
const KEY = 'litcal_test_0123456789abcdef0123456789abcdef';
const KEY_PATTERN = /litcal_(live|test)_[0-9a-f]{32}/;
const ROUTES = ['calendars', 'tests', 'missals', 'validations'];

const freePort = (): Promise<number> =>
    new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address() as net.AddressInfo;
            probe.close(() => resolve(port));
        });
    });

const started: ChildProcess[] = [];

const waitUntilAnswering = async (url: string, timeoutMs = 15000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        try {
            const res = await fetch(url);
            if (res.status < 500) {
                return;
            }
        } catch {
            // Not up yet.
        }
        if (Date.now() > deadline) {
            throw new Error(`No PHP server answered at ${url} within ${timeoutMs}ms.`);
        }
        await new Promise((r) => setTimeout(r, 100));
    }
};

const startPhpServer = async (args: string[], env: Record<string, string>, port: number, workers = 1): Promise<void> => {
    const child = spawn('php', ['-d', 'variables_order=EGPCS', '-S', `127.0.0.1:${port}`, ...args], {
        cwd: REPO_ROOT,
        env: { PATH: process.env.PATH ?? '', PHP_CLI_SERVER_WORKERS: String(workers), ...env },
        stdio: 'ignore',
    });
    started.push(child);
    await waitUntilAnswering(`http://127.0.0.1:${port}/`);
};

let logFile: string;

/** The stub plus this app pointed at it. Returns the app origin and the stub's origin. */
const startStack = async (appEnv: Record<string, string>): Promise<{ app: string, stub: string }> => {
    logFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'litcal-keyed-stub-')), 'requests.log');
    const stubPort = await freePort();
    await startPhpServer([STUB], { STUB_API_KEY: KEY, STUB_LOG: logFile }, stubPort);

    const appPort = await freePort();
    // Multi-worker: api-proxy.php holds a worker for its blocking upstream call.
    await startPhpServer(['-t', REPO_ROOT, path.join(REPO_ROOT, 'dev-router.php')], {
        APP_ENV: 'production',
        API_PROTOCOL: 'http',
        API_HOST: '127.0.0.1',
        API_PORT: String(stubPort),
        // Explicit, so the repository's .env files cannot point the proxy elsewhere or add a base path.
        API_INTERNAL_URL: '',
        API_BASE_PATH: '',
        ...appEnv,
    }, appPort, 6);
    return { app: `http://127.0.0.1:${appPort}`, stub: `http://127.0.0.1:${stubPort}` };
};

const stubLog = (): { path: string, keyed: boolean }[] => {
    if (false === fs.existsSync(logFile)) {
        return [];
    }
    return fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
};

test.afterEach(() => {
    while (started.length > 0) {
        started.pop()?.kill();
    }
});

/** Load a runner page and collect everything the browser requested and every same-origin script. */
const loadPage = async (page: Page, app: string, pagePath: string) => {
    const requested: string[] = [];
    const proxied: { route: string, status: number }[] = [];
    const scripts: string[] = [];
    const reads: Promise<void>[] = [];
    page.on('request', (req) => requested.push(req.url()));
    page.on('response', (res) => {
        const url = res.url();
        const m = url.match(/\/api-proxy\.php\/(\w+)/);
        if (m) {
            proxied.push({ route: m[1], status: res.status() });
        }
        if (url.startsWith(app) && /\.js(\?|$)/.test(url)) {
            reads.push(
                res.text().then(
                    (text) => {
                        scripts.push(text);
                    },
                    () => {
                        // A redirected or aborted response has no body to read.
                    }
                )
            );
        }
    });
    const html = await (await page.request.get(`${app}${pagePath}`)).text();
    await page.goto(`${app}${pagePath}`);
    await page.waitForLoadState('networkidle');
    await Promise.all(reads);
    return { html, requested, proxied, scripts };
};

for (const [name, pagePath, routes] of [
    ['index.php', '/', ROUTES],
    ['resources.php', '/resources.php', ['calendars', 'missals', 'validations']],
] as const) {
    test(`${name} reads its keyed routes through the proxy, which attaches the key`, async ({ page }) => {
        const { app, stub } = await startStack({ API_PROXY_ENABLED: 'true', LITCAL_API_KEY: KEY });
        const seen = await loadPage(page, app, pagePath);

        for (const route of routes) {
            expect(seen.proxied.filter((p) => p.route === route).map((p) => p.status), route).toContain(200);
        }
        // Nothing keyed went to the API from the browser.
        // (`/auth/*` needs no key and is called by the browser directly; it is not a keyed route.)
        expect(seen.requested.filter((u) => u.startsWith(stub) && false === u.includes('/auth/'))).toEqual([]);
        // And nothing unkeyed reached the API at all: the stub saw only keyed requests.
        // (`/` is this spec's own readiness probe.)
        const log = stubLog().filter((l) => '/' !== l.path && false === l.path.includes('/auth/'));
        expect(log.length).toBeGreaterThan(0);
        expect(log.filter((l) => false === l.keyed)).toEqual([]);
        for (const route of routes) {
            expect(log.map((l) => l.path), route).toContain(`/${route}`);
        }
        if ('/' === pagePath) {
            // index.php's only /calendars request is the library's (ApiClient.init), so this proves
            // components-js really loaded and ran through the proxy, rather than the page passing
            // because a CDN failure left the controls unbuilt.
            expect(log.filter((l) => '/calendars' === l.path)).toHaveLength(1);
            expect(await page.locator('#riteSelect option').count()).toBeGreaterThan(0);
            expect(await page.locator('#APICalendarSelect').count()).toBe(1);
        }
        // The system key is never delivered to the browser.
        expect(seen.html).not.toMatch(KEY_PATTERN);
        expect(seen.scripts.length).toBeGreaterThan(0);
        for (const script of seen.scripts) {
            expect(script).not.toMatch(KEY_PATTERN);
        }
    });
}
