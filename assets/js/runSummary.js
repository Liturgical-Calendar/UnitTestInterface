/**
 * The run summary both runner pages share: progress bar, live feed, failure bin and the
 * "Show all checks" toggle. A page keeps its own counters and tells the summary about each counted
 * result; the summary draws them. Markup lives in layout/runSummary.php, layout/failureBinPanel.php
 * and layout/allChecksToggle.php, so the element ids are identical on both pages.
 * @module runSummary
 */

import { updateText, slugifySelector } from './common.js';
import { createFailureBin, describeCard } from './failureBin.js';

const FEED_LINES = 3;
const ANNOUNCE_EVERY_MS = 5000;

/**
 * Defaults for the bin's strings, used only if the page's config predates them. The translated
 * strings come from layout/footer.php. `failed` and `unrecorded` are plural forms keyed by CLDR
 * category (see `pluralString`).
 */
const DEFAULT_STRINGS = {
    failed: { one: '%d failed', other: '%d failed' },
    unreadable: 'A reply from the server could not be read',
    noReply: 'No reply from the server',
    unrecorded: {
        one: '%d more failure was counted in this run but not recorded',
        other: '%d more failures were counted in this run but not recorded'
    },
    showInGrid: 'Show in grid',
    empty: 'No failures.',
    unknown: 'unknown',
    progress: '%1$s / %2$s',
    announce: '%1$s, %2$s'
};

/**
 * Resolves once `el` fires `eventName` itself (Bootstrap's collapse events bubble from nested
 * collapses), or after `ms` in case a transition already under way never fires it.
 */
const whenOwnEvent = ( el, eventName, ms = 1000 ) => new Promise( resolve => {
    const done = () => {
        el.removeEventListener( eventName, onEvent );
        clearTimeout( timer );
        resolve();
    };
    const onEvent = ( e ) => {
        if ( e.target === el ) {
            done();
        }
    };
    const timer = setTimeout( done, ms );
    el.addEventListener( eventName, onEvent );
} );

/**
 * Install the "Show in grid" handler for the failure bin. Call once per page.
 * Opens every closed collapse around the card, closes the bin, and only then scrolls, since both
 * the collapses' growth and the offcanvas returning focus to its button would move the page after it.
 * @returns {void}
 */
export const installShowInGrid = () => {
    let highlightedCard = null;
    let highlightTimer = null;

    document.addEventListener( 'failurebin:showcard', ( e ) => {
        const card = e.detail?.card;
        if ( !( card instanceof Element ) || !card.isConnected ) {
            return;
        }
        const pending = [];
        const panel = document.querySelector( '#failureBinPanel' );
        const offcanvas = panel ? bootstrap.Offcanvas.getInstance( panel ) : null;
        if ( offcanvas && panel.classList.contains( 'show' ) ) {
            pending.push( whenOwnEvent( panel, 'hidden.bs.offcanvas' ) );
            offcanvas.hide();
        }
        // A section mid-transition carries `collapsing` instead of `collapse` (Bootstrap 5.3), and
        // `show()` on it is ignored, so it is let finish first and opened after, if it ended closed.
        const closed = [];
        for ( let el = card.parentElement; el; el = el.parentElement ) {
            const settledClosed = el.classList.contains( 'collapse' ) && !el.classList.contains( 'show' );
            if ( settledClosed || el.classList.contains( 'collapsing' ) ) {
                closed.unshift( el );
            }
        }
        const openSection = async ( el ) => {
            if ( el.classList.contains( 'collapsing' ) ) {
                await Promise.race( [ whenOwnEvent( el, 'shown.bs.collapse' ), whenOwnEvent( el, 'hidden.bs.collapse' ) ] );
            }
            if ( !el.classList.contains( 'show' ) ) {
                const shown = whenOwnEvent( el, 'shown.bs.collapse' );
                bootstrap.Collapse.getOrCreateInstance( el, { toggle: false } ).show();
                await shown;
            }
        };
        // Outermost first: an inner section can't open while the one around it is still closing.
        pending.push( closed.reduce( ( chain, el ) => chain.then( () => openSection( el ) ), Promise.resolve() ) );
        // Bootstrap gives focus back to the bin's button on `hidden.bs.offcanvas`, before this runs, so
        // focusing the card here is what sticks.
        Promise.all( pending ).then( () => {
            card.scrollIntoView( { block: 'center' } );
            if ( !card.hasAttribute( 'tabindex' ) ) {
                card.setAttribute( 'tabindex', '-1' );
                card.addEventListener( 'blur', () => card.removeAttribute( 'tabindex' ), { once: true } );
            }
            card.focus( { preventScroll: true } );
            highlightedCard?.classList.remove( 'card-highlight' );
            clearTimeout( highlightTimer );
            highlightedCard = card;
            card.classList.add( 'card-highlight' );
            highlightTimer = setTimeout( () => {
                card.classList.remove( 'card-highlight' );
                highlightedCard = null;
            }, 2000 );
        } );
    } );
};

/**
 * "Show all checks" starts open from `md` up and closed on a phone. Not remembered between visits.
 * Idempotent, and a no-op where the page has no `#allChecks`.
 * @returns {void}
 */
