/* 靜態快照執行層：以預先匯出的 JSON 資料集在瀏覽器端完整支援 /api/v1/* 查詢。
 * 本檔由 `flightsearch export --site` 產生；不需後端伺服器即可瀏覽完整班次明細、
 * 展開方案選班機、篩選排序分頁、檢視單班價格歷史抽屜、切換矩陣與開口行程歷史。 */
(() => {
  const MARKER = '/api/v1/';
  const nativeFetch = window.fetch.bind(window);
  const WEEKDAY_CODES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

  window.__FLIGHTSEARCH_STATIC__ = {
    active: true,
    dataCapturedAt: null,
    lastCommitAt: null,
    lastCommitSha: null,
  };

  let indexPromise = null;
  const docCache = new Map();

  const loadIndex = () => {
    if (indexPromise === null) {
      indexPromise = nativeFetch('./data/index.json', { cache: 'no-store' })
        .then((response) => (response.ok ? response.json() : { routes: {}, datasets: {} }))
        .then((doc) => {
          if (doc && typeof doc.data_captured_at === 'string' && doc.data_captured_at !== '') {
            window.__FLIGHTSEARCH_STATIC__.dataCapturedAt = doc.data_captured_at;
          }
          if (doc && typeof doc.last_commit_at === 'string' && doc.last_commit_at !== '') {
            window.__FLIGHTSEARCH_STATIC__.lastCommitAt = doc.last_commit_at;
          }
          if (doc && typeof doc.last_commit_sha === 'string' && doc.last_commit_sha !== '') {
            window.__FLIGHTSEARCH_STATIC__.lastCommitSha = doc.last_commit_sha;
          }
          return doc;
        })
        .catch(() => ({ routes: {}, datasets: {} }));
    }
    return indexPromise;
  };

  const loadDataDoc = (relPath) => {
    if (typeof relPath !== 'string' || relPath === '') return Promise.resolve(null);
    if (docCache.has(relPath)) return docCache.get(relPath);
    const pending = nativeFetch('./data/' + relPath, { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) return null;
        return response.json();
      })
      .catch(() => null);
    docCache.set(relPath, pending);
    return pending;
  };

  const jsonResponse = (doc, status) =>
    new Response(JSON.stringify(doc), {
      status: status || 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    });

  const makeMeta = (index, extra) =>
    Object.assign(
      {
        generated_at: (index && index.data_captured_at) || null,
        read_only: true,
        schema_version: 5,
        database_missing: false,
        truncated: false,
      },
      extra || {},
    );

  const finite = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.trim() !== '') {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  };

  const isTrue = (value) => {
    if (typeof value !== 'string') return false;
    const t = value.trim().toLowerCase();
    return t === '1' || t === 'true' || t === 'yes';
  };

  const localHour = (stamp) => {
    if (typeof stamp !== 'string') return null;
    const m = /^\d{4}-\d{2}-\d{2}[Tt ](\d{2}):(\d{2})/.exec(stamp.trim());
    if (!m) return null;
    const h = Number(m[1]);
    return h >= 0 && h <= 23 ? h : null;
  };

  const parseHoursRange = (raw) => {
    if (typeof raw !== 'string' || raw.trim() === '') return null;
    const m = /^(\d{1,2})\.\.(\d{1,2})$/.exec(raw.trim());
    if (!m) return null;
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (start < 0 || end > 23 || start > end) return null;
    return [start, end];
  };

  const inHourWindow = (stamp, windowPair) => {
    if (!windowPair) return true;
    const h = localHour(stamp);
    if (h === null) return false;
    return h >= windowPair[0] && h <= windowPair[1];
  };

  const parseSinceMs = (raw, capturedAt) => {
    if (typeof raw !== 'string' || raw.trim() === '') return null;
    const text = raw.trim();
    const anchor = Date.parse(capturedAt || '') || Date.now();
    const rel = /^(\d+)([hd])$/.exec(text);
    if (rel) {
      const amount = Number(rel[1]);
      if (amount <= 0) return null;
      const unitMs = rel[2] === 'h' ? 3600000 : 86400000;
      return anchor - amount * unitMs;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      const parsed = Date.parse(text + 'T00:00:00Z');
      return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
  };

  const weekdayOf = (isoDate) => {
    if (typeof isoDate !== 'string' || isoDate.length < 10) return '';
    const d = new Date(
      Date.UTC(Number(isoDate.slice(0, 4)), Number(isoDate.slice(5, 7)) - 1, Number(isoDate.slice(8, 10))),
    );
    return Number.isNaN(d.getTime()) ? '' : WEEKDAY_CODES[d.getUTCDay()];
  };

  const nightsBetween = (dep, ret) => {
    if (typeof dep !== 'string' || typeof ret !== 'string') return null;
    const a = Date.parse(dep + 'T00:00:00Z');
    const b = Date.parse(ret + 'T00:00:00Z');
    if (Number.isNaN(a) || Number.isNaN(b)) return null;
    return Math.round((b - a) / 86400000);
  };

  const effectiveStops = (row, roundTrip) => {
    if (roundTrip) {
      const os = finite(row.outbound_stops);
      const rs = finite(row.return_stops);
      if (os !== null && rs !== null) return os + rs;
    }
    for (const key of ['effective_stops', 'outbound_stops', 'stops']) {
      const v = finite(row[key]);
      if (v !== null) return v;
    }
    return null;
  };

  const isRowAtLow = (row) => {
    const latest = finite(row.latest_price);
    const best = finite(row.best_price);
    const samples = finite(row.samples);
    return latest !== null && best !== null && latest <= best && samples !== null && samples >= 2;
  };

  const textHaystack = (row) => {
    const parts = [
      row.leg,
      row.origin,
      row.destination,
      row.departure_date,
      row.return_date,
      row.airline,
      row.airline_name,
      row.flight_number,
      (row.airline || '') + (row.flight_number || ''),
      row.return_airline,
      row.return_airline_name,
      row.return_flight_number,
      (row.return_airline || '') + (row.return_flight_number || ''),
      row.layovers_json,
    ];
    return parts
      .filter((v) => typeof v === 'string' && v !== '')
      .join(' ')
      .toLowerCase();
  };

  const filterFlights = (rows, sp, capturedAt) => {
    const includeVanished = isTrue(sp.get('include_vanished') || '');
    const leg = (sp.get('leg') || '').trim();
    const origin = (sp.get('origin') || '').trim().toUpperCase();
    const destination = (sp.get('destination') || '').trim().toUpperCase();
    const fromDate = (sp.get('from') || '').trim();
    const toDate = (sp.get('to') || '').trim();
    const returnDate = (sp.get('return_date') || '').trim();
    const minNights = finite(sp.get('min_nights'));
    const maxNights = finite(sp.get('max_nights'));
    const airline = (sp.get('airline') || '').trim().toLowerCase();
    const flightNum = (sp.get('flight') || '').trim().toLowerCase();
    const queryRaw = (sp.get('q') || sp.get('query') || '').trim().toLowerCase();
    const queryTokens = queryRaw === '' ? [] : queryRaw.split(/\s+/).filter(Boolean);
    const maxStops = finite(sp.get('max_stops'));
    const departHours = parseHoursRange(sp.get('depart_hours') || '');
    const arriveHours = parseHoursRange(sp.get('arrive_hours') || '');
    const returnDepartHours = parseHoursRange(sp.get('return_depart_hours') || '');
    const maxDuration = finite(sp.get('max_duration'));
    const minPrice = finite(sp.get('min_price'));
    const maxPrice = finite(sp.get('max_price'));
    const noSelfTransfer = isTrue(sp.get('no_self_transfer') || '');
    const noMixedCabin = isTrue(sp.get('no_mixed_cabin') || '');
    const atLow = isTrue(sp.get('at_low') || '');
    const drops = isTrue(sp.get('drops') || '');
    const minDrop = finite(sp.get('min_drop'));
    const sinceMs = parseSinceMs(sp.get('since') || '', capturedAt);

    return rows.filter((row) => {
      if (!row || typeof row !== 'object') return false;
      if (!includeVanished && row.present_in_latest === false) return false;
      if (leg !== '' && String(row.leg || '') !== leg) return false;
      if (origin !== '' && String(row.origin || '').toUpperCase() !== origin) return false;
      if (destination !== '' && String(row.destination || '').toUpperCase() !== destination) return false;
      if (fromDate !== '' && String(row.departure_date || '') < fromDate) return false;
      if (toDate !== '' && String(row.departure_date || '') > toDate) return false;
      if (returnDate !== '' && String(row.return_date || '') !== returnDate) return false;
      if (minNights !== null || maxNights !== null) {
        const n = finite(row.nights);
        if (n === null) return false;
        if (minNights !== null && n < minNights) return false;
        if (maxNights !== null && n > maxNights) return false;
      }
      if (airline !== '') {
        const carriers = [row.airline, row.airline_name, row.return_airline, row.return_airline_name]
          .filter((v) => typeof v === 'string')
          .map((v) => v.toLowerCase());
        if (!carriers.some((c) => c === airline || c.includes(airline))) return false;
      }
      if (flightNum !== '') {
        const nums = [
          row.flight_number,
          (row.airline || '') + (row.flight_number || ''),
          row.return_flight_number,
          (row.return_airline || '') + (row.return_flight_number || ''),
        ]
          .filter((v) => typeof v === 'string')
          .map((v) => v.toLowerCase());
        if (!nums.some((n) => n === flightNum || n.includes(flightNum))) return false;
      }
      if (queryTokens.length > 0) {
        const hay = textHaystack(row);
        if (!queryTokens.every((tok) => hay.includes(tok))) return false;
      }
      if (maxStops !== null) {
        const st = effectiveStops(row, Boolean(row.return_date));
        if (st === null || st > maxStops) return false;
      }
      if (departHours && !inHourWindow(row.departure_at, departHours)) return false;
      if (arriveHours && !inHourWindow(row.outbound_arrival_at || row.arrival_at, arriveHours)) return false;
      if (returnDepartHours && !inHourWindow(row.return_departure_at, returnDepartHours)) return false;
      if (maxDuration !== null) {
        const dur = finite(row.total_duration_min) ?? finite(row.duration_min);
        if (dur === null || dur > maxDuration) return false;
      }
      const price = finite(row.latest_price);
      if (minPrice !== null && (price === null || price < minPrice)) return false;
      if (maxPrice !== null && (price === null || price > maxPrice)) return false;
      if (noSelfTransfer && (row.self_transfer === true || row.self_transfer === 1)) return false;
      if (noMixedCabin && (row.mixed_cabin === true || row.mixed_cabin === 1)) return false;
      if (atLow && !isRowAtLow(row)) return false;
      if (drops) {
        const d = finite(row.prev_delta);
        if (d === null || d >= 0) return false;
      }
      if (minDrop !== null) {
        const d = finite(row.prev_delta);
        if (d === null || d > -minDrop) return false;
      }
      if (sinceMs !== null) {
        const seenMs = Date.parse(row.last_seen || row.unit_last_seen || '');
        if (Number.isNaN(seenMs) || seenMs < sinceMs) return false;
      }
      return true;
    });
  };

  const numOrInf = (value) => {
    const n = finite(value);
    return n === null ? Number.POSITIVE_INFINITY : n;
  };

  const sortFlights = (rows, sortName) => {
    const key = sortName === 'drop-pct' ? 'drop_pct' : sortName || 'price';
    const list = rows.slice();
    list.sort((a, b) => {
      let cmp = 0;
      if (key === 'best') {
        cmp = numOrInf(a.best_price) - numOrInf(b.best_price);
      } else if (key === 'drop') {
        cmp = numOrInf(a.prev_delta) - numOrInf(b.prev_delta);
      } else if (key === 'drop_pct') {
        cmp = numOrInf(a.prev_delta_pct) - numOrInf(b.prev_delta_pct);
      } else if (key === 'duration') {
        cmp =
          numOrInf(a.total_duration_min ?? a.duration_min) -
          numOrInf(b.total_duration_min ?? b.duration_min);
      } else if (key === 'depart') {
        cmp = String(a.departure_at || '\uffff').localeCompare(String(b.departure_at || '\uffff'));
      } else if (key === 'date') {
        cmp = String(a.departure_date || '').localeCompare(String(b.departure_date || ''));
      } else if (key === 'seen') {
        cmp = String(b.last_seen || '').localeCompare(String(a.last_seen || ''));
      } else {
        cmp = numOrInf(a.latest_price) - numOrInf(b.latest_price);
      }
      if (cmp !== 0) return cmp;
      const pCmp = numOrInf(a.latest_price) - numOrInf(b.latest_price);
      if (pCmp !== 0) return pCmp;
      return String(a.flight_uid || '').localeCompare(String(b.flight_uid || ''));
    });
    return list;
  };

  const loadAllFlights = async (index) => {
    const rel = (index.datasets && index.datasets.flights_all) || (index.routes && index.routes.flights);
    const doc = await loadDataDoc(rel);
    if (!doc || !doc.data || !Array.isArray(doc.data.rows)) {
      return { rows: [], currencies: [], database_missing: false, meta: makeMeta(index) };
    }
    return {
      rows: doc.data.rows,
      currencies: Array.isArray(doc.data.currencies) ? doc.data.currencies : [],
      database_missing: doc.data.database_missing === true,
      meta: doc.meta || makeMeta(index),
    };
  };

  const handleFlights = async (sp, index) => {
    const all = await loadAllFlights(index);
    const uids = sp
      .getAll('flight_uid')
      .map((v) => v.trim())
      .filter(Boolean);
    if (uids.length > 0) {
      const byUid = new Map();
      for (const row of all.rows) {
        if (row && typeof row.flight_uid === 'string') byUid.set(row.flight_uid, row);
      }
      const seen = new Set();
      const rows = [];
      const missing = [];
      for (const uid of uids) {
        if (seen.has(uid)) continue;
        seen.add(uid);
        const found = byUid.get(uid);
        if (found) rows.push(found);
        else missing.push(uid);
      }
      return jsonResponse({
        ok: true,
        data: {
          rows,
          total_rows: rows.length,
          limit: rows.length,
          offset: 0,
          currencies: all.currencies,
          database_missing: all.database_missing,
          missing_uids: missing,
        },
        meta: all.meta,
      });
    }

    const filtered = filterFlights(all.rows, sp, index.data_captured_at);
    const sorted = sortFlights(filtered, (sp.get('sort') || 'price').trim());
    const reqLimit = finite(sp.get('limit'));
    const limit = reqLimit === null ? 50 : Math.min(500, Math.max(1, Math.trunc(reqLimit)));
    const reqOffset = finite(sp.get('offset'));
    const offset = reqOffset === null ? 0 : Math.max(0, Math.trunc(reqOffset));
    const page = sorted.slice(offset, offset + limit);
    return jsonResponse({
      ok: true,
      data: {
        rows: page,
        total_rows: sorted.length,
        limit,
        offset,
        currencies: all.currencies,
        database_missing: all.database_missing,
        missing_uids: [],
      },
      meta: all.meta,
    });
  };

  const handleMovers = async (sp, index) => {
    const all = await loadAllFlights(index);
    const direction = (sp.get('direction') || 'drops').trim();
    const windowName = (sp.get('window') || 'prev').trim();
    const minSamplesRaw = finite(sp.get('min_samples'));
    const minSamples = minSamplesRaw === null ? 2 : Math.max(1, Math.trunc(minSamplesRaw));
    const limitRaw = finite(sp.get('limit'));
    const limit = limitRaw === null ? 20 : Math.min(500, Math.max(1, Math.trunc(limitRaw)));
    const field = windowName === 'prev' ? 'prev_delta' : 'net_delta';

    const candidates = filterFlights(all.rows, sp, index.data_captured_at);
    const movers = [];
    for (const row of candidates) {
      const delta = finite(row[field]);
      const samples = finite(row.samples);
      if (delta === null || samples === null || samples < minSamples) continue;
      if (direction === 'drops' && delta >= 0) continue;
      if (direction === 'jumps' && delta <= 0) continue;
      if (direction === 'all' && delta === 0) continue;
      movers.push(Object.assign({}, row));
    }
    movers.sort((a, b) => {
      const da = finite(a[field]) || 0;
      const db = finite(b[field]) || 0;
      let cmp = 0;
      if (direction === 'drops') cmp = da - db;
      else if (direction === 'jumps') cmp = db - da;
      else cmp = Math.abs(db) - Math.abs(da);
      if (cmp !== 0) return cmp;
      return String(a.flight_uid || '').localeCompare(String(b.flight_uid || ''));
    });
    const total = movers.length;
    const selected = movers.slice(0, limit).map((item) => Object.assign({}, item, { total_rows: total }));
    return jsonResponse({
      ok: true,
      data: {
        direction,
        window: windowName,
        rows: selected,
        count: selected.length,
      },
      meta: all.meta,
    });
  };

  const sortPlanSlots = (slots, sortName) => {
    const list = slots.slice();
    const pricedFirst = (s) => (s && s.status === 'priced' ? 0 : 1);
    list.sort((a, b) => {
      if (sortName === 'price') {
        const sCmp = pricedFirst(a) - pricedFirst(b);
        if (sCmp !== 0) return sCmp;
        const pCmp = numOrInf(a.latest_price) - numOrInf(b.latest_price);
        if (pCmp !== 0) return pCmp;
      } else if (sortName === 'drop') {
        const sCmp = pricedFirst(a) - pricedFirst(b);
        if (sCmp !== 0) return sCmp;
        const dCmp = numOrInf(a.prev_delta) - numOrInf(b.prev_delta);
        if (dCmp !== 0) return dCmp;
      } else if (sortName === 'from_low') {
        const sCmp = pricedFirst(a) - pricedFirst(b);
        if (sCmp !== 0) return sCmp;
        const fCmp = numOrInf(a.from_low) - numOrInf(b.from_low);
        if (fCmp !== 0) return fCmp;
      }
      return String(a.slot_key || '').localeCompare(String(b.slot_key || ''));
    });
    return list;
  };

  const recomputePlanRankAndKpis = (slots, targetPrice, sortName) => {
    const byCur = new Map();
    for (const slot of slots) {
      if (!slot) continue;
      if (slot.status === 'priced' && typeof slot.currency === 'string' && slot.currency !== '') {
        if (!byCur.has(slot.currency)) byCur.set(slot.currency, []);
        byCur.get(slot.currency).push(slot);
      }
    }
    const currencies = Array.from(byCur.keys()).sort();
    const kpis = [];
    for (const cur of currencies) {
      const group = byCur.get(cur);
      const ranked = group
        .slice()
        .sort((a, b) => numOrInf(a.latest_price) - numOrInf(b.latest_price) || String(a.slot_key || '').localeCompare(String(b.slot_key || '')));
      const minPrice = finite(ranked[0].latest_price);
      const maxPrice = finite(ranked[ranked.length - 1].latest_price);
      let atLowCount = 0;
      let meetsTargetCount = 0;
      let staleCount = 0;
      ranked.forEach((slot, idx) => {
        const p = finite(slot.latest_price);
        slot.rank = idx + 1;
        slot.is_cheapest_slot = p !== null && minPrice !== null && p === minPrice;
        slot.diff_vs_cheapest = p !== null && minPrice !== null ? Math.max(0, p - minPrice) : null;
        slot.meets_target = targetPrice !== null && p !== null && p <= targetPrice;
        if (slot.at_low === true) atLowCount += 1;
        if (slot.meets_target === true) meetsTargetCount += 1;
        if (slot.stale === true) staleCount += 1;
      });
      kpis.push({
        currency: cur,
        priced_slots: ranked.length,
        total_slots: slots.filter((s) => s && (s.status !== 'priced' || s.currency === cur)).length,
        at_low_slots: atLowCount,
        meets_target_slots: meetsTargetCount,
        stale_slots: staleCount,
        cheapest_slot_key: ranked[0].slot_key,
        cheapest_latest_price: minPrice,
        most_expensive_latest_price: maxPrice,
        price_spread: minPrice !== null && maxPrice !== null ? maxPrice - minPrice : null,
      });
    }
    return {
      slots: sortPlanSlots(slots, sortName || 'date'),
      currencies,
      kpis,
    };
  };

  const parseWeekdayParam = (raw, fallback) => {
    if (raw === null) return Array.isArray(fallback) ? fallback : [];
    const text = raw.trim().toUpperCase();
    if (text === '' || text === 'ANY' || text === 'ALL') return [];
    return text
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  };

  const parseAirlineList = (raw) => {
    if (typeof raw !== 'string' || raw.trim() === '') return [];
    const out = [];
    const seen = new Set();
    for (const part of raw.split(',')) {
      const tok = part.trim();
      if (!tok) continue;
      const key = tok.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    }
    return out;
  };

  const matchesAirlines = (row, allowlist, blocklist, includeReturn) => {
    if ((!allowlist || allowlist.length === 0) && (!blocklist || blocklist.length === 0)) {
      return true;
    }
    const fields = [row.airline, row.airline_name];
    if (includeReturn) fields.push(row.return_airline, row.return_airline_name);
    const tokens = fields
      .filter((v) => typeof v === 'string' && v.trim() !== '')
      .map((v) => v.trim().toLowerCase());
    const hit = (wanted) =>
      wanted.some((w) => tokens.some((t) => t === w || t.includes(w)));
    if (allowlist && allowlist.length > 0 && !hit(allowlist)) return false;
    if (blocklist && blocklist.length > 0 && hit(blocklist)) return false;
    return true;
  };

  const rebuildOpenJawPlan = (baseData, allRows, sp, slotKey) => {
    const plan = baseData.plan;
    const outLeg = plan.outbound_leg;
    const retLeg = plan.return_leg;
    const depWds = parseWeekdayParam(sp.get('depart_weekdays'), plan.depart_weekdays);
    const retWds = parseWeekdayParam(sp.get('return_weekdays'), plan.return_weekdays);
    const minNights = sp.has('min_nights') ? finite(sp.get('min_nights')) : finite(plan.min_nights);
    const maxNights = sp.has('max_nights') ? finite(sp.get('max_nights')) : finite(plan.max_nights);
    const outHours = sp.has('outbound_depart_hours')
      ? parseHoursRange(sp.get('outbound_depart_hours') || '')
      : Array.isArray(plan.outbound_depart_hours)
        ? plan.outbound_depart_hours
        : null;
    const retHours = sp.has('return_depart_hours')
      ? parseHoursRange(sp.get('return_depart_hours') || '')
      : Array.isArray(plan.return_depart_hours)
        ? plan.return_depart_hours
        : null;
    const maxStops = sp.has('max_stops') ? finite(sp.get('max_stops')) : finite(plan.max_stops);
    const allowAirlines = sp.has('airline')
      ? parseAirlineList(sp.get('airline') || '')
      : parseAirlineList((plan.airlines || []).join(','));
    const blockAirlines = sp.has('exclude_airline')
      ? parseAirlineList(sp.get('exclude_airline') || '')
      : parseAirlineList((plan.exclude_airlines || []).join(','));
    const targetPrice = sp.has('target_price')
      ? finite(sp.get('target_price'))
      : finite(plan.target_total_price);
    const sortName = (sp.get('sort') || plan.sort || 'date').trim();

    const active = allRows.filter((r) => r && r.present_in_latest !== false && finite(r.latest_price) !== null);
    const outRows = active.filter((r) => {
      if (r.leg !== outLeg) return false;
      if (outHours && !inHourWindow(r.departure_at, outHours)) return false;
      if (maxStops !== null) {
        const s = effectiveStops(r, false);
        if (s === null || s > maxStops) return false;
      }
      if (!matchesAirlines(r, allowAirlines, blockAirlines, false)) return false;
      return true;
    });
    const retRows = active.filter((r) => {
      if (r.leg !== retLeg) return false;
      if (retHours && !inHourWindow(r.departure_at, retHours)) return false;
      if (maxStops !== null) {
        const s = effectiveStops(r, false);
        if (s === null || s > maxStops) return false;
      }
      if (!matchesAirlines(r, allowAirlines, blockAirlines, false)) return false;
      return true;
    });

    const outByDate = new Map();
    for (const r of outRows) {
      const d = String(r.departure_date || '');
      if (!outByDate.has(d)) outByDate.set(d, []);
      outByDate.get(d).push(r);
    }
    const retByDate = new Map();
    for (const r of retRows) {
      const d = String(r.departure_date || '');
      if (!retByDate.has(d)) retByDate.set(d, []);
      retByDate.get(d).push(r);
    }

    const baseSlotMap = new Map();
    for (const s of Array.isArray(baseData.slots) ? baseData.slots : []) {
      if (s && s.slot_key) baseSlotMap.set(s.slot_key, s);
    }

    const allOutDates = Array.from(
      new Set([
        ...outByDate.keys(),
        ...allRows.filter((r) => r && r.leg === outLeg && r.departure_date).map((r) => r.departure_date),
      ]),
    ).sort();
    const allRetDates = Array.from(
      new Set([
        ...retByDate.keys(),
        ...allRows.filter((r) => r && r.leg === retLeg && r.departure_date).map((r) => r.departure_date),
      ]),
    ).sort();

    const candidatePairs = [];
    for (const dep of allOutDates) {
      if (depWds.length > 0 && !depWds.includes(weekdayOf(dep))) continue;
      for (const ret of allRetDates) {
        if (ret < dep) continue;
        if (retWds.length > 0 && !retWds.includes(weekdayOf(ret))) continue;
        const nights = nightsBetween(dep, ret);
        if (nights === null) continue;
        if (minNights !== null && nights < minNights) continue;
        if (maxNights !== null && nights > maxNights) continue;
        candidatePairs.push([dep, ret, nights]);
      }
    }

    const byPrice = (a, b) =>
      numOrInf(a.latest_price) - numOrInf(b.latest_price) ||
      String(a.departure_at || '').localeCompare(String(b.departure_at || '')) ||
      String(a.flight_uid || '').localeCompare(String(b.flight_uid || ''));

    const newSlots = [];
    for (const [dep, ret, nights] of candidatePairs) {
      const key = dep + '..' + ret;
      const base = baseSlotMap.get(key) || null;
      const outs = (outByDate.get(dep) || []).slice().sort(byPrice);
      const rets = (retByDate.get(ret) || []).slice().sort(byPrice);
      const curSet = Array.from(
        new Set([
          ...outs.map((r) => r.currency).filter(Boolean),
          ...rets.map((r) => r.currency).filter(Boolean),
        ]),
      ).sort();
      let added = false;
      for (const cur of curSet) {
        const co = outs.filter((r) => r.currency === cur);
        const cr = rets.filter((r) => r.currency === cur);
        if (co.length === 0 || cr.length === 0) continue;
        added = true;
        const bestO = co[0];
        const bestR = cr[0];
        const total = (finite(bestO.latest_price) || 0) + (finite(bestR.latest_price) || 0);
        const bestOPrice = Math.min(...co.map((r) => numOrInf(r.best_price ?? r.latest_price)));
        const bestRPrice = Math.min(...cr.map((r) => numOrInf(r.best_price ?? r.latest_price)));
        const bestTotal =
          Number.isFinite(bestOPrice) && Number.isFinite(bestRPrice) ? bestOPrice + bestRPrice : total;

        const byRoute = new Map();
        for (const o of co) {
          for (const r of cr) {
            const rkey = [o.origin, o.destination, r.origin, r.destination].join('|');
            const tp = (finite(o.latest_price) || 0) + (finite(r.latest_price) || 0);
            const ex = byRoute.get(rkey);
            if (!ex) {
              byRoute.set(rkey, {
                origin: o.origin,
                destination: o.destination,
                return_origin: r.origin,
                return_destination: r.destination,
                min_total_price: tp,
                best_total_price: tp,
                outbound_count: co.filter((x) => x.origin === o.origin && x.destination === o.destination).length,
                return_count: cr.filter((x) => x.origin === r.origin && x.destination === r.destination).length,
                cheapest_outbound_uid: o.flight_uid,
                cheapest_return_uid: r.flight_uid,
              });
            } else if (tp < ex.min_total_price) {
              ex.min_total_price = tp;
              ex.cheapest_outbound_uid = o.flight_uid;
              ex.cheapest_return_uid = r.flight_uid;
            }
          }
        }
        const routeBreakdown = Array.from(byRoute.values()).sort(
          (a, b) => a.min_total_price - b.min_total_price,
        );
        newSlots.push({
          slot_key: key,
          label: base ? base.label : null,
          departure_date: dep,
          return_date: ret,
          depart_weekday: weekdayOf(dep),
          return_weekday: weekdayOf(ret),
          nights,
          currency: cur,
          status: 'priced',
          covered_by_config: base ? base.covered_by_config : true,
          stale: base ? base.stale : false,
          latest_price: total,
          best_price: bestTotal,
          prev_delta: base && !outHours && !retHours && maxStops === null && allowAirlines.length === 0 && blockAirlines.length === 0 ? base.prev_delta : null,
          prev_delta_pct: base && !outHours && !retHours && maxStops === null && allowAirlines.length === 0 && blockAirlines.length === 0 ? base.prev_delta_pct : null,
          from_low: Math.max(0, total - bestTotal),
          at_low: total <= bestTotal && (finite(bestO.samples) || 0) >= 2 && (finite(bestR.samples) || 0) >= 2,
          meets_target: false,
          rank: null,
          is_cheapest_slot: false,
          diff_vs_cheapest: null,
          outbound_count: co.length,
          return_count: cr.length,
          flight_count: co.length * cr.length,
          best_combo: {
            outbound: bestO,
            return: bestR,
            total_price: total,
            total_stops: (effectiveStops(bestO, false) || 0) + (effectiveStops(bestR, false) || 0),
            total_duration_min:
              (finite(bestO.duration_min) || 0) + (finite(bestR.duration_min) || 0),
          },
          route_breakdown: routeBreakdown,
          sparkline_prices: base && !outHours && !retHours && maxStops === null && allowAirlines.length === 0 && blockAirlines.length === 0 ? base.sparkline_prices || [] : [],
        });
      }
      if (!added) {
        newSlots.push({
          slot_key: key,
          label: base ? base.label : null,
          departure_date: dep,
          return_date: ret,
          depart_weekday: weekdayOf(dep),
          return_weekday: weekdayOf(ret),
          nights,
          currency: '',
          status: outs.length > 0 || rets.length > 0 ? 'partial' : 'filtered_out',
          covered_by_config: base ? base.covered_by_config : true,
          stale: false,
          latest_price: null,
          best_price: null,
          prev_delta: null,
          prev_delta_pct: null,
          from_low: null,
          at_low: false,
          meets_target: false,
          rank: null,
          is_cheapest_slot: false,
          diff_vs_cheapest: null,
          outbound_count: outs.length,
          return_count: rets.length,
          flight_count: 0,
          best_combo: null,
          route_breakdown: [],
          sparkline_prices: [],
        });
      }
    }

    const ranked = recomputePlanRankAndKpis(newSlots, targetPrice, sortName);
    let detail = null;
    if (slotKey && slotKey.includes('..')) {
      const [depS, retS] = slotKey.split('..');
      const outCands = (outByDate.get(depS) || []).slice().sort(byPrice).slice(0, 120);
      const retCands = (retByDate.get(retS) || []).slice().sort(byPrice).slice(0, 120);
      detail = {
        slot_key: slotKey,
        mode: 'trip',
        trip: plan.trip,
        outbound_leg: outLeg,
        return_leg: retLeg,
        departure_date: depS,
        return_date: retS,
        nights: nightsBetween(depS, retS),
        return_airports: Array.from(new Set(retCands.map((r) => r.origin).filter(Boolean))).sort(),
        outbound_flights: outCands,
        return_flights: retCands,
      };
    }

    return Object.assign({}, baseData, {
      plan: Object.assign({}, plan, {
        depart_weekdays: depWds,
        return_weekdays: retWds,
        min_nights: minNights,
        max_nights: maxNights,
        max_stops: maxStops,
        target_total_price: targetPrice,
        sort: sortName,
      }),
      currencies: ranked.currencies,
      kpis_by_currency: ranked.kpis,
      slots: ranked.slots,
      slot_detail: detail,
    });
  };

  const rebuildRoundTripPlan = (baseData, allRows, sp, slotKey) => {
    const plan = baseData.plan;
    const legName = plan.leg;
    const depWds = parseWeekdayParam(sp.get('depart_weekdays'), plan.depart_weekdays);
    const retWds = parseWeekdayParam(sp.get('return_weekdays'), plan.return_weekdays);
    const minNights = sp.has('min_nights') ? finite(sp.get('min_nights')) : finite(plan.min_nights);
    const maxNights = sp.has('max_nights') ? finite(sp.get('max_nights')) : finite(plan.max_nights);
    const outHours = sp.has('outbound_depart_hours')
      ? parseHoursRange(sp.get('outbound_depart_hours') || '')
      : Array.isArray(plan.outbound_depart_hours)
        ? plan.outbound_depart_hours
        : null;
    const retHours = sp.has('return_depart_hours')
      ? parseHoursRange(sp.get('return_depart_hours') || '')
      : Array.isArray(plan.return_depart_hours)
        ? plan.return_depart_hours
        : null;
    const maxStops = sp.has('max_stops') ? finite(sp.get('max_stops')) : finite(plan.max_stops);
    const allowAirlines = sp.has('airline')
      ? parseAirlineList(sp.get('airline') || '')
      : parseAirlineList((plan.airlines || []).join(','));
    const blockAirlines = sp.has('exclude_airline')
      ? parseAirlineList(sp.get('exclude_airline') || '')
      : parseAirlineList((plan.exclude_airlines || []).join(','));
    const targetPrice = sp.has('target_price')
      ? finite(sp.get('target_price'))
      : finite(plan.target_total_price);
    const sortName = (sp.get('sort') || plan.sort || 'date').trim();

    const active = allRows.filter(
      (r) => r && r.leg === legName && r.present_in_latest !== false && finite(r.latest_price) !== null && r.departure_date && r.return_date,
    );
    const filtered = active.filter((r) => {
      if (outHours && !inHourWindow(r.departure_at, outHours)) return false;
      if (retHours && !inHourWindow(r.return_departure_at, retHours)) return false;
      if (maxStops !== null) {
        const s = effectiveStops(r, true);
        if (s === null || s > maxStops) return false;
      }
      if (!matchesAirlines(r, allowAirlines, blockAirlines, true)) return false;
      return true;
    });

    const byPair = new Map();
    for (const r of filtered) {
      const key = String(r.departure_date) + '..' + String(r.return_date);
      if (!byPair.has(key)) byPair.set(key, []);
      byPair.get(key).push(r);
    }
    const baseSlotMap = new Map();
    for (const s of Array.isArray(baseData.slots) ? baseData.slots : []) {
      if (s && s.slot_key) baseSlotMap.set(s.slot_key, s);
    }
    const pairKeys = Array.from(
      new Set([
        ...byPair.keys(),
        ...active.map((r) => String(r.departure_date) + '..' + String(r.return_date)),
      ]),
    ).sort();

    const byPrice = (a, b) =>
      numOrInf(a.latest_price) - numOrInf(b.latest_price) ||
      String(a.departure_at || '').localeCompare(String(b.departure_at || '')) ||
      String(a.flight_uid || '').localeCompare(String(b.flight_uid || ''));

    const newSlots = [];
    for (const key of pairKeys) {
      const [dep, ret] = key.split('..');
      if (depWds.length > 0 && !depWds.includes(weekdayOf(dep))) continue;
      if (retWds.length > 0 && !retWds.includes(weekdayOf(ret))) continue;
      const nights = nightsBetween(dep, ret);
      if (nights === null) continue;
      if (minNights !== null && nights < minNights) continue;
      if (maxNights !== null && nights > maxNights) continue;
      const base = baseSlotMap.get(key) || null;
      const rows = (byPair.get(key) || []).slice().sort(byPrice);
      const curSet = Array.from(new Set(rows.map((r) => r.currency).filter(Boolean))).sort();
      let added = false;
      for (const cur of curSet) {
        const group = rows.filter((r) => r.currency === cur);
        if (group.length === 0) continue;
        added = true;
        const best = group[0];
        const total = finite(best.latest_price) || 0;
        const bestPrice = Math.min(...group.map((r) => numOrInf(r.best_price ?? r.latest_price)));
        const bestTotal = Number.isFinite(bestPrice) ? bestPrice : total;
        newSlots.push({
          slot_key: key,
          label: base ? base.label : null,
          departure_date: dep,
          return_date: ret,
          depart_weekday: weekdayOf(dep),
          return_weekday: weekdayOf(ret),
          nights,
          currency: cur,
          status: 'priced',
          covered_by_config: base ? base.covered_by_config : true,
          stale: base ? base.stale : false,
          latest_price: total,
          best_price: bestTotal,
          prev_delta: best.prev_delta ?? null,
          prev_delta_pct: best.prev_delta_pct ?? null,
          from_low: Math.max(0, total - bestTotal),
          at_low: total <= bestTotal && (finite(best.samples) || 0) >= 2,
          meets_target: false,
          rank: null,
          is_cheapest_slot: false,
          diff_vs_cheapest: null,
          outbound_count: group.length,
          return_count: group.length,
          flight_count: group.length,
          best_combo: {
            roundtrip: best,
            total_price: total,
            total_stops: effectiveStops(best, true),
            total_duration_min: finite(best.total_duration_min) ?? finite(best.duration_min),
          },
          route_breakdown: [],
          sparkline_prices: Array.isArray(best.sparkline_prices) ? best.sparkline_prices : [],
        });
      }
      if (!added) {
        newSlots.push({
          slot_key: key,
          label: base ? base.label : null,
          departure_date: dep,
          return_date: ret,
          depart_weekday: weekdayOf(dep),
          return_weekday: weekdayOf(ret),
          nights,
          currency: '',
          status: 'filtered_out',
          covered_by_config: base ? base.covered_by_config : true,
          stale: false,
          latest_price: null,
          best_price: null,
          prev_delta: null,
          prev_delta_pct: null,
          from_low: null,
          at_low: false,
          meets_target: false,
          rank: null,
          is_cheapest_slot: false,
          diff_vs_cheapest: null,
          outbound_count: 0,
          return_count: 0,
          flight_count: 0,
          best_combo: null,
          route_breakdown: [],
          sparkline_prices: [],
        });
      }
    }

    const ranked = recomputePlanRankAndKpis(newSlots, targetPrice, sortName);
    let detail = null;
    if (slotKey && slotKey.includes('..')) {
      const [depS, retS] = slotKey.split('..');
      detail = {
        slot_key: slotKey,
        mode: 'leg',
        leg: legName,
        departure_date: depS,
        return_date: retS,
        nights: nightsBetween(depS, retS),
        roundtrip_flights: (byPair.get(slotKey) || []).slice().sort(byPrice).slice(0, 120),
      };
    }

    return Object.assign({}, baseData, {
      plan: Object.assign({}, plan, {
        depart_weekdays: depWds,
        return_weekdays: retWds,
        min_nights: minNights,
        max_nights: maxNights,
        max_stops: maxStops,
        target_total_price: targetPrice,
        sort: sortName,
      }),
      currencies: ranked.currencies,
      kpis_by_currency: ranked.kpis,
      slots: ranked.slots,
      slot_detail: detail,
    });
  };

  const handlePlans = async (sp, index) => {
    const datasets = index.datasets || {};
    const scopes = datasets.plan_scopes || {};
    const planSlots = datasets.plan_slots || {};

    const planName = (sp.get('plan') || '').trim();
    const tripName = (sp.get('trip') || '').trim();
    const legName = (sp.get('leg') || '').trim();
    const scopeKey = planName
      ? 'plan:' + planName
      : tripName
        ? 'trip:' + tripName
        : legName
          ? 'leg:' + legName
          : '';
    const scopeFile = scopes[scopeKey] || scopes[''] || (index.routes && index.routes.plans);
    const baseDoc = await loadDataDoc(scopeFile);
    if (!baseDoc || !baseDoc.data) {
      return jsonResponse(
        { ok: false, error: { code: 'static_snapshot', message: '靜態快照缺少此方案資料。' } },
        404,
      );
    }

    const slotKey = (sp.get('slot') || '').trim();
    const hasFilterOverride = [
      'depart_weekdays',
      'return_weekdays',
      'min_nights',
      'max_nights',
      'outbound_depart_hours',
      'return_depart_hours',
      'max_stops',
      'airline',
      'exclude_airline',
    ].some((k) => sp.has(k) && sp.get(k) !== '');

    if (hasFilterOverride && baseDoc.data.plan && baseDoc.data.plan.source_type === 'trip') {
      const all = await loadAllFlights(index);
      const rebuilt = rebuildOpenJawPlan(baseDoc.data, all.rows, sp, slotKey);
      return jsonResponse({ ok: true, data: rebuilt, meta: baseDoc.meta || makeMeta(index) });
    }
    if (hasFilterOverride && baseDoc.data.plan && baseDoc.data.plan.source_type === 'leg') {
      const all = await loadAllFlights(index);
      const rebuilt = rebuildRoundTripPlan(baseDoc.data, all.rows, sp, slotKey);
      return jsonResponse({ ok: true, data: rebuilt, meta: baseDoc.meta || makeMeta(index) });
    }

    const data = JSON.parse(JSON.stringify(baseDoc.data));
    const sortName = (sp.get('sort') || (data.plan && data.plan.sort) || 'date').trim();
    const targetOverride = sp.has('target_price') ? finite(sp.get('target_price')) : null;
    const effectiveTarget =
      targetOverride !== null
        ? targetOverride
        : data.plan
          ? finite(data.plan.target_total_price)
          : null;

    if (sp.has('sort') || sp.has('target_price')) {
      const ranked = recomputePlanRankAndKpis(
        Array.isArray(data.slots) ? data.slots : [],
        effectiveTarget,
        sortName,
      );
      data.slots = ranked.slots;
      data.kpis_by_currency = ranked.kpis;
      if (data.plan) {
        data.plan.sort = sortName;
        if (sp.has('target_price')) data.plan.target_total_price = targetOverride;
      }
    }

    if (slotKey !== '') {
      const slotFile =
        planSlots[scopeKey + '|' + slotKey] ||
        planSlots['|' + slotKey] ||
        (data.plan && data.plan.name ? planSlots['plan:' + data.plan.name + '|' + slotKey] : null);
      if (slotFile) {
        const slotDoc = await loadDataDoc(slotFile);
        if (slotDoc && slotDoc.data) {
          data.slot_detail = slotDoc.data;
        }
      }
    }

    return jsonResponse({ ok: true, data, meta: baseDoc.meta || makeMeta(index) });
  };

  const handleReportOrCalendar = async (kind, sp, index) => {
    const datasets = index.datasets || {};
    const table = kind === 'report' ? datasets.reports || {} : datasets.calendars || {};
    const mode = (sp.get('mode') || 'leg').trim();
    const key =
      mode === 'trip'
        ? 'trip:' + (sp.get('trip') || '').trim()
        : 'leg:' + (sp.get('leg') || '').trim();
    const fallback = (index.routes && index.routes[kind]) || null;
    const file = table[key] || fallback;
    const doc = await loadDataDoc(file);
    if (!doc) {
      return jsonResponse(
        { ok: false, error: { code: 'static_snapshot', message: '靜態快照缺少此範圍的資料。' } },
        404,
      );
    }
    return jsonResponse(doc);
  };

  const handleHistoryFlight = async (sp, index) => {
    const leg = (sp.get('leg') || '').trim();
    const date = (sp.get('date') || '').trim();
    const ret = (sp.get('return_date') || '').trim();
    const includeGaps = isTrue(sp.get('include_gaps') || '');
    const map = (index.datasets && index.datasets.history_flight) || {};
    const file = map[leg + '|' + date + '|' + ret] || map[leg + '|' + date + '|'] || null;
    if (!file) {
      return jsonResponse({
        ok: true,
        data: { leg, departure_date: date, return_date: ret || null, units: [] },
        meta: makeMeta(index),
      });
    }
    const raw = await loadDataDoc(file);
    if (!raw || !raw.data) {
      return jsonResponse({
        ok: true,
        data: { leg, departure_date: date, return_date: ret || null, units: [] },
        meta: makeMeta(index),
      });
    }
    const cloned = JSON.parse(JSON.stringify(raw));
    const airline = (sp.get('airline') || '').trim().toLowerCase();
    const flightNum = (sp.get('flight') || '').trim().toLowerCase();
    const flightKey = (sp.get('flight_key') || '').trim();
    const maxStops = finite(sp.get('max_stops'));
    const origin = (sp.get('origin') || '').trim().toUpperCase();
    const destination = (sp.get('destination') || '').trim().toUpperCase();

    if (Array.isArray(cloned.data.units)) {
      cloned.data.units = cloned.data.units
        .filter((entry) => {
          const u = entry && entry.unit ? entry.unit : {};
          if (origin !== '' && String(u.origin || '').toUpperCase() !== origin) return false;
          if (destination !== '' && String(u.destination || '').toUpperCase() !== destination) return false;
          return true;
        })
        .map((entry) => {
          const flights = Array.isArray(entry.flights) ? entry.flights : [];
          const filtered = flights
            .filter((f) => {
              const id = (f && f.identity) || {};
              const sch = (f && f.schedule) || {};
              if (flightKey !== '' && String(id.flight_key || '') !== flightKey) return false;
              if (airline !== '') {
                const c = [id.airline, id.airline_name].filter(Boolean).map((s) => String(s).toLowerCase());
                if (!c.some((x) => x === airline || x.includes(airline))) return false;
              }
              if (flightNum !== '') {
                const n = [id.flight_number, (id.airline || '') + (id.flight_number || '')]
                  .filter(Boolean)
                  .map((s) => String(s).toLowerCase());
                if (!n.some((x) => x === flightNum || x.includes(flightNum))) return false;
              }
              if (maxStops !== null) {
                const st = finite(sch.stops);
                if (st === null || st > maxStops) return false;
              }
              return true;
            })
            .map((f) => {
              if (!includeGaps) f.timeline = [];
              return f;
            });
          return Object.assign({}, entry, { flights: filtered });
        })
        .filter((entry) => entry.flights.length > 0);
    }
    return jsonResponse(cloned);
  };

  /* One outbound + one return flight pinned in a trip-mode history request.
   *
   * The exported `history_unit` documents hold the cheapest combination per route pair
   * (HND / NRT), so answering a pinned request with them showed a price the chosen
   * flights never had (e.g. 9,663 for IT206 + IT701, whose own curve ends at 10,943).
   * The per-flight datasets (`history_flight`) carry every flight's own points, so the
   * pair's as-of total curve is computed here — the same pairing
   * `Store.trip_price_history(flight_number=, return_flight_number=)` performs: union of
   * both flights' capture instants, each side carried forward to at-or-before. */
  const pinnedFlightToken = (flight) => {
    const id = (flight && flight.identity) || {};
    const number = String(id.flight_number || '').replace(/\s+/g, '').toUpperCase();
    const airline = String(id.airline || '').replace(/\s+/g, '').toUpperCase();
    if (number === '') return '';
    if (airline !== '' && number.indexOf(airline) !== 0) return airline + number;
    return number;
  };

  const pinnedFindFlight = (doc, token) => {
    if (token === '') return null;
    const units = (doc && doc.data && doc.data.units) || [];
    for (const entry of units) {
      for (const flight of (entry && entry.flights) || []) {
        const id = (flight && flight.identity) || {};
        const bare = String(id.flight_number || '').replace(/\s+/g, '').toUpperCase();
        if (pinnedFlightToken(flight) === token || bare === token) {
          return { flight, unit: (entry && entry.unit) || {} };
        }
      }
    }
    return null;
  };

  const pinnedTripUnit = async (index, tripName, date, ret, outToken, retToken) => {
    if (outToken === '' || retToken === '') return null;
    const metaFile = (index.routes || {})['meta'];
    const metaDoc = metaFile ? await loadDataDoc(metaFile) : null;
    const trips = metaDoc && metaDoc.data && Array.isArray(metaDoc.data.trips) ? metaDoc.data.trips : [];
    const trip = trips.find((entry) => entry && String(entry.name || '') === tripName);
    if (!trip) return null;
    const map = (index.datasets && index.datasets.history_flight) || {};
    const outFile = map[String(trip.outbound || '') + '|' + date + '|'];
    const retFile = map[String(trip.return_leg || '') + '|' + ret + '|'];
    if (!outFile || !retFile) return null;
    const outDoc = await loadDataDoc(outFile);
    const retDoc = await loadDataDoc(retFile);
    const outHit = pinnedFindFlight(outDoc, outToken);
    const retHit = pinnedFindFlight(retDoc, retToken);
    if (!outHit || !retHit) return null;
    const at = (stamp) => {
      const ms = Date.parse(String(stamp || ''));
      return Number.isFinite(ms) ? ms : null;
    };
    const seriesOf = (hit) =>
      ((hit.flight && hit.flight.points) || [])
        .map((point) => ({
          stamp: String((point && point.captured_at) || ''),
          ms: at(point && point.captured_at),
          price: finite(point && point.price),
        }))
        .filter((point) => point.stamp !== '' && point.ms !== null && point.price !== null)
        .sort((a, b) => a.ms - b.ms || (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : 0));
    const outSeries = seriesOf(outHit);
    const retSeries = seriesOf(retHit);
    const stamps = Array.from(new Set(outSeries.map((p) => p.stamp).concat(retSeries.map((p) => p.stamp))));
    stamps.sort((a, b) => at(a) - at(b) || (a < b ? -1 : a > b ? 1 : 0));
    const points = [];
    let oi = 0;
    let ri = 0;
    let outLast = null;
    let retLast = null;
    for (const stamp of stamps) {
      const ms = at(stamp);
      while (oi < outSeries.length && outSeries[oi].ms <= ms) {
        outLast = outSeries[oi];
        oi += 1;
      }
      while (ri < retSeries.length && retSeries[ri].ms <= ms) {
        retLast = retSeries[ri];
        ri += 1;
      }
      if (outLast === null || retLast === null) continue;
      points.push({
        captured_at: stamp,
        price: outLast.price + retLast.price,
        return_price: retLast.price,
        prev_delta: null,
        from_low: null,
        total_batches: null,
      });
    }
    if (points.length === 0) return null;
    const prices = points.map((point) => point.price);
    const latest = prices[prices.length - 1];
    const first = prices[0];
    const best = Math.min.apply(null, prices);
    const prev = prices.length > 1 ? prices[prices.length - 2] : null;
    const summary = {
      samples: points.length,
      latest_price: latest,
      prev_price: prev,
      prev_delta: prev === null ? null : latest - prev,
      net_delta: latest - first,
      best_price: best,
      from_low: latest - best,
      total_batches: stamps.length,
    };
    const outUnit = outHit.unit || {};
    const retUnit = retHit.unit || {};
    return {
      ok: true,
      data: {
        mode: 'trip',
        name: tripName,
        departure_date: date,
        return_date: ret || null,
        units: [
          {
            unit: {
              leg: null,
              origin: outUnit.origin || '',
              destination: outUnit.destination || '',
              return_origin: retUnit.origin || '',
              return_destination: retUnit.destination || '',
              departure_date: date,
              return_date: ret || null,
              currency: outUnit.currency || 'TWD',
            },
            summary,
            sparkline: prices,
            points,
          },
        ],
      },
      meta: makeMeta(index),
    };
  };

  const handleHistoryUnit = async (sp, index) => {
    const mode = (sp.get('mode') || 'leg').trim();
    const name = (mode === 'trip' ? sp.get('trip') : sp.get('leg')) || '';
    const date = (sp.get('date') || '').trim();
    const ret = (sp.get('return_date') || '').trim();
    const outToken = (sp.get('flight') || '').trim().toUpperCase();
    const retToken = (sp.get('return_flight') || '').trim().toUpperCase();
    if (mode === 'trip' && (outToken !== '' || retToken !== '')) {
      const pinned = await pinnedTripUnit(index, String(name).trim(), date, ret, outToken, retToken);
      if (pinned) return jsonResponse(pinned);
      return jsonResponse({
        ok: true,
        data: { mode, name: String(name).trim(), departure_date: date, return_date: ret || null, units: [] },
        meta: makeMeta(index),
      });
    }
    const map = (index.datasets && index.datasets.history_unit) || {};
    const file =
      map[mode + '|' + name.trim() + '|' + date + '|' + ret] ||
      map[mode + '|' + name.trim() + '|' + date + '|'] ||
      null;
    if (!file) {
      return jsonResponse({
        ok: true,
        data: { mode, name: name.trim(), departure_date: date, return_date: ret || null, units: [] },
        meta: makeMeta(index),
      });
    }
    const raw = await loadDataDoc(file);
    if (!raw) {
      return jsonResponse({
        ok: true,
        data: { mode, name: name.trim(), departure_date: date, return_date: ret || null, units: [] },
        meta: makeMeta(index),
      });
    }
    return jsonResponse(raw);
  };

  window.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : (input && input.url) || '';
    let url = null;
    try {
      url = new URL(raw, window.location.href);
    } catch {
      return nativeFetch(input, init);
    }
    const at = url.pathname.indexOf(MARKER);
    if (at < 0) return nativeFetch(input, init);
    const route = url.pathname.slice(at + MARKER.length).replace(/\/+$/, '');
    /* The snapshot is read-only: the watchlist lives on the local `flightsearch web`
     * server (it writes a JSON file), never in a published page. */
    const verb = String((init && init.method) || 'GET').toUpperCase();
    if (verb !== 'GET' && verb !== 'HEAD') {
      return jsonResponse(
        {
          ok: false,
          error: {
            code: 'static_snapshot',
            message: '這份靜態快照是唯讀的；請在本機執行 flightsearch web 才能修改觀察清單。',
          },
        },
        405,
      );
    }
    const index = await loadIndex();
    const sp = url.searchParams;

    if (route === 'flights') return handleFlights(sp, index);
    if (route === 'movers') return handleMovers(sp, index);
    if (route === 'plans') return handlePlans(sp, index);
    if (route === 'report' || route === 'calendar') return handleReportOrCalendar(route, sp, index);
    if (route === 'history/flight') return handleHistoryFlight(sp, index);
    if (route === 'history/unit') return handleHistoryUnit(sp, index);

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
    const doc = await loadDataDoc(file);
    if (!doc) {
      return jsonResponse(
        {
          ok: false,
          error: { code: 'static_snapshot', message: '無法載入靜態快照檔案：' + file },
        },
        404,
      );
    }
    if (route === 'meta' && doc.data && typeof doc.data === 'object') {
      const merged = Object.assign({}, doc.data);
      if (!merged.last_commit_at && index.last_commit_at) merged.last_commit_at = index.last_commit_at;
      if (!merged.last_commit_sha && index.last_commit_sha) merged.last_commit_sha = index.last_commit_sha;
      return jsonResponse(Object.assign({}, doc, { data: merged }));
    }
    return jsonResponse(doc);
  };

  loadIndex();
})();
