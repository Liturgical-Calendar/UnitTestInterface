/**
 * The phase-running machinery shared by both WebSocket test-runner pages.
 *
 * `resources.js` used to own the registry-backed painter, the phase watchdog, the request-id
 * minting and the send path — all four of which `index.js` needs too. Copying them into `index.js`
 * would create the second implementation #42 exists to remove, so they live here instead, and each
 * page constructs its own {@link createPhaseRunner} instance around its own state.
 *
 * @module wsRunner
 */

import {
    createRequestRegistry,
    createSilenceWatchdog,
    summariseAbandoned,
    newRequestId,
    STEP_CARD_CLASS,
    stepsForCheck,
    negotiatedProtocol,
} from './wsProtocol.js';

import { paintCard, applyResultToDom } from './testResults.js';

/**
 * Build one phase runner: the registry-backed painter, the phase watchdog, the request-id minting
 * and the send path, all closed over one page's own callbacks and connection.
 *
 * @param {object}   options
 * @param {function(object): string}   options.cardSlugFor      - check -> the card class fragment it was rendered with
 * @param {function(): void}           options.onAdvance        - the page's runTests(), called when the phase may move on
 * @param {function(string=): void}   options.onUnattributableFailure - count one failure that has no card,
 *   optionally with the reason (an abandoned step whose card is missing passes `noReplyText`)
 * @param {function(object, ?string, Element): void} options.onAttributedFailure - report one failure the
 *   runner has already painted onto a card, for a request the server rejected outright rather than
 *   answering step by step (#70). Called once per card painted, with a step-result-shaped frame
 *   (`type: 'error'`, plus the `step` it stands for), the selector that card was found by, and the
 *   card itself — everything a page needs to count it and record it as it would a real `error` frame.
 * @param {function(Element, ?string): void} [options.onAbandonedCard] - report one card the runner has
 *   painted red because the watchdog gave up on its step, with the selector it was found by. Without
 *   it, abandoned steps are left unpainted and counted through `onUnattributableFailure` only.
 * @param {string} [options.noReplyText='No reply from the server'] - the message an abandoned card is painted with.
 * @param {function(): boolean}        options.canAdvance       - false once the run is finished or stopped
 * @param {function(): ?WebSocket}     options.socket           - the live connection, read at send time
 * @param {function(): ?string}        options.runToken         - the current run token, or null outside a run
 * @param {number}  [options.silenceTimeoutMs=60000] - How long a run may go without a single frame
 *   before the current phase is given up on.
 *
 *   Stopping on the terminal `complete` frame is what lets a client delete the hardcoded step count
 *   (see {@link beginPhase}), but it trades one failure mode for another: a request that never
 *   reports completion now hangs its phase for ever, where counting frames would eventually have
 *   overshot its way past it. The server has a known hole of exactly that shape — a throw inside a
 *   promise's fulfil handler skips the terminal frame (LiturgicalCalendarAPI#823) — and the
 *   published contract says in as many words to pair stopping on `complete` with a timeout.
 *
 *   The clock measures *silence*, not phase duration, and is restarted by every frame of the run.
 *   Requests run in parallel and a slow one is covered by its neighbours' frames, so this only fires
 *   when the server has genuinely stopped answering — never merely because a check was slow.
 * @returns {{
 *   beginPhase: function(Array<object>, object): void,
 *   outstandingCount: function(): number,
 *   advanceIfPhaseIsEmpty: function(): void,
 *   armWatchdog: function(): void,
 *   restartWatchdog: function(): void,
 *   clearWatchdog: function(): void,
 *   noteTerminalFrame: function(object): boolean,
 *   handleProtocolError: function(object): boolean,
 *   isLateFrame: function(object): boolean,
 *   paintResult: function(object): void,
 *   selectorFor: function(string, string): ?string,
 *   giveUpOnOutstandingRequests: function(): void,
 *   sendMessage: function(object): void,
 *   resumePhase: function(): void,
 *   endRun: function(): void
 * }}
 */
