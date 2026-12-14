/**
 * charts.js — the WebUI's inline SVG chart engine.
 *
 * Every drawing function here is a PURE function of its arguments: it takes explicit
 * geometry inputs plus plain numbers/dates, and returns a detached element tree built
 * through `dom.js`. No fetch, no store, no module-level mutable state, no `document`
 * lookup at import time. That is what makes the maths testable under Node with a
 * stub DOM, without a browser and without the API.
 *
 * The degenerate cases are the substance, not polish. They mirror the server-side
 * contract in `html_export.py`:
 *
 *   `_plotted_points`  — a price is paired with its own point BEFORE anything is
 *                        indexed, so one `price=null` batch can never shift a later
 *                        timestamp onto its neighbour's label.
 *   `_history_svg`     — zero points is an empty state (never an empty `<svg>`);
 *                        one point is a single centred dot (never `/ (count - 1)`);
 *                        a flat series pins to the vertical centre (never `0 / 0`).
 *   `_flight_axis`     — one shared, UTC-sorted axis of batch stamps; a flight that
 *                        was missing in batch 3 keeps its batch-4 point in the batch-4
 *                        column instead of sliding left.
 *   `_series_runs`     — a solid run ends at a slot jump OR at
 *                        `missed_batches_since_prev > 0`; each join becomes a dotted
 *                        bridge plus a hollow marker, so a gap is never drawn as a
 *                        flat segment.
 *
 * Coordinates go through `coord()`, which formats one decimal and degrades any
 * non-finite value to `"0"` — the same rule as the server's `_coord`. Dimensions go
 * through `dimension()`, which clamps to a finite band. Adding a new attribute is
 * therefore safe only if you route its value through one of those two helpers or know
 * it to be a literal integer.
 *
 * X placement is slot-based, not list-index-based: a point's x comes from its position
 * on the chronological axis. The server's single-flight `_history_svg` derives x from
 * the FILTERED index (so a null price compresses its curve), while its overlay derives
 * x from `_flight_axis` slots. The two server surfaces disagree; this module follows
 * the overlay and the Phase-21 rule at `21-CONTEXT.md:93` ("without shifting
 * neighboring timestamp indices"), because the slot is the only placement that keeps a
 * gap visible.
 *
 * Text is the caller's job. This module renders numbers and date stamps only (axis
 * labels, value labels, `<title>` tooltips). It never renders an airline name, a
 * flight number, a currency or any other database string; an optional `label` option
 * exists for the `aria-label` of the `<svg>` and must be a caller-authored static
 * string, never a database value.
 */

import { svgEl, el } from './dom.js';

/* ------------------------------------------------------------------ */
/* Numeric hygiene                                                     */
/* ------------------------------------------------------------------ */

/** Smallest/largest drawing surface accepted, so a hostile width cannot explode. */
const MIN_WIDTH = 8;
const MAX_WIDTH = 16000;
const MIN_HEIGHT = 8;
const MAX_HEIGHT = 16000;

const DEFAULT_PADDING = Object.freeze({ top: 16, right: 16, bottom: 32, left: 44 });
const BAR_PADDING = Object.freeze({ top: 10, right: 4, bottom: 18, left: 4 });

/* Four design tokens x four dash patterns = sixteen distinguishable series, enough for
 * the eight the History Lab allows. Colours are applied as inline `style` because
 * `styles.css` paints every `.chart .line` accent and a presentation attribute loses to
 * a class rule; a per-series class has no rule of its own yet. */
const SERIES_TOKENS = Object.freeze([
  'var(--accent)',
  'var(--emerald)',
  'var(--amber)',
  'var(--coral)',
]);
const SERIES_DASHES = Object.freeze(['', '6 4', '2 3', '8 3 2 3']);

/**
 * The finite number a value denotes, or `null`.
 *
 * Stricter than `Number()` on purpose: `Number('')`, `Number(null)` and `Number(true)`
 * are all `0`, which would turn a missing fare into the cheapest fare on the chart.
 */
function num(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (text === '') return null;
    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** A finite dimension, clamped into `[minimum, maximum]`; `fallback` for non-numbers. */
function dimension(value, fallback, minimum, maximum) {
  const parsed = num(value);
  if (parsed === null) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

/** One SVG coordinate: one decimal place, `"0"` for anything non-finite. */
function coord(value) {
  const parsed = num(value);
  return parsed === null ? '0' : parsed.toFixed(1);
}

/** `12300` -> `"12,300"`. Locale-independent so a test can pin the exact string. */
function groupDigits(value) {
  const parsed = num(value);
  if (parsed === null) return '0';
  const rounded = Math.round(parsed);
  if (Math.abs(rounded) >= 1e15) return String(rounded);
  const sign = rounded < 0 ? '-' : '';
  const digits = String(Math.abs(rounded));
  let text = '';
  for (let index = 0; index < digits.length; index += 1) {
    if (index > 0 && (digits.length - index) % 3 === 0) text += ',';
    text += digits[index];
  }
  return sign + text;
}

/** `6.25` -> `"+6.3%"`, `0` -> `"0.0%"`. */
function signedPercent(value) {
  const parsed = num(value);
  if (parsed === null) return '0.0%';
  const rounded = Math.abs(parsed) < 0.05 ? 0 : parsed;
  const sign = rounded > 0 ? '+' : '';
  return sign + rounded.toFixed(1) + '%';
}

/* ------------------------------------------------------------------ */
/* Chronology                                                          */
/* ------------------------------------------------------------------ */

/* Mirrors `html_export._STAMP`: an ISO-like instant with an optional seconds field and
 * an optional `+HH:MM` offset. Captured stamps come from one writer clock but legacy
 * rows carry `+08:00` while newer ones carry `+00:00`, so text order is not time order. */
const STAMP =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))?$/i;

/**
 * `{stamp, minutes, ms}` for an ISO-like stamp, or `null` when it cannot be placed in time.
 *
 * Uses Gregorian `Date.UTC` round-trip validation and subtracts any timezone offset,
 * supporting naive UTC stamps, `Z`/`z`, fractional seconds, seconds precision, and true
 * month/year/leap-day rollover ordering.
 */
function parseStamp(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = STAMP.exec(text);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  if (month < 1 || month > 12) return null;
  if (day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  const fracRaw = match[7] || '';
  const millis = fracRaw === '' ? 0 : Math.floor(Number((fracRaw + '000').slice(0, 3)));
  let offsetMs = 0;
  if (match[10] !== undefined) {
    const offH = Number(match[10]);
    const offM = Number(match[11]);
    if (offH > 23 || offM > 59) return null;
    offsetMs = (offH * 60 + offM) * 60000;
    if (match[9] === '-') offsetMs = -offsetMs;
  }
  const ms = check.getTime() + millis - offsetMs;
  return {
    stamp: text,
    ms,
    minutes: ms / 60000,
  };
}

function compareStamp(left, right) {
  if (left.ms !== right.ms) return left.ms - right.ms;
  if (left.stamp === right.stamp) return 0;
  return left.stamp < right.stamp ? -1 : 1;
}

/** The price a point denotes: the number itself, or its finite `price` field. */
function priceOf(raw) {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) return num(raw.price);
  return num(raw);
}

/**
 * One input point, normalised ONCE.
 *
 * The price and its own stamp travel together from here on, which is the pairing
 * contract of `_plotted_points`: a later filter can drop the point, but it can never
 * pair this price with a neighbour's timestamp.
 */
