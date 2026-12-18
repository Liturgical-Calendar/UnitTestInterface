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

$path = rawurldecode(parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/');

foreach (explode('/', $path) as $segment) {
    if ('' !== $segment && '.' === $segment[0]) {
        http_response_code(404);
        echo 'Not Found';
        return true;
    }
}

return false;
