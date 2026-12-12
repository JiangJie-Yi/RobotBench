# 數字驅動設計（`src/core/vars.ts`、`src/ui/Vars.tsx`）交接

改一個變數（例如 `legLen`），綁到它的尺寸、位置跟著變；左右對稱的零件跟著另一邊走。

## 1. 要加的 Doc 欄位（主工作階段加）

```ts
import type { Var, Mirror } from './vars.ts';
// Doc 裡加（建議選填，舊檔沒有也能開）：
vars?: Var[];                         // { name, value: number | string, unit, note }
exprs?: Record<string, string>;       // 「零件id.欄位」→ 算式
mirrors?: Mirror[];                   // { a, b, axis: 'y' }，b 跟著 a
```

- `emptyDoc()`：`vars: [], exprs: {}, mirrors: []`。
- `Var.value`：數字＝用 `unit` 這個單位的值；字串＝算式（可以用其他變數）。
- `Var.unit`：`UNITS` 的鍵之一：`mm cm m in deg rad g kg '' %`。
- `exprs` 的欄位：
  - design 的名稱，例如 `thighL.z`（選項型欄位不行）
  - `pos.x|y|z`：相對安裝點的位置
  - `rot.x|y|z`：相對安裝點的角度（尤拉角，同檢視窗的「繞 x/y/z」）
  - `world.x|y|z`：世界座標，以全部關節歸零的姿勢算
- `extract`／`insert`／`duplicate`／`removeParts` 目前不會搬 exprs、mirrors：刪掉零件後留下的 key 會在 `applyVars` 回報「找不到零件」，`sanitizeVars` 讀檔時會丟掉。之後若要，`removeParts` 可順手濾掉。

## 2. sanitize 規則（`sanitizeVars(raw, partIds)`，在 `sanitizeDoc` 裡呼叫）

```ts
const v = sanitizeVars(r, ids);  // ids = 留下來的零件 id Set
return { ...既有欄位, ...v };
```

- vars：名稱要合法（文字／數字／底線、不以數字開頭、≤ 32 字、不能是 min max sqrt sin cos 或單位名）、不能重複；value 是有限數字，或 ≤ 200 字的字串；unit 不認得就變成 `''`；note 截到 500 字。不合的整筆丟掉。
- exprs：key 要符合 `零件.欄位`（欄位是識別字或 pos/world/rot.x/y/z）、零件存在、值是 ≤ 200 字的字串。`__proto__.x` 這種 key 不會通過。
- mirrors：a、b 都存在、a ≠ b、同一個 b 只留第一筆；axis 一律 `'y'`。
- 讀檔時不檢查算式內容；算不出來的在 `applyVars` 的 errors 裡。

## 3. 怎麼接

### 套用
```ts
import { applyVars } from '../core/vars.ts';
const { doc: next, errors } = applyVars(doc);
```
- 建議放在 `change` 管線最後：任何編輯後都跑一次，錯誤存在 state 給 `<Vars errors>`。重複套用結果相同（測試有驗）。沒有任何 vars／exprs／mirrors 時直接回傳原本的 doc。
- 綁了算式的欄位、跟著對稱的零件，在 Inspector 改了會被蓋回去。建議 Inspector 用 `bound(doc, id)` 取得 `{ fields, follows }`：綁了的欄位 disable 並顯示「由算式決定」，`follows` 不是 null 時提示「跟著某某對稱」。
- `Vars.tsx` 裡自己的編輯已經會呼叫 `applyVars`，所以不接管線也能用；接了也沒關係。

### 元件
```tsx
import { Vars } from './Vars.tsx';   // 自己 import './vars.css'
<Vars doc={doc} change={change} errors={varErrors} sel={sel} select={select} />
```
- `sel`、`select` 選填。選 1 顆：出現「綁定欄位」小工具（選欄位、打算式、綁定／解除）。選 2 顆：出現「左右同步」，第二顆連同裝在上面的整棵跟著第一顆（`pairSubtrees` 依型號與子零件順序配對）。
- 建議掛在右側面板，和「結構」「設計檢查」並列一個分頁「變數」；或放在 Workbench 的 Inspector 下方的 Fold。寬度 300 px 以上都排得下。
- CSS 只用 `vt-` 前綴，另外沿用 style.css 的 `button.link`。

