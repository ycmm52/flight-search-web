/**
 * state.js — central state, URL synchronisation and versioned localStorage.
 *
 * Three concerns, no DOM ownership:
 *
 * 1. `createStore(initial)` — a tiny observable store. `set` and `patch` notify subscribers
 *    only when a value actually changed. Equality is a bounded deep comparison over plain
 *    data (see `deepEqual`) rather than `Object.is`: a patch that rebuilds an equal object
 *    must not trigger a re-render, and a list that changed one element must. The depth cap
 *    keeps a cyclic or pathological value from hanging the UI; past the cap values are
 *    treated as different, which is the safe direction (an extra render, never a missed one).
 *
 * 2. `parseUrl` / `buildUrl` / `pushUrl` / `replaceUrl` / `onPopState` — the URL is the
 *    canonical serialisation of view + filters + open inspector, so bookmarks, shares and
 *    Back/Forward all restore the exact workspace. `buildUrl` omits every default, so a
 *    clean state produces an empty query string and `location.pathname` alone is a valid URL.
 *
 * 3. `fs_v1_*` persistence — every read and write is wrapped. Storage that is missing,
 *    disabled, over quota, or holding corrupted JSON degrades to an in-memory map (and to the
 *    caller's fallback) instead of throwing at module load and blanking the app.
 *
 * The persisted shapes are exactly the contract shapes:
 *   watchlist: Record<uid, {starred_at, last_seen_price, currency, label}>
 *   compare:   string[] (max 4)
 *   targets:   Record<uid, number>
 *   presets:   Array<{id, name, filters: Record<string, string>}>
 */

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

export const THEME_KEY = 'fs_v1_theme';
export const DENSITY_KEY = 'fs_v1_density';
export const WATCHLIST_KEY = 'fs_v1_watchlist';
export const TARGETS_KEY = 'fs_v1_targets';
export const COMPARE_KEY = 'fs_v1_compare';
export const PRESETS_KEY = 'fs_v1_presets';

export const STORAGE_KEYS = Object.freeze({
  theme: THEME_KEY,
  density: DENSITY_KEY,
  watchlist: WATCHLIST_KEY,
  targets: TARGETS_KEY,
  compare: COMPARE_KEY,
  presets: PRESETS_KEY,
});

export const THEMES = Object.freeze(['system', 'light', 'dark']);
export const DENSITIES = Object.freeze(['cards', 'table']);

export const URL_VIEWS = Object.freeze(['overview', 'plans', 'search', 'matrix', 'history', 'watchlist', 'system']);
export const URL_HMODES = Object.freeze(['flight', 'trip']);
export const URL_PLAN_SORTS = Object.freeze(['date', 'price', 'drop', 'from_low']);

/** Canonical sort slugs the URL accepts. Anything else falls back to the default order. */
export const URL_SORTS = Object.freeze([
  'cheapest',
  'best',
  'drop',
  'drop_pct',
  'low',
  'fastest',
  'departure',
  'date',
  'seen',
  'recent',
  'duration',
]);

/** Deal chips. The default ('' meaning "all") is not in this list, so it never round-trips. */
export const URL_CHIPS = Object.freeze(['low', 'drops', 'nonstop', 'fresh', 'starred']);

export const MAX_COMPARE = 4;

export const MAX_QUERY_LENGTH = 200;

/**
 * The advanced-filter keys the URL carries. The search form's "More filters" block used to
 * be session-only, which made the query a function of the URL *plus* a hidden mutable
 * object: Back/Forward restored a URL that did not describe the query, and an unchecked
 * box left its previous value applied. These keys make the query a pure function of the
 * URL. `no_self_transfer` / `no_mixed_cabin` are stored only when true (an absent key is
 * the authoritative "off"), so an explicit `false` from the form deletes them.
 */
export const URL_ADVANCED_KEYS = Object.freeze([
  'no_self_transfer',
  'no_mixed_cabin',
  'max_stops',
  'max_duration',
  'depart_from',
  'depart_to',
  'arrive_from',
  'arrive_to',
  'return_depart_hours',
  'min_price',
  'max_price',
  'since',
]);

export const DEFAULT_URL_STATE = Object.freeze({
  view: 'overview',
  leg: '',
  trip: '',
  plan: '',
  slot: '',
  dw: '',
  rw: '',
  nights: '',
  target_price: '',
  psort: '',
  exclude_airline: '',
  q: '',
  origin: '',
  dest: '',
  from: '',
  to: '',
  stops: '',
  sort: '',
  chip: '',
  vanished: false,
  inspect: '',
  date: '',
  rdate: '',
  hmode: 'flight',
  flight: '',
  return_flight: '',
  no_self_transfer: false,
  no_mixed_cabin: false,
  max_stops: '',
  max_duration: '',
  depart_from: '',
  depart_to: '',
  arrive_from: '',
  arrive_to: '',
  min_price: '',
  max_price: '',
  since: '',
  return_depart_hours: '',
});

