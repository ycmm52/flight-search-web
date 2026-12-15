/**
 * views/search.js — the Search Flights workspace.
 *
 * Pure render: `/api/v1/flights` (rows + total_rows) in, one element tree out. The view
 * never fetches and never reads a global; every control reports its change through the
 * `on` callbacks the caller supplies, and every filter the caller holds comes back in as
 * `props.filters`. That inversion is what makes the tools testable under a stub DOM and
 * keeps the URL the single source of truth for what is on screen.
 *
 * The result counter is the one number that must never be derived from what was
 * rendered: `showing K of M` uses `total_rows` for M, so a 60-row page of 4,000 matches
 * says "of 4,000" instead of quietly claiming there are 60.
 *
 * Every database string (`airline_name`, `flight_number`, `origin`, `destination`, `leg`,
 * `layovers_json`, `booking_url`) is created as a Text node by `el()`. `booking_url` is
 * validated by `safeBookingUrl`; when it fails, no anchor is emitted at all.
 */

import { el, fmtClock, fmtDropTag, fmtPrice, isAtLow, pct, proportion, safeBookingUrl, signed } from '../dom.js';
import { sparkline } from '../charts.js';
import { airlineName, cityName, legName, stopsName, termName, tripTypeName } from '../i18n.js';

const EM_DASH = '\u2014';
const WEEKDAYS = ['週日', '週一', '週二', '週三', '週四', '週五', '週六'];

/* Deliberately duplicated per module (see views/overview.js's note): no shared view
 * module exists in this lane's write set, and the tests pin each copy's behaviour. */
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

/**
 * An unsigned percentage for a proportion. `pct()` signs its output because it formats a
 * delta; "80% present" must not read "+80%", and "+15%" is an invalid CSS width.
 */
function bookLink(url, extraClass) {
  const safe = safeBookingUrl(url);
  if (safe === '') return null;
  return el(
    'a',
    {
      class: extraClass ? 'btn btn--sm ' + extraClass : 'btn btn--sm',
      href: safe,
      target: '_blank',
      rel: 'noopener noreferrer',
    },
    '訂票 \u2197',
  );
}

function badge(text, modifier) {
  return el('span', { class: modifier ? 'badge badge--' + modifier : 'badge' }, text);
}

/**
 * The OUTBOUND leg's arrival clock source.
 *
 * On a ROUND_TRIP row `arrival_at` is the RETURN leg's arrival (18:30 on the measured
 * fixture), while `outbound_arrival_at` is the outbound leg's (11:20). Printing
 * `arrival_at` next to `departure_at` produced "07:30 -> 18:30 · 2h 50m", a clock pair no
 * 2h50m flight can have. The rule, shared with `components/*.js`: the outbound row uses
 * `outbound_arrival_at ?? arrival_at`; only the return row uses `arrival_at`.
 */
export function outboundArrivalAt(row) {
  if (row === null || typeof row !== 'object') return null;
  return row.outbound_arrival_at !== undefined && row.outbound_arrival_at !== null
    ? row.outbound_arrival_at
    : row.arrival_at;
}

/* ------------------------------------------------------------------ */
/* Row projections (pure)                                             */
/* ------------------------------------------------------------------ */

/** `2027-05-01` -> `2027-05-01 週四`; the weekday is UTC-derived so it cannot drift. */
export function dateWithWeekday(date) {
  if (typeof date !== 'string' || date.length < 10) return date || EM_DASH;
  const parsed = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
  if (Number.isNaN(parsed.getTime())) return date;
  return date + ' ' + WEEKDAYS[parsed.getUTCDay()];
}

/** `170` -> `2小時50分`; null renders as an em dash, never as `null`. */
export function durationText(minutes) {
  const total = finite(minutes);
  if (total === null) return EM_DASH;
  const whole = Math.max(0, Math.round(total));
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (hours === 0) return rest + '分';
  return rest === 0 ? hours + '小時' : hours + '小時' + rest + '分';
}

/**
 * Airport codes out of `layovers_json`. The stored value is attacker-influenced, so it
 * is parsed defensively and only the short string codes are ever used; the result is
 * handed to `el()` as text. A malformed or hostile payload yields ''.
 */
