/**
 * 繁體中文（台灣）對照表與顯示輔助函式。
 *
 * Why this file exists: the Google Flights payload is parsed by `fli`, which maps every
 * airline and airport onto ITS OWN English enums (`Airline.CI.value === 'China Airlines'`,
 * `Airport.TPE.value === 'Taiwan Taoyuan International Airport'`). The `language: "zh-TW"`
 * config value only reaches the booking URL as an `hl=` query param, so no Chinese name
 * ever arrives from the network and nothing can be "re-fetched in Chinese". The only place
 * Chinese can be produced is here, at display time.
 *
 * The database keeps its raw English values; that is deliberate — history rows stay
 * comparable across config changes and this file is the single translation layer.
 */

/** 城市名（IATA → 中文）。 */
export const CITY_NAMES = Object.freeze({
  TPE: '台北',
  TSA: '台北',
  KHH: '高雄',
  RMQ: '台中',
  NGO: '名古屋',
  NRT: '東京',
  HND: '東京',
  KIX: '大阪',
  ITM: '大阪',
  FUK: '福岡',
  CTS: '札幌',
  OKA: '沖繩',
  SDJ: '仙台',
  HIJ: '廣島',
  KMJ: '熊本',
  TAK: '高松',
  HKG: '香港',
  MFM: '澳門',
  PVG: '上海',
  SHA: '上海',
  PEK: '北京',
  CAN: '廣州',
  SZX: '深圳',
  HGH: '杭州',
  CTU: '成都',
  XMN: '廈門',
  ICN: '首爾',
  GMP: '首爾',
  PUS: '釜山',
  CJU: '濟州',
  BKK: '曼谷',
  DMK: '曼谷',
  CNX: '清邁',
  SIN: '新加坡',
  KUL: '吉隆坡',
  BKI: '亞庇',
  SGN: '胡志明市',
  HAN: '河內',
  DAD: '峴港',
  MNL: '馬尼拉',
  CEB: '宿霧',
  DPS: '峇里島',
  GUM: '關島',
  SPN: '塞班',
  LAX: '洛杉磯',
  SFO: '舊金山',
  SEA: '西雅圖',
  YVR: '溫哥華',
  JFK: '紐約',
  EWR: '紐約',
  ORD: '芝加哥',
  HNL: '檀香山',
  SYD: '雪梨',
  MEL: '墨爾本',
  BNE: '布里斯本',
  AKL: '奧克蘭',
  LHR: '倫敦',
  CDG: '巴黎',
  FRA: '法蘭克福',
  AMS: '阿姆斯特丹',
  DXB: '杜拜',
});

/** 機場全名（IATA → 中文）。 */
export const AIRPORT_NAMES = Object.freeze({
  TPE: '桃園國際機場',
  TSA: '台北松山機場',
  KHH: '高雄國際機場',
  RMQ: '台中國際機場',
  NGO: '中部國際機場',
  NRT: '成田國際機場',
  HND: '羽田機場',
  KIX: '關西國際機場',
  ITM: '伊丹機場',
  FUK: '福岡機場',
  CTS: '新千歲機場',
  OKA: '那霸機場',
  SDJ: '仙台機場',
  HIJ: '廣島機場',
  KMJ: '熊本機場',
  TAK: '高松機場',
  HKG: '香港國際機場',
  MFM: '澳門國際機場',
  PVG: '浦東國際機場',
  SHA: '虹橋國際機場',
  PEK: '首都國際機場',
  CAN: '白雲國際機場',
  SZX: '寶安國際機場',
  HGH: '蕭山國際機場',
  CTU: '天府國際機場',
  XMN: '高崎國際機場',
  ICN: '仁川國際機場',
  GMP: '金浦國際機場',
  PUS: '金海國際機場',
  CJU: '濟州國際機場',
  BKK: '蘇凡納布機場',
  DMK: '廊曼機場',
  CNX: '清邁國際機場',
  SIN: '樟宜機場',
  KUL: '吉隆坡國際機場',
  BKI: '亞庇國際機場',
  SGN: '新山一國際機場',
  HAN: '內排國際機場',
  DAD: '峴港國際機場',
  MNL: '尼諾伊阿基諾國際機場',
  CEB: '麥克坦宿霧國際機場',
  DPS: '伍拉賴國際機場',
  GUM: '安東尼奧·汪帕特國際機場',
  SPN: '塞班國際機場',
  LAX: '洛杉磯國際機場',
  SFO: '舊金山國際機場',
  SEA: '西雅圖塔科馬國際機場',
  YVR: '溫哥華國際機場',
  JFK: '甘迺迪國際機場',
  EWR: '紐華克自由國際機場',
  ORD: '歐海爾國際機場',
  HNL: '檀香山國際機場',
  SYD: '金斯福德·史密斯機場',
  MEL: '墨爾本機場',
  BNE: '布里斯本機場',
  AKL: '奧克蘭國際機場',
  LHR: '希斯洛機場',
  CDG: '戴高樂機場',
  FRA: '法蘭克福機場',
  AMS: '史基浦機場',
  DXB: '杜拜國際機場',
});

