/**
 * app.js — the application shell.
 *
 * Owns exactly what no view owns: the URL router, the persistent top bar, the keyboard
 * shortcut dispatcher, the toast banner, the CSV export, and the coordination between a
 * fetch and the element tree it produces. It contains no chart maths, no filter markup and
 * no card layout; those live in charts.js and views/*.js, which are pure and take props.
 *
 * ── Router ──────────────────────────────────────────────────────────────────────
 * The URL is the router's only state. `state.parseUrl` / `state.buildUrl` own the schema;
 * `createStore` holds one parsed copy under the key `url`, and every mutation goes through
 * `setUrl(...)`, which pushes a history entry for a new PLACE (workspace switch, inspector
 * open) and replaces it for a keystroke in a filter. `popstate` re-parses the location bar,
 * so Back/Forward restore the exact filters AND the open inspector (`?inspect=` is in the
 * schema). A change that only touches `inspect` repaints nothing but the drawer.
 *
 * ── Handoff 1: the sort vocabularies are different ──────────────────────────────
 * state.js validates URL sort slugs (`cheapest`, `low`, `fastest`, `departure`, ...); the
 * API's `/api/v1/flights` accepts its own names (`price`, `best`, `duration`, `depart`,
 * ...). Sending a URL slug as `sort=` is a 400. `API_SORTS` below is the ONE translation
 * table. `low` ("All-time low") maps to the store's `best` order, which is the documented
 * all-time-low ordering; `recent` and `duration` are accepted aliases of `seen`/`fastest`
 * because they are in the URL vocabulary but not in the search form.
 *
 * ── Handoff 2: the heatmap drill ────────────────────────────────────────────────
 * state.js ALREADY carries `rdate` (parsed at `parseUrl`, rebuilt at `buildUrl`), so no
 * schema extension was needed and state.js is untouched. A heatmap cell therefore narrows
 * BOTH dates: `from`/`to` become the cell's departure date and `rdate` its return date,
 * which `searchParams` forwards as `return_date` — but only when the selected leg really is
 * a `ROUND_TRIP`, because `_guard_one_way` rejects `return_date` on a one-way leg with a
 * 400. `drillFromCell` clears `rdate` for a one-way leg instead of sending a query the
 * backend refuses.
 *
 * ── Handoff 3: the `starred` chip cannot compose server-side ────────────────────
 * `GET /api/v1/flights?flight_uid=...` IGNORES every other filter and answers with exactly
 * the resolved rows (`total_rows == len(rows)`, `limit == len(rows)`). So the ★ chip sends
 * the watchlist uids and does NOT pretend the other filters applied: `total_rows` stays the
 * number of rows the API actually returned, and `routeNote()` renders a sentence above the
 * results saying the chip owns the list and the filters resume when it is cleared. No
 * client-side filter pass narrows the set, so `showing K of M` can never over-claim.
 *
 * ── Handoff 4: UTC stamps ───────────────────────────────────────────────────────
 * `fmtClock` is only valid for airport-local departure/arrival clocks. `captured_at`,
 * `last_captured_at`, `run_log` stamps and `leg.last_captured_at` are UTC (`_to_utc_iso`),
 * so this module renders every one of them through `stampText()` (date, HH:MM and an
 * explicit zone), never through `fmtClock`.
 *
 * ── Handoff 5: focus out of the drawer ──────────────────────────────────────────
 * The drawer cannot know which card opened it, so `openInspector` captures the trigger —
 * the element the view passed, else `document.activeElement` — and hands it to
 * `drawer.render` as `props.returnFocus`. The drawer schedules its own initial focus in a
 * microtask, so appending the returned node and then letting it focus works; app.js never
 * focuses the panel itself.
 *
 * ── Shortcuts ───────────────────────────────────────────────────────────────────
 * `/` and Cmd/Ctrl+K focus the quick search, `1`-`5` switch workspace, `r` refreshes, `?`
 * opens the shortcut sheet, `Esc` closes the sheet, then the comparison dialog, then the
 * inspector. EVERY one of them is suppressed while the focus is inside an `input`,
 * `select`, `textarea` or `[contenteditable]` element — a shortcut that fires while you
 * are typing in the filter box is a bug, so `isTypingTarget()` is checked before any key
 * is interpreted.
 *
 * ── Zero external requests ─────────────────────────────────────────────────────
 * Every URL in this file is either a relative `/api/v1/*` path (built by api.js) or a
 * `blob:` object URL for the CSV download, created in-page from a Blob and revoked
 * immediately. There is no CDN, no font, no analytics and no absolute URL anywhere.
 */

import { el, clear, isAtLow, toCsv } from './dom.js';
import { createApi, isAbort } from './api.js';
import * as state from './state.js';
import { airlineName } from './i18n.js';
import { render as renderOverview } from './views/overview.js';
import { render as renderPlans } from './views/plans.js';
import { render as renderSearch } from './views/search.js';
import { render as renderMatrix } from './views/matrix.js';
import { render as renderHistory } from './views/history.js';
import { render as renderWatchlist } from './views/watchlist.js';
import { render as renderSystem } from './views/system.js';
import { render as renderDrawer, restoreFocus as restoreDrawerFocus } from './components/drawer.js';
import { render as renderCompare, capNotice } from './components/compare.js';

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const EM_DASH = '\u2014';

/** 主題代號（state.THEMES 的值）→ 顯示文字；代號本身不翻譯。 */
const THEME_LABELS = Object.freeze({ system: '系統', light: '淺色', dark: '深色' });

/** 主題的顯示名稱；未知代號原樣回傳。 */
function themeLabel(value) {
  if (typeof value !== 'string') return '';
  return THEME_LABELS[value] || value;
}

/** The seven workspaces, in tab order, with the digit that selects each one. */
export const TABS = Object.freeze([
  { id: 'overview', label: '概覽', key: '1' },
  { id: 'plans', label: '行程方案', key: '2' },
  { id: 'search', label: '搜尋航班', key: '3' },
  { id: 'matrix', label: '矩陣與日曆', key: '4' },
  { id: 'history', label: '價格歷史', key: '5' },
  { id: 'watchlist', label: '觀察清單', key: '6' },
  { id: 'system', label: '系統與額度', key: '7' },
]);

const TAB_IDS = TABS.map((tab) => tab.id);

/** URL 的 view 代號 → 分頁顯示名稱（錯誤訊息用）。 */
function tabLabel(id) {
  const tab = TABS.find((entry) => entry.id === id);
  return tab === undefined ? id : tab.label;
}

/**
 * URL sort slug -> `/api/v1/flights` sort name. One table, used everywhere, because the
 * two vocabularies overlap without being equal (`cheapest` is not `price`, `fastest` is not
 * `duration`) and an unmapped slug is a 400 rather than a wrong order.
 */
export const API_SORTS = Object.freeze({
  '': '',
  cheapest: 'price',
  best: 'best',
  drop: 'drop',
  drop_pct: 'drop_pct',
  low: 'best',
  fastest: 'duration',
  departure: 'depart',
  date: 'date',
  seen: 'seen',
  recent: 'seen',
  duration: 'duration',
});

/** Page size for the search workspace. The API's own cap is 500. */
const PAGE_SIZE = 50;

/** How many report rows the matrix may pull to build its heatmaps (the API cap). */
const REPORT_LIMIT = 500;

const TOAST_MS = 6000;

/** Query keys that live in the URL schema (state.js validates them). */
const URL_FILTER_KEYS = new Set([
  'leg',
  'q',
  'origin',
  'dest',
  'from',
  'to',
  'stops',
  'sort',
  'chip',
  'vanished',
]);

/** Query keys the search form's "More filters" block owns; state.js serialises them. */
const ADVANCED_URL_KEYS = new Set([
  'no_self_transfer',
  'no_mixed_cabin',
  'max_stops',
  'max_duration',
  'depart_from',
  'depart_to',
  'arrive_from',
  'arrive_to',
  'min_price',
  'max_price',
  'since',
]);

/**
 * The filter keys a saved preset captures, and the ONLY keys applying one may touch.
 *
 * `inspect`/`offset`/`view` are deliberately absent: a preset is a saved QUERY, so
 * restoring one must not also reopen an inspector or jump to a page the filters no longer
 * have. The secondary keys mirror `ADVANCED_URL_KEYS` plus the primary filter set, so a
 * preset round-trips through the same URL vocabulary the app already treats as canonical.
 */
const PRESET_URL_KEYS = Object.freeze([
  'leg',
  'trip',
  'q',
  'origin',
  'dest',
  'from',
  'to',
  'stops',
  'sort',
  'chip',
  'vanished',
  'rdate',
  'return_depart_hours',
  ...ADVANCED_URL_KEYS,
]);

/** The preset keys whose stored form is a toggle rather than free text. */
const PRESET_BOOL_KEYS = new Set(['vanished', 'no_self_transfer', 'no_mixed_cabin']);

/** `normaliseFilters` stores toggles as the strings '1'/'0', so read both spellings. */
function presetFlag(raw) {
  return raw === true || raw === 1 || raw === '1' || raw === 'true';
}

/**
 * The legacy hour-window tokens the view's selects emit (`6-12`, `18-24`). They are
 * translated into the canonical `depart_from`/`depart_to` and `arrive_from`/`arrive_to`
 * keys (the return window has its own URL key), so the query is a function of the URL
 * alone — no session-only advanced store survives.
 */
const LEGACY_ADVANCED_KEYS = new Set(['depart_hours', 'arrive_hours', 'return_depart_hours']);

/** The CSV columns, in the order they appear in the file. */
const CSV_COLUMNS = Object.freeze([
  'leg',
  'origin',
  'destination',
  'departure_date',
  'return_date',
  'airline',
  'airline_name',
  'flight_number',
  'stops',
  'duration_min',
  'total_duration_min',
  'departure_at',
  'arrival_at',
  'currency',
  'latest_price',
  'best_price',
  'max_price',
  'prev_delta',
  'prev_delta_pct',
  'net_delta',
  'from_low',
  'at_low',
  'present_in_latest',
  'samples',
  'presence_ratio',
  'buy_signal',
  'booking_url',
  'flight_uid',
]);

const SHORTCUTS = Object.freeze([
  ['/', '聚焦快速搜尋'],
  ['\u2318K / Ctrl+K', '聚焦快速搜尋'],
  ['1 \u2013 7', '切換工作區'],
  ['r', '從本機資料庫重新整理'],
  ['?', '快速鍵說明'],
  ['Esc', '關閉說明，再關閉比較，最後關閉詳細資料'],
]);

/* ------------------------------------------------------------------ */
/* Pure helpers                                                        */
/* ------------------------------------------------------------------ */

/** A finite number, or null. The same total function every other module uses. */
function finite(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Render a UTC ISO stamp as readable text WITH its zone.
 *
 * `fmtClock` would slice `HH:MM` out of this and present a UTC instant as though it were
 * an airport-local wall clock. Every stamp that reaches this function came out of
 * `_to_utc_iso`, so the honest rendering is `YYYY-MM-DD HH:MM` plus `UTC` (or the explicit
 * offset when a legacy row still carries one).
 *
 * @param {*} value
 * @returns {string}
 */
export function stampText(value) {
  if (typeof value !== 'string' || value === '') return EM_DASH;
  const text = value.trim();
  const body = text.length >= 16 ? text.slice(0, 10) + ' ' + text.slice(11, 16) : text;
  const offset = /([+-]\d{2}:\d{2})$/.exec(text);
  if (offset === null) return body + ' UTC';
  return body + ' ' + (offset[1] === '+00:00' ? 'UTC' : offset[1]);
}

/**
 * Turn the view's hour-window token (`6-12`, `18-24`, ...) into the API's `START..END`
 * form. The API validates `0 <= start <= end <= 23`, so `18-24` becomes `18..23` — the
 * obvious spelling `18..24` is a 400. Anything unparseable is dropped rather than sent.
 *
 * @param {*} token
 * @returns {string}
 */
export function hoursRange(token) {
  if (typeof token !== 'string' || token === '') return '';
  const match = /^(\d{1,2})-(\d{1,2})$/.exec(token.trim());
  if (match === null) return '';
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isInteger(start) || !Number.isInteger(end)) return '';
  if (start < 0 || start > 23) return '';
  const cappedEnd = Math.min(23, Math.max(start, end));
  return String(start) + '..' + String(cappedEnd);
}

/** `07:30` -> 7. The API's hour windows carry an hour, not a minute. */
function hourOfClock(value) {
  if (typeof value !== 'string') return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (match === null) return null;
  return Number(match[1]);
}

/** The API's `START..END` window from a pair of `HH:MM` clocks; '' when unusable. */
function clockRange(from, to) {
  const start = hourOfClock(from);
  const end = hourOfClock(to);
  if (start === null && end === null) return '';
  const low = start === null ? 0 : start;
  const high = end === null ? 23 : end;
  if (low > high) return '';
  return String(low) + '..' + String(high);
}

/**
 * The view's legacy window token (`6-12`, `18-24`) as a `HH:MM` pair. The form's
 * end-hour is exclusive in spirit (`18-24` means "through 23"), and 24 is not a clock,
 * so it is clamped to 23:59.
 */
function clockPairFromToken(token) {
  if (typeof token !== 'string' || token === '') return { from: '', to: '' };
  const match = /^(\d{1,2})-(\d{1,2})$/.exec(token.trim());
  if (match === null) return { from: '', to: '' };
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isInteger(start) || !Number.isInteger(end)) return { from: '', to: '' };
  if (start < 0 || start > 23) return { from: '', to: '' };
  const pad = (hour) => String(hour).padStart(2, '0');
  const from = pad(start) + ':00';
  const to = end >= 24 ? '23:59' : pad(Math.max(start, end)) + ':00';
  return { from, to };
}

/** The inverse, for repopulating the view's `HOURS` selects from the URL. */
function clockToken(from, to) {
  const start = hourOfClock(from);
  const end = hourOfClock(to);
  if (start === null && end === null) return '';
  const trimmedTo = typeof to === 'string' ? to.trim() : '';
  const endToken = trimmedTo === '23:59' || end === null ? 24 : end;
  return String(start === null ? 0 : start) + '-' + String(endToken);
}

/** True when a keyboard event landed inside a text field. The suppression rule. */
export function isTypingTarget(node) {
  if (node === null || typeof node !== 'object') return false;
  const tag = typeof node.tagName === 'string' ? node.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'select' || tag === 'textarea') return true;
  if (node.isContentEditable === true) return true;
  if (typeof node.closest === 'function') {
    try {
      return node.closest('[contenteditable="true"]') !== null;
    } catch {
      return false;
    }
  }
  return false;
}

/** A one-line, bounded rendering of any thrown value. */
function describe(error) {
  if (error === null || error === undefined) return '未知錯誤';
  if (typeof error === 'object') {
    const code = typeof error.code === 'string' && error.code !== '' ? error.code : '';
    const message = typeof error.message === 'string' ? error.message : String(error);
    const body = code === '' ? message : code + ': ' + message;
    return body.length > 300 ? body.slice(0, 300) + '\u2026' : body;
  }
  return String(error).slice(0, 300);
}

