/**
 * components/compare.js — the floating comparison tray and its side-by-side view.
 *
 * The tray shows 0-4 pinned flights. The CAP IS NOT ENFORCED HERE: `state.addToCompare`
 * owns it and answers `{added: false, reason: 'cap_reached'}` for the fifth, precisely so
 * the caller can raise a toast instead of the fifth pin disappearing silently. This module
 * supplies that sentence (`capNotice`) and renders whatever notice the caller hands back,
 * which is what makes "the fifth was refused, and it said so" observable in a test.
 *
 * `render` draws:
 *   - 0 pinned  -> a closed, empty tray (a stable node the caller can keep mounted);
 *   - 1-4       -> the bottom bar, one removable chip per flight, a count and Compare;
 *   - `open`    -> additionally the scrim + dialog with the side-by-side grid and, when
 *                  `series` is supplied, the overlaid multi-flight curve from charts.js.
 *
 * Pure render: pinned uids and resolved rows in, one element tree out. Aircraft names,
 * flight numbers, airports and `booking_url` are database strings; each is a Text node
 * through `el()`, and an unsafe `booking_url` emits no anchor.
 */

import { el, fmtDropTag, fmtPrice, fmtClock, isAtLow, pct, signed, safeBookingUrl } from '../dom.js';
import { overlay, seriesToken, seriesDash } from '../charts.js';
import { MAX_COMPARE } from '../state.js';
import { airlineName, cityName } from '../i18n.js';

export { MAX_COMPARE };

const EM_DASH = '\u2014';
const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];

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

function bookLink(url, label) {
  const safe = safeBookingUrl(url);
  if (safe === '') return null;
  return el(
    'a',
    { class: 'btn btn--sm', href: safe, target: '_blank', rel: 'noopener noreferrer' },
    label || '訂票 \u2197',
  );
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

function dateWithWeekday(date) {
  if (typeof date !== 'string' || date.length < 10) return date || EM_DASH;
  const parsed = new Date(
    Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))),
  );
  if (Number.isNaN(parsed.getTime())) return date;
  return date + ' ' + WEEKDAYS[parsed.getUTCDay()];
}

/* ------------------------------------------------------------------ */
/* Cap notice                                                        */
/* ------------------------------------------------------------------ */

/**
 * The sentence to show for a `state.js` mutator result.
 *
 * Returns '' for a successful add (nothing to say) and for an empty/garbage result. A
 * `cap_reached` is a refusal that must be *visible*: the caller shows this string in a
 * toast and the tray's own notice slot, so the user learns why the fifth pin vanished
 * from their click but not from the set.
 *
 * @param {{added?: boolean, reason?: string}|null|undefined} result
 * @returns {string}
 */
export function capNotice(result) {
  if (result === null || result === undefined || typeof result !== 'object') return '';
  if (result.added === true) return '';
  switch (result.reason) {
    case 'cap_reached':
      return (
        '比較清單已有 ' +
        MAX_COMPARE +
        ' 個航班 \u2014 請先取消釘選一個才能再加入。沒有丟棄任何項目。'
      );
    case 'duplicate':
      return '該航班已在比較清單中。';
    case 'invalid':
      return '該航班沒有可用的識別碼，無法加入比較。';
    default:
      return '';
  }
}

/** Resolve pinned uids against rows, in pin order, ignoring rows that are not present. */
export function resolvePinned(uids, flights) {
  const list = Array.isArray(uids) ? uids : [];
  const rows = Array.isArray(flights) ? flights : [];
  const byUid = new Map();
  for (const row of rows) {
    if (row !== null && typeof row === 'object' && typeof row.flight_uid === 'string') {
      byUid.set(row.flight_uid, row);
    }
  }
  const resolved = [];
  for (const uid of list) {
    const row = byUid.get(String(uid));
    if (row !== undefined) resolved.push(row);
  }
  return resolved;
}

/* ------------------------------------------------------------------ */
/* Pieces                                                             */
/* ------------------------------------------------------------------ */

function trayChip(row, actions) {
  const carrier = airlineName(row.airline, row.airline_name, row.airline);
  const label =
    carrier +
    ' ' +
    String(row.flight_number || '') +
    ' \u00b7 ' +
    cityName(row.origin) +
    '\u2192' +
    cityName(row.destination);
  return el(
    'span',
    { class: 'tray__item', dataset: { uid: String(row.flight_uid || '') } },
    el('span', { class: 'tray__item-label' }, label.trim()),
    el(
      'button',
      {
        class: 'btn btn--icon btn--ghost btn--sm',
        type: 'button',
        'aria-label': '取消釘選 ' + label.trim(),
        on: {
          click: () => {
            if (typeof actions.unpin === 'function') actions.unpin(row.flight_uid);
          },
        },
      },
      '\u00d7',
    ),
  );
}