export function layoverCodes(raw) {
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

/** `Nonstop` / `1 stop · KIX` / `2 stops`. */
export function stopsText(row) {
  const stops = finite(row.stops);
  const codes = layoverCodes(row.layovers_json);
  const suffix = codes.length > 0 ? ' \u00b7 ' + codes.join(' \u00b7 ') : '';
  if (stops === null) return '轉機次數未知' + suffix;
  if (stops <= 0) return stopsName(0) + suffix;
  return stopsName(stops) + suffix;
}

export function signalPill(signal) {
  switch (signal) {
    case 'at_low':
      return el('span', { class: 'signal signal--low' }, termName('at_low'));
    case 'near_low':
      return el('span', { class: 'signal signal--near' }, '接近低點');
    case 'high':
      return el('span', { class: 'signal signal--high' }, '偏高');
    case 'single_sample':
      return el('span', { class: 'signal signal--typical' }, '首次出現');
    default:
      return el('span', { class: 'signal signal--typical' }, termName('typical'));
  }
}

/** The badge set: 歷史低點, 降價, 已下架, 時刻異動, 自行轉機, 混艙. */
export function statusBadges(row) {
  const tags = [];
  const samples = finite(row.samples);
  if (isAtLow(row)) tags.push(badge(termName('at_low'), 'low'));
  const dropLabel = fmtDropTag(row.prev_delta, row.prev_delta_pct, row.currency, row.latest_price);
  if (dropLabel !== '') tags.push(badge(dropLabel, 'drop'));
  if (row.present_in_latest === false) tags.push(badge(termName('gone'), 'gone'));
  if (row.schedule_changed === true) tags.push(badge('時刻異動', 'sched'));
  if (row.self_transfer === true || row.self_transfer === 1) tags.push(badge('自行轉機', 'selfxfer'));
  if (row.mixed_cabin === true || row.mixed_cabin === 1) tags.push(badge('混艙', 'mixed'));
  if (tags.length === 0 && samples !== null && samples >= 2) tags.push(badge(termName('typical'), 'neutral'));
  return tags;
}

/** `TPE 台北` — the airport code is always kept, because that is what the ticket shows. */
function placeLabel(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw === '') return '';
  const name = cityName(raw);
  return name === raw ? raw : raw + ' ' + name;
}

/** `TPE 台北 → NGO 名古屋`. */
export function routeText(row) {
  return placeLabel(row.origin) + ' \u2192 ' + placeLabel(row.destination);
}

/** The carrier line: `中華航空 · CI154`. */
export function flightIdentity(row) {
  const parts = [];
  const carrier = airlineName(row.airline, row.airline_name, row.airline);
  if (carrier !== EM_DASH && carrier !== '') parts.push(carrier);
  if (typeof row.flight_number === 'string' && row.flight_number !== '') parts.push(row.flight_number);
  return parts.join(' \u00b7 ');
}

/** The counter line. K is what this page rendered; M is the server's match count. */
export function showingLine(rendered, totalRows) {
  const shown = finite(rendered) === null ? 0 : Math.max(0, Math.round(rendered));
  const total = finite(totalRows) === null ? shown : Math.max(0, Math.round(totalRows));
  return '顯示 ' + shown + ' 筆，共 ' + total + ' 筆航班';
}

/* ------------------------------------------------------------------ */
/* Controls                                                           */
/* ------------------------------------------------------------------ */

function field(label, control, hint) {
  return el(
    'label',
    { class: 'field' },
    el('span', { class: 'field__label' }, label),
    control,
    hint ? el('span', { class: 'field__hint' }, hint) : null,
  );
}

function selectField(label, name, value, options, extra = {}) {
  return field(
    label,
    el(
      'select',
      {
        class: 'select',
        name,
        disabled: extra.disabled ? true : null,
        dataset: { filter: name },
      },
      options.map((option) =>
        el(
          'option',
          { value: option.value, selected: option.value === value ? true : null },
          option.label,
        ),
      ),
    ),
  );
}

function textField(label, name, value, options) {
  const settings = options || {};
  return field(
    label,
    el('input', {
      class: settings.numeric ? 'input input--num' : 'input',
      type: settings.type || 'text',
      name,
      value: value === null || value === undefined ? '' : String(value),
      placeholder: settings.placeholder || '',
      maxlength: settings.maxlength || null,
      inputmode: settings.inputmode || null,
      dataset: { filter: name },
    }),
  );
}

function toggleButton(label, pressed, handler, extraClass) {
  return el(
    'button',
    {
      class: extraClass ? 'chip ' + extraClass : 'chip',
      type: 'button',
      'aria-pressed': pressed ? 'true' : 'false',
      on: { click: handler },
    },
    label,
  );
}

const SORTS = [
  { value: '', label: '預設排序' },
  { value: 'cheapest', label: '最便宜' },
  { value: 'drop', label: '降幅最大' },
  { value: 'drop_pct', label: '降幅百分比' },
  { value: 'low', label: '歷史低點' },
  { value: 'fastest', label: '最快' },
  { value: 'departure', label: '出發時刻' },
  { value: 'date', label: '日期' },
  { value: 'seen', label: '最近出現' },
];

