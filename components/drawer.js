/**
 * components/drawer.js — the slide-over flight inspector.
 *
 * `render(props)` returns an overlay + `role="dialog"` panel. Three behaviours are the
 * point of the component, and all three are DOM wiring rather than markup, so they are
 * implemented here instead of being left to the caller:
 *
 *   FOCUS IN     On open the panel (its close button) is focused, so `Esc` and Tab land
 *                inside the dialog. `focusDrawer(node)` is exported for callers that
 *                append the node after `render()` and want the focus to happen then.
 *   FOCUS OUT    Closing restores focus to the trigger. The caller passes the element
 *                that opened the drawer (`returnFocus`, an element or a thunk), because
 *                only the caller knows which card was clicked. `restoreFocus()` is the
 *                exported mechanism; every close path — the × button, the scrim, `Esc`,
 *                and a sibling switch — goes through it.
 *   NO COLLATERAL The drawer never touches the list underneath it: it does not re-render
 *                the search view, does not set `body { overflow: hidden }` (which loses
 *                the scroll position on several platforms) and does not rewrite the URL
 *                filters. Filters and scroll survive because nothing mutates them; the
 *                only thing a close does is remove this node.
 *
 * A sibling switch calls `on.inspect(uid)` — the caller's handler re-fetches that flight's
 * history and re-renders. This module never patches its own content in place, because
 * "the header changed but the curve did not" is the failure mode the requirement names.
 *
 * Every database string (airline name, flight number, airport codes, `layovers_json`,
 * `booking_url`) is a Text node created by `el()`. `booking_url` must survive
 * `safeBookingUrl`; when it does not, no anchor is emitted at all.
 */

import { el, fmtPrice, fmtClock, pct, signed, safeBookingUrl } from '../dom.js';
import { historyCurve } from '../charts.js';
import { targetMet } from '../state.js';
import { airlineName, cityName, stopsName } from '../i18n.js';

const EM_DASH = '\u2014';
const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];

/**
 * Whether the last render represented an OPEN drawer. `render` builds a fresh tree every
 * call, so it cannot see the previous one; this flag is what makes the initial focus a
 * closed->open TRANSITION. Re-rendering an open drawer (star, target, gap toggle) must not
 * yank focus back to the close button. `restoreFocus` (every close path) and
 * `render({open:false})` clear it.
 */
let drawerOpen = false;

/* Deliberately duplicated per module (see views/overview.js's note). */
function finite(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function deltaClass(value) {
  const number = finite(value);
  if (number === null) return 'delta delta--unknown';
  if (number < 0) return 'delta delta--down';
  if (number > 0) return 'delta delta--up';
  return 'delta delta--flat';
}

function badge(text, modifier) {
  return el('span', { class: modifier ? 'badge badge--' + modifier : 'badge' }, text);
}

/**
 * An unsigned percentage for a proportion. `pct()` signs its output because it formats a
 * delta; a percentile is a position, not a move.
 */
function percentText(value) {
  const number = finite(value);
  if (number === null) return EM_DASH;
  return Math.round(number) + '%';
}

function bookLink(url, label) {
  const safe = safeBookingUrl(url);
  if (safe === '') return null;
  return el(
    'a',
    { class: 'btn btn--sm', href: safe, target: '_blank', rel: 'noopener noreferrer' },
    label || '訂票 \u2197',
  );
}

/**
 * Render a UTC ISO stamp as readable text WITH its zone (`2026-01-03 00:00 UTC`).
 *
 * `fmtClock` slices `HH:MM` out of a stamp and is only valid for airport-local
 * departure/arrival clocks. `captured_at` is UTC (`_to_utc_iso`), so slicing it would show
 * a Taipei reader the capture hour eight hours early with nothing saying so. This is the
 * same projection app.js and views/system.js render those stamps through.
 *
 * @param {*} value
 * @returns {string}
 */
function stampText(value) {
  if (typeof value !== 'string' || value === '') return EM_DASH;
  const text = value.trim();
  const body = text.length >= 16 ? text.slice(0, 10) + ' ' + text.slice(11, 16) : text;
  const offset = /([+-]\d{2}:\d{2})$/.exec(text);
  if (offset === null) return body + ' UTC';
  return body + ' ' + (offset[1] === '+00:00' ? 'UTC' : offset[1]);
}

/**
 * The OUTBOUND arrival clock. `arrival_at` is the RETURN leg's arrival on a round trip
 * (`outbound_arrival_at` is its own column), so the outbound row must read the explicit
 * column and fall back only for the one-way shape that has no such column.
 */
function outboundArrival(flight) {
  if (typeof flight.outbound_arrival_at === 'string' && flight.outbound_arrival_at !== '') {
    return flight.outbound_arrival_at;
  }
  return flight.arrival_at;
}

function durationText(minutes) {
  const total = finite(minutes);
  if (total === null) return EM_DASH;
  const whole = Math.max(0, Math.round(total));
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (hours === 0) return rest + '分';
  return rest === 0 ? hours + '小時' : hours + '小時' + rest + '分';
}

/** `2027-05-01` -> `2027-05-01 Thu`. */
function dateWithWeekday(date) {
  if (typeof date !== 'string' || date.length < 10) return date || EM_DASH;
  const parsed = new Date(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))),
  );
  if (Number.isNaN(parsed.getTime())) return date;
  return date + ' ' + WEEKDAYS[parsed.getUTCDay()];
}

