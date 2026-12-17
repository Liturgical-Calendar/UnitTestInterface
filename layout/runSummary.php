<?php

/**
 * The run at a glance: progress bar, live region, failure bin button and feed.
 * Shared by the Calendars and Resources pages; the runner script feeds it (see assets/js/runSummary.js).
 */

?>
<!-- The run at a glance: progress, the last few steps, and the bin every failure lands in.
     Fed from the page's runner script where failures are counted, so the bin's count is #failedCount's. -->
<div id="runSummary" class="mb-3">
    <div class="d-flex align-items-center gap-2 mb-2">
        <div id="runProgress" class="progress flex-grow-1" role="progressbar"
            aria-label="<?php echo htmlspecialchars(_('Test run progress'), ENT_QUOTES); ?>"
            aria-valuenow="0" aria-valuemin="0" aria-valuemax="0">
            <div class="progress-bar" style="width: 0%"></div>
        </div>
        <span id="runProgressText" class="text-nowrap small"><?php
            /* translators: %1$s: steps finished so far; %2$s: steps in the whole run */
            echo sprintf(_('%1$s / %2$s'), '0', '0');
        ?></span>
    </div>
    <!-- The bar's attributes and the bin's count change on every frame, so neither is a live region;
         this is what a screen reader hears (progress and failed count), and the page's runner script writes it at
         most every few seconds so it is not flooded. -->
    <span id="runProgressAnnounce" class="visually-hidden" aria-live="polite"></span>
    <div class="d-flex flex-wrap align-items-start gap-3">
        <button id="failureBinButton" type="button" class="btn btn-secondary" aria-haspopup="dialog"
            data-bs-toggle="offcanvas" data-bs-target="#failureBinPanel" aria-controls="failureBinPanel"
        ><i class="fas fa-circle-xmark fa-fw" aria-hidden="true"></i> <span id="failureBinCount"><?php
            /* translators: %d: the number of failed steps */
            echo sprintf(ngettext('%d failed', '%d failed', 0), 0);
        ?></span> <span class="visually-hidden"><?php echo _('Show failures'); ?></span></button>
        <ul id="runFeed" class="run-feed list-unstyled small mb-0" aria-hidden="true"></ul>
    </div>
</div>
