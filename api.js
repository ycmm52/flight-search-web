/**
 * api.js — thin, cancellable client for the frozen `/api/v1/*` contract.
 *
 * Return shape (one rule, everywhere): every endpoint method resolves to `{ data, meta }`.
 * `data` is the endpoint payload; `meta` is the envelope's metadata object
 * (`generated_at`, `read_only`, `database_missing`), defaulting to `{}` when absent.
 * Destructure what you need: `const { data, meta } = await api.flights({ leg: 'out' })`.
 *
 * Requests are always same-origin relative paths under `/api/v1/`. `baseUrl` is a relative
 * prefix only; anything with a scheme or a protocol-relative start is rejected so this module
 * can never be pointed at a remote host.
 *
 * Failures all arrive as an `ApiError` carrying `status`, `code` and `message`, except that an
 * abort keeps the conventional name: an aborted request rejects with an `ApiError` whose
 * `name` is 'AbortError' and whose `aborted` flag is true, so both `error.aborted` and
 * `error.name === 'AbortError'` work as caller guards. Use `isAbort(error)` if you want one
 * predicate for both shapes.
 *
 * Error codes emitted here:
 *   invalid_request    a path or param that is not a relative API path
 *   network_error      fetch itself failed (server down, connection refused)
 *   aborted            the request was cancelled (per-call signal or cancelAll)
 *   invalid_json       a success response whose body was not JSON
 *   invalid_response   a failed response whose body could not be read
 *   schema_outdated    HTTP 503 from the backend's pre-v5 guard (also flags schemaOutdated)
 *   plus whatever the backend envelope sends: invalid_param, unknown_leg, unknown_trip,
 *   not_found, forbidden_host, method_not_allowed, server_error.
 */

const DEFAULT_BASE_URL = '/api/v1';
const ABSOLUTE_URL = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const HTTP_CODE_BY_STATUS = Object.freeze({
  400: 'invalid_param',
  403: 'forbidden_host',
  404: 'not_found',
  405: 'method_not_allowed',
  422: 'invalid_param',
  500: 'server_error',
  503: 'service_unavailable',
});

/**
 * Single error type for every failure mode.
 */
export class ApiError extends Error {
  /**
   * @param {string} message
   * @param {{status?: number, code?: string, aborted?: boolean, cause?: *}} [options]
   */
  constructor(message, options = {}) {
    super(String(message || '請求失敗。'));
    this.name = 'ApiError';
    this.status = Number.isInteger(options.status) ? options.status : 0;
    this.code = typeof options.code === 'string' && options.code !== '' ? options.code : 'error';
    this.aborted = options.aborted === true;
    this.schemaOutdated = this.code === 'schema_outdated';
    if (options.cause !== undefined) this.cause = options.cause;
  }

  toString() {
    return 'ApiError(' + this.status + ' ' + this.code + '): ' + this.message;
  }
}

/**
 * True for both an aborted DOMException and the wrapped ApiError form emitted here.
 * @param {*} error
 * @returns {boolean}
 */
export function isAbort(error) {
  if (!error || typeof error !== 'object') return false;
  if (error.aborted === true) return true;
  if (error.name === 'AbortError') return true;
  if (error.code === 'aborted') return true;
  return error.code === 20; // DOMException ABORT_ERR
}

function abortError(cause) {
  const error = new ApiError('請求已取消。', { code: 'aborted', aborted: true, cause });
  error.name = 'AbortError';
  return error;
}

function toApiError(error) {
  if (error instanceof ApiError) return error;
  if (isAbort(error)) return abortError(error);
  const message =
    error && typeof error.message === 'string' && error.message !== ''
      ? error.message
      : '無法連線到本機伺服器，`flightsearch web` 是否仍在執行？';
  return new ApiError(message, { code: 'network_error', cause: error });
}

/**
 * Serialise query params for the API.
 *
 * - null, undefined and '' are omitted (so an unset filter never becomes `&leg=`)
 * - booleans become 1 / 0
 * - arrays repeat the key (`?airline=CI&airline=BR`)
 * - everything else is stringified
 *
 * @param {Object<string, *>|null|undefined} params
 * @returns {string} '' or '?a=1&b=2'
 */
export function buildQueryString(params) {
  if (!params || typeof params !== 'object') return '';
  const search = new URLSearchParams();
  for (const key of Object.keys(params)) {
    const value = params[key];
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === null || item === undefined || item === '') continue;
        search.append(key, String(item));
      }
      continue;
    }
    if (typeof value === 'boolean') {
      search.append(key, value ? '1' : '0');
      continue;
    }
    search.append(key, String(value));
  }
  const query = search.toString();
  return query === '' ? '' : '?' + query;
}

function normaliseBaseUrl(baseUrl) {
  if (baseUrl === undefined || baseUrl === null || baseUrl === '') return DEFAULT_BASE_URL;
  const value = String(baseUrl).trim();
  if (value === '') return DEFAULT_BASE_URL;
  if (ABSOLUTE_URL.test(value) || value.startsWith('//')) {
    throw new ApiError('api: baseUrl must be a same-origin relative path', {
      code: 'invalid_request',
    });
  }
  let base = value.startsWith('/') ? value : '/' + value;
  while (base.length > 1 && base.endsWith('/')) base = base.slice(0, -1);
  return base;
}

