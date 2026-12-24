# CCC 高清版 ｜ 致謝與素材出處

[回到專案首頁](README.md)

## 遊戲、漢化與高清材質

感謝 **TYPE-MOON 與 Marvelous** 帶來《Fate/EXTRA CCC》。遊戲名稱、標誌、角色、劇情、影像與音樂的權利由各自權利人持有。

我們以月研 4 漢化版為主要測試版本。以下依月研 4 高清包隨附的《高清包使用说明(必看)》整理，保留參與者原署名。

| 參與者 | 貢獻 |
|---|---|
| 月研 4 漢化團隊 | 中文在地化，以及適用於漢化版的高清資源整合 |
| 菜叔 | 製作中文高清字型圖片 |
| pandavenom、Lunathra、user555 | 製作英文版高清材質包，月研 4 高清包沿用了其中的材質 |

本專案的繁中化工作延續上述成果。這裡列出相容性測試與素材來源，不代表原遊戲、漢化或高清素材可隨專案自由散布。

## 模擬器與網頁版

- **Henrik Rydgård 與 [PPSSPP 貢獻者](https://github.com/hrydgard/ppsspp)** 開發了 PSP 模擬器核心，提供圖形渲染、音訊、輸入、材質替換與存讀檔能力。
- **root-hunter 與上游貢獻者** 維護 [ppsspp-wasm](https://github.com/root-hunter/ppsspp-wasm) 和 [ppsspp-web](https://github.com/root-hunter/ppsspp-web)，提供 WebAssembly 移植、網頁介面與本機服務。所用版本見[上游紀錄](docs/UPSTREAM.md)。
- **[Angular](https://angular.dev/) 與 [Lucide](https://lucide.dev/)** 提供網頁框架與介面圖示。其他前端依賴見[套件清單](wasm-page/package.json)。

## 畫質效果與圖像

首頁橫幅以《Fate/EXTRA CCC》標題畫面截圖為底稿，使用 AI 重新構圖並加入「HD Edition」副標。原作標誌與美術的權利歸原權利人所有。

| 項目 | 來源與修改 |
|---|---|
| CAS 銳化 | AMD [FidelityFX CAS](https://github.com/GPUOpen-Effects/FidelityFX-CAS) 的無縮放濾鏡，移植至 GLSL ES。保留 AMD 版權及 MIT 授權聲明。 |
| FXAA 抗鋸齒 | 改寫自 PPSSPP 的 `assets/shaders/fxaa.fsh`，源於 NVIDIA 的 FXAA 技術。加入平坦區域提前結束運算及強度調整。 |
| PSP-3000 照片 | [Evan-Amos／Wikimedia Commons](https://commons.wikimedia.org/wiki/File:PSP-3000-Silver.png)。縮至 1200 像素寬並轉為 WebP，衍生圖片沿用 [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)。 |
| PPSSPP 圖示 | 取自 PPSSPP 上游圖示，縮至 96 像素，用於辨識模擬器。 |

程式內的聲明見 [image-effects.js](wasm-page/public/image-effects.js)，圖片原始連結見[圖片出處](wasm-page/public/images/CREDITS.md)。

## 授權與署名

本專案保留 [GPL 第 2 版全文與 PSPSDK 聲明](LICENSE.TXT)。各上游元件、第三方函式庫及圖片沿用各自的授權與署名。感謝所有回報繁中錯字、畫面異常、音訊中斷與存檔問題的測試者。

如需更正署名，請在專案 Issues 提供對應項目與公開來源，無須附上遊戲檔案或私人存檔。
