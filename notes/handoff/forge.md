# 料件工坊（Part Forge）交接

寫的檔案：`src/core/partSchema.ts`、`src/core/partImport.ts`、`src/core/partAI.ts`、`src/ui/PartForge.tsx`、`src/ui/forge.css`、
`test/partSchema.test.ts`、`test/partImport.test.ts`、`test/partAI.test.ts`。其他檔案都沒動。

驗證：`npx tsc --noEmit` 乾淨；`npx vitest run --dir test part` 三個檔、84 項全過。
介面在 `http://forge.localhost:5190` 用主控台臨時掛上元件試過：複製伺服 → 預覽與檢查 → 清空一格會擋存檔 → 存檔；貼規格文字 → 找數值 → 建立；AI 頁沒有金鑰不能送出。主控台沒有錯誤。

## 零件 JSON 是什麼

`PartSpecJson`（partSchema.ts）：純資料的零件型號。外形用 box/cyl/sphere/capsule/prism/machined/mesh，數值可以是數字或安全算式
（`0.5 * d.h`、`s.rotorInertia * s.ratio ^ 2`；自己的剖析器，沒有 eval）。每筆規格都有 value/unit/grade/source/date。

- `validatePart(raw)`：格式、單位、合理範圍，中文錯誤訊息；錯誤不能存，警告只提醒。待補（null）是錯誤。
- `compilePart(json)`：變成 `PartType`，compile.ts / sim.ts / circuit.ts 不用改。
- `exportPart(key, TYPES[key])`：現有零件轉 JSON。轉不了的（引擎 gx200/toyota25、齒輪、ESP32、萬向滾珠輪、沒附模型的 STL）會列原因。
- `installParts(list, TYPES, builtIn)`：通過檢查的才登錄，不覆蓋內建型號。
- 自訂零件的 id 一律 `u_` 開頭（`/^u_[a-z0-9_]{1,40}$/i`），不會撞到內建型號。

## 主線程要接的地方

### 1. 登錄型號（一定要在 sanitizeDoc 之前）

`sanitizeDoc` 會丟掉 `TYPES` 裡沒有的零件，所以讀檔時要先登錄：

```ts
import { installParts, partMeshes } from './partSchema.ts';
const BUILT_IN = new Set(Object.keys(TYPES)); // 程式啟動時記一次
installParts(raw.partTypes ?? [], TYPES, BUILT_IN); // 在 sanitizeDoc 處理 parts 之前
```

### 2. Doc 加欄位（建議）

```ts
interface Doc { /* … */ partTypes?: PartSpecJson[] }
```

- 放進機器人時把零件 JSON 複製一份進 `doc.partTypes`，檔案自己帶著用到的自訂零件，分享給別人也打得開。
- `toJson`：照存。`fromJson/sanitizeDoc`：逐個 `validatePart`，壞的丟掉並加進讀檔提示；再 `installParts`。
- 零件 JSON 裡的 STL 模型存在 `json.meshes`（base64）；放進機器人時要 `Object.assign(doc.meshes, partMeshes(json))`，
  鍵是 `meshKeyOf(id, mesh)` = `forge_<id>_<mesh>`。
- 同一個 id 的零件更新後，doc 裡那份要不要跟著換由你決定（建議：不自動換，在零件旁提示「我的零件有較新的版本」）。

### 3. 「我的零件」存在瀏覽器

PartForge.tsx 附了 `loadForgeParts()`、`saveForgePart(j)`、`deleteForgePart(id)`，用獨立的 IndexedDB `robotbench-forge`（store `parts`），
不動 store.ts 的資料庫版本。啟動時 `loadForgeParts()` → `installParts(parts, TYPES, BUILT_IN)`。

### 4. 掛上元件

```tsx
<PartForge
  mine={forgeParts}
  change={(f, tag) => setForgeParts((l) => { const n = f(l); /* 比對後 saveForgePart / deleteForgePart，再 installParts */ return n; })}
  place={(j) => { installParts([j], TYPES, BUILT_IN); change((d) => ({ ...d, partTypes: [...(d.partTypes ?? []).filter((x) => x.id !== j.id), j], meshes: { ...d.meshes, ...partMeshes(j) } }), '放入自訂零件'); start(j.id); }}
  close={() => setForgeOpen(false)}
/>
```

`ForgeChange` 跟 Inspector 的 `Change` 同一種寫法（傳入更新函式與描述），只是對象是零件清單。元件本身是全螢幕對話框（`pf-` 類別），Esc 或點背景關閉。