/* ------------------------------------------------------------------ */
/* Equality and the store                                              */
/* ------------------------------------------------------------------ */

/**
 * Bounded deep equality over plain data: primitives (NaN equals NaN), arrays element-wise,
 * objects by own enumerable keys. Depth is capped so a cyclic structure cannot hang a render;
 * anything deeper than the cap is reported as different.
 *
 * @param {*} a
 * @param {*} b
 * @param {number} [depth]
 * @returns {boolean}
 */
export function deepEqual(a, b, depth = 0) {
  if (a === b) return true;
  if (depth > 8) return false;
  if (typeof a === 'number' && typeof b === 'number') {
    return Number.isNaN(a) && Number.isNaN(b);
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index += 1) {
      if (!deepEqual(a[index], b[index], depth + 1)) return false;
    }
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqual(a[key], b[key], depth + 1)) return false;
  }
  return true;
}

/**
 * Create an observable store over a flat state object.
 *
 * `set` returns true when the value changed, `patch` returns the array of changed keys
 * (empty when nothing changed). Subscribers receive the whole state object and a thrown
 * subscriber is isolated so one bad listener cannot stop the others.
 *
 * @param {Object<string, *>} [initial]
 * @returns {{
 *   get: (key: string) => *,
 *   set: (key: string, value: *) => boolean,
 *   patch: (values: Object<string, *>) => string[],
 *   subscribe: (fn: Function) => Function,
 *   snapshot: () => Object<string, *>,
 * }}
 */