function normalisePath(path) {
  if (typeof path !== 'string') {
    throw new ApiError('api: endpoint path must be a string', { code: 'invalid_request' });
  }
  let value = path.trim();
  if (value === '') {
    throw new ApiError('api: endpoint path must not be empty', { code: 'invalid_request' });
  }
  if (ABSOLUTE_URL.test(value) || value.startsWith('//')) {
    throw new ApiError('api: endpoint path must be relative', { code: 'invalid_request' });
  }
  if (!value.startsWith('/')) value = '/' + value;
  return value;
}

async function readBody(response) {
  try {
    return await response.text();
  } catch (error) {
    if (isAbort(error)) throw abortError(error);
    throw new ApiError('無法讀取伺服器回應。', {
      status: response.status,
      code: 'invalid_response',
      cause: error,
    });
  }
}

function unwrap(response, text) {
  let payload = null;
  if (text !== '') {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const envelope = payload && typeof payload === 'object' ? payload.error : null;
    const code =
      envelope && typeof envelope.code === 'string' && envelope.code !== ''
        ? envelope.code
        : HTTP_CODE_BY_STATUS[response.status] || 'http_error';
    const message =
      envelope && typeof envelope.message === 'string' && envelope.message !== ''
        ? envelope.message
        : 'HTTP ' + response.status + ' ' + (response.statusText || '請求失敗');
    const error = new ApiError(message, { status: response.status, code });
    error.schemaOutdated = code === 'schema_outdated';
    throw error;
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ApiError('伺服器未回傳 JSON 物件。', {
      status: response.status,
      code: 'invalid_json',
    });
  }

  if (payload.ok !== true) {
    const envelope = payload.error && typeof payload.error === 'object' ? payload.error : {};
    throw new ApiError(
      typeof envelope.message === 'string' && envelope.message !== ''
        ? envelope.message
        : '伺服器拒絕了這個請求。',
      {
        status: response.status,
        code: typeof envelope.code === 'string' ? envelope.code : 'unexpected_envelope',
      },
    );
  }

  return {
    data: payload.data === undefined ? null : payload.data,
    meta: payload.meta && typeof payload.meta === 'object' ? payload.meta : {},
  };
}

/**
 * Create an API client bound to a relative base path.
 *
 * @param {{baseUrl?: string}} [options]
 * @returns {{
 *   baseUrl: string,
 *   get: Function,
 *   post: Function,
 *   meta: Function,
 *   overview: Function,
 *   plans: Function,
 *   flights: Function,
 *   report: Function,
 *   historyFlight: Function,
 *   historyUnit: Function,
 *   movers: Function,
 *   calendar: Function,
 *   status: Function,
 *   watchlist: Function,
 *   watchlistAdd: Function,
 *   watchlistRemove: Function,
 *   cancelAll: Function,
 *   inflightCount: Function,
 * }}
 */
export function createApi({ baseUrl = '' } = {}) {
  const base = normaliseBaseUrl(baseUrl);
  const inflight = new Set();

  async function get(path, params, options) {
    const settings = options && typeof options === 'object' ? options : {};
    const controller = new AbortController();
    inflight.add(controller);

    let detach = null;
    if (settings.signal) {
      if (settings.signal.aborted) {
        controller.abort();
      } else {
        const forward = () => controller.abort();
        settings.signal.addEventListener('abort', forward, { once: true });
        detach = () => settings.signal.removeEventListener('abort', forward);
      }
    }

    try {
      const url = base + normalisePath(path) + buildQueryString(params);
      const response = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
      const text = await readBody(response);
      return unwrap(response, text);
    } catch (error) {
      throw toApiError(error);
    } finally {
      inflight.delete(controller);
      if (detach) detach();
    }
  }

  /**
   * Send a JSON POST body. Mirrors `get`'s abort forwarding, error wrapping and
   * `{ data, meta }` envelope unwrapping so callers handle failures the same way.
   */
  async function post(path, body, options) {
    const settings = options && typeof options === 'object' ? options : {};
    const controller = new AbortController();
    inflight.add(controller);

    let detach = null;
    if (settings.signal) {
      if (settings.signal.aborted) {
        controller.abort();
      } else {
        const forward = () => controller.abort();
        settings.signal.addEventListener('abort', forward, { once: true });
        detach = () => settings.signal.removeEventListener('abort', forward);
      }
    }

    try {
      const url = base + normalisePath(path);
      const response = await fetch(url, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(body === undefined ? {} : body),
        signal: controller.signal,
      });
      const text = await readBody(response);
      return unwrap(response, text);
    } catch (error) {
      throw toApiError(error);
    } finally {
      inflight.delete(controller);
      if (detach) detach();
    }
  }

  return Object.freeze({
    baseUrl: base,
    get,
    post,
    meta: (options) => get('/meta', null, options),
    overview: (options) => get('/overview', null, options),
    plans: (params, options) => get('/plans', params, options),
    flights: (params, options) => get('/flights', params, options),
    report: (params, options) => get('/report', params, options),
    historyFlight: (params, options) => get('/history/flight', params, options),
    historyUnit: (params, options) => get('/history/unit', params, options),
    movers: (params, options) => get('/movers', params, options),
    calendar: (params, options) => get('/calendar', params, options),
    status: (options) => get('/status', null, options),
    watchlist: (options) => get('/watchlist', null, options),
    watchlistAdd: (payload, options) => post('/watchlist', payload, options),
    watchlistRemove: (id, options) => post('/watchlist/remove', { id }, options),
    /** Abort every request this client has in flight (workspace switches call this). */
    cancelAll() {
      for (const controller of Array.from(inflight)) {
        try {
          controller.abort();
        } catch {
          // An already-aborted controller is not an error worth surfacing.
        }
      }
      inflight.clear();
    },
    inflightCount() {
      return inflight.size;
    },
  });
}