function readPoint(raw, index) {
  const record = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const parsed = record === null ? null : parseStamp(record.captured_at);
  const status =
    record !== null && typeof record.status === 'string'
      ? record.status.trim().toLowerCase()
      : '';
  return {
    index,
    raw,
    price: record === null ? num(raw) : num(record.price),
    absent: status === 'absent',
    missed: readMissed(record),
    departure:
      record !== null && typeof record.departure_at === 'string' ? record.departure_at : '',
    stamp: parsed === null ? '' : parsed.stamp,
    ms: parsed === null ? null : parsed.ms,
    minutes: parsed === null ? null : parsed.minutes,
  };
}

/** `missed_batches_since_prev` as a non-negative integer; 0 for absent/nonsense. */
function readMissed(record) {
  if (record === null) return 0;
  const value = num(record.missed_batches_since_prev);
  return value === null || value < 1 ? 0 : Math.floor(value);
}

/** `[{captured_at}]` or `["stamp"]` -> sorted, de-duplicated `{stamp, minutes}` list. */
function collectStamps(entries) {
  const stamps = [];
  if (!Array.isArray(entries)) return stamps;
  for (const entry of entries) {
    const value = entry !== null && typeof entry === 'object' ? entry.captured_at : entry;
    const parsed = parseStamp(value);
    if (parsed !== null) stamps.push(parsed);
  }
  return stamps;
}

/** Sort, then keep the first occurrence of each stamp; slots are the sort positions. */
function finishAxis(entries) {
  const sorted = entries.slice().sort(compareStamp);
  const stamps = [];
  const slots = new Map();
  for (const entry of sorted) {
    if (slots.has(entry.stamp)) continue;
    slots.set(entry.stamp, stamps.length);
    stamps.push(entry.stamp);
  }
  return { stamps, slots };
}

/**
 * The axis this geometry draws on, or `null` for index mode.
 *
 * An explicit option wins; otherwise the points' own stamps form the axis; otherwise
 * (a bare number list, e.g. a sparkline) there is no time axis and array index is the
 * slot. An explicit axis with no parseable stamp falls back to the points' own stamps
 * rather than silently emptying the chart.
 */
function resolveAxis(points, option) {
  const explicit = collectStamps(option);
  if (explicit.length > 0) return finishAxis(explicit);
  const own = [];
  for (const point of points) {
    if (point.stamp !== '') own.push({ stamp: point.stamp, ms: point.ms, minutes: point.minutes });
  }
  return own.length > 0 ? finishAxis(own) : null;
}

/** Sorted, de-duplicated stamps across several raw lists; `null` when there are none. */
function unionStamps(lists) {
  const collected = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const value = entry !== null && typeof entry === 'object' ? entry.captured_at : entry;
      const parsed = parseStamp(value);
      if (parsed !== null) collected.push(parsed);
    }
  }
  if (collected.length === 0) return null;
  return finishAxis(collected).stamps;
}

/* ------------------------------------------------------------------ */
/* Geometry input                                                      */
/* ------------------------------------------------------------------ */

/** Padding as four finite, non-negative edges that always leave a 1px inner area. */
function normalisePadding(padding, width, height) {
  const limit = Math.max(width, height);
  const read = (value, fallback) => dimension(value, fallback, 0, limit);
  let edges;
  if (typeof padding === 'number' || typeof padding === 'string') {
    const all = read(padding, DEFAULT_PADDING.top);
    edges = { top: all, right: all, bottom: all, left: all };
  } else if (padding !== null && typeof padding === 'object') {
    edges = {
      top: read(padding.top, DEFAULT_PADDING.top),
      right: read(padding.right, DEFAULT_PADDING.right),
      bottom: read(padding.bottom, DEFAULT_PADDING.bottom),
      left: read(padding.left, DEFAULT_PADDING.left),
    };
  } else {
    edges = {
      top: DEFAULT_PADDING.top,
      right: DEFAULT_PADDING.right,
      bottom: DEFAULT_PADDING.bottom,
      left: DEFAULT_PADDING.left,
    };
  }
  const horizontal = edges.left + edges.right;
  const horizontalLimit = Math.max(0, width - 1);
  if (horizontal > horizontalLimit) {
    const scale = horizontal > 0 ? horizontalLimit / horizontal : 0;
    edges.left *= scale;
    // Derive the second edge from the limit instead of scaling it: `a*scale + b*scale`
    // can land a float epsilon above the limit, leaving an inner area just under 1px.
    edges.right = Math.max(0, horizontalLimit - edges.left);
  }
  const vertical = edges.top + edges.bottom;
  const verticalLimit = Math.max(0, height - 1);
  if (vertical > verticalLimit) {
    const scale = vertical > 0 ? verticalLimit / vertical : 0;
    edges.top *= scale;
    edges.bottom = Math.max(0, verticalLimit - edges.top);
  }
  return edges;
}

/* ------------------------------------------------------------------ */
/* geometry — the core                                                 */
/* ------------------------------------------------------------------ */

/**
 * Map chronological points onto x/y coordinates. Every chart below calls this.
 *
 * `geometry(points, options)` accepts numbers (`[12000, 9800]`), objects carrying
 * `{captured_at, price, status?, missed_batches_since_prev?, departure_at?}`, or the
 * API's own point/timeline rows unchanged. `options`:
 *
 *   width, height   sanitised into `[MIN_*, MAX_*]`; Infinity/NaN get the default.
 *   padding         number or `{top, right, bottom, left}`; clamped so the plot area
 *                   is never negative and is always at least 1x1.
 *   axis            explicit chronological axis: `String[]` or `[{captured_at}]`.
 *                   Omitted, the points' own stamps form it (sorted by UTC instant).
 *                   A point whose stamp is not on the axis is dropped, never moved.
 *   low, high       force the value scale (shared Y across overlaid series). Ignored
 *                   unless both are finite with `high > low`.
 *   value           `(raw, index) => number|null`, a selector overriding the price
 *                   (used by `% change` mode). Returning null drops the point.
 *
 * Returns a plain object — no DOM — with:
 *
 *   width, height, left, right, top, bottom, innerWidth, innerHeight, baseline
 *   axis      String[] of stamps, chronological (empty in index mode)
 *   mode      `"stamp"` or `"index"`
 *   count     axis slots (0 for an empty input)
 *   points    `[{index, slot, x, y, price, value, missed, departure, stamp}]`, one per
 *             plotted point, ascending by slot. `index` is the position in the input
 *             array, so a caller can tie a mark back to its row.
 *   dropped   `[{index, reason}]` with reason one of `bad_stamp`, `off_axis`,
 *             `absent`, `missing_price`, `missing_value`, `duplicate`
 *   low, high the finite scale actually used; equal when the series is flat
 *   flat      `true` when `high === low` (all points pin to the vertical centre)
 *   runs      contiguous solid runs (`slot[n] === slot[n-1]+1` and no missed batches)
 *   gaps      one entry per run join: `{from, to, x1, y1, x2, y2, holes, x}` where
 *             `holes` are the axis slots between the runs that carry no point and `x`
 *             is where a gap marker belongs (the first hole, else the bridge midpoint)
 *   empty     `true` when nothing is plotted (the caller renders an empty state)
 *   xAt(slot), yAt(value)  total functions: non-finite in, centre out; never NaN.
 */