export function createStore(initial = {}) {
  let state = Object.assign({}, initial);
  const listeners = new Set();

  function notify() {
    for (const listener of Array.from(listeners)) {
      try {
        listener(state);
      } catch (error) {
        if (typeof console !== 'undefined' && console.error) {
          console.error('state: subscriber failed', error);
        }
      }
    }
  }

  return {
    get(key) {
      return state[key];
    },
    snapshot() {
      return Object.assign({}, state);
    },
    set(key, value) {
      if (deepEqual(state[key], value)) return false;
      state = Object.assign({}, state, { [key]: value });
      notify();
      return true;
    },
    patch(values) {
      if (!values || typeof values !== 'object') return [];
      let next = state;
      const changed = [];
      for (const key of Object.keys(values)) {
        if (deepEqual(next[key], values[key])) continue;
        if (next === state) next = Object.assign({}, state);
        next[key] = values[key];
        changed.push(key);
      }
      if (changed.length === 0) return changed;
      state = next;
      notify();
      return changed;
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/* ------------------------------------------------------------------ */
/* Storage (never throws)                                              */
/* ------------------------------------------------------------------ */

const memoryStorage = new Map();
let storageProbed = false;
let storageBackend = null;

function probeStorage() {
  try {
    const candidate = globalThis.localStorage;
    if (!candidate) return null;
    const probeKey = '__fs_probe__';
    candidate.setItem(probeKey, '1');
    candidate.removeItem(probeKey);
    return candidate;
  } catch {
    return null;
  }
}

function storage() {
  if (!storageProbed) {
    storageBackend = probeStorage();
    storageProbed = true;
  }
  return storageBackend;
}

/** True when a usable localStorage exists; false means reads/writes are in-memory only. */
export function storageAvailable() {
  return storage() !== null;
}

function readRaw(key) {
  const backend = storage();
  if (backend) {
    try {
      const value = backend.getItem(key);
      if (value !== null && value !== undefined) return value;
    } catch {
      // Fall through to the in-memory shadow copy.
    }
  }
  return memoryStorage.has(key) ? memoryStorage.get(key) : null;
}

function writeRaw(key, text) {
  memoryStorage.set(key, text);
  const backend = storage();
  if (!backend) return false;
  try {
    backend.setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Parse a stored JSON value. Returns `fallback` for a missing key, invalid JSON, or any
 * storage exception.
 * @param {string} key
 * @param {*} fallback
 * @returns {*}
 */
export function readJSON(key, fallback) {
  const raw = readRaw(key);
  if (raw === null || raw === undefined) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Persist a JSON value. Returns false when the value could not be serialised or storage
 * refused it; the in-memory shadow copy still holds it for this session.
 * @param {string} key
 * @param {*} value
 * @returns {boolean}
 */
export function writeJSON(key, value) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    return false;
  }
  if (typeof text !== 'string') return false;
  return writeRaw(key, text);
}

/**
 * Read a plain string value.
 * @param {string} key
 * @param {string} fallback
 * @returns {string}
 */
export function readString(key, fallback = '') {
  const raw = readRaw(key);
  return typeof raw === 'string' && raw !== '' ? raw : fallback;
}

/**
 * Persist a plain string value.
 * @param {string} key
 * @param {string} value
 * @returns {boolean}
 */
export function writeString(key, value) {
  if (typeof value !== 'string') return false;
  return writeRaw(key, value);
}

/** Remove a key from both storage and the in-memory shadow copy. */
export function removeKey(key) {
  memoryStorage.delete(key);
  const backend = storage();
  if (!backend) return false;
  try {
    backend.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Theme and density                                                   */
/* ------------------------------------------------------------------ */

export function getTheme() {
  const value = readString(THEME_KEY, 'system');
  return THEMES.includes(value) ? value : 'system';
}

export function setTheme(value) {
  if (!THEMES.includes(value)) return false;
  return writeString(THEME_KEY, value);
}

export function getDensity() {
  const value = readString(DENSITY_KEY, 'cards');
  return DENSITIES.includes(value) ? value : 'cards';
}

export function setDensity(value) {
  if (!DENSITIES.includes(value)) return false;
  return writeString(DENSITY_KEY, value);
}

/**
 * Reflect a theme choice onto the document root so the explicit `[data-theme]` rules win
 * over the OS preference. "system" removes the attribute and hands control back to the
 * prefers-color-scheme block. Safe to call where no document exists.
 * @param {string} theme
 */
export function applyTheme(theme) {
  const value = THEMES.includes(theme) ? theme : 'system';
  const root = globalThis.document && globalThis.document.documentElement;
  if (!root) return value;
  if (value === 'system') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', value);
  }
  return value;
}

/* ------------------------------------------------------------------ */
/* URL state                                                           */
/* ------------------------------------------------------------------ */

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const IATA_PATTERN = /^[A-Za-z]{3}$/;
const TOKEN_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const STOPS_PATTERN = /^[0-3]$/;
const ADVANCED_STOPS_PATTERN = /^[0-9]$/;
const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const AMOUNT_PATTERN = /^\d{1,9}(?:\.\d{1,4})?$/;
const SINCE_PATTERN = /^[A-Za-z0-9_.:-]{1,32}$/;
const WEEKDAY_CODES = Object.freeze(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]+/g;

function trimOnly(value) {
  if (typeof value !== 'string') return '';
  return value.replace(CONTROL_CHARACTERS, ' ').trim();
}

function cleanText(value, maxLength) {
  const stripped = trimOnly(value);
  return stripped.length > maxLength ? stripped.slice(0, maxLength) : stripped;
}

function validChoice(value, allowed) {
  return typeof value === 'string' && allowed.includes(value) ? value : '';
}

/* The validators below never truncate before testing: a value is valid or it is dropped,
 * so "12" cannot become "1" and "ABCD" cannot become "ABC". */

function validToken(value) {
  const text = trimOnly(value);
  return TOKEN_PATTERN.test(text) ? text : '';
}

/** A flight-number token (`IT206`); an empty string when the input is not one. */
function validFlightToken(value) {
  const text = trimOnly(value).replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9]{1,12}$/.test(text) ? text : '';
}

function validIata(value) {
  const text = trimOnly(value).toUpperCase();
  return IATA_PATTERN.test(text) ? text : '';
}

function validDate(value) {
  const text = trimOnly(value);
  return DATE_PATTERN.test(text) ? text : '';
}

function validSlot(value) {
  const text = trimOnly(value);
  const parts = text.split('..');
  if (parts.length !== 2) return '';
  const dep = validDate(parts[0]);
  const ret = validDate(parts[1]);
  if (dep === '' || ret === '' || dep > ret) return '';
  return dep + '..' + ret;
}

function validWeekdays(value) {
  const text = trimOnly(value).toUpperCase();
  if (text === '') return '';
  if (text === 'ANY') return 'ANY';
  const out = [];
  for (const raw of text.split(',')) {
    const code = raw.trim();
    if (!WEEKDAY_CODES.includes(code)) return '';
    if (!out.includes(code)) out.push(code);
  }
  return out.join(',');
}

function validNightsRange(value) {
  const text = trimOnly(value).toUpperCase();
  if (text === '') return '';
  if (text === 'ANY') return 'ANY';
  const match = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(text);
  if (match === null) return '';
  const low = Number(match[1]);
  const high = match[2] === undefined ? low : Number(match[2]);
  if (!Number.isInteger(low) || !Number.isInteger(high)) return '';
  if (low < 0 || high > 3650 || low > high) return '';
  return match[2] === undefined ? String(low) : String(low) + '-' + String(high);
}

function validAirlineList(value) {
  const text = trimOnly(value);
  if (text === '') return '';
  const out = [];
  for (const raw of text.split(',')) {
    const piece = raw.trim();
    if (piece === '' || piece.length > 32) continue;
    const token = piece.length <= 2 ? piece.toUpperCase() : piece;
    if (!out.includes(token)) out.push(token);
  }
  return out.join(',');
}

function validUid(value) {
  if (typeof value !== 'string') return '';
  if (value !== value.trim()) return '';
  if (value === '' || value.length > 512) return '';
  if (/[\u0000-\u001f\u007f\r\n\t]/.test(value)) return '';
  return value;
}

function validStops(value) {
  const text = typeof value === 'number' ? String(value) : trimOnly(value);
  return STOPS_PATTERN.test(text) ? text : '';
}

function validAdvancedStops(value) {
  const text = typeof value === 'number' ? String(value) : trimOnly(value);
  return ADVANCED_STOPS_PATTERN.test(text) ? text : '';
}

function validClock(value) {
  const text = trimOnly(value);
  return CLOCK_PATTERN.test(text) ? text : '';
}

function validAmount(value) {
  const text = typeof value === 'number' ? String(value) : trimOnly(value);
  return AMOUNT_PATTERN.test(text) ? text : '';
}

function validSince(value) {
  const text = trimOnly(value);
  return SINCE_PATTERN.test(text) ? text : '';
}

/** The view's hour-window token (`6-12`, `18-24`); 24 is a legal exclusive end. */
function validHourToken(value) {
  const text = trimOnly(value);
  const match = /^(\d{1,2})-(\d{1,2})$/.exec(text);
  if (match === null) return '';
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isInteger(start) || !Number.isInteger(end)) return '';
  if (start < 0 || start > 23 || end < 0 || end > 24) return '';
  if (start > end) return '';
  return text;
}

function isOn(value) {
  return value === true || value === 1 || value === '1';
}

/**
 * Parse a query string into a complete state object.
 *
 * Unknown parameters are ignored, and an invalid value for a known parameter falls back to
 * its default rather than throwing. The returned object always has every key of
 * `DEFAULT_URL_STATE`.
 *
 * @param {string} [search] e.g. '?view=search&leg=out'
 * @returns {Object<string, *>}
 */
export function parseUrl(search) {
  const text = typeof search === 'string' ? search : '';
  const query = text.split('#')[0];
  const params = new URLSearchParams(query);
  const state = Object.assign({}, DEFAULT_URL_STATE);

  state.view = validChoice(params.get('view'), URL_VIEWS) || DEFAULT_URL_STATE.view;
  state.leg = validToken(params.get('leg'));
  state.trip = validToken(params.get('trip'));
  state.plan = validToken(params.get('plan'));
  state.slot = validSlot(params.get('slot'));
  state.dw = validWeekdays(params.get('dw'));
  state.rw = validWeekdays(params.get('rw'));
  state.nights = validNightsRange(params.get('nights'));
  state.target_price = validAmount(params.get('target_price'));
  state.psort = validChoice(params.get('psort'), URL_PLAN_SORTS);
  state.exclude_airline = validAirlineList(params.get('exclude_airline'));
  state.q = cleanText(params.get('q'), MAX_QUERY_LENGTH);
  state.origin = validIata(params.get('origin'));
  state.dest = validIata(params.get('dest'));
  state.from = validDate(params.get('from'));
  state.to = validDate(params.get('to'));
  state.stops = validStops(params.get('stops'));
  state.sort = validChoice(params.get('sort'), URL_SORTS);
  state.chip = validChoice(params.get('chip'), URL_CHIPS);
  state.vanished = isOn(params.get('vanished'));
  state.inspect = validUid(params.get('inspect'));
  state.date = validDate(params.get('date'));
  state.rdate = validDate(params.get('rdate'));
  state.hmode = params.get('hmode') === 'trip' ? 'trip' : DEFAULT_URL_STATE.hmode;
  state.flight = validFlightToken(params.get('flight'));
  state.return_flight = validFlightToken(params.get('return_flight'));

  state.no_self_transfer = isOn(params.get('no_self_transfer'));
  state.no_mixed_cabin = isOn(params.get('no_mixed_cabin'));
  state.max_stops = validAdvancedStops(params.get('max_stops'));
  state.max_duration = validAmount(params.get('max_duration'));
  state.depart_from = validClock(params.get('depart_from'));
  state.depart_to = validClock(params.get('depart_to'));
  state.arrive_from = validClock(params.get('arrive_from'));
  state.arrive_to = validClock(params.get('arrive_to'));
  state.min_price = validAmount(params.get('min_price'));
  state.max_price = validAmount(params.get('max_price'));
  state.since = validSince(params.get('since'));
  state.return_depart_hours = validHourToken(params.get('return_depart_hours'));

  return state;
}

/**
 * Serialise a state object back to a query string.
 *
 * Every default is omitted, so `buildUrl(DEFAULT_URL_STATE)` is '' and a clean state yields
 * a bare pathname. The parameter order is fixed (see `URL_ORDER`) so the same state always
 * produces the same string, which keeps `replaceUrl` from churning history entries.
 *
 * @param {Object<string, *>} [state]
 * @returns {string} '' or '?view=search&leg=out'
 */
export function buildUrl(state) {
  const merged = Object.assign(
    {},
    DEFAULT_URL_STATE,
    state && typeof state === 'object' ? state : {},
  );
  const params = new URLSearchParams();

  const view = validChoice(merged.view, URL_VIEWS);
  if (view !== '' && view !== DEFAULT_URL_STATE.view) params.set('view', view);

  const leg = validToken(merged.leg);
  if (leg !== '') params.set('leg', leg);

  const trip = validToken(merged.trip);
  if (trip !== '') params.set('trip', trip);

  const plan = validToken(merged.plan);
  if (plan !== '') params.set('plan', plan);

  const slot = validSlot(merged.slot);
  if (slot !== '') params.set('slot', slot);

  const dw = validWeekdays(merged.dw);
  if (dw !== '') params.set('dw', dw);

  const rw = validWeekdays(merged.rw);
  if (rw !== '') params.set('rw', rw);

  const nights = validNightsRange(merged.nights);
  if (nights !== '') params.set('nights', nights);

  const targetPrice = validAmount(merged.target_price);
  if (targetPrice !== '') params.set('target_price', targetPrice);

  const psort = validChoice(merged.psort, URL_PLAN_SORTS);
  if (psort !== '') params.set('psort', psort);

  const excludeAirline = validAirlineList(merged.exclude_airline);
  if (excludeAirline !== '') params.set('exclude_airline', excludeAirline);

  const q = cleanText(merged.q, MAX_QUERY_LENGTH);
  if (q !== '') params.set('q', q);

  const origin = validIata(merged.origin);
  if (origin !== '') params.set('origin', origin);

  const dest = validIata(merged.dest);
  if (dest !== '') params.set('dest', dest);

  const from = validDate(merged.from);
  if (from !== '') params.set('from', from);

  const to = validDate(merged.to);
  if (to !== '') params.set('to', to);

  const stops = validStops(merged.stops);
  if (stops !== '') params.set('stops', stops);

  if (isOn(merged.no_self_transfer)) params.set('no_self_transfer', '1');
  if (isOn(merged.no_mixed_cabin)) params.set('no_mixed_cabin', '1');

  const maxStops = validAdvancedStops(merged.max_stops);
  if (maxStops !== '') params.set('max_stops', maxStops);

  const maxDuration = validAmount(merged.max_duration);
  if (maxDuration !== '') params.set('max_duration', maxDuration);

  const departFrom = validClock(merged.depart_from);
  if (departFrom !== '') params.set('depart_from', departFrom);

  const departTo = validClock(merged.depart_to);
  if (departTo !== '') params.set('depart_to', departTo);

  const arriveFrom = validClock(merged.arrive_from);
  if (arriveFrom !== '') params.set('arrive_from', arriveFrom);

  const arriveTo = validClock(merged.arrive_to);
  if (arriveTo !== '') params.set('arrive_to', arriveTo);

  const minPrice = validAmount(merged.min_price);
  if (minPrice !== '') params.set('min_price', minPrice);

  const maxPrice = validAmount(merged.max_price);
  if (maxPrice !== '') params.set('max_price', maxPrice);

  const since = validSince(merged.since);
  if (since !== '') params.set('since', since);

  const returnDepartHours = validHourToken(merged.return_depart_hours);
  if (returnDepartHours !== '') params.set('return_depart_hours', returnDepartHours);

  const sort = validChoice(merged.sort, URL_SORTS);
  if (sort !== '') params.set('sort', sort);

  const chip = validChoice(merged.chip, URL_CHIPS);
  if (chip !== '') params.set('chip', chip);

  if (isOn(merged.vanished)) params.set('vanished', '1');

  const inspect = validUid(merged.inspect);
  if (inspect !== '') params.set('inspect', inspect);

  const date = validDate(merged.date);
  if (date !== '') params.set('date', date);

  const rdate = validDate(merged.rdate);
  if (rdate !== '') params.set('rdate', rdate);

  if (merged.hmode === 'trip') params.set('hmode', 'trip');

  /* The history view's pinned flights (去程 / 回程航班號) live in the URL so a reload or a
   * shared link reopens the same pinned pair instead of the unfiltered unit list. */
  const flight = validFlightToken(merged.flight);
  if (flight !== '') params.set('flight', flight);

  const returnFlight = validFlightToken(merged.return_flight);
  if (returnFlight !== '') params.set('return_flight', returnFlight);

  const query = params.toString();
  return query === '' ? '' : '?' + query;
}

function currentTarget(state) {
  const location = globalThis.location;
  if (!location) return null;
  const pathname =
    typeof location.pathname === 'string' && location.pathname !== '' ? location.pathname : '/';
  const hash = typeof location.hash === 'string' ? location.hash : '';
  return pathname + buildUrl(state) + hash;
}

function applyUrl(state, mode) {
  const history = globalThis.history;
  const search = buildUrl(state);
  const target = currentTarget(state);
  if (!history || target === null) return false;
  const payload = { fs: search };
  try {
    if (mode === 'replace') history.replaceState(payload, '', target);
    else history.pushState(payload, '', target);
    return true;
  } catch {
    return false;
  }
}

/** Push a new history entry for this state (workspace switch, inspector open). */
export function pushUrl(state) {
  return applyUrl(state, 'push');
}

/** Replace the current history entry (a keystroke in a filter, not a new place). */
export function replaceUrl(state) {
  return applyUrl(state, 'replace');
}

/** Read the location bar as state. Returns defaults where no location exists. */
export function currentUrlState() {
  const location = globalThis.location;
  return parseUrl(location && typeof location.search === 'string' ? location.search : '');
}

/**
 * Subscribe to Back/Forward navigation.
 * @param {(state: Object<string, *>, event: PopStateEvent) => void} handler
 * @returns {Function} unsubscribe
 */
export function onPopState(handler) {
  if (typeof handler !== 'function') return () => {};
  const view = globalThis.window || (globalThis.addEventListener ? globalThis : null);
  if (!view || typeof view.addEventListener !== 'function') return () => {};
  const listener = (event) => {
    const location = globalThis.location;
    handler(parseUrl(location && typeof location.search === 'string' ? location.search : ''), event);
  };
  view.addEventListener('popstate', listener);
  return () => {
    view.removeEventListener('popstate', listener);
  };
}

/* ------------------------------------------------------------------ */
/* Watchlist                                                           */
/* ------------------------------------------------------------------ */

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function normaliseUid(uid) {
  return validUid(uid);
}

function normaliseWatchlist(raw) {
  const result = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const key of Object.keys(raw)) {
    const uid = normaliseUid(key);
    if (uid === '') continue;
    const entry = raw[key];
    if (!entry || typeof entry !== 'object') continue;
    result[uid] = {
      starred_at: typeof entry.starred_at === 'string' ? entry.starred_at : '',
      last_seen_price: finiteNumber(entry.last_seen_price),
      currency: typeof entry.currency === 'string' ? entry.currency : '',
      label: typeof entry.label === 'string' ? entry.label : '',
    };
  }
  return result;
}

/**
 * Load the watchlist map, dropping malformed entries instead of trusting stored JSON.
 * @returns {Object<string, {starred_at: string, last_seen_price: number|null, currency: string, label: string}>}
 */
export function loadWatchlist() {
  return normaliseWatchlist(readJSON(WATCHLIST_KEY, {}));
}

/**
 * Persist the whole watchlist map.
 * @param {Object<string, *>} map
 * @returns {boolean}
 */
export function saveWatchlist(map) {
  return writeJSON(WATCHLIST_KEY, normaliseWatchlist(map));
}

/**
 * Star a flight, snapshotting the price shown at star time so the watchlist can say
 * "↓ X since you last checked". Re-starring an already-starred flight keeps the original
 * starred_at and only fills in missing snapshot fields.
 *
 * @param {string} uid flight_uid
 * @param {{price?: *, last_seen_price?: *, currency?: string, label?: string, starredAt?: string}} [snapshot]
 * @returns {Object|null} the stored entry (with uid), or null for an invalid uid
 */
export function starFlight(uid, snapshot = {}) {
  const id = normaliseUid(uid);
  if (id === '') return null;
  const info = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const map = loadWatchlist();
  const existing = map[id];
  const entry = {
    starred_at:
      (existing && existing.starred_at) ||
      (typeof info.starredAt === 'string' && info.starredAt !== ''
        ? info.starredAt
        : new Date().toISOString()),
    last_seen_price:
      finiteNumber(info.last_seen_price) !== null
        ? finiteNumber(info.last_seen_price)
        : finiteNumber(info.price),
    currency:
      typeof info.currency === 'string' ? info.currency : existing ? existing.currency : '',
    label: typeof info.label === 'string' ? info.label : existing ? existing.label : '',
  };
  if (entry.last_seen_price === null && existing) entry.last_seen_price = existing.last_seen_price;
  map[id] = entry;
  writeJSON(WATCHLIST_KEY, map);
  return Object.assign({ uid: id }, entry);
}

/**
 * Remove a flight from the watchlist.
 * @param {string} uid
 * @returns {boolean} true when an entry was removed
 */
export function unstarFlight(uid) {
  const id = normaliseUid(uid);
  if (id === '') return false;
  const map = loadWatchlist();
  if (!Object.prototype.hasOwnProperty.call(map, id)) return false;
  delete map[id];
  writeJSON(WATCHLIST_KEY, map);
  return true;
}

/**
 * @param {string} uid
 * @returns {boolean}
 */
export function isStarred(uid) {
  const id = normaliseUid(uid);
  if (id === '') return false;
  return Object.prototype.hasOwnProperty.call(loadWatchlist(), id);
}

/**
 * Compare a stored snapshot against the current price.
 *
 * `delta` is `current - baseline`, so a negative delta means the fare fell. `direction` is
 * 'down' | 'up' | 'flat' | 'unknown' for direct binding to a delta pill class.
 *
 * @param {{last_seen_price?: *}|null|undefined} entry
 * @param {*} currentPrice
 * @returns {{delta: number|null, direction: string, pct: number|null, baseline: number|null, current: number|null}}
 */
export function watchlistDelta(entry, currentPrice) {
  const baseline = entry ? finiteNumber(entry.last_seen_price) : null;
  const current = finiteNumber(currentPrice);
  if (baseline === null || current === null) {
    return { delta: null, direction: 'unknown', pct: null, baseline, current };
  }
  const delta = current - baseline;
  const direction = delta < 0 ? 'down' : delta > 0 ? 'up' : 'flat';
  const percentage = baseline > 0 ? (delta / baseline) * 100 : null;
  return { delta, direction, pct: percentage, baseline, current };
}

/**
 * Reset the snapshot baseline to the price the user just saw.
 *
 * A null / non-finite / missing current price is a REFUSAL, not a baseline: writing
 * `last_seen_price: null` would erase the only comparison the watchlist has and then
 * report success for it. The caller must show a warning instead of a success toast.
 *
 * @param {string} uid
 * @param {*} currentPrice
 * @returns {Object|null} the updated entry, or null when the flight is not watched or
 *   no finite price was supplied (the stored baseline is left untouched)
 */
export function acknowledgePrice(uid, currentPrice) {
  const id = normaliseUid(uid);
  if (id === '') return null;
  const price = finiteNumber(currentPrice);
  if (price === null) return null;
  const map = loadWatchlist();
  const existing = map[id];
  if (!existing) return null;
  map[id] = Object.assign({}, existing, { last_seen_price: price });
  writeJSON(WATCHLIST_KEY, map);
  return Object.assign({ uid: id }, map[id]);
}

/**
 * Watchlist entries as an array, newest star first.
 * @returns {Array<Object>}
 */
export function watchlistEntries() {
  const map = loadWatchlist();
  return Object.keys(map)
    .map((uid) => Object.assign({ uid }, map[uid]))
    .sort((left, right) => String(right.starred_at).localeCompare(String(left.starred_at)));
}

/* ------------------------------------------------------------------ */
/* Comparison set                                                      */
/* ------------------------------------------------------------------ */

function normaliseUidList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  for (const item of raw) {
    const uid = normaliseUid(item);
    if (uid === '') continue;
    seen.add(uid);
    if (seen.size >= MAX_COMPARE) break;
  }
  return Array.from(seen);
}

/** @returns {string[]} at most MAX_COMPARE uids */
export function loadCompare() {
  return normaliseUidList(readJSON(COMPARE_KEY, []));
}

/**
 * Pin a flight for side-by-side comparison.
 * Returns `{ added: false, reason: 'cap_reached' }` when four are already pinned, so the
 * caller can raise a toast instead of dropping the request silently.
 *
 * @param {string} uid
 * @returns {{added: boolean, reason?: string, uids: string[]}}
 */
export function addToCompare(uid) {
  const id = normaliseUid(uid);
  const list = loadCompare();
  if (id === '') return { added: false, reason: 'invalid', uids: list };
  if (list.includes(id)) return { added: false, reason: 'duplicate', uids: list };
  if (list.length >= MAX_COMPARE) return { added: false, reason: 'cap_reached', uids: list };
  list.push(id);
  writeJSON(COMPARE_KEY, list);
  return { added: true, uids: list };
}

/**
 * Unpin a flight.
 * @param {string} uid
 * @returns {{added: false, removed: boolean, uids: string[]}}
 */
export function removeFromCompare(uid) {
  const id = normaliseUid(uid);
  const list = loadCompare();
  if (id === '' || !list.includes(id)) {
    return { added: false, removed: false, uids: list };
  }
  const next = list.filter((item) => item !== id);
  writeJSON(COMPARE_KEY, next);
  return { added: false, removed: true, uids: next };
}

/**
 * Pin or unpin depending on current membership. The return shape matches `addToCompare`
 * so a single call site can drive both the button and the toast.
 *
 * @param {string} uid
 * @returns {{added: boolean, removed?: boolean, reason?: string, uids: string[]}}
 */
export function toggleCompare(uid) {
  const id = normaliseUid(uid);
  if (id === '') return { added: false, reason: 'invalid', uids: loadCompare() };
  if (loadCompare().includes(id)) return removeFromCompare(id);
  return addToCompare(id);
}

/** @param {string} uid @returns {boolean} */
export function isCompared(uid) {
  const id = normaliseUid(uid);
  return id !== '' && loadCompare().includes(id);
}

/**
 * Drop the whole comparison set. Always reports true: the in-memory set is cleared even
 * when storage is degraded, and a mutator's return value must not be mistaken for a
 * persistence receipt (the `write*` helpers carry that signal).
 */
export function clearCompare() {
  writeJSON(COMPARE_KEY, []);
  return true;
}

/* ------------------------------------------------------------------ */
/* Target prices                                                       */
/* ------------------------------------------------------------------ */

function normaliseTargets(raw) {
  const result = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const key of Object.keys(raw)) {
    const uid = normaliseUid(key);
    if (uid === '') continue;
    const value = finiteNumber(raw[key]);
    if (value === null || value <= 0) continue;
    result[uid] = value;
  }
  return result;
}

