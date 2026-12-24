![Fate/EXTRA CCC — HD Edition](docs/images/ccc-hd.png)

<p align="center">
  <a href="https://github.com/guanan16/CCC-hd/releases/tag/web-v60"><img src="docs/images/download-v60.svg" width="328" alt="下載懶人包 v60（79.28 MB）"></a>
</p>

<p align="center">
  <a href="https://github.com/guanan16/CCC-hd/releases/tag/web-v60"><img src="docs/images/textures-v15-zh-TW.svg" width="328" alt="下載繁中材質 v15（1.525 GB）"></a>
  <a href="https://github.com/guanan16/CCC-hd/releases/tag/web-v60"><img src="docs/images/textures-v15-zh-CN.svg" width="328" alt="下载简中材质 v15（1.516 GB）"></a>
</p>

<p align="center">高清材質包二選一，請直接匯入 ZIP，不用解壓縮。<br>遊戲 ISO 請自行準備。</p>

<p align="center">如果這個專案對你有幫助，歡迎到右上角點個 ⭐ Star，謝謝！</p>

<p align="center"><strong>高清材質　·　繁體中文　·　即時畫質調整</strong></p>
<p align="center">
  <a href="docs/BUILD.md">建置與啟動</a>　·　
  <a href="docs/texture-packs.md">材質包說明</a>　·　
  <a href="CHANGELOG.md">更新紀錄</a>　·　
  <a href="CREDITS.md">致謝</a>
</p>

## CCC 高清版

《Fate/EXTRA CCC》高清版是以 PPSSPP 為基礎的非官方同人專案。我們在月海原外語研究社的漢化與社群高清材質包上，加入繁體中文化、畫質調整和存檔管理，希望讓第一次接觸模擬器的玩家也能輕鬆開始遊戲。

本專案免費提供，不作商業用途。目前可下載的是 **Web 版 Windows 免安裝懶人包**，需要 Chrome 或 Edge。Windows 原生版另行開發。

### 主要特色

- **繁簡中文**　提供繁中、簡中兩套高清材質包，繁中版另含劇情文字修正。
- **高清畫面**　內部渲染解析度最高支援 16×，可依電腦效能調整。
- **即時比較**　在自製繁中選單調整銳化、抗鋸齒與色彩，左右對照效果，或按住按鈕查看原圖。
- **簡化匯入**　把遊戲、材質 ZIP 和存檔一起拖進遊戲庫，支援鍵盤與手把操作。
- **存檔管理**　支援即時存讀檔、自動備份與歷史版本還原。

> 請自行準備有權使用的遊戲與材質包。更換瀏覽器設定檔或網站位址前，請先匯出存檔。

## 致謝

感謝 Henrik Rydgård 與 PPSSPP 社群開發模擬器，感謝 root-hunter 將核心帶到瀏覽器。也謝謝月研 4 漢化團隊、菜叔，以及 pandavenom、Lunathra、user555 在中文顯示與高清材質上的工作。各自的貢獻與來源見[完整致謝](CREDITS.md)。

CCC 高清版是獨立同人專案，與 TYPE-MOON、Marvelous 及 PPSSPP 官方團隊沒有隸屬或背書關係。

[上游版本](docs/UPSTREAM.md) · [授權全文](LICENSE.TXT)

---

## Web shell and server

Web shell and local server for the PPSSPP WebAssembly build.

This repository contains:

- `wasm-page/`: Angular app, browser UI, service worker, manifest, and icons.
- `server/`: HTTPS server with COOP/COEP headers and the browser ad hoc WebSocket relay.

The emulator source and WebAssembly build outputs live in `deps/ppsspp-wasm`,
the pinned Git submodule used for reproducible checkouts and local development.
If you temporarily want to use a separate checkout, override
`WASM_ROOT=/path/to/ppsspp-wasm`.

## Accounts and server game library

Self-hosted instances can provide administrator-created accounts, per-user saves
and a shared game library that persists across browsers. See
[setup and synchronization behavior](docs/server-accounts.md).