export function geometry(points, options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const width = dimension(opts.width, 720, MIN_WIDTH, MAX_WIDTH);
  const height = dimension(opts.height, 260, MIN_HEIGHT, MAX_HEIGHT);
  const edges = normalisePadding(opts.padding, width, height);
  const left = edges.left;
  const right = edges.right;
  const top = edges.top;
  const bottom = edges.bottom;
  const innerWidth = Math.max(1, width - left - right);
  const innerHeight = Math.max(1, height - top - bottom);
  const baseline = height - bottom;
  const selector = typeof opts.value === 'function' ? opts.value : null;

  const list = Array.isArray(points) ? points : [];
  const read = list.map(readPoint);
  const axis = resolveAxis(read, opts.axis);
  const stamps = axis === null ? [] : axis.stamps;
  const slots = axis === null ? null : axis.slots;
  const forcedSlots = num(opts.slotCount);
  const count =
    axis === null
      ? (forcedSlots !== null && forcedSlots > read.length ? Math.trunc(forcedSlots) : read.length)
      : stamps.length;

  const plotted = [];
  const dropped = [];
  for (const point of read) {
    let slot;
    if (slots === null) {
      slot = point.index;
    } else {
      if (point.stamp === '') {
        dropped.push({ index: point.index, reason: 'bad_stamp' });
        continue;
      }
      if (!slots.has(point.stamp)) {
        dropped.push({ index: point.index, reason: 'off_axis' });
        continue;
      }
      slot = slots.get(point.stamp);
    }
    if (point.absent) {
      dropped.push({ index: point.index, reason: 'absent' });
      continue;
    }
    const value = selector === null ? point.price : num(selector(point.raw, point.index));
    if (value === null) {
      dropped.push({
        index: point.index,
        reason: selector === null ? 'missing_price' : 'missing_value',
      });
      continue;
    }
    plotted.push({
      index: point.index,
      slot,
      price: point.price === null ? value : point.price,
      value,
      missed: point.missed,
      departure: point.departure,
      stamp: point.stamp,
    });
  }

  plotted.sort((first, second) => first.slot - second.slot || first.index - second.index);
  const unique = [];
  let previousSlot = -1;
  for (const item of plotted) {
    if (item.slot === previousSlot) {
      dropped.push({ index: item.index, reason: 'duplicate' });
      continue;
    }
    unique.push(item);
    previousSlot = item.slot;
  }

  let low = num(opts.low);
  let high = num(opts.high);
  if (low === null || high === null || !(high > low)) {
    low = 0;
    high = 0;
    for (let index = 0; index < unique.length; index += 1) {
      const value = unique[index].value;
      if (index === 0 || value < low) low = value;
      if (index === 0 || value > high) high = value;
    }
  }
  const flat = !(high > low);

  function xAt(slot) {
    const parsed = num(slot);
    if (parsed === null || count <= 1) return left + innerWidth / 2;
    const clamped = Math.min(count - 1, Math.max(0, parsed));
    return left + (clamped * innerWidth) / (count - 1);
  }

  function yAt(value) {
    const parsed = num(value);
    if (parsed === null || flat) return top + innerHeight / 2;
    const ratio = Math.min(1, Math.max(0, (parsed - low) / (high - low)));
    return top + (1 - ratio) * innerHeight;
  }

  for (const item of unique) {
    item.x = xAt(item.slot);
    item.y = yAt(item.value);
  }

  const runs = [];
  let current = null;
  for (const item of unique) {
    const startsRun =
      current === null ||
      item.slot !== current[current.length - 1].slot + 1 ||
      item.missed > 0;
    if (startsRun) {
      current = [item];
      runs.push(current);
    } else {
      current.push(item);
    }
  }

  const occupied = new Set();
  for (const item of unique) occupied.add(item.slot);
  const gaps = [];
  for (let index = 0; index + 1 < runs.length; index += 1) {
    const before = runs[index];
    const after = runs[index + 1];
    const from = before[before.length - 1];
    const to = after[0];
    const holes = [];
    for (let slot = from.slot + 1; slot < to.slot; slot += 1) {
      if (!occupied.has(slot)) holes.push(slot);
    }
    gaps.push({
      from,
      to,
      x1: from.x,
      y1: from.y,
      x2: to.x,
      y2: to.y,
      holes,
      x: holes.length > 0 ? xAt(holes[0]) : (from.x + to.x) / 2,
    });
  }

  return {
    width,
    height,
    left,
    right,
    top,
    bottom,
    innerWidth,
    innerHeight,
    baseline,
    axis: stamps,
    mode: axis === null ? 'index' : 'stamp',
    count,
    points: unique,
    dropped,
    low,
    high,
    flat,
    runs,
    gaps,
    empty: unique.length === 0,
    xAt,
    yAt,
  };
}

/* ------------------------------------------------------------------ */
/* Shared drawing                                                      */
/* ------------------------------------------------------------------ */

/** The empty-state element every chart returns instead of an `<svg>` with no points. */
export function emptyState(message) {
  const text =
    typeof message === 'string' && message !== '' ? message : '沒有可繪製的票價資料點';
  return el('div', { class: 'chart__empty', role: 'status' }, text);
}

function svgRoot(width, height, label, extraClass) {
  const className = extraClass ? 'chart__svg ' + extraClass : 'chart__svg';
  return svgEl('svg', {
    class: className,
    viewBox: '0 0 ' + coord(width) + ' ' + coord(height),
    role: 'img',
    'aria-label': label,
  });
}

/** The baseline as a `<g class="axis">` so `.chart .axis line` paints it. */
function axisGroup(left, right, width, baseline) {
  return svgEl(
    'g',
    { class: 'axis' },
    svgEl('line', {
      x1: coord(left),
      y1: coord(baseline),
      x2: coord(width - right),
      y2: coord(baseline),
    }),
  );
}

/** Three faint horizontal rules at 25/50/75 % of the plot height. */
function gridLines(geo) {
  const lines = [];
  for (let step = 1; step < 4; step += 1) {
    const y = geo.top + (geo.innerHeight * step) / 4;
    lines.push(
      svgEl('line', {
        class: 'grid-line',
        x1: coord(geo.left),
        y1: coord(y),
        x2: coord(geo.width - geo.right),
        y2: coord(y),
      }),
    );
  }
  return lines;
}

/** `2026-01-02T00:00:00+00:00` -> `2026-01-02`; mirrors `html_export._short_stamp`. */
function shortStamp(stamp) {
  return stamp.length > 10 ? stamp.slice(0, 10) : stamp;
}

/** Up to `limit` evenly spaced slot indices, always including the first and last. */
function tickSlots(count, limit) {
  if (count <= 0) return [];
  if (count <= limit) {
    const every = [];
    for (let slot = 0; slot < count; slot += 1) every.push(slot);
    return every;
  }
  const seen = new Set();
  for (let index = 0; index < limit; index += 1) {
    seen.add(Math.round((index * (count - 1)) / (limit - 1)));
  }
  return Array.from(seen).sort((first, second) => first - second);
}

/** Date labels under the axis: date stamps only, never a caller string. */
function dateLabels(geo, limit) {
  if (geo.mode !== 'stamp' || geo.count === 0) return [];
  return tickSlots(geo.count, limit || 6).map((slot) =>
    svgEl(
      'text',
      {
        x: coord(geo.xAt(slot)),
        y: coord(geo.height - 6),
        'text-anchor': 'middle',
      },
      shortStamp(geo.axis[slot]),
    ),
  );
}

/** `<title>` text for one point: its own stamp and its own price, never a label. */
function pointTitle(item, percent) {
  const parts = [];
  if (item.stamp !== '') parts.push(item.stamp);
  parts.push(groupDigits(item.price));
  if (percent) parts.push(signedPercent(item.value));
  return parts.join(' ');
}

/** One inspectable dot: `data-i` ties it to the caller's row, `<title>` names it. */
function dotMark(item, radius, className, percent) {
  return svgEl(
    'circle',
    {
      class: className,
      'data-i': String(item.index),
      'data-slot': String(item.slot),
      cx: coord(item.x),
      cy: coord(item.y),
      r: String(radius),
      tabindex: '0',
    },
    svgEl('title', null, pointTitle(item, percent)),
  );
}

/** `"x,y x,y"` for a polyline. */
function pointList(items) {
  return items.map((item) => coord(item.x) + ',' + coord(item.y)).join(' ');
}

