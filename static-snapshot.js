/* 靜態快照：把 /api/v1/* 的請求換成預先產生的 JSON。
 * 本頁是 `flightsearch export` 的產物，不是即時服務：同一支端點無論帶什麼查詢字串，
 * 都回同一份快照，因此篩選、分頁與單班明細只在本機 WebUI 有效。 */
(() => {
  const MARKER = '/api/v1/';
  const nativeFetch = window.fetch.bind(window);
  let indexPromise = null;

  const loadIndex = () => {
    if (indexPromise === null) {
      indexPromise = nativeFetch('./data/index.json', { cache: 'no-store' })
        .then((response) => (response.ok ? response.json() : { routes: {} }))
        .catch(() => ({ routes: {} }));
    }
    return indexPromise;
  };

  const jsonResponse = (doc, status) =>
    new Response(JSON.stringify(doc), {
      status: status || 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });

  window.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : (input && input.url) || '';
    let url = null;
    try {
      url = new URL(raw, window.location.href);
    } catch (error) {
      return nativeFetch(input, init);
    }
    const at = url.pathname.indexOf(MARKER);
    if (at < 0) return nativeFetch(input, init);
    const route = url.pathname.slice(at + MARKER.length).replace(/\/+$/, '');
    const index = await loadIndex();
    const file = (index.routes || {})[route];
    if (!file) {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: 'static_snapshot',
            message: '這份靜態快照沒有「' + route + '」的資料；請在本機執行 flightsearch web 查看即時查詢。',
          },
        },
        404,
      );
    }
    const cached = await nativeFetch('./data/' + file, { cache: 'no-store' });
    return new Response(await cached.text(), {
      status: cached.status,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });
  };

  const stamp = (value) => {
    if (typeof value !== 'string' || value.length < 16) return '';
    return value.slice(0, 16).replace('T', ' ') + ' UTC';
  };

  const mountBanner = (index) => {
    if (!document.body || document.getElementById('static-snapshot-banner')) return;
    const bar = document.createElement('div');
    bar.id = 'static-snapshot-banner';
    bar.setAttribute('role', 'status');
    bar.style.cssText = [
      'position:fixed',
      'left:12px',
      'bottom:12px',
      'z-index:2147483000',
      'max-width:min(92vw,560px)',
      'padding:6px 10px',
      'border-radius:8px',
      'border:1px solid var(--line, #3a3a44)',
      'background:var(--surface-2, #1b1b22)',
      'color:var(--muted, #b9b9c6)',
      'font:12px/1.5 var(--font, system-ui, sans-serif)',
      'box-shadow:0 6px 24px rgba(0,0,0,.35)',
      'pointer-events:none',
    ].join(';');
    const when = stamp(index && index.data_captured_at);
    bar.textContent =
      '靜態快照' +
      (when ? ' · 資料時間 ' + when : '') +
      ' · 篩選／分頁／單班明細只在本機 WebUI 有效';
    document.body.appendChild(bar);
  };

  loadIndex().then(mountBanner);
  window.addEventListener('DOMContentLoaded', () => {
    loadIndex().then(mountBanner);
  });
})();
