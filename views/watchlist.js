/**
 * views/watchlist.js — the Watchlist workspace (觀察清單).
 *
 * Pure render: `/api/v1/watchlist` items in, one detached element tree out. Each item is
 * one pinned open-jaw combination (trip dates + outbound/return flight summary) plus the
 * live trend summary the backend evaluates (`latest_price`, `prev_delta`, `best_price`,
 * `from_low`, `sparkline_prices`, `status`).
 *
 * All database strings reach `el()` as Text children, never as markup. The sparkline is
 * charts.js's `sparkline` in a `.chart` wrapper so the shared SVG styles apply.
 */

import { el, fmtClock, fmtPrice, signed } from '../dom.js';
import { sparkline } from '../charts.js';

const EM_DASH = '\u2014';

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

/** A signed delta pill (`+600` / `-1,500`), or `null` when no previous price exists. */
function deltaPill(value) {
  const number = finite(value);
  if (number === null) return null;
  return el('span', { class: deltaClass(number) }, signed(number));
}

function badge(text, modifier) {
  return el('span', { class: modifier ? 'badge badge--' + modifier : 'badge' }, text);
}

/** Mirror `_normalize_flight_number`: bare digits gain the two-character carrier code. */
function flightToken(flight) {
  if (flight === null || typeof flight !== 'object') return '';
  const number = typeof flight.flight_number === 'string' ? flight.flight_number.trim() : '';
  if (number === '') return '';
  const airline = typeof flight.airline === 'string' ? flight.airline.trim() : '';
  const token = number.replace(/\s+/g, '').toUpperCase();
  if (/^\d+$/.test(token)) {
    const code = airline.replace(/\s+/g, '').toUpperCase();
    return /^[A-Z0-9]{2}$/.test(code) ? code + token : token;
  }
  return token;
}

/** Whole nights between two `YYYY-MM-DD` dates; falls back to `item.nights` when present. */
function nightsOf(item) {
  const given = finite(item.nights);
  if (given !== null) return Math.max(0, Math.round(given));
  const day = (value) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === 'string' ? value : '');
    if (match === null) return null;
    const stamp = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isFinite(stamp) ? stamp : null;
  };
  const start = day(item.departure_date);
  const end = day(item.return_date);
  if (start === null || end === null) return null;
  const nights = Math.round((end - start) / 86400000);
  return nights >= 0 ? nights : null;
}

/** `TPE→NGO IT206 09:00→12:55` for one leg. */
function flightLine(label, flight) {
  if (flight === null || typeof flight !== 'object') {
    return el(
      'div',
      { class: 'row wrap watchlist-card__leg' },
      badge(label, 'neutral'),
      el('span', { class: 'tiny muted' }, EM_DASH),
    );
  }
  const route = String(flight.origin || '') + '\u2192' + String(flight.destination || '');
  const token = flightToken(flight);
  const clock = fmtClock(flight.departure_at) + '\u2192' + fmtClock(flight.arrival_at);
  return el(
    'div',
    { class: 'row wrap watchlist-card__leg' },
    badge(label, 'neutral'),
    el('span', { class: 'small strong' }, route + (token !== '' ? ' ' + token : '')),
    el('span', { class: 'clock small muted' }, clock),
  );
}

function fallbackLabel(item) {
  const parts = [];
  const out = item.outbound !== null && typeof item.outbound === 'object' ? item.outbound : {};
  const ret = item.return !== null && typeof item.return === 'object' ? item.return : {};
  const outText = String(out.origin || '') + '\u2192' + String(out.destination || '') + ' ' + flightToken(out);
  const retText = String(ret.origin || '') + '\u2192' + String(ret.destination || '') + ' ' + flightToken(ret);
  if (outText.trim() !== '\u2192') parts.push(outText.trim());
  if (retText.trim() !== '\u2192') parts.push(retText.trim());
  return parts.join(' \u00b7 ') || EM_DASH;
}

