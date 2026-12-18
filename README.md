# Unit Test Interface

A web page that opens a websocket (`wss://litcal-test.johnromanodorazio.com`) which communicates with the [unit test server](https://github.com/Liturgical-Calendar/LiturgicalCalendarAPI/blob/development/LitCalTestServer.php),
sends unit test requests in succession and collects the response data asynchronously, showing results graphically on the page as they come in.

The UI implements native ES6 JavaScript, `Bootstrap 5`, and `Font Awesome`.

External assets are loaded from `cdnjs.cloudflare.com` (Bootstrap, Font Awesome) and
`cdn.jsdelivr.net` (sb-admin styles, `@liturgical-calendar/components-js`).

## Some notes about the Unit Test server

The websocket **server** is at [Liturgical-Calendar/LiturgicalCalendarAPI/blob/development/public/LitCalTestServer.php](https://github.com/Liturgical-Calendar/LiturgicalCalendarAPI/blob/development/public/LitCalTestServer.php).

The **main logic** for the Unit Test server is at [Liturgical-Calendar/LiturgicalCalendarAPI/blob/development/src/Health.php](https://github.com/Liturgical-Calendar/LiturgicalCalendarAPI/blob/development/src/Health.php).

The Unit Test server implements [cboden/ratchet](https://github.com/ratchetphp/Ratchet) to create the websocket server that listens for client connections.

The Unit Test server also implements [swaggest/json-schema](https://github.com/swaggest/php-json-schema) to validate JSON source files or outputs against predefined schemas.

## Local environment

Both the **Liturgical Calendar API** and the **Websocket Server** must be running in order for the Unit Test Interface to work.
There are two ways to get a working local environment: the full docker stack, or running the services natively.

### Option 1: full docker stack

The [LiturgicalCalendarFrontend](https://github.com/Liturgical-Calendar/LiturgicalCalendarFrontend) repository provides a
docker compose stack that runs everything needed (API + websocket server, PostgreSQL, auth services, and this test interface):

```bash
cd ../LiturgicalCalendarFrontend
docker compose up -d
```

The test interface is then available at `http://localhost:3003`. The `litcal-tests` service bind-mounts this repository,
so local changes to PHP / JS / assets are picked up live without rebuilding the image.

### Option 2: without docker

1. **Start PostgreSQL** — the API requires a database connection on every request. The simplest option is the API repo's own db service
   (or point `DB_HOST` / `DB_PORT` in the API's `.env.local` at a native PostgreSQL instance):

   ```bash
   cd ../LiturgicalCalendarAPI
   docker compose up -d db litcal-migrate
   ```

2. **Start the API and the websocket server** (from the LiturgicalCalendarAPI repository):

   ```bash
   composer start      # API on localhost:8000
   composer ws:start   # websocket server on localhost:8082
   ```

3. **Start the test interface** (from this repository):

   ```bash
   composer install
   PHP_CLI_SERVER_WORKERS=6 php -S localhost:3003 dev-router.php
   ```

   The `dev-router.php` router script makes the built-in server answer 404 for any dotfile path. Without it, `php -S` serves
   `/.env.local` and `/.env.development` — which hold `LITCAL_API_KEY` — to anyone who can reach the port. The built-in server
   is for local development only: keep it bound to `localhost` and never expose it on a network.

If either the Liturgical Calendar API or the Websocket Server are running on ports other than the defaults (`8000` and `8082`),
you will need to adjust the `API_PROTOCOL`, `API_HOST`, `API_PORT` and `WS_PROTOCOL`, `WS_HOST`, `WS_PORT` environment variables
in an `.env.local` file (or in an `.env.development` file for the development environment). See the `.env.example` file for more defaults.

### When the API requires API keys

If the API runs with `REQUIRE_API_KEY=true`, data requests without a valid key are answered with 401
(`/auth/*` and `OPTIONS` preflights need no key). A key delivered to a browser is public, so this interface
never sends one from the page: it must be run with the server-side proxy on.

1. Set `API_PROXY_ENABLED=true`. The pages then read `/calendars`, `/tests`, `/missals` and `/validations`
   from `api-proxy.php` on this same origin, which adds the key server-side.
   The pages request paths such as `api-proxy.php/calendars`, so the web server must populate `PATH_INFO` (PHP's built-in
   server does). To check routing before blaming the key, request `api-proxy.php/calendars` directly: a 404 reading
   `Received: (none)` means `PATH_INFO` is absent (a routing problem, not an API-key one) and the query form
   `api-proxy.php?route=calendars` can be used to diagnose the proxy itself. Only a 503 from the **path form**
   (`api-proxy.php/calendars`, with the proxy still disabled) confirms the routing the pages need: the query form can answer
   503 even when `PATH_INFO` is absent.
2. Set `LITCAL_API_KEY` to a **system key**, minted with `mint-official-key.php` in the API repository
   (format `litcal_live_` or `litcal_test_` followed by 32 lowercase hex characters). It stays on the server and is
   never written into a page or a script.
3. Set `WS_API_KEY` in the **API's** environment (not here), so that the WebSocket test server can authenticate
   its own calls to the API. The runner sends the real API URLs to that server as each check's `sourceFile`,
   so those checks do not go through the proxy.

With the proxy off, a key-requiring API answers the pages' requests with 401.

> [!IMPORTANT]
> **WSL2 users (browser on Windows):** set `WS_HOST=127.0.0.1` instead of `localhost` when running the websocket server natively.
> Windows browsers resolve `localhost` to IPv6 `::1` first, but WSL does not forward Windows-side IPv6 loopback connections
> into the WSL VM (in either NAT or mirrored networking mode — only IPv4 loopback passes through), so the connection is
> closed immediately. HTTP requests recover by falling back to IPv4, WebSockets do not. Binding the websocket server to IPv6
> inside WSL (e.g. `WS_HOST="[::]"` in the API's `.env.local`) does not help, since the Windows-to-WSL `::1` path itself is
> missing; connecting explicitly via `127.0.0.1` is the reliable workaround.
> Leave `API_HOST=localhost`: the websocket server matches resource URLs against the API's configured host when resolving
> JSON schemas, so `127.0.0.1` there would make the base API path's schema-validation checks fail.
> The docker stack is unaffected because Docker Desktop's proxy listens on both IPv4 and IPv6 on the Windows side.

If you have the Liturgical Calendar API loaded in the same VSCode workspace as the Unit Test Interface,
you can easily launch the API and the websocket server by using <kbd>CTRL</kbd>+<kbd>SHIFT</kbd>+<kbd>B</kbd> (<kbd>CMD</kbd>+<kbd>SHIFT</kbd>+<kbd>B</kbd> on macOS)
and launching the related tasks `litcal-api-with-browser` (or `api-server-no-browser`) and `litcal-tests-websockets`.
Then you can launch the Unit Test Interface via its own task `litcal-tests-webui`.
