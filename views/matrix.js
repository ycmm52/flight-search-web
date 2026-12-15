/**
 * views/matrix.js — the Matrix & Calendar workspace.
 *
 * Pure render over `/api/v1/report` (which already groups cells per route+currency) and
 * `/api/v1/calendar` (days, by_weekday, by_nights). The view draws three things:
 *
 *   1. a depart x return heatmap per (route, currency) group, toggleable between
 *      Latest / Best / Delta vs low, where clicking a cell drills into that date pair;
 *   2. a Mon-Sun month calendar of the daily cheapest fare;
 *   3. the weekday and stay-length bar charts, which come from `charts.js` — this module
 *      never draws its own `<svg>`.
 *
 * Currency is a partition key, not a formatting detail: TWD and JPY are never summed,
 * averaged or placed on the same heatmap. Every chart call therefore receives rows from
 * exactly one currency.
 *
 * All database-derived strings (route labels, airport codes, currency codes) reach the
 * tree as Text nodes through `el()`.
 */

import { el, fmtClock, fmtPrice } from '../dom.js';
import { weekdayBars, stayBars, emptyState } from '../charts.js';
import { airlineName, cityName, legName, stopsName, tripTypeName } from '../i18n.js';

const EM_DASH = '\u2014';
const WEEKDAY_SHORT = ['週一', '週二', '週三', '週四', '週五', '週六', '週日'];
const MONTH_NAMES = [
  '1月', '2月', '3月', '4月', '5月', '6月',
  '7月', '8月', '9月', '10月', '11月', '12月',
];