const openAllChecksFromMd = () => {
    const allChecks = document.querySelector( '#allChecks' );
    if ( !allChecks || !window.matchMedia( '(min-width: 768px)' ).matches ) {
        return;
    }
    // Set the open state directly rather than through Collapse, so the page does not load animating.
    allChecks.classList.add( 'show' );
    document.querySelectorAll( '[data-bs-target="#allChecks"]' ).forEach( toggle => {
        toggle.classList.remove( 'collapsed' );
        toggle.setAttribute( 'aria-expanded', 'true' );
    } );
};

/**
 * Build the run summary for a page.
 *
 * Fed from the places that *count* a result, never from the painter, so the bin's count is the
 * Failed total by construction and the bar's "done" is the two totals added up.
 *
 * Construction has DOM side effects: it places `#failureBinPanel` as an offcanvas bottom/end and adds a
 * matchMedia listener that keeps it placed, and opens `#allChecks` from `md` up. Each page therefore
 * calls it exactly once, after the server-rendered markup exists.
 *
 * @param {Object} options
 * @param {Object} [options.strings] - The page's `failureBinStrings`, merged over English defaults.
 * @param {string} options.locale - The page's locale; POSIX form (`pt_BR`) is accepted.
 * @param {() => { successful: number, failed: number }} options.counts - The page's current totals.
 * @param {Object<string, string>} options.sectionPanels - Phase key -> selector of the phase's panel.
 * @returns {Object} The summary; see the methods below.
 */