/** The extra sentence an operator needs for the two failures that are not self-evident. */
function guidance(error) {
  if (error === null || typeof error !== 'object') return '';
  if (error.schemaOutdated === true || error.code === 'schema_outdated') {
    return (
      '資料庫版本比這個版本舊。請先執行一次 `flightsearch plan` 或 ' +
      '`flightsearch scan --dry-run` 完成升級，然後重新載入這個頁面。'
    );
  }
  if (error.code === 'network_error') {
    return '本機伺服器沒有回應。`flightsearch web` 還在執行嗎？';
  }
  if (error.code === 'database_missing') {
    return '設定的資料庫檔案還不存在。請先執行一次有上限的掃描。';
  }
  return '';
}

/** `2h 50m` from a minute count; the drawer and the CSV both report the raw number. */
function shellQuote(value) {
  const text = String(value === null || value === undefined ? '' : value);
  if (/^[A-Za-z0-9_.:@%+=,/-]+$/.test(text)) return text;
  return "'" + text.replace(/'/g, "'\\''") + "'";
}

/** A stable, human label for a row, used by the watchlist strip and toasts. */
function rowLabel(row) {
  if (row === null || typeof row !== 'object') return '';
  const parts = [];
  const carrierName = typeof row.airline_name === 'string' && row.airline_name !== '' ? row.airline_name : '';
  const carrierCode = typeof row.airline === 'string' ? row.airline : '';
  const carrier = airlineName(carrierCode, carrierName, '');
  if (carrier !== '' && carrier !== EM_DASH) parts.push(carrier);
  if (typeof row.flight_number === 'string' && row.flight_number !== '') parts.push(row.flight_number);
  const route = String(row.origin || '') + '\u2192' + String(row.destination || '');
  if (route !== '\u2192') parts.push(route);
  if (typeof row.departure_date === 'string' && row.departure_date !== '') parts.push(row.departure_date);
  return parts.join(' ');
}

/**
 * The `flight` / `return_flight` token the history API filters on: a flight NUMBER
 * (`IT206`), never the `flight_uid`. That endpoint matches stored flight numbers
 * (`_flight_number_predicate`), so a uid matched nothing and "查看此組合歷史" opened an
 * empty page. This mirrors `_normalize_flight_number`: bare digits gain their two-character
 * carrier code, while an already composed token passes through unchanged; a bare number
 * without an airline still identifies the flight on its own leg.
 */
export function comboFlightToken(pick) {
  if (pick === null || typeof pick !== 'object') return '';
  const number = typeof pick.flight_number === 'string' ? pick.flight_number.trim() : '';
  if (number === '') return '';
  const airline = typeof pick.airline === 'string' ? pick.airline.trim() : '';
  const token = number.replace(/\s+/g, '').toUpperCase();
  /* Mirror `_normalize_flight_number`: a bare digits token gains its two-character
   * carrier prefix, while an already-composed token (`IT206`) is left as-is. */
  if (/^\d+$/.test(token)) {
    const code = airline.replace(/\s+/g, '').toUpperCase();
    return /^[A-Z0-9]{2}$/.test(code) ? code + token : token;
  }
  return token;
}

/** The keys whose value differs between two URL states. */
function changedKeys(left, right) {
  const a = left !== null && typeof left === 'object' ? left : {};
  const b = right !== null && typeof right === 'object' ? right : {};
  const keys = new Set(Object.keys(a).concat(Object.keys(b)));
  const out = [];
  for (const key of keys) {
    if (a[key] !== b[key]) out.push(key);
  }
  return out;
}

/**
 * Split a `flight_uid` into the six parts the backend writes
 * (`leg|origin-destination|departure_date|return_date|currency|key`).
 * Used only as a fallback when a uid is not in the already-loaded rows, so a bookmarked
 * `?inspect=` can still open its history.
 */
export function parseUid(uid) {
  if (typeof uid !== 'string' || uid === '') return null;
  const parts = uid.split('|');
  if (parts.length < 6) return null;
  const route = String(parts[1] || '').split('-');
  return {
    leg: parts[0],
    origin: route.length === 2 ? route[0] : '',
    destination: route.length === 2 ? route[1] : '',
    departure_date: parts[2],
    return_date: parts[3] === '' ? null : parts[3],
    currency: parts[4],
  };
}

/**
 * `/api/v1/history/flight` answers one entry per (route, date, currency) UNIT, each with a
 * `flights` array; the history workspace and the inspector both want the FLIGHT DETAIL
 * itself (`identity` / `summary` / `points` / `timeline`), one per curve. Flattening is the
 * shell's job — the view is pure and must not know the envelope. A payload that is already
 * flat (a single flight detail, or `/history/unit?mode=trip`'s unit) passes through.
 *
 * @param {{units?: Array}|null} payload
 * @returns {Array<Object>}
 */
export function flightDetails(payload) {
  const units = payload !== null && typeof payload === 'object' && Array.isArray(payload.units) ? payload.units : [];
  const out = [];
  for (const entry of units) {
    if (entry === null || typeof entry !== 'object') continue;
    if (Array.isArray(entry.flights)) {
      for (const flight of entry.flights) {
        if (flight === null || typeof flight !== 'object') continue;
        const enriched = Object.assign({}, flight);
        if (enriched.unit === undefined && entry.unit !== undefined) enriched.unit = entry.unit;
        if (enriched.unit_batches === undefined && entry.unit_batches !== undefined) {
          enriched.unit_batches = entry.unit_batches;
        }
        out.push(enriched);
      }
      continue;
    }
    if (Array.isArray(entry.points)) out.push(entry);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* API parameter mapping                                               */
/* ------------------------------------------------------------------ */

/**
 * Translate the URL filter set plus the "More filters" values into `/api/v1/flights`
 * parameters. Empty values are dropped by api.js's query builder, so an unset filter never
 * becomes `&leg=`.
 *
 * @param {Object<string, *>} url
 * @param {Object<string, *>} advanced
 * @param {number} offset
 * @param {Array<Object>} legs the configured legs from `/api/v1/meta`
 * @returns {Object<string, *>}
 */
export function searchParams(url, advanced, offset, legs) {
  const filters = url !== null && typeof url === 'object' ? url : {};
  const extra = advanced !== null && typeof advanced === 'object' ? advanced : {};
  const config = Array.isArray(legs) ? legs : [];
  const selected = config.find((leg) => leg && leg.name === filters.leg) || null;

  const params = {
    leg: filters.leg || '',
    q: filters.q || '',
    origin: filters.origin || '',
    destination: filters.dest || '',
    from: filters.from || '',
    to: filters.to || '',
    max_stops: filters.stops === undefined || filters.stops === null ? '' : filters.stops,
    include_vanished: filters.vanished === true ? 1 : '',
    sort: API_SORTS[filters.sort] || '',
    limit: PAGE_SIZE,
    offset: Number(offset) > 0 ? Math.trunc(Number(offset)) : '',
  };

  /* `return_date` is only legal on a ROUND_TRIP leg: `_guard_one_way` answers 400 for it
   * on a one-way leg, so it is sent only when meta says the selected leg is a round trip.
   * With "All legs" selected there is no single trip type to honour, so it is not sent. */
  if (filters.rdate !== '' && selected !== null && selected.trip === 'ROUND_TRIP') {
    params.return_date = filters.rdate;
  }

  const chip = typeof filters.chip === 'string' ? filters.chip : '';
  if (chip === 'low') params.at_low = 1;
  else if (chip === 'drops') params.drops = 1;
  else if (chip === 'nonstop') params.max_stops = 0;
  else if (chip === 'fresh') params.since = '24h';

  const depart = hoursRange(extra.depart_hours);
  if (depart !== '') params.depart_hours = depart;
  const arrive = hoursRange(extra.arrive_hours);
  if (arrive !== '') params.arrive_hours = arrive;
  const returnDepart = hoursRange(extra.return_depart_hours);
  const isOneWaySelected = selected !== null && selected.trip === 'ONE_WAY';
  if (returnDepart !== '' && !isOneWaySelected) params.return_depart_hours = returnDepart;

  /* The canonical URL spelling of a clock window wins over the legacy token: the token
   * is only what the view's select still emits, and it is derived from these. */
  const departWindow = clockRange(extra.depart_from, extra.depart_to);
  if (departWindow !== '') params.depart_hours = departWindow;
  const arriveWindow = clockRange(extra.arrive_from, extra.arrive_to);
  if (arriveWindow !== '') params.arrive_hours = arriveWindow;

  const duration = finite(extra.max_duration);
  if (duration !== null && duration >= 1) params.max_duration = Math.round(duration);
  const minPrice = finite(extra.min_price);
  if (minPrice !== null && minPrice >= 0) params.min_price = minPrice;
  const maxPrice = finite(extra.max_price);
  if (maxPrice !== null && maxPrice >= 0) params.max_price = maxPrice;

  /* Two places can cap stops (the filter-bar select and "More filters"); the stricter
   * one is the query, so they compose with min() rather than overwriting each other. */
  const advancedStops = finite(extra.max_stops);
  if (advancedStops !== null && advancedStops >= 0) {
    const chosen = Math.round(advancedStops);
    const existing = finite(params.max_stops);
    params.max_stops = existing === null ? chosen : Math.min(existing, chosen);
  }

  if (typeof extra.since === 'string' && extra.since !== '') params.since = extra.since;
  if (extra.no_self_transfer === true) params.no_self_transfer = 1;
  if (extra.no_mixed_cabin === true) params.no_mixed_cabin = 1;

  return params;
}

/**
 * Translate a URL state snapshot into `/api/v1/plans` query parameters.
 *
 * At most one scope (`plan`, `trip`, `leg`) is sent; a `ONE_WAY` leg carried over from
 * the Search workspace is omitted because only `ROUND_TRIP` legs can back a plan.
 */
export function plansParams(url, legs) {
  const source = url !== null && typeof url === 'object' ? url : {};
  const legList = Array.isArray(legs) ? legs : [];
  const params = {};

  if (typeof source.plan === 'string' && source.plan !== '') {
    params.plan = source.plan;
  } else if (typeof source.trip === 'string' && source.trip !== '') {
    params.trip = source.trip;
  } else if (typeof source.leg === 'string' && source.leg !== '') {
    const matched = legList.find((entry) => entry && entry.name === source.leg) || null;
    if (legList.length === 0 || (matched !== null && matched.trip === 'ROUND_TRIP')) {
      params.leg = source.leg;
    }
  }

  if (typeof source.dw === 'string' && source.dw !== '') params.depart_weekdays = source.dw;
  if (typeof source.rw === 'string' && source.rw !== '') params.return_weekdays = source.rw;

  const nightsRaw = typeof source.nights === 'string' ? source.nights.trim().toUpperCase() : '';
  if (nightsRaw === 'ANY') {
    params.min_nights = 0;
    params.max_nights = 3650;
  } else if (nightsRaw !== '') {
    const range = /^(\d+)-(\d+)$/.exec(nightsRaw);
    if (range !== null) {
      params.min_nights = Number(range[1]);
      params.max_nights = Number(range[2]);
    } else if (/^\d+$/.test(nightsRaw)) {
      const exact = Number(nightsRaw);
      params.min_nights = exact;
      params.max_nights = exact;
    }
  }

  const outboundWindow = clockRange(source.depart_from, source.depart_to);
  if (outboundWindow !== '') params.outbound_depart_hours = outboundWindow;
  const returnWindow = hoursRange(source.return_depart_hours);
  if (returnWindow !== '') params.return_depart_hours = returnWindow;

  if (source.max_stops !== undefined && source.max_stops !== null && String(source.max_stops) !== '') {
    params.max_stops = String(source.max_stops);
  }
  if (source.target_price !== undefined && source.target_price !== null && String(source.target_price) !== '') {
    params.target_price = String(source.target_price);
  }
  if (typeof source.psort === 'string' && source.psort !== '') params.sort = source.psort;
  if (typeof source.slot === 'string' && source.slot !== '') params.slot = source.slot;
  if (typeof source.exclude_airline === 'string' && source.exclude_airline !== '') {
    params.exclude_airline = source.exclude_airline;
  }
  return params;
}

/* ------------------------------------------------------------------ */
/* The shell                                                          */
/* ------------------------------------------------------------------ */

function isStaticSnapshot(win) {
  return Boolean(
    win &&
      typeof win === 'object' &&
      win.__FLIGHTSEARCH_STATIC__ &&
      win.__FLIGHTSEARCH_STATIC__.active === true,
  );
}

/**
 * Build the shell over a document. Split out of `boot()` so a harness can supply a stub
 * document and a stub API without touching a browser.
 *
 * @param {{root?: Element, document?: Document, window?: Object, api?: Object,
 *          url?: Object<string, *>}} [options]
 * @returns {Object}
 */
export function createShell(options) {
  const settings = options !== null && typeof options === 'object' ? options : {};
  const doc = settings.document || globalThis.document;
  const win = settings.window || globalThis.window || globalThis;
  const api = settings.api || createApi({});
  const store = state.createStore({ url: settings.url || state.currentUrlState() });

  const ui = {
    /** Cached API payload per workspace, so a pure-UI toggle repaints without a fetch. */
    cache: { overview: null, plans: null, search: null, matrix: null, history: null, watchlist: null, system: null },
    /** The URL the current paint was built from; a diff drives the reload decision. */
    paintedUrl: null,
    /** Pagination offset. Not in the URL schema, so it is session-only. */
    offset: 0,
    density: state.getDensity(),
    metric: 'latest',
    currency: '',
    moversWindow: 'prev',
    planSelectedOut: '',
    planSelectedRet: '',
    planSelectedRt: '',
    planReturnAirport: '',
    /** Per-slot custom ticket selections so a plan card remembers chosen flights even when collapsed. */
    planSelections: {},
    /** A slot key to reveal once the next plans render has landed; consumed per render. */
    pendingPlanAnchor: '',
    historyMode: 'absolute',
    historySelected: {},
    historyOutbound: '',
    historyReturnFlight: '',
    historyUnitIndex: 0,
    drawerShowUnitMin: true,
    compareRows: [],
    compareNotice: '',
    compareOpen: false,
    meta: null,
    metaEnvelope: null,
    inspector: null,
    inspectorPending: '',
    inspectorGaps: false,
    trigger: null,
    routeToken: 0,
    routeController: null,
    inspectorToken: 0,
    inspectorController: null,
    toastTimer: 0,
    helpOpen: false,
    nodes: {},
  };

  /* ---------------------------------------------------------------- */
  /* Mount points                                                      */
  /* ---------------------------------------------------------------- */

  const RENDERERS = {
    overview: renderOverview,
    plans: renderPlans,
    search: renderSearch,
    matrix: renderMatrix,
    history: renderHistory,
    watchlist: renderWatchlist,
    system: renderSystem,
  };

  function mountPoint(id) {
    const existing = doc.getElementById ? doc.getElementById(id) : null;
    if (existing) return existing;
    const node = el('div', { id });
    const app = (doc.getElementById ? doc.getElementById('app') : null) || doc.body;
    if (app) app.appendChild(node);
    return node;
  }

  function collectNodes() {
    ui.nodes.main = mountPoint('main');
    ui.nodes.topbar = mountPoint('topbar-inner');
    ui.nodes.tabs = mountPoint('tabs-inner');
    ui.nodes.drawer = mountPoint('drawer-mount');
    ui.nodes.tray = mountPoint('tray-mount');
    ui.nodes.modal = mountPoint('modal-mount');
    ui.nodes.toast = mountPoint('toast');
  }

  /* ---------------------------------------------------------------- */
  /* Toast                                                             */
  /* ---------------------------------------------------------------- */

  function hideToast() {
    if (ui.toastTimer) {
      win.clearTimeout(ui.toastTimer);
      ui.toastTimer = 0;
    }
    if (ui.nodes.toast) ui.nodes.toast.setAttribute('class', 'toast');
  }

  /**
   * Show one message. `schema_outdated` and a refused fifth pin both arrive here, which is
   * why the tone is a parameter: a cap is a warning, a 503 is an error.
   */
  function toast(message, tone) {
    const node = ui.nodes.toast;
    if (!node) return;
    const text = typeof message === 'string' && message !== '' ? message : '發生錯誤。';
    const kind = tone === 'error' || tone === 'warn' || tone === 'success' ? tone : 'info';
    clear(node);
    node.appendChild(el('span', { class: 'toast__msg' }, text));
    node.appendChild(
      el(
        'button',
        {
          class: 'btn btn--sm btn--ghost toast__close',
          type: 'button',
          'aria-label': '關閉這則訊息',
          on: { click: hideToast },
        },
        '\u00d7',
      ),
    );
    node.setAttribute('class', 'toast toast--' + kind + ' is-visible');
    if (ui.toastTimer) win.clearTimeout(ui.toastTimer);
    ui.toastTimer = win.setTimeout(hideToast, TOAST_MS);
  }

  /* ---------------------------------------------------------------- */
  /* URL state                                                         */
  /* ---------------------------------------------------------------- */

  function currentUrl() {
    return store.get('url') || Object.assign({}, state.DEFAULT_URL_STATE);
  }

  function filtersOf(url) {
    const source = url !== null && typeof url === 'object' ? url : {};
    return {
      leg: source.leg || '',
      q: source.q || '',
      origin: source.origin || '',
      dest: source.dest || '',
      from: source.from || '',
      to: source.to || '',
      stops: source.stops || '',
      sort: source.sort || '',
      chip: source.chip || '',
      vanished: source.vanished === true,
      rdate: source.rdate || '',
    };
  }

  /**
   * The "More filters" values, derived from the URL alone.
   *
   * `ui.advanced` used to be a hidden second source of truth: an unchecked box emitted
   * nothing, so its previous value stayed applied, and Back/Forward could restore a URL
   * that disagreed with the query. The canonical keys are serialised by state.js, so this
   * function IS the advanced filter set; the legacy hour tokens are derived back into the
   * shape views/search.js reads.
   */
  function advancedFor(url) {
    const source = url !== null && typeof url === 'object' ? url : {};
    const extra = {};
    if (source.no_self_transfer === true) extra.no_self_transfer = true;
    if (source.no_mixed_cabin === true) extra.no_mixed_cabin = true;
    if (source.max_stops !== '') extra.max_stops = source.max_stops;
    if (source.max_duration !== '') extra.max_duration = source.max_duration;
    if (source.min_price !== '') extra.min_price = source.min_price;
    if (source.max_price !== '') extra.max_price = source.max_price;
    if (source.since !== '') extra.since = source.since;
    if (source.depart_from !== '' || source.depart_to !== '') {
      extra.depart_from = source.depart_from;
      extra.depart_to = source.depart_to;
      extra.depart_hours = clockToken(source.depart_from, source.depart_to);
    }
    if (source.arrive_from !== '' || source.arrive_to !== '') {
      extra.arrive_from = source.arrive_from;
      extra.arrive_to = source.arrive_to;
      extra.arrive_hours = clockToken(source.arrive_from, source.arrive_to);
    }
    if (source.return_depart_hours !== '') extra.return_depart_hours = source.return_depart_hours;
    return extra;
  }

  /**
   * Write a URL patch and serialise it. `mode` chooses push (a new place) versus replace
   * (a keystroke), and the location bar is written BEFORE the store notifies, so anything
   * that reads `location.href` during the resulting fetch already sees the new URL.
   */
  function setUrl(patch, mode) {
    const next = Object.assign({}, currentUrl(), patch && typeof patch === 'object' ? patch : {});
    if (state.deepEqual(next, currentUrl())) return false;
    if (mode === 'push') state.pushUrl(next);
    else state.replaceUrl(next);
    store.set('url', next);
    return true;
  }

  function go(view) {
    const target = TAB_IDS.includes(view) ? view : 'overview';
    if (currentUrl().view === target) return;
    ui.offset = 0;
    setUrl({ view: target, inspect: '' }, 'push');
  }

  /* ---------------------------------------------------------------- */
  /* Chrome                                                            */
  /* ---------------------------------------------------------------- */

  function updateMetaLine() {
    const node = ui.nodes.meta;
    if (!node) return;
    clear(node);
    const meta = ui.meta;
    if (meta === null || typeof meta !== 'object') {
      node.appendChild(el('span', { class: 'tiny muted' }, '正在讀取本機資料庫\u2026'));
      return;
    }
    if (meta.database_missing === true) {
      node.appendChild(el('span', { class: 'badge badge--stale' }, '沒有資料庫'));
    } else if (typeof meta.last_captured_at === 'string' && meta.last_captured_at !== '') {
      /* UTC, so stampText — never fmtClock. */
      node.appendChild(
        el('span', { class: 'tiny muted nowrap' }, '上次抓取 ' + stampText(meta.last_captured_at)),
      );
    } else {
      node.appendChild(el('span', { class: 'tiny muted nowrap' }, '尚未抓取'));
    }
    const staticInfo =
      win && typeof win === 'object' && win.__FLIGHTSEARCH_STATIC__
        ? win.__FLIGHTSEARCH_STATIC__
        : null;
    const commitAt =
      typeof meta.last_commit_at === 'string' && meta.last_commit_at !== ''
        ? meta.last_commit_at
        : staticInfo && typeof staticInfo.lastCommitAt === 'string' && staticInfo.lastCommitAt !== ''
          ? staticInfo.lastCommitAt
          : '';
    const commitSha =
      typeof meta.last_commit_sha === 'string' && meta.last_commit_sha !== ''
        ? meta.last_commit_sha
        : staticInfo && typeof staticInfo.lastCommitSha === 'string' && staticInfo.lastCommitSha !== ''
          ? staticInfo.lastCommitSha
          : '';
    if (commitAt !== '') {
      const commitLabel =
        '上次提交 ' + stampText(commitAt) + (commitSha !== '' ? ' (' + commitSha + ')' : '');
      node.appendChild(el('span', { class: 'tiny muted nowrap' }, commitLabel));
    }
    const legs = Array.isArray(meta.legs) ? meta.legs.length : 0;
    const trips = Array.isArray(meta.trips) ? meta.trips.length : 0;
    const plans = Array.isArray(meta.plans) ? meta.plans.length : 0;
    const countsText =
      plans > 0
        ? legs + ' 個航段 \u00b7 ' + trips + ' 個行程 \u00b7 ' + plans + ' 個方案'
        : legs + ' 個航段 \u00b7 ' + trips + ' 個行程';
    node.appendChild(el('span', { class: 'tiny muted nowrap' }, countsText));
    if (typeof meta.schema_version === 'number') {
      node.appendChild(el('span', { class: 'tiny muted nowrap' }, '結構版本 v' + meta.schema_version));
    }
  }

  function updateTabs() {
    const url = currentUrl();
    const inner = ui.nodes.tabs;
    if (!inner) return;
    const nodes = typeof inner.querySelectorAll === 'function' ? inner.querySelectorAll('[role="tab"]') : [];
    for (const node of nodes) {
      const current = node.dataset && node.dataset.view === url.view;
      node.setAttribute('aria-selected', current ? 'true' : 'false');
      node.setAttribute('tabindex', current ? '0' : '-1');
    }
    if (ui.nodes.main) ui.nodes.main.setAttribute('aria-labelledby', 'tab-' + url.view);
  }

  function setCount(node, count) {
    if (!node) return;
    const text = Number.isFinite(count) ? String(count) : '0';
    const badge = node.querySelector ? node.querySelector('.chip__count') : null;
    if (badge) badge.textContent = text;
  }

  function syncChrome() {
    updateTabs();
    updateMetaLine();
    const compareCount = state.loadCompare().length;
    const watchCount = state.watchlistEntries().length;
    if (ui.nodes.compareButton) ui.nodes.compareButton.setAttribute('aria-label', '比較 ' + compareCount + ' 個已釘選航班');
    if (ui.nodes.watchButton) ui.nodes.watchButton.setAttribute('aria-label', '關注清單：' + watchCount + ' 個已收藏航班');
    setCount(ui.nodes.compareButton, compareCount);
    setCount(ui.nodes.watchButton, watchCount);
    if (ui.nodes.themeButton) {
      const theme = state.getTheme();
      ui.nodes.themeButton.textContent = '主題：' + themeLabel(theme);
      ui.nodes.themeButton.setAttribute('aria-label', '主題：' + themeLabel(theme) + '（點擊切換）');
    }
  }

  function buildTopbar() {
    const bar = ui.nodes.topbar;
    if (!bar) return;
    clear(bar);

    bar.appendChild(
      el(
        'span',
        { class: 'brand' },
        el('span', { class: 'brand__mark', 'aria-hidden': 'true' }, 'FS'),
        el('span', { class: 'brand__name' }, '航班票價台'),
      ),
    );
    bar.appendChild(
      el(
        'span',
        { class: 'readonly-badge' },
        isStaticSnapshot(win) ? '靜態快照' : '本機唯讀',
      ),
    );
    ui.nodes.meta = el('span', { class: 'topbar__meta', id: 'topbar-meta' });
    bar.appendChild(ui.nodes.meta);
    bar.appendChild(el('span', { class: 'topbar__spacer' }));

    const search = el('input', {
      class: 'input',
      type: 'search',
      id: 'quick-search',
      name: 'quick-search',
      'aria-label': '快速搜尋：航班號碼、航空公司、機場或轉機點',
      placeholder: '快速搜尋  /',
      maxlength: '200',
      autocomplete: 'off',
      spellcheck: 'false',
      style: { width: '240px' },
      on: { keydown: onQuickSearchKey, search: runQuickSearch },
    });
    ui.nodes.quickSearch = search;
    bar.appendChild(el('label', { class: 'topbar__meta' }, el('span', { class: 'sr-only' }, '快速搜尋'), search));

    const actions = el('div', { class: 'topbar__actions' });

    const compareButton = el(
      'button',
      {
        class: 'btn btn--sm btn--ghost',
        type: 'button',
        'aria-label': '開啟並排比較',
        on: { click: openCompare },
      },
      '\u21c4 比較 ',
      el('span', { class: 'chip__count' }, '0'),
    );
    ui.nodes.compareButton = compareButton;
    actions.appendChild(compareButton);

    const watchButton = el(
      'button',
      {
        class: 'btn btn--sm btn--ghost',
        type: 'button',
        'aria-label': '顯示關注清單',
        on: {
          click: () => {
            ui.offset = 0;
            setUrl({ view: 'search', chip: 'starred', inspect: '' }, 'push');
          },
        },
      },
      '\u2605 關注清單 ',
      el('span', { class: 'chip__count' }, '0'),
    );
    ui.nodes.watchButton = watchButton;
    actions.appendChild(watchButton);

    actions.appendChild(
      el(
        'button',
        {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          'aria-label': isStaticSnapshot(win) ? '重新載入靜態快照資料' : '從本機資料庫重新整理',
          on: { click: refresh },
        },
        '\u21bb 重新整理',
      ),
    );

    ui.nodes.themeButton = el(
      'button',
      {
        class: 'btn btn--sm btn--ghost',
        type: 'button',
        on: { click: cycleTheme },
      },
      '主題：系統',
    );
    actions.appendChild(ui.nodes.themeButton);
    bar.appendChild(actions);
  }

  function buildTabs() {
    const inner = ui.nodes.tabs;
    if (!inner) return;
    clear(inner);
    for (const tab of TABS) {
      inner.appendChild(
        el(
          'button',
          {
            class: 'tab',
            type: 'button',
            role: 'tab',
            id: 'tab-' + tab.id,
            'aria-selected': 'false',
            'aria-controls': 'main',
            tabindex: '-1',
            dataset: { view: tab.id },
            on: { click: () => go(tab.id) },
          },
          tab.label,
          el('span', { class: 'tab__key', 'aria-hidden': 'true' }, tab.key),
        ),
      );
    }
  }

  /* ---------------------------------------------------------------- */
  /* Theme, refresh, shortcuts                                         */
  /* ---------------------------------------------------------------- */

  function cycleTheme() {
    const order = state.THEMES;
    const now = state.getTheme();
    const next = order[(order.indexOf(now) + 1) % order.length];
    state.setTheme(next);
    state.applyTheme(next);
    syncChrome();
  }

  function refresh() {
    if (api.cancelAll) api.cancelAll();
    return refreshRoute();
  }

  function focusQuickSearch() {
    const node = ui.nodes.quickSearch || (doc.getElementById ? doc.getElementById('quick-search') : null);
    if (!node || typeof node.focus !== 'function') return;
    node.focus();
    if (typeof node.select === 'function') node.select();
  }

  function onQuickSearchKey(event) {
    if (event && event.key === 'Enter') {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      runQuickSearch();
    }
  }

  function runQuickSearch() {
    const node = ui.nodes.quickSearch;
    const value = node && typeof node.value === 'string' ? node.value.trim() : '';
    ui.offset = 0;
    setUrl({ view: 'search', q: value, inspect: '' }, 'push');
    if (node && typeof node.blur === 'function') node.blur();
  }

  function consume(event) {
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof event.stopPropagation === 'function') event.stopPropagation();
  }

  function onKeyDown(event) {
    if (!event || typeof event.key !== 'string') return;
    const key = event.key;

    if (key === 'Escape') {
      if (ui.helpOpen) {
        consume(event);
        closeHelp();
        return;
      }
      if (ui.compareOpen) {
        consume(event);
        ui.compareOpen = false;
        syncTray();
        return;
      }
      if (currentUrl().inspect) {
        consume(event);
        closeInspector('escape');
        return;
      }
      return;
    }

    /* The suppression rule. Checked before ANY shortcut, including Cmd+K: the contract
     * says a shortcut must never fire while the focus is in a field. */
    if (isTypingTarget(event.target)) return;
    if (event.altKey === true) return;

    if (event.metaKey === true || event.ctrlKey === true) {
      if (key === 'k' || key === 'K') {
        consume(event);
        focusQuickSearch();
      }
      return;
    }

    if (key === '/') {
      consume(event);
      focusQuickSearch();
      return;
    }
    if (key === '?') {
      consume(event);
      openHelp();
      return;
    }
    if (key === 'r' || key === 'R') {
      consume(event);
      refresh();
      return;
    }
    const tab = TABS.find((entry) => entry.key === key);
    if (tab !== undefined) {
      consume(event);
      go(tab.id);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Shortcut sheet                                                    */
  /* ---------------------------------------------------------------- */

  function closeHelp() {
    ui.helpOpen = false;
    if (ui.nodes.modal) clear(ui.nodes.modal);
  }

  function openHelp() {
    const mount = ui.nodes.modal;
    if (!mount) return;
    ui.helpOpen = true;
    clear(mount);
    const rows = SHORTCUTS.map((pair) =>
      el(
        'div',
        { class: 'row row--between' },
        el('span', { class: 'small' }, pair[1]),
        el('span', { class: 'kbd' }, pair[0]),
      ),
    );
    const dialog = el(
      'div',
      {
        class: 'drawer is-open',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'shortcut-title',
        tabindex: '-1',
      },
      el(
        'div',
        { class: 'drawer__panel' },
        el(
          'header',
          { class: 'drawer__head' },
          el(
            'span',
            { class: 'stack stack--tight' },
            el('h2', { class: 'drawer__title', id: 'shortcut-title' }, '鍵盤快速鍵'),
            el('p', { class: 'drawer__sub' }, '在輸入欄位中輸入時，所有快速鍵都會停用。'),
          ),
          el(
            'button',
            {
              class: 'btn btn--icon btn--ghost drawer__close',
              type: 'button',
              'aria-label': '關閉快速鍵說明',
              dataset: { shortcutInitial: 'true' },
              on: { click: closeHelp },
            },
            '\u00d7',
          ),
        ),
        el('div', { class: 'drawer__body' }, el('div', { class: 'stack stack--tight' }, rows)),
      ),
    );
    const overlay = el(
      'div',
      {
        class: 'overlay is-open',
        dataset: { shortcutOverlay: 'true' },
        on: {
          click: (event) => {
            if (event && event.target === event.currentTarget) closeHelp();
          },
        },
      },
      dialog,
    );
    mount.appendChild(overlay);
    const first = overlay.querySelector ? overlay.querySelector('[data-shortcut-initial]') : null;
    if (first && typeof first.focus === 'function') first.focus();
  }

  /* ---------------------------------------------------------------- */
  /* Route rendering                                                   */
  /* ---------------------------------------------------------------- */

  function setBusy(busy) {
    if (ui.nodes.main) ui.nodes.main.setAttribute('aria-busy', busy ? 'true' : 'false');
  }

  function routeNote(view, url) {
    if (view !== 'search') return null;
    const notes = [];
    if (url.chip === 'starred') {
      notes.push(
        '已收藏篩選：本機 API 會逐一解析你釘選的航班編號，期間忽略其他篩選條件，' +
          '因此這份清單就是你完整的關注清單。' +
          '清除 \u2605 篩選項即可恢復一般篩選。',
      );
    }
    if (url.rdate !== '') {
      const selLeg = url.leg ? legByName(url.leg) : null;
      if (selLeg === null || selLeg.trip === 'ROUND_TRIP') {
        notes.push('已縮小至回程日期 ' + url.rdate + '（僅限來回航段）。');
      }
    }
    if (notes.length === 0) return null;
    return el(
      'div',
      { class: 'banner banner--info' },
      el('span', { class: 'small' }, notes.join(' ')),
    );
  }

  function renderView(view, props) {
    const main = ui.nodes.main;
    if (!main) return;
    const renderer = RENDERERS[view] || renderOverview;
    clear(main);
    const note = routeNote(view, currentUrl());
    if (note !== null) main.appendChild(note);
    main.appendChild(renderer(props));
    ui.paintedUrl = currentUrl();
    /* A bar click queues a slot to reveal; consume it ONCE, after the tree exists, so the
     * jump lands on the card this render produced rather than the one the click replaced. */
    const anchor = ui.pendingPlanAnchor;
    ui.pendingPlanAnchor = '';
    if (view === 'plans' && anchor !== '') revealPlanCard(anchor);
  }

  /* ---------------------------------------------------------------- */
  /* Reveal (scroll) targets                                           */
  /* ---------------------------------------------------------------- */

  /** Bring a node into view and hand it keyboard focus; a no-op when there is no DOM. */
  function revealNode(node) {
    if (!node) return false;
    if (typeof node.scrollIntoView === 'function') {
      /* `scroll-behavior` in CSS does not override the options object, so the reduced-motion
       * preference has to be read here or a vestibular-sensitive user still gets the glide. */
      const reduced =
        win && typeof win.matchMedia === 'function'
          ? win.matchMedia('(prefers-reduced-motion: reduce)')
          : null;
      const behavior = reduced && reduced.matches === true ? 'auto' : 'smooth';
      node.scrollIntoView({ behavior, block: 'start' });
    }
    if (typeof node.focus === 'function') node.focus({ preventScroll: true });
    return true;
  }

  /**
   * The plans card for one slot, found by `data-plan-card` rather than by building a CSS
   * selector out of the slot key: `2027-05-01..2027-05-09` is fine in a quoted attribute
   * selector but a key carrying quotes or brackets would break one, and the view and the
   * shell must agree on a single spelling of the anchor.
   */
  function planCardNode(slotKey) {
    if (!doc || typeof doc.querySelectorAll !== 'function') return null;
    const nodes = doc.querySelectorAll('[data-plan-card]');
    for (const node of nodes) {
      if (node && typeof node.getAttribute === 'function' && node.getAttribute('data-plan-card') === slotKey) {
        return node;
      }
    }
    return null;
  }

  function revealPlanCard(slotKey) {
    return revealNode(planCardNode(slotKey));
  }

  function revealPlanChart() {
    if (!doc || typeof doc.querySelector !== 'function') return false;
    return revealNode(doc.querySelector('[data-plan-chart]'));
  }

  function renderRouteError(view, error) {
    const main = ui.nodes.main;
    if (!main) return;
    /* A queued reveal must not survive a failed route: the card it names was never built,
     * and the next unrelated plans render would otherwise scroll to it uninvited. */
    ui.pendingPlanAnchor = '';
    clear(main);
    const hint = guidance(error);
    main.appendChild(
      el(
        'section',
        { class: 'view', 'aria-labelledby': 'view-error' },
        el(
          'header',
          { class: 'view__head' },
          el(
            'div',
            { class: 'stack stack--tight' },
            el('h2', { class: 'view__title', id: 'view-error' }, '這個工作區無法載入'),
            el('p', { class: 'view__sub' }, '「' + tabLabel(view) + '」工作區向本機 API 請求時發生錯誤。'),
          ),
        ),
        el(
          'div',
          { class: 'banner banner--error' },
          el(
            'span',
            { class: 'stack stack--tight' },
            el('span', { class: 'small strong' }, describe(error)),
            hint === '' ? null : el('span', { class: 'tiny muted' }, hint),
          ),
          el(
            'button',
            { class: 'btn btn--sm', type: 'button', on: { click: refresh } },
            '重試',
          ),
        ),
      ),
    );
    ui.paintedUrl = currentUrl();
  }

  /* ---------------------------------------------------------------- */
  /* Payload loaders                                                   */
  /* ---------------------------------------------------------------- */

  async function ensureMeta(signal) {
    if (ui.meta !== null && Array.isArray(ui.meta.legs)) return ui.meta;
    const { data, meta } = await api.meta({ signal });
    ui.meta = data;
    ui.metaEnvelope = meta;
    updateMetaLine();
    return data;
  }

  function legsOf() {
    return ui.meta !== null && Array.isArray(ui.meta.legs) ? ui.meta.legs : [];
  }

  function legByName(name) {
    const wanted = typeof name === 'string' ? name : '';
    return legsOf().find((leg) => leg && leg.name === wanted) || null;
  }

  function firstLegName() {
    const legs = legsOf();
    return legs.length > 0 && legs[0] && typeof legs[0].name === 'string' ? legs[0].name : '';
  }

  function tripsOf() {
    return ui.meta !== null && Array.isArray(ui.meta.trips) ? ui.meta.trips : [];
  }

  function firstTripName() {
    const trips = tripsOf();
    return trips.length > 0 && trips[0] && typeof trips[0].name === 'string' ? trips[0].name : '';
  }

  function plansOf() {
    return ui.meta !== null && Array.isArray(ui.meta.plans) ? ui.meta.plans : [];
  }

  function planScopePatchForTrip(tripName) {
    const target = typeof tripName === 'string' ? tripName : '';
    const matched = plansOf().find((entry) => entry && entry.trip === target) || null;
    if (matched !== null && typeof matched.name === 'string' && matched.name !== '') {
      return { plan: matched.name, trip: '', leg: '' };
    }
    return { plan: '', trip: target, leg: '' };
  }

  async function fetchRowsByUid(uids, signal) {
    const list = Array.isArray(uids) ? uids.filter((uid) => typeof uid === 'string' && uid !== '') : [];
    if (list.length === 0) return { rows: [], missing: [], envelope: {} };
    const { data, meta } = await api.flights({ flight_uid: list }, { signal });
    return {
      rows: Array.isArray(data.rows) ? data.rows : [],
      missing: Array.isArray(data.missing_uids) ? data.missing_uids : [],
      envelope: meta,
      currencies: Array.isArray(data.currencies) ? data.currencies : [],
      databaseMissing: data.database_missing === true,
    };
  }

  async function loadOverview(url, signal) {
    const meta = await ensureMeta(signal);
    const [overview, status] = await Promise.all([api.overview({ signal }), api.status({ signal })]);
    ui.status = status.data;
    let overviewData = overview.data;
    if (ui.moversWindow === 'net' && typeof api.movers === 'function' && overviewData && typeof overviewData === 'object') {
      const [dropsRes, jumpsRes] = await Promise.all([
        api.movers({ direction: 'drops', window: 'net', limit: 5 }, { signal }),
        api.movers({ direction: 'jumps', window: 'net', limit: 5 }, { signal }),
      ]);
      overviewData = Object.assign({}, overviewData, {
        top_drops: dropsRes && dropsRes.data && Array.isArray(dropsRes.data.rows) ? dropsRes.data.rows : [],
        top_jumps: jumpsRes && jumpsRes.data && Array.isArray(jumpsRes.data.rows) ? jumpsRes.data.rows : [],
      });
    }
    const entries = state.watchlistEntries();
    let rows = [];
    let missing = [];
    if (entries.length > 0) {
      const resolved = await fetchRowsByUid(
        entries.map((entry) => entry.uid),
        signal,
      );
      rows = resolved.rows;
      missing = resolved.missing;
    }
    const byUid = new Map();
    for (const row of rows) {
      if (row && typeof row.flight_uid === 'string') byUid.set(row.flight_uid, row);
    }
    const watchlist = entries.map((entry) => {
      const row = byUid.get(entry.uid) || null;
      const current = row === null ? null : finite(row.latest_price);
      const delta = state.watchlistDelta(entry, current);
      return {
        uid: entry.uid,
        label:
          (typeof entry.label === 'string' && entry.label !== '' ? entry.label : '') ||
          rowLabel(row || {}) ||
          entry.uid,
        currency: row !== null && typeof row.currency === 'string' ? row.currency : entry.currency,
        current,
        delta: delta.delta,
        missing: row === null,
      };
    });
    return {
      overview: overviewData,
      meta,
      status: status.data,
      watchlist,
      missingWatchlist: missing,
      moversWindow: ui.moversWindow,
      on: {
        inspect: (uid, trigger) => openInspector(uid, { trigger: trigger || doc.activeElement || null }),
        unstar: (uid) => toggleStar(uid),
        moversWindow: (windowName) => {
          const next = windowName === 'net' ? 'net' : 'prev';
          if (ui.moversWindow === next) return;
          ui.moversWindow = next;
          refreshRoute();
        },
        openPlan: (row) => {
          const tripName = row && typeof row.trip === 'string' ? row.trip : firstTripName();
          const d = row && typeof row.departure_date === 'string' ? row.departure_date : '';
          const r = row && typeof row.return_date === 'string' ? row.return_date : '';
          ui.offset = 0;
          ui.planSelectedOut = '';
          ui.planSelectedRet = '';
          ui.planSelectedRt = '';
          ui.planReturnAirport = '';
          ui.planSelections = {};
          setUrl(
            Object.assign(
              { view: 'plans', slot: d && r ? d + '..' + r : '', inspect: '' },
              tripName !== '' ? planScopePatchForTrip(tripName) : {},
            ),
            'push',
          );
        },
        openTrip: (row) => {
          const tripName = row && typeof row.trip === 'string' ? row.trip : firstTripName();
          const d = row && typeof row.departure_date === 'string' ? row.departure_date : '';
          const r = row && typeof row.return_date === 'string' ? row.return_date : '';
          setUrl({ view: 'history', hmode: 'trip', trip: tripName, date: d, rdate: r, inspect: '' }, 'push');
        },
        acknowledge: (uid, price) => {
          const updated = state.acknowledgePrice(uid, price);
          if (updated === null) {
            /* A vanished row passes `current: null`. That is a REFUSAL from the store
             * (it never writes a null baseline), so it must not be reported as success. */
            if (finite(price) === null) {
              toast(
                '這個航班目前沒有價格，因此沒有可記錄的基準價。未做任何變更。',
                'warn',
              );
            } else {
              toast('這個航班已不在你的關注清單中。', 'warn');
            }
            return;
          }
          toast('基準價已更新 \u2014 價差現在從這個價格開始計算。', 'success');
          syncChrome();
          refreshRoute();
        },
      },
    };
  }

  async function loadSearch(url, signal) {
    const meta = await ensureMeta(signal);
    const filters = filtersOf(url);
    const legs = legsOf();

    if (filters.chip === 'starred') {
      /* Handoff 3: resolve the pinned uids. `/flights?flight_uid=` ignores every other
       * filter and reports total_rows == len(rows), so the counter below can never claim
       * more than the API returned. No client-side narrowing pass runs here on purpose:
       * a silent approximation of the other filters would hide rows the user asked for. */
      const entries = state.watchlistEntries();
      const resolved = await fetchRowsByUid(
        entries.map((entry) => entry.uid),
        signal,
      );
      const payload = {
        rows: resolved.rows,
        total_rows: resolved.rows.length,
        limit: resolved.rows.length,
        offset: 0,
        currencies: resolved.currencies,
        database_missing: resolved.databaseMissing === true || meta.database_missing === true,
        missing_uids: resolved.missing,
      };
      return {
        result: payload,
        filters,
        advanced: advancedFor(url),
        legs,
        presets: state.loadPresets(),
        density: ui.density,
        starred: starredMap(),
        compared: comparedMap(),
        on: searchActions(),
      };
    }

    const params = searchParams(url, advancedFor(url), ui.offset, legs);
    const { data } = await api.flights(params, { signal });
    return {
      result: data,
      filters,
      advanced: advancedFor(url),
      legs,
      presets: state.loadPresets(),
      density: ui.density,
      starred: starredMap(),
      compared: comparedMap(),
      on: searchActions(),
    };
  }

  function plansFiltersOf(url) {
    const source = url !== null && typeof url === 'object' ? url : {};
    const legSpec = source.leg ? legByName(source.leg) : null;
    const isRtLeg = legSpec !== null && legSpec.trip === 'ROUND_TRIP';
    return {
      plan: source.plan || '',
      trip: source.trip || '',
      leg: isRtLeg ? source.leg : '',
      dw: source.dw || '',
      rw: source.rw || '',
      nights: source.nights || '',
      depart_hours: clockToken(source.depart_from, source.depart_to),
      return_depart_hours: source.return_depart_hours || '',
      max_stops: source.max_stops || '',
      target_price: source.target_price || '',
      psort: source.psort || '',
      slot: source.slot || '',
      exclude_airline: source.exclude_airline || '',
    };
  }

  function plansActions() {
    const activePlanObj = () => {
      const cached = ui.cache.plans && ui.cache.plans.data ? ui.cache.plans.data : null;
      return cached && cached.plan && typeof cached.plan === 'object' ? cached.plan : null;
    };
    const savePlanSelection = () => {
      const slotKey = currentUrl().slot || '';
      if (slotKey === '') return;
      const cached = ui.cache.plans;
      const detail =
        (cached && cached.detail) ||
        (cached && cached.data && cached.data.slot_detail) ||
        null;
      if (!detail || detail.slot_key !== slotKey) return;
      if (detail.mode === 'trip') {
        const outList = Array.isArray(detail.outbound_flights) ? detail.outbound_flights : [];
        const retList = Array.isArray(detail.return_flights) ? detail.return_flights : [];
        const visRet =
          ui.planReturnAirport !== ''
            ? retList.filter((r) => r && String(r.origin || '') === ui.planReturnAirport)
            : retList;
        const outFlight =
          outList.find((r) => r && r.flight_uid === ui.planSelectedOut) || outList[0] || null;
        const retFlight =
          visRet.find((r) => r && r.flight_uid === ui.planSelectedRet) ||
          visRet[0] ||
          retList[0] ||
          null;
        ui.planSelections[slotKey] = {
          outUid: outFlight ? String(outFlight.flight_uid || '') : ui.planSelectedOut,
          retUid: retFlight ? String(retFlight.flight_uid || '') : ui.planSelectedRet,
          rtUid: '',
          returnAirport: ui.planReturnAirport,
          outFlight,
          retFlight,
          rtFlight: null,
        };
      } else {
        const rtList = Array.isArray(detail.roundtrip_flights) ? detail.roundtrip_flights : [];
        const rtFlight =
          rtList.find((r) => r && r.flight_uid === ui.planSelectedRt) || rtList[0] || null;
        ui.planSelections[slotKey] = {
          outUid: '',
          retUid: '',
          rtUid: rtFlight ? String(rtFlight.flight_uid || '') : ui.planSelectedRt,
          returnAirport: '',
          outFlight: null,
          retFlight: null,
          rtFlight,
        };
      }
    };
    return {
      scope: (next) => {
        const s = next !== null && typeof next === 'object' ? next : {};
        const kind = s.kind === 'plan' || s.kind === 'trip' || s.kind === 'leg' ? s.kind : '';
        const name = typeof s.name === 'string' ? s.name : '';
        ui.currency = '';
        ui.planSelectedOut = '';
        ui.planSelectedRet = '';
        ui.planSelectedRt = '';
        ui.planReturnAirport = '';
        ui.planSelections = {};
        setUrl(
          {
            view: 'plans',
            plan: kind === 'plan' ? name : '',
            trip: kind === 'trip' ? name : '',
            leg: kind === 'leg' ? name : '',
            slot: '',
            dw: '',
            rw: '',
            nights: '',
            target_price: '',
          },
          'replace',
        );
      },
      filter: (patch) => {
        const input = patch !== null && typeof patch === 'object' ? patch : {};
        const next = {};
        for (const key of Object.keys(input)) {
          const val = input[key];
          if (key === 'depart_hours') {
            const pair = clockPairFromToken(
              val === undefined || val === null || val === false ? '' : String(val),
            );
            next.depart_from = pair.from;
            next.depart_to = pair.to;
          } else if (
            key === 'return_depart_hours' ||
            key === 'dw' ||
            key === 'rw' ||
            key === 'nights' ||
            key === 'max_stops' ||
            key === 'target_price' ||
            key === 'psort' ||
            key === 'exclude_airline'
          ) {
            next[key] = val === undefined || val === null || val === false ? '' : String(val);
          }
        }
        if (Object.keys(next).length > 0) {
          ui.planSelectedOut = '';
          ui.planSelectedRet = '';
          ui.planSelectedRt = '';
          ui.planSelections = {};
          setUrl(next, 'replace');
        }
      },
      reset: () => {
        ui.planSelectedOut = '';
        ui.planSelectedRet = '';
        ui.planSelectedRt = '';
        ui.planReturnAirport = '';
        ui.planSelections = {};
        setUrl(
          {
            dw: '',
            rw: '',
            nights: '',
            depart_from: '',
            depart_to: '',
            return_depart_hours: '',
            max_stops: '',
            target_price: '',
            psort: '',
            exclude_airline: '',
          },
          'replace',
        );
      },
      currency: (code) => {
        ui.currency = typeof code === 'string' ? code : '';
        paint('plans');
      },
      toggleSlot: (slotKey, opts) => {
        const key = typeof slotKey === 'string' ? slotKey : '';
        if (key === '') return;
        const curSlot = currentUrl().slot || '';
        const forceOpen = Boolean(opts && opts.forceOpen === true);
        const nextSlot = !forceOpen && curSlot === key ? '' : key;
        const saved = nextSlot !== '' && ui.planSelections[nextSlot] ? ui.planSelections[nextSlot] : null;
        const explicitAirport =
          opts && typeof opts.returnAirport === 'string' ? opts.returnAirport : null;
        ui.planSelectedOut = saved ? saved.outUid || '' : '';
        ui.planSelectedRet = explicitAirport !== null ? '' : saved ? saved.retUid || '' : '';
        ui.planSelectedRt = saved ? saved.rtUid || '' : '';
        ui.planReturnAirport =
          explicitAirport !== null ? explicitAirport : saved ? saved.returnAirport || '' : '';
        setUrl({ view: 'plans', slot: nextSlot }, 'replace');
      },
      /**
       * Bar click → jump. Unlike `toggleSlot`, this always SELECTS the slot (a click on an
       * already-active bar must not collapse the card the user just asked to see) and
       * scrolls to the card once the render lands. When the URL already says this slot
       * there is no re-render to wait for, so the reveal happens immediately.
       */
      jumpToSlot: (slotKey) => {
        const key = typeof slotKey === 'string' ? slotKey : '';
        if (key === '') return;
        const saved = ui.planSelections[key] || null;
        ui.planSelectedOut = saved ? saved.outUid || '' : '';
        ui.planSelectedRet = saved ? saved.retUid || '' : '';
        ui.planSelectedRt = saved ? saved.rtUid || '' : '';
        ui.planReturnAirport = saved ? saved.returnAirport || '' : '';
        ui.pendingPlanAnchor = key;
        if (!setUrl({ view: 'plans', slot: key }, 'replace')) {
          ui.pendingPlanAnchor = '';
          revealPlanCard(key);
        }
      },
      /** Card-head button → scroll back up to the comparison bar chart. */
      backToChart: () => revealPlanChart(),
      selectOut: (uid) => {
        ui.planSelectedOut = typeof uid === 'string' ? uid : '';
        savePlanSelection();
        paint('plans');
      },
      selectRet: (uid) => {
        ui.planSelectedRet = typeof uid === 'string' ? uid : '';
        savePlanSelection();
        paint('plans');
      },
      selectRt: (uid) => {
        ui.planSelectedRt = typeof uid === 'string' ? uid : '';
        savePlanSelection();
        paint('plans');
      },
      selectReturnAirport: (code) => {
        ui.planReturnAirport = typeof code === 'string' ? code : '';
        ui.planSelectedRet = '';
        savePlanSelection();
        paint('plans');
      },
      inspect: (uid, trigger) => openInspector(uid, { trigger: trigger || null }),
      star: (uid) => toggleStar(uid),
      compare: (uid) => togglePin(uid),
      openHistory: (slot) => {
        const planObj = activePlanObj();
        const d = slot && typeof slot.departure_date === 'string' ? slot.departure_date : '';
        const r = slot && typeof slot.return_date === 'string' ? slot.return_date : '';
        if (planObj && typeof planObj.trip === 'string' && planObj.trip !== '') {
          setUrl(
            { view: 'history', hmode: 'trip', trip: planObj.trip, date: d, rdate: r, inspect: '' },
            'push',
          );
          return;
        }
        const legName =
          planObj && typeof planObj.leg === 'string' && planObj.leg !== '' ? planObj.leg : firstLegName();
        if (legName !== '') {
          setUrl(
            { view: 'history', hmode: 'flight', leg: legName, date: d, rdate: r, inspect: '' },
            'push',
          );
        }
      },
      openComboHistory: (slot, pickOut, pickRet) => {
        const planObj = activePlanObj();
        const tripName =
          planObj && typeof planObj.trip === 'string' && planObj.trip !== ''
            ? planObj.trip
            : firstTripName();
        const d = slot && typeof slot.departure_date === 'string' ? slot.departure_date : '';
        const r = slot && typeof slot.return_date === 'string' ? slot.return_date : '';
        ui.historyOutbound = comboFlightToken(pickOut);
        ui.historyReturnFlight = comboFlightToken(pickRet);
        ui.historyUnitIndex = 0;
        setUrl(
          {
            view: 'history',
            hmode: 'trip',
            trip: tripName,
            date: d,
            rdate: r,
            inspect: '',
            flight: ui.historyOutbound,
            return_flight: ui.historyReturnFlight,
          },
          'push',
        );
      },
      addWatchlist: async (slot, pickOut, pickRet) => {
        if (!pickOut || !pickRet) return false;
        const planObj = activePlanObj();
        const tripName =
          planObj && typeof planObj.trip === 'string' && planObj.trip !== ''
            ? planObj.trip
            : firstTripName();
        const d = slot && typeof slot.departure_date === 'string' ? slot.departure_date : '';
        const r = slot && typeof slot.return_date === 'string' ? slot.return_date : '';
        if (typeof api.watchlistAdd !== 'function') return false;
        try {
          await api.watchlistAdd({
            trip: tripName,
            departure_date: d,
            return_date: r,
            outbound_flight_uid: String(pickOut.flight_uid || ''),
            return_flight_uid: String(pickRet.flight_uid || ''),
            notify: true,
          });
          toast('已加入觀察清單', 'success');
          return true;
        } catch (error) {
          if (!isAbort(error)) toast(describe(error), 'error');
          return false;
        }
      },
    };
  }

  async function loadPlans(url, signal) {
    const metaData = await ensureMeta(signal);
    const params = plansParams(url, legsOf());
    const { data, meta } = await api.plans(params, { signal });
    const currencies = Array.isArray(data && data.currencies) ? data.currencies : [];
    if (ui.currency !== '' && !currencies.includes(ui.currency)) {
      ui.currency = '';
    }
    const detail = data && data.slot_detail ? data.slot_detail : null;
    if (!url.slot || detail === null || detail.slot_key !== url.slot) {
      ui.planSelectedOut = '';
      ui.planSelectedRet = '';
      ui.planSelectedRt = '';
      ui.planReturnAirport = '';
    } else {
      const outList = Array.isArray(detail.outbound_flights) ? detail.outbound_flights : [];
      const retList = Array.isArray(detail.return_flights) ? detail.return_flights : [];
      const rtList = Array.isArray(detail.roundtrip_flights) ? detail.roundtrip_flights : [];
      const airports = Array.isArray(detail.return_airports) ? detail.return_airports : [];
      if (ui.planReturnAirport !== '' && !airports.includes(ui.planReturnAirport)) {
        ui.planReturnAirport = '';
      }
      if (ui.planSelectedOut !== '' && !outList.some((r) => r && r.flight_uid === ui.planSelectedOut)) {
        ui.planSelectedOut = '';
      }
      if (ui.planSelectedRet !== '' && !retList.some((r) => r && r.flight_uid === ui.planSelectedRet)) {
        ui.planSelectedRet = '';
      }
      if (ui.planSelectedRt !== '' && !rtList.some((r) => r && r.flight_uid === ui.planSelectedRt)) {
        ui.planSelectedRt = '';
      }
    }
    return {
      data,
      meta: metaData,
      truncated: Boolean(meta && meta.truncated === true),
      filters: plansFiltersOf(url),
      currency: ui.currency,
      activeSlot: url.slot || '',
      detail,
      detailLoading: false,
      selectedOutUid: ui.planSelectedOut,
      selectedRetUid: ui.planSelectedRet,
      selectedRtUid: ui.planSelectedRt,
      returnAirport: ui.planReturnAirport,
      slotSelections: ui.planSelections,
      starred: starredMap(),
      compared: comparedMap(),
      on: plansActions(),
    };
  }

  /** The matrix workspace's callbacks. Factored out so a repaint reuses the same wiring. */
  function matrixActions() {
    return {
      scope: (next) => {
        const s = next !== null && typeof next === 'object' ? next : {};
        ui.currency = '';
        if (s.mode === 'trip') {
          setUrl({ view: 'matrix', trip: String(s.trip || ''), leg: '', rdate: '' }, 'replace');
        } else {
          setUrl({ view: 'matrix', leg: String(s.leg || ''), trip: '', rdate: '' }, 'replace');
        }
      },
      metric: (value) => {
        ui.metric = value === 'best' || value === 'delta' ? value : 'latest';
        paint('matrix');
      },
      currency: (code) => {
        ui.currency = typeof code === 'string' ? code : '';
        paint('matrix');
      },
      drill: (cell) => drillFromCell(cell),
      day: (date) => {
        const text = String(date || '');
        if (text === '') return;
        ui.offset = 0;
        setUrl({ view: 'search', from: text, to: text, rdate: '', chip: '', inspect: '' }, 'push');
      },
    };
  }

  async function loadMatrix(url, signal) {
    await ensureMeta(signal);
    const trip = typeof url.trip === 'string' && url.trip !== '' ? url.trip : '';
    const explicitLeg = typeof url.leg === 'string' && url.leg !== '' ? url.leg : '';
    const allLegs = legsOf();
    const hasRoundTripLeg = allLegs.some((entry) => entry && entry.trip === 'ROUND_TRIP');
    const defaultTrip =
      trip === '' && explicitLeg === '' && !hasRoundTripLeg && tripsOf().length > 0
        ? firstTripName()
        : '';
    const scope =
      trip !== ''
        ? { mode: 'trip', trip }
        : defaultTrip !== ''
          ? { mode: 'trip', trip: defaultTrip }
          : { mode: 'leg', leg: explicitLeg || firstLegName() };
    const [report, calendar] = await Promise.all([
      api.report(Object.assign({ limit: REPORT_LIMIT }, scope), { signal }),
      api.calendar(scope, { signal }),
    ]);
    const validCurrencies = Array.from(
      new Set([
        ...(Array.isArray(report.data && report.data.currencies) ? report.data.currencies : []),
        ...(Array.isArray(calendar.data && calendar.data.currencies) ? calendar.data.currencies : []),
      ]),
    );
    if (ui.currency !== '' && !validCurrencies.includes(ui.currency)) {
      ui.currency = '';
    }
    return {
      report: report.data,
      calendar: calendar.data,
      legs: legsOf(),
      trips: tripsOf(),
      scope,
      metric: ui.metric,
      currency: ui.currency,
      on: matrixActions(),
    };
  }

  /** The history workspace's callbacks; shared by the loader and the pure-UI repaint. */
  function historyActions() {
    return {
      select: (patch) => {
        const next = patch !== null && typeof patch === 'object' ? patch : {};
        if (typeof next.hmode === 'string') {
          ui.historyUnitIndex = 0;
          setUrl({ hmode: next.hmode === 'trip' ? 'trip' : 'flight' }, 'replace');
          return;
        }
        if (typeof next.unitIndex === 'number' && Number.isFinite(next.unitIndex)) {
          ui.historyUnitIndex = Math.max(0, Math.trunc(next.unitIndex));
          paint('history');
          return;
        }
        const urlPatch = {};
        if (typeof next.leg === 'string') urlPatch.leg = next.leg;
        if (typeof next.trip === 'string') urlPatch.trip = next.trip;
        if (typeof next.date === 'string') urlPatch.date = next.date;
        if (typeof next.rdate === 'string') urlPatch.rdate = next.rdate;
        if (typeof next.outbound === 'string') {
          ui.historyOutbound = next.outbound;
          urlPatch.flight = next.outbound;
        }
        if (typeof next.returnFlight === 'string') {
          ui.historyReturnFlight = next.returnFlight;
          urlPatch.return_flight = next.returnFlight;
        }
        if (typeof next.leg === 'string' || typeof next.trip === 'string') {
          // A different leg/trip is a different pin set; drop the previous pair's tokens.
          ui.historyOutbound = '';
          ui.historyReturnFlight = '';
          urlPatch.flight = '';
          urlPatch.return_flight = '';
        }
        ui.historyUnitIndex = 0;
        if (Object.keys(urlPatch).length > 0) setUrl(urlPatch, 'replace');
        else refreshRoute();
      },
      toggleSeries: (id) => {
        const key = String(id || '');
        if (key === '') return;
        ui.historySelected[key] = ui.historySelected[key] === false;
        paint('history');
      },
      mode: (value) => {
        ui.historyMode = value === 'percent' ? 'percent' : 'absolute';
        paint('history');
      },
      inspect: (uid, trigger) => openInspector(uid, { trigger: trigger || null }),
    };
  }

  function defaultHistoryDate(hmode, legName, tripName) {
    if (hmode === 'trip') {
      const tripSpec = tripsOf().find((t) => t && t.name === tripName) || null;
      const outSpec = tripSpec && tripSpec.outbound ? legByName(tripSpec.outbound) : null;
      if (outSpec && typeof outSpec.from_date === 'string' && outSpec.from_date !== '') {
        return outSpec.from_date;
      }
    }
    const spec = legName ? legByName(legName) : null;
    if (spec && typeof spec.from_date === 'string' && spec.from_date !== '') {
      return spec.from_date;
    }
    const first = legsOf()[0];
    return first && typeof first.from_date === 'string' ? first.from_date : '';
  }

  /** The selection props the history view reads, rebuilt from the URL plus local toggles. */
  function historySelection(url) {
    const hmode = url.hmode === 'trip' ? 'trip' : 'flight';
    const leg = url.leg || firstLegName();
    const trip = url.trip || firstTripName();
    return {
      leg,
      trip,
      date: url.date || defaultHistoryDate(hmode, leg, trip),
      rdate: url.rdate || '',
      hmode,
      mode: ui.historyMode,
      selected: ui.historySelected,
      outbound: url.flight || ui.historyOutbound,
      returnFlight: url.return_flight || ui.historyReturnFlight,
      unitIndex: ui.historyUnitIndex,
    };
  }

  async function loadHistory(url, signal) {
    await ensureMeta(signal);
    const selection = historySelection(url);
    let units = [];
    if (selection.hmode === 'trip') {
      const trip = selection.trip;
      if (trip !== '' && selection.date !== '') {
        const params = { mode: 'trip', trip, date: selection.date };
        if (selection.rdate !== '') params.return_date = selection.rdate;
        if (selection.outbound !== '') params.flight = selection.outbound;
        if (selection.returnFlight !== '') params.return_flight = selection.returnFlight;
        const { data } = await api.historyUnit(params, { signal });
        units = Array.isArray(data.units) ? data.units : [];
      }
    } else if (selection.leg !== '' && selection.date !== '') {
      const params = { leg: selection.leg, date: selection.date };
      const spec = legByName(selection.leg);
      /* `return_date` is refused on a ONE_WAY leg, so it is only sent for a round trip. */
      if (selection.rdate !== '' && spec !== null && spec.trip === 'ROUND_TRIP') {
        params.return_date = selection.rdate;
      }
      const { data } = await api.historyFlight(params, { signal });
      /* One curve per FLIGHT, not per unit: the view plots flight details. */
      units = flightDetails(data);
    }
    return { units, legs: legsOf(), trips: tripsOf(), selection, currency: '', on: historyActions() };
  }

  /** The watchlist workspace's callbacks; shared by the loader and the pure-UI repaint. */
  function watchlistActions() {
    return {
      remove: async (id) => {
        const key = typeof id === 'string' ? id : '';
        if (key === '') return false;
        if (typeof api.watchlistRemove !== 'function') return false;
        try {
          await api.watchlistRemove(key);
          toast('已從觀察清單移除', 'success');
          refreshRoute();
          return true;
        } catch (error) {
          if (!isAbort(error)) toast(describe(error), 'error');
          return false;
        }
      },
      openHistory: (item) => {
        if (item === null || typeof item !== 'object') return;
        const tripName = typeof item.trip === 'string' ? item.trip : '';
        const d = typeof item.departure_date === 'string' ? item.departure_date : '';
        const r = typeof item.return_date === 'string' ? item.return_date : '';
        ui.historyOutbound = comboFlightToken(item.outbound);
        ui.historyReturnFlight = comboFlightToken(item.return);
        ui.historyUnitIndex = 0;
        setUrl(
          {
            view: 'history',
            hmode: 'trip',
            trip: tripName,
            date: d,
            rdate: r,
            inspect: '',
            flight: ui.historyOutbound,
            return_flight: ui.historyReturnFlight,
          },
          'push',
        );
      },
      refresh: () => refreshRoute(),
    };
  }

  async function loadWatchlist(url, signal) {
    const { data } = await api.watchlist({ signal });
    const items = Array.isArray(data)
      ? data
      : data && typeof data === 'object' && Array.isArray(data.items)
        ? data.items
        : [];
    return {
      items,
      loading: false,
      currency: ui.currency,
      on: watchlistActions(),
    };
  }

  async function loadSystem(url, signal) {
    const meta = await ensureMeta(signal);
    const status = await api.status({ signal });
    ui.status = status.data;
    return {
      status: status.data,
      meta,
      on: {
        copyRemediation: (text) => copyText(text, '修正指令已複製到剪貼簿。'),
      },
    };
  }

  /* ---------------------------------------------------------------- */
  /* Pure-UI repaint                                                   */
  /* ---------------------------------------------------------------- */

  /**
   * Re-render a workspace from its cached payload, without a round trip. Used by the
   * toggles that only change what is DRAWN (density, matrix metric/currency, history
   * series visibility and axis mode). Anything that changes the query calls
   * `refreshRoute()` instead.
   */
  function paint(view) {
    if (ui.paintedUrl === null) {
      refreshRoute();
      return;
    }
    const cached = ui.cache[view];
    if (cached === null || cached === undefined) {
      refreshRoute();
      return;
    }
    const props = buildProps(view, cached);
    if (props === null) {
      refreshRoute();
      return;
    }
    renderView(view, props);
  }

  function buildProps(view, payload) {
    if (payload === null || typeof payload !== 'object') return null;
    if (view === 'plans') {
      const url = currentUrl();
      const data = payload.data || {};
      return {
        data,
        meta: ui.meta || payload.meta || null,
        truncated: payload.truncated === true,
        filters: plansFiltersOf(url),
        currency: ui.currency,
        activeSlot: url.slot || '',
        detail: payload.detail || (data && data.slot_detail) || null,
        detailLoading: false,
        selectedOutUid: ui.planSelectedOut,
        selectedRetUid: ui.planSelectedRet,
        selectedRtUid: ui.planSelectedRt,
        returnAirport: ui.planReturnAirport,
        slotSelections: ui.planSelections,
        starred: starredMap(),
        compared: comparedMap(),
        on: plansActions(),
      };
    }
    if (view === 'search') {
      return {
        result: payload.result,
        filters: filtersOf(currentUrl()),
        advanced: advancedFor(currentUrl()),
        legs: legsOf(),
        presets: state.loadPresets(),
        density: ui.density,
        starred: starredMap(),
        compared: comparedMap(),
        on: searchActions(),
      };
    }
    if (view === 'matrix') {
      return {
        report: payload.report,
        calendar: payload.calendar,
        legs: legsOf(),
        trips: tripsOf(),
        scope: payload.scope,
        metric: ui.metric,
        currency: ui.currency,
        on: matrixActions(),
      };
    }
    if (view === 'history') {
      return {
        units: Array.isArray(payload.units) ? payload.units : [],
        legs: legsOf(),
        trips: tripsOf(),
        selection: historySelection(currentUrl()),
        currency: '',
        on: historyActions(),
      };
    }
    if (view === 'watchlist') {
      return {
        items: Array.isArray(payload.items) ? payload.items : [],
        loading: payload.loading === true,
        currency: ui.currency,
        on: watchlistActions(),
      };
    }
    return null;
  }

  /* ---------------------------------------------------------------- */
  /* Search actions                                                    */
  /* ---------------------------------------------------------------- */

  function starredMap() {
    const map = {};
    for (const entry of state.watchlistEntries()) {
      if (entry && typeof entry.uid === 'string') map[entry.uid] = true;
    }
    return map;
  }

  function comparedMap() {
    const map = {};
    for (const uid of state.loadCompare()) map[uid] = true;
    return map;
  }

  function applyFilterPatch(patch) {
    const input = patch !== null && typeof patch === 'object' ? patch : {};
    const next = {};
    let touchedAdvanced = false;
    for (const key of Object.keys(input)) {
      const value = input[key];
      if (URL_FILTER_KEYS.has(key)) {
        if (key === 'vanished') next.vanished = value === true;
        else next[key] = value === undefined || value === null ? '' : String(value);
        continue;
      }
      if (LEGACY_ADVANCED_KEYS.has(key)) {
        touchedAdvanced = true;
        if (key === 'return_depart_hours') {
          /* Its own URL key (the return leg is a different row from the outbound one). */
          next.return_depart_hours =
            value === '' || value === false || value === null || value === undefined ? '' : String(value);
          continue;
        }
        const pair = clockPairFromToken(value === undefined || value === null || value === false ? '' : String(value));
        const prefix = key === 'depart_hours' ? 'depart_' : 'arrive_';
        next[prefix + 'from'] = pair.from;
        next[prefix + 'to'] = pair.to;
        continue;
      }
      if (ADVANCED_URL_KEYS.has(key)) {
        touchedAdvanced = true;
        if (key === 'no_self_transfer' || key === 'no_mixed_cabin') {
          /* An explicit false is authoritative: the URL stores only the checked state,
           * so writing false DELETES the key (state.buildUrl omits it). 1/'1' are
           * accepted as true so a caller cannot accidentally clear by passing a token. */
          next[key] = value === true || value === 1 || value === '1';
          continue;
        }
        next[key] =
          value === '' || value === false || value === null || value === undefined ? '' : String(value);
      }
    }
    ui.offset = 0;
    if (Object.keys(next).length > 0) setUrl(next, 'replace');
    else if (touchedAdvanced) refreshRoute();
  }

  function searchActions() {
    return {
      filter: applyFilterPatch,
      chip: (value) => {
        ui.offset = 0;
        setUrl({ chip: typeof value === 'string' ? value : '' }, 'replace');
      },
      clear: () => {
        ui.offset = 0;
        const cleared = {
          leg: '',
          trip: '',
          q: '',
          origin: '',
          dest: '',
          from: '',
          to: '',
          stops: '',
          sort: '',
          chip: '',
          vanished: false,
          rdate: '',
          inspect: '',
          return_depart_hours: '',
        };
        for (const key of ADVANCED_URL_KEYS) {
          cleared[key] = key === 'no_self_transfer' || key === 'no_mixed_cabin' ? false : '';
        }
        setUrl(cleared, 'replace');
      },
      /**
       * Saved presets (21-CONTEXT.md:52/67, `fs_v1_presets`).
       *
       * Save captures the CURRENT URL's filter keys — never the inspector or the page
       * offset, so a preset is a query and not a screenshot. Apply writes exactly the
       * captured keys and blanks the rest, so a preset cannot leave a filter from the
       * previous query behind (the bug an unchecked-advanced-filter used to have).
       */
      presetSave: (name) => {
        const label = typeof name === 'string' ? name.trim() : '';
        if (label === '') return false;
        const url = currentUrl();
        const filters = {};
        for (const key of PRESET_URL_KEYS) {
          filters[key] = PRESET_BOOL_KEYS.has(key) ? presetFlag(url[key]) : url[key] || '';
        }
        const entry = state.addPreset({ name: label, filters });
        if (entry === null) return false;
        paint('search');
        toast('已儲存篩選預設「' + entry.name + '」', 'info');
        return true;
      },
      presetApply: (id) => {
        const preset = state.loadPresets().find((item) => item.id === id);
        if (!preset) return false;
        const patch = {};
        for (const key of PRESET_URL_KEYS) {
          const raw = preset.filters[key];
          patch[key] = PRESET_BOOL_KEYS.has(key) ? presetFlag(raw) : typeof raw === 'string' ? raw : '';
        }
        ui.offset = 0;
        setUrl(patch, 'replace');
        toast('已套用篩選預設「' + preset.name + '」', 'info');
        return true;
      },
      presetDelete: (id) => {
        const removed = state.removePreset(id);
        if (removed) paint('search');
        return removed;
      },
      density: (value) => {
        ui.density = value === 'table' ? 'table' : 'cards';
        state.setDensity(ui.density);
        paint('search');
      },
      star: (uid) => toggleStar(uid),
      compare: (uid) => togglePin(uid),
      inspect: (uid, trigger) => openInspector(uid, { trigger: trigger || null }),
      exportCsv: exportCsv,
      copyUrl: copyUrl,
      page: (offset) => {
        ui.offset = Math.max(0, Math.trunc(Number(offset) || 0));
        refreshRoute();
      },
    };
  }

  /* ---------------------------------------------------------------- */
  /* Route lifecycle                                                   */
  /* ---------------------------------------------------------------- */

  async function refreshRoute() {
    const url = currentUrl();
    const view = TAB_IDS.includes(url.view) ? url.view : 'overview';
    const token = ui.routeToken + 1;
    ui.routeToken = token;
    if (ui.routeController !== null) {
      try {
        ui.routeController.abort();
      } catch {
        /* An already-aborted controller is not an error worth reporting. */
      }
    }
    const controller = new AbortController();
    ui.routeController = controller;
    setBusy(true);

    let payload = null;
    try {
      if (view === 'overview') payload = await loadOverview(url, controller.signal);
      else if (view === 'plans') payload = await loadPlans(url, controller.signal);
      else if (view === 'search') payload = await loadSearch(url, controller.signal);
      else if (view === 'matrix') payload = await loadMatrix(url, controller.signal);
      else if (view === 'history') payload = await loadHistory(url, controller.signal);
      else if (view === 'watchlist') payload = await loadWatchlist(url, controller.signal);
      else payload = await loadSystem(url, controller.signal);
    } catch (error) {
      if (token !== ui.routeToken || isAbort(error)) return;
      ui.cache[view] = null;
      setBusy(false);
      renderRouteError(view, error);
      toast(describe(error), 'error');
      return;
    }

    if (token !== ui.routeToken) return;
    setBusy(false);
    ui.cache[view] = payload;
    renderView(view, payload);
    syncChrome();
    /* Read the URL NOW, not the one captured before the fetch: the inspector can be
     * opened while this route is in flight (an inspect-only change does not start a new
     * route), and tearing down the drawer the user just opened because the stale snapshot
     * still says `inspect:''` is a regression, not a refresh. */
    syncInspector(currentUrl());
    syncTray();
  }

  /* ---------------------------------------------------------------- */
  /* Matrix drill                                                      */
  /* ---------------------------------------------------------------- */

  /**
   * Handoff 2: narrow a heatmap cell into the search workspace.
   *
   * The URL schema already carries `rdate`, so BOTH dates are narrowed. `searchParams`
   * sends `return_date` only for a `ROUND_TRIP` leg (a one-way leg answers 400 to it), so
   * a one-way cell clears `rdate` rather than leaving a filter in the URL that the query
   * cannot honour.
   */
  function drillFromCell(cell) {
    const source = cell !== null && typeof cell === 'object' ? cell : {};
    const url = currentUrl();
    const cachedMatrix = ui.cache.matrix;
    const activeScope = cachedMatrix && cachedMatrix.scope ? cachedMatrix.scope : null;
    const departure = String(source.departure_date || '');
    if (activeScope && activeScope.mode === 'trip') {
      const tripName = url.trip || activeScope.trip || firstTripName();
      const returned = String(source.return_date || '');
      if (tripName !== '' && departure !== '' && returned !== '') {
        ui.offset = 0;
        ui.planSelectedOut = '';
        ui.planSelectedRet = '';
        ui.planSelectedRt = '';
        ui.planReturnAirport = '';
        ui.planSelections = {};
        setUrl(
          Object.assign(
            { view: 'plans', slot: departure + '..' + returned, inspect: '' },
            planScopePatchForTrip(tripName),
          ),
          'push',
        );
        return;
      }
    }
    const leg =
      url.leg ||
      (activeScope && activeScope.mode === 'leg' ? activeScope.leg : '') ||
      firstLegName();
    const spec = leg !== '' ? legByName(leg) : null;
    const roundTrip = spec !== null && spec.trip === 'ROUND_TRIP';
    ui.offset = 0;
    setUrl(
      {
        view: 'search',
        leg,
        origin: String(source.origin || ''),
        dest: String(source.destination || ''),
        from: departure,
        to: departure,
        rdate: roundTrip ? String(source.return_date || '') : '',
        chip: '',
        inspect: '',
      },
      'push',
    );
  }

  /* ---------------------------------------------------------------- */
  /* Watchlist and comparison                                          */
  /* ---------------------------------------------------------------- */

  /**
   * The best row we already hold for a uid. Only rows that a payload actually contained
   * are returned — nothing is synthesised from a uid, because a fabricated price would be
   * indistinguishable from a real one downstream.
   */
  function cachedRow(uid) {
    const id = String(uid || '');
    if (id === '') return null;
    const rows = [];
    const search = ui.cache.search;
    if (search && search.result && Array.isArray(search.result.rows)) {
      rows.push(...search.result.rows);
    }
    const plansPayload = ui.cache.plans;
    if (plansPayload && plansPayload.data && typeof plansPayload.data === 'object') {
      const detail = plansPayload.data.slot_detail;
      if (detail && typeof detail === 'object') {
        if (Array.isArray(detail.outbound_flights)) rows.push(...detail.outbound_flights);
        if (Array.isArray(detail.return_flights)) rows.push(...detail.return_flights);
        if (Array.isArray(detail.roundtrip_flights)) rows.push(...detail.roundtrip_flights);
      }
      if (Array.isArray(plansPayload.data.slots)) {
        for (const slot of plansPayload.data.slots) {
          const combo = slot && slot.best_combo;
          if (combo && typeof combo === 'object') {
            if (combo.outbound) rows.push(combo.outbound);
            if (combo.return) rows.push(combo.return);
            if (combo.roundtrip) rows.push(combo.roundtrip);
          }
        }
      }
    }
    const overviewPayload = ui.cache.overview && ui.cache.overview.overview;
    if (overviewPayload && typeof overviewPayload === 'object') {
      if (Array.isArray(overviewPayload.top_drops)) rows.push(...overviewPayload.top_drops);
      if (Array.isArray(overviewPayload.top_jumps)) rows.push(...overviewPayload.top_jumps);
      if (Array.isArray(overviewPayload.best_deals)) rows.push(...overviewPayload.best_deals);
    }
    rows.push(...ui.compareRows);
    for (const row of rows) {
      if (row && row.flight_uid === id) return row;
    }
    if (ui.inspector && ui.inspector.row && ui.inspector.row.flight_uid === id) {
      return ui.inspector.row;
    }
    return null;
  }

  function toggleStar(uid) {
    const id = String(uid || '');
    if (id === '') return;
    if (state.isStarred(id)) {
      state.unstarFlight(id);
      toast('已從關注清單移除。', 'success');
    } else {
      const row = cachedRow(id) || {};
      state.starFlight(id, {
        price: row.latest_price,
        currency: row.currency,
        label: rowLabel(row) || id,
      });
      toast('已收藏 \u2014 關注清單現在會以此價格追蹤這個票價。', 'success');
    }
    syncChrome();
    if (ui.inspector && ui.inspector.uid === id) renderInspector();
    refreshRoute();
  }

  async function refreshCompareRows() {
    const uids = state.loadCompare();
    if (uids.length === 0) {
      ui.compareRows = [];
      syncTray();
      return;
    }
    try {
      const resolved = await fetchRowsByUid(uids, undefined);
      ui.compareRows = resolved.rows;
    } catch (error) {
      if (!isAbort(error)) ui.compareRows = [];
    }
    syncTray();
  }

  function togglePin(uid) {
    const id = String(uid || '');
    if (id === '') return;
    const result = state.toggleCompare(id);
    const notice = capNotice(result);
    ui.compareNotice = notice;
    if (notice !== '') toast(notice, result.reason === 'cap_reached' ? 'warn' : 'error');
    if (result.added === true) {
      const row = cachedRow(id);
      if (row !== null && !ui.compareRows.some((entry) => entry.flight_uid === id)) {
        ui.compareRows.push(row);
      }
    } else if (result.removed === true) {
      ui.compareRows = ui.compareRows.filter((entry) => entry.flight_uid !== id);
    }
    if (ui.compareRows.length < state.loadCompare().length) refreshCompareRows();
    syncChrome();
    syncTray();
    const activeView = currentUrl().view;
    if (activeView === 'search' || activeView === 'plans') paint(activeView);
  }

  function openCompare() {
    const uids = state.loadCompare();
    if (uids.length < 2) {
      toast('請先以 \u21c4 釘選至少兩個航班，再進行比較。', 'warn');
      return;
    }
    ui.compareOpen = true;
    ui.compareNotice = '';
    syncTray();
  }

  /**
   * One overlay series per pinned row, in PIN order, so a series group and its comparison
   * cell share an index (the chart assigns colours by index). `sparkline_prices` is the
   * history the row already carries; a row with no sparkline still contributes an empty
   * series, keeping the indices aligned rather than silently shifting a curve onto its
   * neighbour's colour.
   */
  function compareSeries(uids, rows) {
    const list = Array.isArray(uids) ? uids : [];
    const pool = Array.isArray(rows) ? rows : [];
    const byUid = new Map();
    for (const row of pool) {
      if (row !== null && typeof row === 'object' && typeof row.flight_uid === 'string') {
        byUid.set(row.flight_uid, row);
      }
    }
    const series = [];
    for (const uid of list) {
      const row = byUid.get(String(uid));
      if (row === undefined) continue;
      const points = Array.isArray(row.sparkline_prices)
        ? row.sparkline_prices.filter((value) => finite(value) !== null)
        : [];
      series.push({ id: String(uid), points });
    }
    return series;
  }

  function syncTray() {
    const mount = ui.nodes.tray;
    if (!mount) return;
    const uids = state.loadCompare();
    /* Reserve the tray's height below the content while it is up, so the fixed bar can
     * never cover the bottom of the last card (see the CSS block that reads this). */
    const root = doc.documentElement;
    if (root && typeof root.setAttribute === 'function') {
      root.setAttribute('data-tray', uids.length > 0 ? 'open' : 'closed');
    }
    const node = renderCompare({
      uids,
      flights: ui.compareRows,
      series: compareSeries(uids, ui.compareRows),
      open: ui.compareOpen === true && uids.length >= 2,
      notice: ui.compareNotice,
      on: {
        unpin: (uid) => togglePin(uid),
        clear: () => {
          state.clearCompare();
          ui.compareRows = [];
          ui.compareOpen = false;
          ui.compareNotice = '';
          syncChrome();
          syncTray();
          refreshRoute();
        },
        open: () => {
          ui.compareOpen = true;
          syncTray();
        },
        close: () => {
          ui.compareOpen = false;
          syncTray();
        },
        inspect: (uid) => {
          ui.compareOpen = false;
          syncTray();
          const fallbackTrigger =
            (ui.nodes.compareButton && ui.nodes.compareButton.isConnected !== false ? ui.nodes.compareButton : null) ||
            (ui.nodes.main && ui.nodes.main.isConnected !== false ? ui.nodes.main : null);
          openInspector(uid, { trigger: fallbackTrigger });
        },
      },
    });
    clear(mount);
    mount.appendChild(node);
  }

  /* ---------------------------------------------------------------- */
  /* Inspector                                                         */
  /* ---------------------------------------------------------------- */

  function teardownInspector() {
    ui.inspectorPending = '';
    /* Invalidate any load in flight: a response that lands after the drawer closed must
     * not be able to mount itself back into an empty mount point. */
    ui.inspectorToken += 1;
    if (ui.inspectorController !== null) {
      try {
        ui.inspectorController.abort();
      } catch {
        /* ignore */
      }
      ui.inspectorController = null;
    }
    if (ui.nodes.drawer) clear(ui.nodes.drawer);
    /* The trigger element belongs to this open only. Keeping it after a teardown is what
     * made the NEXT open restore focus to a button in a view the user already left. */
    ui.trigger = null;
    /* Tell the drawer its open transition is over, so the next render focuses again. */
    restoreDrawerFocus(null);
  }

  /**
   * Close the inspector from the SHELL (the document-level Esc, a workspace switch, or the
   * URL losing `inspect`) and put the focus back on whatever opened it. The drawer's own
   * close path restores focus too; doing it here as well covers the case the component
   * cannot see — Escape pressed after the focus left the dialog — and a second focus on the
   * same element is a no-op, not a jump.
   */
  function closeInspector() {
    const trigger = ui.trigger;
    teardownInspector();
    ui.inspector = null;
    if (currentUrl().inspect !== '') setUrl({ inspect: '' }, 'replace');
    restoreDrawerFocus(trigger);
  }

  /**
   * The flight detail the server answered for `uid`, or null.
   *
   * `/history/flight` answers one entry per UNIT, and one unit can carry several flights.
   * Falling back to the first detail when none matches is not a harmless default: the
   * drawer would render another flight's identity, curve and summary while keeping the
   * requested uid, so star/target/compare act on A while the user reads B. No match means
   * "no price history for this flight" — the drawer's existing empty state.
   */
  function unitFor(history, uid) {
    const details = flightDetails(history);
    for (const detail of details) {
      const identity = detail.identity && typeof detail.identity === 'object' ? detail.identity : null;
      if (identity !== null && identity.flight_uid === uid) return detail;
    }
    /* A unit with no `flights` array (trip mode) still carries its identity; accept it
     * only when that identity is the requested flight. */
    const units = history !== null && typeof history === 'object' && Array.isArray(history.units) ? history.units : [];
    for (const entry of units) {
      const identity = entry && entry.identity && typeof entry.identity === 'object' ? entry.identity : null;
      if (identity !== null && identity.flight_uid === uid) return entry;
    }
    return null;
  }

  async function loadInspectorPayload(uid, signal, includeGaps) {
    let row = cachedRow(uid);
    if (row === null) {
      const resolved = await fetchRowsByUid([uid], signal);
      row = resolved.rows.length > 0 ? resolved.rows[0] : null;
    }
    const fallback = parseUid(uid);
    const leg = row !== null ? String(row.leg || '') : fallback !== null ? String(fallback.leg || '') : '';
    const date =
      row !== null ? String(row.departure_date || '') : fallback !== null ? String(fallback.departure_date || '') : '';
    const returned =
      row !== null ? String(row.return_date || '') : fallback !== null ? String(fallback.return_date || '') : '';

    let history = null;
    let siblings = [];
    if (leg !== '' && date !== '') {
      const params = { leg, date };
      /* The store emits a `timeline` ONLY when `include_gaps` is true, and the batch table
       * prefers the timeline (it keeps absent batches). Without this the "Show scan gaps"
       * box re-rendered the same cached points forever. */
      if (includeGaps === true) params.include_gaps = true;
      const spec = legByName(leg);
      if (returned !== '' && spec !== null && spec.trip === 'ROUND_TRIP') params.return_date = returned;
      try {
        const { data } = await api.historyFlight(params, { signal });
        history = unitFor(data, uid);
      } catch (error) {
        if (isAbort(error)) throw error;
        history = null;
      }
      try {
        const siblingParams = {
          leg,
          from: date,
          to: date,
          limit: 50,
          sort: 'price',
          include_vanished: 1,
        };
        if (returned !== '' && spec !== null && spec.trip === 'ROUND_TRIP') {
          siblingParams.return_date = returned;
        }
        const { data } = await api.flights(siblingParams, { signal });
        const rows = Array.isArray(data.rows) ? data.rows : [];
        const origin = row !== null ? row.origin : fallback !== null ? fallback.origin : '';
        const destination = row !== null ? row.destination : fallback !== null ? fallback.destination : '';
        siblings = rows.filter(
          (item) =>
            item &&
            String(item.origin || '') === String(origin || '') &&
            String(item.destination || '') === String(destination || '') &&
            String(item.departure_date || '') === date,
        );
      } catch (error) {
        if (isAbort(error)) throw error;
        siblings = [];
      }
    }

    return {
      uid,
      row: row !== null ? row : {
        flight_uid: uid,
        leg,
        origin: fallback !== null ? fallback.origin : '',
        destination: fallback !== null ? fallback.destination : '',
        departure_date: date,
        return_date: returned === '' ? null : returned,
      },
      history,
      siblings,
    };
  }

  /**
   * One cancellable inspector fetch, WITHOUT touching the URL or the trigger. Every call
   * takes a fresh token and aborts the previous controller, so a slower response from an
   * earlier request can never overwrite a newer one (or the gaps toggle's answer).
   *
   * @returns {Promise<boolean>} true when this call's payload became `ui.inspector`
   */
  async function fetchInspector(uid, includeGaps) {
    const id = String(uid || '');
    if (id === '') return false;
    const token = ui.inspectorToken + 1;
    ui.inspectorToken = token;
    if (ui.inspectorController !== null) {
      try {
        ui.inspectorController.abort();
      } catch {
        /* ignore */
      }
    }
    const controller = new AbortController();
    ui.inspectorController = controller;

    let payload = null;
    try {
      payload = await loadInspectorPayload(id, controller.signal, includeGaps);
    } catch (error) {
      if (token !== ui.inspectorToken || isAbort(error)) return false;
      if (ui.inspectorPending === id) ui.inspectorPending = '';
      toast('詳細資料無法載入：' + describe(error), 'error');
      return false;
    }
    if (token !== ui.inspectorToken) return false;
    ui.inspectorPending = '';
    ui.inspector = payload;
    return true;
  }

  async function openInspector(uid, options) {
    const id = String(uid || '');
    if (id === '') return;
    const opts = options !== null && typeof options === 'object' ? options : {};
    /* Handoff 5: capture the trigger on EVERY open. The overview passes no element, so the
     * currently focused control (the Inspect button that was just clicked) is the trigger.
     * Holding the first open's element forever made a later close focus a detached button
     * from a view the user had already left. */
    ui.trigger =
      opts.trigger && typeof opts.trigger === 'object'
        ? opts.trigger
        : doc.activeElement && doc.activeElement !== doc.body
          ? doc.activeElement
          : null;

    ui.inspectorPending = id;
    ui.inspectorGaps = false;
    if (opts.sync !== true) setUrl({ inspect: id }, opts.mode === 'replace' ? 'replace' : 'push');

    const loaded = await fetchInspector(id, false);
    if (!loaded) return;
    renderInspector();
  }

  /** Re-fetch the OPEN drawer's history, e.g. after the scan-gaps toggle flipped. */
  async function refreshInspector() {
    const data = ui.inspector;
    if (data === null || typeof data !== 'object') return;
    const id = String(data.uid || '');
    if (id === '') return;
    const loaded = await fetchInspector(id, ui.inspectorGaps === true);
    if (!loaded) return;
    if (currentUrl().inspect !== id) return;
    renderInspector();
  }

  function renderInspector() {
    const data = ui.inspector;
    const mount = ui.nodes.drawer;
    if (data === null || mount === null) return;
    const node = renderDrawer({
      open: true,
      flight: data.row || {},
      history: data.history,
      siblings: data.siblings,
      target: state.getTarget(data.uid),
      includeGaps: ui.inspectorGaps,
      showUnitMin: ui.drawerShowUnitMin,
      returnFocus: ui.trigger,
      starred: state.isStarred(data.uid),
      compared: state.isCompared(data.uid),
      on: {
        close: () => closeInspector(),
        inspect: (nextUid) => {
          /* A sibling switch re-fetches that flight's history; it repaints in place and
           * replaces the history entry so one Back undoes the whole inspection. */
          openInspector(nextUid, { mode: 'replace', trigger: ui.trigger });
        },
        star: (flightUid) => toggleStar(flightUid),
        compare: (flightUid) => {
          togglePin(flightUid);
          renderInspector();
        },
        setTarget: (flightUid, value) => {
          const stored = state.setTarget(flightUid, value);
          if (stored === null) toast('目標價已清除。', 'success');
          else toast('目標價已設為 ' + String(stored) + ' \u2014 圖表會以一條線標示。', 'success');
          renderInspector();
        },
        clearTarget: (flightUid) => {
          state.removeTarget(flightUid);
          toast('目標價已清除。', 'success');
          renderInspector();
        },
        toggleUnitMin: (enabled) => {
          ui.drawerShowUnitMin = enabled !== false;
          renderInspector();
        },
        gaps: (enabled) => {
          const next = enabled === true;
          if (ui.inspectorGaps === next) return;
          ui.inspectorGaps = next;
          /* Repaint at once so the box's new state is visible, then fetch the timeline
           * the store only builds for `include_gaps`. The fresh token inside
           * fetchInspector keeps an older response from winning the race. */
          renderInspector();
          refreshInspector();
        },
        copyCli: () => {
          copyText(cliCommand(data.row || {}), '命令列指令已複製到剪貼簿。');
        },
        restoreFocus: () => {
          if (ui.nodes.main && typeof ui.nodes.main.focus === 'function') ui.nodes.main.focus();
        },
      },
    });
    clear(mount);
    mount.appendChild(node);
  }

  function syncInspector(url) {
    const uid = typeof url.inspect === 'string' ? url.inspect : '';
    if (uid === '') {
      teardownInspector();
      return;
    }
    if (ui.inspectorPending === uid) return;
    if (ui.inspector !== null && ui.inspector.uid === uid && ui.nodes.drawer && ui.nodes.drawer.childNodes.length > 0) {
      return;
    }
    openInspector(uid, { sync: true, trigger: ui.trigger });
  }

  /**
   * `flightsearch history --leg <leg> --date <date> [--flight <number>]` reproduces exactly
   * what the drawer is showing, from the same SQLite file, without the browser.
   */
  function cliCommand(row) {
    const parts = ['flightsearch history'];
    if (row && typeof row.leg === 'string' && row.leg !== '') parts.push('--leg ' + shellQuote(row.leg));
    if (row && typeof row.departure_date === 'string' && row.departure_date !== '') {
      parts.push('--date ' + shellQuote(row.departure_date));
    }
    if (row && typeof row.return_date === 'string' && row.return_date !== '') {
      parts.push('--return-date ' + shellQuote(row.return_date));
    }
    if (row && typeof row.flight_number === 'string' && row.flight_number !== '') {
      parts.push('--flight ' + shellQuote(row.flight_number));
    }
    if (row && typeof row.return_flight_number === 'string' && row.return_flight_number !== '') {
      parts.push('--return-flight ' + shellQuote(row.return_flight_number));
    }
    parts.push('--by-flight');
    return parts.join(' ');
  }

  /* ---------------------------------------------------------------- */
  /* Clipboard and CSV                                                 */
  /* ---------------------------------------------------------------- */

  async function copyText(text, okMessage) {
    const value = typeof text === 'string' ? text : '';
    if (value === '') {
      toast('目前沒有可複製的內容。', 'warn');
      return false;
    }
    const clipboard = win.navigator && win.navigator.clipboard ? win.navigator.clipboard : null;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(value);
        toast(okMessage, 'success');
        return true;
      } catch {
        /* Fall through to the honest message: no silent failure. */
      }
    }
    toast('這個瀏覽器拒絕了剪貼簿存取 \u2014 請選取文字後手動複製。', 'warn');
    return false;
  }

  function copyUrl() {
    const location = win.location || globalThis.location;
    const href = location && typeof location.href === 'string' ? location.href : '';
    return copyText(href, '網址已複製 \u2014 可還原這個檢視。');
  }

  function exportCsv() {
    const payload = ui.cache.search;
    const rows =
      payload && payload.result && Array.isArray(payload.result.rows) ? payload.result.rows : [];
    if (rows.length === 0) {
      toast('這一頁沒有可匯出的結果。請放寬篩選條件後再試一次。', 'warn');
      return;
    }
    const table = rows.map((row) =>
      CSV_COLUMNS.map((key) => {
        if (!row) return '';
        if (key === 'at_low') return isAtLow(row) ? 'true' : 'false';
        return row[key];
      }),
    );
    /* dom.toCsv quotes RFC 4180 and neutralises formula leaders, so a hostile
     * `booking_url` or `airline_name` cannot become a live formula in the sheet. */
    const text = toCsv(CSV_COLUMNS, table);
    const url = currentUrl();
    const name = 'flights-' + (url.from !== '' ? url.from : 'all') + '.csv';
    if (typeof win.Blob !== 'function' || !win.URL || typeof win.URL.createObjectURL !== 'function') {
      toast('這個瀏覽器無法建立下載檔案。', 'error');
      return;
    }
    const blob = new win.Blob([text], { type: 'text/csv;charset=utf-8' });
    const href = win.URL.createObjectURL(blob);
    const link = el('a', { href, download: name });
    if (doc.body) doc.body.appendChild(link);
    link.click();
    if (typeof link.remove === 'function') link.remove();
    win.setTimeout(() => win.URL.revokeObjectURL(href), 0);
    toast('已將 ' + rows.length + ' 筆資料匯出至 ' + name + '。', 'success');
  }

  /* ---------------------------------------------------------------- */
  /* Start                                                             */
  /* ---------------------------------------------------------------- */

  /**
   * The uid the drawer is ACTUALLY showing (or loading), independent of `paintedUrl`.
   * `paintedUrl` only tracks route paints, and an inspect-only navigation repaints no
   * route — which is exactly the case Back to the pre-inspect entry exercises.
   */
  function drawerUid() {
    const mount = ui.nodes.drawer;
    if (!mount || mount.childNodes.length === 0) return '';
    if (ui.inspector !== null && typeof ui.inspector === 'object' && typeof ui.inspector.uid === 'string') {
      return ui.inspector.uid;
    }
    return ui.inspectorPending;
  }

  function start() {
    collectNodes();
    if (!ui.nodes.main) return null;
    buildTopbar();
    buildTabs();
    state.applyTheme(state.getTheme());
    syncChrome();
    syncTray();

    store.subscribe(() => {
      const url = currentUrl();
      const previous = ui.paintedUrl;
      const changed = previous === null ? ['url'] : changedKeys(previous, url);
      updateTabs();
      if (changed.length === 0) {
        /* The URL and the screen can still disagree about `inspect` even when every key
         * of `paintedUrl` matches: inspect changes never repaint a route, so `paintedUrl`
         * lags. Reconcile the drawer against the URL the subscriber just saw. */
        const wantInspect = typeof url.inspect === 'string' ? url.inspect : '';
        if (wantInspect !== drawerUid()) syncInspector(url);
        return;
      }
      const dataChanged = changed.some((key) => key !== 'inspect');
      if (!dataChanged) {
        syncInspector(url);
        return;
      }
      refreshRoute();
    });

    state.onPopState((next) => {
      ui.offset = 0;
      store.set('url', next);
    });

    if (doc.addEventListener) doc.addEventListener('keydown', onKeyDown);

    refreshRoute();
    refreshCompareRows();
    return {
      store,
      ui,
      refresh,
      go,
      destroy() {
        if (doc.removeEventListener) doc.removeEventListener('keydown', onKeyDown);
        if (api.cancelAll) api.cancelAll();
      },
    };
  }

  return { start, store, ui };
}

/**
 * Boot the shell against the real document. A module script is deferred, so the DOM is
 * already parsed; the `readyState` branch keeps the function safe if it is ever called
 * from a non-deferred context.
 *
 * @param {Object} [options]
 * @returns {Object|null}
 */
/**
 * 讓 `--idle-exit` 的計時器在這分頁開著時保持有效。
 *
 * 伺服器端（`web.serve`）會在「最後一次請求之後 N 秒」自己關掉，所以這個頁面必須
 * 持續送心跳；分頁關掉之後心跳停止，伺服器就會結束 —— 這就是「關掉網頁，伺服器也
 * 關掉」的機制。`pagehide` 另外送一次 `?bye=1`，讓關閉在幾秒內生效；重新整理時
 * 新頁面的請求會取消那個再見（伺服器端只要收到任何非 bye 請求就清除）。
 *
 * @param {Object} win window（測試可傳入 stub）
 * @param {Function} fetcher fetch 相容函式
 * @param {number} [intervalMs]
 * @returns {Function} 停止心跳（測試與 destroy 用）
 */
export function startHeartbeat(win, fetcher, intervalMs = 10000) {
  if (!win || typeof win.setInterval !== 'function' || typeof fetcher !== 'function') {
    return () => {};
  }
  const send = (url, init) => {
    try {
      const pending = fetcher(url, init);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      /* 關閉中的分頁送不出去是正常的，不是錯誤 */
    }
  };
  const beat = () => send('/?hb=1', { method: 'HEAD', cache: 'no-store' });
  const goodbye = () =>
    send('/?bye=1', { method: 'GET', cache: 'no-store', keepalive: true });
  const timer = win.setInterval(beat, intervalMs);
  if (typeof win.addEventListener === 'function') win.addEventListener('pagehide', goodbye);
  beat();
  return function stop() {
    if (typeof win.clearInterval === 'function') win.clearInterval(timer);
    if (typeof win.removeEventListener === 'function') win.removeEventListener('pagehide', goodbye);
  };
}

export function boot(options) {
  const shell = createShell(options);
  const doc = (options && options.document) || globalThis.document;
  if (doc && doc.readyState === 'loading') {
    const start = () => shell.start();
    doc.addEventListener('DOMContentLoaded', start, { once: true });
    return shell;
  }
  shell.start();
  const win = (options && options.window) || globalThis.window;
  if (win && typeof globalThis.fetch === 'function' && !isStaticSnapshot(win)) {
    // Keep the server's idle-exit timer alive while this tab exists. `just run` starts
    // it with `--idle-exit`, and closing the tab is what stops it. Static snapshot hosts
    // have no local server to keep alive.
    startHeartbeat(win, (url, init) => globalThis.fetch(url, init));
  }
  return shell;
}

const autoRoot = typeof document !== 'undefined' && document.getElementById ? document.getElementById('app') : null;
if (autoRoot) boot({ root: autoRoot });
