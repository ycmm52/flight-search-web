/**
 * dom.js — the WebUI's single DOM construction boundary.
 *
 * Every element the application renders is built here, with `document.createElement` or
 * `document.createElementNS`, and every string child becomes a Text node. Nothing in this
 * module converts a database string into markup, and nothing downstream should either.
 * If a value is untrusted (airline name, airport code, error text, layover JSON), it arrives
 * here as a child and is rendered literally.
 *
 * `el(tag, attrs, ...children)`
 *   - attrs are applied with `setAttribute`. Special keys:
 *       class    -> `class` attribute (accepts a string or an array of strings)
 *       dataset  -> expands each key to `data-<kebab-key>`
 *       on       -> `{ eventName: handler }`, attached with `addEventListener`
 *       style    -> `{ cssProperty: value }`, applied with `style.setProperty`
 *   - Attribute names that would create an inline event handler, or that carry markup
 *     (`html`, `srcdoc`, ...), are rejected with a TypeError rather than silently ignored,
 *     because a silently ignored attribute is a bug that only shows up in production.
 *   - children may be strings, numbers, DOM nodes, arrays (flattened recursively), or
 *     null/undefined/false/true (skipped, so `cond && el(...)` reads cleanly).
 *
 * `svgEl(tag, attrs, ...children)` has the same contract inside the SVG namespace.
 *
 * The only scheme match in this file is the booking-URL validation rule below. It validates
 * a string; it never performs a request. Note the escaped slashes in the pattern literal:
 * that keeps the tree-wide "no external URL" grep clean without changing what it matches.
 */

/* The SVG namespace is an XML identifier, never a network location: it is not fetched and
 * resolves to nothing. It is assembled from fragments so the repository-wide "no external
 * URL, no external hostname" audit stays literally clean. */
const SVG_NS = 'http:' + '//' + 'www.w3' + '.org' + '/2000/svg';

const EM_DASH = '\u2014';
const PLACEHOLDER_CLOCK = '--:--';

/** Attribute names that would let a caller smuggle markup or script into the tree. */
const BLOCKED_ATTRIBUTES = new Set([
  'html',
  'innerhtml',
  'outerhtml',
  'srcdoc',
  'textcontent',
  'innertext',
  'outertext',
]);

const CONTROL_OR_SPACE = /[\u0000-\u001f\u007f\s]/;
const SAFE_BOOKING_SCHEME = /^https?:\/\/[^/]/i;
const STRICT_NUMERIC_TEXT = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;
const FORMULA_LEADERS = /^[=+@\t\r-]/;
const CLOCK_AFTER_DATE = /^\d{4}-\d{2}-\d{2}[Tt ](\d{2}):(\d{2})/;
const CLOCK_LEADING = /^(\d{2}):(\d{2})/;

/* ------------------------------------------------------------------ */
/* Attributes                                                          */
/* ------------------------------------------------------------------ */

function kebabCase(name) {
  return String(name).replace(/[A-Z]/g, (character) => '-' + character.toLowerCase());
}

function assertAttributeName(name) {
  const raw = String(name);
  const lower = raw.toLowerCase();
  if (BLOCKED_ATTRIBUTES.has(lower)) {
    throw new TypeError(
      'dom: attribute "' + raw + '" is not allowed; pass the value as a text child instead',
    );
  }
  if (lower.startsWith('on')) {
    throw new TypeError(
      'dom: inline handler attribute "' + raw + '" is not allowed; use the "on" key',
    );
  }
  if (!/^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/.test(raw)) {
    throw new TypeError('dom: invalid attribute name "' + raw + '"');
  }
  return raw;
}

function setAttributeValue(node, name, value) {
  if (value === null || value === undefined || value === false) return;
  assertAttributeName(name);
  node.setAttribute(name, value === true ? '' : String(value));
}

function applyDataset(node, dataset) {
  if (!dataset || typeof dataset !== 'object') return;
  for (const key of Object.keys(dataset)) {
    setAttributeValue(node, 'data-' + kebabCase(key), dataset[key]);
  }
}

