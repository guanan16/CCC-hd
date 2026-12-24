# 建置、啟動與測試

## 本機高清版

Windows 上雙擊專案根目錄的 `Play-HD.cmd`。使用內建 Windows PowerShell 5.1。需要 Python 3.9 以上及安裝於 Program Files 的 Google Chrome。啟動器會在需要時啟動 127.0.0.1 的 8082 服務，並用 `%LOCALAPPDATA%\PPSSPP-Web-HD\Chrome` 獨立設定檔開啟。請保留該設定檔。8081、其他 Chrome 設定檔與無痕視窗各自擁有不同的存檔和材質庫。全新安裝需自行匯入遊戲與材質。

本機重新建置核心後，可在「設定 → 圖形 → 轉譯解析度」選到 16x PSP（7680 × 4352）。這只調整內部渲染尺寸。若出現卡頓或黑畫面，請降低倍率。舊版預編譯核心仍只列到 10x。

PSP 系統對話框（例如存檔與讀檔）遇到內建字庫缺字時，會用瀏覽器的 OffscreenCanvas 和本機字型繪製該段文字。支援範圍取決於裝置上的字型。這項功能不會修改存檔，也不影響遊戲自行繪製的字幕或材質。

## 直接啟動（使用打包版本，不需建置）

需要 Python 3.9 以上，以及 Chrome 或 Edge。

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start.ps1
```

瀏覽器會開啟 `http://127.0.0.1:8081/`。按 Ctrl+C 停止。找不到 Python 時加上 `-Python C:\路徑\python.exe`；連接埠被占用時加上 `-Port 8082`。

請一律從這個網址開啟，不要直接點 HTML 檔，否則瀏覽器不會啟用執行緒。伺服器只接受本機連線。

## 執行測試

另需 Node.js 22 以上。使用電腦上現有的瀏覽器，不會另外下載。

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
powershell -ExecutionPolicy Bypass -File scripts\test.ps1
powershell -ExecutionPolicy Bypass -File scripts\test.ps1 -Browser msedge
powershell -ExecutionPolicy Bypass -File scripts\test.ps1 -Large -SoakMinutes 30
```

結果寫入 `artifacts\baseline\<時間>\`，包含 `results.json` 與截圖。`-Large` 需要約 4 GB 可用記憶體和 4 GB 磁碟空間。測試使用臨時瀏覽器設定檔，不會碰到你平常的存檔。

## 從原始碼建置

FFmpeg 的 `configure` 需要 Unix shell，因此 Windows 上透過 Docker Desktop 或 WSL 建置，使用與上游 CI 相同的映像 `emscripten/emsdk:6.0.12`。不會安裝全域工具。

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1 -ForBuild   # 下載約 2 GB 原始碼
powershell -ExecutionPolicy Bypass -File scripts\build.ps1
```

使用 WSL 時，發行版內需先有 `cmake`、`ninja-build`、`make`、`python3`。Linux 可直接執行 `scripts/hd/build.sh`。

## 驗證狀態

| 項目 | 狀態 |
|---|---|
| `scripts/hd/build.sh`（Linux） | 已執行成功 |
| 四個 `.ps1` 的語法 | PowerShell 7.7.1 解析無錯誤 |
| `setup.ps1`、`build.ps1`、`start.ps1`、`test.ps1` 在 Linux 的 PowerShell 7 | 已執行成功 |
| 在 Windows 11、Windows PowerShell 5.1 | **尚未驗證** |
| `setup.ps1 -ForBuild`、Docker 與 WSL 路徑 | **尚未驗證** |
| Edge、Firefox | **尚未驗證** |

## 已知事項

- 首次編譯在 4 核心雲端機器約 5 分鐘。
- 若 `github.com` 的壓縮檔下載被擋，可設定 `EMCC_LOCAL_PORTS=sdl2=<SDL 2.32.10 原始碼路徑>`。本次雲端建置就是這樣做的。