/* ------------------------------------------------------------------ */
/* sparkline                                                           */
/* ------------------------------------------------------------------ */

/**
 * The one-line price curve used inside tables.
 *
 * `prices` is the API's `sparkline_prices` array (or `unit.sparkline`): numbers, in
 * chronological order. Nulls, absent batches and non-numbers keep their slot but draw
 * nothing, so a missing scan shows as a break rather than a straight line.
 *
 *   options: width (120), height (28), dots (false), padding, label
 *
 * Returns an `<svg class="chart__svg spark">`; zero priced values return an empty state
 * instead. A single value returns one centred dot. A flat series is a horizontal line at
 * the vertical centre. Note `.spark` fixes the rendered height at 28px; a caller that
 * needs another height should override the class rather than the `height` option.
 */
export function sparkline(prices, options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const width = dimension(opts.width, 120, MIN_WIDTH, MAX_WIDTH);
  const height = dimension(opts.height, 28, MIN_HEIGHT, MAX_HEIGHT);
  const geo = geometry(prices, {
    width,
    height,
    padding: opts.padding === undefined ? { top: 3, right: 2, bottom: 3, left: 2 } : opts.padding,
  });
  if (geo.empty) return emptyState(opts.emptyMessage || '沒有價格歷史');
  const root = svgRoot(geo.width, geo.height, '價格走勢圖', 'spark');
  root.appendChild(axisGroup(geo.left, geo.right, geo.width, geo.baseline));
  if (geo.points.length === 1) {
    const single = geo.points[0];
    root.appendChild(dotMark(single, 2.5, 'dot', false));
  } else {
    for (const run of geo.runs) {
      if (run.length < 2) continue;
      root.appendChild(svgEl('polyline', { class: 'line', points: pointList(run) }));
    }
    if (opts.dots === true) {
      for (const item of geo.points) root.appendChild(dotMark(item, 1.8, 'dot', false));
    }
  }
  return root;
}

/* ------------------------------------------------------------------ */
/* historyCurve                                                        */
/* ------------------------------------------------------------------ */

/** `unitMin` as `[{captured_at, price}]`; a bare number becomes a constant baseline. */
function unitMinPoints(value) {
  if (value === null || value === undefined) return [];
  if (typeof value === 'number' || typeof value === 'string') {
    const price = num(value);
    return price === null ? [] : [{ captured_at: null, price, constant: true }];
  }
  if (!Array.isArray(value)) return [];
  const points = [];
  for (const entry of value) {
    if (entry !== null && typeof entry === 'object') {
      const price = num(
        entry.unit_batch_min !== undefined
          ? entry.unit_batch_min
          : entry.price !== undefined
            ? entry.price
            : entry.value,
      );
      points.push({ captured_at: entry.captured_at, price, constant: false });
    } else {
      points.push({ captured_at: null, price: num(entry), constant: false });
    }
  }
  return points;
}

/** A gap list (`gaps` option) as raw `{captured_at}` rows the axis can absorb. */
function gapPoints(value) {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => ({
    captured_at: entry !== null && typeof entry === 'object' ? entry.captured_at : entry,
  }));
}

/**
 * A single flight's price history.
 *
 * `points` is the API's `points` (or `timeline`, which is better: it keeps the absent
 * batches as real slots). `options`:
 *
 *   width (720), height (260), padding, dots (true), grid (true)
 *   axis       full batch stamps, e.g. `unit.unit_batches.map(b => b.captured_at)`.
 *              Supplying it keeps a skipped batch visible instead of compressing the
 *              curve; it also lets `unitMin` be placed.
 *   unitMin    `unit.unit_batches` rows (`{captured_at, unit_batch_min}`), a list of
 *              numbers, or a bare number for a constant dashed baseline.
 *   target     a finite price: draws the horizontal Target line (`fs_v1_targets`).
 *   gaps       extra stamps known to be missing (the `timeline`'s `status: "absent"`
 *              rows); they are added to the axis so a marker lands on their slot.
 *   label      static caller-authored `aria-label`; never a database string.
 *
 * Draws: baseline, grid, all-time-low line, unit-min baseline, target line, one solid
 * polyline per run, a dotted bridge per gap, a hollow marker per hole, schedule-shift
 * markers (a point whose `departure_at` differs from the previous one), the dots, the
 * high/low price labels and up to six date labels.
 */
function attachCrosshair(root, frame, itemsBySlot) {
  if (!Array.isArray(itemsBySlot) || itemsBySlot.length === 0) return;
  const line = svgEl('line', {
    class: 'crosshair',
    x1: coord(frame.left),
    y1: coord(frame.top),
    x2: coord(frame.left),
    y2: coord(frame.baseline),
    visibility: 'hidden',
  });
  const readout = svgEl(
    'text',
    {
      class: 'crosshair__label label-strong',
      x: coord(frame.width - frame.right),
      y: coord(Math.max(10, frame.top - 2)),
      'text-anchor': 'end',
      visibility: 'hidden',
    },
    '',
  );
  root.appendChild(line);
  root.appendChild(readout);

  const count = Math.max(1, frame.count || itemsBySlot.length);
  const innerWidth = Math.max(1, frame.innerWidth || (frame.width - frame.left - frame.right));
  const band = Math.max(4, innerWidth / count);
  const hits = [];

  function showSlot(entry) {
    line.setAttribute('x1', coord(entry.x));
    line.setAttribute('x2', coord(entry.x));
    line.setAttribute('visibility', 'visible');
    const when = entry.stamp ? shortStamp(entry.stamp) : '#' + (entry.slot + 1);
    readout.textContent = when + ' · ' + entry.summary;
    readout.setAttribute('visibility', 'visible');
  }

  function hide() {
    line.setAttribute('visibility', 'hidden');
    readout.setAttribute('visibility', 'hidden');
  }

  itemsBySlot.forEach((entry, idx) => {
    const xPos = Math.min(frame.width - frame.right - 2, Math.max(frame.left, entry.x - band / 2));
    const w = Math.max(4, Math.min(band, frame.width - frame.right - xPos));
    const hit = svgEl(
      'rect',
      {
        class: 'hit',
        x: coord(xPos),
        y: coord(frame.top),
        width: coord(w),
        height: coord(frame.innerHeight),
        tabindex: '0',
      },
      svgEl('title', null, (entry.stamp ? shortStamp(entry.stamp) + ': ' : '') + entry.summary),
    );
    hit.addEventListener('mouseenter', () => showSlot(entry));
    hit.addEventListener('focus', () => showSlot(entry));
    hit.addEventListener('mouseleave', hide);
    hit.addEventListener('blur', hide);
    hit.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' && idx + 1 < hits.length) {
        event.preventDefault();
        hits[idx + 1].focus();
      } else if (event.key === 'ArrowLeft' && idx - 1 >= 0) {
        event.preventDefault();
        hits[idx - 1].focus();
      } else if (event.key === 'Escape') {
        hide();
      }
    });
    hits.push(hit);
    root.appendChild(hit);
  });
}

