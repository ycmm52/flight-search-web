# 航班票價台 — 靜態快照

桃園 → 名古屋（進）／東京 → 桃園（出）這條開口行程的票價快照，每趟 8 晚、週六去、隔週日回。
頁面就是 [flight-search](https://github.com/ycmm52/flight-search) 的唯讀 WebUI 原封不動搬過來，
差別只在 `/api/v1/*` 的請求改由 `data/*.json` 回答。

- 線上瀏覽：<https://ycmm52.github.io/flight-search-web/>
- 產生指令：`flightsearch export --site site`（在 flight-search repo 內執行）
- 更新時機：本機 launchd 每次抓完價、寫入 SQLite 之後自動重建並推上這個 repo
- 資料來源：Google Flights（透過 [fli](https://github.com/punitarani/fli)），價格為新台幣

## 這是快照，不是服務

每個端點無論帶什麼查詢字串，都回同一份預先產生的 JSON，所以：

- 看得到：概覽、行程方案的 8 個週末、全部曾觀察到的航班、矩陣／月曆、價格歷史、系統狀態
- 看不到：篩選、分頁、單一班次的明細抽屜、任何需要即時查詢的互動

要那些功能請在本機跑 `flightsearch web`。頁面左下角會標示快照的產生時間。

## 檔案結構

```
index.html             # 外殼（/static/ 已改寫成相對路徑）
app.js api.js ...      # 與本機 WebUI 相同的模組
static-snapshot.js     # 把 fetch 導到 data/ 的攔截層 + 快照標示
data/index.json        # 端點 → 檔名對照 + 產生時間
data/*.json            # 各端點的預設文件（已移除本機絕對路徑）
```

`.nojekyll` 讓 GitHub Pages 直接原樣提供檔案，不做 Jekyll 處理。