/* Deliberately duplicated per module (see views/overview.js's note). */
function finite(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function badge(text, modifier) {
  return el('span', { class: modifier ? 'badge badge--' + modifier : 'badge' }, text);
}

function currencyOf(value) {
  return typeof value === 'string' && value !== '' ? value : '';
}

/* ------------------------------------------------------------------ */
/* Heatmap                                                            */
/* ------------------------------------------------------------------ */

const METRICS = [
  { value: 'latest', label: '最新' },
  { value: 'best', label: '歷史最低' },
  { value: 'delta', label: '與低點差' },
];

/** The numeric value a cell shows under the current metric, or null. */
export function cellValue(cell, metric) {
  if (cell === null || typeof cell !== 'object') return null;
  if (metric === 'best') return finite(cell.best_price);
  if (metric === 'delta') {
    const fromLow = finite(cell.from_low);
    return fromLow === null ? null : fromLow;
  }
  return finite(cell.latest_price);
}

/**
 * 1..5, darkest for the CHEAPEST cell in the group: the eye should land on the fare
 * worth clicking, not on the expensive end of the grid.
 */
function intensity(value, low, high) {
  if (value === null) return '';
  if (!(high > low)) return 'matrix__cell--i3';
  const position = (value - low) / (high - low);
  const step = Math.min(4, Math.max(0, Math.floor(position * 5)));
  return 'matrix__cell--i' + (5 - step);
}

function cellText(value, metric) {
  if (value === null) return EM_DASH;
  // The cell is 42x26 px and the currency is already in the group header and the tooltip,
  // so a `TWD 12,400` string here would be clipped to nonsense. Bare number, one place
  // for the unit.
  if (metric === 'delta') return value === 0 ? '= 低點' : '+' + fmtPrice(value, '');
  return fmtPrice(value, '');
}

function rowDetailHint(row) {
  if (!row || typeof row !== 'object') return '';
  if (row.outbound_carrier || row.return_carrier) {
    const outC = airlineName(row.outbound_carrier || '', '', row.outbound_carrier || '');
    const retC = airlineName(row.return_carrier || '', '', row.return_carrier || '');
    const outNum = typeof row.out_flight_number === 'string' && row.out_flight_number !== '' ? row.out_flight_number : '';
    const retNum = typeof row.return_flight_number === 'string' && row.return_flight_number !== '' ? row.return_flight_number : '';
    const outClock = fmtClock(row.out_departure_at);
    const retClock = fmtClock(row.return_departure_at);
    const parts = [];
    if (outC !== EM_DASH || outNum !== '') {
      parts.push('去 ' + [outC !== EM_DASH ? outC : '', outNum, outClock !== '--:--' ? outClock : ''].filter(Boolean).join(' '));
    }
    if (retC !== EM_DASH || retNum !== '') {
      parts.push('回 ' + [retC !== EM_DASH ? retC : '', retNum, retClock !== '--:--' ? retClock : ''].filter(Boolean).join(' '));
    }
    return parts.join(' / ');
  }
  const carrier = airlineName(row.latest_airline || '', '', row.latest_airline || '');
  const num = typeof row.flight_number === 'string' ? row.flight_number : '';
  const dep = fmtClock(row.departure_at);
  const arr = fmtClock(row.outbound_arrival_at || row.arrival_at);
  const stops = finite(row.outbound_stops);
  const bits = [];
  if (carrier !== EM_DASH) bits.push(carrier);
  if (num !== '') bits.push(num);
  if (dep !== '--:--') bits.push(dep + (arr !== '--:--' ? '\u2192' + arr : ''));
  if (stops !== null) bits.push(stopsName(stops));
  return bits.join(' ');
}

function rowIndex(reportRows) {
  const map = new Map();
  for (const row of Array.isArray(reportRows) ? reportRows : []) {
    if (!row || typeof row !== 'object') continue;
    const dep = String(row.departure_date || '');
    const ret = String(row.return_date || '');
    const cur = String(row.currency || '');
    const route =
      row.return_origin || row.return_destination
        ? String(row.origin || '') + '-' + String(row.destination || '') + ' / ' + String(row.return_origin || '') + '-' + String(row.return_destination || '')
        : String(row.origin || '') + '-' + String(row.destination || '');
    map.set(route + '|' + cur + '|' + dep + '|' + ret, row);
  }
  return map;
}

function heatmapGroup(group, metric, actions, detailMap) {
  const currency = currencyOf(group.currency);
  const departures = Array.isArray(group.departures) ? group.departures : [];
  const rawReturns = Array.isArray(group.returns) ? group.returns : [];
  const columns = rawReturns.length > 0 ? rawReturns : [''];
  const cells = group.cells !== null && typeof group.cells === 'object' ? group.cells : {};

  let low = null;
  let high = null;
  for (const departure of departures) {
    for (const column of columns) {
      const value = cellValue(cells[departure + '|' + column], metric);
      if (value === null) continue;
      if (low === null || value < low) low = value;
      if (high === null || value > high) high = value;
    }
  }

  const header = el(
    'thead',
    null,
    el(
      'tr',
      null,
      el('th', { scope: 'col' }, '出發 \u2193 / 回程 \u2192'),
      columns.map((column) =>
        el('th', { scope: 'col' }, column === '' ? EM_DASH : column.slice(5)),
      ),
    ),
  );

  const rows = departures.map((departure) => {
    const weekday = WEEKDAY_SHORT[weekdayIndex(departure)];
    return el(
      'tr',
      null,
      el('th', { scope: 'row' }, departure.slice(5) + ' ' + weekday),
      columns.map((column) => {
        const cell = cells[departure + '|' + column] || null;
        if (cell === null) {
          return el('td', null, el('span', { class: 'matrix__cell matrix__cell--empty' }, EM_DASH));
        }
        const value = cellValue(cell, metric);
        const classes = ['matrix__cell', intensity(value, low, high)];
        if (cell.at_low === true) classes.push('matrix__cell--low');
        const detailRow =
          detailMap && typeof detailMap.get === 'function'
            ? detailMap.get(String(group.route || group.label || '') + '|' + currency + '|' + departure + '|' + column)
            : null;
        const hint = rowDetailHint(detailRow);
        return el(
          'td',
          null,
          el(
            'button',
            {
              class: classes.filter(Boolean).join(' '),
              type: 'button',
              title:
                departure +
                (column === '' ? '' : ' \u2192 ' + column) +
                ' \u00b7 ' +
                (finite(cell.nights) === null ? '單程' : finite(cell.nights) + ' 晚') +
                (hint !== '' ? ' \u00b7 最低：' + hint : ''),
              dataset: {
                departure: departure,
                returned: column,
                currency,
                origin: String(group.origin || ''),
                destination: String(group.destination || ''),
              },
              on: {
                click: () => {
                  if (typeof actions.drill === 'function') {
                    actions.drill({
                      departure_date: departure,
                      return_date: column,
                      currency,
                      origin: group.origin || '',
                      destination: group.destination || '',
                    });
                  }
                },
              },
            },
            cellText(value, metric),
          ),
        );
      }),
    );
  });

  return el(
    'section',
    { class: 'panel' },
    el(
      'div',
      { class: 'panel__head' },
      el('h3', { class: 'card__title' }, String(group.label || group.route || EM_DASH)),
      el(
        'span',
        { class: 'row small muted' },
        typeof group.origin === 'string' && typeof group.destination === 'string' && group.origin !== '' && group.destination !== ''
          ? badge(cityName(group.origin) + ' \u2192 ' + cityName(group.destination), 'neutral')
          : null,
        badge(currency || '?', 'neutral'),
        el('span', { class: 'tiny' }, departures.length + ' \u00d7 ' + (rawReturns.length || 1)),
      ),
    ),
    el('div', { class: 'panel__body' }, el('div', { class: 'table-wrap' }, el('table', { class: 'matrix' }, header, el('tbody', null, rows)))),
  );
}

/** UTC weekday index, Monday = 0, matching the API's `weekday_index`. */
function weekdayIndex(date) {
  if (typeof date !== 'string' || date.length < 10) return 0;
  const parsed = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
  if (Number.isNaN(parsed.getTime())) return 0;
  return (parsed.getUTCDay() + 6) % 7;
}

/* ------------------------------------------------------------------ */
/* Calendar                                                           */
/* ------------------------------------------------------------------ */

function monthLabel(month) {
  const index = Number(month.slice(5, 7)) - 1;
  return month.slice(0, 4) + '年' + (MONTH_NAMES[index] || month.slice(5, 7) + '月');
}

function calendarGrid(month, days, currency, actions) {
  const first = month + '-01';
  const leading = weekdayIndex(first);
  // The API emits one row per (departure_date, currency). `months` is already filtered to
  // the selected currency, so the grid must be too: keying by date alone lets a foreign
  // currency's row overwrite (or add) a day and render JPY fares under a TWD header.
  const byDate = new Map();
  for (const day of days) {
    if (day && typeof day === 'object' && typeof day.departure_date === 'string') {
      if (currency !== '' && day.currency !== currency) continue;
      byDate.set(day.departure_date, day);
    }
  }

  const cells = [];
  for (let index = 0; index < leading; index += 1) {
    cells.push(el('span', { class: 'cal__day cal__day--empty' }));
  }
  const lastDate = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0));
  const total = Number.isNaN(lastDate.getTime()) ? 31 : lastDate.getUTCDate();
  for (let dayNumber = 1; dayNumber <= total; dayNumber += 1) {
    const date = month + '-' + String(dayNumber).padStart(2, '0');
    const data = byDate.get(date);
    const dow = WEEKDAY_SHORT[weekdayIndex(date)];
    if (data === undefined) {
      cells.push(
        el(
          'span',
          { class: 'cal__day cal__day--empty' },
          el('span', { class: 'tiny muted' }, String(dayNumber)),
        ),
      );
      continue;
    }
    const price = finite(data.min_latest_price);
    const atLow = (finite(data.at_low_count) || 0) > 0;
    cells.push(
      el(
        'button',
        {
          class: 'cal__day' + (atLow ? ' cal__day--low' : ''),
          type: 'button',
          title:
            date +
            ' \u00b7 ' +
            (finite(data.flight_count) || 0) +
            ' 個航班 \u00b7 ' +
            (finite(data.drop_count) || 0) +
            ' 個降價',
          dataset: { date, currency },
          on: {
            click: () => {
              if (typeof actions.day === 'function') actions.day(date, currency);
            },
          },
        },
        el('span', { class: 'cal__dow' }, dow + ' ' + dayNumber),
        el('span', { class: 'cal__price' }, fmtPrice(price, '')),
        el(
          'span',
          { class: 'row' },
          atLow ? badge('=低點', 'low') : null,
          (finite(data.drop_count) || 0) > 0 ? badge('\u2193', 'drop') : null,
          data.stale === true ? badge('待更新', 'stale') : null,
        ),
      ),
    );
  }

  return el(
    'section',
    { class: 'panel' },
    el(
      'div',
      { class: 'panel__head' },
      el('h3', { class: 'card__title' }, monthLabel(month)),
      el('span', { class: 'small muted' }, currency),
    ),
    el(
      'div',
      { class: 'panel__body' },
      el('div', { class: 'cal' }, el('div', { class: 'cal__head' }, WEEKDAY_SHORT.map((name) => el('span', null, name))), el('div', { class: 'cal__grid' }, cells)),
    ),
  );
}