export function historyCurve(points, options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const label = typeof opts.label === 'string' && opts.label !== '' ? opts.label : '價格歷史';
  const unitMin = unitMinPoints(opts.unitMin);
  const gaps = gapPoints(opts.gaps);
  const axis =
    opts.axis !== undefined
      ? opts.axis
      : unionStamps([points, unitMin, gaps]);
  const baseOpts = {
    width: opts.width,
    height: opts.height,
    padding: opts.padding,
    axis: axis === null ? undefined : axis,
  };
  const target = num(opts.target);
  const preGeo = geometry(points, baseOpts);
  if (preGeo.empty) return emptyState(opts.emptyMessage || '尚無價格歷史');

  // Expand Y domain to cover unitMin and active target so flat curves never stack
  // target / unitMin benchmarks onto the exact same Y coordinate.
  let domainLow = preGeo.low;
  let domainHigh = preGeo.high;
  for (const entry of unitMin) {
    if (entry.price === null) continue;
    if (entry.price < domainLow) domainLow = entry.price;
    if (entry.price > domainHigh) domainHigh = entry.price;
  }
  if (target !== null) {
    if (target < domainLow) domainLow = target;
    if (target > domainHigh) domainHigh = target;
  }
  const forcedLow = num(opts.low);
  const forcedHigh = num(opts.high);
  if (forcedLow !== null && forcedHigh !== null && forcedHigh > forcedLow) {
    domainLow = forcedLow;
    domainHigh = forcedHigh;
  }
  const geo =
    domainHigh > domainLow
      ? geometry(points, { ...baseOpts, low: domainLow, high: domainHigh })
      : preGeo;

  const root = svgRoot(geo.width, geo.height, label);
  root.appendChild(axisGroup(geo.left, geo.right, geo.width, geo.baseline));
  if (opts.grid !== false) {
    for (const line of gridLines(geo)) root.appendChild(line);
  }

  let flightLow = preGeo.low;
  let flightHigh = preGeo.high;
  if (geo.points.length > 0) {
    flightLow = Math.min(...geo.points.map((item) => item.price));
    flightHigh = Math.max(...geo.points.map((item) => item.price));
  }
  if (geo.points.length > 1 && flightHigh > flightLow) {
    root.appendChild(
      svgEl('line', {
        class: 'line line--low',
        x1: coord(geo.left),
        y1: coord(geo.yAt(flightLow)),
        x2: coord(geo.width - geo.right),
        y2: coord(geo.yAt(flightLow)),
      }),
    );
  }

  const shared = {
    width: geo.width,
    height: geo.height,
    padding: { top: geo.top, right: geo.right, bottom: geo.bottom, left: geo.left },
    axis: geo.axis.length > 0 ? geo.axis : undefined,
  };

  const constant = unitMin.find((entry) => entry.constant === true);
  if (constant !== undefined) {
    root.appendChild(
      svgEl('line', {
        class: 'line line--unit',
        x1: coord(geo.left),
        y1: coord(geo.yAt(constant.price)),
        x2: coord(geo.width - geo.right),
        y2: coord(geo.yAt(constant.price)),
      }),
    );
  } else if (unitMin.length > 0) {
    const unitGeo = geometry(unitMin, { ...shared, low: geo.low, high: geo.high });
    if (unitGeo.points.length === 1) {
      root.appendChild(
        svgEl('circle', {
          class: 'line--unit',
          cx: coord(unitGeo.points[0].x),
          cy: coord(unitGeo.points[0].y),
          r: '3',
          fill: 'none',
        }),
      );
    } else if (unitGeo.points.length > 1) {
      for (const run of unitGeo.runs) {
        if (run.length < 2) continue;
        root.appendChild(svgEl('polyline', { class: 'line line--unit', points: pointList(run) }));
      }
    }
  }

  if (target !== null) {
    root.appendChild(
      svgEl(
        'line',
        {
          class: 'line line--target',
          x1: coord(geo.left),
          y1: coord(geo.yAt(target)),
          x2: coord(geo.width - geo.right),
          y2: coord(geo.yAt(target)),
        },
        svgEl('title', null, '目標價 ' + groupDigits(target)),
      ),
    );
  }

  for (const run of geo.runs) {
    if (run.length < 2) continue;
    root.appendChild(svgEl('polyline', { class: 'line', points: pointList(run) }));
  }

  for (const gap of geo.gaps) {
    root.appendChild(
      svgEl(
        'line',
        {
          class: 'bridge',
          x1: coord(gap.x1),
          y1: coord(gap.y1),
          x2: coord(gap.x2),
          y2: coord(gap.y2),
        },
        svgEl('title', null, '資料缺口'),
      ),
    );
    for (const slot of gap.holes) {
      root.appendChild(
        svgEl(
          'circle',
          {
            class: 'dot dot--gap',
            cx: coord(geo.xAt(slot)),
            cy: coord(geo.baseline),
            r: '3',
            tabindex: '0',
          },
          svgEl('title', null, shortStamp(geo.axis[slot] || '') + ' 沒有資料'),
        ),
      );
    }
    if (gap.holes.length === 0) {
      root.appendChild(
        svgEl(
          'circle',
          {
            class: 'dot dot--gap',
            cx: coord(gap.x),
            cy: coord(geo.baseline),
            r: '3',
            tabindex: '0',
          },
          svgEl('title', null, '缺少批次資料'),
        ),
      );
    }
  }

  let previousDeparture = '';
  for (const item of geo.points) {
    if (item.departure !== '' && previousDeparture !== '' && item.departure !== previousDeparture) {
      root.appendChild(
        svgEl(
          'circle',
          {
            class: 'marker--sched',
            cx: coord(item.x),
            cy: coord(geo.top + 5),
            r: '3.5',
            tabindex: '0',
          },
          svgEl('title', null, '出發時間改為 ' + item.departure),
        ),
      );
    }
    if (item.departure !== '') previousDeparture = item.departure;
  }

  if (opts.dots !== false) {
    for (const item of geo.points) {
      root.appendChild(dotMark(item, geo.points.length === 1 ? 5 : 3, 'dot', false));
    }
  }

  if (geo.points.length === 1) {
    const single = geo.points[0];
    root.appendChild(
      svgEl(
        'text',
        {
          x: coord(single.x),
          y: coord(single.y - 12),
          'text-anchor': 'middle',
          class: 'label-strong',
        },
        groupDigits(single.price),
      ),
    );
  } else {
    root.appendChild(svgEl('text', { x: coord(4), y: coord(geo.top + 8) }, groupDigits(geo.high)));
    root.appendChild(
      svgEl('text', { x: coord(4), y: coord(geo.baseline - 4) }, groupDigits(geo.low)),
    );
  }

  for (const node of dateLabels(geo, 6)) root.appendChild(node);
  if (opts.interactive !== false && geo.points.length > 0) {
    attachCrosshair(
      root,
      geo,
      geo.points.map((item) => ({
        slot: item.slot,
        x: item.x,
        stamp: item.stamp,
        summary: groupDigits(item.price),
      })),
    );
  }
  return root;
}

/* ------------------------------------------------------------------ */
/* overlay                                                             */
/* ------------------------------------------------------------------ */

/** The first finite price on a series, in the axis' chronological order. */
function firstPrice(points, slots) {
  if (slots === null) {
    for (const raw of points) {
      const price = priceOf(raw);
      if (price !== null) return price;
    }
    return null;
  }
  let best = null;
  let bestSlot = Infinity;
  for (const raw of points) {
    const parsed = raw !== null && typeof raw === 'object' ? parseStamp(raw.captured_at) : null;
    if (parsed === null) continue;
    const slot = slots.get(parsed.stamp);
    if (slot === undefined) continue;
    const price = priceOf(raw);
    if (price === null) continue;
    if (slot < bestSlot) {
      best = price;
      bestSlot = slot;
    }
  }
  return best;
}

/**
 * Multi-flight price comparison: one path per series over ONE shared axis.
 *
 * `series` is `[{id?, points}]`; `points` are the API's per-flight `points` arrays.
 * The shared axis is the union of every series' stamps, so a flight that skipped a
 * batch keeps its later points in their own column and two curves cannot slide past
 * each other. `options`:
 *
 *   mode      `"absolute"` (default) or `"percent"` (change since that series' first
 *             price). A series whose first price is `<= 0` cannot be normalised: it is
 *             omitted from the paths and flagged with `data-percent-disabled="1"` on
 *             its (empty) group, never drawn as Infinity or NaN.
 *   axis      explicit shared axis; default: the union above.
 *   unitMin   `unit_batches` rows; drawn once as the dashed unit-min envelope.
 *   low/high  forced scale; default: across every plotted value (percent includes 0).
 *   width, height, padding, dots (true), label
 *
 * Returns `<svg>` with one `<g class="series-group" data-series="N">` per series. The
 * legend is the caller's job (labels are database strings): `seriesToken(i)` and
 * `seriesDash(i)` return the exact stroke and dash the group uses.
 */
