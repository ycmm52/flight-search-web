/**
 * views/history.js — the Price History Lab.
 *
 * The multi-flight workspace: toggle individual flights in and out of one shared
 * comparison chart, switch the Y axis between absolute price and percent change since
 * first seen, overlay the unit-min envelope, and — in trip mode — split an open-jaw
 * pairing into its outbound, return and total as-of curves.
 *
 * Every chart in this view comes from `charts.js`. This module draws no `<svg>` of its
 * own and computes no coordinates; it only chooses which series to hand over and how to
 * label them. That split is what keeps the degenerate maths (0 points, flat series,
 * missing batches, `first_price == 0`) in the one file that is tested for it.
 *
 * Pure render: units in, one element tree out. Switching a curve calls `on.toggleSeries`;
 * the caller owns the selection, so the URL and the legend can never disagree.
 */

import { el, fmtClock, fmtPrice, pct, signed } from '../dom.js';
import { overlay, seriesToken, seriesDash, emptyState } from '../charts.js';
import { airlineName, cityName, legName, stopsName, tripTypeName } from '../i18n.js';

const EM_DASH = '\u2014';
const MAX_SERIES = 8;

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

function signalPill(signal) {
  switch (signal) {
    case 'at_low':
      return el('span', { class: 'signal signal--low' }, '歷史低點');
    case 'near_low':
      return el('span', { class: 'signal signal--near' }, '接近低點');
    case 'high':
      return el('span', { class: 'signal signal--high' }, '偏高');
    case 'single_sample':
      return el('span', { class: 'signal signal--typical' }, '首次看到');
    default:
      return el('span', { class: 'signal signal--typical' }, '常見價位');
  }
}

function identityLabel(identity) {
  if (identity === null || typeof identity !== 'object') return EM_DASH;
  const parts = [];
  if (typeof identity.airline_name === 'string' && identity.airline_name !== '') {
    parts.push(airlineName(identity.airline, identity.airline_name, identity.airline_name));
  } else if (typeof identity.airline === 'string' && identity.airline !== '') {
    parts.push(identity.airline);
  }
  if (typeof identity.flight_number === 'string' && identity.flight_number !== '') {
    parts.push(identity.flight_number);
  }
  return parts.length > 0 ? parts.join(' \u00b7 ') : String(identity.flight_uid || EM_DASH);
}

/** The unit's `points` rows already carry `captured_at` and `unit_batch_min`. */
function unitMinFor(series) {
  for (const entry of series) {
    if (Array.isArray(entry.points) && entry.points.length > 0) return entry.points;
  }
  return undefined;
}

/**
 * The shared chronological axis: every stamp any unit observed OR was absent from.
 *
 * Passing it explicitly is what keeps a skipped capture batch as a HOLE. Left to itself
 * `charts.overlay` derives the axis from the union of the points it is given, so a flight
 * that was missing in batch 2 would simply have its batch-3 point slide into slot 1 and
 * the gap would vanish — the exact misrepresentation the phase forbids.
 */
export function axisForUnits(units) {
  const stamps = new Set();
  for (const unit of Array.isArray(units) ? units : []) {
    if (unit === null || typeof unit !== 'object') continue;
    for (const point of Array.isArray(unit.points) ? unit.points : []) {
      if (point && typeof point.captured_at === 'string' && point.captured_at !== '') {
        stamps.add(point.captured_at);
      }
    }
    for (const row of Array.isArray(unit.timeline) ? unit.timeline : []) {
      if (row && typeof row.captured_at === 'string' && row.captured_at !== '') {
        stamps.add(row.captured_at);
      }
    }
  }
  return stamps.size > 0 ? Array.from(stamps) : undefined;
}

/**
 * Flatten `/history/flight` units into comparable series.
 *
 * Flight mode: one series per flight, keyed by `flight_uid`, labelled with its carrier
 * and flight number. Trip mode: `/history/unit?mode=trip` returns one unit whose points
 * carry `price` (the pair total) and `return_price`; those become three series — the
 * open-jaw split the workspace exists for.
 */
