/**
 * views/system.js — the System & Quota console.
 *
 * The read-only dashboard: the "0 API calls triggered by this browser" banner, today's
 * page-fetch budget, per-leg coverage and freshness, the watch-window countdown, the run
 * log, the database facts, and the eight `status --doctor` checks.
 *
 * Two honesty rules are load-bearing here:
 *
 *   * `doctor.ok` comes from the payload and means "nothing FAILED", not "nothing warned".
 *     The web server deliberately skips the writer-lock probe (a read-only request must
 *     never take the lock), and `run_doctor` reports that skip as a warning, so a healthy
 *     database arrives with `ok: true, summary: "warn"`. This view must show exactly that:
 *     a green aggregate, an amber `warn` badge on the skipped check, and the word
 *     "skipped" — never an error banner and never a silently green check.
 *   * Every count and path is printed from the payload; nothing here is inferred from the
 *     browser's own clock or from a previous render.
 *
 * Pure render: `status` and `meta` in, one element tree out. `last_error` and every other
 * stored string reaches the tree as a Text node through `el()`.
 */

import { el, proportion } from '../dom.js';
import { doctorCheckName, doctorSummary, legName, tableName, tripTypeName } from '../i18n.js';

const EM_DASH = '\u2014';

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

/**
 * An unsigned percentage for a proportion. `pct()` signs its output because it formats a
 * delta; a coverage ratio is not a delta, and "+15%" is not a valid CSS width.
 */
/**
 * An ISO stamp as `YYYY-MM-DD HH:MM` plus its own offset.
 *
 * `run_log` stamps are normalised to UTC by the store and `watch.next_transition_at` is
 * local with an explicit offset, so neither may go through `fmtClock`: that helper slices
 * an AIRPORT-LOCAL wall clock out of a departure time and would print a UTC run stamp as
 * if it were local. The offset stays visible here for the same reason.
 */
export function stampText(value) {
  if (typeof value !== 'string' || value === '') return EM_DASH;
  const text = value.trim();
  const body = text.length >= 16 ? text.slice(0, 10) + ' ' + text.slice(11, 16) : text;
  const offset = /([+-]\d{2}:\d{2})$/.exec(text);
  if (offset === null) return body;
  return body + ' ' + (offset[1] === '+00:00' ? 'UTC' : offset[1]);
}

/** A doctor status enum as a Chinese label; an unknown value is shown as it arrived. */
function statusText(status) {
  if (status === 'ok') return '正常';
  if (status === 'warn') return '警告';
  if (status === 'error') return '錯誤';
  if (status === undefined || status === null || status === '') return '未知';
  return String(status);
}

/** A status badge with the design system's semantic colour for ok / warn / error. */
export function statusBadge(status) {
  if (status === 'ok') return badge(statusText(status), 'low');
  if (status === 'warn') return badge(statusText(status), 'sched');
  if (status === 'error') return badge(statusText(status), 'gone');
  return badge(statusText(status), 'neutral');
}

/**
 * True for a doctor check that was *deliberately* skipped rather than broken: the
 * server-side probe reports `skipped: ...` with `status: "warn"` because taking the
 * writer lock from a read-only HTTP request would be the defect, not the fix.
 */
export function isDeliberateSkip(check) {
  if (check === null || typeof check !== 'object') return false;
  if (check.status !== 'warn') return false;
  const summary = typeof check.summary === 'string' ? check.summary.toLowerCase() : '';
  return summary.startsWith('skipped');
}

function meter(label, used, cap, remaining) {
  const ratio = cap !== null && cap > 0 && used !== null ? Math.min(1, Math.max(0, used / cap)) : 0;
  const modifier = ratio >= 1 ? ' progress__fill--danger' : ratio >= 0.8 ? ' progress__fill--warn' : '';
  return el(
    'div',
    { class: 'meter' },
    el(
      'div',
      { class: 'meter__label' },
      el('span', { class: 'strong' }, label),
      el(
        'span',
        { class: 'tabular' },
        (used === null ? EM_DASH : String(used)) +
          ' / ' +
          (cap === null ? EM_DASH : String(cap)) +
          (remaining === null ? '' : ' \u00b7 剩餘 ' + remaining),
      ),
    ),
    el(
      'div',
      { class: 'progress' },
      el('div', {
        class: 'progress__fill' + modifier,
        style: { width: proportion(Math.min(100, ratio * 100)) },
      }),
    ),
  );
}