const CHIPS = [
  { value: '', label: '全部' },
  { value: 'low', label: '航班歷史低點' },
  { value: 'drops', label: '降價（\u2193）' },
  { value: 'nonstop', label: '直飛' },
  { value: 'fresh', label: '剛更新（<24 小時）' },
  { value: 'starred', label: '已收藏（\u2605）' },
];

/** The Chinese label for a chip value, so the header badge never prints the raw enum. */
function chipLabel(value) {
  const found = CHIPS.find((chip) => chip.value === value);
  return found === undefined ? String(value) : found.label;
}

const HOURS = [
  { value: '', label: '不限時段' },
  { value: '6-12', label: '上午 06\u201312' },
  { value: '12-18', label: '下午 12\u201318' },
  { value: '18-24', label: '晚上 18\u201324' },
  { value: '0-6', label: '紅眼 00\u201306' },
];

function applyPatch(actions, patch) {
  if (typeof actions.filter === 'function') actions.filter(patch);
}

/**
 * The saved-preset strip: a name input + Save button, then one chip per stored preset
 * (click the name to apply) with its own delete control.
 *
 * Rendered ONLY when the caller supplies `props.presets` (an array). An older caller that
 * passes no presets gets exactly the previous tree, so the view stays total and pure: it
 * never reads localStorage itself, and every mutation goes out through `on.preset*`.
 * Preset names are user-supplied text; they reach the tree as Text nodes via `el()`.
 */
function presetBar(props, actions) {
  const presets = Array.isArray(props.presets)
    ? props.presets.filter((preset) => preset !== null && typeof preset === 'object')
    : null;
  if (presets === null) return null;
  let save = () => {};
  const nameInput = el('input', {
    class: 'input input--sm',
    type: 'text',
    name: 'preset_name',
    maxlength: '80',
    placeholder: '為這組篩選命名',
    on: {
      keydown: (event) => {
        if (event && event.key === 'Enter') {
          if (typeof event.preventDefault === 'function') event.preventDefault();
          save();
        }
      },
    },
  });
  const readName = () => {
    if (typeof nameInput.value === 'string' && nameInput.value.trim() !== '') {
      return nameInput.value.trim();
    }
    const attribute =
      typeof nameInput.getAttribute === 'function' ? nameInput.getAttribute('value') : null;
    return typeof attribute === 'string' ? attribute.trim() : '';
  };
  save = () => {
    if (typeof actions.presetSave === 'function') actions.presetSave(readName());
  };
  return el(
    'div',
    { class: 'chips preset-bar', role: 'group', 'aria-label': '已儲存的篩選預設' },
    nameInput,
    el(
      'button',
      {
        class: 'btn btn--sm preset-save',
        type: 'button',
        on: {
          click: save,
        },
      },
      '儲存預設',
    ),
    presets.map((preset) => {
      const id = preset.id === undefined || preset.id === null ? '' : String(preset.id);
      const name =
        typeof preset.name === 'string' && preset.name !== '' ? preset.name : id;
      return el(
        'span',
        { class: 'chip preset-chip', dataset: { preset: id } },
        el(
          'button',
          {
            class: 'preset-apply',
            type: 'button',
            title: '套用預設 ' + name,
            on: {
              click: () => {
                if (typeof actions.presetApply === 'function') actions.presetApply(id);
              },
            },
          },
          name,
        ),
        el(
          'button',
          {
            class: 'btn btn--icon btn--ghost preset-delete',
            type: 'button',
            'aria-label': '刪除預設 ' + name,
            on: {
              click: () => {
                if (typeof actions.presetDelete === 'function') actions.presetDelete(id);
              },
            },
          },
          '×',
        ),
      );
    }),
  );
}