/** 航空公司（兩碼代號 → 中文名）。鍵一律大寫。 */
export const AIRLINE_NAMES = Object.freeze({
  CI: '中華航空',
  BR: '長榮航空',
  JX: '星宇航空',
  IT: '台灣虎航',
  AE: '華信航空',
  B7: '立榮航空',
  MM: '樂桃航空',
  GK: '捷星日本',
  JW: '香草航空',
  BC: '天馬航空',
  JL: '日本航空',
  NH: '全日空',
  '6J': '空之子航空',
  UO: '香港快運',
  CX: '國泰航空',
  HX: '香港航空',
  KA: '港龍航空',
  TR: '酷航',
  SQ: '新加坡航空',
  MH: '馬來西亞航空',
  AK: '亞洲航空',
  D7: '全亞洲航空',
  FD: '泰亞洲航空',
  SL: '泰獅航空',
  TG: '泰國國際航空',
  VJ: '越捷航空',
  VN: '越南航空',
  PR: '菲律賓航空',
  '5J': '宿霧太平洋航空',
  KE: '大韓航空',
  OZ: '韓亞航空',
  TW: '德威航空',
  '7C': '濟州航空',
  LJ: '真航空',
  MU: '中國東方航空',
  CA: '中國國際航空',
  CZ: '中國南方航空',
  MF: '廈門航空',
  '3U': '四川航空',
  HU: '海南航空',
  ZH: '深圳航空',
  '9C': '春秋航空',
  HO: '吉祥航空',
  GS: '天津航空',
  QF: '澳洲航空',
  NZ: '紐西蘭航空',
  UA: '聯合航空',
  AA: '美國航空',
  DL: '達美航空',
  AC: '加拿大航空',
  BA: '英國航空',
  AF: '法國航空',
  LH: '德國漢莎航空',
  KL: '荷蘭皇家航空',
  EK: '阿聯酋航空',
});

const EM_DASH = '\u2014';