- 工具列：建議在「檔案」旁加一個按鈕，圖示 `catMine`，文字「料件工坊」。
- 零件庫「我的」分頁：列出 `forgeParts`（`PartIcon type={j.id}` 會落到 generic 圖示；可以用 `j.device` 查 `DEVICE_ICON`），最後放一個「＋ 料件工坊」入口。
- 零件 Inspector：自訂零件可以加「在料件工坊編輯」按鈕。

## AI 生成

- 照 claude-api 技能：模型 `claude-opus-5-5`、`thinking: adaptive`、`effort: medium`、結構化輸出（`output_config.format` json_schema，所有物件 `additionalProperties: false`）、
  開 server-side fallback（beta `server-side-fallback-2026-07-01`、`fallbacks: "default"`）、`anthropic-version: 2026-10-21`。
  這個模型不接受強制 tool_choice，所以用結構化輸出而不是工具呼叫。
- **專案沒有 `@anthropic-ai/sdk`**，又不能改 package.json，所以 partAI.ts 用 `fetch` 直接打 `https://api.anthropic.com/v1/messages`，
  錯誤（401/403/404/413/429/5xx/529）自己翻成中文，429 與 5xx 依 `retry-after` 最多重試 2 次。
  若使用者同意裝 SDK（`npm i @anthropic-ai/sdk`），建議改成 `new Anthropic({ apiKey, dangerouslyAllowBrowser: true }).messages.create(...)`，用 SDK 的型別與例外類別。
- 使用者附網址時才開 `web_fetch_20260318`，`allowed_domains` 只放那些網址的網域，`max_uses` = 網址數。
- 回覆檢查（`parseAIResponse`）：欄位一個不能多、一個不能少；拒絕／截斷／暫停都不收；任何欄位出現注入字樣（忽略指示、系統提示、網頁標籤、
  javascript:、金鑰、不是使用者給的網址……）整份不收；每筆數值的原文要在使用者給的資料裡、原文裡要有這個數字，否則改成待補；
  單位照原文由程式換算（AI 不准自己換算）。
- 等級：一律 D、來源「AI 生成，未對照規格書」（`forceAIGrade`）；validatePart 也擋「AI 生成」來源不是 D 的情況。
  使用者在規格表按「對照規格書」填網址或文件名稱與數值（`upgradeParam`）才變 B。
- 測試全部用模擬 fetch，沒有呼叫真的 API，也沒有使用任何金鑰。

### 金鑰保存與風險（介面上也有寫）

- 金鑰由使用者在介面輸入。預設只放在記憶體；勾「記在這台電腦的瀏覽器」才存 `localStorage['robotbench.forge.anthropicKey']`。可隨時清除。
- 風險：localStorage 是明文；同一個瀏覽器設定檔的人、瀏覽器外掛、這個網站上若有 XSS 都讀得到。從瀏覽器直接呼叫要送
  `anthropic-dangerous-direct-browser-access: true`，代表金鑰就在頁面裡——只適合本機自用。要給別人用的版本應該改成伺服器端代呼叫。
- 費用記在使用者的 Anthropic Console 帳號（跟 claude.ai 訂閱分開）。介面送出前顯示估計（約幾美分）、送出的全文與「不會送出」的清單，
  並要勾「我了解會計費」才能送。

## 限制

- 引擎、ESP32、齒輪（節圓）、萬向滾珠輪、`regulator` 的熱通道等行為寫死在程式裡依型號鍵判斷，資料零件做不出來；`DATA_DEVICES` 列出可用的 device。
- strength.ts 的強度表只認內建結構件的鍵，自訂結構件不會出現在強度檢查（建議之後改成看形狀或 `group === '結構'`）。
- 匯出時非線性的數值（輪胎、油箱、部分加工板外形、軸承「限位」選項）會凍結成定值並在 notes 說明，改設計尺寸後不會跟著變。
- 規則式擷取只認常見英文／中文寫法（電壓、電流、扭力、轉速、s/60°、重量、尺寸 L×W×H、減速比、編碼器）；認不出的要手填。
- 範本外形是方塊或圓柱；要精確外形請用 STL 或在 JSON 編輯區改 shapes。
- web_fetch 抓回 PDF 時本機無法核對原文，只加警告（仍是 D 級）。
- 3D 預覽暫時把零件登錄成 `__forge_preview` 再立刻拿掉（同步完成）。
