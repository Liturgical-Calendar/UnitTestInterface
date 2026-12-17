/**
 * Main test runner module for the LiturgicalCalendar Accuracy Test Interface.
 * Handles WebSocket communication, test execution, and result display.
 * @module index
 */

import {
    canRunTests,
    escapeHtmlAttr,
    escapeQuotesAndLinkifyUrls,
    fetchJson,
    hidePageLoader,
    safeCollapseShow,
    safeToastShow,
    selectExistingValue,
    updateText,
    slugify,
    slugifySelector,
} from './common.js';

import {
    applyResultToDom,
    countByStatus,
    createResultCollector,
    nowIsoStamp,
    createPastRunsList,
    postRunResults,
    fetchRunDetail,
} from './testResults.js';

import {
    sendCancelRun,
    toCalendarIdentity,
    testAppliesToRite,
    CALENDAR_SCOPE_KEYS,
    yearsForRite,
    fetchValidations,
    inventoryIdsForCalendar,
    isConditionalInventoryId,
    idToCardClass,
    readHello,
    populateResponseFormatSelect,
    STEP_CARD_CLASS,
    TEST_RUN_STEP_CARD_CLASS,
    stepsForCheck,
    stepCardsHtml,
    checkCardSelector,
    testRunCardSelector,
} from './wsProtocol.js';

import { createPhaseRunner } from './wsRunner.js';
import { createFailureBin, describeCard } from './failureBin.js';
import { createWebSocketClient } from './wsClient.js';

// `@liturgical-calendar/components-js` is deliberately NOT imported statically here. A static
// top-level `import … from` specifier that fails to resolve (CDN outage, blocked host in
// production, a stale symlink in development) fails the whole module's evaluation before any of
// its own code — including a try/catch — ever runs; nothing below this point would execute at
// all. `mountCalendarControls()` instead performs a dynamic `await import(...)` inside its own
// try/catch, so that failure is catchable and degrades to the `#controls-load-failed` toast
// (final review of #48, finding 1) instead of silently killing the page.

const resultCollector = createResultCollector();
let renderedUnitTests = [];

/** @typedef {import('./types.js').SourceDataCheckMessage} SourceDataCheckMessage */
/** @typedef {import('./types.js').WebSocketResponse} WebSocketResponse */
/** @typedef {import('./types.js').RomanMissalDefinition} RomanMissalDefinition */
/** @typedef {import('./types.js').NationalCalendarMetadata} NationalCalendarMetadata */

// Access global config from window (set by PHP in footer.php)
const {
    locale,
    API_PROTOCOL,
    API_PORT,
    API_HOST,
    API_BASE_PATH,
    API_PROXY_BASE,
    APP_ENV,
    riteSelectLabel: riteSelectLabelText = 'Liturgical Rite',
    calendarSelectLabel: calendarSelectLabelText = 'Liturgical Calendar',
    failureBinStrings = {},
} = window.LitCalConfig;

/**
 * The bin's strings, translated in layout/footer.php; English only if a config predates them.
 * `failed` and `unrecorded` are plural forms keyed by CLDR category (see {@link pluralString}).
 */
const binStrings = {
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
    announce: '%1$s, %2$s',
    ...failureBinStrings
};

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

const thisYear = new Date().getFullYear();
const twentyFiveYearsFromNow = thisYear + 25;

/**
 * The library's per-rite properties table, captured once `mountCalendarControls()` has imported it.
 *
 * `null` until then, and if the import fails. `yearLowerBoundForRite()` treats that as "assume the
 * Roman floor", which is right in exactly that case: with no library there is no rite select either,
 * so the rite is still the default.
 *
 * @type {?Object<string, {minYear: number}>}
 */
let riteProperties = null;

/**
 * The years the calendar-data phase requests, for the currently selected rite.
 *
 * Rebuilt by `setupPage()` rather than fixed at module load: the lower bound is rite-dependent
 * (see `yearsForRite()`), and requesting a year the rite cannot serve wedges the phase counter
 * rather than merely reddening a card (#52). The value here is only the pre-mount placeholder — the
 * library has not loaded yet, so it resolves to the Roman floor, which is what the page starts on.
 *
 * @type {Array<number>}
 */
let Years = yearsForRite( 'roman', twentyFiveYearsFromNow, riteProperties );

/**
 * An object that holds the different API endpoint URLs used in the application.
 * Populated by setEndpoints() based on the configured API_BASE_PATH.
 * @readonly
 * @enum {string}
 * @property {string} CALENDARS - endpoint for the index of available calendars
 * @property {string} TESTS - endpoint for the index of available tests
 * @property {string} DECREES - endpoint for decrees
 * @property {string} MISSALS - endpoint for missals
 */
const ENDPOINTS = {
    CALENDARS: "",
    TESTS: "",
    DECREES: "",
    MISSALS: ""
}

/**
 * The `/validations` inventory, as fetched by `fetchMetadataAndTests()`.
 *
 * Empty until that fetch resolves. `buildSourceDataChecks()` reads it to resolve the ids
 * `inventoryIdsForCalendar()` composes into the advertised `{id, label, steps}` shape.
 *
 * @type {Array<{id: string, kind: string, rite: string, region: ?string, label: string, schema: string, steps: Array<string>}>}
 */
let ValidationsInventory = [];

/**
 * Whether {@link ValidationsInventory} has been populated.
 *
 * `fetchMetadataAndTests()` gates `ReadyToRunTests.AsyncDataReady` on four fetches now instead of
 * three; a bare `ValidationsInventory.length > 0` would be indistinguishable from "not fetched yet"
 * if the API ever legitimately advertised zero items, so readiness is tracked separately.
 *
 * @type {boolean}
 */
let ValidationsInventoryReady = false;

/**
 * The source-data checks for a calendar, as inventory items plus the one URL check this page renders
 * alongside them.
 *
 * `LitCalMetadata` is a *resource* check living in a source-data phase: it validates the `/calendars`
 * response, has no inventory id, and stays on `executeValidation`. Everything else is an id the API
 * advertised, reached one of two ways:
 *
 * - **composed**, by `inventoryIdsForCalendar()`, for everything calendar metadata implies — the
 *   universal corpus, and the wider region / nation / missal / diocese tiers with their `:i18n` and
 *   `:lectionary` siblings — then resolved against the fetched inventory;
 * - **discovered**, by id prefix, for the rite's own lectionary corpus and, under a non-Roman rite, its
 *   sanctorale editions — names nothing in `/calendars` publishes, and which therefore cannot be
 *   composed without hardcoding the API's layout.
 *
 * A composed id the server does not advertise is said out loud unless `isConditionalInventoryId()` says
 * the absence is the contract; a discovered id cannot disagree by construction, since it came from the
 * inventory in the first place.
 *
 * @param {object} scope
 * @param {string} scope.rite - The rite whose universal corpus is checked: always the calendar's own
 *   rite, since that is the corpus the API generates it from.
 * @param {string} scope.dioceseRite - The rite that qualifies `scope.dioceseId`; equal to
 *   `scope.rite` for every caller (see `inventoryIdsForCalendar()` for why it stays a separate
 *   parameter).
 * @param {?string} scope.nation - The nation code, or null when there is no national tier: a
 *   rite-level calendar, or any non-Roman calendar, whose rite has no national layer at all.
 * @param {?string} scope.widerRegion - The nation's wider region, or null.
 * @param {Array<string>} scope.missals - The nation's missal ids, e.g. `['IT_1983']`.
 * @param {?string} scope.dioceseId - The diocese calendar id, or null when not a diocesan calendar.
 * @returns {Array<object>}
 */
const buildSourceDataChecks = ( { rite, dioceseRite, nation, widerRegion, missals, dioceseId } ) => {
    const checks = [ {
        validate: 'LitCalMetadata',
        sourceFile: ENDPOINTS.CALENDARS,
        category: 'universalcalendar'
    } ];
    const advertised = new Map( ValidationsInventory.map( item => [ item.id, item ] ) );
    inventoryIdsForCalendar( { rite, dioceseRite, nation, widerRegion, missals, dioceseId } ).forEach( id => {
        const item = advertised.get( id );
        if ( undefined === item ) {
            if ( isConditionalInventoryId( id ) ) {
                // Not a disagreement: the server publishes this family only when the folder exists
                // (see `isConditionalInventoryId()`), so an absence here is the contract being kept.
                return;
            }
            // Said out loud rather than skipped silently: the inventory is the contract now, so an id
            // this page composed that the server does not advertise is a real disagreement.
            console.warn( `The API advertises no checkable item "${id}"; it will not be checked.` );
            return;
        }
        checks.push( { id: item.id, label: item.label, steps: item.steps } );
    } );

    // The rite's own lectionary corpus is *discovered*, not composed.
    //
    // Its ten section names (`sanctorum`, `feriale_per_annum_I`, …) are not derivable from anything
    // `/calendars` publishes, so composing them would mean writing a list of the API's on-disk layout
    // into this repository again — the coupling the inventory replaced, and the one CLAUDE.md forbids
    // resurrecting. A section added upstream would then go silently unchecked, which is the #38 / #795
    // / #800 failure mode in miniature.
    //
    // The rule the two halves follow: compose what calendar metadata implies, discover from the
    // inventory what it does not. `decrees:roman:lectionary` is discovered here too — it is part of the
    // rite's corpus rather than of any calendar's.
    //
    // A non-Roman rite's sanctorale is discovered for the same reason: since API#963 its ids carry the
    // missal edition (`sanctorale:ambrosian:EDITIO_TYPICA_2024` and its `:i18n` folder), and nothing in
    // `/calendars` names the editions. The Roman `sanctorale:roman:*` family is *not* discovered: those
    // are the calendar's own missals, composed from its national metadata, and discovering them would
    // put every nation's missals on every Roman scaffold.
    ValidationsInventory
        .filter( item => ( 'roman' !== rite && item.id.startsWith( `sanctorale:${rite}:` ) )
            || item.id.startsWith( `lectionary:${rite}:` )
            || item.id === `decrees:${rite}:lectionary` )
        .forEach( item => checks.push( { id: item.id, label: item.label, steps: item.steps } ) );

    return checks;
};

/**
 * Sets the API endpoints based on the configured API_BASE_PATH environment variable.
 * The API version is determined by the server configuration, not user selection,
 * since the WebSocket server can only validate against a single API base path.
 *
 * @return {void}
 */
const setEndpoints = () => {
    let API_PATH;
    if ( APP_ENV === 'production' ) {
        const basePath = API_BASE_PATH.replace(/^\/|\/$/g, ''); // strip leading/trailing slashes
        // An empty base path (API served at the root, e.g. the docker stack) must collapse to a
        // single '/', otherwise the endpoint URL gets a double slash (…:8000//calendars) which the
        // server can't match to a route when detecting the schema.
        API_PATH = basePath === '' ? '/' : `/${basePath}/`;
    } else {
        API_PATH = '/';
    }
    const API_PORT_STR = [ 443, 80 ].includes( API_PORT ) ? '' : `:${API_PORT}`;
    ENDPOINTS.CALENDARS = `${API_PROTOCOL}://${API_HOST}${API_PORT_STR}${API_PATH}calendars`;
    ENDPOINTS.TESTS = `${API_PROTOCOL}://${API_HOST}${API_PORT_STR}${API_PATH}tests`;
    ENDPOINTS.DECREES = `${API_PROTOCOL}://${API_HOST}${API_PORT_STR}${API_PATH}decrees`;
    ENDPOINTS.MISSALS = `${API_PROTOCOL}://${API_HOST}${API_PORT_STR}${API_PATH}missals`;
    console.info(`setEndpoints: APP_ENV=${APP_ENV}, API_PATH=${API_PATH}`);
}

/**
 * The API's base URL, without a trailing slash and without an endpoint.
 *
 * `setEndpoints()` builds per-endpoint URLs from the same parts; this is what ApiClient and
 * ApiBase want instead. Derived rather than stored so the two cannot drift.
 *
 * @returns {string}
 */
const getApiBaseUrl = () => {
    const endpoint = ENDPOINTS.CALENDARS;
    return endpoint.replace(/\/calendars$/, '');
};

/**
 * The base the *browser* fetches API metadata from.
 *
 * The same-origin proxy when one is configured, the API itself otherwise. Distinct from
 * {@link ENDPOINTS}, which must keep naming the real API: those URLs are also sent to the WebSocket
 * server as a check's `sourceFile`, and `Health` resolves a check's JSON schema by matching the
 * resource URL against the API's configured host — so a proxied URL there would break schema
 * resolution, silently, on checks that would still look like they ran.
 *
 * Why proxy at all: the API rate-limits unauthenticated callers by IP (100/hour live), and one load of
 * this page spends five of them. The proxy attaches the project's first-party key server-side, where
 * the browser cannot read it. See `api-proxy.php`.
 *
 * @returns {string}
 */
const apiFetchBase = () => API_PROXY_BASE ?? getApiBaseUrl();

/**
 * One metadata route, addressed through {@link apiFetchBase}.
 *
 * @param {string} route - `calendars`, `tests`, `missals` or `validations`; the proxy allowlists these.
 * @returns {string}
 */
const apiFetchUrl = ( route ) => `${apiFetchBase()}/${route}`;

/**
 * The loaded metadata base shared by the library's selects and by our own check builders.
 *
 * One instance, so `/calendars` is fetched once rather than once per consumer, and so the
 * dioceses our checks iterate are exactly the ones the calendar select offers.
 *
 * @type {?import('@liturgical-calendar/components-js').ApiBase}
 */
let apiBase = null;

/** @type {?import('@liturgical-calendar/components-js').RiteSelect} */
let riteSelect = null;

/** @type {?import('@liturgical-calendar/components-js').CalendarSelect} */
let calendarSelect = null;

/**
 * Mounts the rite select and the calendar select, linked to one another.
 *
 * Order matters and is enforced by the library: `linkToRiteSelect()` attaches a listener to the
 * rite select's DOM element, so that element must already be mounted. Linking also switches the
 * calendar select into rite-aware mode, which is what makes its empty option self-label as the
 * rite-level calendar ("General Roman Calendar" / "Ambrosian Calendar") instead of "---".
 *
 * `linkToRiteSelect()` defaults to dispatching `change` on the calendar select after every rite
 * change and after the initial apply, which is what drives our own change handler and therefore
 * `setupPage()`. Do not pass `false` — nothing else would rebuild the scaffold.
 *
 * @returns {Promise<void>}
 */
const mountCalendarControls = async () => {
    const baseUrl = apiFetchBase();
    /** @type {typeof import('@liturgical-calendar/components-js')} */
    let componentsJs;
    try {
        // The dynamic import is inside the try: a failed module load (CDN outage, blocked host,
        // stale dev symlink) rejects here exactly like a failed ApiClient.init() call, instead of
        // aborting evaluation of this whole file before this function even exists.
        componentsJs = await import( '@liturgical-calendar/components-js' );
        await componentsJs.ApiClient.init( baseUrl );
    } catch ( err ) {
        // A CDN or metadata failure leaves both mount points empty. Say so: without this the page
        // shows a control-less header and an empty scaffold, which reads like "nothing to check"
        // rather than like a failure, and the run button stays disabled with no explanation.
        console.error( 'Could not initialise the calendar controls', err );
        safeToastShow( '#controls-load-failed' );
        return;
    }
    const { ApiBase, CalendarSelect, RiteSelect, CalendarSelectFilter, RiteProperties } = componentsJs;
    // The library's own copy of the API's per-rite year floors, and the same table its rite select
    // is built from — so every rite the user can pick has an entry. See `yearLowerBoundForRite()`.
    riteProperties = RiteProperties ?? null;
    apiBase = ApiBase.resolve( baseUrl );

    riteSelect = new RiteSelect( locale )
        .id( 'riteSelect' )
        .class( 'form-select form-select-sm' )
        .label( { class: 'form-label', text: riteSelectLabelText } );
    riteSelect.appendTo( '#riteSelectMount' );

    calendarSelect = new CalendarSelect( locale )
        .filter( CalendarSelectFilter.NONE )
        .allowNull( true )
        .id( 'APICalendarSelect' )
        .class( 'form-select form-select-sm' )
        .label( { class: 'form-label', text: calendarSelectLabelText } );
    calendarSelect.appendTo( '#calendarSelectMount' );

    calendarSelect.linkToRiteSelect( riteSelect );

    riteSelect._domElement.addEventListener( 'change', () => {
        currentRite = riteSelect._domElement.value;
    } );
};