export function overlay(series, options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const list = Array.isArray(series)
    ? series.filter((entry) => entry !== null && typeof entry === 'object')
    : [];
  const mode = opts.mode === 'percent' ? 'percent' : 'absolute';
  const label =
    typeof opts.label === 'string' && opts.label !== '' ? opts.label : '票價比較';
  const unitMin = unitMinPoints(opts.unitMin);
  const prepared = list.map((entry, index) => ({
    index,
    styleIndex:
      num(entry.styleIndex) !== null ? Math.abs(Math.trunc(num(entry.styleIndex))) : index,
    label: typeof entry.label === 'string' && entry.label !== '' ? entry.label : '系列 ' + (index + 1),
    points: Array.isArray(entry.points) ? entry.points : [],
    disabled: false,
  }));

  let axisOption = opts.axis;
  if (axisOption === undefined) {
    const lists = prepared.map((entry) => entry.points);
    lists.push(unitMin);
    axisOption = unionStamps(lists) || undefined;
  }
  const resolved = axisOption === undefined ? null : resolveAxis([], axisOption);
  const slots = resolved === null ? null : resolved.slots;
  const maxIndexLen =
    axisOption === undefined
      ? prepared.reduce((acc, entry) => Math.max(acc, entry.points.length), 0)
      : undefined;

  const shared = {
    width: opts.width,
    height: opts.height,
    padding: opts.padding,
    axis: axisOption,
    slotCount: maxIndexLen,
  };

  const base = prepared.map((entry) => geometry(entry.points, shared));
  if (mode === 'percent') {
    for (const entry of prepared) {
      const first = firstPrice(entry.points, slots);
      entry.first = first;
      entry.disabled = first === null || !(first > 0);
    }
  }

  const values = [];
  prepared.forEach((entry, index) => {
    const geo = base[index];
    if (mode === 'absolute') {
      for (const item of geo.points) values.push(item.value);
      return;
    }
    if (entry.disabled) return;
    for (const item of geo.points) values.push(((item.price - entry.first) / entry.first) * 100);
  });
  // The unit-min envelope is a BENCHMARK, not a series: in percent mode it has to be
  // normalised against its own first batch, or an absolute price would land on a
  // percentage axis and destroy the scale. A zero/negative baseline cannot be
  // normalised, so the envelope is simply not drawn in that case.
  const unitConstant = unitMin.find((entry) => entry.constant === true);
  let unitBaseline = null;
  if (mode === 'percent') {
    unitBaseline =
      unitConstant !== undefined ? unitConstant.price : firstPrice(unitMin, slots);
    if (unitBaseline !== null && !(unitBaseline > 0)) unitBaseline = null;
  }
  const drawUnitMin = unitMin.length > 0 && (mode === 'absolute' || unitBaseline !== null);
  for (const entry of unitMin) {
    if (entry.price === null) continue;
    if (mode === 'absolute') values.push(entry.price);
    else if (unitBaseline !== null) {
      values.push(((entry.price - unitBaseline) / unitBaseline) * 100);
    }
  }
  if (values.length === 0) {
    const blocked =
      mode === 'percent' &&
      prepared.some((entry) => entry.disabled && entry.points.length > 0);
    return emptyState(
      opts.emptyMessage ||
        (blocked ? '百分比變化需要非零的起始票價' : '沒有可比較的票價資料點'),
    );
  }
  let low = values[0];
  let high = values[0];
  for (const value of values) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  if (mode === 'percent') {
    if (low > 0) low = 0;
    if (high < 0) high = 0;
  }
  const forcedLow = num(opts.low);
  const forcedHigh = num(opts.high);
  if (forcedLow !== null && forcedHigh !== null && forcedHigh > forcedLow) {
    low = forcedLow;
    high = forcedHigh;
  }

  const frame = geometry([], { ...shared, low, high });
  const root = svgRoot(frame.width, frame.height, label);
  root.appendChild(axisGroup(frame.left, frame.right, frame.width, frame.baseline));
  if (opts.grid !== false) {
    for (const line of gridLines(frame)) root.appendChild(line);
  }
  if (mode === 'percent') {
    const zero = frame.yAt(0);
    root.appendChild(
      svgEl(
        'line',
        {
          class: 'grid-line',
          x1: coord(frame.left),
          y1: coord(zero),
          x2: coord(frame.width - frame.right),
          y2: coord(zero),
        },
        svgEl('title', null, '零百分比'),
      ),
    );
    root.appendChild(
      svgEl('text', { x: coord(4), y: coord(zero - 3) }, '0%'),
    );
  }

  if (drawUnitMin) {
    if (unitConstant !== undefined) {
      // A constant baseline normalises to exactly 0 %, which the percent reference line
      // already draws, so it only needs a mark of its own in absolute mode.
      if (mode === 'absolute') {
        root.appendChild(
          svgEl('line', {
            class: 'line line--unit',
            x1: coord(frame.left),
            y1: coord(frame.yAt(unitConstant.price)),
            x2: coord(frame.width - frame.right),
            y2: coord(frame.yAt(unitConstant.price)),
          }),
        );
      }
    } else {
      const unitValue =
        mode === 'percent'
          ? (raw) => {
              const price = priceOf(raw);
              if (price === null) return null;
              return ((price - unitBaseline) / unitBaseline) * 100;
            }
          : undefined;
      const unitGeo = geometry(unitMin, { ...shared, low, high, value: unitValue });
      if (unitGeo.points.length === 1) {
        root.appendChild(
          svgEl('circle', {
            class: 'line--unit',
            cx: coord(unitGeo.points[0].x),
            cy: coord(unitGeo.points[0].y),
            r: '3',
            fill: 'none',
          }),
        );
      } else {
        for (const run of unitGeo.runs) {
          if (run.length < 2) continue;
          root.appendChild(svgEl('polyline', { class: 'line line--unit', points: pointList(run) }));
        }
      }
    }
  }

  const slotMap = new Map();
  prepared.forEach((entry, index) => {
    const styleIdx = entry.styleIndex;
    const token = seriesToken(styleIdx);
    const dash = seriesDash(styleIdx);
    const group = svgEl('g', {
      class: 'series-group',
      'data-series': String(index),
      'data-percent-disabled': entry.disabled ? '1' : null,
    });
    if (entry.disabled) {
      root.appendChild(group);
      return;
    }
    const geo = geometry(entry.points, {
      ...shared,
      low,
      high,
      value:
        mode === 'percent'
          ? (raw) => {
              const price = priceOf(raw);
              if (price === null) return null;
              return ((price - entry.first) / entry.first) * 100;
            }
          : undefined,
    });
    if (geo.empty) {
      root.appendChild(group);
      return;
    }
    const percent = mode === 'percent';
    for (const run of geo.runs) {
      if (run.length < 2) continue;
      const attrs = {
        class: 'line',
        style: { stroke: token },
        points: pointList(run),
      };
      if (dash !== '') attrs['stroke-dasharray'] = dash;
      group.appendChild(svgEl('polyline', attrs));
    }
    for (const gap of geo.gaps) {
      const attrs = {
        class: 'bridge',
        style: { stroke: token },
        x1: coord(gap.x1),
        y1: coord(gap.y1),
        x2: coord(gap.x2),
        y2: coord(gap.y2),
      };
      group.appendChild(svgEl('line', attrs, svgEl('title', null, '資料缺口')));
      for (const slot of gap.holes) {
        group.appendChild(
          svgEl(
            'circle',
            {
              class: 'dot dot--gap',
              style: { stroke: token },
              cx: coord(geo.xAt(slot)),
              cy: coord(geo.baseline),
              r: '3',
              tabindex: '0',
            },
            svgEl('title', null, shortStamp(geo.axis[slot] || '') + ' 沒有資料'),
          ),
        );
      }
      if (gap.holes.length === 0) {
        group.appendChild(
          svgEl(
            'circle',
            {
              class: 'dot dot--gap',
              style: { stroke: token },
              cx: coord(gap.x),
              cy: coord(geo.baseline),
              r: '3',
              tabindex: '0',
            },
            svgEl('title', null, '缺少批次資料'),
          ),
        );
      }
    }
    if (opts.dots !== false) {
      for (const item of geo.points) {
        const slotEntry = slotMap.get(item.slot) || {
          slot: item.slot,
          x: item.x,
          stamp: item.stamp || (geo.axis[item.slot] || ''),
          parts: [],
        };
        const formatted = mode === 'percent' ? (item.value >= 0 ? '+' : '') + item.value.toFixed(1) + '%' : groupDigits(item.price);
        slotEntry.parts.push(entry.label + ': ' + formatted);
        slotMap.set(item.slot, slotEntry);
        group.appendChild(
          svgEl(
            'circle',
            {
              class: 'dot',
              style: { fill: token },
              'data-i': String(item.index),
              'data-slot': String(item.slot),
              cx: coord(item.x),
              cy: coord(item.y),
              r: '2.5',
              tabindex: '0',
            },
            svgEl('title', null, pointTitle(item, percent)),
          ),
        );
      }
    } else {
      for (const item of geo.points) {
        const slotEntry = slotMap.get(item.slot) || {
          slot: item.slot,
          x: item.x,
          stamp: item.stamp || (geo.axis[item.slot] || ''),
          parts: [],
        };
        const formatted = mode === 'percent' ? (item.value >= 0 ? '+' : '') + item.value.toFixed(1) + '%' : groupDigits(item.price);
        slotEntry.parts.push(entry.label + ': ' + formatted);
        slotMap.set(item.slot, slotEntry);
      }
    }
    root.appendChild(group);
  });

  const formatOverlayBound = (val) =>
    mode === 'percent' ? (val > 0 ? '+' : '') + val.toFixed(1) + '%' : groupDigits(val);
  root.appendChild(svgEl('text', { x: coord(4), y: coord(frame.top + 8) }, formatOverlayBound(high)));
  root.appendChild(svgEl('text', { x: coord(4), y: coord(frame.baseline - 4) }, formatOverlayBound(low)));

  for (const labelNode of dateLabels(frame, 6)) root.appendChild(labelNode);
  if (opts.interactive !== false && slotMap.size > 0) {
    const crosshairSlots = Array.from(slotMap.values())
      .sort((a, b) => a.slot - b.slot)
      .map((entry) => ({
        slot: entry.slot,
        x: entry.x,
        stamp: entry.stamp,
        summary: entry.parts.join(' · '),
      }));
    attachCrosshair(root, frame, crosshairSlots);
  }
  return root;
}

