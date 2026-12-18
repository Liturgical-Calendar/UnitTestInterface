/**
 * The failure bin: a button with a live count plus a list of every failed step and its message,
 * grouped by section. It knows nothing about the page beyond the two elements it is given, and
 * contains no user-facing text of its own (strings are passed in).
 * @module failureBin
 */

/**
 * @typedef {Object} FailureEntry
 * @property {'sourceData'|'calendarData'|'unitTests'|null} phase
 * @property {string} section
 * @property {string} item
 * @property {string} step
 * @property {string} message
 * @property {Element|null} card
 *
 * @typedef {Object} FailureBinStrings
 * @property {string|function(number): string} failed `%d` is replaced with the count; a function is
 *   given the count and returns the whole text, so a page can choose the plural form
 * @property {string} unreadable
 * @property {string} noReply
 * @property {string|function(number): string} unrecorded as `failed`
 * @property {string} showInGrid
 * @property {string} empty
 * @property {string} unknown
 *
 * @typedef {Object} FailureBin
 * @property {(entry: FailureEntry) => void} add
 * @property {(n: number) => void} addUnrecorded
 * @property {() => void} reset
 * @property {() => number} count
 */

/**
 * Read where a result card sits in the grid, from the labels the page puts on its markup.
 * @param {Element} card
 * @returns {{ section: string, item: string, step: string }}
 */
export function describeCard( card ) {
    const attr = ( el, name ) => el?.getAttribute( name ) ?? '';
    return {
        section: attr( card.closest( '.accordion-item' ), 'data-section-label' ),
        item: attr( card.closest( '[data-item-label]' ), 'data-item-label' ),
        step: attr( card.querySelector( '[data-step-label]' ) ?? card.closest( '[data-step-label]' ), 'data-step-label' )
    };
}

/**
 * @param {{ button: Element, list: Element, strings: FailureBinStrings, countElement?: ?Element }} options
 *   `countElement` is where the count text goes. Given, it is used as it is, with no `aria-live`
 *   added, for a page that announces the count itself (throttled); omitted, the button's
 *   `[aria-live]` element is used, or a polite one is created in it.
 * @returns {FailureBin}
 */
export function createFailureBin( { button, list, strings, countElement = null } ) {
    /** @type {Map<string, HTMLElement>} section -> its container, in first-seen order */
    const groups = new Map();
    let total = 0;

    let countEl = countElement ?? button.querySelector( '[aria-live]' );
    if ( !countEl ) {
        countEl = document.createElement( 'span' );
        countEl.setAttribute( 'aria-live', 'polite' );
        button.append( countEl );
    }

    const withCount = ( text, n ) => ( 'function' === typeof text ? text( n ) : text.replace( '%d', String( n ) ) );

    const emptyEl = document.createElement( 'p' );
    emptyEl.className = 'text-muted mb-0';
    emptyEl.textContent = strings.empty;

    const refresh = () => {
        countEl.textContent = withCount( strings.failed, total );
        button.classList.toggle( 'btn-danger', total > 0 );
        button.classList.toggle( 'btn-secondary', total === 0 );
        if ( total > 0 ) {
            emptyEl.remove();
        } else if ( !emptyEl.isConnected ) {
            list.prepend( emptyEl );
        }
    };

    const groupFor = ( section ) => {
        let group = groups.get( section );
        if ( !group ) {
            group = document.createElement( 'div' );
            group.className = 'mb-3';
            group.dataset.section = section;
            const heading = document.createElement( 'h3' );
            heading.className = 'h6 text-uppercase text-muted';
            heading.textContent = section || strings.unknown;
            group.append( heading );
            list.append( group );
            groups.set( section, group );
        }
        return group;
    };

    const render = ( entry ) => {
        const row = document.createElement( 'div' );
        row.className = 'mb-2';

        const title = document.createElement( 'div' );
        title.className = 'fw-semibold';
        title.style.overflowWrap = 'anywhere';
        title.textContent = [ entry.item, entry.step ].filter( Boolean ).join( ' · ' ) || strings.unknown;
        row.append( title );

        const message = document.createElement( 'pre' );
        message.className = 'text-wrap mb-1';
        message.style.whiteSpace = 'pre-wrap';
        message.style.overflowWrap = 'anywhere';
        message.textContent = entry.message ?? '';
        row.append( message );

        if ( entry.card ) {
            const link = document.createElement( 'a' );
            link.href = '#';
            link.textContent = strings.showInGrid;
            link.addEventListener( 'click', ( e ) => {
                e.preventDefault();
                document.dispatchEvent( new CustomEvent( 'failurebin:showcard', { detail: { card: entry.card } } ) );
            } );
            row.append( link );
        }

        groupFor( entry.section ).append( row );
    };

    const bin = {
        add( entry ) {
            render( entry );
            total += 1;
            refresh();
        },
        addUnrecorded( n ) {
            // Anything but a positive count would make the total disagree with the Failed badge.
            if ( 'number' !== typeof n || !Number.isFinite( n ) || n <= 0 ) {
                return;
            }
            // The message alone: these failures have no section, item or step to name.
            const row = document.createElement( 'p' );
            row.className = 'mb-2 fst-italic';
            row.dataset.unrecorded = String( n );
            row.textContent = withCount( strings.unrecorded, n );
            list.append( row );
            total += n;
            refresh();
        },
        reset() {
            groups.clear();
            list.replaceChildren( emptyEl );
            total = 0;
            refresh();
        },
        count: () => total
    };

    bin.reset();
    return bin;
}