class ReadyToRunTests {
    static PageReady = false;
    static SocketReady = false;
    static AsyncDataReady = false;

    /**
     * Check if all conditions are met to run tests.
     * The conditions are:
     * - PageReady: page has finished loading
     * - SocketReady: Websocket connection is ready
     * - AsyncDataReady: all relevant data has finished loading
     * @return {boolean} true if all conditions are met
     */
    static check() {
        return ( ReadyToRunTests.PageReady === true && ReadyToRunTests.SocketReady === true && ReadyToRunTests.AsyncDataReady === true );
    }

    /**
     * Check if all conditions are met to run tests and if so, enables the start test runner button.
     * The conditions are:
     * - PageReady: page has finished loading
     * - SocketReady: Websocket connection is ready
     * - AsyncDataReady: all relevant data has finished loading
     * Additionally, the method makes sure that the #startTestRunnerBtnLbl is set to the stored value
     * and that the page loader is hidden.
     */
    static tryEnableBtn() {
        console.log( 'ReadyToRunTests.SocketReady = ' + ReadyToRunTests.SocketReady );
        console.log( 'ReadyToRunTests.AsyncDataReady = ' + ReadyToRunTests.AsyncDataReady );
        console.log( 'ReadyToRunTests.PageReady = ' + ReadyToRunTests.PageReady );
        const testsReady = ReadyToRunTests.check();
        const startBtn = document.querySelector('#startTestRunnerBtn');
        if (!startBtn) {
            console.warn('Start button not found');
            return;
        }
        // Permission is deliberately NOT one of ReadyToRunTests' conditions, and this is the whole
        // reason it is applied here instead. `hidePageLoader()` below is gated on `testsReady`, so
        // folding "may this user run tests?" into check() would leave every anonymous visitor
        // stuck under the translucent page loader forever — the #63 failure mode, reintroduced.
        // Readiness is a question about the page; permission is a question about the user. The
        // page finishes loading either way; only the button stays disabled.
        const permitted = canRunTests();
        // A replay owns the dashboard for as long as it is on screen, so the control that would
        // repaint it stays out of reach — the same condition `applyControlAvailability()` applies to
        // the scaffold controls, applied here too so that any path reaching this function during a
        // replay (a login, a socket reconnect, a metadata reload) cannot hand the button back.
        // Like `permitted`, and for the same #63 reason, it is NOT one of `check()`'s conditions.
        startBtn.disabled = !testsReady || !permitted || replayOnScreen;
        startBtn.classList.remove('btn-secondary');
        startBtn.classList.add('btn-primary');
        // A disabled control with no explanation reads as a bug rather than as a policy.
        startBtn.title = permitted ? '' : startBtn.dataset.noPermissionTitle ?? '';
        const stopIcon = startBtn.querySelector('.fa-stop');
        if (stopIcon) {
            stopIcon.classList.remove('fa-stop');
            stopIcon.classList.add('fa-rotate');
        }
        if ( testsReady ) {
            // only try to set the #startTestRunnerBtnLbl with the stored value when the page is ready
            // to prevent if from being set to an empty value (before we have actually stored the original value)
            setTestRunnerBtnLblTxt( startTestRunnerBtnLbl );
            hidePageLoader();
        }
        // The scaffold controls answer to permission and to whether a replay is on screen, exactly
        // as the button just did. Settled here so the two cannot disagree: every path that
        // re-evaluates the button — login, logout, socket state, page setup — re-evaluates them.
        applyControlAvailability();
    }
}

/**
 * Converts a given time in milliseconds to a human readable string.
 * The method tries to break down the given time into hours, minutes, seconds and milliseconds.
 * If a time unit is not needed (e.g. if the given time is less than 1 hour), it is left out.
 * Example: 10000ms is converted to '10 seconds'
 * @param {number} ms time in milliseconds
 * @return {string} human readable string
 */
const MsToTimeString = ( ms ) => {
    let timeString = [];
    let left = ms;
    if ( ms > 3600000 ) {
        left = ms % 3600000;
        ms -= left;
        let hours = ms / 3600000;
        if ( hours > 0 ) {
            timeString.push( `${hours} ${hours > 1 ? 'hours' : 'hour'}` );
        }
    }
    if ( left > 60000 ) {
        ms = left;
        left = ms % 60000;
        ms -= left;
        let minutes = ms / 60000;
        if ( minutes > 0 ) {
            timeString.push( `${minutes} ${minutes > 1 ? 'minutes' : 'minute'}` );
        }
    }
    if ( left > 1000 ) {
        ms = left;
        left = ms % 1000;
        ms -= left;
        let seconds = ms / 1000;
        timeString.push( `${seconds} ${seconds > 1 ? 'seconds' : 'second'}` );
    }
    if ( left > 0 ) {
        timeString.push( `${left}ms` );
    }
    return timeString.join( ', ' );
}

class TestState {
    static ReadyState = new TestState( 'ReadyState' );
    static ExecutingValidations = new TestState( 'ExecutingValidations' );
    static ValidatingCalendarData = new TestState( 'ValidatingCalendarData' );
    static SpecificUnitTests = new TestState( 'SpecificUnitTests' );
    static JobsFinished = new TestState( 'JobsFinished' );
    static Stopped = new TestState( 'Stopped' );

    /**
     * Constructs a new TestState object.
     * @param {string} name The name of the TestState, which must be one of the
     *                      following: NotReady, Ready,
     *                      ExecutingResourceValidations,
     *                      ExecutingSourceValidations, JobsFinished.
     */
    constructor( name ) {
        this.name = name;
    }

    /**
     * Returns a string representation of this TestState.
     * @return {string} The name of this TestState, prefixed with "TestState.".
     */
    toString() {
        return `TestState.${this.name}`;
    }
}


/**
 * The pending-state icon every card on this page is scaffolded with.
 *
 * `resources.js` inlines the same glyph as SVG instead; that difference is why {@link stepCardsHtml}
 * takes the icon as a parameter rather than owning one.
 *
 * @type {string}
 */
const CARD_ICON = '<i class="fas fa-circle-question fa-fw" aria-hidden="true"></i>';

/**
 * Returns a string that represents the HTML template for a specific calendar.
 * This template is used in the index page to represent the state of a calendar test.
 * The template has the following structure:
 * - A paragraph with the name of the calendar that is being tested.
 * - One card per step of the *check* frame family, from `STEP_CARD_CLASS` via `stepsForCheck()`.
 * The template is used by the `calendarTemplate` function in `index.js`.
 *
 * Calendar-data validation is not driven by a `/validations` item and so advertises no `steps` of
 * its own — the `yearChecks` this scaffolds for are built locally in `runTests()`. It is rendered
 * through `stepsForCheck()` all the same, with no argument, so it takes the *same* fallback
 * `beginPhase()` applies to those same step-less checks. That is the whole point: the cards drawn
 * here and the cards registered there come from one expression, not from two threes that happen to
 * match (#62).
 *
 * @param {string} calendarName The name of the calendar that is being tested.
 * @param {number|null} [year=null] Optional year to include as a class on card elements.
 * @return {string} The HTML template as a string.
 */
const testTemplate = ( calendarName, year = null ) => {
    const calendarSlug = slugify(calendarName);
    const yearClass = year !== null ? ` year-${year}` : '';
    // The `parses` card names the response format being validated, so it has to be rendered with the
    // *currently selected* one. Rendering a literal `JSON` here made the `#APIResponseSelect` handler
    // a no-op in effect: it rewrote every `.response-type` span, then called `setupPage()`, which
    // rebuilt these very cards from this template and put `JSON` straight back. Choosing YAML, XML or
    // ICS therefore left the cards claiming JSON while the run validated something else.
    return `
<p class="text-center mb-0 bg-secondary text-white currentSelectedCalendar" title="${calendarName}">${truncate( calendarName, 22 )}</p>
${stepCardsHtml({
    steps: stepsForCheck(),
    classesFor: cardClass => `${cardClass} calendar-${calendarSlug}${yearClass}`,
    icon: CARD_ICON,
    responseType: currentResponseType,
    spread: false
})}
`;
}

/**
 * Returns a string that represents the HTML template for a specific year of calendar data testing.
 * This template is used in the index page to represent the state of a calendar test.
 * The template has the following structure:
 * - A paragraph with the year of the calendar being tested.
 * @param {number} idx The index of the year to be tested.
 * @param {Array<number>} years The years array for the current run (may differ from the global Years on replay).
 * @return {string} The HTML template as a string.
 */
const calDataTestTemplate = ( idx, years ) => {
    const year = years[ years.length - idx ];
    return `
<div data-item-label="${year}">
    <p class="text-center mb-0 year-${year} fw-bold">${year}</p>
</div>
`;
}

/**
 * Returns a string that represents the HTML template for a specific source data check.
 * The template has the following structure:
 * - A paragraph with the name of the source data check.
 * - One card per step the check advertised, from `stepsForCheck()` — `step-exists` for `exists`,
 *   `step-parses` for `parses`, `step-validates` for `validates`. A check that advertises no `steps`
 *   (the `LitCalMetadata` URL check, and any run stored before the #42 migration) gets all three.
 * The template is used by the `index.js` script.
 *
 * Two shapes reach this template. A live run supplies an advertised inventory item —
 * `{id, label, steps}` — whose caption is the server's own label and whose tooltip is the id the
 * request actually carries; that is the shape #42 moves this page to. The URL check this page
 * still renders directly (`LitCalMetadata`), and any run stored before this migration replayed
 * from the Past Runs dropdown, carry the old `{validate, category, sourceFile|sourceFolder}`
 * shape instead — a slug this page invented and the repo-relative path it invented it from.
 * Replaying those stored runs is not optional, so both shapes must render.
 *
 * @param {object} item An inventory item (`{id, label, steps}`) or a `{validate, category, sourceFile}` URL/legacy check.
 * @return {string} The HTML template as a string.
 */
const sourceDataCheckTemplate = ( item ) => {
    const fromInventory = undefined !== item.id;

    let categoryStr;
    // Category descriptions keyed off a `validate` slug prefix only ever matched the legacy
    // slug families (`national-calendar-`, `wider-region-`, `diocesan-calendar-`,
    // `proprium-de-sanctis-`) this page composed before #42; an inventory item carries no
    // `validate` at all, so this only runs for the URL check and for replayed pre-#42 runs.
    if ( false === fromInventory ) {
        if ( item.validate.startsWith('national-calendar-') ) {
            categoryStr = 'National Calendar definition: defines any actions that need to be taken on the liturgical events already defined in the Universal Calendar, to adapt them to this specific National Calendar';
        } else if ( item.validate.startsWith('wider-region-') ) {
            categoryStr = 'Wider Region definition: contains any liturgical events that apply not only to a particular nation, but to a group of nations that belong to the wider region. There will also be translation files associated with this data';
        } else if ( item.validate.startsWith('diocesan-calendar-') ) {
            categoryStr = 'Diocesan Calendar definition: contains any liturgical events that are proper to the given diocese. This data will not overwrite national or universal calendar data, it will be simply appended to the calendar';
        } else if ( item.validate.startsWith('proprium-de-sanctis-') ) {
            categoryStr = 'Proprium de Sanctis data: contains any liturgical events defined in the Missal printed for the given nation, that are not already defined in the Universal Calendar';
        }
    }
    const validateSlug = fromInventory ? idToCardClass( item.id ) : slugify( item.validate );
    // An inventory item with an absent/null label falls back to `validate` (which it doesn't
    // have) and then to `id`, so a caption is never the literal string "undefined" -- exactly the
    // defect the tooltip comment below already records having been fixed once.
    const caption = item.label ?? item.validate ?? item.id;
    // A legacy check names either a single file or a folder of i18n files, never both. Reading
    // only `sourceFile` rendered `title="undefined"` for every folder check.
    const tooltip = item.id ?? item.sourceFile ?? item.sourceFolder ?? '';
    const escapedTooltip = escapeHtmlAttr(tooltip);
    const escapedCaption = escapeHtmlAttr(caption);
    const infoIcon = categoryStr ? ` <span role="button" data-bs-toggle="tooltip" data-bs-title="${escapeHtmlAttr(categoryStr)}"><i class="fas fa-circle-info fa-fw" aria-hidden="true"></i></span>` : '';
    // The label is not truncated to a character budget: it wraps, exactly as `resources.js`'s
    // `sourceTemplate()` renders these same slugs. A character count is only a proxy for pixel
    // width and cannot know glyph widths, which is how the previous 30-char budget for folder
    // checks failed on precisely one label: `ambrosian-proprium-de-tempore*` overflowed its
    // column and wrapped, while the equally long `ambrosian-proprium-de-sanctis*` fit, because
    // `m` is far wider than `i`. Widening or narrowing the budget only moves that boundary.
    //
    // Equal-height label boxes — so a slug that needs two or three lines pushes every card on its
    // grid line down together instead of misaligning its own column — are `index.css`'s job, via
    // the subgrid on `.check-grid > div`. Nothing here needs a height or a width.
    return `<div data-item-label="${escapedCaption}">
    <p class="text-center mt-1 mb-0 bg-secondary text-white"><span title="${escapedTooltip}" class="text-break d-inline-block w-75">${escapedCaption}</span>${( false === fromInventory && item.category !== 'universalcalendar' ) ? infoIcon : ''}</p>
${stepCardsHtml({
    steps: stepsForCheck( item ),
    classesFor: cardClass => `${validateSlug} ${cardClass}`,
    icon: CARD_ICON
})}
</div>
`;
}


const truncate = ( source, size ) => source.length > size ? source.slice( 0, size - 1 ) + "*" : source;

/**
 * The options used to format the date in the assertions.
 * @constant
 * @type {Object}
 * @property {string} weekday - The representation of the weekday. Possible values include "long", "short", "narrow".
 * @property {string} year - The representation of the year. Possible values include "numeric", "2-digit".
 * @property {string} month - The representation of the month. Possible values include "long", "short", "narrow".
 * @property {string} day - The representation of the day. Possible values include "numeric", "2-digit".
 * @property {string} timeZone - The time zone to use. The only value currently supported is "UTC".
 */
const IntlDTOptions = {
    weekday: 'short',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC'
};


let UnitTests = null;
let RomanMissals = null;
let currentState;

let startTestRunnerBtnLbl = '';

let successfulTests = 0;
let failedTests = 0;

let successfulSourceDataTests = 0;
let failedSourceDataTests = 0;

let successfulCalendarDataTests = 0;
let failedCalendarDataTests = 0;

let successfulUnitTests = 0;
let failedUnitTests = 0;

let currentRunToken = null;

/**
 * The run summary above the grid: progress bar, live feed and failure bin.
 *
 * Fed from the places that *count* a result, never from the painter, so the bin's count is the
 * Failed total by construction and the bar's "done" is the two totals added up.
 */
