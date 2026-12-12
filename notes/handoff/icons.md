# 圖示與介面規劃交接（2026-12-11）

新檔案，沒有改任何既有檔案：

- `src/ui/icons.tsx`：130 個 inline SVG 圖示、對照表、元件（自己 import `icons.css`）
- `src/ui/icons.css`：`.ico`、`.with-ico`、`.ico-btn`、判讀顏色 `.tone-*`、來源徽章 `.grade-badge`
- `test/icons.test.ts`：192 項
- `notes/uiux/plan.md`：整體介面規劃（流程、版面、用語表、快速鍵、優先順序）
- `notes/uiux/icons.html`：圖示總覽，直接用瀏覽器開；`node notes/uiux/make-icons-html.mjs` 重新產生（不啟動伺服器）

驗證：`npx tsc --noEmit` 通過；`npx vitest run --dir test icons` 192 項通過。總覽頁在瀏覽器裡逐一放大看過。**圖示還沒有放進任何畫面**，下面是要放的位置。

## API

```tsx
import { Icon, PartIcon, ToneIcon, GradeBadge, iconFor, toneOf, MODE_ICON, TOOL_ICON, GROUP_ICON } from './icons.tsx';

<Icon name="mate" />                         // 預設 18 px，aria-label 與 <title> 是中文標籤
<Icon name="mate" decorative />              // 旁邊已有同樣文字：螢幕閱讀器略過，滑過仍有提示
<Icon name="remove" label="刪除 3 個零件" />  // 換標籤
<PartIcon type={part.type} />                // 零件型號 → 圖示，標籤是零件名稱
<ToneIcon tone={toneOf(f.level)} />          // 判讀：good／warn／bad／info，形狀和顏色都不同
<GradeBadge grade="D" words />               // 來源徽章：圖示＋字母＋「假設」
iconFor('sts3215')   // 'busServo'；也接受分類名稱：iconFor('電源') → 'catPower'；查不到 → 'generic'
```

- `iconFor` 的順序：`TYPE_ICON`（型號）→ `GROUP_ICON`（分類名稱）→ `DEVICE_ICON`（裝置種類）→ 外形（`poly`、`mesh`）→ 零件的分類。新零件不用改 `icons.tsx` 也有圖示；要專屬圖示再加進 `TYPE_ICON`。
- `GROUP_ICON` 與 `DEVICE_ICON` 的型別是 `Record<Group, …>`／`Record<DeviceKind, …>`：`types.ts` 加了新分類或裝置種類，`tsc` 會要求補圖示。
- `toneOf()` 把 `checks.ts` 的 `bad／warn／info`、`insight.ts` 的 `good／watch／bad`、表格的 `ok: boolean` 統一成四種。
- 加工板 `machined`（`parts/featured.ts`）已在 `TYPE_ICON`，併進 `TYPES` 前後都對得到。
- 按鈕裡圖示＋字：`<button className="with-ico"><Icon name="copy" decorative />複製</button>`。只有圖示：`<button className="ico-btn" aria-label="隱藏" title="隱藏（H）"><Icon name="hide" decorative /></button>`。

## 要放的位置（主工作階段）

### 1. 零件庫 `Library.tsx`
```tsx
// 分類 chips
<button key={g} className="with-ico" aria-pressed={g === group} onClick={() => setGroup(g)}><Icon name={GROUP_ICON[g]} size={16} decorative />{g}</button>
// 零件列：在 <b>{t.name}</b> 前面
<li key={id}><button …><PartIcon type={id} size={20} decorative /> …</button></li>
// 我的零件
<Icon name="catMine" size={20} decorative />
```
零件列的按鈕現在是直排的 `<b>`、`<small>`。建議改成兩欄：左邊 20 px 圖示（`align-self: start; margin-top: 2px`），右邊原本的文字。CSS 放 `style.css`。

### 2. 結構樹 `Tree.tsx`（結構樹幫手的新檔）
- 每列名稱前：`<PartIcon type={p.type} size={16} decorative />`。
- 子系統群組標題前：用群組裡第一顆主要零件的圖示，或固定對照：軀幹／底盤／底座 `catStructure`、手臂／夾爪 `turnJoint`、腿 `catJoint`、懸吊 `slider`、驅動 `catMotor`、電源 `catPower`、控制與感測 `catControl`、場地 `terrain`、我的群組 `group`。
- 把 emoji 換掉：✎ → `rename`、🗑 → `remove`、▸／▾ → `expand`／`collapse`、× → `close`、＋ → `add`、全選 → `selectAll`、隱藏／顯示 → `hide`／`show`、隔離 → `isolate`。列尾按鈕用 `.ico-btn`，保留原本的 `aria-label`。