function filterBar(props, actions) {
  const filters = props.filters !== null && typeof props.filters === 'object' ? props.filters : {};
  const legs = Array.isArray(props.legs) ? props.legs : [];
  const advanced = props.advanced !== null && typeof props.advanced === 'object' ? props.advanced : {};

  const selectedLeg = legs.find((leg) => String(leg.name || '') === String(filters.leg || '')) || null;
  const isOneWay = Boolean(selectedLeg && selectedLeg.trip === 'ONE_WAY');
  const hasActiveFilters = Boolean(
    (filters.leg || '') !== '' ||
      (filters.q || '') !== '' ||
      (filters.origin || '') !== '' ||
      (filters.dest || '') !== '' ||
      (filters.from || '') !== '' ||
      (filters.to || '') !== '' ||
      (filters.stops || '') !== '' ||
      (filters.chip || '') !== '' ||
      filters.vanished === true ||
      (advanced.depart_hours || '') !== '' ||
      (advanced.arrive_hours || '') !== '' ||
      (advanced.return_depart_hours || '') !== '' ||
      (advanced.max_duration || '') !== '' ||
      (advanced.min_price || '') !== '' ||
      (advanced.max_price || '') !== '' ||
      advanced.no_self_transfer === true ||
      advanced.no_mixed_cabin === true,
  );

  const scope = selectField('航段', 'leg', filters.leg || '', [
    { value: '', label: '全部航段' },
    ...legs.map((leg) => ({ value: String(leg.name || ''), label: legName(String(leg.name || '')) + (leg.trip ? ' \u00b7 ' + tripTypeName(leg.trip) : '') })),
  ]);

  return el(
    'form',
    {
      class: 'stack',
      'aria-label': '航班搜尋篩選條件',
      on: {
        submit: (event) => {
          if (event && typeof event.preventDefault === 'function') event.preventDefault();
          applyPatch(actions, { q: currentValue(event, 'q') });
        },
        change: (event) => {
          const target = event && event.target ? event.target : null;
          if (target === null) return;
          const name = target.dataset ? target.dataset.filter : '';
          if (!name) return;
          const patch = {};
          if (target.type === 'checkbox') patch[name] = target.checked === true;
          else patch[name] = target.value;
          applyPatch(actions, patch);
        },
      },
    },
    el(
      'div',
      { class: 'filter-bar' },
      scope,
      field(
        '搜尋',
        el('input', {
          class: 'input',
          type: 'search',
          name: 'q',
          value: filters.q || '',
          maxlength: '200',
          placeholder: '航班號、航空公司或機場',
          dataset: { filter: 'q' },
        }),
        '文字搜尋會與下方標籤合併套用',
      ),
      textField('出發地', 'origin', filters.origin, { maxlength: 3, placeholder: 'TPE', inputmode: 'text' }),
      textField('目的地', 'dest', filters.dest, { maxlength: 3, placeholder: 'NGO', inputmode: 'text' }),
      textField('起始日', 'from', filters.from, { type: 'date' }),
      textField('結束日', 'to', filters.to, { type: 'date' }),
      selectField('轉機', 'stops', filters.stops || '', [
        { value: '', label: '不限' },
        { value: '0', label: '直飛' },
        { value: '1', label: '\u2264 1 次' },
        { value: '2', label: '\u2264 2 次' },
      ]),
      selectField('排序', 'sort', filters.sort || '', SORTS),
      field(
        '顯示密度',
        el(
          'span',
          { class: 'btn-row', role: 'group', 'aria-label': '結果顯示密度' },
          toggleButton('卡片', props.density !== 'table', () => {
            if (typeof actions.density === 'function') actions.density('cards');
          }),
          toggleButton('表格', props.density === 'table', () => {
            if (typeof actions.density === 'function') actions.density('table');
          }),
        ),
      ),
    ),
    el(
      'div',
      { class: 'chips' },
      CHIPS.map((chip) =>
        toggleButton(
          chip.label,
          (filters.chip || '') === chip.value,
          () => {
            if (typeof actions.chip === 'function') actions.chip((filters.chip || '') === chip.value ? '' : chip.value);
          },
        ),
      ),
      hasActiveFilters
        ? el(
            'button',
            {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              on: {
                click: () => {
                  if (typeof actions.clear === 'function') actions.clear();
                },
              },
            },
            '清除篩選',
          )
        : null,
    ),
    presetBar(props, actions),
    el(
      'details',
      { class: 'panel' },
      el('summary', { class: 'panel__head small strong' }, '更多篩選'),
      el(
        'div',
        { class: 'panel__body' },
        el(
          'div',
          { class: 'grid' },
          selectField('出發時段', 'depart_hours', advanced.depart_hours || '', HOURS),
          selectField('抵達時段', 'arrive_hours', advanced.arrive_hours || '', HOURS),
          selectField(
            '回程出發時段',
            'return_depart_hours',
            isOneWay ? '' : advanced.return_depart_hours || '',
            HOURS,
            { disabled: isOneWay },
          ),
          textField('最長航程（分鐘）', 'max_duration', advanced.max_duration, { numeric: true, inputmode: 'numeric' }),
          textField('最低票價', 'min_price', advanced.min_price, { numeric: true, inputmode: 'decimal' }),
          textField('最高票價', 'max_price', advanced.max_price, { numeric: true, inputmode: 'decimal' }),
        ),
        el(
          'div',
          { class: 'chips' },
          el(
            'label',
            { class: 'chip' },
            el('input', {
              type: 'checkbox',
              name: 'no_self_transfer',
              checked: advanced.no_self_transfer === true ? true : null,
              dataset: { filter: 'no_self_transfer' },
            }),
            '排除自行轉機',
          ),
          el(
            'label',
            { class: 'chip' },
            el('input', {
              type: 'checkbox',
              name: 'no_mixed_cabin',
              checked: advanced.no_mixed_cabin === true ? true : null,
              dataset: { filter: 'no_mixed_cabin' },
            }),
            '排除混艙',
          ),
          el(
            'label',
            { class: 'chip' },
            el('input', {
              type: 'checkbox',
              name: 'vanished',
              checked: filters.vanished === true ? true : null,
              dataset: { filter: 'vanished' },
            }),
            '包含已消失／售完的航班',
          ),
        ),
        el(
          'div',
          { class: 'row' },
          el(
            'button',
            {
              class: 'btn',
              type: 'button',
              on: {
                click: (event) => {
                  const target = event ? event.target : null;
                  const form =
                    target && target.form
                      ? target.form
                      : event && event.currentTarget && typeof event.currentTarget.closest === 'function'
                        ? event.currentTarget.closest('form')
                        : null;
                  applyPatch(actions, readAdvanced(form));
                },
              },
            },
            '套用進階篩選',
          ),
          el(
            'button',
            {
              class: 'btn btn--ghost',
              type: 'reset',
              on: {
                click: () => {
                  if (typeof actions.clear === 'function') actions.clear();
                },
              },
            },
            '清除篩選',
          ),
        ),
      ),
    ),
  );
}