function compareRow(label, value) {
  return el(
    'div',
    { class: 'compare-row' },
    el('span', { class: 'compare-row__label' }, label),
    el('span', { class: 'compare-row__value' }, value),
  );
}

function flagsOf(row) {
  const flags = [];
  if (isAtLow(row)) flags.push('=低點');
  const dropLabel = fmtDropTag(row.prev_delta, row.prev_delta_pct, row.currency, row.latest_price);
  if (dropLabel !== '') flags.push(dropLabel);
  if (row.present_in_latest === false) flags.push('已下架');
  if (row.schedule_changed === true) flags.push('時刻\u0394');
  if (row.self_transfer === true || row.self_transfer === 1) flags.push('自行轉機');
  if (row.mixed_cabin === true || row.mixed_cabin === 1) flags.push('混艙');
  return flags.length > 0 ? flags.join(' \u00b7 ') : EM_DASH;
}

function compareCell(row, actions) {
  const currency = typeof row.currency === 'string' ? row.currency : '';
  const stops = finite(row.stops);
  const samples = finite(row.samples);
  const total = finite(row.total_batches);
  const presence = samples === null ? EM_DASH : total === null ? String(samples) : samples + '/' + total;
  /* `arrival_at` is the RETURN arrival on a round trip, so the outbound clock must read
   * `outbound_arrival_at` (one-way rows have no such column). Duration is the total stay
   * in the air, `total_duration_min`, not one leg's minutes. */
  const outboundArrival =
    typeof row.outbound_arrival_at === 'string' && row.outbound_arrival_at !== ''
      ? row.outbound_arrival_at
      : row.arrival_at;
  return el(
    'article',
    { class: 'compare-cell', dataset: { uid: String(row.flight_uid || '') } },
    el('h3', { class: 'compare-head' }, airlineName(row.airline, row.airline_name, row.airline) + ' ' + String(row.flight_number || '')),
    el('p', { class: 'tiny muted' }, dateWithWeekday(row.departure_date) + ' \u00b7 ' + cityName(row.origin) + ' \u2192 ' + cityName(row.destination)),
    compareRow('最新票價', fmtPrice(row.latest_price, currency)),
    compareRow(
      '較上次',
      el('span', { class: deltaClass(row.prev_delta) }, signed(row.prev_delta), finite(row.prev_delta_pct) === null ? '' : ' (' + pct(row.prev_delta_pct) + ')'),
    ),
    compareRow(
      '淨變動',
      el('span', { class: deltaClass(row.net_delta) }, signed(row.net_delta), finite(row.net_delta_pct) === null ? '' : ' (' + pct(row.net_delta_pct) + ')'),
    ),
    compareRow(
      '較低點',
      finite(row.from_low) === null
        ? EM_DASH
        : finite(row.from_low) === 0
          ? '處於低點'
          : '+' + fmtPrice(row.from_low, currency),
    ),
    compareRow('時刻', fmtClock(row.departure_at) + ' \u2192 ' + fmtClock(outboundArrival)),
    compareRow('時長', durationText(row.total_duration_min !== undefined ? row.total_duration_min : row.duration_min)),
    compareRow('轉機', stops === null ? EM_DASH : stops === 0 ? '直飛' : String(stops)),
    compareRow('出現率', presence),
    compareRow('標記', flagsOf(row)),
    el(
      'div',
      { class: 'row' },
      bookLink(row.booking_url),
      el(
        'button',
        {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          on: {
            click: (event) => {
              if (typeof actions.inspect === 'function') {
                actions.inspect(row.flight_uid, event ? event.currentTarget : null);
              }
            },
          },
        },
        '詳細資料',
      ),
      el(
        'button',
        {
          class: 'btn btn--sm btn--danger',
          type: 'button',
          on: {
            click: () => {
              if (typeof actions.unpin === 'function') actions.unpin(row.flight_uid);
            },
          },
        },
        '取消釘選',
      ),
    ),
  );
}