function code(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

/**
 * 城市名；未知代號回傳代號本身（不要發明名字）。
 * @param {*} value
 * @returns {string}
 */
export function cityName(value) {
  const key = code(value);
  if (key === '') return '';
  return CITY_NAMES[key] || key;
}

/**
 * 機場全名；未知代號回傳代號本身。
 * @param {*} value
 * @returns {string}
 */
export function airportName(value) {
  const key = code(value);
  if (key === '') return '';
  return AIRPORT_NAMES[key] || key;
}

/**
 * `TPE 桃園國際機場` 這種帶代號的標籤；代號永遠保留，因為它就是票上印的那個。
 * @param {*} value
 * @returns {string}
 */
export function airportLabel(value) {
  const key = code(value);
  if (key === '') return '';
  const name = AIRPORT_NAMES[key];
  return name ? key + ' ' + name : key;
}

/**
 * 航空公司中文名。查不到就用資料庫原本的名字，再不就用代號 —— 寧可顯示英文單一
 * 未知名稱，也不要顯示錯誤的航空公司。
 * @param {*} airlineCode 兩碼代號（`CI`）
 * @param {*} fallbackName 資料庫的英文名（`China Airlines`）
 * @param {*} fallbackCode 沒有名字時的代號
 * @returns {string}
 */
export function airlineName(airlineCode, fallbackName, fallbackCode) {
  const key = code(airlineCode);
  if (key !== '' && AIRLINE_NAMES[key]) return AIRLINE_NAMES[key];
  if (typeof fallbackName === 'string' && fallbackName.trim() !== '') return fallbackName.trim();
  const spare = typeof fallbackCode === 'string' ? fallbackCode.trim() : '';
  return spare !== '' ? spare : EM_DASH;
}

/** 艙等（`ECONOMY` → `經濟艙`）。 */
export const CABIN_NAMES = Object.freeze({
  ECONOMY: '經濟艙',
  PREMIUM_ECONOMY: '豪華經濟艙',
  BUSINESS: '商務艙',
  FIRST: '頭等艙',
});

/**
 * 艙等中文名；未知值原樣回傳。
 * @param {*} value
 * @returns {string}
 */
export function cabinName(value) {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (key === '') return '';
  return CABIN_NAMES[key] || value;
}

/**
 * 轉機次數。`0` → 直飛；`null`/未知 → 破折號（不要當成直飛）。
 * @param {*} count
 * @returns {string}
 */
export function stopsName(count) {
  if (count === null || count === undefined || count === '') return EM_DASH;
  const n = Number(count);
  if (!Number.isFinite(n) || n < 0) return EM_DASH;
  const whole = Math.round(n);
  if (whole === 0) return '直飛';
  return '轉機 ' + whole + ' 次';
}

/**
 * 腿名（config 裡的 `outbound` / `return`）→ 中文。未知的腿名原樣顯示，因為那是使用者
 * 自己在 config 取的名字，不該被翻譯掉。
 * @param {*} value
 * @returns {string}
 */
export function legName(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (key === 'outbound') return '去程';
  if (key === 'return') return '回程';
  return key;
}

/** 買進訊號 / 新鮮度等後端 enum 的中文說明。 */
export const TERM_NAMES = Object.freeze({
  at_low: '歷史低點',
  fresh: '剛更新',
  stale: '待更新',
  typical: '常見價位',
  drop: '降價',
  gone: '已下架',
});

/**
 * 後端 enum → 中文；未知值原樣回傳。
 * @param {*} value
 * @returns {string}
 */
export function termName(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (key === '') return '';
  return TERM_NAMES[key] || value;
}


/** 行程類型（config enum `ONE_WAY` / `ROUND_TRIP`）→ 中文。 */
export const TRIP_TYPE_NAMES = Object.freeze({
  ONE_WAY: '單程',
  ROUND_TRIP: '來回',
});

/**
 * 行程類型中文名；未知值原樣回傳。
 * @param {*} value
 * @returns {string}
 */
export function tripTypeName(value) {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (key === '') return '';
  return TRIP_TYPE_NAMES[key] || value;
}

/**
 * 健檢（doctor）摘要的中文版。摘要是後端 `dbmaint.run_doctor` 產生的英文句子，CLI
 * 也在用同一份字串，所以不在伺服器端翻譯；這裡逐條對照，認不出來的就原樣顯示，
 * 絕不猜一個意思。
 *
 * @param {*} name 檢查項目名稱（`config`、`wal_size`、`run_lock`…）
 * @param {*} summary 後端英文摘要
 * @returns {string}
 */
export function doctorSummary(name, summary) {
  const text = typeof summary === 'string' ? summary.trim() : '';
  if (text === '') return EM_DASH;
  const key = typeof name === 'string' ? name.trim() : '';
  let m = null;

  if (key === 'config' || key === 'fli_adapter') {
    m = /^(\d+) leg\(s\), (\d+) trip\(s\), database (.+)$/.exec(text);
    if (m) return m[1] + ' 個航段、' + m[2] + ' 個行程，資料庫 ' + m[3];
    m = /^(\d+) leg\(s\), database (.+)$/.exec(text);
    if (m) return m[1] + ' 個航段，資料庫 ' + m[2];
    if (text === 'fli is importable: live scan/watch/probe are available') {
      return 'fli 可正常載入：即時掃描、監看與探測都能使用';
    }
  }
  if (key === 'database') {
    m = /^schema v(\d+)$/.exec(text);
    if (m) return '結構版本 v' + m[1];
    if (text === 'no database yet; run `flightsearch plan` or `scan --dry-run`') {
      return '還沒有資料庫；請先執行 `flightsearch plan` 或 `scan --dry-run`';
    }
    m = /^unreadable: (.+)$/.exec(text);
    if (m) return '無法讀取：' + m[1];
    m = /^schema v(\d+) is older than this build's v(\d+); the next command that opens it migrates it$/.exec(text);
    if (m) return '結構版本 v' + m[1] + ' 比這個版本的 v' + m[2] + ' 舊；下次開啟時會自動升級';
    m = /^schema v(\d+) is newer than this build's v(\d+) \(written by a newer build\)$/.exec(text);
    if (m) return '結構版本 v' + m[1] + ' 比這個版本的 v' + m[2] + ' 新（由較新的版本寫入）';
  }
  if (key === 'integrity') {
    if (text === 'PRAGMA quick_check ok') return 'PRAGMA quick_check 正常';
    m = /^PRAGMA quick_check failed: (.+)$/.exec(text);
    if (m) return 'PRAGMA quick_check 失敗：' + m[1];
    m = /^PRAGMA quick_check: (.+)$/.exec(text);
    if (m) return 'PRAGMA quick_check：' + m[1];
  }
  if (key === 'wal_size') {
    m = /^no -wal beside the database \((\d+) byte\(s\) in the file\)$/.exec(text);
    if (m) return '資料庫旁沒有 -wal（檔案 ' + m[1] + ' 位元組）';
    m = /^-wal is (\d+) byte\(s\) against (\d+) in the database$/.exec(text);
    if (m) return '-wal 為 ' + m[1] + ' 位元組，資料庫本體 ' + m[2] + ' 位元組';
    m = /^-wal is (\d+) byte\(s\) against (\d+) in the database \(warn above (\d+)\)$/.exec(text);
    if (m) return '-wal 為 ' + m[1] + ' 位元組，資料庫本體 ' + m[2] + ' 位元組（超過 ' + m[3] + ' 就警告）';
  }
  if (key === 'run_lock') {
    if (text === 'skipped: probe_lock=False') return '已略過：probe_lock=False';
    m = /^no lock file at (.+)$/.exec(text);
    if (m) return '沒有鎖定檔：' + m[1];
    m = /^(.+): held by another live writer$/.exec(text);
    if (m) return m[1] + '：被另一個執行中的寫入者持有';
    m = /^(.+): present but not held$/.exec(text);
    if (m) return m[1] + '：存在但沒有被持有';
    m = /^(.+): could not be probed: (.+)$/.exec(text);
    if (m) return m[1] + '：無法探測：' + m[2];
  }
  if (key === 'backoff') {
    if (text === 'no backed-off unit in a configured leg') return '已設定的航段裡沒有退避中的查詢單元';
    if (text === 'no backed-off unit in a configured leg (pre-v4 unit_state schema)') {
      return '已設定的航段裡沒有退避中的查詢單元（v4 以前的 unit_state 結構）';
    }
    m = /^(\d+) backed-off unit\(s\): (.+)$/.exec(text);
    if (m) return m[1] + ' 個退避中的查詢單元：' + m[2];
  }
  if (key === 'orphan_legs') {
    if (text === 'no orphan legs') return '沒有孤兒航段';
    m = /^(\d+) orphan leg\(s\): (.+)$/.exec(text);
    if (m) return m[1] + ' 個孤兒航段：' + m[2];
  }
  if (text === 'skipped: no database') return '已略過：沒有資料庫';
  m = /^skipped: database unreadable: (.+)$/.exec(text);
  if (m) return '已略過：資料庫無法讀取：' + m[1];
  return text;
}


/** 健檢項目名稱（後端 `key`）→ 中文標籤。未知的項目原樣顯示。 */
export const DOCTOR_CHECK_NAMES = Object.freeze({
  config: '設定檔',
  fli_adapter: 'fli 轉接層',
  database: '資料庫',
  integrity: '資料完整性',
  wal_size: 'WAL 大小',
  run_lock: '執行鎖',
  backoff: '退避狀態',
  orphan_legs: '孤兒航段',
});

/**
 * 健檢項目名稱的中文標籤。
 * @param {*} value
 * @returns {string}
 */
export function doctorCheckName(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (key === '') return EM_DASH;
  return DOCTOR_CHECK_NAMES[key] || key;
}


/** SQLite 資料表名稱 → 中文標籤（只影響顯示，SQL 與 API 仍是原表名）。 */
export const TABLE_NAMES = Object.freeze({
  observation: '觀察值',
  unit_state: '單元狀態',
  api_ledger: '額度記錄',
  run_log: '執行記錄',
  runtime_state: '執行期狀態',
  fetch_cache: '抓取快取',
});

/**
 * 資料表名中文標籤；未知表名原樣回傳。
 * @param {*} value
 * @returns {string}
 */
export function tableName(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (key === '') return '';
  return TABLE_NAMES[key] || key;
}