## Checkout

Copy the HTTPS clone URL from **Code** on this repository’s GitHub page. Replace `<repository-url>` below with that URL to get the CCC HD changes.

```sh
git clone --recurse-submodules <repository-url> ccc-hd
cd ccc-hd
```

For an existing checkout:

```sh
git submodule update --init --recursive
```

Or use the Makefile wrapper:

```sh
make wasm-submodules
```

## Local Run

Install and build the Angular app:

```sh
make app-install
make app-build
```

Build PPSSPP from the active `WASM_ROOT` first:

```sh
make wasm-dev
```

Then serve it from this repository:

```sh
make serve
```

Open **https://127.0.0.1:8081/** and accept the local self-signed certificate.
The default bind address is loopback; for access from other devices use
`make serve BIND=0.0.0.0` and open the host's LAN IP in the browser.

```sh
make serve-only                         # Restart without rebuilding the UI
make serve-http                         # HTTP on localhost (no certificate)
make serve PORT=8082 ADHOC_WS_PORT=27313  # Use different web and relay ports
```

HTTP on a LAN address does not provide the secure browser context required by
WebAssembly threads. Keep HTTPS for LAN access. `HTTPS=0` also works with
`serve-only`. `PORT` sets the published web port for `server-docker-up` too.

Run these commands inside `ppsspp-web`, or use `make -C ppsspp-web serve`
from the workspace root. The `*-local` targets specifically select the separate
`../ppsspp-wasm` checkout through `LOCAL_WASM_ROOT`; this directory must exist.
For the bundled submodule use the targets without `-local`.

By default the server reads `deps/ppsspp-wasm/build-wasm/` and
`deps/ppsspp-wasm/build-wasm-release/`. Use
`WASM_ROOT=/path/to/ppsspp-wasm` if the checkout lives somewhere else.

Useful local-development shortcuts:

```sh
make wasm-status
make wasm-submodule-branch
make wasm-dev
make serve
```

To update the pinned submodule to the latest `origin/wasm`:

```sh
make wasm-submodule-update
git diff --submodule
```

To pin `ppsspp-web` to the current committed HEAD of a separate sibling
`../ppsspp-wasm` checkout, when you are using one:

```sh
make wasm-pin-local
git diff --submodule
```

Push the `ppsspp-wasm` commit before sharing the `ppsspp-web` submodule pointer,
otherwise other machines will not be able to fetch it.

## Docker

```sh
make server-docker-up
```

The Docker image builds the Angular web shell in a Node stage, then serves the
compiled static bundle from the Python server. The compose file mounts
`WASM_ROOT` read-only at `/wasm`. For the sibling local checkout:

```sh
make server-docker-up-local
```

For the public relay on Oracle with automatic HTTPS on port 443, see
[Oracle relay deployment](docs/relay-deployment.md). GitHub Actions builds and
pushes the multi-platform relay image to GHCR. The separate **Deploy relay on
Oracle** workflow runs manually; its `self-hosted` runner pulls the published
image and starts the relay and Caddy containers.

## GitHub Pages

The workflow builds the exact `deps/ppsspp-wasm` revision pinned by this
repository and verifies the checkout before compiling. Pull requests targeting
`wasm` run the same build and runtime tests and upload the Pages artifact for
review; deployment runs only for pushes and manual workflow runs.

Static packaging includes `PPSSPPSDL.worker.js` when the Emscripten build emits
a separate pthread worker. The worker participates in the build cache revision,
so changing it invalidates the matching emulator bundle.

The console dashboard opens directly in the game library. Each game has one
selectable tile; saves are grouped by game with their PSP icons and state
previews. Search, sorting and horizontal sections provide access to games, saves,
multiplayer, cloud and system settings. D-pad/left stick,
face buttons and shoulders navigate the dashboard; L3 + R3 or F1 opens it during
play. Local sessions pause in the menu and resume after a short transition;
multiplayer stays live. Animated PSP-style waves can be disabled in System.
Fullscreen is available from the header or F10 and includes the dashboard and
its dialogs. See
[console navigation](docs/console-ui.md) for mappings and browser limitations.
These improvements adapt ideas from the power8koch-alt, noreturningfromthis,
bee-san and BeezBumba forks.