export function seriesFromUnits(units, hmode, activeUnitIndex = 0) {
  const list = Array.isArray(units) ? units.filter((unit) => unit !== null && typeof unit === 'object') : [];
  if (hmode === 'trip') {
    const rawIdx = finite(activeUnitIndex);
    const boundedIdx =
      rawIdx === null ? 0 : Math.min(Math.max(0, list.length - 1), Math.max(0, Math.trunc(rawIdx)));
    const unit = list[boundedIdx];
    if (unit === undefined) return [];
    const points = Array.isArray(unit.points) ? unit.points : [];
    const split = (select) =>
      points.map((point) => {
        const value = select(point);
        return Object.assign({}, point, { price: value });
      });
    return [
      {
        id: 'outbound',
        styleIndex: 0,
        label: '去程',
        points: split((point) => {
          const total = finite(point.price);
          const returned = finite(point.return_price);
          return total === null || returned === null ? null : total - returned;
        }),
      },
      {
        id: 'return',
        styleIndex: 1,
        label: '回程',
        points: split((point) => finite(point.return_price)),
      },
      { id: 'total', styleIndex: 2, label: '合計', points: points },
    ];
  }
  return list.map((unit, index) => {
    const identity = unit.identity !== null && typeof unit.identity === 'object' ? unit.identity : {};
    return {
      id: String(identity.flight_uid || unit.flight_uid || 'series-' + index),
      styleIndex: index,
      label: identityLabel(identity),
      points: Array.isArray(unit.points) ? unit.points : [],
      unit: unit,
    };
  });
}

function chartHead(mode) {
  return el(
    'div',
    { class: 'chart__head' },
    el(
      'div',
      { class: 'stack stack--tight' },
      el('h3', { class: 'chart__title' }, mode === 'percent' ? '自首次看到的價格變化' : '價格歷史'),
      el(
        'span',
        { class: 'chart__value' },
        mode === 'percent'
          ? '每條曲線都以自己第一筆有價批次為基準正規化；0% 會明確畫出。'
          : '以各查詢單元幣別顯示的絕對票價。虛線包絡線是該查詢單元的當日最低票價。',
      ),
    ),
  );
}

function legend(series, selected, actions) {
  if (series.length === 0) return null;
  return el(
    'div',
    { class: 'legend', role: 'group', 'aria-label': '圖上的航班' },
    series.map((entry, index) => {
      const colorIdx = finite(entry.styleIndex) !== null ? entry.styleIndex : index;
      const active = selected[entry.id] !== false;
      const dash = seriesDash(colorIdx);
      return el(
        'label',
        { class: 'legend__item' },
        el('input', {
          type: 'checkbox',
          checked: active ? true : null,
          dataset: { series: entry.id },
          on: {
            change: () => {
              if (typeof actions.toggleSeries === 'function') actions.toggleSeries(entry.id);
            },
          },
        }),
        el('span', {
          class: 'legend__swatch',
          style: dash === ''
            ? { background: seriesToken(colorIdx) }
            : { background: 'transparent', borderTop: '2px dashed ' + seriesToken(colorIdx) },
        }),
        el('span', null, entry.label),
      );
    }),
  );
}

function durationText(minutes) {
  const total = finite(minutes);
  if (total === null) return '';
  const whole = Math.max(0, Math.round(total));
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (hours === 0) return rest + '分';
  return rest === 0 ? hours + '小時' : hours + '小時' + rest + '分';
}