/** Parse `layovers_json` into `{dir, airport, duration_min, overnight, change_of_airport}` entries. */
function parsedLayovers(raw) {
  if (typeof raw !== 'string' || raw === '') return [];
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const entries = [];
  for (const item of parsed) {
    if (item === null || typeof item !== 'object') continue;
    const code = item.airport || item.code || item.iata || item.airport_code || item.station;
    if (typeof code !== 'string' || code === '' || code.length > 8) continue;
    const rawDir = typeof item.dir === 'string' ? item.dir.trim().toLowerCase() : '';
    const dir = rawDir === 'ret' || rawDir === 'return' ? 'ret' : 'out';
    entries.push({
      dir,
      airport: code,
      duration_min: finite(item.duration_min),
      overnight: item.overnight === true || item.overnight === 1,
      change_of_airport: item.change_of_airport === true || item.change_of_airport === 1,
    });
  }
  return entries;
}

function layoverNodes(entries) {
  if (!entries || entries.length === 0) return null;
  const parts = entries.map((entry) => {
    const bits = [entry.airport];
    if (entry.duration_min !== null) bits.push('(' + durationText(entry.duration_min) + ')');
    return el(
      'span',
      { class: 'row' },
      el('span', { class: 'badge badge--neutral' }, bits.join(' ')),
      entry.overnight ? badge('過夜', 'sched') : null,
      entry.change_of_airport ? badge('更換機場', 'selfxfer') : null,
    );
  });
  return el('div', { class: 'row wrap' }, el('span', { class: 'timeline__meta' }, '經由'), parts);
}

function stopsText(row, stopsField = 'stops') {
  const raw = row[stopsField] !== undefined && row[stopsField] !== null ? row[stopsField] : row.stops;
  const stops = finite(raw);
  if (stops === null) return '轉機次數未知';
  return stopsName(stops);
}

/* ------------------------------------------------------------------ */
/* Focus management                                                    */
/* ------------------------------------------------------------------ */

function resolveReturnFocus(source) {
  if (typeof source === 'function') {
    try {
      return source();
    } catch {
      return null;
    }
  }
  return source || null;
}