/* ------------------------------------------------------------------ */
/* Series styling (for the caller's legend)                            */
/* ------------------------------------------------------------------ */

/** The stroke token series `index` uses; the legend swatch must use the same one. */
export function seriesToken(index) {
  const parsed = num(index);
  const value = parsed === null ? 0 : Math.abs(Math.trunc(parsed));
  return SERIES_TOKENS[value % SERIES_TOKENS.length];
}

/** The `stroke-dasharray` series `index` uses (empty string for a solid line). */
export function seriesDash(index) {
  const parsed = num(index);
  const value = parsed === null ? 0 : Math.abs(Math.trunc(parsed));
  return SERIES_DASHES[Math.floor(value / SERIES_TOKENS.length) % SERIES_DASHES.length];
}

/* ------------------------------------------------------------------ */
/* Bars                                                                */
/* ------------------------------------------------------------------ */

/**
 * The shared bar builder behind `weekdayBars` and `stayBars`.
 *
 * Bars are scaled from zero, not from the minimum: a bar chart whose shortest bar is
 * full height lies about proportions. `maximum` is the largest plotted value, so a flat
 * series is seven equally full bars and no division by zero; when the maximum is not
 * positive every bar is zero-height rather than NaN.
 */
function barChart(rows, options, spec) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const width = dimension(opts.width, 320, MIN_WIDTH, MAX_WIDTH);
  const height = dimension(opts.height, 120, MIN_HEIGHT, MAX_HEIGHT);
  const edges = normalisePadding(
    opts.padding === undefined ? BAR_PADDING : opts.padding,
    width,
    height,
  );
  const innerWidth = Math.max(1, width - edges.left - edges.right);
  const innerHeight = Math.max(1, height - edges.top - edges.bottom);
  const baseline = height - edges.bottom;
  const metric =
    typeof opts.metric === 'string' && opts.metric !== '' ? opts.metric : 'avg_min_price';
  const list = Array.isArray(rows)
    ? rows.filter((row) => row !== null && typeof row === 'object')
    : [];

  const slots = spec.weekdays
    ? Array.from({ length: 7 }, (_unused, index) => index)
    : (() => {
        const seen = new Set();
        for (const row of list) {
          const nights = num(row.nights);
          if (nights === null || nights < 0) continue;
          seen.add(Math.trunc(nights));
        }
        return Array.from(seen).sort((first, second) => first - second).slice(0, spec.limit);
      })();

  const bySlot = new Map();
  for (const row of list) {
    const slot = num(row[spec.key]);
    if (slot === null || slot < 0) continue;
    const index = slots.indexOf(Math.trunc(slot));
    if (index < 0) continue;
    let value = num(row[metric]);
    if (value === null && metric !== 'min_price') value = num(row.min_price);
    if (value === null) continue;
    if (!bySlot.has(index)) bySlot.set(index, value);
  }
  if (slots.length === 0 || bySlot.size === 0) {
    return emptyState(opts.emptyMessage || spec.empty);
  }

  let maximum = 0;
  for (const value of bySlot.values()) {
    if (value > maximum) maximum = value;
  }
  const slotWidth = innerWidth / slots.length;
  const barWidth = Math.max(1, slotWidth * 0.68);
  const root = svgRoot(width, height, spec.label);
  root.appendChild(axisGroup(edges.left, edges.right, width, baseline));
  slots.forEach((slot, index) => {
    if (!bySlot.has(index)) return;
    const value = bySlot.get(index);
    const ratio = maximum > 0 ? Math.min(1, Math.max(0, value / maximum)) : 0;
    const barHeight = ratio > 0 ? Math.min(innerHeight, Math.max(2, ratio * innerHeight)) : 0;
    const x = edges.left + index * slotWidth + (slotWidth - barWidth) / 2;
    const y = baseline - barHeight;
    const title = groupDigits(value);
    root.appendChild(
      svgEl(
        'rect',
        {
          class: 'bar',
          'data-index': String(index),
          [spec.attribute]: String(slot),
          x: coord(x),
          y: coord(y),
          width: coord(barWidth),
          height: coord(barHeight),
          rx: '2',
          tabindex: '0',
        },
        svgEl('title', null, title),
      ),
    );
    if (opts.showValues === true) {
      root.appendChild(
        svgEl(
          'text',
          {
            x: coord(x + barWidth / 2),
            y: coord(Math.max(edges.top, y - 3)),
            'text-anchor': 'middle',
          },
          title,
        ),
      );
    }
  });
  return root;
}

