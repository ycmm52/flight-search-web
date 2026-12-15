/**
 * views/overview.js — the Overview workspace.
 *
 * A pure render function: it takes the `/api/v1/overview` payload (plus the `meta` and
 * `status` payloads the caller already has) and returns one detached element tree built
 * through `dom.js`. No fetch, no store, no `window`, no module-level state.
 *
 * The only untrusted strings that reach this view are `airline_name`, `flight_number`,
 * `origin`, `destination`, `leg` and `booking_url`; each is passed to `el()` as a child
 * (a Text node) and never as an attribute that would carry markup. `booking_url` is
 * filtered through `safeBookingUrl`, and an empty result emits no anchor at all rather
 * than a dead `href`.
 *
 * Layout: KPI strip (unit count, flight count, budget headroom, freshness) → per-currency
 * split → same-flight movers → best deals / open-jaw trips → starred watchlist with an
 * explicit "Acknowledge price" → one last-run + doctor summary line.
 */

import { el, fmtClock, fmtDropTag, fmtPrice, isAtLow, pct, proportion, safeBookingUrl, signed } from '../dom.js';
import { airlineName, cityName, legName, stopsName } from '../i18n.js';

const EM_DASH = '\u2014';

/* ------------------------------------------------------------------ */
/* Small pure helpers                                                  */
/*                                                                     */
/* Deliberately duplicated per module: this lane's write set has no    */
/* shared view module, so a helper that two views need is written      */
/* twice with the same body rather than imported across a component    */
/* boundary that would run the wrong way. The tests pin each copy's    */
/* behaviour (class + text), so a divergence fails loudly.             */
/* ------------------------------------------------------------------ */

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

/** A signed delta with an optional percentage, coloured by direction. */
function deltaPill(value, percentage) {
  const number = finite(value);
  if (number === null) return el('span', { class: 'delta delta--unknown' }, EM_DASH);
  const percent = finite(percentage);
  return el(
    'span',
    { class: deltaClass(number) },
    percent === null ? signed(number) : signed(number) + ' (' + pct(percent) + ')',
  );
}

/** A safe booking anchor, or `null` when the stored URL failed validation. */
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
 * An unsigned percentage for a proportion.
 *
 * `pct()` is a DELTA formatter — it prefixes a positive value with "+", which is right for
 * a price move and wrong for "80% present" (and catastrophic in a CSS width, where "+15%"
 * is an invalid length that silently collapses a progress bar to zero).
 */
function badge(text, modifier) {
  return el('span', { class: modifier ? 'badge badge--' + modifier : 'badge' }, text);
}

/**
 * An ISO stamp as `YYYY-MM-DD HH:MM` plus its offset.
 *
 * `captured_at` and the `run_log` stamps are UTC, while `fmtClock` extracts an
 * AIRPORT-LOCAL wall clock from a departure time. Feeding a capture stamp to `fmtClock`
 * would print 01:30Z as "01:30" as if it were local, so capture and run stamps go
 * through this instead and keep their offset visible.
 */
export function stampText(value) {
  if (typeof value !== 'string' || value === '') return EM_DASH;
  const text = value.trim();
  const body = text.length >= 16 ? text.slice(0, 10) + ' ' + text.slice(11, 16) : text;
  const offset = /([+-]\d{2}:\d{2})$/.exec(text);
  if (offset === null) return body;
  return body + ' ' + (offset[1] === '+00:00' ? 'UTC' : offset[1]);
}

function kpi(label, value, sub, extra) {
  return el(
    'div',
    { class: 'kpi' },
    el('span', { class: 'kpi__label' }, label),
    el('span', { class: 'kpi__value' }, value),
    sub ? el('span', { class: 'kpi__sub' }, sub) : null,
    extra || null,
  );
}

function panel(title, ...children) {
  return el(
    'section',
    { class: 'panel' },
    el('div', { class: 'panel__head' }, el('h3', { class: 'card__title' }, title)),
    el('div', { class: 'panel__body' }, children),
  );
}

