<?php

/** The "Show all checks" toggle; each page keeps its own #allChecks wrapper. */

?>
<!-- Open from md up (assets/js/runSummary.js), closed on a phone, where the bin is where failures are read. -->
<button id="allChecksToggle" type="button" class="btn btn-outline-secondary btn-sm mb-2 collapsed"
    data-bs-toggle="collapse" data-bs-target="#allChecks" aria-expanded="false" aria-controls="allChecks"
><i class="fas fa-table-cells fa-fw" aria-hidden="true"></i> <?php echo _('Show all checks'); ?></button>
