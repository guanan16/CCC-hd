# CCC 多人教室效能基準

2026-12-23，Windows Chrome，獨立測試設定檔與存檔副本，8397。使用者確認已進入多人教室後，連續取三段各 10 秒。三段同一次遊戲，沒有重啟。

- 網頁工作樹基於 e23e638，沿用本機 dist。核心按 83ea075 的建置腳本套用 speed-v1 和存讀檔修補，連結加入 `--profiling-funcs`，未套部分 JIT。測試 WASM SHA-256 為 `6ae605783bb78308c8b55d76a5a836eb600d0a029f4acc7efea425d505c2dfbf`。
- NPJH50505，繁中 v14 ZIP 共 136,713 項，確認取代紋理開啟，未計算命中率。16×，觀察到 7680 × 4352 FBO，FXAA，音訊 2048 樣本。
- 提交率只計算畫到 canvas 的主迴圈次數，不能直接代表遊戲 FPS。排隊值每 100 ms 抽樣，不含實體裝置延遲。

| 輪次 | 提交/秒 | 提交間隔 P95 ms | FlushSync 秒 | IR 占活躍／全部時間 | readPixels 次數 | 核心缺音 | 軟體排隊 P50／P95 ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1 | 20.5 | 58.20 | 8.825 | 63.6%／7.6% | 1194 | 32 | 134.6／183.9 |
| 2 | 18.1 | 68.17 | 8.835 | 63.8%／7.5% | 1105 | 41 | 131.9／181.0 |
| 3 | 18.2 | 63.29 | 8.797 | 63.5%／7.9% | 1110 | 41 | 131.0／177.9 |

三段瀏覽器缺音、核心跳音、getBufferSubData 都為零。WASM heap 各段起訖為 1481.125 MiB。缺音是回退計數，未量測實際爆音次數。另有一筆未定位的 HTTP 404，未確認與效能的關聯。

主要等待堆疊為 GPUCommon::DoBlockTransfer → ReadFramebufferToMemory → ReadbackFramebuffer → CopyFramebufferToMemory → GLRenderManager::FlushSync。這包含主執行緒排程與繪圖等待，無法全部歸因於 GPU 運算。另一次關閉 CPU 取樣的 10 秒觀察，1101 次讀回全為 64×32，readPixels 呼叫合計約 2.92 秒。這段未重新確認場景，不能直接和前三段相減。

先擱置 JIT。下一輪按來源緩衝區、目的位址和同幀次序檢查 ChooseReadbackMode 回退原因。不可假設同尺寸讀回可共用舊資料。保留角色背景、轉場和存讀檔畫面的正確性。戰鬥及長時間穩定性未驗證。

## 重測

使用獨立的含函式名稱核心。依現有建置流程準備網頁、Homebrew 和 Playwright，設定 WASM_ROOT 指向含 build-wasm-release 的目錄。

- `node --test tests/baseline/worker-profile.test.mjs` 驗證等待與直譯器自身時間沒有重複計算。
- `node tests/baseline/run.mjs --only worker-profile` 僅跑自製 ISO，檢查收集器，原始資料在 artifacts/baseline 時戳子目錄的 worker.json。
- CCC 用 tests/baseline/lib.mjs 的 launch 與 boot 建立隔離頁面，預先匯入材質及存檔副本後用 keep 選項保留。進入同一教室對話、放開快轉鍵後，對該 page 依序執行三次 worker-profile.mjs 的 capture(page, 10)。確認 visible、worker、FBO、音訊計數和 IR 執行緒。原始追蹤只留本機，這次是 artifacts/baseline/room1.json 到 room3.json。

## 第一階段改動與對照

同日，8398，沿用上面的畫質、v14 和音訊設定。在含 speed-v1、存檔畫面修補及函式名稱的隔離核心測試。沒有開 JIT，沒有跳幀或降解析度。

教室抽樣看到同一來源在一次翻頁內傳往五個不同目的位址。ChooseReadbackMode 在同幀重複讀取時會重設計數，這些傳輸無法穩定達成連續三次跨幀條件。沒有證據能保證內容相同，保留原有資料讀回與順序。

改動限於執行緒版 ISO／CSO 的 64×32 同步色彩讀回。工作進入佇列後通知主執行緒，讓它能在下次 4 ms 輪詢前處理。原有定時器保留。同步完成會清除待處理指標，遲到的通知不持有渲染物件。暫停時不主動執行。

### 同一視窗交替測試

每段先等 1 秒再取樣 10 秒。關閉組保留訊息投遞但略過提早處理。起初 on1、off1 另含 256×128 讀回且讀回數變化大，未列入統計。以下每次畫面提交均約有 5.1 次 64×32 讀回，無其他尺寸。

| 記錄 | 提交/秒 | 間隔 P95 ms | 同步等待秒 | 讀回次數 | 核心缺音 | 排隊 P50 ms |
|---|---:|---:|---:|---:|---:|---:|
| off2 | 26.9 | 48.89 | 8.261 | 1378 | 10 | 159 |
| on2 | 30.1 | 37.25 | 1.566 | 1534 | 0 | 173 |
| off3 | 23.0 | 55.16 | 8.584 | 1173 | 24 | 143 |
| on3 | 30.1 | 37.59 | 1.472 | 1534 | 0 | 182 |
| off4 | 20.6 | 57.31 | 8.660 | 1055 | 32 | 123 |
| on4 | 30.0 | 37.27 | 1.487 | 1534 | 0 | 229 |

使用者確認開啟時為 30/30，畫面正常。同步等待中位數降約 83%。六段均無瀏覽器缺音、核心跳音或 WebGL context lost。軟體音訊排隊中位數從 143 增至 182 ms，仍需另行調校。沒有量測實體延遲。測試時曾記錄 HTTP 404，未確認來源。

### 完成版及限制

教室量測版記錄來源和目的位址，並在通知前後呼叫測量鉤子。完成版移除位址記錄，改用 MainLoop.runIter 執行完整畫質面板和測量鉤子。後者只以自製 ISO 驗證，尚未重跑 CCC。戰鬥、長時間遊玩與其他遊戲待驗。未安裝到 8082。

在本機 worktree 設定 WASM_ROOT 指向 runtime/phase1。完成版 WASM SHA-256 為 3d2b91ab8606ef4b1294b8d08db2bdbbb986f2392037336306a30ce365cde008。

- node tests/baseline/run.mjs --only readback-wake,worker-profile,homebrew-cso,audio-disc,texture-replacement
- node tests/baseline/image-panel.mjs effects,core

readback-wake 以自製 ISO 在 16× FXAA 檢查通知順序、暫停及非光碟路徑。worker-profile 需帶函式名稱的核心，測試中有一次核心缺音。core 設定測試曾在音量切換逾時，修正面板讀取舊值後以新舊核心分別重測通過。