/** @returns {Object<string, number>} */
export function loadTargets() {
  return normaliseTargets(readJSON(TARGETS_KEY, {}));
}

/**
 * Read one flight's target price.
 * @param {string} uid
 * @returns {number|null}
 */
export function getTarget(uid) {
  const id = normaliseUid(uid);
  if (id === '') return null;
  const targets = loadTargets();
  return Object.prototype.hasOwnProperty.call(targets, id) ? targets[id] : null;
}

/**
 * Set or clear a target price. A null, non-finite, or non-positive value clears it, because
 * a target of zero is never a target.
 *
 * @param {string} uid
 * @param {*} value
 * @returns {number|null} the stored target, or null when cleared / invalid uid
 */
export function setTarget(uid, value) {
  const id = normaliseUid(uid);
  if (id === '') return null;
  const targets = loadTargets();
  const price = finiteNumber(value);
  if (price === null || price <= 0) {
    if (!Object.prototype.hasOwnProperty.call(targets, id)) return null;
    delete targets[id];
    writeJSON(TARGETS_KEY, targets);
    return null;
  }
  targets[id] = price;
  writeJSON(TARGETS_KEY, targets);
  return price;
}

/**
 * @param {string} uid
 * @returns {boolean} true when a target was removed
 */
export function removeTarget(uid) {
  const id = normaliseUid(uid);
  if (id === '') return false;
  const targets = loadTargets();
  if (!Object.prototype.hasOwnProperty.call(targets, id)) return false;
  delete targets[id];
  writeJSON(TARGETS_KEY, targets);
  return true;
}