function legRow(leg) {
  const stale = finite(leg.stale_units) || 0;
  const fresh = finite(leg.fresh_units) || 0;
  const active = finite(leg.active_units) || 0;
  const ratio = active > 0 ? fresh / active : null;
  return el(
    'tr',
    null,
    el('td', null, legName(String(leg.name || EM_DASH))),
    el('td', null, leg.trip ? tripTypeName(leg.trip) : EM_DASH),
    el('td', { class: 'num' }, String(active)),
    el('td', { class: 'num' }, ratio === null ? EM_DASH : proportion(ratio * 100)),
    el('td', { class: 'num' }, String(stale)),
    el('td', { class: 'num' }, String(finite(leg.backoff_units) || 0)),
    el('td', { class: 'num' }, String(finite(leg.observations) || 0)),
    el(
      'td',
      { class: 'nowrap' },
      (leg.min_departure_date || EM_DASH) + ' \u2192 ' + (leg.max_departure_date || EM_DASH),
    ),
    el('td', { class: 'nowrap' }, stampText(leg.last_captured_at)),
  );
}

function runRow(run) {
  return el(
    'tr',
    null,
    el('td', { class: 'nowrap' }, stampText(run.started_at)),
    el('td', { class: 'nowrap' }, stampText(run.finished_at)),
    el('td', { class: 'num' }, String(finite(run.attempted) || 0)),
    el('td', { class: 'num' }, String(finite(run.succeeded) || 0)),
    el('td', { class: 'num' }, String(finite(run.failed) || 0)),
    el('td', { class: 'num' }, String(finite(run.observations) || 0)),
    el('td', { class: 'truncate' }, typeof run.note === 'string' && run.note !== '' ? run.note : EM_DASH),
  );
}

function checkRow(check, actions) {
  const deliberate = isDeliberateSkip(check);
  const remediation = typeof check.remediation === 'string' ? check.remediation : '';
  return el(
    'tr',
    null,
    el('td', { class: 'mono small' }, doctorCheckName(check.name)),
    el('td', null, statusBadge(check.status)),
    el(
      'td',
      null,
      el('span', { class: 'small' }, doctorSummary(check.name, check.summary)),
      deliberate
        ? el(
            'span',
            { class: 'tiny muted' },
            '刻意略過：唯讀檢查不應取得寫入鎖。',
          )
        : null,
    ),
    el(
      'td',
      { class: 'tiny mono' },
      remediation !== ''
        ? el(
            'span',
            { class: 'row' },
            el('span', { class: 'truncate' }, remediation),
            typeof actions.copyRemediation === 'function'
              ? el(
                  'button',
                  {
                    class: 'btn btn--sm btn--ghost',
                    type: 'button',
                    on: { click: () => actions.copyRemediation(remediation) },
                  },
                  '複製',
                )
              : null,
          )
        : EM_DASH,
    ),
  );
}

/* ------------------------------------------------------------------ */
/* render                                                             */
/* ------------------------------------------------------------------ */

/**
 * @param {{
 *   status?: {budget?: Object, units?: Object, legs?: Array, watch?: Object,
 *             recent_runs?: Array, db_stats?: Object, doctor?: Object},
 *   meta?: {schema_version?: number, database_missing?: boolean, config_path?: string,
 *           db_path?: string} | null,
 * }} props
 * @returns {Element}
 */