/** 健檢報告的狀態字（後端 `ok` / `warn` / `error` / `database_missing`）→ 中文。 */
function doctorStatusText(status, ok) {
  if (status === 'ok') return '正常';
  if (status === 'warn') return '警告';
  if (status === 'error') return '錯誤';
  if (status === 'database_missing') return '資料庫不存在';
  const text = typeof status === 'string' ? status.trim() : '';
  if (text !== '') return text;
  return ok ? '正常' : '未知';
}

function tagsOf(row) {
  const tags = [];
  if (isAtLow(row)) tags.push(badge('=低點', 'low'));
  const dropLabel = fmtDropTag(row.prev_delta, row.prev_delta_pct, row.currency, row.latest_price);
  if (dropLabel !== '') tags.push(badge(dropLabel, 'drop'));
  if (row.present_in_latest === false) tags.push(badge('已下架', 'gone'));
  if (row.schedule_changed === true) tags.push(badge('時刻\u0394', 'sched'));
  if (row.self_transfer === true || row.self_transfer === 1) tags.push(badge('自行轉機', 'selfxfer'));
  if (row.mixed_cabin === true || row.mixed_cabin === 1) tags.push(badge('混艙', 'mixed'));
  return tags;
}

function routeLabel(row) {
  const origin = typeof row.origin === 'string' ? row.origin : '';
  const destination = typeof row.destination === 'string' ? row.destination : '';
  return cityName(origin) + ' \u2192 ' + cityName(destination);
}

function tripRouteLabel(row) {
  const outRoute = routeLabel(row);
  if (typeof row.return_origin === 'string' && typeof row.return_destination === 'string') {
    return (
      outRoute +
      ' / ' +
      cityName(row.return_origin) +
      ' \u2192 ' +
      cityName(row.return_destination)
    );
  }
  return outRoute;
}

function identityLine(row) {
  const carrierName =
    typeof row.airline_name === 'string' && row.airline_name !== ''
      ? row.airline_name
      : typeof row.latest_airline === 'string'
        ? row.latest_airline
        : '';
  const flight = typeof row.flight_number === 'string' ? row.flight_number : '';
  const code = typeof row.airline === 'string' ? row.airline : '';
  const carrier = carrierName !== '' ? airlineName(code, carrierName, carrierName) : '';
  const parts = [];
  if (carrier !== '') parts.push(carrier);
  if (flight !== '') parts.push(flight);
  else if (code !== '') parts.push(code);
  return parts.length > 0 ? parts.join(' \u00b7 ') : EM_DASH;
}

