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

// Check the raw request target, not parse_url()'s path: for `//.git/config` parse_url() reads `.git` as a host
// and returns `/config`, which hides the dotfile segment. Cut the query string off by hand instead.
$target = (string) ($_SERVER['REQUEST_URI'] ?? '/');
$path   = rawurldecode(substr($target, 0, strcspn($target, '?#')));

// Split on backslashes too: PHP on Windows treats `\` as a path separator, so `/\.env.local` names a dotfile.
foreach (preg_split('#[/\\\\]#', $path) ?: [] as $segment) {
    if ('' !== $segment && '.' === $segment[0]) {
        http_response_code(404);
        echo 'Not Found';
        return true;
    }
}

return false;
