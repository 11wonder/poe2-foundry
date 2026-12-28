# P2F 繁體中文

在頂部按「繁」即可切換。網址可使用 `?lang=tw` 或 `?lang=zh-TW`。本機 MCP 啟動參數為 `python3 mcp_server.py --lang tw`，也可設定 `P2F_LANG=tw`。已開啟的 MCP 工作階段會繼續使用啟動時的語言。

## 資料來源

- [流亡 2 編年史](https://poe2db.tw/tw/)的繁中詞綴、技能提示、傳奇、基底、液態情感等資料，以分類、英文網址識別碼或節點編號對應。共用既有圖片及天賦樹座標。
- 既有簡中快照提供資料結構、等級表、部分補充效果、掉落與怪物詳細資料。這些欄位透過 OpenCC 轉為繁體。繁中版與舊快照抓取時間不同，詞綴數量可能有差異。
- `output/tw/fallback.json` 記錄合併時找不到相同識別碼的項目。此表不包含所有由簡中轉換的欄位。異界天賦 15391 的繁中來源只有佔位名稱且沒有屬性，目前保留舊快照資料。
- 角色卡以原始 ID 儲存。切換語言只更換顯示文字，未能可靠配對的裝備詞綴會保留簡中原文。玩家筆記、對話和自訂規則不自動翻譯。簡繁共用中文自訂規則。
- 跨語言名稱搜尋支援技能、傳奇、基底與天賦。詞綴全文請使用所選語言的遊戲用詞。

## 維護

執行 P2F 不需要額外安裝套件。重新建置資料時需有 curl 和 Python 建置環境。在專案根目錄執行以下指令。

```sh
python3 -m venv cache/tw-build-env
cache/tw-build-env/bin/python -m pip install opencc-python-reimplemented beautifulsoup4
cache/tw-build-env/bin/python scrape_poe2db_tw.py
python3 -m unittest tests.test_traditional_chinese
```

預設沿用快取並補抓缺頁。`--refresh` 會保留舊快取，再重新下載頁面。`--build` 用於快取完整時重新產生資料，缺頁時會嘗試下載。切換遊戲版本時，先同步簡中、英文快照及天賦原始檔，並核對建置程式內的樹版本。建置後重新啟動本機服務，以載入新資料。