/**
 * Average (or minimum) fare by day of week, from `/api/v1/calendar`'s `by_weekday`.
 *
 * `rows` must be ONE currency's rows (`TWD` and `JPY` are never summed). Every row's
 * `weekday_index` selects its bar. The API emits Python's `date.weekday()`, so 0 is MONDAY
 * and 6 is Sunday — it says so next to the value (`_WEEKDAY_NAMES[index]`), so the ordered
 * axis is Mon..Sun and not the Sunday-first order half the world assumes. Do not re-label
 * it here: the label travels with the row. Missing weekdays
 * simply have no bar. Axis labels are the caller's job — this returns geometry plus a
 * `<title>` per bar, and `data-weekday` carries the index.
 *
 *   options: width (320), height (120), metric (avg_min_price|min_price),
 *            showValues (false), padding, emptyMessage
 */
export function weekdayBars(rows, options) {
  return barChart(rows, options, {
    weekdays: true,
    key: 'weekday_index',
    attribute: 'data-weekday',
    label: '依星期別的平均票價',
    empty: '尚無星期別票價資料',
    limit: 7,
  });
}

/**
 * Average (or minimum) fare by stay length, from `/api/v1/calendar`'s `by_nights`.
 *
 * Bars are ordered by `nights` ascending; `data-nights` carries the value. At most 40
 * distinct lengths are drawn (a 366-day matrix can otherwise produce hundreds of bars);
 * the shortest lengths win, because that is where a one-week trip actually looks.
 *
 *   options: width (320), height (120), metric (avg_min_price|min_price),
 *            showValues (false), padding, emptyMessage
 */
export function stayBars(rows, options) {
  return barChart(rows, options, {
    weekdays: false,
    key: 'nights',
    attribute: 'data-nights',
    label: '依住宿晚數的平均票價',
    empty: '尚無住宿晚數票價資料',
    limit: 40,
  });
}

/**
 * Cross-slot total fare comparison bar chart for the Plans workspace.
 *
 * `slots` must contain single-currency priced slots. Each bar renders `latest_price`,
 * overlays a horizontal marker tick for `best_price` (historical low), and optionally
 * draws a dashed `target` goal line. Clicking or pressing Enter/Space on a bar calls
 * `options.onSelect(slot.slot_key)`.
 */
export function planSlotBars(slots, options) {
  const opts = options !== null && typeof options === 'object' ? options : {};
  const width = dimension(opts.width, 640, MIN_WIDTH, MAX_WIDTH);
  const height = dimension(opts.height, 180, MIN_HEIGHT, MAX_HEIGHT);
  const edges = normalisePadding(
    opts.padding === undefined ? { top: 22, right: 12, bottom: 18, left: 12 } : opts.padding,
    width,
    height,
  );
  const innerWidth = Math.max(1, width - edges.left - edges.right);
  const innerHeight = Math.max(1, height - edges.top - edges.bottom);
  const baseline = height - edges.bottom;

  const list = (Array.isArray(slots) ? slots : [])
    .filter((entry) => entry !== null && typeof entry === 'object' && num(entry.latest_price) !== null)
    .slice(0, 40);
  if (list.length === 0) {
    return emptyState(opts.emptyMessage || '尚無可比較的時段票價');
  }

  const target = num(opts.target);
  const activeSlot = typeof opts.activeSlot === 'string' ? opts.activeSlot : '';
  const onSelect = typeof opts.onSelect === 'function' ? opts.onSelect : null;

  let maximum = target !== null && target > 0 ? target : 0;
  for (const entry of list) {
    const latest = num(entry.latest_price);
    const best = num(entry.best_price);
    if (latest !== null && latest > maximum) maximum = latest;
    if (best !== null && best > maximum) maximum = best;
  }

  const slotWidth = innerWidth / list.length;
  const barWidth = Math.max(4, Math.min(54, slotWidth * 0.62));
  const root = svgRoot(width, height, '各時段最低總價比較圖');

  for (let step = 1; step < 4; step += 1) {
    const gy = edges.top + (innerHeight * step) / 4;
    root.appendChild(
      svgEl('line', {
        class: 'grid-line',
        x1: coord(edges.left),
        y1: coord(gy),
        x2: coord(width - edges.right),
        y2: coord(gy),
      }),
    );
  }
  root.appendChild(axisGroup(edges.left, edges.right, width, baseline));

  const yFor = (val) => {
    const ratio = maximum > 0 ? Math.min(1, Math.max(0, val / maximum)) : 0;
    return baseline - (ratio > 0 ? Math.min(innerHeight, Math.max(2, ratio * innerHeight)) : 0);
  };

  list.forEach((entry, index) => {
    const latest = num(entry.latest_price);
    if (latest === null) return;
    const best = num(entry.best_price);
    const slotKey = typeof entry.slot_key === 'string' ? entry.slot_key : String(index);
    const dep = typeof entry.departure_date === 'string' ? entry.departure_date : '';
    const ret = typeof entry.return_date === 'string' ? entry.return_date : '';
    const isActive = activeSlot !== '' && activeSlot === slotKey;
    const isGood = entry.meets_target === true || entry.at_low === true;
    const yTop = yFor(latest);
    const barHeight = Math.max(0, baseline - yTop);
    const x = edges.left + index * slotWidth + (slotWidth - barWidth) / 2;

    const titleParts = [];
    if (dep !== '' || ret !== '') titleParts.push(dep + ' -> ' + ret);
    titleParts.push(groupDigits(latest));
    if (best !== null) titleParts.push('(' + groupDigits(best) + ')');

    const attrs = {
      class: isActive ? 'bar bar--active' : 'bar',
      'data-index': String(index),
      'data-slot': slotKey,
      x: coord(x),
      y: coord(yTop),
      width: coord(barWidth),
      height: coord(barHeight),
      rx: '3',
      tabindex: '0',
      style: {
        fill: isGood ? 'var(--emerald)' : 'var(--accent)',
        stroke: isActive ? 'var(--fg)' : null,
        strokeWidth: isActive ? '1.5' : null,
        cursor: onSelect ? 'pointer' : null,
      },
    };
    if (onSelect) {
      attrs.on = {
        click: () => onSelect(slotKey),
        keydown: (event) => {
          if (event && (event.key === 'Enter' || event.key === ' ')) {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            onSelect(slotKey);
          }
        },
      };
    }
    root.appendChild(svgEl('rect', attrs, svgEl('title', null, titleParts.join(' '))));

    if (best !== null && best > 0 && best < latest) {
      const yBest = yFor(best);
      root.appendChild(
        svgEl('line', {
          x1: coord(x),
          y1: coord(yBest),
          x2: coord(x + barWidth),
          y2: coord(yBest),
          style: { stroke: 'var(--amber)', strokeWidth: '2' },
        }),
      );
    }

    root.appendChild(
      svgEl(
        'text',
        {
          x: coord(x + barWidth / 2),
          y: coord(Math.max(edges.top - 4, yTop - 4)),
          'text-anchor': 'middle',
        },
        groupDigits(latest),
      ),
    );
  });

  if (target !== null && target > 0 && maximum > 0) {
    const yTarget = yFor(target);
    root.appendChild(
      svgEl('line', {
        class: 'line line--target',
        x1: coord(edges.left),
        y1: coord(yTarget),
        x2: coord(width - edges.right),
        y2: coord(yTarget),
      }),
    );
    root.appendChild(
      svgEl(
        'text',
        {
          class: 'label-strong',
          x: coord(width - edges.right),
          y: coord(Math.max(10, yTarget - 4)),
          'text-anchor': 'end',
          style: { fill: 'var(--emerald)' },
        },
        groupDigits(target),
      ),
    );
  }

  return root;
}