function focusNode(node) {
  if (!node || typeof node.focus !== 'function') return false;
  try {
    node.focus({ preventScroll: true });
    return true;
  } catch {
    try {
      node.focus();
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Focus the drawer's first control (its close button), falling back to the panel.
 * Exported so a caller that appends the node after `render()` can focus it at the right
 * moment; `render()` also schedules this itself for the common append-then-render order.
 */
export function focusDrawer(node) {
  if (!node) return false;
  const initial =
    typeof node.querySelector === 'function' ? node.querySelector('[data-drawer-initial]') : null;
  return focusNode(initial || node);
}

/**
 * Give focus back to the element that opened the drawer. Returns true when something
 * accepted focus. Exported for the same reason as `focusDrawer`.
 */
export function restoreFocus(source) {
  drawerOpen = false;
  const target = resolveReturnFocus(source);
  if (target && typeof target.isConnected === 'boolean' && target.isConnected === false) {
    return false;
  }
  return focusNode(target);
}

function scheduleFocus(node) {
  if (typeof queueMicrotask === 'function') {
    queueMicrotask(() => {
      // Skip a node the caller never attached: focusing a detached element is a no-op
      // that also steals focus from the page for a frame in some browsers.
      if (typeof node.isConnected === 'boolean' && node.isConnected === false) return;
      focusDrawer(node);
    });
    return;
  }
  focusDrawer(node);
}

/* ------------------------------------------------------------------ */
/* Sections                                                           */
/* ------------------------------------------------------------------ */

function itinerarySection(flight) {
  const parts = [];
  const origin = cityName(flight.origin);
  const destination = cityName(flight.destination);
  const layovers = parsedLayovers(flight.layovers_json);
  const outLayovers = layovers.filter((entry) => entry.dir === 'out');
  const retLayovers = layovers.filter((entry) => entry.dir === 'ret');
  parts.push(
    el(
      'div',
      { class: 'timeline__row' },
      el('span', { class: 'timeline__dot' }),
      el(
        'span',
        { class: 'stack stack--tight' },
        el(
          'span',
          { class: 'timeline__label' },
          origin + ' \u2192 ' + destination + ' \u00b7 去程',
        ),
        el(
          'span',
          { class: 'timeline__meta' },
          dateWithWeekday(flight.departure_date) +
            ' \u00b7 ' +
            fmtClock(flight.departure_at) +
            ' \u2192 ' +
            fmtClock(outboundArrival(flight)) +
            ' \u00b7 ' +
            durationText(
              flight.outbound_duration_min !== undefined && flight.outbound_duration_min !== null
                ? flight.outbound_duration_min
                : flight.duration_min,
            ) +
            ' \u00b7 ' +
            stopsText(flight, 'outbound_stops'),
        ),
        layoverNodes(outLayovers),
      ),
    ),
  );

  if (typeof flight.return_departure_at === 'string' && flight.return_departure_at !== '') {
    parts.push(
      el(
        'div',
        { class: 'timeline__row' },
        el('span', { class: 'timeline__dot' }),
        el(
          'span',
          { class: 'stack stack--tight' },
          el(
            'span',
            { class: 'timeline__label' },
            destination + ' \u2192 ' + origin + ' \u00b7 回程',
          ),
          el(
            'span',
            { class: 'timeline__meta' },
            dateWithWeekday(flight.return_date) +
              ' \u00b7 ' +
              fmtClock(flight.return_departure_at) +
              ' \u2192 ' +
              fmtClock(flight.arrival_at) +
              ' \u00b7 ' +
              durationText(flight.return_duration_min) +
              ' \u00b7 ' +
              stopsText(flight, 'return_stops'),
          ),
          layoverNodes(retLayovers),
        ),
      ),
    );
  }

  return el(
    'div',
    { class: 'drawer__section' },
    el('h3', null, '行程'),
    el('div', { class: 'timeline' }, parts),
    el(
      'div',
      { class: 'row wrap' },
      flight.self_transfer === true || flight.self_transfer === 1 ? badge('自行轉機', 'selfxfer') : null,
      flight.mixed_cabin === true || flight.mixed_cabin === 1 ? badge('混艙', 'mixed') : null,
      finite(flight.nights) !== null ? badge(String(flight.nights) + ' 晚', 'neutral') : null,
    ),
  );
}

function scheduleBanner(flight) {
  if (flight.schedule_changed !== true) return null;
  const before = fmtClock(flight.first_departure_at);
  const after = fmtClock(flight.latest_departure_at);
  if (before === '--:--' && after === '--:--') {
    return el(
      'div',
      { class: 'banner banner--warn' },
      el('span', { class: 'small' }, '時刻異動提醒：自首次掃描後，出發時間已變動。'),
    );
  }
  return el(
    'div',
    { class: 'banner banner--warn' },
    el(
      'span',
      { class: 'small' },
      '時刻異動提醒：出發時間由 ' + before + ' \u2192 ' + after + '。',
    ),
  );
}

function kpiMiniGrid(summary, currency) {
  const samples = finite(summary.samples);
  const total = finite(summary.total_batches);
  const code = typeof currency === 'string' ? currency : '';
  const pair = (label, value, className) =>
    el(
      'div',
      { class: 'kpi' },
      el('span', { class: 'kpi__label' }, label),
      el('span', { class: className ? 'kpi__value ' + className : 'kpi__value' }, value),
    );
  return el(
    'div',
    { class: 'kpi-grid' },
    pair('最低', fmtPrice(summary.best_price !== undefined ? summary.best_price : summary.min_price, code)),
    pair('中位數', fmtPrice(summary.median_price, code)),
    pair('最高', fmtPrice(summary.max_price, code)),
    pair('最新', fmtPrice(summary.latest_price, code)),
    el(
      'div',
      { class: 'kpi' },
      el('span', { class: 'kpi__label' }, '淨變動'),
      el(
        'span',
        { class: 'kpi__value ' + deltaClass(summary.net_delta) },
        signed(summary.net_delta),
      ),
      el('span', { class: 'kpi__sub' }, finite(summary.net_delta_pct) === null ? '首次出現' : pct(summary.net_delta_pct)),
    ),
    pair('出現率', samples === null || total === null ? EM_DASH : samples + '/' + total, null),
    pair('波動度', finite(summary.price_stddev) === null ? EM_DASH : String(summary.price_stddev)),
    pair('百分位', finite(summary.percentile_rank) === null ? EM_DASH : percentText(summary.percentile_rank), null),
  );
}

function batchTable(rows, includeGaps, actions) {
  const body = rows.map((row) =>
    el(
      'tr',
      null,
      el('td', { class: 'nowrap' }, stampText(row.captured_at)),
      el(
        'td',
        { class: 'num price' },
        row.status === 'absent' ? badge('未出現', 'gone') : fmtPrice(row.price),
      ),
      el('td', { class: 'num' }, row.status === 'absent' ? EM_DASH : el('span', { class: deltaClass(row.prev_delta) }, signed(row.prev_delta))),
      el('td', { class: 'num' }, row.status === 'absent' ? EM_DASH : finite(row.from_low) === null ? EM_DASH : '+' + fmtPrice(row.from_low)),
      el('td', { class: 'num' }, fmtPrice(row.unit_batch_min)),
      el('td', { class: 'num' }, finite(row.missed_batches_since_prev) === null ? '' : String(row.missed_batches_since_prev)),
      el('td', null, row.status === 'absent' ? null : bookLink(row.booking_url, '\u2197')),
    ),
  );

  return el(
    'div',
    { class: 'stack' },
    el(
      'label',
      { class: 'row small muted' },
      el('input', {
        type: 'checkbox',
        checked: includeGaps ? true : null,
        on: {
          change: (event) => {
            if (typeof actions.gaps === 'function') {
              actions.gaps(event && event.target ? event.target.checked === true : false);
            }
          },
        },
      }),
      '顯示掃描缺口',
    ),
    el(
      'div',
      { class: 'table-wrap' },
      el(
        'table',
        { class: 'data-table data-table--compact' },
        el(
          'thead',
          null,
          el(
            'tr',
            null,
            el('th', { scope: 'col' }, '擷取時間'),
            el('th', { scope: 'col', class: 'num' }, '票價'),
            el('th', { scope: 'col', class: 'num' }, '較上次'),
            el('th', { scope: 'col', class: 'num' }, '較低點'),
            el('th', { scope: 'col', class: 'num' }, '單元最低價'),
            el('th', { scope: 'col', class: 'num' }, '漏掃'),
            el('th', { scope: 'col' }, ''),
          ),
        ),
        el('tbody', null, body),
      ),
    ),
  );
}

function siblingList(siblings, currentUid, actions) {
  return el(
    'div',
    { class: 'stack stack--tight' },
    siblings.map((sibling) => {
      const uid = String(sibling.flight_uid || '');
      const current = uid !== '' && uid === String(currentUid || '');
      return el(
        'button',
        {
          class: 'btn btn--sm',
          type: 'button',
          'aria-pressed': current ? 'true' : 'false',
          disabled: current ? true : null,
          dataset: { uid },
          on: {
            click: () => {
              if (typeof actions.inspect === 'function') actions.inspect(uid);
            },
          },
        },
        airlineName(sibling.airline, sibling.airline_name, sibling.airline) +
          ' ' +
          String(sibling.flight_number || '') +
          ' \u00b7 ' +
          fmtPrice(sibling.latest_price, sibling.currency),
      );
    }),
  );
}

/* ------------------------------------------------------------------ */
/* render                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {{
 *   open?: boolean,
 *   flight?: Object,
 *   history?: Object|null,
 *   siblings?: Array,
 *   target?: number|null,
 *   includeGaps?: boolean,
 *   returnFocus?: Element|Function|null,
 *   on?: {close?: Function, inspect?: Function, star?: Function, compare?: Function,
 *         setTarget?: Function, gaps?: Function, copyCli?: Function, restoreFocus?: Function},
 * }} props
 * @returns {Element}
 */
export function render(props) {
  const input = props !== null && typeof props === 'object' ? props : {};
  const actions = input.on !== null && typeof input.on === 'object' ? input.on : {};
  const flight = input.flight !== null && typeof input.flight === 'object' ? input.flight : {};
  const history = input.history !== null && typeof input.history === 'object' ? input.history : null;
  const schedule = history && history.schedule && typeof history.schedule === 'object' ? history.schedule : flight;
  const summary = history && history.summary && typeof history.summary === 'object' ? history.summary : flight;
  const points = history && Array.isArray(history.points) ? history.points : [];
  const timeline = history && Array.isArray(history.timeline) ? history.timeline : [];
  const siblings = Array.isArray(input.siblings) ? input.siblings : [];
  const includeGaps = input.includeGaps === true;
  const uid = String(flight.flight_uid || (history && history.identity ? history.identity.flight_uid : '') || '');

  const identity = history && history.identity && typeof history.identity === 'object' ? history.identity : flight;
  const titleParts = [];
  const carrier = airlineName(identity.airline, identity.airline_name, identity.airline);
  if (carrier !== EM_DASH) titleParts.push(carrier);
  if (typeof identity.flight_number === 'string' && identity.flight_number !== '') titleParts.push(identity.flight_number);
  const outTitle = titleParts.length > 0 ? titleParts.join(' ') : '航班';
  const title =
    typeof identity.return_flight_number === 'string' && identity.return_flight_number !== ''
      ? outTitle + ' \u21a9 ' + identity.return_flight_number
      : outTitle;

  /* `schedule` carries the flight's own clocks (it wins over the row's cache of them), so
   * the header line reads it too — otherwise a bookmarked `?inspect=` with no cached row
   * would print the RETURN arrival as the outbound one. */
  const line = Object.assign({}, flight, schedule);
  const subtitle =
    cityName(line.origin) +
    ' \u2192 ' +
    cityName(line.destination) +
    ' \u00b7 ' +
    dateWithWeekday(line.departure_date) +
    ' \u00b7 ' +
    fmtClock(line.departure_at) +
    ' \u2192 ' +
    fmtClock(outboundArrival(line));

  /** One close path for every trigger, so focus restoration cannot be forgotten. */
  function close(reason) {
    if (typeof actions.close === 'function') actions.close(reason);
    const restored = restoreFocus(input.returnFocus);
    if (!restored && typeof actions.restoreFocus === 'function') actions.restoreFocus();
  }

  const closeButton = el(
    'button',
    {
      class: 'btn btn--icon btn--ghost drawer__close',
      type: 'button',
      'aria-label': '關閉航班詳細資料',
      dataset: { drawerClose: 'true', drawerInitial: 'true' },
      on: {
        click: (event) => {
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
          close('button');
        },
      },
    },
    '\u00d7',
  );

  const stars = el(
    'button',
    {
      class: 'btn btn--sm btn--ghost star-toggle',
      type: 'button',
      'aria-pressed': input.starred === true ? 'true' : 'false',
      on: { click: () => { if (typeof actions.star === 'function') actions.star(uid); } },
    },
    '\u2605',
  );

  const compare = el(
    'button',
    {
      class: 'btn btn--sm btn--ghost',
      type: 'button',
      'aria-pressed': input.compared === true ? 'true' : 'false',
      on: { click: () => { if (typeof actions.compare === 'function') actions.compare(uid); } },
    },
    '\u21c4',
  );

  const targetValue = finite(input.target);
  const isTargetMet =
    targetValue !== null && targetMet(uid, summary.latest_price, targetValue);
  const showUnitMin = input.showUnitMin !== false;
  let latestPointUrl = '';
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const candidate = points[i] && points[i].booking_url ? safeBookingUrl(points[i].booking_url) : '';
    if (candidate !== '') {
      latestPointUrl = candidate;
      break;
    }
  }
  const effectiveBookUrl =
    flight.booking_url || (summary && summary.best_booking_url) || latestPointUrl || '';

  const gapStamps = timeline
    .filter((row) => row && row.status === 'absent' && typeof row.captured_at === 'string')
    .map((row) => ({ captured_at: row.captured_at }));
  const axis =
    timeline.length > 0
      ? timeline.map((row) => row.captured_at).filter((stamp) => typeof stamp === 'string' && stamp !== '')
      : undefined;

  const chart =
    points.length === 0 && timeline.length === 0
      ? el('div', { class: 'chart__empty', role: 'status' }, '尚無價格歷史')
      : historyCurve(points, {
          width: 560,
          height: 260,
          unitMin: showUnitMin ? points : [],
          target: targetValue,
          gaps: gapStamps,
          axis,
          label: '同航班價格歷史',
        });

  const panel = el(
    'div',
    {
      class: 'drawer is-open',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'drawer-title',
      tabindex: '-1',
      dataset: { uid },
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
          el('h2', { class: 'drawer__title', id: 'drawer-title' }, title),
          el('p', { class: 'drawer__sub' }, subtitle),
        ),
        el(
          'span',
          { class: 'drawer__actions' },
          isTargetMet ? badge('已達目標價', 'low') : null,
          stars,
          compare,
          bookLink(effectiveBookUrl),
          closeButton,
        ),
      ),
      el(
        'div',
        { class: 'drawer__body' },
        scheduleBanner(schedule),
        itinerarySection(Object.assign({}, flight, schedule)),
        el(
          'div',
          { class: 'drawer__section' },
          el(
            'div',
            { class: 'row row--between' },
            el('h3', null, '同航班價格走勢'),
            el(
              'button',
              {
                class: 'btn btn--sm btn--ghost',
                type: 'button',
                'aria-pressed': showUnitMin ? 'true' : 'false',
                on: {
                  click: () => {
                    if (typeof actions.toggleUnitMin === 'function') {
                      actions.toggleUnitMin(!showUnitMin);
                    }
                  },
                },
              },
              '單元最低價',
            ),
          ),
          chart,
        ),
        el('div', { class: 'drawer__section' }, el('h3', null, '摘要'), kpiMiniGrid(summary, flight.currency)),
        el(
          'div',
          { class: 'drawer__section' },
          el('h3', null, '批次紀錄'),
          batchTable(
            (timeline.length > 0 ? timeline : points).slice().reverse(),
            includeGaps,
            actions,
          ),
        ),
        siblings.length > 0
          ? el(
              'div',
              { class: 'drawer__section' },
              el('h3', null, '同查詢其他航班'),
              siblingList(siblings, uid, actions),
            )
          : null,
      ),
      el(
        'div',
        { class: 'drawer__foot' },
        el(
          'div',
          { class: 'field' },
          el('span', { class: 'field__label' }, '目標價'),
          el(
            'form',
            {
              class: 'row',
              on: {
                submit: (event) => {
                  if (event && typeof event.preventDefault === 'function') event.preventDefault();
                  const form =
                    event && event.currentTarget && event.currentTarget.elements
                      ? event.currentTarget
                      : event && event.target
                        ? event.target
                        : null;
                  const node =
                    form && form.elements && form.elements.namedItem
                      ? form.elements.namedItem('target')
                      : null;
                  const value = node && typeof node.value === 'string' ? node.value : '';
                  if (typeof actions.setTarget === 'function') actions.setTarget(uid, value);
                },
              },
            },
            el('input', {
              class: 'input input--num',
              type: 'number',
              min: '1',
              step: '1',
              value: targetValue === null ? '' : String(targetValue),
              name: 'target',
            }),
            el('button', { class: 'btn btn--sm', type: 'submit' }, '設定'),
            targetValue !== null
              ? el(
                  'button',
                  {
                    class: 'btn btn--sm btn--ghost',
                    type: 'button',
                    on: {
                      click: () => {
                        if (typeof actions.clearTarget === 'function') {
                          actions.clearTarget(uid);
                        } else if (typeof actions.setTarget === 'function') {
                          actions.setTarget(uid, '');
                        }
                      },
                    },
                  },
                  '清除',
                )
              : null,
          ),
        ),
        el(
          'button',
          {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            on: { click: () => { if (typeof actions.copyCli === 'function') actions.copyCli(); } },
          },
          '複製 CLI 指令',
        ),
      ),
    ),
  );

  const overlay = el(
    'div',
    {
      class: 'overlay is-open',
      dataset: { drawerOverlay: 'true' },
      on: {
        click: (event) => {
          // Only a click on the scrim itself closes: a click inside the panel bubbles here
          // and must not dismiss the dialog the user is reading.
          if (event && event.target === event.currentTarget) close('overlay');
        },
        keydown: (event) => {
          if (event && event.key === 'Escape') {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            close('escape');
          }
        },
      },
    },
    panel,
  );

  const open = input.open !== false;
  if (open && !drawerOpen) scheduleFocus(panel);
  drawerOpen = open;
  return overlay;
}