export const createRunSummary = ( { strings = {}, locale, counts, sectionPanels } ) => {
    const binStrings = { ...DEFAULT_STRINGS, ...strings };

    // The page's locale may come in POSIX form (`pt_BR`), which Intl refuses with a RangeError.
    const intlLocale = ( () => {
        const tag = String( locale ).replace( /_/g, '-' );
        try {
            return Intl.getCanonicalLocales( tag )[ 0 ] ?? 'en';
        } catch {
            return 'en';
        }
    } )();
    const numberFormat = new Intl.NumberFormat( intlLocale );
    const pluralRules = new Intl.PluralRules( intlLocale );

    /**
     * Fill `%d` in the form of `forms` that the locale uses for `n`.
     * @param {string|Object<string, string>} forms - CLDR category -> string, or one string for every count.
     * @param {number} n
     * @returns {string}
     */
    const pluralString = ( forms, n ) => {
        const form = 'string' === typeof forms ? forms : ( forms[ pluralRules.select( n ) ] ?? forms.other ?? '' );
        return form.replace( '%d', numberFormat.format( n ) );
    };

    const failureBin = ( () => {
        const button = document.querySelector( '#failureBinButton' );
        const list = document.querySelector( '#failureBinList' );
        // The count is announced through the throttled #runProgressAnnounce, not from the button.
        const countElement = document.querySelector( '#failureBinCount' );
        const binFnStrings = {
            ...binStrings,
            failed: ( n ) => pluralString( binStrings.failed, n ),
            unrecorded: ( n ) => pluralString( binStrings.unrecorded, n )
        };
        return button && list ? createFailureBin( { button, list, strings: binFnStrings, countElement } ) : null;
    } )();

    // A bottom sheet on a phone, a side panel from `md` up, so the bar stays in view either way.
    ( () => {
        const panel = document.querySelector( '#failureBinPanel' );
        if ( !panel ) {
            return;
        }
        const fromMd = window.matchMedia( '(min-width: 768px)' );
        const place = () => {
            panel.classList.toggle( 'offcanvas-end', fromMd.matches );
            panel.classList.toggle( 'offcanvas-bottom', !fromMd.matches );
        };
        place();
        fromMd.addEventListener( 'change', place );
    } )();

    openAllChecksFromMd();

    /**
     * The card a stored descriptor's selector names, in its phase's panel, or null.
     * @param {string} phase
     * @param {?string} selector
     * @returns {?Element}
     */
    const storedCard = ( phase, selector ) => {
        if ( typeof selector !== 'string' || '' === selector.trim() ) {
            return null;
        }
        const scope = document.querySelector( sectionPanels[ phase ] ) ?? document;
        try {
            return scope.querySelector( slugifySelector( selector.trim() ) );
        } catch {
            return null;
        }
    };

    let lastAnnounced = 0;
    let announceTimer = null;

    /**
     * The heading of a phase's section, as the page labels its accordion item.
     * @param {?string} phase
     * @returns {string}
     */
    const sectionLabelFor = ( phase ) => {
        const panel = null === phase ? null : document.querySelector( sectionPanels[ phase ] );
        return panel?.closest( '.accordion-item' )?.getAttribute( 'data-section-label' ) ?? '';
    };

    /**
     * Bring the bar up to date with the totals. Clamped to the card count: an unreadable frame is a
     * failure with no card, so the totals can exceed the cards by the number of those.
     * @param {{ complete?: boolean }} [options] - `complete` draws the bar full, for a saved run, which
     *   is finished whatever its stored counts add up to.
     * @returns {void}
     */
    const renderProgress = ( { complete = false } = {} ) => {
        const bar = document.querySelector( '#runProgress' );
        if ( !bar ) {
            return;
        }
        const { successful, failed } = counts();
        const total = Number( document.querySelector( '#total-tests-count' )?.textContent ) || 0;
        const done = complete ? total : Math.min( successful + failed, total );
        const text = binStrings.progress.replace( '%1$s', numberFormat.format( done ) ).replace( '%2$s', numberFormat.format( total ) );
        bar.setAttribute( 'aria-valuenow', String( done ) );
        bar.setAttribute( 'aria-valuemax', String( total ) );
        bar.querySelector( '.progress-bar' )?.style.setProperty( 'width', `${total ? ( 100 * done / total ) : 0}%` );
        updateText( 'runProgressText', text );
    };

    /**
     * Tell a screen reader the progress and the failed count now. Called at the end of a run and once
     * for a replay; during a run, through the throttled announcement. Never for a scaffold rebuild,
     * which would announce "0 / N" on every page load and calendar change.
     * @returns {void}
     */
    const announceNow = () => {
        clearTimeout( announceTimer );
        announceTimer = null;
        lastAnnounced = Date.now();
        updateText( 'runProgressAnnounce', binStrings.announce
            .replace( '%1$s', document.querySelector( '#runProgressText' )?.textContent ?? '' )
            .replace( '%2$s', pluralString( binStrings.failed, counts().failed ) ) );
    };

    /** During a run: the bar changes on every frame, a screen reader hears it at most every few seconds. */
    const scheduleAnnouncement = () => {
        if ( null !== announceTimer ) {
            return;
        }
        const wait = lastAnnounced + ANNOUNCE_EVERY_MS - Date.now();
        if ( wait <= 0 ) {
            announceNow();
        } else {
            announceTimer = setTimeout( announceNow, wait );
        }
    };

    /**
     * Put one finished step at the top of the feed, dropping the oldest past {@link FEED_LINES}.
     * @param {boolean} passed
     * @param {{ item: string, step: string }} labels
     * @returns {void}
     */
    const pushFeedLine = ( passed, { item, step } ) => {
        const feed = document.querySelector( '#runFeed' );
        if ( !feed ) {
            return;
        }
        const line = document.createElement( 'li' );
        line.className = passed ? 'text-success' : 'text-danger';
        line.textContent = `${[ item, step ].filter( Boolean ).join( ' · ' ) || binStrings.unknown} ${passed ? '✓' : '✗'}`;
        feed.prepend( line );
        while ( feed.children.length > FEED_LINES ) {
            feed.lastElementChild.remove();
        }
    };

    return {
        binStrings,
        pluralString,
        sectionLabelFor,
        renderProgress,
        announceNow,

        /**
         * Report one counted result to the summary. Call it beside the counter it belongs to.
         * @param {boolean} passed
         * @param {import('./failureBin.js').FailureEntry} entry - For a pass only `item` and `step` are read.
         * @returns {void}
         */
        noteResult( passed, entry ) {
            if ( !passed ) {
                failureBin?.add( entry );
            }
            pushFeedLine( passed, entry );
            renderProgress();
            scheduleAnnouncement();
        },

        /** Empty the bin and feed and zero the bar, for a new run or a rebuilt scaffold. */
        reset() {
            failureBin?.reset();
            document.querySelector( '#runFeed' )?.replaceChildren();
            clearTimeout( announceTimer );
            announceTimer = null;
            lastAnnounced = 0;
            updateText( 'runProgressAnnounce', '' );
            renderProgress();
        },

        /**
         * Fill the bin from a stored run: one entry per stored failure descriptor, then one for whatever
         * `countedFailed` counted beyond them (cardless and watchdog failures were never stored), so the
         * bin's count is the Failed badge's. The feed stays empty; nothing is running.
         * @param {Array<[string, ?object[]]>} phaseDescriptors - `[phase, descriptors]` pairs.
         * @param {number} countedFailed - The stored run's failed count.
         * @param {(phase: string, selector: ?string) => ?Element} [cardFor] - The card a descriptor's selector names.
         *   Defaults to the lookup in the phase's `sectionPanels` entry, slugified as `applyResultToDom()` does.
         * @returns {void}
         */
        fillFromStoredRun( phaseDescriptors, countedFailed, cardFor = storedCard ) {
            if ( !failureBin ) {
                return;
            }
            failureBin.reset();
            let recorded = 0;
            phaseDescriptors.forEach( ( [ phase, descriptors ] ) => {
                ( descriptors ?? [] ).filter( ( d ) => d.status !== 'success' ).forEach( ( d ) => {
                    recorded += 1;
                    const card = cardFor( phase, d.selector );
                    const labels = card
                        ? describeCard( card )
                        : { section: sectionLabelFor( phase ), item: binStrings.unknown, step: binStrings.unknown };
                    failureBin.add( { phase, ...labels, message: d.message ?? '', card } );
                } );
            } );
            failureBin.addUnrecorded( ( Number( countedFailed ) || 0 ) - recorded );
        }
    };
};