### 3. 工具列 `Workbench.tsx`
```tsx
const TOOLS = [['move', '移動', 'G'], ['rotate', '旋轉', 'R'], ['mate', '貼合', 'M'], ['joint', '轉關節', 'J']] as const;
<button className="with-ico" title={`${l}（${s}）`} …><Icon name={TOOL_ICON[k]} decorative />{l}</button>
```
- 視角按鈕：「全部」用 `fit`；前／側／上維持文字。
- 放置中的提示：轉 90° 用 `rotate`、換接觸面用 `mirror` 或文字、取消用 `close`。
- 對齊下拉前面加 `snap` 圖示；有對齊功能時用 `align`。
- 頁首復原／重做：`undo`／`redo`，`title="復原（Ctrl+Z）"`；檔案按鈕 `file`。
- 選取多個零件時右側的「複製、左右鏡射、存成我的零件、刪除」：`copy`、`mirror`、`catMine`、`remove`。Inspector 的同一組按鈕一樣（`Inspector.tsx`），「看近一點」用 `isolate` 或 `search`，「接線」用 `modeWire`。

### 4. 模式切換 `Workbench.tsx`
```tsx
<button key={m} className="with-ico" aria-pressed={mode === m} onClick={() => go(m)}><Icon name={MODE_ICON[m]} decorative />{MODES[m]}</button>
```
「執行／停止」用 `run`／`stop`，推一下用 `push`。規劃裡的第四個模式「量產」用 `factory`。

### 5. 判讀（好／注意／不好）
- `Overview.tsx` 的 `Checks`：結論 `<strong>` 前加 `<ToneIcon tone={bad ? 'bad' : 'good'} decorative />`；每個 finding 前加 `<ToneIcon tone={toneOf(f.level)} size={16} />`，可以拿掉左邊框線顏色或兩者並存。
- `WireSide.tsx`：結論前 `ToneIcon`（不能通電 `bad`、還有沒接好 `warn`、通過 `good`）；危險清單每列 `bad`、其他 `warn`。
- `Insight.tsx`（判讀幫手的新檔）：卡片標題前 `<ToneIcon tone={toneOf(x.verdict)} />`，篩選 chips 也用同樣圖示。
- 表格（`Strength.tsx`、`Harness.tsx`、`Live.tsx` 的溫度表、`Batch.tsx` 沒過的台數）：`data-bad` 的列第一格加 `<ToneIcon tone="bad" size={14} />`，不要只靠紅字。
- 頁首燈號（規劃第 6 項）：`<ToneIcon>` ＋「設計」「接線」「量產」。
- checkchip 與 `.verdict` 都可以改用 `tone-*` 的顏色，現有的 `#c22121`、`#d7a400` 和 `icons.css` 的顏色相同或相近。

### 6. 來源等級
- 換掉 `<span className={`grade g${v.grade}`}>`：`Inspector.tsx` 的 `Spec`、`Bom.tsx` 的要先量清單、`Batch.tsx` 的影響最大的數值，改成 `<GradeBadge grade={v.grade} />`（空間夠時加 `words`）。`title` 已含「B 級：原廠資料」。
- `Inspector.tsx` 的等級下拉選單文字可沿用 `plain.ts` 的 `GRADE_WORDS`。
- 現有 `.grade.gA` 沒有樣式，A 和 B 同色；改用徽章後就分開了（A 深綠 `#1f6f5c`、B 松綠、C 土黃、D 橘紅）。

### 7. 右側分頁標題
`robot`（整台機器人）、`checks`（設計檢查）、`live`（即時數據）、`batch`（公差模擬）、`bom`（零件與成本）、`variable`（變數）、`tree`（結構）、`library`（零件庫）、`wires`（線徑與壓降）、`strength`（結構強度）、`heat`（溫度）、`terrain`（測試場地）。

### 8. 直接拖曳、數值輸入、靠近吸住（使用者點名，plan.md 4.5）
- 游標：`DRAG_CURSOR`（hover `grab`、拖曳中 `grabbing`、打字 `text`、固定零件 `not-allowed`），設在 `renderer.domElement.style.cursor`。
- `.dragtip` 最下面的按鍵提示照 `DRAG_HINTS` 排（Shift、Alt、Ctrl、數字、Esc），每列前面放 `<Icon name={h.icon} size={14} decorative />`。提示框是用 innerHTML 組的，可以用 `renderToStaticMarkup` 先產生字串，或改成 React portal。
- 軸名：`AXIS_LABEL.x／y／z` 給名稱「前後／左右／上下」、圖示、顏色（和方向標同色）；鎖定方向時提示框前面放對應圖示，`Inspector.tsx` 位置欄位前面也放。CSS 類別 `.axis-x／y／z`。
- 吸附：工具列加 `<button className="ico-btn" aria-pressed={on} title="靠近吸住（拖曳時按 Ctrl 暫停）"><Icon name={on ? 'magnet' : 'magnetOff'} decorative /></button>`；快吸住時提示框用 `snapPreview`，脫開用 `detach`。
- 打字輸入：提示框變輸入框時用 `numeric`（位移）或 `angleInput`（角度）。
- `TOOL_ICON` 也加了 `drag`、`magnet`、`magnetOff`、`numeric`。