export const createPhaseRunner = ( options ) => {
    const {
        cardSlugFor,
        onAdvance,
        onUnattributableFailure,
        onAttributedFailure,
        onAbandonedCard,
        noReplyText = 'No reply from the server',
        canAdvance,
        socket,
        runToken,
        silenceTimeoutMs = 60000
    } = options;

    const registry = createRequestRegistry();
    /** requestId -> { [step]: selector }, so a stored run can record our own address, not the server's. */
    const selectors = new Map();
    // requestId -> original message, without the connection's protocol or the cancelled run token.
    let phaseOutstanding = new Map();
    // Requests this run gave up on. Forgetting them in the registry stops a late frame painting a
    // card; remembering them here is what stops the page counting and recording it (#106).
    const abandonedRequests = new Set();

    const watchdog = createSilenceWatchdog( silenceTimeoutMs, () => giveUpOnOutstandingRequests() );

    /**
     * The default `cardSelectorFor`: a check's own slug plus the step's card class.
     *
     * Returns null for a step this page's markup carries no class for, rather than the string
     * `.slug.undefined` — so the "server advertises a step this page renders no card for" warning in
     * {@link beginPhase} fires on the specific, attributable branch instead of degrading to the less
     * specific "no card rendered at this selector" one.
     *
     * @param {object} check
     * @param {string} step
     * @returns {?string}
     */
    const defaultCardSelectorFor = ( check, step ) => {
        const cardClass = STEP_CARD_CLASS[ step ];
        return undefined === cardClass ? null : `.${cardSlugFor( check )}.${cardClass}`;
    };

    /**
     * The selector the card for this (request, step) was found by.
     *
     * Ours, not the server's. A stored run records this so that replay keeps working after the API
     * retires `classes` — the coupling #42 removes.
     */
    const selectorFor = ( requestId, step ) => selectors.get( requestId )?.[ step ] ?? null;

    /**
     * Sends a message over the WebSocket connection, automatically
     * attaching the current run token for response correlation.
     *
     * Also declares the protocol version, but only when the server advertised one it reads. Against a
     * server that predates the handshake (LiturgicalCalendarAPI#806 section F) `negotiatedProtocol()`
     * returns null and the property is omitted — which is not merely tidy: such a server's message
     * schema does not declare `protocol`, and its unknown-property gate is armed by the `requestId`
     * every message now carries, so declaring a version it never advertised would get the whole run
     * refused message by message.
     *
     * @param {Object} message - The message payload to send.
     */
    const sendFrame = ( message ) => {
        const data = { ...message };
        if ( runToken() !== null ) {
            data.runToken = runToken();
        }
        const protocol = negotiatedProtocol();
        if ( null !== protocol ) {
            data.protocol = protocol;
        }
        // `send()` throws while the socket is still reconnecting. Escaping from here would end the
        // caller's loop with the rest of the phase never recorded, so Resume could not retry it.
        // The request stays outstanding instead: Resume re-sends it, or the watchdog gives up on it.
        try {
            socket().send( JSON.stringify( data ) );
        } catch ( sendError ) {
            console.error( `Could not send request ${data.requestId}.`, sendError );
        }
    };

    const sendMessage = ( message ) => {
        phaseOutstanding.set( message.requestId, message );
        sendFrame( message );
    };

    /**
     * The server cancels an entire run. Re-issue just the requests still awaiting a terminal
     * frame, with the new run token but the same request ids so their card bindings survive.
     */
    const resumePhase = () => {
        phaseOutstanding.forEach( sendFrame );
        armWatchdog();
    };

    /**
     * Restart the silence clock, unless the phase has nothing left to wait for.
     * @returns {void}
     */
    const restartWatchdog = () => {
        if ( 0 === phaseOutstanding.size ) {
            watchdog.clear();
            return;
        }
        watchdog.restart();
    };

    /**
     * Stop the silence clock.
     * @returns {void}
     */
    const clearWatchdog = () => watchdog.clear();

    /**
     * Bind a phase's checks to their cards and start the phase.
     *
     * Each check is given a freshly minted `requestId`, the cards it will paint are looked up once,
     * here, and the pair is recorded in the registry. The ids are minted per *run* rather than per
     * page: reusing them would leave a previous run's frames able to paint the current run's cards,
     * and the run token alone would not stop it, since a rerun of the same page checks the same
     * things.
     *
     * The selector is recorded alongside the element, next to the `querySelector` that uses it, so a
     * stored run can persist a client-owned selector rather than the server's `classes`.
     *
     * @param {Array<object>} checks - The checks about to be sent; each is given a `requestId`.
     * @param {{containerSelector: string, cardSelectorFor?: function(object, string): ?string}} config
     *   `cardSelectorFor(check, step)` returns the selector **relative to the container**, defaulting
     *   to `` `.${cardSlugFor(check)}.${STEP_CARD_CLASS[step]}` ``. A page addressing cards some other
     *   way (by year and by test name, say) passes its own.
     * @returns {void}
     */
    const beginPhase = ( checks, { containerSelector, cardSelectorFor = defaultCardSelectorFor } ) => {
        const outstanding = new Map();
        checks.forEach( check => {
            const requestId = newRequestId();
            check.requestId = requestId;
            const cards = {};
            const cardSelectors = {};
            // The steps the server advertised for this item, where it advertised any — the count is
            // exact since LiturgicalCalendarAPI#825, so it can be trusted rather than assumed. The
            // same `stepsForCheck()` the scaffolds render from, deliberately: the cards registered
            // here and the cards drawn on the page have to be the same set, or the totals badge
            // drifts from the page (#62).
            const steps = stepsForCheck( check );
            steps.forEach( step => {
                const suffix = cardSelectorFor( check, step );
                if ( null === suffix ) {
                    // A step this page has no card for. Said out loud rather than skipped silently:
                    // the server has added a step to its vocabulary and the templates have not caught up.
                    console.warn( `The server advertises a step "${step}" for "${check.id ?? check.validate}" that this page renders no card for.` );
                    return;
                }
                const card = document.querySelector( `${containerSelector} ${suffix}` );
                if ( null === card ) {
                    // Loud, and specific about which check and which step. The selector-based
                    // addressing this replaces could only produce an empty NodeList, which said
                    // nothing about what was missing and did not stop the counters advancing.
                    console.warn( `No card rendered at "${suffix}" for check "${check.id ?? check.validate}"; its ${step} result will have nowhere to go.` );
                    return;
                }
                cards[ step ] = card;
                cardSelectors[ step ] = suffix;
            } );
            registry.register( requestId, cards );
            selectors.set( requestId, cardSelectors );
            outstanding.set( requestId, null );
        } );
        phaseOutstanding = outstanding;
    };

    /**
     * Move on immediately when a phase has nothing to wait for.
     *
     * A phase now ends on the terminal frames of the requests it started, so a phase that starts *no*
     * requests would otherwise wait for frames that are never coming — and the silence watchdog cannot
     * rescue it either, since it only runs while something is outstanding. The run would sit on
     * "Tests Running..." for ever with no diagnostic, which is the wedge #43 is about, reached by a
     * door the frame counting this replaces did not have.
     *
     * Reachable: a page's check list can be built from something the server advertised for the
     * selected rite, so a rite with no advertised checks — or an inventory that came back empty — is
     * an empty phase.
     *
     * @returns {void}
     */
    const advanceIfPhaseIsEmpty = () => {
        if ( 0 === phaseOutstanding.size ) {
            console.log( 'This phase has no requests to wait for; moving on.' );
            onAdvance();
        }
    };

    /**
     * Start a phase's silence clock once its outstanding set has been installed.
     *
     * Separate from {@link beginPhase} because the clock reads `phaseOutstanding`, which `beginPhase`
     * assigns internally — starting it inside `beginPhase` would read the *previous* phase's set.
     *
     * @returns {void}
     */
    const armWatchdog = () => restartWatchdog();

    /**
     * Paint one step result onto the card its request registered.
     *
     * Addressed by `(requestId, step)`, which the server has stamped on every frame — including the
     * frames answering the legacy `executeValidation` messages both pages still send for the checks
     * that have no inventory id — since LiturgicalCalendarAPI#806 section C. The `classes` selector
     * is still on the frame and is deliberately not read: it is the coupling #42 exists to remove.
     *
     * Falls back to the selector for a frame that carries no usable correlation, which is not dead
     * code: a server that predates section C sends no `requestId`, and the caller should degrade to
     * the old behaviour rather than paint nothing at all.
     *
     * That fallback only lands on a card while the server's `FrameFamily::CLASS_FOR_STEP` and this
     * repository's {@link STEP_CARD_CLASS} still spell the step the same way, and #60 renamed this
     * side (`file-exists` -> `step-exists`, and so on) without touching the server's. Degrading to a
     * selector that now matches nothing is the accepted cost of that clean break: it can only be
     * reached by a server old enough to send no `requestId` at all, which every currently deployed
     * API is not, and `applyResultToDom()` says so out loud rather than failing silently.
     *
     * @param {object} responseData - A step-result frame.
     * @returns {void}
     */
    const paintResult = ( responseData ) => {
        const { requestId, step } = responseData;
        if ( 'string' !== typeof requestId || 'string' !== typeof step ) {
            applyResultToDom( responseData );
            return;
        }
        // The page counts and records this result even if its step has no card. A retry
        // must skip it just like any result that was painted.
        registry.markReceived( requestId, step );
        const card = registry.cardFor( requestId, step );
        if ( null === card ) {
            console.warn( `No card is registered for request ${requestId} step "${step}" — the run totals will drift from the rendered cards.`, responseData );
            return;
        }
        paintCard( card, responseData.type === 'success', responseData.text ?? '' );
    };

    /**
     * Handle a terminal `complete` frame. Returns true when the frame was terminal and the caller
     * should stop processing it: it reports no step outcome, so painting, recording or counting it
     * would inflate the totals past the number of rendered cards.
     *
     * `onAdvance()` is called only when `registry.complete()` reports this requestId actually
     * completed something — a duplicate or unregistered requestId completes nothing, and must not
     * advance the run. Calling it unconditionally let a stray terminal frame (one with an unknown or
     * already-completed requestId) silently pump the state machine one step early, ending whichever
     * phase was current on a frame that named no request in it at all.
     */
    const noteTerminalFrame = ( responseData ) => {
        if ( responseData.step !== 'complete' ) {
            return false;
        }
        finishRequest( responseData.requestId );
        return true;
    };

    /**
     * End one request and move the run on if that emptied the phase.
     *
     * Shared by the two ways a request ends: the server's terminal `complete` frame, and a
     * `protocolError` that rejected the request outright (#70). Idempotent through
     * `registry.complete()`, which reports false for a duplicate or unregistered id — so a stray
     * frame cannot pump the state machine one step early, ending whichever phase happened to be
     * current on a frame that named no request in it at all.
     *
     * @param {string} requestId
     * @returns {void}
     */
    const finishRequest = ( requestId ) => {
        if ( false === registry.complete( requestId ) ) {
            return;
        }
        phaseOutstanding.delete( requestId );
        if ( canAdvance() ) {
            onAdvance();
        }
    };

    /**
     * Handle a `protocolError` frame that names a request this phase started.
     *
     * The server rejects a message it cannot act on — an unknown action, a retired property, a
     * malformed `requestId` — with `{type: 'protocolError', errorCode, text, runToken?, requestId?}`,
     * and `Health::rejectMessage()` echoes back the `requestId` of the message it rejected. Until
     * #70 neither page read it: the frame fell through the `type` dispatch into the unattributable
     * branch, was counted as *one* failure for a request whose scaffold rendered three cards, and —
     * because it carries no `step: 'complete'` — never ended the request at all. The phase then had
     * to wait out the full silence watchdog even though the server had answered instantly. Observed
     * live: 82 rejections inside half a second, then a sixty-second stall.
     *
     * A rejection is final for the request it names, so it is treated as its ending: every step card
     * still unpainted is painted red with the rejection text, each one is reported to the page's own
     * failure counters, and the request is completed so the phase can advance.
     *
     * `registry.missingSteps()` is what decides which cards those are — the same question
     * {@link summariseAbandoned} asks when a phase is given up on, asked the same way. A request all
     * of whose steps already reported (the server rejecting something after the work was done) paints
     * and counts nothing, exactly as an abandoned-but-fully-answered request does; only its ending
     * is supplied.
     *
     * Returns false — leaving the frame to the caller's existing unattributable-failure branch —
     * both for anything that is not a `protocolError` and for one this phase cannot attribute: a
     * rejection provoked by a message that carried no `requestId`, or one naming a request no longer
     * registered (a phase given up on, per #64). Those are genuinely unattributable and keep the
     * behaviour they had.
     *
     * @param {object} responseData - A parsed inbound frame.
     * @returns {boolean} true when the frame was an attributable rejection and has been consumed.
     */
    const handleProtocolError = ( responseData ) => {
        if ( 'protocolError' !== responseData?.type ) {
            return false;
        }
        const { requestId } = responseData;
        if ( 'string' !== typeof requestId || false === registry.has( requestId ) ) {
            return false;
        }

        const text = responseData.text ?? '';
        console.error( `The server rejected request ${requestId} (${responseData.errorCode ?? 'no error code'}): ${text}`, responseData );

        registry.missingSteps( requestId ).forEach( step => {
            const card = registry.cardFor( requestId, step );
            if ( null === card ) {
                return;
            }
            paintCard( card, false, text );
            registry.markReceived( requestId, step );
            // Reported as the step-result frame the rejection stands in for, so the page can count
            // it and record it exactly as it would an `error` frame for that step. `type: 'error'`
            // is not cosmetic: `createResultCollector().record()` reads the message off an `error`
            // frame only, so a stored run would otherwise keep the red card and lose the reason.
            onAttributedFailure( { ...responseData, type: 'error', step }, selectorFor( requestId, step ), card );
        } );

        finishRequest( requestId );
        return true;
    };

    /**
     * Whether a frame repeats a result or answers a request this run has already given up on.
     *
     * The give-up booked every step of such a request it was still waiting for — as a red card with
     * "No reply from the server" where the page paints one, as a count where it does not — and
     * forgot the request, so a late frame can no longer find a card. Without this check the page
     * still counted and recorded that frame, against whichever phase was current by then: one
     * failure listed twice, the second time in the wrong section (#106). The caller drops a frame
     * for which this returns true; it is a diagnostic, not a result.
     *
     * @param {object} responseData - A parsed inbound frame of the current run.
     * @returns {boolean}
     */
    const isLateFrame = ( responseData ) => {
        const { requestId } = responseData;
        // A partially answered request is retried as a whole on Resume. Ignore its repeated
        // steps before either page can paint, count or persist them a second time.
        if ( registry.hasReceived( requestId, responseData.step ) ) {
            return true;
        }
        if ( 'string' !== typeof requestId || false === abandonedRequests.has( requestId ) ) {
            return false;
        }
        console.warn( `Ignoring a frame for request ${requestId}, which was already given up on and booked.`, responseData );
        return true;
    };

    /**
     * Give up on whatever the current phase is still waiting for, and move the run on.
     *
     * The two ways a request can be outstanding are counted differently, because they are different
     * failures — see {@link summariseAbandoned}. A request whose steps never arrived left that many
     * cards grey, and each one is counted, or the totals badge reads lower than the cards on the page.
     * A request whose steps all arrived but whose terminal frame never did left nothing grey: its
     * counters are already right, and adding a failure would inflate them past the cards. That second
     * case is not hypothetical — it is exactly LiturgicalCalendarAPI#823, a throw inside a promise's
     * fulfil handler skipping `sendComplete()` after the work itself succeeded — so it is reported as
     * the transport failure it is, and left out of the arithmetic.
     *
     * The two advance guards `resources.js` used to keep separately — `currentState !== JobsFinished`
     * for the terminal-frame path and `currentState !== JobsFinished && currentState !== Stopped` for
     * this one — collapse into the single `canAdvance()` passed in by the caller. They are equivalent
     * in practice: the page's `onmessage` handler returns early once `currentState === Stopped`, so
     * the terminal-frame path is unreachable in that state anyway. A single, stricter guard here is
     * therefore behaviour-preserving, not a widening.
     *
     * @returns {void}
     */
    const giveUpOnOutstandingRequests = () => {
        // A stopped run may still own its requests for Resume. Leave them untouched even if
        // a watchdog callback reaches us after Stop.
        if ( !canAdvance() || 0 === phaseOutstanding.size ) {
            return;
        }
        const abandoned = [ ...phaseOutstanding.keys() ];

        const { unpaintedSteps, incomplete, silent } = summariseAbandoned( registry, abandoned );

        if ( 0 < incomplete.length ) {
            console.error(
                `No frame has arrived for ${silenceTimeoutMs / 1000}s; ${incomplete.length} request(s) never answered in full, leaving ${unpaintedSteps} check(s) unreported.`,
                incomplete
            );
        }
        if ( 0 < silent.length ) {
            // A run-level transport fault, not a check that failed: every card of these requests is
            // painted and every counter already agrees with them.
            console.error(
                `${silent.length} request(s) reported every check but never reported completion — the server ended the request without saying so (LiturgicalCalendarAPI#823).`,
                silent
            );
        }

        // A step the server never answered failed, so its card goes red beside the count that books
        // it. A step whose card cannot be found is still counted once, without one.
        if ( 'function' === typeof onAbandonedCard ) {
            incomplete.forEach( requestId => {
                registry.missingSteps( requestId ).forEach( step => {
                    const card = registry.cardFor( requestId, step );
                    if ( null === card ) {
                        onUnattributableFailure( noReplyText );
                        return;
                    }
                    paintCard( card, false, noReplyText );
                    onAbandonedCard( card, selectorFor( requestId, step ) );
                } );
            } );
        } else {
            for ( let i = 0; i < unpaintedSteps; i++ ) {
                onUnattributableFailure();
            }
        }

        // Unbind the abandoned requests, so a frame that arrives after the give-up is a diagnostic
        // rather than a second helping (#64). The give-up has already counted every unpainted step
        // of these requests as a failure; a server that was merely quiet for longer than the
        // watchdog's window and then recovered would otherwise still find their cards through the
        // registry, paint them, and have the page count them again — against whichever phase is
        // current by then, which is no longer the one that rendered them. Forgetting the recorded
        // selector alongside keeps the two in step, so a stored run does not claim a card address
        // for a frame that painted nothing.
        abandoned.forEach( requestId => {
            registry.forget( requestId );
            selectors.delete( requestId );
            abandonedRequests.add( requestId );
        } );

        phaseOutstanding.clear();
        if ( canAdvance() ) {
            onAdvance();
        }
    };

    /**
     * Release everything a finished or abandoned run was holding, so the next run starts clean.
     *
     * The runner owns the mutable state of a run in progress — the registry's `Element` references,
     * the recorded selectors and the outstanding set — and state a run never releases contradicts
     * that ownership. Both containers this state addresses are wiped (`innerHTML = ''`) on every run
     * and every rite change, which would otherwise leave the registry and `selectors` map holding a
     * few hundred **detached** card nodes for the life of the page.
     *
     * Call before a fresh run or when discarding a stopped run. A resumable stop clears just
     * the watchdog, keeping the bindings and outstanding messages for `resumePhase()`.
     *
     * @returns {void}
     */
    const endRun = () => {
        registry.reset();
        selectors.clear();
        abandonedRequests.clear();
        phaseOutstanding.clear();
    };

    return {
        beginPhase, outstandingCount: () => phaseOutstanding.size, advanceIfPhaseIsEmpty,
        armWatchdog, restartWatchdog, clearWatchdog, noteTerminalFrame, handleProtocolError, isLateFrame,
        paintResult, selectorFor, giveUpOnOutstandingRequests, sendMessage, resumePhase, endRun
    };
};
