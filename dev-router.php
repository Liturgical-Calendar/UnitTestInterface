<?php

/**
 * Router script for PHP's built-in web server (development only).
 *
 * The built-in server serves every file under its document root, dotfiles included, so a request for
 * `/.env.local` or `/.env.development` would return the file that holds LITCAL_API_KEY. This router answers
 * 404 for any request whose path has a segment starting with a dot, and otherwise returns false so the
 * server handles the request as usual (static files, scripts, and PATH_INFO such as `api-proxy.php/calendars`).
 *
 * Usage: php -S localhost:3003 dev-router.php
 */

$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);

// parse_url() gives null for `//.env.local` and false for `///.env.local`: refuse what it cannot
// parse instead of falling back to `/`, which would let those requests through to the native handler.
if (!is_string($path)) {
    http_response_code(404);
    echo 'Not Found';
    return true;
}

// Split on backslashes too: PHP on Windows treats `\` as a path separator, so `/\.env.local` names a dotfile.
foreach (preg_split('#[/\\\\]#', rawurldecode($path)) ?: [] as $segment) {
    if ('' !== $segment && '.' === $segment[0]) {
        http_response_code(404);
        echo 'Not Found';
        return true;
    }
}

return false;
