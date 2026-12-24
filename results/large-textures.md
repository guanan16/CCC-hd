# 完整高清材質包實測

2026-12-22 在 Windows 11、Chrome 159、RTX 4080 SUPER 上以獨立瀏覽器設定檔測試。沿用 Phase 1 的 WASM，未套用 DDS 補丁。

## 操作

在網頁 Storage 的「材質替換」輸入 `NPJH50505`，選「匯入材質 ZIP」，指定完整包內的 `textures.zip`。等待儲存完成後重新載入頁面。每個遊戲 ID 只保留一套，完整包已含字型，不要再用字型包覆蓋。重開時須使用相同的瀏覽器設定檔、主機名稱和連接埠。

## 結果

- 實際輸入 1,438,616,216 位元組。目錄有 129,129 筆，扣除資料夾後共 128,419 個檔案，含 128,086 個 KTX2、331 個 ZIM、一個 JPG 和 textures.ini。
- 從網頁的 ZIP 輸入欄匯入，重新整理後讀取清單，確認檔案數及容量。用漢化版 ISO 啟動，10x 配置建立 4800 × 2720 紋理，設定 FXAA。標題多出 HD Remaster Seamless Edition 字樣。畫面當下為 30/30、100.0%，只代表瞬間讀值。
- 完全關閉再開啟獨立 Chrome 設定檔，遊戲庫顯示 Fate/EXTRA CCC。使用儲存的 ISO 啟動，日誌確認還原一個材質包，從 OPFS 載入遊戲並進入遊戲畫面。
- 未逐張驗證材質，未測高清版戰鬥、長時間穩定性或其他瀏覽器。測試未把遊戲、存檔和第三方素材放進 Git。

## 額外 16x 驗證

使用另一個隔離 Chrome 設定檔，在啟動前將 Graphics 的 InternalResolution 設為 16，PostShader1 設為 FXAA。重新匯入完整 ZIP 及同一份漢化版 ISO。WebGL 觀察到 5 次 7680 × 4352 紋理配置、3 個關聯的畫面緩衝區。對這些目標取樣的前 10 次繪製呼叫均回報 FRAMEBUFFER_COMPLETE，viewport 為 7680 × 4352，未觀察到 context loss。標題畫面單次讀值 30/30、100.0%。這只驗證 16x 可執行，未驗證戰鬥負載。原生選單的 UI/GameSettingsScreen.cpp 仍只列到 10x，未修改正式設定。

## 限制

`wasm-page/public/texture-packs.js` 的 inspectZip 檢查中央目錄與根目錄 textures.ini 的 CRC。其他檔案由核心讀取時解壓。限制為單卷、最多 250,000 筆、中央目錄 64 MiB、每筆解壓 128 MiB、總解壓 8 GiB，僅接受未加密的儲存或 Deflate。支援以一般 32 位元偏移量表示檔案位置的 ZIP64 計數。小包及資料夾沿用原限制。

mountZip 以唯讀虛擬檔案提供 ZIP，沿用核心 GPU/Common/TextureReplacer.cpp 對 textures.zip 的處理。每次從本機 Blob 讀 256 KiB，最多保留 128 塊。32 MiB 僅涵蓋壓縮區塊快取，不包括 ZIP 目錄、索引、解碼材質、ISO 或 GPU 記憶體。同步 Blob 讀取在快取未命中時可能造成瞬間停頓。