function currentValue(event, name) {
  const candidate = event && event.currentTarget && event.currentTarget.elements
    ? event.currentTarget
    : event && event.target && event.target.form
      ? event.target.form
      : event && event.target && event.target.elements
        ? event.target
        : null;
  const node = candidate && candidate.elements && candidate.elements.namedItem ? candidate.elements.namedItem(name) : null;
  return node && typeof node.value === 'string' ? node.value : '';
}

/** Collect the advanced block's values into an API-shaped patch. */
export function readAdvanced(form) {
  const patch = {};
  if (!form || !form.elements || typeof form.elements.namedItem !== 'function') return patch;
  const valueOf = (name) => {
    const node = form.elements.namedItem(name);
    return node && typeof node.value === 'string' ? node.value : '';
  };
  const checkedOf = (name) => {
    const node = form.elements.namedItem(name);
    return node !== null && typeof node === 'object' && node.checked === true;
  };
  for (const name of ['depart_hours', 'arrive_hours', 'return_depart_hours', 'max_duration', 'min_price', 'max_price']) {
    patch[name] = valueOf(name);
  }
  patch.no_self_transfer = checkedOf('no_self_transfer');
  patch.no_mixed_cabin = checkedOf('no_mixed_cabin');
  patch.vanished = checkedOf('vanished');
  return patch;
}

/* ------------------------------------------------------------------ */
/* Result rows                                                        */
/* ------------------------------------------------------------------ */

function rangeBullet(row) {
  const low = finite(row.best_price);
  const high = finite(row.max_price);
  const latest = finite(row.latest_price);
  if (low === null || high === null || latest === null || high <= low) return null;
  const position = Math.min(100, Math.max(0, ((latest - low) / (high - low)) * 100));
  return el(
    'div',
    { class: 'bullet' },
    el(
      'div',
      { class: 'bullet__track' },
      el('span', { class: 'bullet__fill', style: { left: '0%', right: '0%' } }),
      el('span', { class: 'bullet__marker', style: { left: position.toFixed(1) + '%' } }),
    ),
    el(
      'div',
      { class: 'bullet__label' },
      el('span', null, '最低 ' + fmtPrice(low, row.currency)),
      el('span', null, '最高 ' + fmtPrice(high, row.currency)),
    ),
  );
}

function cardActions(row, props, actions) {
  const starred = props.starred !== null && typeof props.starred === 'object' && props.starred[String(row.flight_uid)] === true;
  const compared = props.compared !== null && typeof props.compared === 'object' && props.compared[String(row.flight_uid)] === true;
  return el(
    'div',
    { class: 'row' },
    el(
      'button',
      {
        class: 'btn btn--icon btn--ghost star-toggle',
        type: 'button',
        'aria-pressed': starred ? 'true' : 'false',
        'aria-label': starred ? '取消收藏航班' : '收藏航班',
        on: {
          click: (event) => {
            if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
            if (typeof actions.star === 'function') actions.star(row.flight_uid);
          },
        },
      },
      '\u2605',
    ),
    el(
      'button',
      {
        class: 'btn btn--icon btn--ghost',
        type: 'button',
        'aria-pressed': compared ? 'true' : 'false',
        'aria-label': compared ? '移出比較' : '加入比較',
        on: {
          click: (event) => {
            if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
            if (typeof actions.compare === 'function') actions.compare(row.flight_uid);
          },
        },
      },
      '\u21c4',
    ),
  );
}

/**
 * A click/keydown handler that opens the inspector, but never steals a click from a real
 * control inside the row: a `Book ↗` anchor must navigate, a star must toggle, and only a
 * click on the row itself may open the drawer.
 */
