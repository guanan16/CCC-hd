# 上游來源與授權

查證日期：2026-12-22。所有 commit 由 `git ls-remote` 或 clone 後的 `git log` 取得。

## 本專案採用的版本

| 元件 | 來源 | Commit | 說明 |
|---|---|---|---|
| 網頁外殼 | [root-hunter/ppsspp-web](https://github.com/root-hunter/ppsspp-web) `wasm` 分支 | `ea176fd67a0a46c5ff4a1e20fde27cde4268e2a5`（2026-11-08） | 預設分支就是 `wasm` |
| WASM 核心 | [root-hunter/ppsspp-wasm](https://github.com/root-hunter/ppsspp-wasm) `wasm` 分支 | `4d0564bc687b86d2f88e132d79ea118e290b004b`（2026-11-08） | 由上面的 repo 以 submodule 釘選，不是「備用來源」而是必要元件 |
| Emscripten | 6.0.12（`.emscripten-version`，與上游 CI 相同） | `5488e0871d46d19a3209988190fa6a653126256f` | |
| SDL2 | Emscripten port 2.32.10 | `5d249570393f7a37e037abf22cd6012a4cc56a71` | |

## 與官方 PPSSPP 的差異

- 分岔點：官方 `4fb74aa5a90c8eaededa5ad6883683e6a4271ef0`（2026-05-17，v1.20.4 之後 12 個 commit）。
- 核心 fork 領先 74 個 commit，改動 41 個檔案。繪圖相關集中在 `Common/GPU/OpenGL/`、`SDL/SDLMain.cpp`、`SDL/SDLGLGraphicsContext.cpp`。
- 核心 fork 落後官方 `161d8cfd7f0f7b5327a786b1db1f9cd28ab36866`（2026-12-22）共 6251 個 commit（first-parent 計 1349 個）。官方已發布 v2.0 與 v2.0.1（2026-12-16）。
- 官方在分岔後改寫了 `PresentationCommon.cpp`、`TextureReplacer.cpp`、`ReplacedTexture.cpp`、`SDLMain.cpp`，正是本專案最需要修改的檔案。越晚合併，衝突越大。

## 參考專案狀態與授權

| 專案 | HEAD | 最後更新 | 授權 | 能否用於本專案 |
|---|---|---|---|---|
| hrydgard/ppsspp | `161d8cfd` | 2026-12-22 | GPL 2.0 以上 | 可以，本專案整體因此必須是 GPL |
| crosire/reshade | `5810f2f2` | 2026-12-20 | BSD 3-Clause | 只作設計參考 |
| crosire/reshade-shaders（`slim`） | `fd002217` | 2026-09-24 | 每個檔案不同 | 逐檔判斷，見下方 |
| bloc97/Anime4K | `7684e958` | 2024-04-26 | MIT | 可以，需保留聲明 |
| iryoku/smaa | `71c806a8` | 2013-11-06 | MIT 類型 | 可以，需保留聲明 |
| GPUOpen-Effects/FidelityFX-CAS | `9fabcc9a` | 2021-07-13 | MIT | 可以，需保留聲明 |
| emscripten-core/emscripten | `973fbad9` | 持續維護 | MIT / NCSA | 工具鏈 |

`reshade-shaders` 的 `Deband.fx` 帶有 MIT 條款，`ReShade.fxh` 標示 CC0-1.0。`LUT.fx` 只有著作權聲明，沒有授權條款，**不可複製**，LUT 效果要自行撰寫。

測試用 Homebrew 來自核心的 `pspautotests` submodule，其 `LICENSE.txt` 尚未填寫授權。本機測試沒有問題，若日後要公開發布，請不要附上這些檔案。

## 本專案對上游的改動

核心原始碼**沒有修改**，submodule 維持在釘選的 commit。

| 改動 | 位置 | 原因 |
|---|---|---|
| 連結參數 `STACK_SIZE` 由 64 KiB 改為 1 MiB | `scripts/hd/build.sh` | 上游開啟任何後處理都會卡死，見 `FEASIBILITY.md` |
| 固定 MIME 類型的啟動器 | `scripts/hd/serve.py` | Windows 登錄檔可能把 `.js` 對應成 `text/plain` |
| 提案補丁：啟用 S3TC / BPTC 壓縮材質 | `patches/proposed/0001-webgl-detect-s3tc-bptc.patch` | 已驗證 DXT1 有效，尚未套用 |

## 合併上游的方式

1. 核心修改一律先放在 `patches/`，不直接改 submodule。
2. 網頁功能放在新檔案，減少改動 6478 行的 `ppsspp-runtime.js`。
3. 更新 submodule 後重跑 `scripts/test.ps1`，再更新本檔的 commit。