Build the static Angular bundle with a relative base href, ready for GitHub
Pages, from an existing `ppsspp-wasm` release build:

```sh
make wasm-release
make app-build-pages
```

Or run the complete local pipeline in one shot:

```sh
make pages
```

The target writes the publishable app to `wasm-page/dist/ppsspp-web/`, adds
`.nojekyll`, copies `$(WASM_ROOT)/build-wasm-release/` into
`wasm-page/dist/ppsspp-web/build-wasm/`, and publishes
`$(WASM_ROOT)/assets/` under `build-wasm/assets/` when present. That output
directory is the exact static artifact uploaded by the GitHub Pages workflow.

## Stability checks

Browser builds include the bundled FFmpeg video/audio decoders. `make wasm-release`
builds those libraries before configuring the core; publishing a build configured
without FFmpeg is rejected. See [browser stability notes](docs/browser-stability.md)
for the user-report backlog, recovery tools and the device test procedure.

```sh
npm --prefix wasm-page test
bash scripts/test-ffmpeg-wasm.sh
```

## Toolchain versions

The UI uses Angular 22.2.3, Lucide 1.59.0 and TypeScript 6.0.3. TypeScript stays
on the latest Angular-compatible release: Angular 22 requires `>=6.0 <6.1`, so
TypeScript 7 is not enabled. See the [Angular compatibility table](https://angular.dev/reference/versions).

Node 24.22.0 LTS is pinned in `.nvmrc`; npm 12.2.0 is pinned in the app's
`packageManager` field. CI and the Docker UI build use the same versions.
With nvm installed, prepare the UI environment from the repository root:

```sh
nvm install
nvm use
npm install --global npm@12.2.0
npm --prefix wasm-page ci
```

Emscripten 6.0.12 is pinned in `.emscripten-version` and the CI container. To
activate it in an existing [emsdk installation](https://emscripten.org/docs/getting_started/downloads.html):

```sh
emsdk install "$(cat .emscripten-version)"
emsdk activate "$(cat .emscripten-version)"
# Source the emsdk_env.sh from that installation in the current shell.
emcc --version
```

Release builds use `-O3`, SIMD and pthreads with **LTO disabled by default**.
Game launch was reported to freeze the entire page with LTO enabled, even though
the emulator UI started successfully. Keep LTO disabled for normal builds:

```sh
make wasm-release WASM_ENABLE_LTO=OFF
```

After changing the compiler, rebuild FFmpeg and the core with the same active
SDK. Use a fresh CMake build directory if an existing cache refers to a different
checkout path or toolchain installation. Development builds also keep LTO disabled.
A successful compile or emulator UI startup does not establish game-launch
stability. Re-enabling LTO requires reproducing and resolving the reported freeze.

## Replacement textures

Import texture ZIPs or game ID folders from **Storage → Replacement textures**.
Packs persist locally per browser profile and load after restarting the emulator.
See [supported layouts, limits and storage behavior](docs/texture-packs.md).

## RetroAchievements

The Achievements tab connects to the native PPSSPP achievement engine. Rebuild
the core and shell; see [setup, gateway and validation](docs/retroachievements.md).

## Shared Sessions

Stream game audio/video to guests in the same relay room, optionally assigning remote keyboard/gamepad control without a guest game download. Setup, permissions, limitations and tests: [docs/shared-sessions.md](docs/shared-sessions.md).

## Browser multiplayer

The WSS Ad Hoc relay, configuration, protocol tests and Tekken 6 validation checklist are described in [docs/multiplayer.md](docs/multiplayer.md). Transport validation and unverified gameplay criteria are recorded separately in [docs/multiplayer-validation.md](docs/multiplayer-validation.md).