const failureBin = ( () => {
    const button = document.querySelector( '#failureBinButton' );
    const list = document.querySelector( '#failureBinList' );
    // The count is announced through the throttled #runProgressAnnounce, not from the button.
    const countElement = document.querySelector( '#failureBinCount' );
    const strings = {
        ...binStrings,
        failed: ( n ) => pluralString( binStrings.failed, n ),
        unrecorded: ( n ) => pluralString( binStrings.unrecorded, n )
    };
    return button && list ? createFailureBin( { button, list, strings, countElement } ) : null;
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

// "Show all checks" starts open from `md` up and closed on a phone. Not remembered between visits.
( () => {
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
} )();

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

let highlightedCard = null;
let highlightTimer = null;

// "Show in grid" from the failure bin: open every closed collapse around the card (the grid, its
// section, a unit test's own item), close the bin, and only then scroll, since both the
// collapses' growth and the offcanvas returning focus to its button would move the page after it.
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

/**
 * A failure frame the page made up for a card (a rejected request, a step the server never answered)
 * names no test, so a saved run would store `test: null` and its replay could not credit the
 * failure to the test's own counter. In the unit-test phase the test is the accordion item around
 * the card; its name goes in the frame's `test`, which the result collector already reads.
 *
 * @param {Object} frame
 * @param {?Element} card
 * @returns {Object}
 */
const withTestName = ( frame, card ) => {
    if ( currentState !== TestState.SpecificUnitTests || frame.target?.id || frame.test ) {
        return frame;
    }
    const testName = card?.closest( '#specificUnitTestsAccordion > .accordion-item' )?.dataset.itemLabel;
    return testName ? { ...frame, test: testName } : frame;
};

/** The bin's phase key for `currentState`. Not {@link phaseForState}: that one is the stored format's. */
const binPhaseForState = () => {
    switch ( currentState ) {
        case TestState.ExecutingValidations: return 'sourceData';
        case TestState.ValidatingCalendarData: return 'calendarData';
        case TestState.SpecificUnitTests: return 'unitTests';
        default: return null;
    }
};

const SECTION_PANEL = Object.freeze( {
    sourceData: '#sourceDataTests',
    calendarData: '#calendarDataTests',
    unitTests: '#specificUnitTests'
} );

/**
 * The heading of a phase's section, as `index.php` labels its accordion item.
 * @param {?string} phase
 * @returns {string}
 */
const sectionLabelFor = ( phase ) => {
    const panel = null === phase ? null : document.querySelector( SECTION_PANEL[ phase ] );
    return panel?.closest( '.accordion-item' )?.getAttribute( 'data-section-label' ) ?? '';
};

const FEED_LINES = 3;
const ANNOUNCE_EVERY_MS = 5000;
let lastAnnounced = 0;
let announceTimer = null;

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
    const total = Number( document.querySelector( '#total-tests-count' )?.textContent ) || 0;
    const done = complete ? total : Math.min( successfulTests + failedTests, total );
    const text = binStrings.progress.replace( '%1$s', numberFormat.format( done ) ).replace( '%2$s', numberFormat.format( total ) );
    bar.setAttribute( 'aria-valuenow', String( done ) );
    bar.setAttribute( 'aria-valuemax', String( total ) );
    bar.querySelector( '.progress-bar' )?.style.setProperty( 'width', `${total ? ( 100 * done / total ) : 0}%` );
    updateText( 'runProgressText', text );
};

/**
 * Tell a screen reader the progress and the failed count now. Called at the end of a run and once
 * for a replay; during a run, through {@link scheduleAnnouncement}. Never for a scaffold rebuild,
 * which would announce "0 / N" on every page load and calendar change.
 * @returns {void}
 */
const announceNow = () => {
    clearTimeout( announceTimer );
    announceTimer = null;
    lastAnnounced = Date.now();
    updateText( 'runProgressAnnounce', binStrings.announce
        .replace( '%1$s', document.querySelector( '#runProgressText' )?.textContent ?? '' )
        .replace( '%2$s', pluralString( binStrings.failed, failedTests ) ) );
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

/**
 * Report one counted result to the summary. Call it beside the counter it belongs to.
 * @param {boolean} passed
 * @param {import('./failureBin.js').FailureEntry} entry - For a pass only `item` and `step` are read.
 * @returns {void}
 */
const noteResult = ( passed, entry ) => {
    if ( !passed ) {
        failureBin?.add( entry );
    }
    pushFeedLine( passed, entry );
    renderProgress();
    scheduleAnnouncement();
};

/**
 * The labels of the card a step frame was painted on, or "unknown" when no card is registered.
 * @param {object} responseData
 * @returns {{ card: ?Element, section: string, item: string, step: string }}
 */
const labelsForFrame = ( responseData ) => {
    try {
        return cardLabelsForFrame( responseData );
    } catch ( error ) {
        // Never let a label lookup cost the count its entry: fall back to "unknown".
        console.error( 'Could not resolve the card for a frame.', error, responseData );
        return { card: null, section: sectionLabelFor( binPhaseForState() ), item: binStrings.unknown, step: binStrings.unknown };
    }
};

/** @see labelsForFrame, which guards this. */
const cardLabelsForFrame = ( responseData ) => {
    // The runner registered the card under its container; the phase's panel is the same scope, so
    // a selector suffix cannot resolve to a look-alike card in another section.
    const phase = binPhaseForState();
    const selector = phaseRunner.selectorFor( responseData.requestId, responseData.step );
    const scope = ( null === phase ? null : document.querySelector( SECTION_PANEL[ phase ] ) ) ?? document;
    const card = selector ? scope.querySelector( selector ) : null;
    return card
        ? { card, ...describeCard( card ) }
        : { card: null, section: sectionLabelFor( phase ), item: binStrings.unknown, step: binStrings.unknown };
};

/** Empty the bin and feed and zero the bar, for a new run or a rebuilt scaffold. */
const resetRunSummary = () => {
    failureBin?.reset();
    document.querySelector( '#runFeed' )?.replaceChildren();
    clearTimeout( announceTimer );
    announceTimer = null;
    lastAnnounced = 0;
    updateText( 'runProgressAnnounce', '' );
    renderProgress();
};

/**
 * Count one failure against the global total and the current phase's total.
 *
 * The *phase* is always known from `currentState`, even for a frame that is unusable, so the failure
 * is booked against both the global total and the current phase's total. Incrementing only
 * the global one would leave the header count and the per-phase counts disagreeing, which is
 * the same silent drift #43 flags for unmatched selectors.
 *
 * Module scope, as `phaseRunner` itself is: `phaseRunner`'s `onUnattributableFailure`
 * callback is built at module load, and a `countUnattributableFailure` defined inside the
 * connection module would not exist yet when that callback is constructed (see resources.js,
 * where the same move fixed a `ReferenceError` the watchdog's callback would otherwise raise).
 *
 * @returns {void}
 */
const countFailure = () => {
    updateText( 'failedCount', ++failedTests );
    switch ( currentState ) {
        case TestState.ExecutingValidations:
            updateText( 'failedSourceDataTestsCount', ++failedSourceDataTests );
            break;
        case TestState.ValidatingCalendarData:
            updateText( 'failedCalendarDataTestsCount', ++failedCalendarDataTests );
            break;
        case TestState.SpecificUnitTests:
            // Only the phase total: without a usable `test` property there is no per-test
            // accordion counter to attribute it to.
            updateText( 'failedUnitTestsCount', ++failedUnitTests );
            break;
    }
};

/**
 * Count a failure that has no card, and give it its bin entry: the phase it happened in and why.
 *
 * {@link countFailure} only does the arithmetic, so that an attributed failure can be counted with
 * it and carry its own, carded entry instead — every counted failure gets exactly one entry.
 *
 * @param {string} [message] - Defaults to "A reply from the server could not be read".
 * @returns {void}
 */
const countUnattributableFailure = ( message = binStrings.unreadable ) => {
    countFailure();
    const phase = binPhaseForState();
    noteResult( false, { phase, section: sectionLabelFor( phase ), item: '', step: '', message, card: null } );
};

/**
 * Re-read one unit test's failed-card tally from the DOM.
 *
 * The `error` step branch resolves the test a frame belongs to from `target.id`, but a
 * `protocolError` frame carries no `target` at all — so an attributed rejection (#70) would leave
 * this counter reading fewer failures than the accordion has red cards, which is exactly the drift
 * between the totals and the rendered cards that #42 set out to remove.
 *
 * The card the runner painted is the attribution instead: it sits inside its own test's accordion
 * panel, whose id (`specificUnitTest-{slug}`) names the test, and the per-test counter is a DOM
 * tally of `.bg-danger` within that panel in the first place — the same query the `error` branch
 * runs, reached from the card rather than from the frame.
 *
 * @param {?Element} card - The card just painted.
 * @returns {void}
 */
const refreshUnitTestFailedCount = ( card ) => {
    const panelId = card?.closest( '.accordion-collapse' )?.id ?? '';
    if ( false === panelId.startsWith( 'specificUnitTest-' ) ) {
        return;
    }
    const testSlug = panelId.slice( 'specificUnitTest-'.length );
    updateText( `failed${testSlug}TestsCount`, document.querySelectorAll( `#${panelId} .bg-danger` ).length );
};

/**
 * The one phase runner for this page's phases.
 *
 * Replaces what this page used to own directly: the registry-backed painter (painting by the CSS
 * selector the server composed, replaced per the coupling #42 removes), the phase watchdog, the
 * request-id minting and the send path. `resources.js` needs the same four, so they live in
 * {@link createPhaseRunner} — shared rather than copied, which is what #42 exists to achieve.
 *
 * `canAdvance()` collapses the two advance guards this page used to keep separately —
 * `currentState !== JobsFinished` for a terminal frame and
 * `currentState !== JobsFinished && currentState !== Stopped` for giving up — into the single,
 * stricter guard. Behaviour-preserving, not a widening: `handleWebSocketMessage()` already returns early
 * once `currentState === Stopped`, so the terminal-frame path is unreachable in that state
 * regardless. See {@link createPhaseRunner}'s `giveUpOnOutstandingRequests`.
 *
 * `socket` below reads `wsClient`, which is declared *later* in this file. That is safe because it
 * is an accessor rather than a value: it runs at send time, long after module evaluation, which is
 * the same reason the runner takes a `function(): ?WebSocket` instead of a socket in the first
 * place. Reordering the two declarations would work equally well; keeping `phaseRunner` beside the
 * counters it closes over is worth more than avoiding the forward reference.
 */
const phaseRunner = createPhaseRunner( {
    // A resource-less URL check (`LitCalMetadata`) carries no `id` and is known by its own
    // `validate` slug; every other check is an inventory item, known by the opaque `id` the
    // server minted, turned into a class with `idToCardClass()`.
    cardSlugFor: ( check ) => ( undefined === check.id ? slugify( check.validate ) : idToCardClass( check.id ) ),
    onAdvance: () => runTests(),
    onUnattributableFailure: ( message ) => countUnattributableFailure( message ),
    // One card the runner painted red for a request the server rejected outright (#70). Recorded
    // and counted exactly as an `error` step frame for that card would be: the global and phase
    // totals through `countFailure()`, with a bin entry naming the card painted with the rejection
    // text — plus, in the unit-test phase, the per-test accordion counter that only an attributed
    // failure can reach.
    onAttributedFailure: ( frame, selector, card ) => {
        resultCollector.record( phaseForState(), withTestName( frame, card ), selector );
        countFailure();
        noteResult( false, { phase: binPhaseForState(), ...describeCard( card ), message: frame.text ?? '', card } );
        if ( currentState === TestState.SpecificUnitTests ) {
            refreshUnitTestFailedCount( card );
        }
    },
    // One card the watchdog gave up on, already painted red with "No reply from the server": counted
    // and recorded as an attributed failure, with its own carded entry rather than a card-less one.
    onAbandonedCard: ( card, selector ) => {
        resultCollector.record( phaseForState(), withTestName( { type: 'error', text: binStrings.noReply }, card ), selector );
        countFailure();
        noteResult( false, { phase: binPhaseForState(), ...describeCard( card ), message: binStrings.noReply, card } );
        if ( currentState === TestState.SpecificUnitTests ) {
            refreshUnitTestFailedCount( card );
        }
    },
    noReplyText: binStrings.noReply,
    // The `onOpen` callback handed to `createWebSocketClient()` only resets `currentState` when no
    // run is in flight (#66), so a mid-run reconnect cannot land the watchdog in the `ReadyState`
    // case and restart a phase. Note that adding `currentRunToken !== null` here would be inert: the
    // token stays set across exactly that window, so the guard had to go in `onOpen`, not here.
    canAdvance: () => currentState !== TestState.JobsFinished && currentState !== TestState.Stopped,
    socket: () => wsClient.socket(),
    runToken: () => currentRunToken
} );

/**
 * Exported only so a spec can trigger the watchdog without waiting out the clock. See wsRunner.js.
 */
export const giveUpOnOutstandingRequests = () => phaseRunner.giveUpOnOutstandingRequests();

// The rite-level calendar of the default rite, which is what the calendar select's empty option
// selects on mount. Not 'VA': `Health::buildCalendarRequestPath()` resolves both to /roman/{year},
// but Vatican City is to gain its own national calendar data distinct from the General Roman
// Calendar, so the two must stop sharing an identifier.
let currentSelectedCalendar = "roman";
let currentNationalCalendar = null;
let currentCalendarCategory = "ritecalendar";
/**
 * The typed calendar identity the v2 `validateCalendar` message carries — `{kind, id?, rite}`.
 *
 * Derived once, in `resolveCalendarTargetFromControls()`, from the same `data-calendartype` dataset
 * read that already produces `currentCalendarCategory`, and kept in sync by that function's two
 * callers (`handleCalendarSelectChange()` and `resyncLiveStateFromDom()`). Not re-derived at
 * send-time: a second reader of that dataset attribute would invite the two drifting apart.
 */
let currentCalendarIdentity = { kind: 'rite', rite: 'roman' };
/**
 * The liturgical rite of the currently selected calendar.
 * Derived from the rite select's own value (see `resolveCalendarTargetFromControls()`); 'roman' by default.
 */
let currentRite = "roman";
let currentResponseType = "JSON";
let currentSourceDataChecks = [];
let SpecificUnitTestCategories = [];
let SpecificUnitTestYears = {};

/**
 * Manages the state of the test runner, executing tests and reporting results
 * @function runTests
 * @description
 * This function is called by the test runner button, and it manages the state of
 * the test runner, executing tests and reporting results. It transitions through
 * several states, including:
 * - ReadyState: The initial state of the test runner, which is entered when the
 *   test runner button is clicked. In this state, the test runner uncollapses the
 *   accordion for the current tests and sends the first source data test to the
 *   worker.
 * - ExecutingValidations: In this state, the test runner sends source data tests
 *   to the worker, and when all source data tests have been sent, it transitions
 *   to the ValidatingCalendarData state.
 * - ValidatingCalendarData: In this state, the test runner sends calendar data
 *   tests to the worker, and when all calendar data tests have been sent, it
 *   transitions to the SpecificUnitTests state.
 * - SpecificUnitTests: In this state, the test runner sends specific unit tests
 *   to the worker, and when all specific unit tests have been sent, it transitions
 *   to the JobsFinished state.
 * - JobsFinished: In this state, the test runner reports that all jobs have been
 *   finished, and it becomes ready to start a new test run.
 */
/**
 * Maps the current TestState to the persisted phase key for a Calendars run.
 * @returns {('sourceData'|'calendarData'|'unitTest'|null)}
 */
const phaseForState = () => {
    switch ( currentState ) {
        case TestState.ExecutingValidations: return 'sourceData';
        case TestState.ValidatingCalendarData: return 'calendarData';
        case TestState.SpecificUnitTests: return 'unitTest';
        default: return null;
    }
};

/**
 * Reads a completed performance measure's duration by name, or 0 if absent.
 * @param {string} name
 * @returns {number}
 */
const measureDuration = ( name ) => {
    const entries = performance.getEntriesByName( name );
    return entries.length ? Math.round( entries[ entries.length - 1 ].duration ) : 0;
};

/**
 * Assembles the self-contained Calendars run payload from collected results.
 * @returns {object}
 */
const buildCalendarsPayload = () => {
    const all = resultCollector.all();
    const toDescriptor = ( r ) => ({
        id: r.selector,
        selector: r.selector,
        status: r.status,
        message: r.message,
        test: r.test,
    });
    const byPhase = ( phase ) => all.filter( ( r ) => r.phase === phase ).map( toDescriptor );
    return {
        schemaVersion: 1,
        timestamp: nowIsoStamp(),
        runType: 'calendars',
        calendar: currentSelectedCalendar,
        calendarCategory: currentCalendarCategory,
        rite: currentRite,
        responseType: currentResponseType,
        duration: measureDuration( 'litcalTestRunner' ),
        counts: { successful: successfulTests, failed: failedTests },
        timings: {
            sourceData: measureDuration( 'litcalSourceDataTestRunner' ),
            calendarData: measureDuration( 'litcalCalendarDataTestRunner' ),
            unitTests: measureDuration( 'litcalUnitTestRunner' ),
        },
        scaffold: {
            sourceDataChecks: currentSourceDataChecks,
            years: Years,
            unitTests: renderedUnitTests,
        },
        sourceDataResults: byPhase( 'sourceData' ),
        calendarDataResults: byPhase( 'calendarData' ),
        unitTestResults: byPhase( 'unitTest' ),
    };
};

const runTests = () => {
    switch ( currentState ) {
        case TestState.ReadyState: {
            currentState = TestState.ExecutingValidations;
            performance.mark( 'sourceDataTestsStart' );
            safeCollapseShow('#sourceDataTests');
            phaseRunner.beginPhase( currentSourceDataChecks, { containerSelector: '#sourceDataTests .sourcedata-tests' } );
            phaseRunner.armWatchdog();
            currentSourceDataChecks.forEach( check => {
                if ( undefined === check.id ) {
                    // The one URL check in this phase: no inventory id, so it keeps the legacy shape.
                    phaseRunner.sendMessage( { action: 'executeValidation', ...check } );
                    return;
                }
                phaseRunner.sendMessage( { action: 'validateSource', target: { id: check.id }, requestId: check.requestId } );
            } );
            phaseRunner.advanceIfPhaseIsEmpty();
            break;
        }
        case TestState.ExecutingValidations:
            if ( 0 === phaseRunner.outstandingCount() ) {
                console.log( 'Source file validation jobs are finished! Now continuing to check calendar data...' );
                currentState = TestState.ValidatingCalendarData;
                performance.mark( 'calendarDataTestsStart' );
                safeCollapseShow('#calendarDataTests');

                // Calendar cards are addressed `.calendar-{slug}.{step-class}.year-{n}`, not the
                // default `.{cardSlugFor(check)}.{step-class}` `beginPhase()` would otherwise use, so
                // a custom `cardSelectorFor` is supplied.
                const calendarSlug = slugify( currentSelectedCalendar );
                // `id` is not read by `cardSelectorFor` above; it only names this check in
                // `beginPhase()`'s own diagnostics (`check.id ?? check.validate`), so a missing card
                // warns about a specific year instead of "undefined".
                const yearChecks = Years.map( year => ( { id: `year-${year}`, year } ) );

                phaseRunner.beginPhase( yearChecks, {
                    containerSelector: '.calendardata-tests',
                    cardSelectorFor: ( check, step ) => {
                        const stepClass = STEP_CARD_CLASS[ step ];
                        return undefined === stepClass ? null : `.calendar-${calendarSlug}.${stepClass}.year-${check.year}`;
                    }
                } );
                phaseRunner.armWatchdog();
                yearChecks.forEach( check => {
                    phaseRunner.sendMessage( {
                        action: 'validateCalendar',
                        calendar: currentCalendarIdentity,
                        year: check.year,
                        responseFormat: currentResponseType,
                        requestId: check.requestId
                    } );
                } );
                phaseRunner.advanceIfPhaseIsEmpty();
            }
            break;
        case TestState.ValidatingCalendarData:
            if ( 0 === phaseRunner.outstandingCount() ) {
                console.log( 'Calendar data validation jobs are finished! Now continuing to specific unit tests...' );
                currentState = TestState.SpecificUnitTests;
                performance.mark( 'specificUnitTestsStart' );
                safeCollapseShow('#specificUnitTests');

                // One check per (test, year) pair, registered up front — the same move made for
                // calendar-data in the `ExecutingValidations` case above (`yearChecks`) — so this
                // phase, too, ends on the terminal frames of the requests it started rather than
                // being walked one response at a time.
                //
                // `steps: ['validates']` is set explicitly rather than left to `beginPhase()`'s
                // default (every step in `STEP_CARD_CLASS`, the *check* family's three): a test run
                // reports exactly one step, and defaulting here would have `beginPhase()` probe for
                // `exists`/`parses` cards that this phase never renders, logging a spurious warning
                // for every single check.
                //
                // `id` is not read by `cardSelectorFor` below; it only names this check in
                // `beginPhase()`'s own diagnostics (`check.id ?? check.validate`), so a missing card
                // warns about a specific test and year instead of "undefined".
                const testChecks = SpecificUnitTestCategories.flatMap( category =>
                    SpecificUnitTestYears[ category.test ].map( year => ( {
                        id: `${category.test}-year-${year}`,
                        test: category.test,
                        year,
                        steps: [ 'validates' ]
                    } ) )
                );

                phaseRunner.beginPhase( testChecks, {
                    containerSelector: '#specificUnitTests',
                    cardSelectorFor: ( check, step ) => {
                        const stepClass = TEST_RUN_STEP_CARD_CLASS[ step ];
                        return undefined === stepClass ? null : `.${slugify( check.test )}.year-${check.year}.${stepClass}`;
                    }
                } );
                phaseRunner.armWatchdog();
                testChecks.forEach( check => {
                    safeCollapseShow( `#specificUnitTest-${slugify( check.test )}` );
                    phaseRunner.sendMessage( {
                        action: 'runTest',
                        test: check.test,
                        calendar: currentCalendarIdentity,
                        year: check.year,
                        requestId: check.requestId
                    } );
                } );
                phaseRunner.advanceIfPhaseIsEmpty();
            }
            break;
        case TestState.SpecificUnitTests:
            if ( 0 === phaseRunner.outstandingCount() ) {
                currentState = TestState.JobsFinished;
                runTests();
            }
            break;
        case TestState.JobsFinished: {
            console.log( 'All jobs finished!' );
            phaseRunner.clearWatchdog();
            // The unit-test phase's checks are now all sent up front and run in parallel, so there is
            // no longer a sequential point between individual tests for a per-test mark to fire at —
            // the per-test `specificUnitTest{Name}Start`/`End` marks and `total{Test}TestsTime`
            // updates this phase used to make are gone along with the walk that drove them. The phase
            // is marked as a whole instead: `specificUnitTestsStart` was set when this phase began,
            // and this is the definite end of it, reached exactly once, on the terminal frame that
            // empties the phase's outstanding set. The `total{Test}TestsTime` elements themselves are
            // left at the "0" `appendAccordionItem()` renders them with — `resetTestUI()` already
            // zeroes every `[id$="TestsTime"]` element at the start of a run and scaffold rebuild, so
            // leaving them unwritten here shows a neutral default, never a stale value from a
            // previous run.
            performance.mark( 'specificUnitTestsEnd' );
            performance.measure( 'litcalUnitTestRunner', 'specificUnitTestsStart', 'specificUnitTestsEnd' );
            safeToastShow('#tests-complete');
            currentRunToken = null;
            runInFlight = false;
            announceNow();
            applyControlAvailability();
            const spinIcon = document.querySelector('.fa-spin');
            if (spinIcon) {
                spinIcon.classList.remove('fa-spin', 'fa-rotate');
                spinIcon.classList.add('fa-stop');
            }
            setTestRunnerBtnLblTxt( 'Tests Complete' );
            postRunResults( buildCalendarsPayload() )
                .then( () => safeToastShow('#results-saved') )
                .catch( ( err ) => {
                    // Neither a 401 nor a 403 is a failure of the run, nor of the save path, so
                    // neither is reported as "could not save" — that reads as a defect in a run
                    // that actually succeeded. They are kept apart because the remedy differs:
                    // 401 means nobody is logged in and logging in would help, 403 means someone
                    // is and it would not.
                    if ( 401 === err.status ) {
                        safeToastShow('#results-save-unauthenticated');
                        return;
                    }
                    if ( 403 === err.status ) {
                        safeToastShow('#results-save-forbidden');
                        return;
                    }
                    console.error( 'Failed to persist run results', err );
                    safeToastShow('#results-save-failed');
                });
            break;
        }
    }
}

/**
 * Handles incoming messages from the websocket server.
 * Each message is expected to be a JSON object with the following properties:
 * - type: either "success" or "error"
 * - classes: a string of CSS classes that identify which test is being reported
 * - text: a string of text to display in case of an error
 * If the message is a success, it updates the corresponding success count and
 * marks the test as successful. If the message is an error, it updates the
 * corresponding failed count and marks the test as failed. If the test is
 * finished, it updates the total test time and displays it.
 *
 * @param {MessageEvent} e
 * @returns {void}
 */
const handleWebSocketMessage = ( e ) => {
    // Parsed once, before the run guards, because one frame is not about a run: the server's
    // `hello` arrives on connect and carries no run token — which is exactly what makes it
    // invisible to a client that predates it, and exactly why the guards below would discard
    // it. This page used to return early on `currentRunToken === null`, which is always true at
    // connect time, so the handshake was thrown away before `readHello()` could be reached at
    // all; reading it is #69 item 1, and the restructuring is the substance of it.
    // See readHello(), and the matching shape in resources.js.
    let responseData;
    let parseError = null;
    try {
        responseData = JSON.parse( e.data );
    } catch ( error ) {
        parseError = error;
    }

    if ( null === parseError && readHello( responseData ) ) {
        // The advertisement is only readable once `hello` has been read, and this is the one place
        // that is true. `validateCalendar` is the action this page sends, which is what makes the
        // per-action shape usable directly rather than needing a rule about which half applies here.
        const format = populateResponseFormatSelect(
            document.querySelector( '#APIResponseSelect' ),
            'validateCalendar'
        );
        if ( null !== format && format !== currentResponseType ) {
            // A format the server no longer offers was selected, so the select just moved. Follow it
            // rather than leaving `currentResponseType` naming a format every request would fail on,
            // and rebuild the scaffold so the cards are labelled with what will actually be sent.
            currentResponseType = format;
            setupPage();
        }
        // The permission the frame just delivered has to be acted on here, because `hello` arrives
        // *after* the `onOpen` callback that set `SocketReady` and last touched the button — so
        // without this the server's verdict would be read only on the next unrelated repaint, and an
        // anonymous visitor would keep a button the server will refuse. Both controls are refreshed:
        // `canRunTests()` now answers from `caller.permissions`, and these are the two places that
        // ask it.
        ReadyToRunTests.tryEnableBtn();
        applyControlAvailability();
        return;
    }

    if ( currentState === TestState.Stopped || currentRunToken === null ) {
        return;
    }

    if ( null !== parseError ) {
        // The state machine is driven from this handler: an exception escaping here means
        // runTests() is never called again and the run wedges with the spinner still going
        // and nothing in the UI to say why (#43). Count it and keep the run moving.
        //
        // Reached only inside a run, as before: an unparseable frame arriving before one is
        // nothing to attribute a failure to, and pumping the state machine for it would be
        // acting on a run that has not started.
        console.error( 'Discarding unparseable WebSocket frame.', parseError, e.data );
        countUnattributableFailure();
        if ( currentState !== TestState.JobsFinished ) {
            runTests();
        }
        return;
    }
    // We only reach here with an active run (currentRunToken !== null), so require every
    // response to carry the matching token. This discards both mismatched responses from a
    // previous run and untagged stragglers that could otherwise mutate the new run's UI.
    //
    // The object test is load-bearing, not defensive noise: `JSON.parse('null')` succeeds and
    // returns `null`, so reading `.runToken` off it throws a TypeError — between the two
    // try/catch blocks, escaping both, and wedging the run exactly as an unparseable frame
    // used to. Bare scalars box rather than throw, but are rejected here all the same.
    if ( null === responseData || 'object' !== typeof responseData || responseData.runToken !== currentRunToken ) {
        return;
    }
    console.log( responseData );

    // Any frame of this run is proof the server is still answering.
    phaseRunner.restartWatchdog();

    // The terminal frame ends a request; it reports no step outcome, so it must not be painted,
    // recorded or counted. Counting it would inflate the totals badge past the number of
    // rendered cards — the drift #42 describes, arrived at from the other direction.
    if ( phaseRunner.noteTerminalFrame( responseData ) ) {
        return;
    }

    // A frame for a request the watchdog already gave up on: those steps are booked, so it is
    // neither painted, counted nor recorded, whichever phase is current now (#106).
    if ( phaseRunner.isLateFrame( responseData ) ) {
        return;
    }

    // A rejection is an *ending* for the request it names (#70). Handled here rather than left
    // to the `type` dispatch below, which had no branch for it: the frame fell through to the
    // unattributable `else`, booked one failure for a request whose scaffold rendered three
    // cards, and — carrying no `step: 'complete'` — never ended the request, so the phase sat
    // out the full silence watchdog even though the server had answered instantly.
    if ( phaseRunner.handleProtocolError( responseData ) ) {
        return;
    }

    try {
        if ( responseData.type === "success" ) {
            phaseRunner.paintResult( responseData );
            // `selectorFor()` returns null when the phase never registered this requestId/step
            // pair (or registered it but the card was not found in the DOM), or when the frame
            // carries no requestId at all (live behaviour against a server predating the typed
            // protocol). Recorded as `selector: null` rather than falling back to the server's
            // `classes` string, which this migration removed as a wire-correlation mechanism.
            resultCollector.record( phaseForState(), responseData, phaseRunner.selectorFor( responseData.requestId, responseData.step ) ?? null );
            updateText('successfulCount', ++successfulTests);
            noteResult( true, labelsForFrame( responseData ) );
            switch ( currentState ) {
                case TestState.ExecutingValidations: {
                    updateText('successfulSourceDataTestsCount', ++successfulSourceDataTests);
                    break;
                }
                case TestState.ValidatingCalendarData: {
                    updateText('successfulCalendarDataTestsCount', ++successfulCalendarDataTests);
                    break;
                }
                case TestState.SpecificUnitTests: {
                    updateText('successfulUnitTestsCount', ++successfulUnitTests);
                    // `responseData.test` is not part of the published `WebSocketFrame.json`
                    // schema — the server never sends it. `target.id` is the real source: a
                    // test-run frame's `target` is built by `Health::sendTestResult()` via
                    // `frameTarget($test, [...])`, so `target.id` names the test.
                    // `responseData.test` is kept only as a fallback for a stub or server that
                    // predates the typed target.
                    const testName = responseData.target?.id ?? responseData.test;
                    // A frame naming no test cannot be attributed to a per-test panel, and this
                    // phase is chosen by `currentState` rather than by the frame — so a late frame
                    // from an earlier phase (the `executeValidation` shape, whose `target` is
                    // `null`) can land here. `slugify(undefined)` throws, and an exception escaping
                    // this handler is exactly the #43 wedge described above: `runTests()` is never
                    // called again and the run hangs with its spinner still going. Skip the
                    // per-test half and keep the phase and global counters, which are already
                    // updated above. Matches the `if ( !d.test )` guard the replay path uses.
                    if ( testName ) {
                        const testSlug = slugify(testName);
                        const specificUnitTestSuccessCount = document.querySelectorAll(`#specificUnitTest-${testSlug} .bg-success`).length;
                        updateText(`successful${testSlug}TestsCount`, specificUnitTestSuccessCount);
                    } else {
                        console.warn( 'Unit-test frame names no test; counted in the phase total but not against any test panel.', responseData );
                    }
                    break;
                }
            }
        }
        else if ( responseData.type === "error" ) {
            phaseRunner.paintResult( responseData );
            // See the matching comment on the success branch above: `selectorFor()` can still
            // legitimately return null, and that is recorded as `selector: null`.
            resultCollector.record( phaseForState(), responseData, phaseRunner.selectorFor( responseData.requestId, responseData.step ) ?? null );
            // Labels before the counter, so nothing between the two can count a failure without its entry.
            const failure = { phase: binPhaseForState(), ...labelsForFrame( responseData ), message: responseData.text ?? '' };
            updateText('failedCount', ++failedTests);
            noteResult( false, failure );
            switch ( currentState ) {
                case TestState.ExecutingValidations: {
                    updateText('failedSourceDataTestsCount', ++failedSourceDataTests);
                    break;
                }
                case TestState.ValidatingCalendarData: {
                    updateText('failedCalendarDataTestsCount', ++failedCalendarDataTests);
                    break;
                }
                case TestState.SpecificUnitTests: {
                    updateText('failedUnitTestsCount', ++failedUnitTests);
                    // See the matching comment on the success branch above: `target.id`, not the
                    // never-sent `responseData.test`, is the real source for the test name.
                    const testName = responseData.target?.id ?? responseData.test;
                    // See the matching guard on the success branch above.
                    if ( testName ) {
                        const testSlug = slugify(testName);
                        const specificUnitTestFailedCount = document.querySelectorAll(`#specificUnitTest-${testSlug} .bg-danger`).length;
                        updateText(`failed${testSlug}TestsCount`, specificUnitTestFailedCount);
                    } else {
                        console.warn( 'Unit-test frame names no test; counted in the phase total but not against any test panel.', responseData );
                    }
                    break;
                }
            }
        }
        else {
            // `echobot` is what the server returns for a malformed or unrecognised message.
            // Silently ignoring it (while still advancing the state machine below) is how a
            // protocol error used to disappear from the UI entirely.
            console.error( `Unexpected response type "${responseData.type}" — treating as a failure.`, responseData );
            // An `echobot` says why it refused; that reason is what the bin should show.
            const serverText = 'string' === typeof responseData.text ? responseData.text.trim() : '';
            countUnattributableFailure( serverText || undefined );
        }
    } catch ( handlerError ) {
        // Same reasoning as the parse guard: a response we cannot process must not stop
        // the run from finishing.
        console.error( 'Failed to process a WebSocket response.', handlerError, responseData );
        countUnattributableFailure();
    }
    if ( currentState !== TestState.JobsFinished ) {
        runTests();
    }
    performance.mark( 'litcalTestRunnerEnd' );
    const totalTestTime = performance.measure( 'litcalTestRunner', 'litcalTestRunnerStart', 'litcalTestRunnerEnd' );
    console.log( 'Total test time = ' + Math.round( totalTestTime.duration ) + 'ms' );
    updateText('total-time', MsToTimeString( Math.round( totalTestTime.duration ) ));
    switch ( currentState ) {
        case TestState.ExecutingValidations: {
            performance.mark( 'sourceDataTestsEnd' );
            const totalSourceDataTestTime = performance.measure( 'litcalSourceDataTestRunner', 'sourceDataTestsStart', 'sourceDataTestsEnd' );
            updateText('totalSourceDataTestsTime', MsToTimeString( Math.round( totalSourceDataTestTime.duration ) ));
            break;
        }
        case TestState.ValidatingCalendarData: {
            performance.mark( 'calendarDataTestsEnd' );
            const totalCalendarDataTestTime = performance.measure( 'litcalCalendarDataTestRunner', 'calendarDataTestsStart', 'calendarDataTestsEnd' );
            updateText('totalCalendarDataTestsTime', MsToTimeString( Math.round( totalCalendarDataTestTime.duration ) ));
            break;
        }
        case TestState.SpecificUnitTests: {
            performance.mark( 'specificUnitTestsEnd' );
            const totalUnitTestTime = performance.measure( 'litcalUnitTestRunner', 'specificUnitTestsStart', 'specificUnitTestsEnd' );
            updateText('totalUnitTestsTime', MsToTimeString( Math.round( totalUnitTestTime.duration ) ));
            break;
        }
    }
};

/**
 * This page's connection to the test server.
 *
 * The socket lifecycle — URL, reconnect timer, status badge, `resetHello()` on close — lives in
 * {@link module:wsClient}, shared with `resources.js` (#69 item 2). What stays here is the part
 * that is genuinely this page's: its `TestState` enum and its `ReadyToRunTests` gate.
 */
const wsClient = createWebSocketClient( {
    onMessage: handleWebSocketMessage,

    onOpen: () => {
        // Only when no run is in flight (#66). A mid-run socket drop that reconnects must not reset
        // the state machine: the silence watchdog would then see `ReadyState`, `canAdvance()` would
        // return true, and `onAdvance()` -> `runTests()` would re-enter the `ReadyState` case and
        // re-send the entire source-data phase on the new socket under the stale run token,
        // doubling every counter against an already-painted scaffold. Preserving the phase lets the
        // watchdog give up on the outstanding requests and advance the run normally instead.
        if ( null === currentRunToken ) {
            currentState = TestState.ReadyState;
        }
        ReadyToRunTests.SocketReady = true;
        ReadyToRunTests.tryEnableBtn();
    },

    onClose: () => {
        ReadyToRunTests.SocketReady = false;
        ReadyToRunTests.tryEnableBtn();
    }
} );

/**
 * Sets the text content of the #startTestRunnerBtnLbl element to the given
 * string.
 * @param {string} txt - The text to set.
 */
const setTestRunnerBtnLblTxt = ( txt ) => {
    updateText('startTestRunnerBtnLbl', txt);
}

/**
 * Resets all test UI elements back to their initial state.
 * This includes resetting card colors, icons, counters, timers,
 * and removing any error tooltips injected during the previous run.
 */
const resetTestUI = () => {
    // Reset all test result cards (source data, calendar data, and unit tests).
    // Scope to .card so the permanent per-section summary badges (.test-status-item)
    // keep their fixed green/red styling and are not reset to the "pending" state.
    document.querySelectorAll('#testSuiteAccordion .card.bg-success, #testSuiteAccordion .card.bg-danger').forEach(el => {
        el.classList.remove('bg-success', 'bg-danger');
        el.classList.add('bg-info');
    });
    document.querySelectorAll('#testSuiteAccordion .card .fa-circle-check, #testSuiteAccordion .card .fa-circle-xmark').forEach(el => {
        el.classList.remove('fa-circle-check', 'fa-circle-xmark');
        el.classList.add('fa-circle-question');
    });

    // Dispose Bootstrap Tooltip instances tracked in tooltipMap
    tooltipMap.forEach(tooltip => {
        tooltip.hide();
        tooltip.dispose();
    });
    tooltipMap.clear();

    // Remove error tooltip DOM elements, disposing any Bootstrap Tooltip instance on each
    document.querySelectorAll('#testSuiteAccordion .error-tooltip').forEach(el => {
        const instance = bootstrap.Tooltip.getInstance(el);
        if (instance) {
            instance.dispose();
        }
        el.remove();
    });

    // Reset all success/fail counters displayed in the UI
    document.querySelectorAll('.successfulCount, .failedCount').forEach(el => el.textContent = '0');

    // Reset all timer displays
    updateText('total-time', '0');
    updateText('totalSourceDataTestsTime', '0');
    updateText('totalCalendarDataTestsTime', '0');
    updateText('totalUnitTestsTime', '0');
    document.querySelectorAll('[id$="TestsTime"]').forEach(el => {
        if (el.id.startsWith('total') && !['totalSourceDataTestsTime', 'totalCalendarDataTestsTime', 'totalUnitTestsTime'].includes(el.id)) {
            el.textContent = '0';
        }
    });

    // Reset internal counter variables.
    // The grand totals belong here with the per-phase ones. They used to be zeroed separately by
    // the start-run handler, which made this function a *partial* reset — every other caller left
    // `successfulTests` / `failedTests` holding the previous run's values, so the DOM read 0 while
    // the next increment jumped straight back to the stale number (#53).
    successfulTests = 0;
    failedTests = 0;
    successfulSourceDataTests = 0;
    successfulCalendarDataTests = 0;
    successfulUnitTests = 0;
    failedSourceDataTests = 0;
    failedCalendarDataTests = 0;
    failedUnitTests = 0;

    resetRunSummary();
}

/**
 * Fetches the four datasets this page builds its scaffold and its checks from, and assigns
 * {@link UnitTests}, {@link RomanMissals} and {@link ValidationsInventory}.
 *
 * **Settled independently, not as one `Promise.all`.** A single rejection there discarded all four
 * results at once: none of the globals was assigned, `setupPage()` never ran, and `.page-loader` —
 * rendered *visible* in the markup and lowered only by a `tryEnableBtn()` that finds every flag set
 * — stayed up for ever over a page that was never going to resolve, with a `console.error` as its
 * only trace. `/validations` answers 429 routinely in local development, which made that the most
 * reachable user-visible failure on this page (#63).
 *
 * @returns {Promise<void>}
 */
const fetchMetadataAndTests = () => {
    return Promise.allSettled( [
        fetchJson( apiFetchUrl( 'tests' ) ),
        fetchJson( apiFetchUrl( 'missals' ) ),
        // `fetchValidations()` does its own fetch/parse/error-handling and resolves straight to the
        // inventory array — it is not a `Response`, so it must not go through `readJsonOrThrow()`.
        fetchValidations( apiFetchBase() )
    ] ).then( ( [ testsResult, missalsResult, validationsResult ] ) => {
        // Positional rather than shape-sniffed: with `allSettled` a dataset that failed has no shape
        // to sniff, and "which endpoint is missing" is exactly what the failure path has to say.
        //
        // `/calendars` is deliberately absent. `mountCalendarControls()` awaits
        // `ApiClient.init()`, which resolves an `ApiBase` and loads the calendar index — the same
        // endpoint, fetched to completion before this function is even called. Fetching it again
        // bought a second copy of one document and, worse, a second *authority*: this page used to
        // ask `apiBase` which nation a diocese belonged to in one function and `MetaData` the same
        // question forty lines away in another, so the two could disagree. See
        // `buildNonVASourceDataChecks()`, which now reads the one the controls were built from.
        if ( 'fulfilled' === testsResult.status ) {
            const testsData = testsResult.value;
            if ( Array.isArray( testsData ) ) {
                UnitTests = testsData;
            } else if ( Array.isArray( testsData?.litcal_tests ) ) {
                UnitTests = testsData.litcal_tests;
            } else {
                console.error( 'Could not decode tests data! Expected an array, or an object with a `litcal_tests` array; got:', testsData );
            }
        } else {
            console.error( 'Could not load the unit tests:', testsResult.reason );
        }

        if ( 'fulfilled' === missalsResult.status && missalsResult.value?.hasOwnProperty( 'litcal_missals' ) ) {
            RomanMissals = missalsResult.value.litcal_missals;
        } else {
            console.error( 'Could not load the missals metadata:', missalsResult.reason ?? missalsResult.value );
        }

        if ( 'fulfilled' === validationsResult.status ) {
            ValidationsInventory = validationsResult.value;
            ValidationsInventoryReady = true;
        } else {
            console.error( 'Could not load the validations inventory:', validationsResult.reason );
        }

        // The two datasets `setupPage()` itself dereferences on every path (`UnitTests.forEach`,
        // `Object.values( RomanMissals )`). Without them there is no scaffold to render and calling
        // it would throw; with them the page renders whatever it has.
        //
        // Calendar metadata is deliberately not a condition here, and dropping it from the gate is
        // not merely a consequence of dropping the fetch. `setupPage()` reaches it only on the
        // national/diocesan branch, which requires a calendar to have been *selected*, which
        // requires the controls `mountCalendarControls()` builds. When those fail to mount there is
        // no select, `currentCalendarCategory` stays at its `"ritecalendar"` default, and the
        // rite-level branch touches no calendar metadata at all — so gating the render on it would
        // withhold the very scaffold the two "degrades cleanly" specs require to still appear.
        const canRenderScaffold = null !== UnitTests && null !== RomanMissals;

        // JUDGEMENT CALL (#63): the inventory gates the *run*, not the *render*.
        //
        // `ValidationsInventory` is the list of source-data items a run checks. Without it,
        // `buildSourceDataChecks()` composes ids that match nothing advertised, warns about each in
        // turn, and returns only the single `LitCalMetadata` URL check — so a run started in that
        // state would check almost nothing and then report itself green. That is precisely the class
        // of untruth this interface exists to detect, manufactured by the interface itself, and it
        // is worse than no run at all. So the Start button stays refused: `AsyncDataReady` is set
        // only once the inventory is actually in.
        //
        // What a failure must *not* do is what it used to do — leave the page under a translucent
        // overlay with no explanation. So the scaffold still renders, the controls stay usable, the
        // loader comes down, and a toast says why nothing can be run.
        ReadyToRunTests.AsyncDataReady = canRenderScaffold && ValidationsInventoryReady;

        if ( canRenderScaffold ) {
            setupPage();
        }

        // Two distinct toasts because they are two distinct facts, and both can be true at once.
        if ( false === ValidationsInventoryReady ) {
            safeToastShow( '#validations-load-failed' );
        }
        if ( false === canRenderScaffold ) {
            safeToastShow( '#controls-load-failed' );
        }
        if ( false === ReadyToRunTests.AsyncDataReady ) {
            ReadyToRunTests.tryEnableBtn();
            // After `tryEnableBtn()`, which lowers the loader only when every flag is set — and one
            // of them never will be now.
            hidePageLoader();
        }
    } ).catch( ( error ) => {
        // Only an unexpected throw from the handler above can land here now: every fetch failure is
        // a settled rejection, handled inline. Still not swallowed, and still not left greyed out.
        console.error( 'Failed to set the page up from the fetched metadata:', error );
        safeToastShow( '#controls-load-failed' );
        hidePageLoader();
    } );
}

/**
 * Appends an accordion item for a unit test with its assertions.
 * @param {Object} obj - The unit test object with its assertions.
 * @returns {undefined}
 */
const appendAccordionItem = ( obj ) => {
    const nameSlug = slugify(obj.name);
    let unitTestStr = '';
    obj.assertions.forEach( assertion => {
        let dateStr = '';
        const rawDate =
            (assertion.hasOwnProperty('expectedValue') && assertion.expectedValue != null)
                ? assertion.expectedValue
                : (assertion.hasOwnProperty('expected_value') && assertion.expected_value != null)
                    ? assertion.expected_value
                    : null;
        if (rawDate !== null) {
            const date = new Date(rawDate);
            if (!Number.isNaN(date.getTime())) {
                dateStr = new Intl.DateTimeFormat(locale, IntlDTOptions).format(date);
            } else {
                console.warn('Unexpected date value in assertion', { assertion, rawDate });
            }
        }
        unitTestStr += `
            <div>
                <p class="text-center mb-0 fw-bold">${assertion.year}</p>
                <p class="text-center mb-0 bg-secondary text-white currentSelectedCalendar"></p>
                <div class="card text-white bg-info rounded-0 ${nameSlug} year-${assertion.year} ${TEST_RUN_STEP_CARD_CLASS.validates}" data-step-label="${assertion.year}">
                    <div class="card-body">
                        <p class="card-text d-flex justify-content-between"><span><i class="fas fa-circle-question fa-fw" aria-hidden="true"></i> test valid</span><span role="button" data-bs-toggle="tooltip" data-bs-title="${escapeHtmlAttr(assertion.assertion + ' ' + dateStr)}"><i class="fas fa-circle-info" aria-hidden="true"></i></span></p>
                    </div>
                </div>
            </div>
        `;
    } );

    document.querySelector('#specificUnitTestsAccordion').insertAdjacentHTML('beforeend', `
        <div class="accordion-item" id="${nameSlug}" data-section-label="${escapeHtmlAttr( sectionLabelFor( 'unitTests' ) )}" data-item-label="${escapeHtmlAttr( obj.name )}">
            <h2 class="row g-0 accordion-header" id="${nameSlug}Header">
                <button class="accordion-button collapsed" type="button" data-bs-toggle="collapse" data-bs-target="#specificUnitTest-${nameSlug}" aria-expanded="false" aria-controls="specificUnitTest-${nameSlug}">
                    <div class="col-12 col-md-4 mb-2 mb-md-0">${obj.name.length > 50 ? '<small>' : ''}<i class="fas fa-flask-vial fa-fw me-2" aria-hidden="true"></i>${obj.name}<span role="button" data-bs-toggle="tooltip" data-bs-title="${escapeHtmlAttr(obj.description)}"><i class="fas fa-circle-info ms-2" aria-hidden="true"></i></span>${obj.name.length > 50 ? '</small>' : ''}</div>
                    <div class="col-12 col-md-8">
                        <div class="test-status-row">
                            <div class="test-status-item text-white test-results bg-success rounded-start"><i class="fas fa-circle-check fa-fw" aria-hidden="true"></i><span class="status-label">Successful:</span> <span id="successful${nameSlug}TestsCount" class="successfulCount">0</span></div>
                            <div class="test-status-item text-white test-results bg-danger"><i class="fas fa-circle-xmark fa-fw" aria-hidden="true"></i><span class="status-label">Failed:</span> <span id="failed${nameSlug}TestsCount" class="failedCount">0</span></div>
                            <div class="test-status-item text-white test-results bg-dark rounded-end"><i class="fas fa-stopwatch fa-fw" aria-hidden="true"></i><span class="status-label">Time (<span id="total${nameSlug}TestsCount"></span>):</span> <span id="total${nameSlug}TestsTime">0</span></div>
                        </div>
                    </div>
                </button>
            </h2>
            <div id="specificUnitTest-${nameSlug}" class="accordion-collapse collapse" aria-labelledby="${nameSlug}Header" data-bs-parent="#specificUnitTestsAccordion">
                <div class="check-grid specificunittests m-2">${unitTestStr}</div>
            </div>
        </div>
    `);
    let specificUnitTestTotalCount = document.querySelectorAll(testRunCardSelector(`#specificUnitTest-${nameSlug}`)).length;
    updateText(`total${nameSlug}TestsCount`, specificUnitTestTotalCount);
}

/**
 * Function to determine if a unit test should be filtered out based on its `appliesTo` or `applies_to` property
 * @param {Object} unitTest - The unit test to check
 * @param {String} appliesToOrFilter - The property to check, either 'appliesTo' or 'applies_to', or 'filter'
 * @returns {Boolean} true if the unit test should be applied to the current national or diocesan calendar, false otherwise
 */
const handleAppliesToOrFilter = ( unitTest, appliesToOrFilter ) => {
    let shouldReturn = false;
    // TODO: the following two variables are needed to handle the switch to the /tests schema
    //      When the older schema is deprecated we can clean up and simplify this code
    let appliesToProp = unitTest.hasOwnProperty( 'appliesTo' ) ? 'appliesTo' : 'applies_to';
    let searchProp = appliesToOrFilter === 'appliesTo' ? appliesToProp : appliesToOrFilter;
    let scope = unitTest[ searchProp ];
    // Explicitly select the calendar-scope key present on this scope object, ignoring `rite`.
    // A scope with no calendar-scope key (e.g. a rite-only `{ rite: "roman" }`) falls through the
    // switch with no case matched, leaving shouldReturn at its default of false.
    let prop = CALENDAR_SCOPE_KEYS.find( key => scope.hasOwnProperty( key ) );
    switch ( prop ) {
        case 'national_calendar':
            if ( appliesToOrFilter === 'appliesTo' ) {
                shouldReturn = ( currentNationalCalendar !== scope.national_calendar );
            } else {
                shouldReturn = ( currentNationalCalendar === scope.national_calendar );
            }
            break;
        case 'national_calendars':
            if ( appliesToOrFilter === 'appliesTo' ) {
                shouldReturn = ( false === scope.national_calendars.includes( currentNationalCalendar ) );
            } else {
                shouldReturn = ( scope.national_calendars.includes( currentNationalCalendar ) );
            }
            break;
        case 'diocesan_calendar':
            if ( currentCalendarCategory === 'diocesancalendar' ) {
                if ( appliesToOrFilter === 'appliesTo' ) {
                    shouldReturn = ( currentSelectedCalendar !== scope.diocesan_calendar );
                } else {
                    shouldReturn = ( currentSelectedCalendar === scope.diocesan_calendar );
                }
            } else {
                shouldReturn = appliesToOrFilter === 'appliesTo' ? true : false;
            }
            break;
        case 'diocesan_calendars':
            if ( currentCalendarCategory === 'diocesancalendar' ) {
                if ( appliesToOrFilter === 'appliesTo' ) {
                    shouldReturn = ( false === scope.diocesan_calendars.includes( currentSelectedCalendar ) );
                } else {
                    shouldReturn = ( scope.diocesan_calendars.includes( currentSelectedCalendar ) );
                }
            } else {
                shouldReturn = appliesToOrFilter === 'appliesTo' ? true : false;
            }
            break;
    }
    return shouldReturn;
}

/**
 * Sets up the page by populating the calendar select list and setting up
 * the calendar data tests.
 *
 * Additionally, it stores the original value of the #startTestRunnerBtnLbl for later use
 * and makes sure that the page is ready to run tests.
 *
 * @return {void}
 */

/**
 * Builds source data checks for non-VA (non-Vatican) calendars.
 *
 * Two shapes, one per rite family, because the API generates the two kinds of calendar from
 * disjoint corpora (see the comments on each branch):
 *
 * - **Roman** — a national calendar, or a Roman diocese: the Roman universal corpus, the nation, its
 *   wider region and its missals, plus the diocese when there is one. A missing national calendar is
 *   fatal here.
 * - **Non-Roman** — an Ambrosian diocese: that rite's own corpus plus the diocese, and no national
 *   tier at all, missing or otherwise.
 *
 * @param {string} calendarId - The calendar ID (national or diocesan).
 * @param {string} calendarCategory - The category: 'nationalcalendar' or 'diocesancalendar'.
 * @returns {Array|null} Array of source data check objects, or null when the metadata this page
 *   holds contradicts the calendar it was asked about.
 */
const buildNonVASourceDataChecks = (calendarId, calendarCategory) => {
    let nation = calendarId;
    let dioceseId = null;
    // A national calendar is Roman by definition (`RegionalDataParams`: "The {rite} rite has no
    // national calendars"), so this only ever changes on the diocesan branch below.
    let calendarRite = 'roman';

    // For diocesan calendars, find the parent nation
    if (calendarCategory !== 'nationalcalendar') {
        // `apiBase`, the index `ApiClient.init()` loaded to build the controls — the same source
        // `resolveCalendarTargetFromControls()` asks the identical question of. Asking two copies
        // of one document which nation a diocese belongs to is how they came to be able to
        // disagree; there is one copy now, so they cannot.
        // `metadata.diocesan_calendars` rather than the `diocesanCalendars()` accessor: that one
        // takes a rite and *defaults to Roman*, and the rite is precisely what is being looked up
        // here — filtering by it first would drop every Ambrosian diocese before the search. The
        // raw index is the honest way to say "whatever rite this one is", and is exactly what the
        // page's own `/calendars` copy used to be read for.
        const diocesanData = apiBase
            ?.metadata
            ?.diocesan_calendars
            .find( diocesanCalendar => diocesanCalendar.calendar_id === calendarId );
        if (!diocesanData) {
            console.error('No diocesan calendar metadata found for', calendarId);
            return null;
        }
        nation = diocesanData.nation;
        dioceseId = calendarId;
        // The diocese's own rite, not `currentRite`: which corpus a calendar is built from is a
        // property of the calendar, not of the select's current state. The two agree today (the
        // calendar select is rite-partitioned), which is precisely why reading the intrinsic one
        // costs nothing and cannot be wrong later.
        calendarRite = diocesanData.rite ?? 'roman';
    }

    // A non-Roman diocese is checked against its own rite's corpus and nothing else.
    //
    // `CalendarHandler::calculateAmbrosianCalendar()` reads exactly three things: the Ambrosian
    // temporale, the Ambrosian sanctorale, and the diocese's own file. It never calls
    // `calculateUniversalCalendar()` or `applyNationalCalendar()`, `loadDiocesanCalendarData()`
    // deliberately leaves `NationalCalendar` null on this path, and `validateRiteCompatibility()`
    // throws if it is set at all ("The Ambrosian rite has no national calendars"). So the national
    // tier is absent by construction rather than merely missing, and so is the *Roman* universal
    // corpus: no `decrees:roman`, no `temporale:roman`, no `lectionary:roman:*`.
    //
    // This scaffold is therefore the rite-level Ambrosian one plus the diocese, which is what the
    // `ritecalendar` branch of `setupPage()` already builds for the rite on its own — the two agreed
    // on nothing before, and the Ambrosian diocesan scaffold checked 26 items of which 19 named
    // source data its calendar never reads.
    if ('roman' !== calendarRite) {
        return buildSourceDataChecks( {
            rite: calendarRite,
            // Equal to `rite` here, as for a rite-level calendar: the diocese belongs to the very
            // rite whose corpus is being checked. It still has to be passed, because the diocese id
            // must resolve to what the inventory advertises — `diocese:ambrosian:milano_it`; there
            // is no `diocese:roman:milano_it`.
            dioceseRite: calendarRite,
            nation: null,
            widerRegion: null,
            // Not an omission: this rite's missals are its temporale and sanctorale, which `rite`
            // already covers (the sanctorale editions are discovered from the inventory by
            // `buildSourceDataChecks()`). `missals` is specifically the *Roman* `sanctorale:roman:{id}` family,
            // which is why the rite-level branch of `setupPage()` passes `[]` here too.
            missals: [],
            dioceseId
        } );
    }

    // `NationalCalendar` from the library carries `wider_region` and `missals`, which is exactly and
    // only what this branch reads — so the second copy bought nothing here either.
    const nationalCalendarData = apiBase
        ?.nationalCalendars()
        .find( nationalCalendar => nationalCalendar.calendar_id === nation ) ?? null;

    // **A national tier is required under the Roman rite, and only there** — which is this branch,
    // and both of its cases, because a national calendar is itself Roman by definition:
    //
    // - A *national* calendar's id came out of the very list being searched, so failing to find it
    //   back means the metadata this page holds contradicts the select built from it.
    // - A *Roman diocese* implies a national calendar in the API, not merely by convention:
    //   `CalendarHandler::loadDiocesanCalendarData()` sets `NationalCalendar` to the diocese's
    //   nation unconditionally on the Roman path, and `CalendarParams::validateNationalCalendar()`
    //   rejects a nation absent from `national_calendars_keys`. A Roman diocese whose nation had no
    //   national calendar could not have its calendar generated at all, so the metadata is wrong
    //   rather than merely sparse, and saying so beats scaffolding a diocese the API cannot serve.
    //
    // components-js's own `CalendarSelect` enforces that same rule and throws outright — "a diocesan
    // calendar under the `roman` rite declares nation `X`, but no national calendar exists for that
    // nation … a metadata defect, not a recoverable runtime condition".
    //
    // That used to leave this branch reachable, because the library and this page fetched
    // `/calendars` separately and could therefore disagree; the spec that reached it doctored the
    // page's fetch and left the library's alone. There is one fetch now, so the disagreement is
    // gone and so is that spec. What remains is not ceremony: `nationalCalendarData` is read for
    // `wider_region` and `missals` immediately below, so without this the contradiction would
    // surface as a TypeError rather than a refusal. Kept as an assertion about a document this page
    // no longer owns, not as a second opinion on the library's validation.
    if (null === nationalCalendarData) {
        console.error('No national calendar metadata found for', nation, '- required for', calendarId, 'under the Roman rite');
        return null;
    }

    return buildSourceDataChecks( {
        rite: 'roman',
        dioceseRite: 'roman',
        nation,
        widerRegion: nationalCalendarData.wider_region,
        missals: nationalCalendarData.missals,
        dioceseId
    } );
};

/**
 * Renders the empty (bg-info) card scaffolding for all three Calendars phases.
 * Shared by live setup and stored-run replay so markup stays identical.
 * @param {{calendar: string, category: string, sourceDataChecks: Array<object>, years: Array<number>, unitTests: Array<object>}} cfg
 */
const buildScaffolding = ( cfg ) => {
    document.querySelectorAll('.sourcedata-tests').forEach(el => el.innerHTML = '');
    cfg.sourceDataChecks.forEach( item => {
        document.querySelectorAll('.sourcedata-tests').forEach(el => el.insertAdjacentHTML('beforeend', sourceDataCheckTemplate( item )));
    } );

    const calendarDataTests = document.querySelector('.calendardata-tests');
    if ( calendarDataTests ) {
        calendarDataTests.innerHTML = '';
        // Both bounds come from `cfg.years`, never from the live globals: a replayed run carries
        // its own range in `scaffold.years`, and writing today's bounds over it would caption a
        // stored Ambrosian run with the Roman range it never used (#52).
        if ( cfg.years.length > 0 ) {
            document.querySelectorAll('.yearMin').forEach(el => el.textContent = cfg.years[ 0 ]);
            document.querySelectorAll('.yearMax').forEach(el => el.textContent = cfg.years[ cfg.years.length - 1 ]);
            // The section's label for the failure bin, with the same years as its heading.
            const section = calendarDataTests.closest( '.accordion-item' );
            const format = section?.getAttribute( 'data-section-label-format' );
            if ( format ) {
                section.setAttribute( 'data-section-label', format
                    .replace( '%1$s', String( cfg.years[ 0 ] ) )
                    .replace( '%2$s', String( cfg.years[ cfg.years.length - 1 ] ) ) );
            }
        }
        for ( let i = cfg.years.length; i > 0; i-- ) {
            const idx = cfg.years.length - i;
            calendarDataTests.insertAdjacentHTML('beforeend', calDataTestTemplate( i, cfg.years ));
            const yearEl = calendarDataTests.querySelector(`.year-${cfg.years[ idx ]}`);
            yearEl.insertAdjacentHTML('afterend', testTemplate(cfg.calendar, cfg.years[idx]));
        }
    }

    const specificUnitTestsAccordion = document.querySelector('#specificUnitTestsAccordion');
    if (specificUnitTestsAccordion) {
        specificUnitTestsAccordion.innerHTML = '';
    }
    cfg.unitTests.forEach( unitTest => appendAccordionItem( unitTest ) );

    document.querySelectorAll('.currentSelectedCalendar').forEach(el => {
        el.textContent = truncate( cfg.calendar, 20 );
        el.setAttribute('title', cfg.calendar);
    });
};

const setupPage = () => {
    // store the original value of the #startTestRunnerBtnLbl for later use
    // but only if it hasn't been set yet (only the first time we do a page setup)
    if ( startTestRunnerBtnLbl === '' ) {
        const btnLbl = document.querySelector( '#startTestRunnerBtnLbl' );
        if (btnLbl) {
            startTestRunnerBtnLbl = btnLbl.textContent;
        }
    }

    if ( currentCalendarCategory === 'ritecalendar' ) {
        // A rite-level calendar has no national or diocesan layer: its source data is the universal
        // corpus of its own rite, plus — for the Roman rite — the editio typica missals, which the
        // General Roman Calendar uses and no national calendar supplies. Derived from /missals
        // rather than hardcoded, so a new editio typica needs no edit here.
        const missals = currentRite === 'roman'
            ? Object.values( RomanMissals )
                .filter( missalDef => missalDef.region === 'VA' )
                .map( missalDef => missalDef.missal_id )
            : [];
        currentSourceDataChecks = buildSourceDataChecks( {
            rite: currentRite,
            dioceseRite: currentRite,
            nation: null,
            widerRegion: null,
            missals,
            dioceseId: null
        } );
    } else {
        const checks = buildNonVASourceDataChecks(currentSelectedCalendar, currentCalendarCategory);
        if (checks === null) {
            return;
        }
        currentSourceDataChecks = checks;
    }

    renderedUnitTests = [];
    SpecificUnitTestCategories = [];
    UnitTests.forEach( unitTest => {
        if ( false === testAppliesToRite( unitTest, currentRite ) ) {
            return;
        }
        if ( unitTest.hasOwnProperty( 'appliesTo' ) ) {
            if ( true === handleAppliesToOrFilter( unitTest, 'appliesTo' ) ) {
                return;
            }
        }
        else if ( unitTest.hasOwnProperty( 'applies_to' ) ) {
            if ( true === handleAppliesToOrFilter( unitTest, 'appliesTo' ) ) {
                return;
            }
        }
        if ( unitTest.hasOwnProperty( 'filter' ) ) {
            if ( true === handleAppliesToOrFilter( unitTest, 'filter' ) ) {
                return;
            }
        }
        renderedUnitTests.push( unitTest );
        SpecificUnitTestCategories.push( { "test": unitTest.name } );
        SpecificUnitTestYears[ unitTest.name ] = unitTest.assertions.reduce( ( prev, cur ) => { prev.push( cur.year ); return prev; }, [] );
    } );

    // Below the early `return` above, deliberately. `setupPage()` is the one funnel every scaffold
    // rebuild passes through — initial load, rite change, calendar change, response-type change and
    // `resyncLiveStateFromDom()` alike — but only the paths that reach *here* actually rebuild it,
    // and narrowing the year range or zeroing the counters on a path that then bails would leave
    // the page describing one rite with a scaffold still showing another's.
    //
    // Not the rite select's own `change` listener either: `linkToRiteSelect()` registers first and
    // dispatches `change` on the calendar select, so `handleCalendarSelectChange()` has already run
    // by the time that listener fires.
    Years = yearsForRite( currentRite, twentyFiveYearsFromNow, riteProperties );

    // A scaffold rebuild invalidates every result the counters describe, so zero them here rather
    // than only in the start-run handler: otherwise the badges keep the previous run's totals
    // beside a set of freshly pending cards, and can even claim more successes than the new
    // scaffold has checks (#53). This replaces an ad-hoc partial reset that used to sit at the end
    // of this function and cover the per-phase counters but neither the grand totals nor the timers.
    resetTestUI();

    buildScaffolding({
        calendar: currentSelectedCalendar,
        category: currentCalendarCategory,
        sourceDataChecks: currentSourceDataChecks,
        years: Years,
        unitTests: renderedUnitTests,
    });
    // Counted through `checkCardSelector()` / `testRunCardSelector()` rather than by naming the card
    // classes here: they enumerate the very tables `stepCardsHtml()` renders from, so the badge can
    // only ever describe cards the scaffold can actually produce (#62).
    let totalTestsCount = document.querySelectorAll(`${checkCardSelector()},${testRunCardSelector()}`).length;
    updateText('total-tests-count', totalTestsCount);
    renderProgress();
    let totalSourceDataTestsCount = document.querySelectorAll(checkCardSelector('.sourcedata-tests')).length;
    let totalCalendarDataTestsCount = document.querySelectorAll(checkCardSelector('.calendardata-tests')).length;
    let totalUnitTestsCount = document.querySelectorAll(testRunCardSelector('.specificunittests')).length;
    updateText('totalSourceDataTestsCount', totalSourceDataTestsCount);
    updateText('totalCalendarDataTestsCount', totalCalendarDataTestsCount);
    updateText('totalUnitTestsCount', totalUnitTestsCount);
    // The per-phase counters and the `.successfulCount` / `.failedCount` spans used to be zeroed
    // here, a few lines below where `resetTestUI()` now does it — a second, partial reset that
    // covered neither the grand totals nor the timers, which is how those two came to be stale on
    // this page at all (#53). One reset function, called once, above.
    const testCells = document.querySelector('.calendardata-tests');
    testCells.querySelectorAll('.bg-success,.bg-danger').forEach(el => {
        el.classList.remove('bg-success', 'bg-danger');
        el.classList.add('bg-info');
    });
    testCells.querySelectorAll('.fa-circle-check,.fa-circle-xmark').forEach(el => {
        el.classList.remove('fa-circle-check', 'fa-circle-xmark');
        el.classList.add('fa-circle-question');
    });
    initInfoTooltips();
    ReadyToRunTests.PageReady = true;
    ReadyToRunTests.tryEnableBtn();
    hidePageLoader();
}

/**
 * Resolves the calendar/category/national-calendar/identity state from the current state of the
 * mounted controls, via `toCalendarIdentity()` and (for a diocesan calendar) the loaded `apiBase`
 * metadata.
 *
 * Shared by `handleCalendarSelectChange()` and `resyncLiveStateFromDom()`, which both need to
 * derive the same state from the same two library controls — the former on a live user change, the
 * latter when restoring live state after viewing a stored past run.
 *
 * This is the *only* reader of the calendar select's `data-calendartype` dataset: `category` and
 * `calendar` (the v1 `nationalcalendar`/`diocesancalendar`/`ritecalendar` vocabulary, which
 * `currentCalendarCategory` still needs for its non-wire consumers — `buildCalendarsPayload()`,
 * `buildNonVASourceDataChecks()`, the replay path) are derived from `identity.kind` here rather than
 * read from the dataset a second time, so the two vocabularies cannot drift apart.
 *
 * `riteSelect` / `calendarSelect` are null when `mountCalendarControls()` failed (a CDN or
 * metadata failure — see its catch block and the `#controls-load-failed` toast). Both callers of
 * this function are reachable in that case: `resyncLiveStateFromDom()` via the `pastRunsSelect`
 * listener, which is registered unconditionally, regardless of whether the mount succeeded.
 * Falling back to whatever module state already holds keeps the rest of the page degrading
 * gracefully instead of throwing on `null._domElement`.
 *
 * @returns {{rite: string, calendar: string, category: string, nationalCalendar: ?string, identity: {kind: string, id?: string, rite: string}}}
 */
const resolveCalendarTargetFromControls = () => {
    if ( !riteSelect || !calendarSelect ) {
        return {
            rite: currentRite,
            calendar: currentSelectedCalendar,
            category: currentCalendarCategory,
            nationalCalendar: currentNationalCalendar,
            identity: currentCalendarIdentity,
        };
    }
    const rite = riteSelect._domElement.value;
    const selectEl = calendarSelect._domElement;
    const selectedOption = selectEl.options[ selectEl.selectedIndex ] ?? null;

    const identity = toCalendarIdentity(
        selectEl.value,
        selectedOption?.dataset?.calendartype ?? '',
        rite
    );
    const category = identity.kind === 'rite' ? 'ritecalendar'
        : identity.kind === 'national' ? 'nationalcalendar'
        : 'diocesancalendar';
    const calendar = identity.kind === 'rite' ? identity.rite : identity.id;

    let nationalCalendar;
    if ( category === 'diocesancalendar' ) {
        // The library's diocese options carry no parent-nation attribute, so resolve it from the
        // same loaded metadata the select was built from.
        const diocesanData = apiBase
            .diocesanCalendars( rite )
            .find( entry => entry.calendar_id === calendar );
        nationalCalendar = diocesanData ? diocesanData.nation : null;
    } else if ( category === 'ritecalendar' ) {
        // A rite-level calendar has no national calendar. null (rather than the calendar id) keeps
        // `scope.national_calendars.includes( currentNationalCalendar )` false, so national-scoped
        // tests are correctly excluded from it.
        nationalCalendar = null;
    } else {
        nationalCalendar = calendar;
    }

    return { rite, calendar, category, nationalCalendar, identity };
};

/**
 * True while a run owns the page, from the moment it starts until it completes or is stopped.
 *
 * Module state rather than a parameter because it is only one of three inputs to
 * {@link applyControlAvailability}, and the caller that flips it knows nothing about the other two.
 */
let runInFlight = false;

/**
 * True while the dashboard is painted from a stored run rather than from a live one.
 *
 * Deliberately not derived from `#pastRunsSelect.value`, which is the obvious source and the wrong
 * one: `pastRuns.load()` clears the select on every refill, so a login or logout while a replay is
 * on screen drops that value to `''` without changing a single card. Reading it would then report
 * "live" and hand back controls that repaint a dashboard still showing somebody else's run.
 */
let replayOnScreen = false;

/**
 * True while {@link replayCalendarsRun} is writing the controls to match a stored run.
 *
 * Assigning a select's `value` fires nothing, but the rite select's `change` is dispatched
 * deliberately, so the library rebuilds the calendar options for that rite — a Roman run's `IT`
 * cannot be selected while the calendar select holds the Ambrosian option set. `CalendarSelect`'s
 * `#applyLinkedRite()` then dispatches its own `change` on the calendar select in turn. Both would
 * reach `handleCalendarSelectChange()`, which calls `setupPage()` and would rebuild the live
 * scaffold over the stored one the replay is about to paint. This flag is what those handlers read
 * to stand down.
 */
let suppressControlChangeHandlers = false;

/**
 * Sets whether the rite, calendar, response-format and Past Runs controls accept input.
 *
 * Replaces the earlier `setScaffoldControlsDisabledForRun( disabled )`, which took the answer as a
 * parameter. Three independent conditions decide it now, so it is derived here from all three at
 * once rather than written by whichever caller fired last:
 *
 * ```text
 * scaffold controls enabled  <=>  canRunTests() && not replaying && no run in flight
 * ```
 *
 * **A run in flight.** The rite, calendar and response-format selects funnel into `setupPage()`,
 * which rebuilds the scaffold, renarrows `Years` and zeroes the counters. Mid-run that produces a
 * stored run contradicting itself: `buildCalendarsPayload()` takes `counts` from the module counters
 * but its results from `resultCollector`, which no reset clears, so the run would be persisted
 * claiming fewer successes than it carries — and `scaffold.years` would record the *new* rite's
 * range beside result descriptors addressed at the old one's years, which replay then silently drops.
 *
 * **A replay on screen.** The controls describe what the dashboard is showing, and
 * `replayCalendarsRun()` now sets them to the stored run's rite, calendar and response format.
 * Leaving them live would offer the user edits to a description of something they cannot change,
 * and the first such edit would rebuild the live scaffold underneath the replayed cards. Selecting
 * "— Live —" hands them back.
 *
 * **No permission to run.** The three selects are inputs to a run, so they aim nothing for someone
 * who cannot start one. That is the same question `tryEnableBtn()` asks of the start button, and it
 * is asked *here* for the same reason it is asked there rather than inside `ReadyToRunTests.check()`:
 * `hidePageLoader()` is gated on `check()`, so folding permission into readiness would strand every
 * anonymous visitor under the translucent page loader — the #63 failure mode. Readiness is a
 * question about the page; permission is a question about the user.
 *
 * **Past Runs answers to the first condition only.** Reading stored runs is public, so it stays
 * available to an anonymous visitor and while a replay is on screen — replaying is how someone who
 * cannot run tests sees another calendar's scaffold at all. It is disabled during a run, where
 * picking a stored run would repaint the dashboard while the run keeps painting frames onto the
 * cards underneath it, interleaving the two on one scaffold.
 *
 * @returns {void}
 */
const applyControlAvailability = () => {
    const pastRunsEl = document.querySelector('#pastRunsSelect');
    const permitted = canRunTests();
    const disabled = runInFlight || replayOnScreen || !permitted;
    // Reuses the start button's own explanation rather than adding a second translated string for
    // the same policy — the reasoning `tryEnableBtn()` already applies to `#startTestRunnerBtn`:
    // a disabled control with no explanation reads as a bug rather than as a policy. Only the
    // permission case earns one; "a run is in flight" and "you are looking at a stored run" are
    // both evident from the rest of the page.
    const noPermissionTitle = document.querySelector('#startTestRunnerBtn')?.dataset?.noPermissionTitle ?? '';
    [
        riteSelect?._domElement,
        calendarSelect?._domElement,
        document.querySelector('#APIResponseSelect'),
    ].forEach( ( el ) => {
        if ( el ) {
            el.disabled = disabled;
            el.title = permitted ? '' : noPermissionTitle;
        }
    } );
    if ( pastRunsEl ) {
        pastRunsEl.disabled = runInFlight;
    }
};

/**
 * Reacts to a calendar or rite change.
 *
 * Attached after `mountCalendarControls()` rather than at module scope: the element does not
 * exist until the library renders it. Registered once, on the element the library created.
 *
 * `currentRite` is read from the rite select, not from the option — the library's options carry
 * no `data-rite`, because the rite is the select's own state now rather than each option's.
 */
const handleCalendarSelectChange = () => {
    // A replay writes these controls to describe the run it is painting; it is not a user asking
    // for a different scaffold. See {@link suppressControlChangeHandlers}.
    if ( suppressControlChangeHandlers ) {
        return;
    }
    const pageLoader = document.querySelector('.page-loader');
    if (pageLoader) {
        pageLoader.style.display = 'block';
        pageLoader.style.opacity = '1';
    }
    ReadyToRunTests.PageReady = false;

    const oldSelectedCalendar = currentSelectedCalendar;
    const target = resolveCalendarTargetFromControls();
    currentRite = target.rite;
    currentSelectedCalendar = target.calendar;
    currentCalendarCategory = target.category;
    currentNationalCalendar = target.nationalCalendar;
    currentCalendarIdentity = target.identity;

    console.log( 'currentCalendarCategory = ' + currentCalendarCategory + ', currentRite = ' + currentRite );
    document.querySelectorAll(`.calendar-${slugify(oldSelectedCalendar)}`).forEach(el => {
        el.classList.remove(`calendar-${slugify(oldSelectedCalendar)}`);
        el.classList.add(`calendar-${slugify(currentSelectedCalendar)}`);
    });
    setupPage();
    ReadyToRunTests.tryEnableBtn();
};

document.querySelector('#APIResponseSelect').addEventListener('change', ( ev ) => {
    // A replay writes these controls to describe the run it is painting; it is not a user asking
    // for a different scaffold. See {@link suppressControlChangeHandlers}.
    if ( suppressControlChangeHandlers ) {
        return;
    }
    const pageLoader = document.querySelector('.page-loader');
    if (pageLoader) {
        pageLoader.style.display = 'block';
        pageLoader.style.opacity = '1';
    }
    ReadyToRunTests.PageReady = false;
    currentResponseType = ev.currentTarget.value;
    console.log( `currentResponseType: ${currentResponseType}` );
    // The response format is named on the `parses` card, so this addresses that step's card class
    // rather than spelling one out — the literal it replaced went stale the moment #60 renamed them.
    document.querySelectorAll(`.calendar-${slugify(currentSelectedCalendar)}.${STEP_CARD_CLASS.parses} .response-type`).forEach(el => {
        el.textContent = currentResponseType;
    });
    setupPage();
    ReadyToRunTests.tryEnableBtn();
});

document.querySelector('#startTestRunnerBtn').addEventListener('click', () => {
    if ( ! wsClient.socket() ) {
        console.warn('cannot run tests: websocket connection not initialized');
        return;
    }
    if ( currentState === TestState.ReadyState || currentState === TestState.JobsFinished || currentState === TestState.Stopped ) {
        resultCollector.reset();
        // Releases the previous run's registry entries, selectors and outstanding set — see
        // `endRun()` in wsRunner.js for why a run must not simply be allowed to leak its state into
        // the next one.
        phaseRunner.endRun();
        resetTestUI();
        const readyState = wsClient.socket().readyState;
        currentState = ( readyState !== WebSocket.CLOSED && readyState !== WebSocket.CLOSING ) ? TestState.ReadyState : TestState.JobsFinished;
        if ( readyState !== WebSocket.OPEN ) {
            console.warn( 'cannot run tests: websocket connection is not ready' );
            console.warn( 'WebSocket readyState:', readyState );
        } else {
            currentRunToken = crypto.randomUUID();
            runInFlight = true;
            applyControlAvailability();
            performance.mark( 'litcalTestRunnerStart' );
            const startBtnEl = document.querySelector('#startTestRunnerBtn');
            if (startBtnEl) {
                startBtnEl.disabled = false;
                startBtnEl.classList.remove('btn-secondary', 'btn-warning');
                startBtnEl.classList.add('btn-primary');
            }
            const rotateIcon = document.querySelector('#startTestRunnerBtn .fa-rotate, #startTestRunnerBtn .fa-stop');
            if (rotateIcon) {
                rotateIcon.classList.remove('fa-stop');
                rotateIcon.classList.add('fa-rotate', 'fa-spin');
            }
            setTestRunnerBtnLblTxt( 'Tests Running...' );
            console.log( `currentState = ${currentState}` );
            runTests();
        }
    } else {
        // Stop the running test run
        console.log( 'Stopping test run...' );
        // Tell the server the run is abandoned, so it stops draining a backlog nobody is watching.
        // Must precede clearing currentRunToken: the cancel has to name the run it is stopping.
        sendCancelRun( wsClient.socket(), currentRunToken );
        phaseRunner.clearWatchdog();
        // Releases the stopped run's outstanding set, so a `giveUpOnOutstandingRequests()` call
        // reaching this page after a Stop (its exported seam, or the watchdog's callback in a race)
        // finds nothing outstanding to give up on — the same no-op it was before this state moved
        // into the runner.
        phaseRunner.endRun();
        currentState = TestState.Stopped;
        currentRunToken = null;
        runInFlight = false;
        announceNow();
        applyControlAvailability();
        const spinIcon = document.querySelector('#startTestRunnerBtn .fa-spin');
        if (spinIcon) {
            spinIcon.classList.remove('fa-spin');
        }
        setTestRunnerBtnLblTxt( 'Tests Stopped' );
        const startBtn = document.querySelector('#startTestRunnerBtn');
        if (startBtn) {
            startBtn.classList.remove('btn-primary');
            startBtn.classList.add('btn-warning');
        }
    }
});

const pastRunsSelect = document.querySelector('#pastRunsSelect');

/**
 * The Past Runs dropdown. The clearing, the refill and the invalidation of a load that a
 * clear has overtaken all live in testResults.js, beside the endpoint they speak to; only the
 * run type and the option label are this page's own.
 */
const pastRuns = createPastRunsList( {
    select: pastRunsSelect,
    runType: 'calendars',
    label: ( summary ) => {
        const dt = new Intl.DateTimeFormat( locale, IntlDTOptions ).format( new Date( summary.timestamp ) );
        // A rite-level run's `calendar` *is* its rite, so naming both would read "roman · roman".
        // Anything else is a nation or a diocese, whose id says nothing about the rite it was built
        // from — `milano_it` is Ambrosian and `IT` is Roman, and only this tells them apart.
        const scope = summary.rite && summary.rite !== summary.calendar
            ? `${summary.rite}/${summary.calendar}`
            : summary.calendar;
        return `${dt} · ${scope} · ✓${summary.counts?.successful ?? 0} ✗${summary.counts?.failed ?? 0}`;
    },
} );

/**
 * Replay a stored Calendars run onto the dashboard (no WebSocket/API traffic).
 * @param {string} file
 */
/**
 * Points the rite, calendar and response-format controls at the run being replayed.
 *
 * The controls describe what the dashboard is showing. Leaving them on the user's own selection
 * while a stored run is painted over the page makes the page assert something untrue — a rite select
 * reading "Ambrosian Rite" above a Roman run's cards — which is the class of untruth this interface
 * exists to detect, not to commit. They are disabled for the duration by
 * {@link applyControlAvailability}, so setting them labels the replay rather than inviting an edit.
 *
 * **The rite change is dispatched; nothing else is.** A select can only display a value it holds an
 * option for, and the calendar select's options are built for one rite at a time — so a Roman run's
 * `IT` is unselectable until the library has rebuilt them. `CalendarSelect#applyLinkedRite()` does
 * that rebuild off the rite select's own `change`, synchronously and from already-loaded metadata,
 * then clears the calendar value and dispatches its own `change`. Both events reach this page's
 * handlers, which is what {@link suppressControlChangeHandlers} is for: `setupPage()` must not
 * rebuild the live scaffold over the stored one the caller is about to paint.
 *
 * A run naming a calendar that has since left `/calendars` leaves the select on its empty
 * (rite-level) option, which is a visible disagreement rather than a silent one, and is warned about.
 * The replay itself still paints — its cards come from the stored scaffold, not from the select.
 *
 * @param {object} run The stored run envelope, as returned by `fetchRunDetail()`.
 * @returns {void}
 */
const syncControlsToStoredRun = ( run ) => {
    if ( run.responseType ) {
        selectExistingValue(
            document.querySelector('#APIResponseSelect'),
            run.responseType,
            'response format'
        );
    }
    if ( !riteSelect || !calendarSelect ) {
        return;
    }
    suppressControlChangeHandlers = true;
    try {
        const riteEl = riteSelect._domElement;
        // Runs stored before the rite dimension existed have no `rite`; they were all Roman.
        const rite = run.rite ?? 'roman';
        // Dispatched only when the value actually took: a refused rite leaves the select on its
        // previous one, and telling the library to rebuild the calendar options for a rite that is
        // not selected would narrow them to a rite the page is not on.
        if ( riteEl.value !== rite && selectExistingValue( riteEl, rite, 'rite' ) ) {
            riteEl.dispatchEvent( new Event( 'change' ) );
        }
        const calendarEl = calendarSelect._domElement;
        const wanted = 'ritecalendar' === run.calendarCategory ? '' : run.calendar;
        calendarEl.value = wanted;
        if ( calendarEl.value !== wanted ) {
            console.warn(
                // `riteEl.value`, not `rite`: if the rite itself was refused above, the select is
                // still on its previous one, and naming the rite we wanted would misreport which
                // option set was actually searched.
                `Stored run names calendar "${wanted}" under rite "${riteEl.value}", which the calendar select has no option for; leaving it on the rite-level calendar. The replayed cards are unaffected.`
            );
        }
    } finally {
        suppressControlChangeHandlers = false;
    }
};

const replayCalendarsRun = async ( file ) => {
    const run = await fetchRunDetail( file );
    // Before anything is rebuilt: the scaffold below is not built through setupPage(), so nothing
    // else clears a live run's feed, and a replay that throws part-way must not keep its bin.
    resetRunSummary();
    // Before the module state below, and before any painting: the rite dispatch rebuilds the
    // calendar select's options, and doing that after the scaffold was painted would be a second
    // chance for a handler to rebuild it.
    syncControlsToStoredRun( run );
    currentSelectedCalendar = run.calendar;
    currentCalendarCategory = run.calendarCategory;
    // Runs stored before the rite dimension existed have no `rite`; they were all Roman.
    currentRite = run.rite ?? 'roman';
    // Kept in sync with `currentCalendarCategory` here too: `resolveCalendarTargetFromControls()`
    // falls back to this module state when `mountCalendarControls()` failed, and a stale identity
    // beside a fresh `currentSelectedCalendar` would send a later run's messages for one calendar
    // while its cards are addressed to another's — a wrong green.
    currentCalendarIdentity = run.calendarCategory === 'ritecalendar'
        ? { kind: 'rite', rite: currentRite }
        : { kind: run.calendarCategory === 'nationalcalendar' ? 'national' : 'diocesan', id: run.calendar, rite: currentRite };
    currentResponseType = run.responseType;
    currentSourceDataChecks = run.scaffold.sourceDataChecks;
    buildScaffolding({
        calendar: run.calendar,
        category: run.calendarCategory,
        sourceDataChecks: run.scaffold.sourceDataChecks,
        years: run.scaffold.years,
        unitTests: run.scaffold.unitTests,
    });
    [ ...run.sourceDataResults, ...run.calendarDataResults, ...run.unitTestResults ].forEach( ( d ) => {
        applyResultToDom({ type: d.status, classes: d.selector, text: d.message });
    } );
    updateText('successfulCount', run.counts.successful);
    updateText('failedCount', run.counts.failed);
    // Per-phase Successful/Failed badges, derived from the stored descriptors
    const sourceDataCounts = countByStatus( run.sourceDataResults );
    const calendarDataCounts = countByStatus( run.calendarDataResults );
    const unitTestCounts = countByStatus( run.unitTestResults );
    updateText('successfulSourceDataTestsCount', sourceDataCounts.successful);
    updateText('failedSourceDataTestsCount', sourceDataCounts.failed);
    updateText('successfulCalendarDataTestsCount', calendarDataCounts.successful);
    updateText('failedCalendarDataTestsCount', calendarDataCounts.failed);
    updateText('successfulUnitTestsCount', unitTestCounts.successful);
    updateText('failedUnitTestsCount', unitTestCounts.failed);
    // Per-unit-test badges in the accordion headers, grouped by test name
    const perTestCounts = new Map();
    run.unitTestResults.forEach( ( d ) => {
        if ( !d.test ) {
            return;
        }
        const testSlug = slugify( d.test );
        const entry = perTestCounts.get( testSlug ) ?? { successful: 0, failed: 0 };
        entry[ d.status === 'success' ? 'successful' : 'failed' ]++;
        perTestCounts.set( testSlug, entry );
    } );
    perTestCounts.forEach( ( entry, testSlug ) => {
        updateText(`successful${testSlug}TestsCount`, entry.successful);
        updateText(`failed${testSlug}TestsCount`, entry.failed);
    } );
    // Totals: same DOM-derived counts setupPage computes for a live run
    updateText('total-tests-count', document.querySelectorAll(`${checkCardSelector()},${testRunCardSelector()}`).length);
    updateText('totalSourceDataTestsCount', document.querySelectorAll(checkCardSelector('.sourcedata-tests')).length);
    updateText('totalCalendarDataTestsCount', document.querySelectorAll(checkCardSelector('.calendardata-tests')).length);
    updateText('totalUnitTestsCount', document.querySelectorAll(testRunCardSelector('.specificunittests')).length);
    updateText('total-time', MsToTimeString( run.duration ));
    updateText('totalSourceDataTestsTime', MsToTimeString( run.timings.sourceData ));
    updateText('totalCalendarDataTestsTime', MsToTimeString( run.timings.calendarData ));
    updateText('totalUnitTestsTime', MsToTimeString( run.timings.unitTests ));
    fillBinFromStoredRun( run );
    // The module totals mirror #successfulCount / #failedCount, as they do in a live run, so the
    // announcement names the stored failed count. Live view zeroes them again (resetTestUI).
    successfulTests = run.counts.successful;
    failedTests = run.counts.failed;
    renderProgress( { complete: true } );
    announceNow();
    initInfoTooltips();
};

/**
 * Fill the bin from a stored run: one entry per stored failure descriptor, then one for whatever
 * `counts.failed` counted beyond them (cardless and watchdog failures were never stored), so the
 * bin's count is the Failed badge's. The feed stays empty; nothing is running.
 * @param {object} run The stored run envelope, as returned by `fetchRunDetail()`.
 * @returns {void}
 */
const fillBinFromStoredRun = ( run ) => {
    if ( !failureBin ) {
        return;
    }
    failureBin.reset();
    const phases = [
        [ 'sourceData', run.sourceDataResults ],
        [ 'calendarData', run.calendarDataResults ],
        [ 'unitTests', run.unitTestResults ]
    ];
    let recorded = 0;
    phases.forEach( ( [ phase, descriptors ] ) => {
        ( descriptors ?? [] ).filter( ( d ) => d.status !== 'success' ).forEach( ( d ) => {
            recorded += 1;
            const card = storedCard( phase, d.selector );
            const labels = card
                ? describeCard( card )
                : { section: sectionLabelFor( phase ), item: binStrings.unknown, step: binStrings.unknown };
            failureBin.add( { phase, ...labels, message: d.message ?? '', card } );
        } );
    } );
    failureBin.addUnrecorded( ( Number( run.counts?.failed ) || 0 ) - recorded );
};

/**
 * The card a stored descriptor's selector names, in its phase's panel, or null.
 * Slugified as `applyResultToDom()` does when it paints the same descriptor.
 * @param {string} phase
 * @param {?string} selector
 * @returns {?Element}
 */
const storedCard = ( phase, selector ) => {
    if ( typeof selector !== 'string' || '' === selector.trim() ) {
        return null;
    }
    const scope = document.querySelector( SECTION_PANEL[ phase ] ) ?? document;
    try {
        return scope.querySelector( slugifySelector( selector.trim() ) );
    } catch {
        return null;
    }
};

/**
 * Re-derives all module state variables from the current DOM controls and calls setupPage()
 * to rebuild the scaffold, currentSourceDataChecks, and SpecificUnitTestCategories from live
 * page state.  Called when the user returns to "— Live —" after viewing a stored run, because
 * replayCalendarsRun() overwrites currentSelectedCalendar, currentCalendarCategory,
 * currentResponseType, and currentSourceDataChecks with the stored run's values.
 *
 * Derives the calendar/category/rite/national-calendar state the same way
 * `handleCalendarSelectChange()` does — via `resolveCalendarTargetFromControls()` — rather than
 * reading `data-rite` / `data-nationalcalendar` attributes: the library's `CalendarSelect` emits
 * neither, since the rite lives on the rite select's own value now, and a diocese's parent nation
 * is resolved from the loaded `apiBase` metadata instead.
 *
 * **The controls it reads are the replayed run's**, since `syncControlsToStoredRun()` pointed them
 * there. So leaving a replay lands on that run's calendar rather than on whatever was selected
 * before it — the deliberate consequence of having the controls describe what is on screen, and the
 * reason no pre-replay selection is stashed anywhere. The dashboard the user returns to therefore
 * matches the controls they can see, which is the property worth keeping; which calendar that is
 * follows from it.
 */
const resyncLiveStateFromDom = () => {
    const target = resolveCalendarTargetFromControls();
    currentRite = target.rite;
    currentSelectedCalendar = target.calendar;
    currentCalendarCategory = target.category;
    currentNationalCalendar = target.nationalCalendar;
    currentCalendarIdentity = target.identity;

    const responseSelect = document.querySelector('#APIResponseSelect');
    currentResponseType = responseSelect ? responseSelect.value : currentResponseType;
    setupPage();
};

/**
 * Returns the dashboard to live state after a replay, and settles every control for it.
 *
 * Two callers, and the second is why this is a function rather than three lines in the handler:
 * selecting "— Live —", and an `auth:login` / `auth:logout` that refills the Past Runs dropdown.
 * That refill clears the select's value, so leaving a replay on screen underneath it would show
 * "— Live —" above a stored run's cards.
 *
 * @returns {void}
 */
const returnToLiveView = () => {
    replayOnScreen = false;
    resetTestUI();
    resyncLiveStateFromDom();
    ReadyToRunTests.tryEnableBtn();
};

if ( pastRunsSelect ) {
    pastRunsSelect.addEventListener('change', ( e ) => {
        // Neither branch writes `#startTestRunnerBtn.disabled` or any select's `disabled` itself.
        // Both now go through `tryEnableBtn()`, which settles the button from readiness, permission
        // and whether a replay is on screen, and ends by settling the scaffold controls from the
        // last two of those. Writing them here is what let this handler and the permission gate
        // disagree — `disabled = false` on leaving a replay used to hand an anonymous visitor a
        // live Run Tests button — and there is no longer a second place for that to go wrong.
        if ( e.target.value === '' ) {
            returnToLiveView();
            return;
        }
        // Set and applied before the await, so the controls are already inert while the run is
        // being fetched. It stays set if the fetch or the paint then fails: the dropdown still
        // names that run, and the dashboard is not live either way. Selecting "— Live —" clears it.
        replayOnScreen = true;
        ReadyToRunTests.tryEnableBtn();
        replayCalendarsRun( e.target.value ).catch( ( err ) => {
            console.error( 'Replay failed', err );
            safeToastShow('#results-load-failed');
        });
    });
    pastRuns.load();

    // The login modal dispatches these on `document` after it has updated the navbar and the
    // `data-requires-auth` regions.
    //
    // Both events reload rather than one loading and the other clearing: listing stored runs is
    // public, so a logged-out dropdown holds exactly what a fresh anonymous page load would show.
    // `auth:logout` used to clear it, back when results.php answered 401 to an anonymous listing
    // and leaving the names on screen would have been a leak.
    //
    // Each also re-evaluates the Run Tests button, because the login modal authenticates without
    // reloading the page — so `LitCalConfig.canRunTests`, rendered by the server before the login,
    // is stale from here on and `canRunTests()` has to re-ask `Auth`'s freshly populated roles.
    //
    // `pastRuns.load()` clears the select as it refills, so a replay that was on screen is no longer
    // named by any control. Returning to live rather than leaving it painted keeps the dropdown and
    // the dashboard telling the same story; when nothing was being replayed this costs nothing and
    // a completed live run's results stay on screen, which is why it is conditional.
    const onAuthChange = () => {
        pastRuns.load();
        if ( replayOnScreen ) {
            returnToLiveView();
            return;
        }
        ReadyToRunTests.tryEnableBtn();
    };
    document.addEventListener( 'auth:login', onAuthChange );
    document.addEventListener( 'auth:logout', onAuthChange );
}

// Store wide tooltips (error tooltips with copy functionality) so we can hide them later
const tooltipMap = new Map();

// Show wide tooltip on click, hide on click outside, or copy to clipboard
// Only applies to .error-tooltip elements, not info icons
document.body.addEventListener( 'click', function ( event ) {
    if ( event.target.closest( '.btn-copy' ) !== null ) {
        const tooltipElement = event.target.closest( '.tooltip' );
        const content = tooltipElement.querySelector( '.tooltip-content' ).innerHTML;
        const clipboardItem = new ClipboardItem({
            'text/html': new Blob([content], { type: 'text/html' }),
            'text/plain': new Blob([content], { type: 'text/plain' })
        });

        // Copy content to the clipboard
        navigator.clipboard.write( [clipboardItem] ).then( () => {
            console.info( 'Copied to clipboard!' );
        } ).catch( err => {
            console.error( 'Could not copy tooltip content: ', err );
        } );

        return;
    }

    const target = event.target.closest( '.error-tooltip[data-bs-toggle="tooltip"]' );
    const tooltipEl = event.target.closest( '.wide-tooltip' );

    // When a click occurs anywhere except on the trigger element or the tooltip itself, hide the tooltip
    if ( !target && !tooltipEl ) {
        tooltipMap.forEach( t => t.hide() );
        tooltipMap.clear();
        return;
    }

    // If clicking on tooltip itself (not trigger), just keep it open
    if ( !target && tooltipEl ) {
        event.stopPropagation();
        return;
    }

    event.stopPropagation(); // Prevent document click from immediately hiding it

    // If tooltip already exists, show it
    let tooltip = tooltipMap.get( target );
    if ( !tooltip ) {
        // Create tooltip content with a "Copy to Clipboard" button

        tooltip = new bootstrap.Tooltip( target, {
            trigger: 'manual',
            html: true,
            customClass: 'wide-tooltip',
            sanitize: false
        } );
        const rawTitle = target.getAttribute( 'data-bs-title' );
        const linkifiedTitle = escapeQuotesAndLinkifyUrls( rawTitle );
        tooltip.setContent( {'.tooltip-inner': `<div class="d-flex align-items-start"><button class="btn-copy btn-primary btn-sm ms-1 me-2" title="Copy to clipboard"><i class="far fa-copy" aria-hidden="true"></i></button><div class="tooltip-content">${linkifiedTitle}</div></div>`} );
        tooltipMap.set( target, tooltip );
    }

    tooltip.show();
} );

/**
 * Initialize Bootstrap hover tooltips for info icons.
 * Call this after dynamically adding content with tooltip triggers.
 */
const initInfoTooltips = () => {
    document.querySelectorAll( '[data-bs-toggle="tooltip"]:not(.error-tooltip)' ).forEach( el => {
        // Skip if already initialized
        if ( !bootstrap.Tooltip.getInstance( el ) ) {
            new bootstrap.Tooltip( el );
        }
    } );
};

// Optional: Hide tooltip on ESC key
document.addEventListener( 'keydown', function ( event ) {
    if ( event.key === 'Escape' ) {
        tooltipMap.forEach( t => t.hide() );
        tooltipMap.clear();
    }
} );

setEndpoints();
await mountCalendarControls();
// Absent when mountCalendarControls() failed (see its catch block); the rest of the page's
// initialisation must still run so the failure degrades to the #controls-load-failed toast
// rather than a dead page.
if ( calendarSelect ) {
    calendarSelect._domElement.addEventListener( 'change', handleCalendarSelectChange );
}
fetchMetadataAndTests();
wsClient.connect();