/**
 * @param {string} uid
 * @param {*} price
 * @param {*} [explicitTarget]
 * @returns {boolean} true when a target exists and the price is at or below it
 */
export function targetMet(uid, price, explicitTarget = undefined) {
  const target =
    explicitTarget === undefined || explicitTarget === null
      ? getTarget(uid)
      : finiteNumber(explicitTarget);
  const current = finiteNumber(price);
  if (target === null || current === null) return false;
  return current <= target;
}

/* ------------------------------------------------------------------ */
/* Saved filter presets                                                */
/* ------------------------------------------------------------------ */

function normaliseFilters(raw) {
  const result = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result;
  for (const key of Object.keys(raw)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(key)) continue;
    const value = raw[key];
    if (typeof value === 'string') result[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) result[key] = String(value);
    else if (typeof value === 'boolean') result[key] = value ? '1' : '0';
  }
  return result;
}

function newPresetId() {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    try {
      return cryptoApi.randomUUID();
    } catch {
      // Fall through to the timestamp form.
    }
  }
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** @returns {Array<{id: string, name: string, filters: Object<string, string>}>} */
export function loadPresets() {
  const raw = readJSON(PRESETS_KEY, []);
  if (!Array.isArray(raw)) return [];
  const presets = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' && item.id !== '' ? item.id : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (id === '' || name === '') continue;
    presets.push({ id, name, filters: normaliseFilters(item.filters) });
  }
  return presets;
}