function outboundArrivalAt(row) {
  if (row === null || typeof row !== 'object') return null;
  return row.outbound_arrival_at !== undefined && row.outbound_arrival_at !== null
    ? row.outbound_arrival_at
    : row.arrival_at;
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

function layoverCodes(raw) {
  if (typeof raw !== 'string' || raw === '') return [];
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const codes = [];
  for (const item of parsed) {
    if (item === null || typeof item !== 'object') continue;
    const code = item.airport || item.code || item.iata || item.airport_code || item.station;
    if (typeof code === 'string' && code !== '' && code.length <= 8) codes.push(code);
  }
  return codes;
}

function stopsBrief(stopsValue, layoversRaw) {
  const stops = finite(stopsValue);
  const codes = layoverCodes(layoversRaw);
  const suffix = codes.length > 0 ? ' · ' + codes.join('/') : '';
  if (stops === null) return '';
  return stopsName(stops) + suffix;
}

function flightClockDetail(row) {
  const parts = [];
  const dep = fmtClock(row.departure_at);
  const arr = fmtClock(outboundArrivalAt(row));
  if (dep !== '--:--' || arr !== '--:--') parts.push(dep + ' \u2192 ' + arr);
  const dur = durationText(
    row.outbound_duration_min !== undefined && row.outbound_duration_min !== null
      ? row.outbound_duration_min
      : row.duration_min,
  );
  if (dur !== '') parts.push(dur);
  const st = stopsBrief(
    row.effective_stops !== undefined && row.effective_stops !== null
      ? row.effective_stops
      : row.stops,
    row.layovers_json,
  );
  if (st !== '') parts.push(st);
  return parts.join(' \u00b7 ');
}

function carrierFlightLabel(code, number) {
  const c = typeof code === 'string' ? code.trim() : '';
  const n = typeof number === 'string' ? number.trim() : '';
  const name = c !== '' ? airlineName(c, '', c) : '';
  const flightCode = c !== '' && n !== '' && !n.toUpperCase().startsWith(c.toUpperCase()) ? c + n : n;
  const parts = [];
  if (name !== '' && name !== EM_DASH) parts.push(name);
  if (flightCode !== '') parts.push(flightCode);
  return parts.join(' ');
}

function tripLegClockDetail(prefix, depAt, arrAt, stopsVal, durMin, layoversRaw) {
  const parts = [];
  const dep = fmtClock(depAt);
  const arr = fmtClock(arrAt);
  if (dep !== '--:--' || arr !== '--:--') parts.push(dep + '\u2192' + arr);
  const st = stopsBrief(stopsVal, layoversRaw);
  if (st !== '') parts.push(st);
  const dur = durationText(durMin);
  if (dur !== '') parts.push(dur);
  return parts.length > 0 ? prefix + ' ' + parts.join(' · ') : '';
}

/** One compact mover row: identity, route/date, clock/duration/stops, latest price and delta. */
function moverRow(row, actions, windowMode) {
  const price = fmtPrice(row.latest_price, row.currency);
  const deltaVal = windowMode === 'net' ? row.net_delta : row.prev_delta;
  const deltaPctVal = windowMode === 'net' ? row.net_delta_pct : row.prev_delta_pct;
  const clockDetail = flightClockDetail(row);
  const button = el(
    'button',
    {
      class: 'btn btn--sm btn--ghost',
      type: 'button',
      'aria-label': '檢視 ' + identityLine(row),
      dataset: { uid: row.flight_uid || '' },
      on: {
        click: (event) => {
          if (typeof actions.inspect === 'function') {
            actions.inspect(row.flight_uid, event ? event.currentTarget : null);
          }
        },
      },
    },
    '檢視',
  );
  return el(
    'li',
    { class: 'row row--between' },
    el(
      'span',
      { class: 'stack stack--tight' },
      el('span', { class: 'small strong truncate' }, identityLine(row)),
      el(
        'span',
        { class: 'tiny muted nowrap' },
        routeLabel(row) + ' \u00b7 ' + (row.departure_date || '') + (clockDetail ? ' \u00b7 ' + clockDetail : ''),
      ),
    ),
    el(
      'span',
      { class: 'row' },
      el('span', { class: 'price small' }, price),
      deltaPill(deltaVal, deltaPctVal),
      button,
    ),
  );
}

function tripDealRow(row, actions) {
  const titleParts = [typeof row.trip === 'string' && row.trip !== '' ? row.trip : '行程'];
  const outCarrier = carrierFlightLabel(row.outbound_carrier || row.out_airline, row.out_flight_number);
  const retCarrier = carrierFlightLabel(row.return_carrier || row.return_airline, row.return_flight_number);
  const carriers = [outCarrier, retCarrier].filter(Boolean);
  if (carriers.length > 0) titleParts.push(carriers.join(' / '));
  const nights = finite(row.nights);
  const dates =
    (row.departure_date || '') +
    (typeof row.return_date === 'string' && row.return_date !== '' ? ' .. ' + row.return_date : '') +
    (nights !== null ? ' \u00b7 住 ' + nights + ' 晚' : '');
  const legDetails = [
    tripLegClockDetail('去', row.out_departure_at, row.out_arrival_at, row.outbound_stops, row.out_duration_min, row.out_layovers_json),
    tripLegClockDetail('回', row.return_departure_at, row.return_arrival_at, row.return_stops, row.return_duration_min, row.return_layovers_json),
  ].filter(Boolean);
  const outUrl = safeBookingUrl(row.latest_out_booking_url || row.out_booking_url || row.booking_url);
  const retUrl = safeBookingUrl(row.latest_return_booking_url || row.return_booking_url);
  return el(
    'li',
    { class: 'row row--between' },
    el(
      'span',
      { class: 'stack stack--tight' },
      el('span', { class: 'small strong truncate' }, titleParts.join(' \u00b7 ')),
      el('span', { class: 'tiny muted nowrap' }, tripRouteLabel(row) + (dates ? ' \u00b7 ' + dates : '')),
      legDetails.length > 0 ? el('span', { class: 'tiny muted' }, legDetails.join(' / ')) : null,
    ),
    el(
      'span',
      { class: 'row' },
      el('span', { class: 'price small' }, fmtPrice(row.total_price, row.currency)),
      outUrl !== ''
        ? el(
            'a',
            { class: 'btn btn--sm btn--ghost', href: outUrl, target: '_blank', rel: 'noopener noreferrer' },
            '去程 \u2197',
          )
        : null,
      retUrl !== ''
        ? el(
            'a',
            { class: 'btn btn--sm btn--ghost', href: retUrl, target: '_blank', rel: 'noopener noreferrer' },
            '回程 \u2197',
          )
        : null,
      typeof actions.openPlan === 'function'
        ? el(
            'button',
            {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              on: { click: () => actions.openPlan(row) },
            },
            '方案',
          )
        : null,
      typeof actions.openTrip === 'function'
        ? el(
            'button',
            {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              on: { click: () => actions.openTrip(row) },
            },
            '歷史',
          )
        : null,
    ),
  );
}

function dealRow(row, actions) {
  if (typeof row.total_price !== 'undefined' || typeof row.trip === 'string') {
    return tripDealRow(row, actions);
  }
  const link = bookLink(row.booking_url);
  const clockDetail = flightClockDetail(row);
  return el(
    'li',
    { class: 'row row--between' },
    el(
      'span',
      { class: 'stack stack--tight' },
      el('span', { class: 'small strong truncate' }, identityLine(row)),
      el(
        'span',
        { class: 'tiny muted nowrap' },
        routeLabel(row) + ' \u00b7 ' + (row.departure_date || '') + (clockDetail ? ' \u00b7 ' + clockDetail : ''),
      ),
    ),
    el(
      'span',
      { class: 'row' },
      el('span', { class: 'price small' }, fmtPrice(row.latest_price, row.currency)),
      tagsOf(row),
      link,
      actions && typeof actions.inspect === 'function' && typeof row.flight_uid === 'string' && row.flight_uid !== ''
        ? el(
            'button',
            {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              on: {
                click: (event) => actions.inspect(row.flight_uid, event ? event.currentTarget : null),
              },
            },
            '檢視',
          )
        : null,
    ),
  );
}

function watchRow(entry, actions) {
  const delta = finite(entry.delta);
  const currentPrice = finite(entry.current);
  const current = fmtPrice(currentPrice, entry.currency);
  const label =
    typeof entry.label === 'string' && entry.label !== '' ? entry.label : String(entry.uid || '');
  const sentence =
    delta === null
      ? '尚無基準價'
      : delta < 0
        ? '\u2193 ' + fmtPrice(Math.abs(delta), entry.currency) + '（較上次查看）'
        : delta > 0
          ? '\u2191 ' + fmtPrice(delta, entry.currency) + '（較上次查看）'
          : '與上次查看相同';
  const acknowledge =
    currentPrice === null
      ? el(
          'button',
          {
            class: 'btn btn--sm',
            type: 'button',
            disabled: true,
            title: '目前沒有可確認的價格',
          },
          '確認目前價格',
        )
      : el(
          'button',
          {
            class: 'btn btn--sm',
            type: 'button',
            on: {
              click: () => {
                if (typeof actions.acknowledge === 'function') {
                  actions.acknowledge(entry.uid, currentPrice);
                }
              },
            },
          },
          '確認目前價格',
        );
  return el(
    'li',
    { class: 'row row--between' },
    el(
      'span',
      { class: 'stack stack--tight' },
      el('span', { class: 'small strong truncate' }, label),
      el('span', { class: 'tiny muted' }, sentence),
    ),
    el(
      'span',
      { class: 'row' },
      el('span', { class: 'price small' }, current),
      acknowledge,
      typeof actions.inspect === 'function'
        ? el(
            'button',
            {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              on: {
                click: (event) => actions.inspect(entry.uid, event ? event.currentTarget : null),
              },
            },
            '檢視',
          )
        : null,
      typeof actions.unstar === 'function'
        ? el(
            'button',
            {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              'aria-label': '取消關注 ' + label,
              on: { click: () => actions.unstar(entry.uid) },
            },
            '取消關注',
          )
        : null,
      currentPrice === null ? el('span', { class: 'tiny muted' }, '等待目前票價') : null,
    ),
  );
}

function onboarding(meta) {
  const legs = meta && Array.isArray(meta.legs) ? meta.legs : [];
  return el(
    'div',
    { class: 'empty' },
    el('p', { class: 'empty__title' }, '尚無票價資料庫'),
    el(
      'p',
      { class: 'empty__body' },
      '此設定尚未擷取任何資料。請先解析查詢計畫，再執行一次' +
        '有上限的即時掃描；本頁僅供檢視，不會自行連線抓取。',
    ),
    legs.length > 0
      ? el(
          'p',
          { class: 'empty__body small' },
          legs.length + ' 個已設定的航段：' + legs.map((leg) => legName(leg.name)).join('、'),
        )
      : null,
    el(
      'pre',
      { class: 'code empty__code' },
      'flightsearch plan\nFLIGHTSEARCH_ALLOW_LIVE=1 flightsearch scan --live --max-fetches 5',
    ),
  );
}

/* ------------------------------------------------------------------ */
/* render                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {{
 *   overview?: Object,
 *   meta?: Object|null,
 *   status?: Object|null,
 *   watchlist?: Array<Object>|null,
 *   empty?: boolean,
 *   on?: {inspect?: Function, acknowledge?: Function, star?: Function},
 * }} props
 * @returns {Element}
 */
export function render(props) {
  const input = props !== null && typeof props === 'object' ? props : {};
  const overview = input.overview !== null && typeof input.overview === 'object' ? input.overview : {};
  const meta = input.meta !== null && typeof input.meta === 'object' ? input.meta : null;
  const status = input.status !== null && typeof input.status === 'object' ? input.status : null;
  const actions = input.on !== null && typeof input.on === 'object' ? input.on : {};
  const kpis = Array.isArray(overview.kpis_by_currency) ? overview.kpis_by_currency : [];
  const coverage = overview.coverage !== null && typeof overview.coverage === 'object' ? overview.coverage : {};
  const budget = overview.budget !== null && typeof overview.budget === 'object' ? overview.budget : {};
  const runs = Array.isArray(overview.recent_runs) ? overview.recent_runs : [];
  const watchlist = Array.isArray(input.watchlist) ? input.watchlist : [];

  const activeUnits = finite(coverage.total_active_units) || 0;
  const totalFlights = kpis.reduce((sum, entry) => sum + (finite(entry.active_flights) || 0), 0);
  const fresh = finite(coverage.fresh_units);
  const stale = finite(coverage.stale_units);
  const used = finite(budget.used);
  const cap = finite(budget.cap);
  const remaining = finite(budget.remaining);
  const missing = meta !== null && meta.database_missing === true;
  const obsTable = finite(status && status.db_stats && status.db_stats.tables ? status.db_stats.tables.observation : null);
  const legObs =
    status && Array.isArray(status.legs) && status.legs.length > 0
      ? status.legs.reduce((sum, entry) => sum + (finite(entry.observations) || 0), 0)
      : null;
  const zeroObservations =
    (obsTable !== null && obsTable === 0) ||
    (legObs !== null && legObs === 0) ||
    kpis.length === 0;
  const showOnboarding = input.empty === true || missing || zeroObservations;

  const head = el(
    'header',
    { class: 'view__head' },
    el(
      'div',
      { class: 'stack stack--tight' },
      el('h2', { class: 'view__title', id: 'view-overview' }, '概覽'),
      el(
        'p',
        { class: 'view__sub' },
        '每個已設定的查詢單元、目前票價，以及這個數字有多新。',
      ),
    ),
    el(
      'span',
      { class: 'row' },
      meta && meta.last_captured_at
        ? badge('擷取於 ' + stampText(meta.last_captured_at), 'fresh')
        : badge('尚未擷取', 'stale'),
      meta && typeof meta.last_commit_at === 'string' && meta.last_commit_at !== ''
        ? badge(
            '提交於 ' +
              stampText(meta.last_commit_at) +
              (typeof meta.last_commit_sha === 'string' && meta.last_commit_sha !== ''
                ? ' (' + meta.last_commit_sha + ')'
                : ''),
            'neutral',
          )
        : null,
      status && status.watch && status.watch.state === 'open'
        ? badge('監看開啟', 'fresh')
        : badge('監看關閉', 'stale'),
    ),
  );

  const kpiStrip = el(
    'div',
    { class: 'kpi-grid' },
    kpi('有效查詢單元', String(activeUnits), fresh === null ? '無涵蓋資料' : fresh + ' 個剛更新 \u00b7 ' + (stale || 0) + ' 個待更新'),
    kpi(
      '追蹤航班數',
      String(totalFlights),
      kpis.length > 0 ? kpis.map((entry) => entry.currency || '?').join(' \u00b7 ') : '尚無幣別',
    ),
    kpi(
      '剩餘額度',
      cap === null ? EM_DASH : String(Math.max(0, cap - (used || 0))),
      used === null || cap === null ? '未記錄每日上限' : '今日已用 ' + used + ' / ' + cap + ' 次頁面擷取',
    ),
    kpi(
      '新鮮度',
      activeUnits > 0 && fresh !== null ? proportion((fresh / activeUnits) * 100) : EM_DASH,
      (finite(coverage.never_attempted) || 0) + ' 個從未嘗試 \u00b7 ' + (finite(coverage.backoff_units) || 0) + ' 個退避中',
    ),
  );

  const currencyTable =
    kpis.length === 0
      ? el('p', { class: 'muted small' }, '尚無任何幣別有已報價的查詢單元。')
      : el(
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
                el('th', { scope: 'col' }, '幣別'),
                el('th', { scope: 'col', class: 'num' }, '航班數'),
                el('th', { scope: 'col', class: 'num' }, '最新最低價'),
                el('th', { scope: 'col', class: 'num' }, '歷史最低價'),
                el('th', { scope: 'col', class: 'num' }, '歷史低點'),
                el('th', { scope: 'col', class: 'num' }, '降價數'),
              ),
            ),
            el(
              'tbody',
              null,
              kpis.map((entry) =>
                el(
                  'tr',
                  null,
                  el('td', null, String(entry.currency || EM_DASH)),
                  el('td', { class: 'num' }, String(finite(entry.active_flights) || 0)),
                  el('td', { class: 'num price' }, fmtPrice(entry.cheapest_latest, entry.currency)),
                  el('td', { class: 'num price' }, fmtPrice(entry.cheapest_best, entry.currency)),
                  el('td', { class: 'num' }, String(finite(entry.at_low_count) || 0)),
                  el('td', { class: 'num' }, String(finite(entry.drops_count) || 0)),
                ),
              ),
            ),
          ),
        );

  const drops = Array.isArray(overview.top_drops) ? overview.top_drops : [];
  const jumps = Array.isArray(overview.top_jumps) ? overview.top_jumps : [];
  const moversWindow = input.moversWindow === 'net' ? 'net' : 'prev';
  const windowLabel = moversWindow === 'net' ? '自首次看到' : '自上次掃描';
  const moversBar = el(
    'div',
    { class: 'row row--between' },
    el('span', { class: 'small muted' }, '漲跌區間'),
    el(
      'span',
      { class: 'btn-row', role: 'group', 'aria-label': '漲跌比較區間' },
      el(
        'button',
        {
          class: 'btn btn--sm',
          type: 'button',
          'aria-pressed': moversWindow === 'prev' ? 'true' : 'false',
          on: {
            click: () => {
              if (typeof actions.moversWindow === 'function') actions.moversWindow('prev');
            },
          },
        },
        '自上次掃描',
      ),
      el(
        'button',
        {
          class: 'btn btn--sm',
          type: 'button',
          'aria-pressed': moversWindow === 'net' ? 'true' : 'false',
          on: {
            click: () => {
              if (typeof actions.moversWindow === 'function') actions.moversWindow('net');
            },
          },
        },
        '自首次看到',
      ),
    ),
  );
  const movers = el(
    'div',
    { class: 'stack stack--tight' },
    moversBar,
    el(
      'div',
      { class: 'grid' },
      panel(
        '降價最多',
        drops.length === 0
          ? el('p', { class: 'muted small' }, windowLabel + '以來沒有航班降價。')
          : el('ul', { class: 'stack stack--tight' }, drops.map((row) => moverRow(row, actions, moversWindow))),
      ),
      panel(
        '漲價最多',
        jumps.length === 0
          ? el('p', { class: 'muted small' }, windowLabel + '以來沒有航班漲價。')
          : el('ul', { class: 'stack stack--tight' }, jumps.map((row) => moverRow(row, actions, moversWindow))),
      ),
    ),
  );

  const deals = Array.isArray(overview.best_deals) ? overview.best_deals : [];
  const trips = Array.isArray(overview.best_trips) ? overview.best_trips : [];
  const best = el(
    'div',
    { class: 'grid' },
    panel(
      '歷史低點最佳優惠',
      deals.length === 0
        ? el('p', { class: 'muted small' }, '目前沒有航班處於歷史最低價。')
        : el('ul', { class: 'stack stack--tight' }, deals.map((row) => dealRow(row, actions))),
    ),
    panel(
      '最佳開口行程',
      trips.length === 0
        ? el('p', { class: 'muted small' }, '尚無行程配對有報價。')
        : el('ul', { class: 'stack stack--tight' }, trips.map((row) => dealRow(row, actions))),
    ),
  );

  const watch = watchlist.length
    ? panel(
        '關注清單',
        el('ul', { class: 'stack stack--tight' }, watchlist.map((entry) => watchRow(entry, actions))),
      )
    : null;

  const lastRun = runs.length > 0 ? runs[0] : null;
  const doctor = status && status.doctor !== null && typeof status.doctor === 'object' ? status.doctor : null;
  const doctorOk = doctor !== null && doctor.ok === true;
  const doctorChecks = doctor !== null && Array.isArray(doctor.checks) ? doctor.checks : [];
  const summaryLine = el(
    'div',
    { class: doctor === null ? 'banner banner--info' : doctorOk ? 'banner banner--ok' : 'banner banner--warn' },
    el(
      'span',
      { class: 'stack stack--tight' },
      el(
        'span',
        { class: 'small strong' },
        lastRun === null
          ? '尚未執行任何掃描。'
          : '上次執行 ' +
            stampText(lastRun.started_at) +
            ' \u2192 ' +
            stampText(lastRun.finished_at) +
            '：' +
            (finite(lastRun.succeeded) || 0) +
            '/' +
            (finite(lastRun.attempted) || 0) +
            ' 個查詢單元，' +
            (finite(lastRun.observations) || 0) +
            ' 筆觀測',
      ),
      el(
        'span',
        { class: 'tiny muted' },
        doctor === null
          ? '尚未載入健檢報告。'
          : '健檢：' + doctorStatusText(doctor.summary, doctorOk) + ' \u00b7 ' +
            doctorChecks.filter((check) => check.status === 'error').length + ' 個錯誤、' +
            doctorChecks.filter((check) => check.status === 'warn').length + ' 個警告',
      ),
    ),
  );

  return el(
    'section',
    { class: 'view', 'aria-labelledby': 'view-overview' },
    head,
    showOnboarding ? onboarding(meta) : null,
    showOnboarding ? null : kpiStrip,
    showOnboarding ? null : panel('幣別分布', currencyTable),
    showOnboarding ? null : movers,
    showOnboarding ? null : best,
    watch,
    summaryLine,
  );
}
