<?php

// phpcs:disable PSR1.Files.SideEffects
include_once('layout/head.php');

?>
    <!-- Toasts. Anchored to the bottom-right of the viewport (issue #67): the stack used to be
         absolutely positioned at the document's top-right, which is exactly where the controls row
         and #startTestRunnerBtn sit, and it scrolled off with the page. See .page-toast-stack in
         assets/css/common.css for the click-through half of the fix. -->
    <div aria-live="polite" aria-atomic="true" class="position-relative" style="z-index:9999;">
        <div class="toast-container page-toast-stack position-fixed bottom-0 end-0 p-3">
            <div class="toast align-items-center text-white bg-danger border-0 p-3 shadow" aria-live="assertive" role="alert" id="websocket-error">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-circle-xmark fa-fw"></i><?php
                            echo _("There was an error opening the connection to the server over the websocket. Perhaps the server is offline?");
                        ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <div class="toast align-items-center text-white bg-success border-0 p-3 shadow" aria-live="assertive" role="alert" id="websocket-connected">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-circle-check fa-fw"></i> <?php echo _("WebSocket connected successfully!"); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <div class="toast align-items-center text-white bg-warning border-0 p-3 shadow" aria-live="assertive" role="alert" id="websocket-closed">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-triangle-exclamation fa-fw"></i> <?php echo _("WebSocket connection closed."); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <div class="toast align-items-center text-white bg-success border-0 p-3 shadow" aria-live="assertive" role="alert" id="tests-complete">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-circle-check fa-fw"></i> <?php echo _("All tests complete!"); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <div class="toast align-items-center text-white bg-success border-0 p-3 shadow" aria-live="assertive" role="alert" id="results-saved">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-floppy-disk fa-fw"></i> <?php echo _("Run results saved."); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <div class="toast align-items-center text-white bg-warning border-0 p-3 shadow" aria-live="assertive" role="alert" id="results-save-failed">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-triangle-exclamation fa-fw"></i> <?php echo _("Could not save run results."); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <div class="toast align-items-center text-white bg-secondary border-0 p-3 shadow" aria-live="assertive" role="alert" id="results-save-unauthenticated">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-circle-info fa-fw"></i> <?php echo _("Run complete. Log in to save it to Past Runs."); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <div class="toast align-items-center text-white bg-secondary border-0 p-3 shadow" aria-live="assertive" role="alert" id="results-save-forbidden">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-circle-info fa-fw"></i> <?php echo _("Run complete. You do not have permission to save it to Past Runs."); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <div class="toast align-items-center text-white bg-warning border-0 p-3 shadow" aria-live="assertive" role="alert" id="results-load-failed">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-triangle-exclamation fa-fw"></i> <?php echo _("Could not load run results."); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <div class="toast align-items-center text-white bg-danger border-0 p-3 shadow" aria-live="assertive" role="alert" id="controls-load-failed">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-triangle-exclamation fa-fw"></i> <?php echo _("Could not load the calendar controls."); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
            <!-- Distinct from #controls-load-failed on purpose: when /validations fails the controls
                 built fine, so saying they did not would be untrue. What is missing is the list of
                 things a run would check, and without it no run may be started (#63). -->
            <div class="toast align-items-center text-white bg-danger border-0 p-3 shadow" aria-live="assertive" role="alert" id="validations-load-failed">
                <div class="d-flex">
                    <div class="toast-body">
                        <i class="fas fa-triangle-exclamation fa-fw"></i> <?php echo _("Could not load the list of checks from the API, so no test run can be started. Try reloading the page."); ?>
                    </div>
                    <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
                </div>
            </div>
        </div>
    </div>

    <main class="pb-5" style="margin-top: 6em;">
    <div class="container-fluid">

        <div id="testsContainer">
            <div class="row mb-3 text-center g-2 litcaltests-header align-items-end">
                <!-- Both selects are rendered by liturgy-components-js and linked to one another
                     (issue #48); index.js mounts them into these wrappers. Empty on purpose —
                     server-rendered options would be discarded on mount. -->
                <div class="col-6 col-md-4 col-lg-2" id="riteSelectMount"></div>
                <div class="col-6 col-md-4 col-lg-2" id="calendarSelectMount"></div>
                <div class="col-6 col-md-4 col-lg-2">
                    <label for="APIResponseSelect" class="form-label"><?php echo _("Response Format"); ?></label>
                    <!-- Rendered disabled, like #startTestRunnerBtn above and for the same reason:
                         applyControlAvailability() enables it once the page knows whether this user
                         may run tests, so it never flashes enabled and then withdraws. -->
                    <select id="APIResponseSelect" class="form-select form-select-sm" disabled>
                        <!-- The floor only. The real list is populated client-side from the
                             `hello` frame's `capabilities.responseFormats` for this page's action
                             (populateResponseFormatSelect() in assets/js/wsProtocol.js): the server
                             is the authority on what it accepts, and the two pages accept different
                             sets. A literal list here was the last hand-maintained mirror of the
                             API's truth left in this repository. JSON is kept as a floor because
                             something must be selectable before the socket connects. -->
                        <option value="JSON">JSON</option>
                    </select>
                </div>
                <!-- Not gated on auth: reading stored runs is public (see results.php). The
                     permission gate moved to #startTestRunnerBtn, which is what actually writes. -->
                <div class="col-12 col-md-4 col-lg-2">
                    <label for="pastRunsSelect" class="form-label"><?php echo _("Past Runs"); ?></label>
                    <select id="pastRunsSelect" class="form-select form-select-sm">
                        <option value=""><?php echo _("— Live —"); ?></option>
                    </select>
                </div>
                <div class="col-12 col-md-4 col-lg-2">
                    <!-- `data-no-permission-title` is applied as the `title` by tryEnableBtn()
                         when the visitor lacks one of JwtAuth::RUN_TESTS_ROLES, so a disabled
                         button reads as a policy rather than as a bug. -->
                    <button id="startTestRunnerBtn" type="button"
                            class="btn btn-primary w-100" disabled
                            data-no-permission-title="<?php echo htmlspecialchars(_("You do not have permission to run tests."), ENT_QUOTES); ?>"
                    ><i class="fa fa-rotate fa-fw d-inline-block"></i> <span id="startTestRunnerBtnLbl"><?php
                        echo _("Run Tests");
                    ?></span></button>
                </div>
                <div class="col-12 col-lg-6">
                    <div class="test-status-row">
                        <div class="test-status-item text-white bg-success rounded-start">
                            <i class="fas fa-circle-check fa-fw"></i><span class="status-label"><?php echo _("Successful:"); ?></span> <span id="successfulCount" class="successfulCount">0</span>
                        </div>
                        <div class="test-status-item text-white bg-danger">
                            <i class="fas fa-circle-xmark fa-fw"></i><span class="status-label"><?php echo _("Failed:"); ?></span> <span id="failedCount" class="failedCount">0</span>
                        </div>
                        <div class="test-status-item text-white bg-dark rounded-end">
                            <i class="fas fa-stopwatch fa-fw"></i><span class="status-label"><?php
                                echo sprintf(_("Time (%s):"), "<span id=\"total-tests-count\"></span>");
                            ?></span> <span id="total-time">0</span>
                        </div>
                    </div>
                </div>
            </div>
            <!-- The run at a glance: progress, the last few steps, and the bin every failure lands in.
                 Fed from index.js where failures are counted, so the bin's count is #failedCount's. -->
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
                     this is what a screen reader hears (progress and failed count), and index.js writes it at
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
            <!-- Open from md up (index.js), closed on a phone, where the bin is where failures are read. -->
            <button id="allChecksToggle" type="button" class="btn btn-outline-secondary btn-sm mb-2 collapsed"
                data-bs-toggle="collapse" data-bs-target="#allChecks" aria-expanded="false" aria-controls="allChecks"
            ><i class="fas fa-table-cells fa-fw" aria-hidden="true"></i> <?php echo _('Show all checks'); ?></button>
            <div id="allChecks" class="collapse">
            <div class="accordion" id="testSuiteAccordion">
                <div class="accordion-item" data-section-label="<?php echo htmlspecialchars(_("VALIDATE SOURCE DATA"), ENT_QUOTES); ?>">
                    <h2 class="row g-0 accordion-header" id="sourceDataHeader">
                        <button class="accordion-button" type="button"
                            data-bs-toggle="collapse" data-bs-target="#sourceDataTests"
                            aria-expanded="true" aria-controls="sourceDataTests"
                        >
                            <div class="col-12 col-md-4 mb-2 mb-md-0"><i class="fas fa-file-import fa-fw"></i>&nbsp;<span><?php echo _("VALIDATE SOURCE DATA"); ?></span></div>
                            <div class="col-12 col-md-8">
                                <div class="test-status-row">
                                    <div class="test-status-item text-white test-results bg-success rounded-start">
                                        <i class="fas fa-circle-check fa-fw"></i><span class="status-label"><?php echo _("Successful:"); ?></span> <span id="successfulSourceDataTestsCount" class="successfulCount">0</span>
                                    </div>
                                    <div class="test-status-item text-white test-results bg-danger">
                                        <i class="fas fa-circle-xmark fa-fw"></i><span class="status-label"><?php echo _("Failed:"); ?></span> <span id="failedSourceDataTestsCount" class="failedCount">0</span>
                                    </div>
                                    <div class="test-status-item text-white test-results bg-dark rounded-end">
                                        <i class="fas fa-stopwatch fa-fw"></i><span class="status-label"><?php
                                            echo sprintf(_("Time (%s):"), "<span id=\"totalSourceDataTestsCount\"></span>");
                                        ?></span> <span id="totalSourceDataTestsTime">0</span>
                                    </div>
                                </div>
                            </div>
                        </button>
                    </h2>
                    <div id="sourceDataTests" class="accordion-collapse collapse show" aria-labelledby="sourceDataHeader" data-bs-parent="#testSuiteAccordion">
                        <div class="check-grid sourcedata-tests"></div>
                    </div>
                </div>
                <!-- The heading's years depend on the rite, so index.js fills this format in when it builds the scaffold. -->
                <div class="accordion-item" data-section-label-format="<?php
                    /* translators: %1$s: first year of the range; %2$s: last year of the range. Both are filled in by JavaScript and depend on the selected liturgical rite. */
                    echo htmlspecialchars(_("VALIDATE CALENDAR DATA FOR YEARS FROM %1\$s UNTIL %2\$s"), ENT_QUOTES);
                ?>">
                    <h2 class="row g-0 accordion-header" id="calendarDataHeader">
                        <button class="accordion-button collapsed" type="button"
                            data-bs-toggle="collapse" data-bs-target="#calendarDataTests"
                            aria-expanded="false" aria-controls="calendarDataTests"
                        >
                            <div class="col-12 col-md-4 mb-2 mb-md-0">
                                <i class="fas fa-file-export fa-fw"></i>&nbsp;<?php
                                    echo sprintf(
                                        /* translators: %1$s: first year of the range; %2$s: last year of the range. Both are filled in by JavaScript and depend on the selected liturgical rite. */
                                        _("VALIDATE CALENDAR DATA FOR YEARS FROM %1\$s UNTIL %2\$s"),
                                        "&nbsp;<span class=\"yearMin\"></span>",
                                        "&nbsp;<span class=\"yearMax\"></span>"
                                    );
                                    ?>
                            </div>
                            <div class="col-12 col-md-8">
                                <div class="test-status-row">
                                    <div class="test-status-item text-white test-results bg-success rounded-start">
                                        <i class="fas fa-circle-check fa-fw"></i><span class="status-label"><?php echo _("Successful:"); ?></span> <span id="successfulCalendarDataTestsCount" class="successfulCount">0</span>
                                    </div>
                                    <div class="test-status-item text-white test-results bg-danger">
                                        <i class="fas fa-circle-xmark fa-fw"></i><span class="status-label"><?php echo _("Failed:"); ?></span> <span id="failedCalendarDataTestsCount" class="failedCount">0</span>
                                    </div>
                                    <div class="test-status-item text-white test-results bg-dark rounded-end">
                                        <i class="fas fa-stopwatch fa-fw"></i><span class="status-label"><?php
                                            echo sprintf(_("Time (%s):"), "<span id=\"totalCalendarDataTestsCount\"></span>");
                                        ?></span> <span id="totalCalendarDataTestsTime">0</span>
                                    </div>
                                </div>
                            </div>
                        </button>
                    </h2>
                    <div id="calendarDataTests" class="accordion-collapse collapse" aria-labelledby="calendarDataHeader" data-bs-parent="#testSuiteAccordion">
                        <div class="check-grid calendardata-tests m-2"></div>
                    </div>
                </div>
                <div class="accordion-item" data-section-label="<?php echo htmlspecialchars(_("EXECUTE ACCURACY TESTS FOR SPECIFIC EVENTS"), ENT_QUOTES); ?>">
                    <h2 class="row g-0 accordion-header" id="specificUnitTestHeader">
                        <button class="accordion-button collapsed" type="button"
                            data-bs-toggle="collapse" data-bs-target="#specificUnitTests"
                            aria-expanded="false" aria-controls="specificUnitTests"
                        >
                            <div class="col-12 col-md-4 mb-2 mb-md-0"><i class="fas fa-file-shield fa-fw"></i>&nbsp;<?php
                                echo _("EXECUTE ACCURACY TESTS FOR SPECIFIC EVENTS");
                            ?></div>
                            <div class="col-12 col-md-8">
                                <div class="test-status-row">
                                    <div class="test-status-item text-white test-results bg-success rounded-start">
                                        <i class="fas fa-circle-check fa-fw"></i><span class="status-label"><?php echo _("Successful:"); ?></span> <span id="successfulUnitTestsCount" class="successfulCount">0</span>
                                    </div>
                                    <div class="test-status-item text-white test-results bg-danger">
                                        <i class="fas fa-circle-xmark fa-fw"></i><span class="status-label"><?php echo _("Failed:"); ?></span> <span id="failedUnitTestsCount" class="failedCount">0</span>
                                    </div>
                                    <div class="test-status-item text-white test-results bg-dark rounded-end">
                                        <i class="fas fa-stopwatch fa-fw"></i><span class="status-label"><?php
                                            echo sprintf(_("Time (%s):"), "<span id=\"totalUnitTestsCount\"></span>");
                                        ?></span> <span id="totalUnitTestsTime">0</span>
                                    </div>
                                </div>
                            </div>
                        </button>
                    </h2>
                    <div id="specificUnitTests" class="accordion-collapse collapse" aria-labelledby="specificUnitTestHeader" data-bs-parent="#testSuiteAccordion">
                        <div class="accordion bg-light p-3" id="specificUnitTestsAccordion">
                        </div>
                    </div><!-- specific unit test body -->
                </div><!-- end accordion-item -->
            </div><!-- end accordion -->
            </div><!-- end allChecks -->
        </div><!-- end testsContainer -->
    </div><!-- end containerFluid -->
    </main>
    <!-- End of Main Content -->

    <!-- The failure bin's list. Bottom sheet on a phone, side panel from md up (index.js swaps the
         class on a matchMedia change), so the progress bar stays in view while it is open. -->
    <div class="offcanvas offcanvas-bottom failure-bin-panel" tabindex="-1" id="failureBinPanel" aria-labelledby="failureBinPanelLabel">
        <div class="offcanvas-header">
            <h2 class="offcanvas-title h5" id="failureBinPanelLabel"><?php echo _('Failures'); ?></h2>
            <button type="button" class="btn-close" data-bs-dismiss="offcanvas" aria-label="<?php echo htmlspecialchars(_('Close'), ENT_QUOTES); ?>"></button>
        </div>
        <div class="offcanvas-body" id="failureBinList"></div>
    </div>


    <div class="bg-light position-absolute top-0 left-0 text-center page-loader" style="width:100vw;height:100vh;opacity:.5;">
        <div class="spinner-border text-dark m-auto position-relative" role="status" style="top:50%;">
            <span class="visually-hidden"><?php echo _('Loading…'); ?></span>
        </div>
    </div>

    <?php include_once('layout/disclaimer.php'); ?>

<!-- </div> -->
<!-- End of Content Wrapper -->

<!-- </div> -->
<!-- End of Page Wrapper -->

<?php include_once('layout/footer.php'); ?>
