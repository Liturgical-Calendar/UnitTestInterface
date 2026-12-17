<?php

namespace LiturgicalCalendar\UnitTestInterface;

/**
 * Versioned addresses for this site's own scripts and stylesheets.
 *
 * The server sends them with no caching instruction, so a browser decides for itself how long a
 * copy stays fresh, and a file unchanged for months can be reused for days. After a deploy a phone
 * then ran a new page against last week's script: the counters it already knew moved, the new
 * progress bar never did. Each address here carries the file's modification time, so a changed
 * file has a new address no browser has cached.
 *
 * Modules load one another by relative specifier (`./common.js`), which a query string on the page
 * script does not reach, so the scripts are also listed in the page's import map, each mapped to its
 * versioned address. That covers every way a module is reached: the page script, its imports, and
 * a dynamic `import()`.
 */
final class AssetVersions
{
    /**
     * The site-relative address of `$path` with its modification time appended, or `$path` as
     * given when the file cannot be read.
     *
     * @param string $path A path relative to the site root, such as `assets/js/index.js`.
     */
    public static function url(string $path): string
    {
        $mtime = @filemtime(self::root() . '/' . $path);
        return false === $mtime ? $path : $path . '?v=' . $mtime;
    }

    /**
     * Import map entries mapping each script in `assets/js/` to its versioned address.
     *
     * Keys are document-relative, like the page script's own `src`, so they resolve to the same
     * URL a relative import from inside `assets/js/` resolves to.
     *
     * @return array<string,string>
     */
    public static function moduleImports(): array
    {
        $imports = [];
        foreach (glob(self::root() . '/assets/js/*.js') ?: [] as $file) {
            $path = 'assets/js/' . basename($file);
            $imports['./' . $path] = './' . self::url($path);
        }
        ksort($imports);
        return $imports;
    }

    private static function root(): string
    {
        return dirname(__DIR__);
    }
}
