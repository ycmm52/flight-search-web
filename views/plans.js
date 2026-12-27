/**
 * views/plans.js — the Travel Time Slot Plans workspace (行程方案).
 *
 * Pure render: `/api/v1/plans` payload in, one detached element tree out.
 * Organises open-jaw `[[trips]]` and `ROUND_TRIP` fares around fixed travel slots
 * `(departure_date -> return_date)` so candidate weekends can be compared side-by-side
 * and expanded into an interactive outbound x return flight combiner.
 *
 * Security & clock rules:
 *   - All DB strings arrive as Text nodes via `el()`.
 *   - Booking URLs are validated with `safeBookingUrl`; invalid/absent URLs emit no anchor.
 *   - Flight clocks use `fmtClock` (airport-local); `last_captured_at` uses `stampText` (UTC).
 */

import { el, fmtClock, fmtDropTag, fmtPrice, pct, safeBookingUrl, signed } from '../dom.js';
import { planSlotBars, sparkline, emptyState } from '../charts.js';
import { airlineName, cityName, legName, stopsName } from '../i18n.js';

const EM_DASH = '\u2014';

const WEEKDAY_ITEMS = Object.freeze([
  { code: 'MON', short: '一' },
  { code: 'TUE', short: '二' },
  { code: 'WED', short: '三' },
  { code: 'THU', short: '四' },
  { code: 'FRI', short: '五' },
  { code: 'SAT', short: '六' },
  { code: 'SUN', short: '日' },
]);

const WEEKDAY_ZH = Object.freeze({
  MON: '週一',
  TUE: '週二',
  WED: '週三',
  THU: '週四',
  FRI: '週五',
  SAT: '週六',
  SUN: '週日',
});

const HOUR_OPTIONS = Object.freeze([
  { value: '', label: '不限時段' },
  { value: '0-6', label: '紅眼 00:00-06:00' },
  { value: '6-12', label: '上午 06:00-12:00' },
  { value: '12-18', label: '下午 12:00-18:00' },
  { value: '18-24', label: '晚間 18:00-23:59' },
]);

const SORT_OPTIONS = Object.freeze([
  { value: 'date', label: '日期順序' },
  { value: 'price', label: '總價最低' },
  { value: 'drop', label: '降價最多' },
  { value: 'from_low', label: '最接近低點' },
]);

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

