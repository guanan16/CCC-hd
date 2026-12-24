# 架構分析

路徑前綴 `core/` 代表 `deps/ppsspp-wasm/`。行號對應 `UPSTREAM.md` 記錄的 commit。標示「實測」的項目見 `FEASIBILITY.md`。

## 整體結構

```
瀏覽器主執行緒
├─ Angular 外殼           wasm-page/src/app/
├─ 執行階段邏輯           wasm-page/public/ppsspp-runtime.js
└─ WebGL 2 呼叫           core/Common/GPU/OpenGL
pthread（Web Worker）
├─ 模擬 CPU、GE、HLE      core/Core、core/GPU
└─ 載入器、材質解碼、ThreadManager 工作
AudioWorklet
└─ 音訊輸出（取代 ScriptProcessor）
```

高清版透過 `patches/hd-audio.patch` 讓離線啟動的 ISO、CSO 沿用 WLAN 的模擬執行緒。主執行緒每隔約 4 ms 檢查 GL 佇列，並把 SDL 混音結果交給 AudioWorklet。沒有編入 `WASM_THREADED_ADHOC` 的核心仍採單執行緒。

首次使用新版直接啟動 ISO 或 CSO 時會將 `ForceLagSync2` 設為 False，避免每毫秒額外等待。寫入 `WebWorkerTiming = 1` 後，離線模式保留後續手動調整。平滑模式會依核心佇列調整預先送到 AudioWorklet 的資料量。診斷資料的 `mixerQueuedMs` 是本輪取樣前的估算值。比較同一場景的計數增量，`mixerUnderruns` 表示核心重播片段，`mixerOverruns` 表示核心跳過片段，`underruns` 表示瀏覽器供音不足的處理區塊數。

## 建置流程

`Makefile` 的 `wasm-release` 依序執行：

1. `scripts/build-ffmpeg-wasm.sh`：編譯內建 FFmpeg。
2. `core/Makefile` 的 `wasm-release-config`：CMake 設定（GLES2 路徑、關閉 Vulkan、mimalloc）。
3. `core/CMakeLists.txt:322-377`：Emscripten 連結參數。

重要參數：`-msimd128`、`-pthread`、`FULL_ES3`、WebGL 2 限定、初始記憶體 512 MiB、上限 4 GiB、`WASM_ENABLE_LTO=OFF`（上游回報 LTO 會讓啟動遊戲時卡死）。

## GPU 渲染流程

| 步驟 | 檔案與函式 |
|---|---|
| 建立 WebGL 2 context | `core/SDL/SDLGLGraphicsContext.cpp:314` `SDLGLGraphicsContext::Init`，只嘗試 GLES 3.0 |
| 畫布屬性 | `ppsspp-runtime.js` 的 `webglContextAttributes`：`antialias: false`、`preserveDrawingBuffer: true` |
| PSP 繪圖指令 | `core/GPU/GLES/GPU_GLES.cpp`、`DrawEngineGLES.cpp` |
| Framebuffer 管理 | `core/GPU/Common/FramebufferManagerCommon.cpp`、`core/GPU/GLES/FramebufferManagerGLES.cpp` |
| 建立 FBO | `core/Common/GPU/OpenGL/GLQueueRunner.cpp:460` `InitCreateFramebuffer`，色彩與深度都可以是 texture |
| 選出要顯示的畫面 | `FramebufferManagerCommon.cpp:1581` `CopyDisplayToOutput` |
| 後處理與輸出 | `core/GPU/Common/PresentationCommon.cpp:666` `RunPostshaderPasses`、`:895` `CopyToOutput` |
| 內部解析度 | `PresentationCommon.cpp:987` `CalculateRenderResolution`，`480 × 272 × InternalResolution` |
| 執行 GL 佇列 | `core/Common/GPU/OpenGL/GLRenderManager.cpp:134` `ThreadFrame`、`:178` `ThreadFrameAvailable` |

最終畫面在 `RunPostshaderPasses` 期間以 `Draw::Framebuffer` 存在，可直接當 texture 綁定（`PresentationCommon.cpp:645` 的 `BindFramebufferAsTexture`）。後處理全程留在 GPU。