/** @param {Array<*>} presets @returns {boolean} */
export function savePresets(presets) {
  const clean = [];
  for (const item of Array.isArray(presets) ? presets : []) {
    if (!item || typeof item !== 'object') continue;
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (name === '') continue;
    const id = typeof item.id === 'string' && item.id !== '' ? item.id : newPresetId();
    clean.push({ id, name, filters: normaliseFilters(item.filters) });
  }
  return writeJSON(PRESETS_KEY, clean);
}

/**
 * Append a preset, replacing any existing preset with the same name.
 * @param {{name: string, filters: Object<string, *>}} preset
 * @returns {Object|null} the stored preset
 */
export function addPreset(preset) {
  const name = preset && typeof preset.name === 'string' ? preset.name.trim() : '';
  if (name === '') return null;
  const existing = loadPresets().filter((item) => item.name !== name);
  const entry = {
    id: newPresetId(),
    name,
    filters: normaliseFilters(preset.filters),
  };
  existing.push(entry);
  savePresets(existing);
  return entry;
}

/**
 * @param {string} id
 * @returns {boolean} true when a preset was removed
 */
export function removePreset(id) {
  if (typeof id !== 'string' || id === '') return false;
  const presets = loadPresets();
  const next = presets.filter((item) => item.id !== id);
  if (next.length === presets.length) return false;
  writeJSON(PRESETS_KEY, next);
  return true;
}