/* ------------------------------------------------------------------ */
/* Timing insights                                                    */
/* ------------------------------------------------------------------ */

function weekdayPanel(rows, currency) {
  const chart = weekdayBars(rows, { width: 640, height: 160, showValues: true, metric: 'avg_min_price' });
  return el(
    'section',
    { class: 'chart' },
    el(
      'div',
      { class: 'chart__head' },
      el('h3', { class: 'chart__title' }, '各星期平均票價'),
      el('span', { class: 'chart__value' }, currency || ''),
    ),
    chart,
    // `weekdayBars` emits geometry only; the axis labels are the caller's job and must
    // line up with the API's Monday=0 `weekday_index`.
    el('div', { class: 'cal__head' }, WEEKDAY_SHORT.map((name) => el('span', null, name))),
  );
}

/**
 * The bars the chart actually drew, in document order: `{value, index}` pairs read from the
 * rendered `<rect>` elements.
 *
 * `barChart` emits one `<rect>` per DISTINCT value that has a price (it skips empty
 * slots), caps the list at 40, and records the slot position in `data-index`. Deriving the
 * axis labels from the chart itself is the only way the strip and the bars cannot
 * disagree: recomputing the slots here would silently drift the day charts.js changes its
 * cap or its "has a price" rule, and a missing middle slot would shift every later label.
 */