export function render(props) {
  const input = props !== null && typeof props === 'object' ? props : {};
  const status = input.status !== null && typeof input.status === 'object' ? input.status : {};
  const meta = input.meta !== null && typeof input.meta === 'object' ? input.meta : null;
  const actions = input.on !== null && typeof input.on === 'object' ? input.on : {};

  const budget = status.budget !== null && typeof status.budget === 'object' ? status.budget : {};
  const units = status.units !== null && typeof status.units === 'object' ? status.units : {};
  const legs = Array.isArray(status.legs) ? status.legs : [];
  const watch = status.watch !== null && typeof status.watch === 'object' ? status.watch : {};
  const runs = Array.isArray(status.recent_runs) ? status.recent_runs : [];
  const dbStats = status.db_stats !== null && typeof status.db_stats === 'object' ? status.db_stats : {};
  const doctor = status.doctor !== null && typeof status.doctor === 'object' ? status.doctor : null;
  const checks = doctor !== null && Array.isArray(doctor.checks) ? doctor.checks : [];
  const ok = doctor !== null && doctor.ok === true;
  const failures = checks.filter((check) => check.status === 'error').length;
  const warnings = checks.filter((check) => check.status === 'warn').length;
  const skips = checks.filter((check) => isDeliberateSkip(check)).length;
  const sizes = dbStats.sizes !== null && typeof dbStats.sizes === 'object' ? dbStats.sizes : {};

  const aggregate =
    doctor === null
      ? el(
          'div',
          { class: 'banner banner--info' },
          el('span', { class: 'small' }, '健檢報告尚未載入。'),
        )
      : el(
          'div',
          { class: ok ? 'banner banner--ok' : 'banner banner--error' },
          el(
            'span',
            { class: 'stack stack--tight' },
            el(
              'span',
              { class: 'row small strong' },
              ok ? badge('沒有失敗項目', 'low') : badge(failures + ' 項失敗', 'gone'),
              badge('總結：' + statusText(doctor.summary || (ok ? 'ok' : 'unknown')), ok ? 'neutral' : 'sched'),
            ),
            el(
              'span',
              { class: 'tiny muted' },
              '「正常」代表沒有失敗項目，不代表沒有警告。' +
                warnings +
                ' 項警告，其中 ' +
                skips +
                ' 項為刻意略過（唯讀檢查不應取得寫入鎖）。',
            ),
          ),
        );

  return el(
    'section',
    { class: 'view', 'aria-labelledby': 'view-system' },
    el(
      'header',
      { class: 'view__head' },
      el(
        'div',
        { class: 'stack stack--tight' },
        el('h2', { class: 'view__title', id: 'view-system' }, '系統與額度'),
        el(
          'p',
          { class: 'view__sub' },
          '上一次執行的結果、今天還剩多少額度，以及健檢看到的狀況。',
        ),
      ),
      el(
        'span',
        { class: 'row' },
        el('span', { class: 'readonly-badge' }, '本機唯讀'),
        meta && finite(meta.schema_version) !== null ? badge('結構版本 v' + meta.schema_version, 'neutral') : null,
        finite(sizes.total) !== null ? badge('資料庫 ' + String(sizes.total) + ' B', 'neutral') : null,
        finite(sizes.wal) !== null ? badge('WAL ' + String(sizes.wal) + ' B', 'neutral') : null,
      ),
    ),
    el(
      'div',
      { class: 'banner banner--ok' },
      el(
        'span',
        { class: 'stack stack--tight' },
        el('span', { class: 'small strong' }, '本機唯讀模式 \u2014 瀏覽器未觸發任何 API 呼叫'),
        el(
          'span',
          { class: 'tiny muted' },
          '每個請求都是同源的 GET。這個頁面不能寫入資料庫、不能' +
            '呼叫票價來源，也不會定時輪詢。',
        ),
      ),
    ),
    el(
      'div',
      { class: 'grid' },
      el(
        'section',
        { class: 'panel' },
        el('div', { class: 'panel__head' }, el('h3', { class: 'card__title' }, '額度記錄')),
        el(
          'div',
          { class: 'panel__body stack' },
          meter('每日頁面抓取', finite(budget.used), finite(budget.cap), finite(budget.remaining)),
          el(
            'div',
            { class: 'row small muted wrap' },
            el('span', null, '本機日期 ' + String(budget.local_date || EM_DASH)),
            el('span', null, '\u00b7'),
            el(
              'span',
              null,
              finite(budget.min_seconds_between_fetches) === null
                ? '間隔未知'
                : '兩次抓取至少間隔 ' + budget.min_seconds_between_fetches + ' 秒',
            ),
          ),
          el(
            'pre',
            { class: 'code' },
            'flightsearch status\nflightsearch status --doctor',
          ),
        ),
      ),
      el(
        'section',
        { class: 'panel' },
        el('div', { class: 'panel__head' }, el('h3', { class: 'card__title' }, '監看時段')),
        el(
          'div',
          { class: 'panel__body stack' },
          el(
            'div',
            { class: 'row small' },
            watch.open === true ? badge('開放中', 'low') : badge('已關閉', 'stale'),
            watch.state && watch.state !== 'open' && watch.state !== 'closed'
              ? el('span', { class: 'muted' }, String(watch.state))
              : null,
            el(
              'span',
              { class: 'muted' },
              finite(watch.interval_seconds) === null
                ? ''
                : '\u00b7 每 ' + watch.interval_seconds + ' 秒',
            ),
          ),
          el(
            'div',
            { class: 'row small muted' },
            el('span', null, '下次切換'),
            el('span', { class: 'clock strong' }, stampText(watch.next_transition_at)),
          ),
          units.next_backoff_expiry
            ? el(
                'div',
                { class: 'row small muted' },
                el('span', null, '下次退避到期'),
                el('span', { class: 'clock strong' }, stampText(units.next_backoff_expiry)),
              )
            : null,
          Array.isArray(dbStats.orphan_legs) && dbStats.orphan_legs.length > 0
            ? el(
                'div',
                { class: 'row small' },
                badge('孤兒航段：' + dbStats.orphan_legs.join(', '), 'sched'),
              )
            : null,
          dbStats.tables !== null && typeof dbStats.tables === 'object'
            ? el(
                'div',
                { class: 'row small muted wrap' },
                Object.keys(dbStats.tables).slice(0, 6).map((table) =>
                  badge(tableName(table) + ' ' + String(dbStats.tables[table]), 'neutral'),
                ),
              )
            : null,
        ),
      ),
    ),
    el(
      'div',
      { class: 'kpi-grid' },
      ...[
        ['已設定單位', units.total_configured],
        ['有效單位', units.active],
        ['已過出發', units.past],
        ['剛更新', units.fresh],
        ['待更新', units.stale],
        ['從未嘗試', units.never_attempted],
        ['退避中', units.backoff],
      ].map(([label, value]) =>
        el(
          'div',
          { class: 'kpi' },
          el('span', { class: 'kpi__label' }, label),
          el('span', { class: 'kpi__value' }, finite(value) === null ? EM_DASH : String(value)),
        ),
      ),
    ),
    el(
      'section',
      { class: 'panel' },
      el('div', { class: 'panel__head' }, el('h3', { class: 'card__title' }, '各航段新鮮度')),
      el(
        'div',
        { class: 'panel__body' },
        legs.length === 0
          ? el('p', { class: 'muted small' }, '尚未設定任何航段。')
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
                    el('th', { scope: 'col' }, '航段'),
                    el('th', { scope: 'col' }, '行程類型'),
                    el('th', { scope: 'col', class: 'num' }, '有效'),
                    el('th', { scope: 'col', class: 'num' }, '剛更新'),
                    el('th', { scope: 'col', class: 'num' }, '待更新'),
                    el('th', { scope: 'col', class: 'num' }, '退避'),
                    el('th', { scope: 'col', class: 'num' }, '觀測'),
                    el('th', { scope: 'col' }, '日期範圍'),
                    el('th', { scope: 'col' }, '最後抓取'),
                  ),
                ),
                el('tbody', null, legs.map(legRow)),
              ),
            ),
      ),
    ),
    el(
      'section',
      { class: 'panel' },
      el('div', { class: 'panel__head' }, el('h3', { class: 'card__title' }, '健檢項目')),
      el(
        'div',
        { class: 'panel__body stack' },
        aggregate,
        checks.length === 0
          ? el('p', { class: 'muted small' }, '沒有回報任何檢查項目。')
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
                    el('th', { scope: 'col' }, '檢查項目'),
                    el('th', { scope: 'col' }, '狀態'),
                    el('th', { scope: 'col' }, '摘要'),
                    el('th', { scope: 'col' }, '修正建議'),
                  ),
                ),
                el('tbody', null, checks.map((check) => checkRow(check, actions))),
              ),
            ),
      ),
    ),
    el(
      'section',
      { class: 'panel' },
      el('div', { class: 'panel__head' }, el('h3', { class: 'card__title' }, '執行記錄')),
      el(
        'div',
        { class: 'panel__body' },
        runs.length === 0
          ? el('p', { class: 'muted small' }, '尚未執行任何掃描。')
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
                    el('th', { scope: 'col' }, '開始'),
                    el('th', { scope: 'col' }, '結束'),
                    el('th', { scope: 'col', class: 'num' }, '嘗試'),
                    el('th', { scope: 'col', class: 'num' }, '成功'),
                    el('th', { scope: 'col', class: 'num' }, '失敗'),
                    el('th', { scope: 'col', class: 'num' }, '觀測'),
                    el('th', { scope: 'col' }, '備註'),
                  ),
                ),
                el('tbody', null, runs.map(runRow)),
              ),
            ),
      ),
    ),
    el(
      'p',
      { class: 'tiny muted' },
      '資料庫 ' +
        String(meta && meta.db_path ? meta.db_path : EM_DASH) +
        ' \u00b7 設定檔 ' +
        String(meta && meta.config_path ? meta.config_path : EM_DASH),
    ),
  );
}