### 9. 零件標題與說明分開（plan.md 4.6）
- 零件庫一列只放 `<PartIcon>`＋`t.name`＋灰色 `t.model`；說明移到清單下方固定的「零件說明」區，標題前放 `<Icon name="details" decorative />`，「模擬沒有算到」前放 `info`。
- 檢視面板的「這是什麼」「模擬沒有算到」預設展開，不再收在最下面。

### 10. 深色模式（plan.md 4.7）
- `icons.css` 的顏色都是變數，`[data-theme=dark]` 有深色值；只要在 `<html>` 設 `data-theme="dark"` 就生效（判讀、來源徽章、軸色、開關按下色）。不跟 `prefers-color-scheme` 自動切，由 Workbench 決定。
- 主題按鈕：`THEME_ICON.auto／light／dark`，`<button className="ico-btn" title="主題：跟著系統" aria-label="主題：跟著系統">`。
- `AXIS_LABEL.*.color` 改成 `var(--axis-x)` 這種字串；畫在 3D 或 canvas 上要實際色碼時，用 `getComputedStyle(document.documentElement).getPropertyValue('--axis-x')`。（目前還沒有地方用到 `AXIS_LABEL`。）

### 11. 加工板（加工幫手）
特徵清單：`hole` 鑽孔、`slot` 長槽、`pocket` 凹槽、`fillet` 圓角、`chamfer` 倒角；零件本身 `machined`。

## 圖示清單（130）

- 分類 8：結構、關節、馬達、引擎與傳動、輪子、電源、控制與感測、我的零件
- 零件 38：板、棒、圓管、方管、L 形、U 形、自由外形、球、STL、軸承、滑軌、球接頭、減速馬達、伺服、匯流排伺服、引擎、油箱、齒輪、皮帶與皮帶輪、離合器、變速箱、差速器、輪轂與煞車、車輪、汽車輪胎、萬向滾珠輪、電池、電芯、降壓板、馬達驅動板、ESP32、電平轉換板、匯流排轉接板、慣性感測器、超音波測距、接觸開關、感測器（通用）、零件（通用）
- 致動器（給致動器幫手的新零件，裝置種類加進 `DEVICE_ICON` 時對上）6：步進馬達 `stepper`、無刷馬達 `bldc`、電子調速器 `esc`、氣壓／液壓缸 `cylinder`、線繩 `cable`、彈簧 `spring`
- 主題與說明 4：淺色、深色、跟著系統、詳細說明
- 加工 6：加工板、鑽孔、長槽、凹槽、圓角、倒角
- 拖曳 13：拖曳移動、可以拖、拖曳中、前後（x）、左右（y）、上下（z）、在平面上移動、輸入數值、輸入角度、靠近吸住、不吸附、吸附預覽、拉遠脫開
- 工具 32：移動、旋轉、轉關節、貼合、框選、對齊、格點吸附、復原、重做、複製、左右鏡射、刪除、隱藏、顯示、只看這些、看全部、搜尋、檔案、匯出、匯入、執行、停止、推一下、新增、移除、改名、群組、全選、展開、收合、變數、連接
- 模式 3：設計、接線、程式與測試
- 判讀 4：沒問題、要注意、不行、說明
- 來源等級 4：實測、原廠資料、推算、假設
- 面板 12：整台機器人、結構樹、零件庫、設計檢查、即時數據、公差模擬、零件與成本、量產判定、溫度、結構強度、測試場地、線徑與壓降

完整清單與每個零件的對照見 `notes/uiux/icons.html`。

## 參考與授權

全部圖示是在 24 格上自己畫的 path，沒有複製任何圖示集的檔案或 path 資料，也沒有安裝套件。

一些通用造形（複製的兩個疊起來的方框、復原／重做的彎箭頭、垃圾桶、眼睛與斜線、放大鏡、資料夾、鏈結、上傳／下載箭頭、播放三角形）和 24 格、1.75–2 線寬、圓頭的整體風格，參考了 Lucide（https://lucide.dev ，ISC 授權，© Lucide Contributors；源自 Feather，MIT 授權）的慣例。這些造形是業界通用的符號，這裡的座標是重新畫的，所以不需要附 Lucide 的授權文字；如果之後真的要從 Lucide 拷貝 path，ISC 授權只要求保留著作權與授權聲明，放在這份筆記或 `icons.tsx` 開頭即可。

## 沒做的

- 沒有改任何現有畫面檔案（依分工）。
- `icons.css` 的判讀色已經是變數（`--tone-good／warn／bad／info`）；`style.css` 自己的紅、黃還是寫死的，深色模式時請改用這些變數。
- 汽車零件（`automotive.ts`：噴油嘴、點火線圈、電子節氣門、電動油泵、起動馬達）目前靠分類對到「引擎與傳動」圖示，還沒有專屬圖示。
- 沒有做深色主題的顏色；圖示本身跟著 `currentColor`，在程式編輯器的深色背景上可以直接用（總覽頁有示範）。