function scheduleSummary(schedule) {
  if (!schedule || typeof schedule !== 'object') return EM_DASH;
  const parts = [];
  const dep = fmtClock(schedule.departure_at);
  const arr = fmtClock(schedule.outbound_arrival_at || schedule.arrival_at);
  if (dep !== '--:--' || arr !== '--:--') parts.push(dep + ' \u2192 ' + arr);
  const dur = durationText(
    schedule.outbound_duration_min !== undefined && schedule.outbound_duration_min !== null
      ? schedule.outbound_duration_min
      : schedule.duration_min,
  );
  if (dur !== '') parts.push(dur);
  const stops = finite(
    schedule.outbound_stops !== undefined && schedule.outbound_stops !== null
      ? schedule.outbound_stops
      : schedule.stops,
  );
  if (stops !== null) parts.push(stopsName(stops));
  return parts.length > 0 ? parts.join(' \u00b7 ') : EM_DASH;
}

function metricsTable(series, actions) {
  const canInspect = actions && typeof actions.inspect === 'function';
  return el(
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
          el('th', { scope: 'col' }, '航班'),
          el('th', { scope: 'col' }, '時刻／航程'),
          el('th', { scope: 'col', class: 'num' }, '樣本數'),
          el('th', { scope: 'col', class: 'num' }, '最新'),
          el('th', { scope: 'col', class: 'num' }, '最低'),
          el('th', { scope: 'col', class: 'num' }, '中位數'),
          el('th', { scope: 'col', class: 'num' }, '最高'),
          el('th', { scope: 'col', class: 'num' }, '淨變動'),
          el('th', { scope: 'col' }, '出現次數'),
          el('th', { scope: 'col' }, '訊號'),
          canInspect ? el('th', { scope: 'col' }, '') : null,
        ),
      ),
      el(
        'tbody',
        null,
        series.map((entry) => {
          const summary = entry.unit && entry.unit.summary ? entry.unit.summary : {};
          const schedule = entry.unit && entry.unit.schedule ? entry.unit.schedule : null;
          const identity = entry.unit && entry.unit.identity ? entry.unit.identity : {};
          const uid = String(identity.flight_uid || entry.id || '');
          const currency = entry.unit && entry.unit.unit ? entry.unit.unit.currency : '';
          const samples = finite(summary.samples);
          const total = finite(summary.total_batches);
          return el(
            'tr',
            null,
            el('td', null, entry.label),
            el('td', { class: 'tiny muted nowrap' }, scheduleSummary(schedule)),
            el('td', { class: 'num' }, samples === null ? EM_DASH : String(samples)),
            el('td', { class: 'num price' }, fmtPrice(summary.latest_price, currency)),
            el('td', { class: 'num price' }, fmtPrice(summary.best_price !== undefined ? summary.best_price : summary.min_price, currency)),
            el('td', { class: 'num price' }, fmtPrice(summary.median_price, currency)),
            el('td', { class: 'num price' }, fmtPrice(summary.max_price, currency)),
            el(
              'td',
              { class: 'num' },
              el(
                'span',
                { class: deltaClass(summary.net_delta) },
                signed(summary.net_delta),
                finite(summary.net_delta_pct) === null ? '' : ' (' + pct(summary.net_delta_pct) + ')',
              ),
            ),
            el('td', { class: 'num' }, samples === null || total === null ? EM_DASH : samples + '/' + total),
            el('td', null, signalPill(summary.buy_signal)),
            canInspect
              ? el(
                  'td',
                  null,
                  uid !== ''
                    ? el(
                        'button',
                        {
                          class: 'btn btn--sm btn--ghost',
                          type: 'button',
                          on: {
                            click: (event) => actions.inspect(uid, event ? event.currentTarget : null),
                          },
                        },
                        '檢視',
                      )
                    : null,
                )
              : null,
          );
        }),
      ),
    ),
  );
}