function stampText(value) {
  if (typeof value !== 'string' || value === '') return EM_DASH;
  const text = value.trim();
  const body = text.length >= 16 ? text.slice(0, 10) + ' ' + text.slice(11, 16) : text;
  const offset = /([+-]\d{2}:\d{2})$/.exec(text);
  if (offset === null) return body + ' UTC';
  return body + ' ' + (offset[1] === '+00:00' ? 'UTC' : offset[1]);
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

function outboundArrivalAt(row) {
  if (row === null || typeof row !== 'object') return null;
  return row.outbound_arrival_at !== undefined && row.outbound_arrival_at !== null
    ? row.outbound_arrival_at
    : row.arrival_at;
}

function flightStopsValue(row) {
  const eff = finite(row && row.effective_stops);
  if (eff !== null) return eff;
  const out = finite(row && row.outbound_stops);
  if (out !== null) return out;
  return finite(row && row.stops);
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

function flightSummaryText(row) {
  if (!row || typeof row !== 'object') return EM_DASH;
  const carrier = airlineName(row.airline || '', row.airline_name || '', '');
  const number = typeof row.flight_number === 'string' ? row.flight_number : '';
  const stops = flightStopsValue(row);
  const layovers = layoverCodes(row.layovers_json);
  const parts = [];
  if (carrier !== '' && carrier !== EM_DASH) parts.push(carrier);
  if (number !== '') parts.push(number);
  const stopsLabel = stops === null ? '轉機未知' : stopsName(stops);
  parts.push(layovers.length > 0 ? stopsLabel + ' (' + layovers.join('/') + ')' : stopsLabel);
  const dur = finite(row.outbound_duration_min) !== null ? row.outbound_duration_min : row.duration_min;
  if (finite(dur) !== null) parts.push(durationText(dur));
  return parts.join(' \u00b7 ');
}

function returnLegSummaryText(row) {
  if (!row || typeof row !== 'object') return EM_DASH;
  const carrier = airlineName(
    row.return_airline || row.airline || '',
    row.return_airline_name || row.airline_name || '',
    '',
  );
  const number = typeof row.return_flight_number === 'string' && row.return_flight_number !== ''
    ? row.return_flight_number
    : typeof row.flight_number === 'string'
      ? row.flight_number
      : '';
  const stops = finite(row.return_stops) !== null ? finite(row.return_stops) : flightStopsValue(row);
  const parts = [];
  if (carrier !== '' && carrier !== EM_DASH) parts.push(carrier);
  if (number !== '') parts.push(number);
  parts.push(stops === null ? '轉機未知' : stopsName(stops));
  const dur = finite(row.return_duration_min) !== null ? row.return_duration_min : row.duration_min;
  if (finite(dur) !== null) parts.push(durationText(dur));
  return parts.join(' \u00b7 ');
}

function activeWeekdays(rawFilter, planWeekdays) {
  if (rawFilter === 'ANY') return [];
  if (typeof rawFilter === 'string' && rawFilter !== '') {
    return rawFilter.split(',').filter(Boolean);
  }
  return Array.isArray(planWeekdays) ? planWeekdays : [];
}

function nextWeekdayToken(currentList, code) {
  const next = currentList.includes(code)
    ? currentList.filter((item) => item !== code)
    : currentList.concat([code]);
  return next.length === 0 ? 'ANY' : next.join(',');
}

function weekdayChipGroup(title, rawFilter, planList, onChange) {
  const selected = activeWeekdays(rawFilter, planList);
  const isAny = selected.length === 0;
  return el(
    'div',
    { class: 'field' },
    el('span', { class: 'field__label' }, title),
    el(
      'div',
      { class: 'chips', role: 'group', 'aria-label': title },
      el(
        'button',
        {
          class: 'chip',
          type: 'button',
          'aria-pressed': isAny ? 'true' : 'false',
          on: { click: () => onChange('ANY') },
        },
        '不限',
      ),
      WEEKDAY_ITEMS.map((item) =>
        el(
          'button',
          {
            class: 'chip',
            type: 'button',
            'aria-pressed': selected.includes(item.code) ? 'true' : 'false',
            on: { click: () => onChange(nextWeekdayToken(selected, item.code)) },
          },
          item.short,
        ),
      ),
    ),
  );
}

function onboardingCard() {
  return el(
    'div',
    { class: 'empty' },
    el('p', { class: 'empty__title' }, '尚未設定行程方案或來回組合'),
    el(
      'p',
      { class: 'empty__body' },
      '請在設定檔加入 [[plans]]（或 [[trips]] / ROUND_TRIP 航段），即可依「週六去、隔週日回」等固定旅遊時段橫向比較所有候選週末。不會增加任何 API 抓取次數。',
    ),
    el(
      'pre',
      { class: 'code empty__code' },
      '[[plans]]\nname = "sat-sun-8n"\nlabel = "六去日回 9天8夜"\ntrip = "nagoya-tokyo"\ndepart_weekdays = ["SAT"]\nreturn_weekdays = ["SUN"]\nmin_nights = 8\nmax_nights = 8',
    ),
  );
}

function kpiCard(label, value, sub) {
  return el(
    'div',
    { class: 'kpi' },
    el('span', { class: 'kpi__label' }, label),
    el('span', { class: 'kpi__value' }, value),
    sub ? el('span', { class: 'kpi__sub' }, sub) : null,
  );
}

function comparisonChartPanel(pricedSlots, targetPrice, currency, activeSlot, actions) {
  const chart = planSlotBars(pricedSlots, {
    width: 680,
    height: 180,
    target: targetPrice,
    activeSlot,
    onSelect: (slotKey) => {
      /* A bar is a navigation affordance, not just a toggle: the shell jumps to that
       * slot's card below the chart and expands it. `toggleSlot` remains the fallback so
       * a caller that wires only the historical action keeps the old expand behaviour. */
      if (typeof actions.jumpToSlot === 'function') actions.jumpToSlot(slotKey);
      else if (typeof actions.toggleSlot === 'function') actions.toggleSlot(slotKey);
    },
  });

  const barSlots = pricedSlots
    .filter((entry) => entry && finite(entry.latest_price) !== null)
    .slice(0, 40);

  return el(
    'section',
    { class: 'chart', id: 'plan-chart', dataset: { planChart: '1' }, tabindex: '-1' },
    el(
      'div',
      { class: 'chart__head' },
      el('h3', { class: 'chart__title' }, '各時段最低總價比較'),
      el(
        'span',
        { class: 'chart__value' },
        (currency || '') +
          (finite(targetPrice) !== null ? ' \u00b7 目標線 ' + fmtPrice(targetPrice, currency) : '') +
          '（長條為最新最低、橘線為歷史低點，點擊長條可跳到該方案並展開選班機）',
      ),
    ),
    chart,
    barSlots.length > 0
      ? el(
          'div',
          {
            class: 'chart__labels',
            style: {
              display: 'grid',
              gridTemplateColumns: 'repeat(' + barSlots.length + ', minmax(0, 1fr))',
              gap: '2px',
              fontSize: 'var(--text-xs)',
              color: 'var(--muted)',
              textAlign: 'center',
            },
          },
          barSlots.map((slot) =>
            el(
              'span',
              null,
              String(slot.departure_date || '').slice(5) + '\u2192' + String(slot.return_date || '').slice(5),
            ),
          ),
        )
      : null,
  );
}

function legPreviewRow(directionLabel, origin, destination, depAt, arrAt, summaryText, price, currency) {
  return el(
    'div',
    { class: 'plan-slot__leg' },
    el('span', { class: 'badge badge--neutral' }, directionLabel),
    el('span', { class: 'strong nowrap' }, cityName(origin) + ' ' + origin + ' \u2192 ' + cityName(destination) + ' ' + destination),
    el('span', { class: 'clock nowrap' }, fmtClock(depAt) + ' \u2192 ' + fmtClock(arrAt)),
    el('span', { class: 'small muted truncate' }, summaryText),
    el('span', { class: 'price small strong nowrap' }, fmtPrice(price, currency)),
  );
}

function combinerFlightItem(row, groupName, isSelected, currency, starred, compared, onSelect, actions) {
  const uid = String(row.flight_uid || '');
  const isStar = Boolean(starred && starred[uid]);
  const isPin = Boolean(compared && compared[uid]);
  const arrAt = outboundArrivalAt(row);
  const flags = [];
  const dropLabel = fmtDropTag(row.prev_delta, row.prev_delta_pct, row.currency || currency, row.latest_price);
  if (dropLabel !== '') flags.push(badge(dropLabel, 'drop'));
  if (row.self_transfer === true || row.self_transfer === 1) flags.push(badge('自行轉機', 'selfxfer'));
  if (row.mixed_cabin === true || row.mixed_cabin === 1) flags.push(badge('混艙', 'mixed'));
  return el(
    'div',
    {
      class: isSelected ? 'plan-flight plan-flight--selected' : 'plan-flight',
      dataset: { uid },
    },
    el(
      'label',
      { class: 'plan-flight__pick' },
      el('input', {
        type: 'radio',
        name: groupName,
        value: uid,
        checked: isSelected ? true : null,
        on: { change: () => onSelect(uid) },
      }),
      el(
        'span',
        { class: 'stack stack--tight' },
        el(
          'span',
          { class: 'row wrap' },
          el('span', { class: 'strong' }, cityName(row.origin || '') + ' ' + String(row.origin || '') + ' \u2192 ' + cityName(row.destination || '') + ' ' + String(row.destination || '')),
          el('span', { class: 'clock' }, fmtClock(row.departure_at) + ' \u2192 ' + fmtClock(arrAt)),
          ...flags,
        ),
        el('span', { class: 'tiny muted' }, flightSummaryText(row)),
      ),
    ),
    el(
      'div',
      { class: 'row wrap' },
      el('span', { class: 'price strong' }, fmtPrice(row.latest_price, row.currency || currency)),
      bookLink(row.booking_url, '訂票 \u2197'),
      el(
        'button',
        {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          on: {
            click: (event) => {
              if (typeof actions.inspect === 'function') {
                actions.inspect(uid, event ? event.currentTarget : null);
              }
            },
          },
        },
        '檢視',
      ),
      el(
        'button',
        {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          'aria-pressed': isStar ? 'true' : 'false',
          'aria-label': isStar ? '取消關注' : '加入關注',
          on: { click: () => typeof actions.star === 'function' && actions.star(uid) },
        },
        isStar ? '\u2605' : '\u2606',
      ),
      el(
        'button',
        {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          'aria-pressed': isPin ? 'true' : 'false',
          'aria-label': isPin ? '取消釘選比較' : '釘選比較',
          on: { click: () => typeof actions.compare === 'function' && actions.compare(uid) },
        },
        '\u21c4',
      ),
    ),
  );
}

function roundtripDetailList(slot, detail, props, actions) {
  const flights = Array.isArray(detail.roundtrip_flights) ? detail.roundtrip_flights : [];
  if (flights.length === 0) {
    return el('p', { class: 'small muted' }, '此來回時段在目前篩選下沒有符合的航班。');
  }
  const currency = String(slot.currency || '');
  const targetPrice = props.targetPrice;
  const starred = props.starred;
  const compared = props.compared;
  const pickRt = flights.find((r) => r && r.flight_uid === props.selectedRtUid) || flights[0] || null;
  const rtUid = pickRt ? String(pickRt.flight_uid || '') : '';
  const groupName = 'plan-rt-' + String(slot.slot_key || '');

  return el(
    'div',
    { class: 'stack stack--tight' },
    flights.map((row) => {
      const uid = String(row.flight_uid || '');
      const isSelected = uid !== '' && uid === rtUid;
      const isStar = Boolean(starred && starred[uid]);
      const isPin = Boolean(compared && compared[uid]);
      const price = finite(row.latest_price);
      const met = finite(targetPrice) !== null && price !== null && price <= finite(targetPrice);
      return el(
        'div',
        { class: isSelected ? 'plan-flight plan-flight--selected' : 'plan-flight', dataset: { uid } },
        el(
          'label',
          { class: 'plan-flight__pick' },
          el('input', {
            type: 'radio',
            name: groupName,
            value: uid,
            checked: isSelected ? true : null,
            on: { change: () => typeof actions.selectRt === 'function' && actions.selectRt(uid) },
          }),
          el(
            'span',
            { class: 'stack stack--tight' },
            el(
              'span',
              { class: 'row wrap' },
              el('span', { class: 'strong' }, cityName(row.origin || '') + ' \u2194 ' + cityName(row.destination || '')),
              el('span', { class: 'clock tiny' }, '去 ' + fmtClock(row.departure_at) + '\u2192' + fmtClock(outboundArrivalAt(row))),
              el('span', { class: 'clock tiny' }, '回 ' + fmtClock(row.return_departure_at) + '\u2192' + fmtClock(row.arrival_at)),
              met ? badge('達標', 'target') : null,
            ),
            el('span', { class: 'tiny muted' }, flightSummaryText(row) + ' / ' + returnLegSummaryText(row)),
          ),
        ),
        el(
          'div',
          { class: 'row' },
          el('span', { class: 'price strong' }, fmtPrice(price, row.currency || currency)),
          deltaPill(row.prev_delta, row.prev_delta_pct),
          bookLink(row.booking_url, '訂票 \u2197'),
          el(
            'button',
            {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              on: {
                click: (event) => typeof actions.inspect === 'function' && actions.inspect(uid, event ? event.currentTarget : null),
              },
            },
            '檢視',
          ),
          el(
            'button',
            {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              'aria-pressed': isStar ? 'true' : 'false',
              on: { click: () => typeof actions.star === 'function' && actions.star(uid) },
            },
            isStar ? '\u2605' : '\u2606',
          ),
          el(
            'button',
            {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              'aria-pressed': isPin ? 'true' : 'false',
              on: { click: () => typeof actions.compare === 'function' && actions.compare(uid) },
            },
            '\u21c4',
          ),
        ),
      );
    }),
  );
}

function openJawCombiner(slot, detail, props, actions) {
  const outFlights = Array.isArray(detail.outbound_flights) ? detail.outbound_flights : [];
  const retFlights = Array.isArray(detail.return_flights) ? detail.return_flights : [];
  const returnAirports = Array.isArray(detail.return_airports) ? detail.return_airports : [];
  const selectedAirport = typeof props.returnAirport === 'string' ? props.returnAirport : '';
  const visibleRet = selectedAirport !== ''
    ? retFlights.filter((r) => String(r.origin || '') === selectedAirport)
    : retFlights;

  const pickOut = outFlights.find((r) => r.flight_uid === props.selectedOutUid) || outFlights[0] || null;
  const pickRet = visibleRet.find((r) => r.flight_uid === props.selectedRetUid) || visibleRet[0] || retFlights[0] || null;
  const outUid = pickOut ? String(pickOut.flight_uid || '') : '';
  const retUid = pickRet ? String(pickRet.flight_uid || '') : '';

  const curOut = pickOut && typeof pickOut.currency === 'string' ? pickOut.currency : slot.currency || '';
  const curRet = pickRet && typeof pickRet.currency === 'string' ? pickRet.currency : slot.currency || '';
  const sameCurrency = curOut !== '' && curOut === curRet;
  const pOut = pickOut ? finite(pickOut.latest_price) : null;
  const pRet = pickRet ? finite(pickRet.latest_price) : null;
  const combinedTotal = sameCurrency && pOut !== null && pRet !== null ? pOut + pRet : null;

  const target = finite(props.targetPrice);
  let targetNote = '';
  if (combinedTotal !== null && target !== null) {
    const diff = combinedTotal - target;
    targetNote = diff <= 0
      ? '低於目標 ' + fmtPrice(Math.abs(diff), curOut)
      : '高於目標 ' + fmtPrice(diff, curOut);
  }

  return el(
    'div',
    { class: 'plan-detail stack' },
    el(
      'div',
      { class: 'plan-combiner' },
      el(
        'div',
        { class: 'plan-combiner__col' },
        el(
          'div',
          { class: 'row row--between' },
          el('h4', { class: 'card__title' }, '去程候選 (' + outFlights.length + ' 班)'),
          el('span', { class: 'tiny muted' }, detail.departure_date || ''),
        ),
        outFlights.length === 0
          ? el('p', { class: 'small muted' }, '此時段沒有符合條件的去程航班。')
          : el(
              'div',
              { class: 'stack stack--tight' },
              outFlights.map((row) =>
                combinerFlightItem(
                  row,
                  'plan-out-' + String(slot.slot_key || ''),
                  row.flight_uid === outUid,
                  slot.currency || '',
                  props.starred,
                  props.compared,
                  (uid) => typeof actions.selectOut === 'function' && actions.selectOut(uid),
                  actions,
                ),
              ),
            ),
      ),
      el(
        'div',
        { class: 'plan-combiner__col' },
        el(
          'div',
          { class: 'row row--between wrap' },
          el('h4', { class: 'card__title' }, '回程候選 (' + visibleRet.length + ' 班)'),
          returnAirports.length > 1
            ? el(
                'div',
                { class: 'chips', role: 'group', 'aria-label': '篩選回程出發機場' },
                el(
                  'button',
                  {
                    class: 'chip',
                    type: 'button',
                    'aria-pressed': selectedAirport === '' ? 'true' : 'false',
                    on: {
                      click: () => typeof actions.selectReturnAirport === 'function' && actions.selectReturnAirport(''),
                    },
                  },
                  '全部機場',
                ),
                returnAirports.map((code) =>
                  el(
                    'button',
                    {
                      class: 'chip',
                      type: 'button',
                      'aria-pressed': selectedAirport === code ? 'true' : 'false',
                      on: {
                        click: () => typeof actions.selectReturnAirport === 'function' && actions.selectReturnAirport(code),
                      },
                    },
                    code + ' ' + cityName(code),
                  ),
                ),
              )
            : el('span', { class: 'tiny muted' }, detail.return_date || ''),
        ),
        visibleRet.length === 0
          ? el('p', { class: 'small muted' }, '此時段沒有符合條件的回程航班。')
          : el(
              'div',
              { class: 'stack stack--tight' },
              visibleRet.map((row) =>
                combinerFlightItem(
                  row,
                  'plan-ret-' + String(slot.slot_key || ''),
                  row.flight_uid === retUid,
                  slot.currency || '',
                  props.starred,
                  props.compared,
                  (uid) => typeof actions.selectRet === 'function' && actions.selectRet(uid),
                  actions,
                ),
              ),
            ),
      ),
    ),
    el(
      'div',
      { class: 'plan-calc' },
      el(
        'div',
        { class: 'stack stack--tight' },
        el(
          'span',
          { class: 'small strong' },
          pickOut && pickRet
            ? '已選組合：' +
                String(pickOut.flight_number || pickOut.airline || '去程') +
                ' + ' +
                String(pickRet.flight_number || pickRet.airline || '回程')
            : '請選擇去回程航班以試算總價',
        ),
        targetNote !== ''
          ? el('span', { class: 'tiny muted' }, targetNote)
          : !sameCurrency && pickOut && pickRet
            ? el('span', { class: 'tiny muted' }, '去回幣別不同（' + curOut + ' / ' + curRet + '），不合併加總')
            : null,
      ),
      el(
        'div',
        { class: 'row wrap' },
        combinedTotal !== null
          ? el('span', { class: 'price kpi__value' }, fmtPrice(combinedTotal, curOut))
          : null,
        pickOut && pickRet && typeof actions.openComboHistory === 'function'
          ? el(
              'button',
              {
                class: 'btn btn--sm',
                type: 'button',
                on: { click: () => actions.openComboHistory(slot, pickOut, pickRet) },
              },
              '查看此組合歷史',
            )
          : null,
        pickOut && pickRet && typeof actions.addWatchlist === 'function'
          ? el(
              'button',
              {
                class: 'btn btn--sm',
                type: 'button',
                dataset: { addWatchlist: 'true' },
                on: { click: () => actions.addWatchlist(slot, pickOut, pickRet) },
              },
              '加入觀察清單',
            )
          : null,
        pickOut ? bookLink(pickOut.booking_url, '去程訂票 \u2197') : null,
        pickRet ? bookLink(pickRet.booking_url, '回程訂票 \u2197') : null,
      ),
    ),
  );
}

function resolveSlotDisplay(slot, props, isExpanded) {
  const slotKey = String(slot.slot_key || '');
  const combo = slot.best_combo && typeof slot.best_combo === 'object' ? slot.best_combo : null;
  const defaultOut = combo && combo.outbound ? combo.outbound : null;
  const defaultRet = combo && combo.return ? combo.return : null;
  const defaultRt = (combo && combo.roundtrip) || slot.best_flight || null;
  const saved = props.slotSelections && props.slotSelections[slotKey] ? props.slotSelections[slotKey] : null;

  let displayOut = defaultOut;
  let displayRet = defaultRet;
  let displayRt = defaultRt;

  if (isExpanded && props.detail && props.detail.slot_key === slotKey) {
    if (props.detail.mode === 'trip') {
      const outList = Array.isArray(props.detail.outbound_flights) ? props.detail.outbound_flights : [];
      const retList = Array.isArray(props.detail.return_flights) ? props.detail.return_flights : [];
      const selAirport = typeof props.returnAirport === 'string' ? props.returnAirport : '';
      const visRet = selAirport !== ''
        ? retList.filter((r) => r && String(r.origin || '') === selAirport)
        : retList;
      displayOut = outList.find((r) => r && r.flight_uid === props.selectedOutUid) || outList[0] || defaultOut;
      displayRet = visRet.find((r) => r && r.flight_uid === props.selectedRetUid) || visRet[0] || retList[0] || defaultRet;
    } else {
      const rtList = Array.isArray(props.detail.roundtrip_flights) ? props.detail.roundtrip_flights : [];
      displayRt = rtList.find((r) => r && r.flight_uid === props.selectedRtUid) || rtList[0] || defaultRt;
    }
  } else if (saved) {
    if (saved.outFlight) displayOut = saved.outFlight;
    if (saved.retFlight) displayRet = saved.retFlight;
    if (saved.rtFlight) displayRt = saved.rtFlight;
  }

  let isCustomSelected = false;
  if (displayOut && displayRet) {
    const outChanged = defaultOut
      ? displayOut.flight_uid !== defaultOut.flight_uid
      : Boolean(props.selectedOutUid || (saved && saved.outUid));
    const retChanged = defaultRet
      ? displayRet.flight_uid !== defaultRet.flight_uid
      : Boolean(props.selectedRetUid || (saved && saved.retUid));
    isCustomSelected = outChanged || retChanged;
  } else if (displayRt) {
    isCustomSelected = defaultRt
      ? displayRt.flight_uid !== defaultRt.flight_uid
      : Boolean(props.selectedRtUid || (saved && saved.rtUid));
  }

  let displayPrice = finite(slot.latest_price);
  let displayCur = String(slot.currency || '');
  let displayDelta = finite(slot.prev_delta);
  let displayDeltaPct = finite(slot.prev_delta_pct);
  let displayMeetsTarget = Boolean(slot.meets_target);
  let diffVsSlotCheapest = null;

  if (isCustomSelected) {
    if (displayOut && displayRet) {
      const curOut = String(displayOut.currency || slot.currency || '');
      const curRet = String(displayRet.currency || slot.currency || '');
      const pOut = finite(displayOut.latest_price);
      const pRet = finite(displayRet.latest_price);
      if (curOut !== '' && curOut === curRet && pOut !== null && pRet !== null) {
        displayPrice = pOut + pRet;
        displayCur = curOut;
        const dOut = finite(displayOut.prev_delta);
        const dRet = finite(displayRet.prev_delta);
        if (dOut !== null && dRet !== null) {
          displayDelta = dOut + dRet;
          const prevTotal = displayPrice - displayDelta;
          displayDeltaPct = prevTotal > 0 ? (displayDelta / prevTotal) * 100 : null;
        } else {
          displayDelta = null;
          displayDeltaPct = null;
        }
      }
    } else if (displayRt) {
      const pRt = finite(displayRt.latest_price);
      if (pRt !== null) {
        displayPrice = pRt;
        displayCur = String(displayRt.currency || slot.currency || '');
        displayDelta = finite(displayRt.prev_delta);
        displayDeltaPct = finite(displayRt.prev_delta_pct);
      }
    }
    const target = finite(props.targetPrice);
    displayMeetsTarget = target !== null && displayPrice !== null ? displayPrice <= target : false;
    const slotBasePrice = finite(slot.latest_price);
    diffVsSlotCheapest = slotBasePrice !== null && displayPrice !== null ? displayPrice - slotBasePrice : null;
  }

  return {
    displayOut,
    displayRet,
    displayRt,
    isCustomSelected,
    displayPrice,
    displayCur,
    displayDelta,
    displayDeltaPct,
    displayMeetsTarget,
    diffVsSlotCheapest,
  };
}

function slotCard(slot, props, actions) {
  const slotKey = String(slot.slot_key || '');
  const isExpanded = props.activeSlot === slotKey;
  const isPriced = slot.status === 'priced';
  const resolved = resolveSlotDisplay(slot, props, isExpanded);
  const cur = resolved.displayCur || String(slot.currency || '');
  const depWd = WEEKDAY_ZH[slot.depart_weekday] || slot.depart_weekday || '';
  const retWd = WEEKDAY_ZH[slot.return_weekday] || slot.return_weekday || '';
  const titleText =
    String(slot.departure_date || '') +
    ' ' +
    depWd +
    ' \u2192 ' +
    String(slot.return_date || '') +
    ' ' +
    retWd +
    ' \u00b7 ' +
    String(slot.nights !== undefined && slot.nights !== null ? slot.nights : EM_DASH) +
    ' 晚';

  const badges = [];
  if (slot.label) badges.push(badge(String(slot.label), 'neutral'));
  if (isPriced) {
    if (resolved.isCustomSelected) badges.push(badge('已自選班機', 'fresh'));
    if (slot.is_cheapest_slot) badges.push(badge('#1 最便宜', 'fresh'));
    if (resolved.displayMeetsTarget) badges.push(badge('達標', 'target'));
    if (!resolved.isCustomSelected && slot.at_low) badges.push(badge('=低點', 'low'));
    const dropLabel = fmtDropTag(resolved.displayDelta, resolved.displayDeltaPct, cur, resolved.displayPrice);
    if (dropLabel !== '') badges.push(badge(dropLabel, 'drop'));
    if (slot.stale) badges.push(badge('待更新', 'stale'));
  } else if (slot.status === 'partial') {
    badges.push(badge(slot.outbound_count > 0 ? '僅有去程' : '僅有回程', 'sched'));
  } else if (slot.status === 'filtered_out') {
    badges.push(badge('已篩除', 'gone'));
  } else {
    badges.push(badge('尚無報價', 'stale'));
  }
  if (slot.covered_by_config === false) {
    badges.push(badge('未納入抓取排程', 'gone'));
  }

  const diffVsCheapest = finite(slot.diff_vs_cheapest);
  let diffText = '';
  if (isPriced) {
    if (resolved.isCustomSelected && resolved.diffVsSlotCheapest !== null) {
      if (resolved.diffVsSlotCheapest > 0) {
        diffText = '較此方案最低 +' + fmtPrice(resolved.diffVsSlotCheapest, cur);
      } else if (resolved.diffVsSlotCheapest < 0) {
        diffText = '較此方案最低 -' + fmtPrice(Math.abs(resolved.diffVsSlotCheapest), cur);
      } else {
        diffText = '同此方案最低';
      }
    } else if (slot.is_cheapest_slot) {
      diffText = '最划算時段';
    } else if (diffVsCheapest !== null && diffVsCheapest > 0) {
      diffText = '較最便宜貴 ' + fmtPrice(diffVsCheapest, cur);
    }
  }

  const legRows = [];
  if (resolved.displayOut && resolved.displayRet) {
    const o = resolved.displayOut;
    const r = resolved.displayRet;
    legRows.push(
      legPreviewRow(
        '去程',
        String(o.origin || ''),
        String(o.destination || ''),
        o.departure_at,
        outboundArrivalAt(o),
        flightSummaryText(o),
        o.latest_price,
        o.currency || cur,
      ),
    );
    legRows.push(
      legPreviewRow(
        '回程',
        String(r.origin || ''),
        String(r.destination || ''),
        r.departure_at,
        r.arrival_at,
        flightSummaryText(r),
        r.latest_price,
        r.currency || cur,
      ),
    );
  } else if (resolved.displayRt) {
    const rt = resolved.displayRt;
    legRows.push(
      legPreviewRow(
        '去程',
        String(rt.origin || ''),
        String(rt.destination || ''),
        rt.departure_at,
        outboundArrivalAt(rt),
        flightSummaryText(rt),
        rt.latest_price,
        rt.currency || cur,
      ),
    );
    legRows.push(
      legPreviewRow(
        '回程',
        String(rt.destination || ''),
        String(rt.origin || ''),
        rt.return_departure_at,
        rt.arrival_at,
        returnLegSummaryText(rt),
        null,
        rt.currency || cur,
      ),
    );
  }

  const routes = Array.isArray(slot.route_breakdown) ? slot.route_breakdown : [];
  const routeChips = routes.length > 0
    ? el(
        'div',
        { class: 'plan-slot__routes' },
        el('span', { class: 'tiny muted' }, '機場組合：'),
        routes.map((rb) =>
          el(
            'button',
            {
              class: 'chip',
              type: 'button',
              on: {
                click: () => {
                  if (typeof actions.toggleSlot === 'function') {
                    actions.toggleSlot(slotKey, {
                      forceOpen: true,
                      returnAirport: String(rb.return_origin || ''),
                    });
                  }
                },
              },
            },
            String(rb.return_origin || rb.origin || '') +
              '\u2192' +
              String(rb.return_destination || rb.destination || '') +
              ' ' +
              fmtPrice(rb.min_total_price, cur) +
              ' (' +
              String(rb.outbound_count || 0) +
              '\u00d7' +
              String(rb.return_count || 0) +
              ')',
          ),
        ),
      )
    : null;

  const spark = Array.isArray(slot.sparkline_prices) && slot.sparkline_prices.length > 0
    ? sparkline(slot.sparkline_prices, { width: 120, height: 28 })
    : null;

  const cardClasses = ['card', 'plan-slot'];
  if (isPriced && slot.is_cheapest_slot) cardClasses.push('plan-slot--cheapest');
  if (isPriced && resolved.displayMeetsTarget) cardClasses.push('plan-slot--target');
  if (isPriced && resolved.isCustomSelected) cardClasses.push('plan-slot--custom');

  let detailNode = null;
  if (isExpanded) {
    if (props.detailLoading) {
      detailNode = el('p', { class: 'small muted' }, '正在載入此旅遊時段的去回班機明細\u2026');
    } else if (props.detail && props.detail.slot_key === slotKey) {
      detailNode = props.detail.mode === 'trip'
        ? openJawCombiner(slot, props.detail, props, actions)
        : roundtripDetailList(slot, props.detail, props, actions);
    }
  }

  const outBook = resolved.displayOut ? bookLink(resolved.displayOut.booking_url, '去程訂票 \u2197') : null;
  const retBook = resolved.displayRet ? bookLink(resolved.displayRet.booking_url, '回程訂票 \u2197') : null;
  const rtBook = resolved.displayRt ? bookLink(resolved.displayRt.booking_url, '訂票 \u2197') : null;

  return el(
    'article',
    {
      class: cardClasses.join(' '),
      dataset: {
        slot: slotKey,
        status: String(slot.status || ''),
        planCard: slotKey,
        customSelected: resolved.isCustomSelected ? 'true' : 'false',
      },
      tabindex: '-1',
    },
    el(
      'div',
      { class: 'plan-slot__head' },
      el(
        'div',
        { class: 'stack stack--tight' },
        el('div', { class: 'row wrap' }, el('h3', { class: 'card__title' }, titleText), badges),
        isPriced
          ? el(
              'span',
              { class: 'tiny muted' },
              '歷史低點 ' +
                fmtPrice(slot.best_price, cur) +
                (diffText ? ' \u00b7 ' + diffText : '') +
                ' \u00b7 去 ' +
                String(slot.outbound_count || 0) +
                ' 班 \u00d7 回 ' +
                String(slot.return_count || 0) +
                ' 班',
            )
          : el('span', { class: 'tiny muted' }, '尚無完整去回組合報價（去 ' + String(slot.outbound_count || 0) + ' / 回 ' + String(slot.return_count || 0) + '）'),
      ),
      el(
        'div',
        { class: 'row wrap' },
        spark,
        el(
          'div',
          { class: 'stack stack--tight right' },
          el(
            'span',
            { class: 'price kpi__value', dataset: { planPrice: slotKey } },
            isPriced ? fmtPrice(resolved.displayPrice, cur) : EM_DASH,
          ),
          isPriced ? deltaPill(resolved.displayDelta, resolved.displayDeltaPct) : null,
        ),
        el(
          'button',
          {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            dataset: { backToChart: slotKey },
            title: '回到上方「各時段最低總價比較」長條圖',
            on: {
              click: () => {
                if (typeof actions.backToChart === 'function') actions.backToChart();
              },
            },
          },
          '\u2191 回到長條圖',
        ),
      ),
    ),
    legRows.length > 0 ? el('div', { class: 'plan-slot__legs' }, legRows) : null,
    routeChips,
    el(
      'div',
      { class: 'card__foot wrap' },
      el(
        'div',
        { class: 'row wrap' },
        el(
          'button',
          {
            class: 'btn btn--sm btn--primary',
            type: 'button',
            dataset: { slotToggle: slotKey },
            'aria-expanded': isExpanded ? 'true' : 'false',
            on: {
              click: () => typeof actions.toggleSlot === 'function' && actions.toggleSlot(slotKey),
            },
          },
          isExpanded ? '收合明細' : '展開選班機 (' + String(slot.outbound_count || 0) + '\u00d7' + String(slot.return_count || 0) + ')',
        ),
        typeof actions.openHistory === 'function'
          ? el(
              'button',
              {
                class: 'btn btn--sm btn--ghost',
                type: 'button',
                on: { click: () => actions.openHistory(slot) },
              },
              '時段價格歷史',
            )
          : null,
      ),
      el('div', { class: 'row wrap' }, outBook, retBook, rtBook),
    ),
    detailNode,
  );
}

/**
 * @param {{
 *   data?: Object|null,
 *   meta?: Object|null,
 *   truncated?: boolean,
 *   filters?: Object,
 *   currency?: string,
 *   activeSlot?: string,
 *   detail?: Object|null,
 *   detailLoading?: boolean,
 *   selectedOutUid?: string,
 *   selectedRetUid?: string,
 *   returnAirport?: string,
 *   starred?: Object<string, boolean>,
 *   compared?: Object<string, boolean>,
 *   selectedRtUid?: string,
 *   slotSelections?: Object<string, Object>,
 *   on?: Object,
 * }} props
 * @returns {Element}
 */
function airlineFilterBar(availableAirlines, excludedRaw, actions) {
  const carriers = Array.isArray(availableAirlines)
    ? availableAirlines.filter((item) => item && typeof item.code === 'string' && item.code.trim() !== '')
    : [];
  if (carriers.length === 0) return null;

  const excludedSet = new Set(
    String(excludedRaw || '')
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  );
  const allCodes = carriers.map((item) => String(item.code || '').trim().toUpperCase());
  const includedCount = allCodes.filter((code) => !excludedSet.has(code)).length;

  const applyExcluded = (nextSet) => {
    const nextValue = Array.from(nextSet).sort().join(',');
    if (typeof actions.filter === 'function') actions.filter({ exclude_airline: nextValue });
  };

  return el(
    'section',
    { class: 'plan-airlines', dataset: { planAirlines: 'true' }, 'aria-label': '航空公司篩選' },
    el(
      'div',
      { class: 'plan-airlines__head' },
      el(
        'div',
        { class: 'row wrap' },
        el('span', { class: 'field__label' }, '航空公司篩選（套用至所有方案）'),
        el('span', { class: 'tiny muted' }, '已選 ' + includedCount + ' / ' + allCodes.length + ' 家'),
      ),
      el(
        'div',
        { class: 'row wrap' },
        el(
          'button',
          {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            dataset: { airlineSelectAll: 'true' },
            disabled: includedCount === allCodes.length ? true : null,
            on: { click: () => applyExcluded(new Set()) },
          },
          '全選',
        ),
        el(
          'button',
          {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            dataset: { airlineDeselectAll: 'true' },
            disabled: includedCount === 0 ? true : null,
            on: { click: () => applyExcluded(new Set(allCodes)) },
          },
          '全不選',
        ),
      ),
    ),
    el(
      'div',
      { class: 'chips', role: 'group', 'aria-label': '包含或排除的航空公司' },
      carriers.map((item) => {
        const code = String(item.code || '').trim().toUpperCase();
        const rawName = typeof item.name === 'string' ? item.name : '';
        const label = airlineName(code, rawName, '');
        const displayLabel = label === '' || label === EM_DASH || label === code ? code : label + ' (' + code + ')';
        const isIncluded = !excludedSet.has(code);
        return el(
          'button',
          {
            class: 'chip',
            type: 'button',
            'aria-pressed': isIncluded ? 'true' : 'false',
            dataset: { airlineCode: code },
            on: {
              click: () => {
                const next = new Set(excludedSet);
                if (isIncluded) next.add(code);
                else next.delete(code);
                applyExcluded(next);
              },
            },
          },
          displayLabel,
        );
      }),
    ),
  );
}

export function render(props) {
  const input = props !== null && typeof props === 'object' ? props : {};
  const data = input.data !== null && typeof input.data === 'object' ? input.data : {};
  const meta = input.meta !== null && typeof input.meta === 'object' ? input.meta : null;
  const filters = input.filters !== null && typeof input.filters === 'object' ? input.filters : {};
  const actions = input.on !== null && typeof input.on === 'object' ? input.on : {};

  const plan = data.plan && typeof data.plan === 'object' ? data.plan : null;
  const availablePlans = Array.isArray(data.available_plans) ? data.available_plans : [];
  const availableTrips = Array.isArray(data.available_trips) ? data.available_trips : [];
  const availableRT = Array.isArray(data.available_roundtrips) ? data.available_roundtrips : [];
  const availableAirlines = Array.isArray(data.available_airlines) ? data.available_airlines : [];
  const slots = Array.isArray(data.slots) ? data.slots : [];
  const kpis = Array.isArray(data.kpis_by_currency) ? data.kpis_by_currency : [];
  const currencies = Array.isArray(data.currencies) ? data.currencies : [];
  const currency =
    typeof input.currency === 'string' && input.currency !== '' && (currencies.length === 0 || currencies.includes(input.currency))
      ? input.currency
      : currencies.length > 0
        ? currencies[0]
        : '';

  const head = el(
    'header',
    { class: 'view__head' },
    el(
      'div',
      { class: 'stack stack--tight' },
      el('h2', { class: 'view__title', id: 'view-plans' }, '行程方案'),
      el(
        'p',
        { class: 'view__sub' },
        '依固定旅遊時段（如週六出發、隔週日回）比較候選週末總價與去回班機搭配。',
      ),
    ),
    el(
      'span',
      { class: 'row wrap' },
      plan ? badge(String(plan.label || plan.name || ''), 'fresh') : null,
      plan ? badge(String(plan.covered_slots || 0) + '/' + String(plan.slot_count || 0) + ' 個時段已涵蓋', 'neutral') : null,
      meta && meta.last_captured_at ? badge('擷取於 ' + stampText(meta.last_captured_at), 'neutral') : null,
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
    ),
  );

  if (plan === null && availablePlans.length === 0 && availableTrips.length === 0 && availableRT.length === 0) {
    return el('section', { class: 'view', 'aria-labelledby': 'view-plans' }, head, onboardingCard());
  }

  let currentScopeValue = '';
  if (filters.plan) currentScopeValue = 'plan:' + filters.plan;
  else if (filters.trip) currentScopeValue = 'trip:' + filters.trip;
  else if (filters.leg) currentScopeValue = 'leg:' + filters.leg;
  else if (plan) {
    if (availablePlans.some((item) => item.name === plan.name)) currentScopeValue = 'plan:' + plan.name;
    else if (plan.trip) currentScopeValue = 'trip:' + plan.trip;
    else if (plan.leg) currentScopeValue = 'leg:' + plan.leg;
  }

  const scopeSelect = el(
    'label',
    { class: 'field' },
    el('span', { class: 'field__label' }, '方案範圍'),
    el(
      'select',
      {
        class: 'select',
        name: 'plan_scope',
        dataset: { planScope: 'true' },
        on: {
          change: (event) => {
            const val = event && event.target ? String(event.target.value || '') : '';
            const idx = val.indexOf(':');
            const kind = idx >= 0 ? val.slice(0, idx) : '';
            const name = idx >= 0 ? val.slice(idx + 1) : '';
            if (typeof actions.scope === 'function') actions.scope({ kind, name });
          },
        },
      },
      availablePlans.map((item) => {
        const val = 'plan:' + String(item.name || '');
        return el('option', { value: val, selected: currentScopeValue === val ? true : null }, '方案：' + String(item.label || item.name || ''));
      }),
      availableTrips.map((item) => {
        const val = 'trip:' + String(item.name || '');
        return el('option', { value: val, selected: currentScopeValue === val ? true : null }, '開口行程：' + String(item.name || ''));
      }),
      availableRT.map((item) => {
        const val = 'leg:' + String(item.name || '');
        return el('option', { value: val, selected: currentScopeValue === val ? true : null }, '來回航段：' + legName(item.name));
      }),
    ),
  );

  const nightsValue = typeof filters.nights === 'string' && filters.nights !== ''
    ? filters.nights
    : plan && plan.min_nights !== null && plan.min_nights === plan.max_nights
      ? String(plan.min_nights)
      : '';
  const nightsOptions = ['', 'ANY', '3', '4', '5', '6', '7', '8', '9', '10', '14'];
  if (nightsValue !== '' && !nightsOptions.includes(nightsValue)) nightsOptions.push(nightsValue);

  const nightsField = el(
    'label',
    { class: 'field' },
    el('span', { class: 'field__label' }, '停留晚數'),
    el(
      'select',
      {
        class: 'select',
        name: 'nights',
        on: {
          change: (event) => {
            const val = event && event.target ? String(event.target.value || '') : '';
            if (typeof actions.filter === 'function') actions.filter({ nights: val });
          },
        },
      },
      nightsOptions.map((opt) =>
        el(
          'option',
          { value: opt, selected: nightsValue === opt ? true : null },
          opt === '' ? '依方案預設' : opt === 'ANY' ? '不限晚數' : opt + ' 晚',
        ),
      ),
    ),
  );

  const outHourSelect = el(
    'label',
    { class: 'field' },
    el('span', { class: 'field__label' }, '去程出發時段'),
    el(
      'select',
      {
        class: 'select',
        name: 'depart_hours',
        on: {
          change: (event) => {
            const val = event && event.target ? String(event.target.value || '') : '';
            if (typeof actions.filter === 'function') actions.filter({ depart_hours: val });
          },
        },
      },
      HOUR_OPTIONS.map((opt) =>
        el('option', { value: opt.value, selected: (filters.depart_hours || '') === opt.value ? true : null }, opt.label),
      ),
    ),
  );

  const retHourSelect = el(
    'label',
    { class: 'field' },
    el('span', { class: 'field__label' }, '回程出發時段'),
    el(
      'select',
      {
        class: 'select',
        name: 'return_depart_hours',
        on: {
          change: (event) => {
            const val = event && event.target ? String(event.target.value || '') : '';
            if (typeof actions.filter === 'function') actions.filter({ return_depart_hours: val });
          },
        },
      },
      HOUR_OPTIONS.map((opt) =>
        el('option', { value: opt.value, selected: (filters.return_depart_hours || '') === opt.value ? true : null }, opt.label),
      ),
    ),
  );

  const stopsValue = filters.max_stops !== undefined && filters.max_stops !== ''
    ? String(filters.max_stops)
    : plan && plan.max_stops !== null && plan.max_stops !== undefined
      ? String(plan.max_stops)
      : '';
  const stopsSelect = el(
    'label',
    { class: 'field' },
    el('span', { class: 'field__label' }, '轉機上限'),
    el(
      'select',
      {
        class: 'select',
        name: 'max_stops',
        on: {
          change: (event) => {
            const val = event && event.target ? String(event.target.value || '') : '';
            if (typeof actions.filter === 'function') actions.filter({ max_stops: val });
          },
        },
      },
      [
        { value: '', label: '不限' },
        { value: '0', label: '僅直飛 (0)' },
        { value: '1', label: '最多 1 次' },
        { value: '2', label: '最多 2 次' },
      ].map((opt) =>
        el('option', { value: opt.value, selected: stopsValue === opt.value ? true : null }, opt.label),
      ),
    ),
  );

  const effectiveTarget = filters.target_price !== undefined && filters.target_price !== ''
    ? filters.target_price
    : plan && finite(plan.target_total_price) !== null
      ? String(plan.target_total_price)
      : '';
  const targetInput = el(
    'label',
    { class: 'field' },
    el('span', { class: 'field__label' }, '目標總價'),
    el('input', {
      class: 'input input--num',
      type: 'number',
      name: 'target_price',
      min: '1',
      placeholder: '例：18000',
      value: effectiveTarget,
      on: {
        change: (event) => {
          const val = event && event.target ? String(event.target.value || '').trim() : '';
          if (typeof actions.filter === 'function') actions.filter({ target_price: val });
        },
      },
    }),
  );

  const sortValue = filters.psort || (plan && plan.sort) || 'date';
  const sortSelect = el(
    'label',
    { class: 'field' },
    el('span', { class: 'field__label' }, '排序'),
    el(
      'select',
      {
        class: 'select',
        name: 'psort',
        on: {
          change: (event) => {
            const val = event && event.target ? String(event.target.value || '') : 'date';
            if (typeof actions.filter === 'function') actions.filter({ psort: val === 'date' ? '' : val });
          },
        },
      },
      SORT_OPTIONS.map((opt) =>
        el('option', { value: opt.value, selected: sortValue === opt.value ? true : null }, opt.label),
      ),
    ),
  );

  const filterBar = el(
    'div',
    { class: 'stack stack--tight' },
    el(
      'div',
      { class: 'filter-bar' },
      scopeSelect,
      nightsField,
      outHourSelect,
      retHourSelect,
      stopsSelect,
      targetInput,
      sortSelect,
    ),
    el(
      'div',
      { class: 'toolbar' },
      el(
        'div',
        { class: 'toolbar__group' },
        weekdayChipGroup(
          '出發星期',
          filters.dw || '',
          plan ? plan.depart_weekdays : [],
          (dw) => typeof actions.filter === 'function' && actions.filter({ dw }),
        ),
        weekdayChipGroup(
          '回程星期',
          filters.rw || '',
          plan ? plan.return_weekdays : [],
          (rw) => typeof actions.filter === 'function' && actions.filter({ rw }),
        ),
      ),
      el('div', { class: 'toolbar__spacer' }),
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
                  on: { click: () => typeof actions.currency === 'function' && actions.currency(code) },
                },
                code,
              ),
            ),
          )
        : null,
      el(
        'button',
        {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          on: { click: () => typeof actions.reset === 'function' && actions.reset() },
        },
        '重設篩選',
      ),
    ),
  );

  const uncovered = plan && Array.isArray(plan.uncovered_slots) ? plan.uncovered_slots : [];
  const coverageBanner = uncovered.length > 0
    ? el(
        'div',
        { class: 'banner banner--warn' },
        el(
          'span',
          { class: 'small' },
          '注意：此方案有 ' +
            uncovered.length +
            ' 個時段尚未納入設定檔的抓取日期（' +
            uncovered.slice(0, 4).join('、') +
            (uncovered.length > 4 ? ' 等' : '') +
            '）。',
        ),
      )
    : null;

  const truncatedBanner = input.truncated === true
    ? el(
        'div',
        { class: 'banner banner--info' },
        el('span', { class: 'small' }, '資料庫讀取已達單次掃描上限，部分歷史明細可能已截斷。'),
      )
    : null;

  const visibleSlots = slots.filter(
    (slot) => slot && (slot.status !== 'priced' || currency === '' || slot.currency === currency),
  );
  const pricedSlots = visibleSlots.filter((slot) => slot.status === 'priced');
  const activeKpi = kpis.find((entry) => entry && entry.currency === currency) || null;

  const kpiStrip = activeKpi !== null
    ? el(
        'div',
        { class: 'kpi-grid' },
        kpiCard(
          '最划算時段',
          fmtPrice(activeKpi.cheapest_latest_price, currency),
          String(activeKpi.cheapest_slot_key || EM_DASH).replace('..', ' \u2192 '),
        ),
        kpiCard(
          '達標 / 歷史低點',
          String(activeKpi.meets_target_slots || 0) + ' / ' + String(activeKpi.at_low_slots || 0),
          finite(effectiveTarget) !== null
            ? '目標價 \u2264 ' + fmtPrice(effectiveTarget, currency)
            : '尚未設定目標總價',
        ),
        kpiCard(
          '有報價時段',
          String(activeKpi.priced_slots || 0) + ' / ' + String(activeKpi.total_slots || visibleSlots.length),
          String(activeKpi.stale_slots || 0) + ' 個時段待更新',
        ),
        kpiCard(
          '最高 / 最低價差',
          fmtPrice(activeKpi.price_spread, currency),
          '最高 ' + fmtPrice(activeKpi.most_expensive_latest_price, currency),
        ),
      )
    : null;

  const chartPanel = pricedSlots.length > 0
    ? comparisonChartPanel(
        pricedSlots,
        effectiveTarget,
        currency,
        input.activeSlot || '',
        actions,
      )
    : emptyState('此時段條件下尚無可比較的完整去回票價');

  const slotList = visibleSlots.length === 0
    ? el(
        'div',
        { class: 'empty' },
        el('p', { class: 'empty__title' }, '沒有符合目前條件的旅遊時段'),
        el('p', { class: 'empty__body' }, '請試著放寬星期、停留晚數或轉機次數條件。'),
      )
    : el(
        'div',
        { class: 'plan-slots' },
        visibleSlots.map((slot) =>
          slotCard(
            slot,
            {
              activeSlot: input.activeSlot || '',
              detail: input.detail || data.slot_detail || null,
              detailLoading: input.detailLoading === true,
              selectedOutUid: input.selectedOutUid || '',
              selectedRetUid: input.selectedRetUid || '',
              selectedRtUid: input.selectedRtUid || '',
              returnAirport: input.returnAirport || '',
              slotSelections: input.slotSelections || {},
              targetPrice: effectiveTarget,
              starred: input.starred || {},
              compared: input.compared || {},
            },
            actions,
          ),
        ),
      );

  const airlineBar = airlineFilterBar(availableAirlines, filters.exclude_airline || '', actions);

  return el(
    'section',
    { class: 'view', 'aria-labelledby': 'view-plans' },
    head,
    airlineBar,
    filterBar,
    coverageBanner,
    truncatedBanner,
    kpiStrip,
    chartPanel,
    slotList,
  );
}