## 後處理系統

- 定義檔：`core/assets/shaders/defaultshaders.ini`，每個 shader 一個區段。
- 解析：`core/GPU/Common/PostShader.cpp`。
- 編譯：`PresentationCommon.cpp:339` `CompilePostShader`。原始碼是 GLSL 1.x，經 glslang 與 SPIRV-Cross 轉成 GLSL ES 3.00（`core/Common/GPU/ShaderTranslation.cpp`）。
- Framebuffer 重用：`AllocateFramebuffer`（`:429`），已經是 ping-pong 作法。
- 順序：`PostShaderList` 的順序就是執行順序。唯一限制是使用前一幀的 shader 必須排最後（`PostShader.cpp:356`）。
- 參數：每幀由 `CalculatePostShaderUniforms`（`:226`）讀取設定，因此能即時調整；但**每個 shader 最多 4 個**。
- 限制：沒有自訂輸入貼圖（SMAA 的查找表、LUT 需要），中間緩衝只有 8 位元 RGBA，沒有提供深度。

## 材質替換

| 步驟 | 檔案與函式 |
|---|---|
| 讀取 `textures.ini` 或 `textures.zip` | `core/GPU/Common/TextureReplacer.cpp:115` `LoadIni` |
| 計算 hash | `:507` `ComputeHash` |
| 查找 | `:597` `FindReplacement` |
| 背景解碼 | `core/GPU/Common/ReplacedTexture.cpp:146` `Poll`，工作交給 `g_threadManager` |
| 淘汰 | `TextureReplacer.cpp:857` `Decimate`，超過 1 GB 後逐漸積極，以 4 GB 為上限估算 |
| 上傳 GPU | `core/GPU/GLES/TextureCacheGLES.cpp:221` `BuildTexture` |

核心已具備延遲載入與背景解碼。瓶頸在外殼：`wasm-page/public/texture-packs.js` 的 `restore` 會在啟動時把**所有**已安裝材質寫入記憶體檔案系統，並限制 512 MiB、20,000 個檔案。

核心支援 PNG、ZIM、DDS（BC1/2/3/7）、KTX2（ETC1S、UASTC）。`.basis` 不支援（`ReplacedTexture.cpp:326`）。

## ISO 與虛擬檔案系統

- 核心：`core/Core/FileLoaders/LocalFileLoader.cpp` 以隨機存取讀檔，`Core/FileSystems/BlockDevices.cpp:222` `ConstructBlockDevice` 處理 ISO、CSO、CHD。
- 外殼：`ppsspp-runtime.js` 的 `preloadGame` 先嘗試 WORKERFS（`mountGameFileFast`），但它需要 `FileReaderSync`，主執行緒沒有這個 API，所以實際上一定改用 MEMFS，把**整個檔案**複製到記憶體。

MEMFS 的內容是 JavaScript 的 `Uint8Array`，位於 WASM 記憶體之外，不占 4 GiB 上限。

## 存檔與持久化

- 啟動時 `loadPersistedFiles` 從 OPFS 還原到 MEMFS。
- 執行中 `persistFilesNow` 比對大小與修改時間，把有變動的檔案寫回 OPFS，每 30 秒一次，切到背景時也會執行。
- 風險：瀏覽器當掉或直接關閉時，最多會遺失約 30 秒內的進度。

## 執行緒與 CPU

- 建置時啟用 pthread 與 SIMD。
- 執行緒堆疊大小預設跟隨 `STACK_SIZE`（Emscripten `tools/link.py:466`）。
- CPU 核心使用 IR 直譯器：`core/Core/Config.cpp:172` `DefaultCpuCore`。WASM 沒有動態重新編譯。

## JavaScript 與核心的介面

核心對外只匯出成就、連線、`PPSSPP_RefreshGameBrowser`（`core/UI/NativeApp.cpp:200`）與 `PPSSPP_ToggleFullscreen`（`core/SDL/SDLMain.cpp:1657`）。**沒有**讀寫畫質設定或取得效能統計的函式，即時控制面板必須先新增這一層。