### errors 的 key
- `var:名稱`：變數本身（語法、循環、不存在、名稱、單位）
- `零件.欄位`：該算式；超出尺寸範圍時仍會寫入最接近的值並回報
- `mirror:a>b`：對稱
- `零件.world`：跟著對稱的零件又綁了世界位置

## 4. 算式規則

- 只認：數字（含 `1e3`）、單位後綴（`10mm` `2cm` `1in` `30deg` `30°` `0.5rad` `5g` `1kg` `50%`）、變數、`+ - * /`、括號、正負號、`min max sqrt sin cos`。其他字元、`.`、`[`、引號、`=`、`;`、`**`、`^` 一律報錯。不用 `eval`／`Function`，變數查表用 `Map`，不會碰到物件原型。
- 長度上限 200 字，括號與正負號最多 24 層；結果要是有限數，除以 0、sqrt 負數會報錯。上限是 D 級假設（防呆用，非實測）。
- 單位：沒寫單位的數字與同種類變數，都換成「情境單位」：變數用自己那一列的單位，欄位用檢視窗顯示的單位（m → mm、rad → 度）。所以 `legLen * 2 + 10` 在 mm 欄位就是 legLen 的毫米數乘 2 加 10 mm。`sin`／`cos` 裡用度。沒有單位的情境（比例、個數）裡，有單位的變數用 SI，`寬 / 間距` 仍是正確比值。長度變數放進角度欄位會報錯。
- 換算係數都是定義值（SI；1 in = 25.4 mm 為 1959 年國際協定），不是量測值。
- 限制：不做完整的量綱分析，`legLen * legLen` 在 mm 欄位會得到「平方毫米」的數字，當成 mm 使用。

## 5. 對稱規則

- b 的世界姿勢 = a 的世界姿勢對 xz 平面鏡射（`math.mirrorY`，以關節歸零的姿勢算），再換回 b 自己安裝點的相對位置。b 和 a 裝在同一個零件的 left/right（outL/outR）同一個接點時，換成另一側的接點。
- 尺寸、材料、mesh 照抄；`poly` 鏡射；轉動關節 `lo/hi` 變成 `-hi/-lo`（同 `edit.ts` 的 `mirror`）；`doc.pose` 轉動關節取反、滑動照抄。
- 匯流排伺服的 `design.id` 保留 b 自己的，不會撞 ID。
- 拒絕：型號不同、同一個 b 跟兩個 a、a/b 互相跟隨、b 是 a 的上層（a 的位置要靠 b 才算得出來）。b 本身綁了算式也會報錯。
- 限制：STL 外形不會被鏡射（mesh 照抄）；零件外形假設對自己的 xz 平面對稱（和 edit.ts 相同）。

## 6. 驗證

`npx tsc --noEmit`、`npx vitest run --dir test vars`（21 個測試）都通過。

人形範例的 legLen 設定（測試 `driven()`，數值由 `humanoid.ts` 的幾何推算，C 級）：
- `thighL.z = legLen + T + 10`、`thighL.pos.x = legLen + T`；`shinL` 同；`T = 2 mm` 板厚，10 是支架寬的一半。
- `pelvis.pos.z = 342.15 + 2 * (legLen - 43)`（原本 43 mm 時骨盆 342.15 mm）。
- `mirrors = pairSubtrees(doc, 'hipRollL', 'hipRollR')`（整條腿 12 顆）。
- legLen = 43 與原本位置相同；60、30 時兩腿等長、左右鏡射、腳底離地 < 0.5 mm、`interference` 為空、`designChecks` 沒有 bad 也沒有懸空或入地、接線沒問題。拿掉對稱時右腳離地 34 mm（證明對稱有作用）。
- 元件用 `react-dom/server` 的 `renderToString` 驗過三種狀態；沒有開瀏覽器實際點過。

## 7. 之後可以做

- 人形範例直接帶 legLen 變數（要改 `src/examples/humanoid.ts`，不在我的範圍）。
- 骨盆高度要手寫公式；可以加「讓最低點貼地」的自動欄位（例如 `world.ground`）。