function drawnBars(chart, attribute) {
  const bars = [];
  const walk = (node) => {
    if (!node || typeof node.getAttribute !== 'function') return;
    const value = node.getAttribute(attribute);
    if (typeof value === 'string' && value !== '') {
      const parsed = finite(node.getAttribute('data-index'));
      bars.push({ value, index: parsed === null ? bars.length : Math.max(0, Math.trunc(parsed)) });
    }
    const children = node.children;
    if (children && typeof children.length === 'number') {
      for (const child of children) walk(child);
    }
  };
  walk(chart);
  return bars;
}

function stayPanel(rows, currency) {
  const chart = stayBars(rows, { width: 640, height: 160, metric: 'avg_min_price' });
  const bars = drawnBars(chart, 'data-nights');
  const columns = bars.reduce((count, bar) => Math.max(count, bar.index + 1), 0);
  return el(
    'section',
    { class: 'chart' },
    el(
      'div',
      { class: 'chart__head' },
      el('h3', { class: 'chart__title' }, '各停留天數平均票價'),
      el('span', { class: 'chart__value' }, currency || ''),
    ),
    chart,
    // One label per DRAWN bar, pinned to that bar's own slot, inside a grid whose column
    // count matches the chart's slots. A fixed 7-column strip under a 2- or 40-bar chart
    // labels the wrong bar (and `.cal__head` is exactly that 7-column grid, so it is not
    // reused here).
    columns > 0
      ? el(
          'div',
          {
            class: 'chart__labels',
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(' + columns + ', minmax(0, 1fr))',
              gap: '2px',
              fontSize: 'var(--text-xs)',
              color: 'var(--muted)',
              textAlign: 'center',
            },
          },
          bars.map((bar) =>
            el('span', { style: { gridColumnStart: String(bar.index + 1) } }, bar.value + ' 晚'),
          ),
        )
      : null,
  );
}