function tripSummary(unit) {
  const summary = unit !== null && typeof unit === 'object' && unit.summary ? unit.summary : {};
  const unitRow = unit !== null && typeof unit === 'object' && unit.unit ? unit.unit : {};
  const currency = typeof unitRow.currency === 'string' ? unitRow.currency : '';
  const samples = finite(summary.samples);
  const total = finite(summary.total_batches);
  const pair = (label, value, sub) =>
    el(
      'div',
      { class: 'kpi' },
      el('span', { class: 'kpi__label' }, label),
      el('span', { class: 'kpi__value' }, value),
      el('span', { class: 'kpi__sub' }, sub),
    );
  return el(
    'div',
    { class: 'kpi-grid' },
    pair('最新總價', fmtPrice(summary.latest_price, currency), '去程 + 回程'),
    pair('最低總價', fmtPrice(summary.best_price, currency), '此配對的歷史最低'),
    pair('淨變動', signed(summary.net_delta), '自第一批次'),
    pair('樣本數', samples === null ? EM_DASH : String(samples), (total === null ? '?' : total) + ' 個查詢單元批次'),
  );
}

/* ------------------------------------------------------------------ */
/* render                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {{
 *   units?: Array,
 *   legs?: Array,
 *   selection?: {leg?: string, date?: string, rdate?: string, hmode?: string,
 *                mode?: string, selected?: Object<string, boolean>,
 *                outbound?: string, returnFlight?: string},
 *   currency?: string,
 *   on?: {select?: Function, toggleSeries?: Function, mode?: Function, inspect?: Function},
 * }} props
 * @returns {Element}
 */