function activateRow(row, actions) {
  return (event) => {
    if (event === null || event === undefined) return;
    if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
    const target = event.target;
    if (target && typeof target.closest === 'function') {
      const control = target.closest('a, button, input, select, textarea, label, summary');
      if (control !== null && control !== event.currentTarget) return;
    }
    if (event.type === 'keydown' && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    if (typeof actions.inspect === 'function') actions.inspect(row.flight_uid, event.currentTarget);
  };
}

function flightCard(row, props, actions) {
  const activate = activateRow(row, actions);
  const spark = Array.isArray(row.sparkline_prices)
    ? sparkline(row.sparkline_prices, { width: 180, height: 28, label: '同航班價格走勢' })
    : null;
  const obDur =
    row.outbound_duration_min !== undefined && row.outbound_duration_min !== null
      ? row.outbound_duration_min
      : row.duration_min;
  const hasReturn = typeof row.return_date === 'string' && row.return_date !== '';
  const retClock = row.return_departure_at ? fmtClock(row.return_departure_at) : '';
  const retDur = finite(row.return_duration_min);
  const prem = finite(row.premium_vs_unit_min);
  const dateSummary =
    dateWithWeekday(row.departure_date) +
    (hasReturn ? ' .. ' + dateWithWeekday(row.return_date) : '') +
    ' \u00b7 ' +
    routeText(row);
  const idParts = [flightIdentity(row)];
  if (typeof row.return_flight_number === 'string' && row.return_flight_number !== '') {
    idParts.push('\u21a9 ' + row.return_flight_number);
  }

  return el(
    'article',
    {
      class: 'card card--interactive',
      tabindex: '0',
      dataset: { uid: String(row.flight_uid || '') },
      on: { click: activate, keydown: activate },
    },
    el(
      'div',
      { class: 'card__head' },
      el(
        'span',
        { class: 'stack stack--tight' },
        el('span', { class: 'card__title' }, idParts.join(' ')),
        el('span', { class: 'card__meta' }, dateSummary),
      ),
      cardActions(row, props, actions),
    ),
    el(
      'div',
      { class: 'card__body' },
      el(
        'div',
        { class: 'row wrap' },
        el('span', { class: 'clock small' }, fmtClock(row.departure_at) + ' \u2192 ' + fmtClock(outboundArrivalAt(row))),
        el('span', { class: 'dur small muted' }, durationText(obDur)),
        hasReturn && (retClock !== '' || retDur !== null)
          ? el(
              'span',
              { class: 'tiny muted nowrap' },
              '回程 ' + (retClock !== '' ? retClock : '') + (retDur !== null ? ' \u00b7 ' + durationText(retDur) : ''),
            )
          : null,
        el('span', { class: 'pill' }, stopsText(row)),
        ...statusBadges(row),
      ),
      el(
        'div',
        { class: 'row row--between wrap' },
        el(
          'span',
          { class: 'stack stack--tight' },
          el(
            'span',
            { class: 'row' },
            el('span', { class: 'price' }, fmtPrice(row.latest_price, row.currency)),
            deltaPill(row.prev_delta, row.prev_delta_pct),
          ),
          row.net_delta !== undefined && row.net_delta !== null
            ? el('span', { class: 'tiny muted nowrap' }, '淨變動 ' + signed(row.net_delta) + '（自首次出現）')
            : null,
        ),
        el(
          'span',
          { class: 'stack stack--tight' },
          spark,
          el(
            'span',
            { class: 'row' },
            signalPill(row.buy_signal),
            finite(row.from_low) === null || finite(row.from_low) === 0
              ? null
              : el('span', { class: 'tiny muted nowrap' }, '+' + fmtPrice(row.from_low, row.currency) + ' 較低點'),
            prem === null
              ? null
              : el(
                  'span',
                  { class: 'tiny muted nowrap' },
                  prem === 0 ? '等於單位最低價' : '+' + fmtPrice(prem, row.currency) + ' 較單位最低價',
                ),
          ),
        ),
      ),
      rangeBullet(row),
    ),
    el(
      'div',
      { class: 'card__foot' },
      el(
        'span',
        { class: 'row small muted' },
        el('span', null, (finite(row.samples) || 0) + ' 次掃描'),
        row.presence_ratio !== undefined ? el('span', null, '\u00b7 ' + proportion((finite(row.presence_ratio) || 0) * 100) + ' 出現率') : null,
      ),
      el(
        'span',
        { class: 'row' },
        el(
          'button',
          {
            class: 'btn btn--sm',
            type: 'button',
            on: {
              click: (event) => {
                if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
                if (typeof actions.inspect === 'function') actions.inspect(row.flight_uid, event ? event.currentTarget : null);
              },
            },
          },
          '檢視',
        ),
        bookLink(row.booking_url),
      ),
    ),
  );
}

function flightRow(row, props, actions) {
  const activate = activateRow(row, actions);
  const compared = props.compared !== null && typeof props.compared === 'object' && props.compared[String(row.flight_uid)] === true;
  const starred = props.starred !== null && typeof props.starred === 'object' && props.starred[String(row.flight_uid)] === true;
  return el(
    'tr',
    {
      tabindex: '0',
      dataset: { uid: String(row.flight_uid || '') },
      on: { click: activate, keydown: activate },
    },
    el(
      'td',
      null,
      el(
        'span',
        { class: 'row-actions' },
        el(
          'button',
          {
            class: 'btn btn--icon btn--ghost star-toggle',
            type: 'button',
            'aria-pressed': starred ? 'true' : 'false',
            'aria-label': '收藏航班',
            on: { click: (event) => { if (event && event.stopPropagation) event.stopPropagation(); if (actions.star) actions.star(row.flight_uid); } },
          },
          '\u2605',
        ),
        el(
          'button',
          {
            class: 'btn btn--icon btn--ghost',
            type: 'button',
            'aria-pressed': compared ? 'true' : 'false',
            'aria-label': '加入比較',
            on: { click: (event) => { if (event && event.stopPropagation) event.stopPropagation(); if (actions.compare) actions.compare(row.flight_uid); } },
          },
          '\u21c4',
        ),
      ),
    ),
    el(
      'td',
      null,
      flightIdentity(row) +
        (typeof row.return_flight_number === 'string' && row.return_flight_number !== ''
          ? ' \u21a9 ' + row.return_flight_number
          : ''),
    ),
    el(
      'td',
      { class: 'nowrap' },
      dateWithWeekday(row.departure_date) +
        (typeof row.return_date === 'string' && row.return_date !== ''
          ? ' .. ' + row.return_date
          : ''),
    ),
    el('td', { class: 'nowrap' }, routeText(row)),
    el('td', { class: 'clock nowrap' }, fmtClock(row.departure_at) + ' \u2192 ' + fmtClock(outboundArrivalAt(row))),
    el(
      'td',
      { class: 'dur num' },
      durationText(
        row.outbound_duration_min !== undefined && row.outbound_duration_min !== null
          ? row.outbound_duration_min
          : row.duration_min,
      ),
    ),
    el('td', null, stopsText(row)),
    el('td', { class: 'num price right' }, fmtPrice(row.latest_price, row.currency)),
    el('td', { class: 'num right' }, deltaPill(row.prev_delta, row.prev_delta_pct)),
    el(
      'td',
      { class: 'num right' },
      finite(row.from_low) === null
        ? EM_DASH
        : '+' + fmtPrice(row.from_low, row.currency) +
            (finite(row.premium_vs_unit_min) !== null && finite(row.premium_vs_unit_min) > 0
              ? '（+' + fmtPrice(row.premium_vs_unit_min, row.currency) + ' 單位）'
              : ''),
    ),
    el('td', null, signalPill(row.buy_signal)),
    el(
      'td',
      { class: 'nowrap' },
      el(
        'span',
        { class: 'row' },
        statusBadges(row).slice(0, 2),
        bookLink(row.booking_url, 'btn--ghost'),
      ),
    ),
  );
}

function resultsTable(rows, props, actions) {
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
          el('th', { scope: 'col' }, ''),
          el('th', { scope: 'col' }, '航班'),
          el('th', { scope: 'col' }, '日期'),
          el('th', { scope: 'col' }, '航線'),
          el('th', { scope: 'col' }, '時刻'),
          el('th', { scope: 'col', class: 'num' }, '時長'),
          el('th', { scope: 'col' }, '轉機'),
          el('th', { scope: 'col', class: 'num' }, '最新票價'),
          el('th', { scope: 'col', class: 'num' }, '\u0394'),
          el('th', { scope: 'col', class: 'num' }, '較低點'),
          el('th', { scope: 'col' }, '訊號'),
          el('th', { scope: 'col' }, '狀態'),
        ),
      ),
      el('tbody', null, rows.map((row) => flightRow(row, props, actions))),
    ),
  );
}

