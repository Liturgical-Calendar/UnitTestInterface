<?php

/**
 * A stand-in for an API running with `REQUIRE_API_KEY=true`, used only by `api-key-proxy.spec.ts`.
 *
 * Answers 401 to any request that does not carry `X-Api-Key: <STUB_API_KEY>`, and otherwise 200 with
 * the smallest JSON the runner pages can parse for that route. Every request is appended to
 * `STUB_LOG` (one JSON line each: path, whether the key matched) so the spec can assert exactly which
 * routes reached the "API" and how.
 *
 * Used as `php -S host:port <this file>`: a router script answers every path.
 */

declare(strict_types=1);

$path  = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$given = $_SERVER['HTTP_X_API_KEY'] ?? null;
$ok    = is_string($given) && '' !== $given && hash_equals((string) getenv('STUB_API_KEY'), $given);

$log = getenv('STUB_LOG');
if (is_string($log) && '' !== $log) {
    file_put_contents($log, json_encode(['path' => $path, 'keyed' => $ok]) . "\n", FILE_APPEND | LOCK_EX);
}

header('Content-Type: application/json');

if (false === $ok) {
    http_response_code(401);
    echo json_encode(['type' => 'about:blank', 'title' => 'Unauthorized', 'status' => 401, 'detail' => 'A valid API key is required.']);
    exit;
}

$bodies = [
    '/calendars'   => [
        'litcal_metadata' => [
            'national_calendars'    => [],
            'diocesan_calendars'    => [],
            'wider_regions'         => [],
            'diocesan_groups'       => [],
            'general_calendar'      => [],
            'locales'               => ['en'],
            'rites'                 => ['roman'],
        ],
    ],
    '/tests'       => ['litcal_tests' => []],
    '/missals'     => ['litcal_missals' => []],
    '/validations' => ['litcal_validations' => []],
];

echo json_encode($bodies[$path] ?? new stdClass());