export function render(props) {
  const input = props !== null && typeof props === 'object' ? props : {};
  const units = Array.isArray(input.units) ? input.units : [];
  const legs = Array.isArray(input.legs) ? input.legs : [];
  const trips = Array.isArray(input.trips) ? input.trips : [];
  const selection = input.selection !== null && typeof input.selection === 'object' ? input.selection : {};
  const actions = input.on !== null && typeof input.on === 'object' ? input.on : {};
  const hmode = selection.hmode === 'trip' ? 'trip' : 'flight';
  const mode = selection.mode === 'percent' ? 'percent' : 'absolute';
  const selected = selection.selected !== null && typeof selection.selected === 'object' ? selection.selected : {};
  const unitIndexRaw = finite(selection.unitIndex);
  const unitIndex =
    unitIndexRaw === null ? 0 : Math.min(Math.max(0, units.length - 1), Math.max(0, Math.trunc(unitIndexRaw)));

  const allSeries = seriesFromUnits(units, hmode, unitIndex);
  // Draw at most MAX_SERIES curves, but never let the discard be silent: the badge and the
  // sentence below report the real total, and the metrics table lists EVERY flight.
  const series = allSeries.slice(0, MAX_SERIES);
  const undrawn = allSeries.length - series.length;
  const visible = series.filter((entry) => selected[entry.id] !== false);
  const activeUnit = hmode === 'trip' ? units[unitIndex] : null;
  const inferredCurrency =
    activeUnit && activeUnit.unit && typeof activeUnit.unit.currency === 'string'
      ? activeUnit.unit.currency
      : units[0] && units[0].unit && typeof units[0].unit.currency === 'string'
        ? units[0].unit.currency
        : '';
  const currency = typeof input.currency === 'string' && input.currency !== '' ? input.currency : inferredCurrency;

  const form = el(
    'form',
    {
      class: 'filter-bar',
      'aria-label': '價格歷史查詢條件',
      on: {
        submit: (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          if (typeof actions.select === 'function') actions.select(readSelection(event));
        },
        change: (event) => {
          const target = event && event.target ? event.target : null;
          const name = target && target.dataset ? target.dataset.pick : '';
          if (!name) return;
          const patch = {};
          patch[name] = target.value;
          if (typeof actions.select === 'function') actions.select(patch);
        },
      },
    },
    hmode === 'trip' && trips.length > 0
      ? el(
          'label',
          { class: 'field' },
          el('span', { class: 'field__label' }, '行程'),
          el(
            'select',
            { class: 'select', name: 'trip', dataset: { pick: 'trip' } },
            el('option', { value: '' }, '第一個已設定的行程'),
            trips.map((spec) =>
              el(
                'option',
                { value: String(spec.name || ''), selected: selection.trip === spec.name ? true : null },
                String(spec.name || '') + ' (' + legName(spec.outbound) + '/' + legName(spec.return_leg || spec.return) + ')',
              ),
            ),
          ),
        )
      : el(
          'label',
          { class: 'field' },
          el('span', { class: 'field__label' }, '航段'),
          el(
            'select',
            { class: 'select', name: 'leg', dataset: { pick: 'leg' } },
            el('option', { value: '' }, '第一個已設定的航段'),
            legs.map((leg) =>
              el(
                'option',
                { value: String(leg.name || ''), selected: selection.leg === leg.name ? true : null },
                legName(leg.name) + (leg.trip ? ' \u00b7 ' + tripTypeName(leg.trip) : ''),
              ),
            ),
          ),
        ),
    el(
      'label',
      { class: 'field' },
      el('span', { class: 'field__label' }, '出發日期'),
      el('input', {
        class: 'input',
        type: 'date',
        name: 'date',
        value: selection.date || '',
        dataset: { pick: 'date' },
      }),
    ),
    el(
      'label',
      { class: 'field' },
      el('span', { class: 'field__label' }, '回程日期'),
      el('input', {
        class: 'input',
        type: 'date',
        name: 'rdate',
        value: selection.rdate || '',
        dataset: { pick: 'rdate' },
      }),
    ),
    el(
      'span',
      { class: 'field' },
      el('span', { class: 'field__label' }, '模式'),
      el(
        'span',
        { class: 'btn-row', role: 'group', 'aria-label': '歷史模式' },
        el(
          'button',
          {
            class: 'chip',
            type: 'button',
            'aria-pressed': hmode === 'flight' ? 'true' : 'false',
            on: { click: () => { if (typeof actions.select === 'function') actions.select({ hmode: 'flight' }); } },
          },
          '依航班',
        ),
        el(
          'button',
          {
            class: 'chip',
            type: 'button',
            'aria-pressed': hmode === 'trip' ? 'true' : 'false',
            on: { click: () => { if (typeof actions.select === 'function') actions.select({ hmode: 'trip' }); } },
          },
          '開口行程',
        ),
      ),
    ),
    el(
      'span',
      { class: 'field' },
      el('span', { class: 'field__label' }, 'Y 軸'),
      el(
        'span',
        { class: 'btn-row', role: 'group', 'aria-label': 'Y 軸' },
        el(
          'button',
          {
            class: 'chip',
            type: 'button',
            'aria-pressed': mode === 'absolute' ? 'true' : 'false',
            on: { click: () => { if (typeof actions.mode === 'function') actions.mode('absolute'); } },
          },
          '絕對票價',
        ),
        el(
          'button',
          {
            class: 'chip',
            type: 'button',
            'aria-pressed': mode === 'percent' ? 'true' : 'false',
            on: { click: () => { if (typeof actions.mode === 'function') actions.mode('percent'); } },
          },
          '變化 %',
        ),
      ),
    ),
    hmode === 'trip'
      ? el(
          'label',
          { class: 'field' },
          el('span', { class: 'field__label' }, '去程航班號'),
          el('input', {
            class: 'input',
            type: 'text',
            name: 'flight',
            value: selection.outbound || '',
            placeholder: '不限',
            dataset: { pick: 'outbound' },
          }),
        )
      : null,
    hmode === 'trip'
      ? el(
          'label',
          { class: 'field' },
          el('span', { class: 'field__label' }, '回程航班號'),
          el('input', {
            class: 'input',
            type: 'text',
            name: 'return_flight',
            value: selection.returnFlight || '',
            placeholder: '不限',
            dataset: { pick: 'returnFlight' },
          }),
        )
      : null,
  );

  const unitTabs =
    hmode === 'trip' && units.length > 1
      ? el(
          'div',
          { class: 'chips', role: 'group', 'aria-label': '行程查詢單元配對' },
          units.map((unit, idx) => {
            const u = unit && unit.unit ? unit.unit : {};
            const label =
              cityName(u.origin) +
              '\u2192' +
              cityName(u.destination) +
              ' / ' +
              cityName(u.return_origin) +
              '\u2192' +
              cityName(u.return_destination) +
              (u.return_date ? ' (' + u.return_date + ')' : '');
            return el(
              'button',
              {
                class: 'chip',
                type: 'button',
                'aria-pressed': idx === unitIndex ? 'true' : 'false',
                on: {
                  click: () => {
                    if (typeof actions.select === 'function') actions.select({ unitIndex: idx });
                  },
                },
              },
              label,
            );
          }),
        )
      : null;

  const chartUnits = hmode === 'trip' && activeUnit ? [activeUnit] : units;
  const chart =
    visible.length === 0
      ? emptyState('請至少選擇一個航班來繪圖')
      : overlay(visible, {
          mode,
          axis: axisForUnits(chartUnits),
          unitMin: hmode === 'trip' ? undefined : unitMinFor(visible),
          width: 900,
          height: 320,
          label: '票價比較',
        });

  return el(
    'section',
    { class: 'view', 'aria-labelledby': 'view-history' },
    el(
      'header',
      { class: 'view__head' },
      el(
        'div',
        { class: 'stack stack--tight' },
        el('h2', { class: 'view__title', id: 'view-history' }, '價格歷史'),
        el(
          'p',
          { class: 'view__sub' },
          '同一天、多個航班。切換曲線、改用百分比變化，或拆解開口配對。',
        ),
      ),
      el(
        'span',
        { class: 'row' },
        badge(hmode === 'trip' ? '開口行程' : '依航班', 'neutral'),
        currency !== '' ? badge(currency, 'neutral') : null,
        series.length > 0 ? badge('顯示 ' + visible.length + '/' + allSeries.length, 'fresh') : null,
      ),
    ),
    form,
    unitTabs,
    el('section', { class: 'chart' }, chartHead(mode), chart, legend(series, selected, actions)),
    undrawn > 0
      ? el(
          'p',
          { class: 'tiny muted' },
          '顯示 ' +
            series.length +
            ' / ' +
            allSeries.length +
            ' 個航班：圖表最多繪製 ' +
            MAX_SERIES +
            ' 條曲線。其餘 ' +
            undrawn +
            ' 個航班無法在此繪出，但下方指標表已列出所有航班。',
        )
      : null,
    units.length === 0
      ? el(
          'div',
          { class: 'empty' },
          el('p', { class: 'empty__title' }, '此日期尚無歷史資料'),
          el(
            'p',
            { class: 'empty__body' },
            '請選擇已擷取過的航段與出發日期。行程需要同時有' +
              '出發日期與回程日期。',
          ),
        )
      : hmode === 'trip'
        ? el('div', { class: 'stack' }, units.map((unit) => tripSummary(unit)))
        : metricsTable(allSeries, actions),
    units.length > 0
      ? el(
          'p',
          { class: 'tiny muted' },
          '出現次數是指這個航班出現在該查詢單元幾次擷取批次中。' +
            '曲線上的缺口代表那次掃描沒有抓到它，而不是票價持平。',
        )
      : null,
  );
}

/** Read the selection form's values into a patch (trip-mode flight numbers included). */
export function readSelection(event) {
  const form =
    event && event.currentTarget && event.currentTarget.elements
      ? event.currentTarget
      : event && event.target && event.target.form
        ? event.target.form
        : event && event.target && event.target.elements
          ? event.target
          : null;
  const patch = {};
  if (!form || !form.elements || typeof form.elements.namedItem !== 'function') return patch;
  const read = (name) => {
    const node = form.elements.namedItem(name);
    return node && typeof node.value === 'string' ? node.value : '';
  };
  for (const [name, key] of [
    ['leg', 'leg'],
    ['trip', 'trip'],
    ['date', 'date'],
    ['rdate', 'rdate'],
    ['flight', 'outbound'],
    ['return_flight', 'returnFlight'],
  ]) {
    const value = read(name);
    if (value !== '') patch[key] = value;
  }
  return patch;
}