/* ------------------------------------------------------------------ */
/* render                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {{
 *   result?: {rows?: Array, total_rows?: number, limit?: number, offset?: number,
 *             currencies?: string[], database_missing?: boolean, missing_uids?: Array},
 *   filters?: Object,
 *   advanced?: Object,
 *   legs?: Array,
 *   density?: 'cards'|'table',
 *   starred?: Object<string, boolean>,
 *   compared?: Object<string, boolean>,
 *   on?: Object,
 * }} props
 * @returns {Element}
 */
export function render(props) {
  const input = props !== null && typeof props === 'object' ? props : {};
  const result = input.result !== null && typeof input.result === 'object' ? input.result : {};
  const actions = input.on !== null && typeof input.on === 'object' ? input.on : {};
  const filters = input.filters !== null && typeof input.filters === 'object' ? input.filters : {};
  const rows = (Array.isArray(result.rows) ? result.rows : []).filter(
    (row) => row !== null && typeof row === 'object',
  );
  const totalRows = finite(result.total_rows);
  const limit = finite(result.limit);
  const offset = finite(result.offset) || 0;
  const density = input.density === 'table' ? 'table' : 'cards';
  const missing = Array.isArray(result.missing_uids) ? result.missing_uids : [];
  const pageStart = rows.length === 0 ? 0 : offset + 1;
  const pageEnd = offset + rows.length;
  const hasPrev = offset > 0;
  const hasNext = limit !== null && limit > 0 && totalRows !== null && offset + limit < totalRows;

  const toolbar = el(
    'div',
    { class: 'toolbar' },
    el(
      'div',
      { class: 'toolbar__group' },
      el('span', { class: 'small muted', role: 'status' }, showingLine(rows.length, totalRows)),
      limit !== null && rows.length > 0
        ? el('span', { class: 'tiny muted nowrap' }, '第 ' + pageStart + '\u2013' + pageEnd + ' 筆')
        : null,
    ),
    el('div', { class: 'toolbar__spacer' }),
    el(
      'div',
      { class: 'toolbar__group' },
      el(
        'button',
        {
          class: 'btn btn--sm',
          type: 'button',
          on: { click: () => { if (typeof actions.exportCsv === 'function') actions.exportCsv(); } },
        },
        '匯出 CSV',
      ),
      el(
        'button',
        {
          class: 'btn btn--sm',
          type: 'button',
          on: { click: () => { if (typeof actions.copyUrl === 'function') actions.copyUrl(); } },
        },
        '複製網址',
      ),
      el(
        'button',
        {
          class: 'btn btn--sm',
          disabled: hasPrev ? null : true,
          type: 'button',
          on: { click: () => { if (hasPrev && typeof actions.page === 'function') actions.page(Math.max(0, offset - (limit || 0))); } },
        },
        '\u2190 上一頁',
      ),
      el(
        'button',
        {
          class: 'btn btn--sm',
          disabled: hasNext ? null : true,
          type: 'button',
          on: { click: () => { if (hasNext && typeof actions.page === 'function') actions.page(offset + (limit || 0)); } },
        },
        '下一頁 \u2192',
      ),
    ),
  );

  const body = (() => {
    if (result.database_missing === true) {
      return el(
        'div',
        { class: 'empty' },
        el('p', { class: 'empty__title' }, '找不到票價資料庫'),
        el(
          'p',
          { class: 'empty__body' },
          '請讓伺服器指向已建立內容的資料庫，或先執行一次有界掃描。' +
            '這個頁面無法自行建立資料庫。',
        ),
      );
    }
    if (rows.length === 0) {
      return el(
        'div',
        { class: 'empty' },
        el('p', { class: 'empty__title' }, '沒有符合這些篩選條件的航班'),
        el(
          'p',
          { class: 'empty__body' },
          '放寬日期範圍、清除文字搜尋，或勾選包含已消失的航班——' +
            '售完的行程仍然留在歷史記錄裡。',
        ),
      );
    }
    return density === 'table'
      ? resultsTable(rows, input, actions)
      : el('div', { class: 'card-list' }, rows.map((row) => flightCard(row, input, actions)));
  })();

  const missingBanner =
    missing.length > 0
      ? el(
          'div',
          { class: 'banner banner--warn' },
          el(
            'span',
            { class: 'stack stack--tight' },
            el('span', { class: 'small strong' }, missing.length + ' 個釘選航班已不在資料庫中'),
            el('span', { class: 'tiny mono truncate' }, String(missing[0])),
          ),
        )
      : null;

  return el(
    'section',
    { class: 'view', 'aria-labelledby': 'view-search' },
    el(
      'header',
      { class: 'view__head' },
      el(
        'div',
        { class: 'stack stack--tight' },
        el('h2', { class: 'view__title', id: 'view-search' }, '搜尋航班'),
        el('p', { class: 'view__sub' }, '所有曾觀察到的行程，每個航班一張卡片。'),
      ),
      el(
        'span',
        { class: 'row' },
        (filters.chip || '') !== '' ? badge('標籤：' + chipLabel(filters.chip), 'fresh') : null,
        filters.vanished === true ? badge('已包含消失航班', 'sched') : null,
        Array.isArray(result.currencies) && result.currencies.length > 0
          ? badge(result.currencies.join(' \u00b7 '), 'neutral')
          : null,
      ),
    ),
    filterBar(input, actions),
    missingBanner,
    toolbar,
    body,
  );
}