/* ------------------------------------------------------------------ */
/* render                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {{
 *   report?: {mode?: string, name?: string, metric?: string, rows?: Array,
 *             total_rows?: number, currencies?: Array, heatmaps?: Array},
 *   calendar?: {currencies?: Array, days?: Array, by_weekday?: Array, by_nights?: Array},
 *   metric?: 'latest'|'best'|'delta',
 *   currency?: string,
 *   on?: {metric?: Function, currency?: Function, drill?: Function, day?: Function},
 * }} props
 * @returns {Element}
 */
export function render(props) {
  const input = props !== null && typeof props === 'object' ? props : {};
  const report = input.report !== null && typeof input.report === 'object' ? input.report : {};
  const calendar = input.calendar !== null && typeof input.calendar === 'object' ? input.calendar : {};
  const actions = input.on !== null && typeof input.on === 'object' ? input.on : {};
  const metric = input.metric === 'best' || input.metric === 'delta' ? input.metric : 'latest';
  const heatmaps = (Array.isArray(report.heatmaps) ? report.heatmaps : []).filter(
    (group) => group !== null && typeof group === 'object',
  );
  const days = Array.isArray(calendar.days) ? calendar.days : [];
  const byWeekday = Array.isArray(calendar.by_weekday) ? calendar.by_weekday : [];
  const byNights = Array.isArray(calendar.by_nights) ? calendar.by_nights : [];

  const legs = Array.isArray(input.legs) ? input.legs : [];
  const trips = Array.isArray(input.trips) ? input.trips : [];
  const scope = input.scope !== null && typeof input.scope === 'object' ? input.scope : {};
  const scopeMode = scope.mode === 'trip' ? 'trip' : 'leg';
  const scopeValue =
    scopeMode === 'trip'
      ? 'trip:' + String(scope.trip || report.name || '')
      : 'leg:' + String(scope.leg || report.name || '');

  const currencies = Array.from(
    new Set(
      [
        ...(Array.isArray(report.currencies) ? report.currencies : []),
        ...(Array.isArray(calendar.currencies) ? calendar.currencies : []),
        ...days.map((day) => (day && day.currency) || ''),
        ...byWeekday.map((row) => (row && row.currency) || ''),
      ].filter((value) => typeof value === 'string' && value !== ''),
    ),
  ).sort();
  const currency =
    typeof input.currency === 'string' &&
    input.currency !== '' &&
    (currencies.length === 0 || currencies.includes(input.currency))
      ? input.currency
      : currencies.length > 0
        ? currencies[0]
        : '';

  const scopeSelector =
    legs.length > 0 || trips.length > 0
      ? el(
          'label',
          { class: 'field' },
          el('span', { class: 'field__label' }, '範圍'),
          el(
            'select',
            {
              class: 'select',
              name: 'matrix_scope',
              dataset: { matrixScope: 'true' },
              on: {
                change: (event) => {
                  const val = event && event.target ? String(event.target.value || '') : '';
                  const [m, ...rest] = val.split(':');
                  const targetName = rest.join(':');
                  if (typeof actions.scope === 'function') {
                    actions.scope(
                      m === 'trip'
                        ? { mode: 'trip', trip: targetName, leg: '' }
                        : { mode: 'leg', leg: targetName, trip: '' },
                    );
                  }
                },
              },
            },
            legs.map((leg) => {
              const optVal = 'leg:' + String(leg.name || '');
              return el(
                'option',
                { value: optVal, selected: scopeValue === optVal ? true : null },
                legName(leg.name) + (leg.trip ? ' \u00b7 ' + tripTypeName(leg.trip) : ''),
              );
            }),
            trips.map((spec) => {
              const optVal = 'trip:' + String(spec.name || '');
              return el(
                'option',
                { value: optVal, selected: scopeValue === optVal ? true : null },
                '行程：' + String(spec.name || ''),
              );
            }),
          ),
        )
      : null;

  const months = Array.from(
    new Set(
      days
        .filter((day) => day && typeof day.departure_date === 'string')
        .filter((day) => currency === '' || day.currency === currency)
        .map((day) => day.departure_date.slice(0, 7)),
    ),
  ).sort();

  const metricToggle = el(
    'div',
    { class: 'chips', role: 'group', 'aria-label': '熱度圖指標' },
    METRICS.map((entry) =>
      el(
        'button',
        {
          class: 'chip',
          type: 'button',
          'aria-pressed': metric === entry.value ? 'true' : 'false',
          on: {
            click: () => {
              if (typeof actions.metric === 'function') actions.metric(entry.value);
            },
          },
        },
        entry.label,
      ),
    ),
  );

  const currencyToggle =
    currencies.length > 1
      ? el(
          'div',
          { class: 'chips', role: 'group', 'aria-label': '幣別' },
          currencies.map((code) =>
            el(
              'button',
              {
                class: 'chip',
                type: 'button',
                'aria-pressed': currency === code ? 'true' : 'false',
                on: {
                  click: () => {
                    if (typeof actions.currency === 'function') actions.currency(code);
                  },
                },
              },
              code,
            ),
          ),
        )
      : null;

  const detailMap = rowIndex(report.rows);

  return el(
    'section',
    { class: 'view', 'aria-labelledby': 'view-matrix' },
    el(
      'header',
      { class: 'view__head' },
      el(
        'div',
        { class: 'stack stack--tight' },
        el('h2', { class: 'view__title', id: 'view-matrix' }, '矩陣與日曆'),
        el(
          'p',
          { class: 'view__sub' },
          '出發日對回程日的票價，再用月曆與星期呈現同一批票價。',
        ),
      ),
      el(
        'span',
        { class: 'row' },
        report.name ? badge(report.mode === 'trip' ? String(report.name) : legName(report.name), 'fresh') : null,
        finite(report.total_rows) !== null ? badge(report.total_rows + ' 個查詢單元', 'neutral') : null,
      ),
    ),
    el('div', { class: 'toolbar' }, el('div', { class: 'toolbar__group' }, scopeSelector, metricToggle), el('div', { class: 'toolbar__spacer' }), currencyToggle),
    heatmaps.length === 0
      ? el(
          'div',
          { class: 'empty' },
          el('p', { class: 'empty__title' }, '尚無出發回程矩陣'),
          el(
            'p',
            { class: 'empty__body' },
            '熱度圖至少需要一個有票價的來回查詢單元；單程航段沒有回程軸。',
          ),
        )
      : el('div', { class: 'stack' }, heatmaps.map((group) => heatmapGroup(group, metric, actions, detailMap))),
    months.length === 0
      ? el(
          'div',
          { class: 'empty' },
          el('p', { class: 'empty__title' }, '此幣別尚無日曆資料'),
          el('p', { class: 'empty__body' }, '請改用其他幣別，或放寬設定的日期範圍。'),
        )
      : el('div', { class: 'stack' }, months.map((month) => calendarGrid(month, days, currency, actions))),
    el(
      'div',
      { class: 'grid' },
      byWeekday.length === 0 ? emptyState('尚無星期票價') : weekdayPanel(byWeekday.filter((row) => row.currency === currency || currency === ''), currency),
      byNights.length === 0 ? emptyState('尚無停留天數票價') : stayPanel(byNights.filter((row) => row.currency === currency || currency === ''), currency),
    ),
  );
}