function watchlistCard(item, fallbackCurrency, on) {
  const row = item !== null && typeof item === 'object' ? item : {};
  const id = String(row.id || '');
  const currency =
    typeof row.currency === 'string' && row.currency !== '' ? row.currency : fallbackCurrency;
  const label =
    typeof row.label === 'string' && row.label !== '' ? row.label : fallbackLabel(row);
  const departure = typeof row.departure_date === 'string' ? row.departure_date : '';
  const returned = typeof row.return_date === 'string' ? row.return_date : '';
  const nights = nightsOf(row);
  const dateText =
    departure + ' \u2192 ' + returned + (nights === null ? '' : ' \u00b7 ' + nights + ' 晚');
  const noData = row.status === 'no_data';
  const latest = finite(row.latest_price);
  const best = finite(row.best_price);
  const fromLow = finite(row.from_low);
  const prices = Array.isArray(row.sparkline_prices) ? row.sparkline_prices : [];
  const hasSpark = prices.some((value) => finite(value) !== null);
  const spark = hasSpark
    ? el(
        'div',
        { class: 'chart watchlist-card__spark' },
        sparkline(prices, { width: 160, height: 28, label: '票價走勢' }),
      )
    : null;

  return el(
    'article',
    { class: 'card watchlist-card', dataset: { watchCard: id } },
    el(
      'div',
      { class: 'card__head' },
      el('h3', { class: 'card__title' }, label),
      noData ? badge('尚無報價', 'stale') : badge('觀察中', 'fresh'),
    ),
    el('span', { class: 'tiny muted' }, dateText),
    el(
      'div',
      { class: 'stack stack--tight watchlist-card__legs' },
      flightLine('去程', row.outbound),
      flightLine('回程', row.return),
    ),
    spark,
    el(
      'div',
      { class: 'row row--between wrap' },
      el(
        'span',
        { class: 'row wrap' },
        el('span', { class: 'price kpi__value' }, latest === null ? EM_DASH : fmtPrice(latest, currency)),
        deltaPill(row.prev_delta),
      ),
      el(
        'span',
        { class: 'row wrap' },
        typeof on.openHistory === 'function'
          ? el(
              'button',
              {
                class: 'btn btn--sm',
                type: 'button',
                dataset: { watchHistory: id },
                on: { click: () => on.openHistory(row) },
              },
              '歷史走勢',
            )
          : null,
        typeof on.remove === 'function'
          ? el(
              'button',
              {
                class: 'btn btn--sm btn--danger',
                type: 'button',
                dataset: { watchRemove: id },
                on: { click: () => on.remove(id) },
              },
              '移除',
            )
          : null,
      ),
    ),
    el(
      'span',
      { class: 'tiny muted' },
      '歷史低點 ' +
        fmtPrice(best, currency) +
        (fromLow === null ? '' : ' \u00b7 距低點 ' + fmtPrice(fromLow, currency)),
    ),
    noData
      ? el('span', { class: 'tiny muted' }, '尚無價格資料，等待下一次掃描。')
      : null,
  );
}

/**
 * @param {{
 *   items?: Array<Object>,
 *   loading?: boolean,
 *   currency?: string,
 *   on?: Object,
 * }} props
 * @returns {Element}
 */
export function render(props) {
  const input = props !== null && typeof props === 'object' ? props : {};
  const items = Array.isArray(input.items) ? input.items : [];
  const on = input.on !== null && typeof input.on === 'object' ? input.on : {};
  const loading = input.loading === true;
  const currency = typeof input.currency === 'string' ? input.currency : '';

  const head = el(
    'header',
    { class: 'view__head' },
    el(
      'div',
      { class: 'stack stack--tight' },
      el('h2', { class: 'view__title', id: 'view-watchlist' }, '觀察清單'),
      el(
        'p',
        { class: 'view__sub' },
        '釘選想追蹤的去回班機組合，檢視最新票價、價差與歷史走勢。',
      ),
    ),
    el(
      'span',
      { class: 'row wrap' },
      items.length > 0 ? badge(items.length + ' 個組合', 'neutral') : null,
      typeof on.refresh === 'function'
        ? el(
            'button',
            { class: 'btn btn--sm', type: 'button', on: { click: () => on.refresh() } },
            '\u21bb 重新整理',
          )
        : null,
    ),
  );

  const section = { class: 'view', 'aria-labelledby': 'view-watchlist' };

  if (loading) {
    return el(
      'section',
      section,
      head,
      el('p', { class: 'small muted' }, '正在載入觀察清單\u2026'),
    );
  }

  if (items.length === 0) {
    return el(
      'section',
      section,
      head,
      el(
        'div',
        { class: 'empty' },
        el(
          'p',
          { class: 'empty__body' },
          '尚未加入觀察清單。到「行程方案」選好去回班機後，按「加入觀察清單」。',
        ),
      ),
    );
  }

  return el(
    'section',
    section,
    head,
    el(
      'div',
      { class: 'card-grid watchlist__grid' },
      items.map((item) => watchlistCard(item, currency, on)),
    ),
  );
}

export default render;
