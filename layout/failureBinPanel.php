<?php

/** The failure bin's list, an offcanvas panel. */

?>
<!-- The failure bin's list. Bottom sheet on a phone, side panel from md up (runSummary.js swaps the
     class on a matchMedia change), so the progress bar stays in view while it is open. -->
<div class="offcanvas offcanvas-bottom failure-bin-panel" tabindex="-1" id="failureBinPanel" aria-labelledby="failureBinPanelLabel">
    <div class="offcanvas-header">
        <h2 class="offcanvas-title h5" id="failureBinPanelLabel"><?php echo _('Failures'); ?></h2>
        <button type="button" class="btn-close" data-bs-dismiss="offcanvas" aria-label="<?php echo htmlspecialchars(_('Close'), ENT_QUOTES); ?>"></button>
    </div>
    <div class="offcanvas-body" id="failureBinList"></div>
</div>
