# 航班票價台 — 靜態快照

桃園 → 名古屋（進）／東京 → 桃園（出）這條開口行程的票價快照，每趟 8 晚、週六去、隔週日回。
頁面就是 [flight-search](https://github.com/ycmm52/flight-search) 的唯讀 WebUI 原封不動搬過來，
差別只在 `/api/v1/*` 的請求改由 `data/*.json` 回答。

- 線上瀏覽：<https://ycmm52.github.io/flight-search-web/>
- 產生指令：`flightsearch export --site site`（在 flight-search repo 內執行）
- 更新時機：本機 launchd 每次抓完價、寫入 SQLite 之後自動重建並推上這個 repo
- 資料來源：Google Flights（透過 [fli](https://github.com/punitarani/fli)），價格為新台幣

## 完整離線靜態快照

本頁雖是靜態檔案（不需後端伺服器），但匯出器已完整收錄所有航班資料、各週末時段的去回候選班機、各航段／日期的單班價格歷史（含掃描缺口）與開口行程拆解，`static-snapshot.js` 會在瀏覽器端即時處理查詢參數，因此：

- 支援：概覽（含開口行程時刻與訂票連結、漲跌區間切換）、行程方案展開選班機與自由搭配、搜尋航班的完整篩選／排序／分頁／收藏與並排比較、任一班次的詳細抽屜與歷史曲線、矩陣／日曆切換開口行程或單一航段、價格歷史（依航班／開口行程）與系統狀態。
- 資料不會即時向 Google 抓取；頂部列會顯示「靜態快照」與最近一次本機抓取時間。

## 檔案結構

```
index.html             # 外殼（/static/ 已改寫成相對路徑）
app.js api.js ...      # 與本機 WebUI 相同的模組
static-snapshot.js     # 瀏覽器端查詢執行層（攔截 /api/v1/* 並按需載入 data/）
data/index.json        # 端點／資料集索引 + 資料時間
data/flights-all.json  # 全部曾觀察到的航班（供搜尋、篩選、比較、漲跌計算）
data/plans/            # 各方案與每個週末時段的完整去回候選班機明細
data/history/          # 依 (航段, 日期) 與開口行程分檔的價格歷史
data/report/ calendar/ # 各航段與開口行程的矩陣與日曆資料
data/*.json            # 各端點預設快照（已移除本機絕對路徑）
```

`.nojekyll` 讓 GitHub Pages 直接原樣提供檔案，不做 Jekyll 處理。