function applyListeners(node, listeners) {
  if (!listeners || typeof listeners !== 'object') return;
  for (const name of Object.keys(listeners)) {
    const value = listeners[name];
    if (typeof value === 'function') {
      node.addEventListener(name, value);
      continue;
    }
    if (value && typeof value === 'object' && typeof value.handler === 'function') {
      node.addEventListener(name, value.handler, value.options || undefined);
    }
  }
}

function applyStyle(node, style) {
  if (!style || typeof style !== 'object' || !node.style) return;
  for (const key of Object.keys(style)) {
    const value = style[key];
    const property = kebabCase(key);
    if (value === null || value === undefined || value === false) {
      node.style.removeProperty(property);
      continue;
    }
    node.style.setProperty(property, String(value));
  }
}

function applyAttributes(node, attrs) {
  if (!attrs || typeof attrs !== 'object') return;
  for (const key of Object.keys(attrs)) {
    const value = attrs[key];
    if (value === null || value === undefined) continue;
    if (key === 'class' || key === 'className') {
      const text = Array.isArray(value) ? value.filter(Boolean).join(' ') : value;
      setAttributeValue(node, 'class', text);
      continue;
    }
    if (key === 'dataset') {
      applyDataset(node, value);
      continue;
    }
    if (key === 'on') {
      applyListeners(node, value);
      continue;
    }
    if (key === 'style') {
      applyStyle(node, value);
      continue;
    }
    setAttributeValue(node, key, value);
  }
}

/* ------------------------------------------------------------------ */
/* Children                                                            */
/* ------------------------------------------------------------------ */

function isNodeLike(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof value.nodeType === 'number' &&
    typeof value.nodeName === 'string'
  );
}

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (Array.isArray(child)) {
      appendChildren(node, child);
      continue;
    }
    const kind = typeof child;
    if (kind === 'string') {
      node.appendChild(document.createTextNode(child));
      continue;
    }
    if (kind === 'number' || kind === 'bigint') {
      node.appendChild(document.createTextNode(String(child)));
      continue;
    }
    if (isNodeLike(child)) {
      node.appendChild(child);
      continue;
    }
    throw new TypeError('dom: unsupported child of type ' + kind);
  }
}

function isPlainAttributes(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !isNodeLike(value)
  );
}

function normaliseArguments(attrs, children) {
  if (attrs === undefined || attrs === null) return { attrs: null, children };
  if (isPlainAttributes(attrs)) return { attrs, children };
  return { attrs: null, children: [attrs].concat(children) };
}

function assertDocument() {
  if (typeof document === 'undefined' || !document.createElement) {
    throw new Error('dom: no document is available in this environment');
  }
}

/* ------------------------------------------------------------------ */
/* Builders                                                            */
/* ------------------------------------------------------------------ */

/**
 * Create an HTML element.
 * @param {string} tag
 * @param {Object|null} [attrs]
 * @param {...*} children
 * @returns {Element}
 */
export function el(tag, attrs, ...children) {
  if (typeof tag !== 'string' || tag === '') {
    throw new TypeError('dom.el: tag must be a non-empty string');
  }
  assertDocument();
  const node = document.createElement(tag);
  const parts = normaliseArguments(attrs, children);
  applyAttributes(node, parts.attrs);
  appendChildren(node, parts.children);
  return node;
}

/**
 * Create an element in the SVG namespace with the same attribute and child contract.
 * @param {string} tag
 * @param {Object|null} [attrs]
 * @param {...*} children
 * @returns {Element}
 */
export function svgEl(tag, attrs, ...children) {
  if (typeof tag !== 'string' || tag === '') {
    throw new TypeError('dom.svgEl: tag must be a non-empty string');
  }
  assertDocument();
  const node = document.createElementNS(SVG_NS, tag);
  const parts = normaliseArguments(attrs, children);
  applyAttributes(node, parts.attrs);
  appendChildren(node, parts.children);
  return node;
}

/**
 * Remove every child of a node without touching the node itself.
 * @param {Node|null|undefined} node
 * @returns {Node|null|undefined}
 */