function compareDialog(rows, props, actions) {
  const series = Array.isArray(props.series) ? props.series : [];
  const distinctCurrencies = Array.from(
    new Set(rows.map((row) => (typeof row.currency === 'string' ? row.currency.trim() : '')).filter(Boolean)),
  );
  const mixedCurrencies = distinctCurrencies.length > 1;
  const chart =
    series.length === 0
      ? null
      : overlay(series, {
          mode: mixedCurrencies ? 'percent' : 'absolute',
          width: 860,
          height: 280,
          label: '已釘選航班走勢',
        });
  const legend =
    series.length > 0
      ? el(
          'div',
          { class: 'legend', role: 'group', 'aria-label': '已釘選航班圖例' },
          series.map((entry, idx) => {
            const styleIdx = finite(entry.styleIndex) !== null ? entry.styleIndex : idx;
            const dash = seriesDash(styleIdx);
            const row = rows.find((item) => item && item.flight_uid === entry.id);
            const title =
              entry.label ||
              (row ? airlineName(row.airline, row.airline_name, row.airline) + ' ' + String(row.flight_number || '') : entry.id);
            return el(
              'span',
              { class: 'legend__item' },
              el('span', {
                class: 'legend__swatch',
                style:
                  dash === ''
                    ? { background: seriesToken(styleIdx) }
                    : { background: 'transparent', borderTop: '2px dashed ' + seriesToken(styleIdx) },
              }),
              el('span', null, title),
            );
          }),
        )
      : null;
  const currencyBanner = mixedCurrencies
    ? el(
        'div',
        { class: 'banner banner--warn' },
        el(
          'span',
          { class: 'small' },
          '混合幣別（' +
            distinctCurrencies.join(' / ') +
            '）：圖表已轉為自首次出現起的百分比變化。',
        ),
      )
    : null;
  return el(
    'div',
    {
      class: 'overlay is-open',
      dataset: { compareOverlay: 'true' },
      on: {
        click: (event) => {
          if (event && event.target === event.currentTarget) {
            if (typeof actions.close === 'function') actions.close();
          }
        },
      },
    },
    el(
      'div',
      {
        class: 'drawer is-open',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': 'compare-title',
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
            el('h2', { class: 'drawer__title', id: 'compare-title' }, '並排比較'),
            el('p', { class: 'drawer__sub' }, rows.length + ' / ' + MAX_COMPARE + ' 個已釘選航班'),
          ),
          el(
            'button',
            {
              class: 'btn btn--icon btn--ghost drawer__close',
              type: 'button',
              'aria-label': '關閉比較',
              on: { click: () => { if (typeof actions.close === 'function') actions.close(); } },
            },
            '\u00d7',
          ),
        ),
        el(
          'div',
          { class: 'drawer__body' },
          currencyBanner,
          chart,
          legend,
          el('div', { class: 'compare-grid' }, rows.map((row) => compareCell(row, actions))),
        ),
      ),
    ),
  );
}

/* ------------------------------------------------------------------ */
/* render                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {{
 *   uids?: string[],
 *   flights?: Array,
 *   open?: boolean,
 *   notice?: string,
 *   series?: Array<{id: string, points: Array}>,
 *   on?: {unpin?: Function, clear?: Function, open?: Function, close?: Function,
 *         inspect?: Function, compare?: Function},
 * }} props
 * @returns {Element}
 */
export function render(props) {
  const input = props !== null && typeof props === 'object' ? props : {};
  const actions = input.on !== null && typeof input.on === 'object' ? input.on : {};
  const pinned = Array.isArray(input.uids) ? input.uids : [];
  const rows = resolvePinned(pinned, input.flights);

  if (pinned.length === 0) {
    return el('div', { class: 'tray', dataset: { count: '0' }, 'aria-hidden': 'true' });
  }

  // The store already refuses the fifth, so an over-length list means the caller built one
  // by hand. Draw at most the cap and say so rather than growing a fifth column.
  const overflow = rows.length > MAX_COMPARE;
  const shown = overflow ? rows.slice(0, MAX_COMPARE) : rows;
  const notice =
    typeof input.notice === 'string' && input.notice !== ''
      ? input.notice
      : overflow
        ? '僅顯示前 ' + MAX_COMPARE + ' 個已釘選航班。'
        : '';

  const tray = el(
    'div',
    { class: 'tray is-open', dataset: { count: String(shown.length) } },
    el(
      'div',
      { class: 'tray__inner' },
      notice !== ''
        ? el('div', { class: 'banner banner--warn' }, el('span', { class: 'small' }, notice))
        : null,
      el('div', { class: 'tray__items' }, shown.map((row) => trayChip(row, actions))),
      el(
        'div',
        { class: 'tray__actions' },
        el('span', { class: 'tray__count' }, shown.length + ' / ' + MAX_COMPARE),
        el(
          'button',
          {
            class: 'btn btn--sm btn--primary',
            type: 'button',
            disabled: shown.length < 2 ? true : null,
            on: { click: () => { if (typeof actions.open === 'function') actions.open(); } },
          },
          '比較',
        ),
        el(
          'button',
          {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            on: { click: () => { if (typeof actions.clear === 'function') actions.clear(); } },
          },
          '清除',
        ),
      ),
    ),
  );

  return input.open === true
    ? el('div', { class: 'stack' }, tray, compareDialog(shown, input, actions))
    : tray;
}