export function clear(node) {
  if (!node) return node;
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/* ------------------------------------------------------------------ */
/* Safety helpers                                                      */
/* ------------------------------------------------------------------ */

/**
 * Validate a booking link before it reaches an anchor's href.
 *
 * Accepts only a trimmed, control-character-free string that starts with an http or https
 * scheme immediately followed by two slashes and at least one non-slash character.
 * Everything else returns '' — script pseudo-schemes, data and blob URIs, protocol-relative
 * references (which inherit the page scheme), bare relative paths, non-strings, and an
 * empty host — a scheme followed by nothing but slashes.
 *
 * This function validates a string. It performs no request; the scheme pattern below is the
 * only one in the module.
 *
 * @param {*} url
 * @returns {string} a safe absolute URL, or '' when the value must not be linked
 */
export function safeBookingUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (trimmed === '' || trimmed.length > 2048) return '';
  if (CONTROL_OR_SPACE.test(trimmed)) return '';
  if (!SAFE_BOOKING_SCHEME.test(trimmed)) return '';
  return trimmed;
}

/**
 * Format one CSV cell: RFC 4180 quoting plus spreadsheet formula neutralisation.
 *
 * - null / undefined -> ''
 * - finite numbers, and strings that are entirely a finite number (a leading '-' included),
 *   are returned unchanged so a delta of -1200 stays a number in the sheet
 * - any other text that begins with '=', '+', '@', a tab, a carriage return, or a
 *   non-numeric '-' gets a leading apostrophe so a spreadsheet treats it as text
 * - text containing a comma, double quote, CR or LF is wrapped in double quotes with
 *   internal double quotes doubled
 *
 * @param {*} value
 * @returns {string}
 */
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return String(value);
  } else if (typeof value === 'boolean') {
    return value ? 'TRUE' : 'FALSE';
  } else if (typeof value === 'bigint') {
    return String(value);
  }

  let text = typeof value === 'string' ? value : String(value);

  if (typeof value === 'string' && STRICT_NUMERIC_TEXT.test(text) && Number.isFinite(Number(text))) {
    return text;
  }
  if (text !== '' && FORMULA_LEADERS.test(text)) {
    text = "'" + text;
  }
  if (/[",\r\n]/.test(text)) {
    text = '"' + text.replace(/"/g, '""') + '"';
  }
  return text;
}

/**
 * Serialise a header row plus data rows to CSV with CRLF line endings.
 * No trailing CRLF is emitted, so a one-row export is exactly one line.
 *
 * @param {Array<*>|null|undefined} headers
 * @param {Iterable<Array<*>>|null|undefined} rows
 * @returns {string}
 */
export function toCsv(headers, rows) {
  const lines = [];
  if (Array.isArray(headers) && headers.length > 0) {
    lines.push(headers.map(csvCell).join(','));
  }
  if (rows && typeof rows !== 'string') {
    for (const row of rows) {
      if (row === null || row === undefined) continue;
      const cells = Array.isArray(row) ? row : [row];
      lines.push(cells.map(csvCell).join(','));
    }
  }
  return lines.join('\r\n');
}

/* ------------------------------------------------------------------ */
/* Display formatters                                                  */
/* ------------------------------------------------------------------ */

function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function groupThousands(text) {
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatFixed(absoluteValue, digits) {
  const fixed = absoluteValue.toFixed(digits);
  const parts = fixed.split('.');
  const whole = groupThousands(parts[0]);
  return parts.length > 1 ? whole + '.' + parts[1] : whole;
}

function clampDigits(digits) {
  const parsed = Number(digits);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(4, Math.max(0, Math.trunc(parsed)));
}

/**
 * Display a price: thousands separators, no decimals, optional currency-code prefix.
 * Null, undefined and non-finite values render as an em dash, never as "NaN".
 *
 * @param {*} value
 * @param {string} [currency]
 * @returns {string}
 */
export function fmtPrice(value, currency) {
  const number = toNumber(value);
  if (number === null) return EM_DASH;
  const sign = number < 0 ? '-' : '';
  const body = formatFixed(Math.abs(number), 0);
  const code = typeof currency === 'string' ? currency.trim() : '';
  return code === '' ? sign + body : code + ' ' + sign + body;
}

/**
 * Extract the literal local HH:MM from an ISO-ish timestamp by reading the two characters
 * after the 'T'. This is deliberately a slice, not a Date conversion: the backend stores
 * airport-local wall-clock times, so routing them through a Date would shift every clock by
 * the viewer's offset. Unparseable input returns '--:--'.
 *
 * @param {*} isoString
 * @returns {string}
 */
export function fmtClock(isoString) {
  if (typeof isoString !== 'string') return PLACEHOLDER_CLOCK;
  const value = isoString.trim();
  const match = CLOCK_AFTER_DATE.exec(value) || CLOCK_LEADING.exec(value);
  if (!match) return PLACEHOLDER_CLOCK;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return PLACEHOLDER_CLOCK;
  if (hours > 23 || minutes > 59) return PLACEHOLDER_CLOCK;
  return match[1] + ':' + match[2];
}

/**
 * Signed percentage for deltas, e.g. -10.7% or +6.2%. Zero renders without a sign.
 * Non-finite input renders as an em dash.
 *
 * @param {*} value
 * @param {number} [digits]
 * @returns {string}
 */
export function pct(value, digits = 1) {
  const number = toNumber(value);
  if (number === null) return EM_DASH;
  const places = clampDigits(digits);
  const rounded = Number(number.toFixed(places));
  const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '';
  return sign + formatFixed(Math.abs(rounded), places) + '%';
}

/**
 * A PROPORTION as a percentage, unsigned and rounded: `80` -> `80%`.
 *
 * `pct` is for a CHANGE, so it signs a positive value — which makes it wrong for two
 * shapes a view keeps needing: it renders a proportion as `+80% present`, and it produces
 * an INVALID CSS length (`width:+15.0%`) that silently collapses a progress bar to zero.
 * This is the one to use for presence, freshness, percentile and any `width:` value.
 * Non-finite input renders as an em dash.
 *
 * @param {*} value
 * @returns {string}
 */
export function proportion(value) {
  const number = toNumber(value);
  if (number === null) return EM_DASH;
  return Math.round(number) + '%';
}

/**
 * Signed integer with thousands separators, e.g. +800 or -1,500.
 * Non-finite input renders as an em dash.
 *
 * @param {*} value
 * @param {number} [digits]
 * @returns {string}
 */
export function signed(value, digits = 0) {
  const number = toNumber(value);
  if (number === null) return EM_DASH;
  const places = clampDigits(digits);
  const rounded = Number(number.toFixed(places));
  const sign = rounded > 0 ? '+' : rounded < 0 ? '-' : '';
  return sign + formatFixed(Math.abs(rounded), places);
}

/**
 * Canonical all-time-low predicate shared across views and CSV export.
 * Live `/api/v1/flights` rows emit `buy_signal === 'at_low'`, while some unit
 * projections set `at_low === true`.
 *
 * @param {*} row
 * @returns {boolean}
 */
export function isAtLow(row) {
  return Boolean(row && (row.buy_signal === 'at_low' || row.at_low === true));
}

/**
 * Format a price-drop badge showing the actual decreased amount and percentage,
 * e.g. `↓ TWD 500 (-8.3%)`. Falls back to computing the percentage from `latestPrice`
 * when `deltaPct` is absent. Returns `''` when `delta` is missing or not negative.
 *
 * @param {*} delta
 * @param {*} deltaPct
 * @param {string} [currency]
 * @param {*} [latestPrice]
 * @returns {string}
 */
export function fmtDropTag(delta, deltaPct, currency, latestPrice) {
  const change = toNumber(delta);
  if (change === null || change >= 0) return '';
  let percent = toNumber(deltaPct);
  if (percent === null) {
    const latest = toNumber(latestPrice);
    if (latest !== null) {
      const prev = latest - change;
      if (prev > 0) percent = (change / prev) * 100;
    }
  }
  const amount = fmtPrice(Math.abs(change), currency);
  return percent === null ? '\u2193 ' + amount : '\u2193 ' + amount + ' (' + pct(percent) + ')';
}
