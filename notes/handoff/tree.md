# 結構樹重做交接（2026-12-11）

新檔案：`src/core/groups.ts`、`src/ui/Tree.tsx`、`src/ui/tree.css`、`test/groups.test.ts`。其他檔案都沒動。

驗證：`npx tsc --noEmit` 通過；`npx vitest run --dir test groups` 20 項通過（四個範例、搜尋、自訂群組、連選、伺服器端算繪）。沒有開瀏覽器，所以實際點擊、捲動、3D 隱藏隔離都還沒在畫面上試過。

## 功能

- 兩種檢視（記在 localStorage `robotbench.tree.view`）：
  - **依子系統**（預設）：上面是「我的群組」，下面是「自動分組」。零件超過 15 個時群組預設收著。人形範例：點「左腿」→ 點「左膝」，兩下就選到。
  - **依零件樹**：原本的父子縮排，可以摺疊，有「全部展開／全部收合」。
- 搜尋：比對名稱、零件種類名稱、型號、類別、編號；空白分開的字要全部符合（例如「右 踝」）。符合的字會標色。子系統檢視只留有結果的群組，並自動展開；零件樹檢視保留上層（淡色）。Enter 選取全部結果，Esc 清除。
- 每列：名稱、零件種類、重量（含油箱裡的油）；群組標題：件數與總重。零件樹檢視的父零件，滑過時提示「連同裝在上面的共 X」。
- 每列與每個群組都有「隔離」（只顯示這些，再按一次取消）和「隱藏／顯示」；群組另有「全選」。上方會提示「只顯示…」「隱藏了 N 個」並可一鍵全部顯示。
- 多選：點一下單選；Ctrl（Mac 是 Cmd）加選或取消；Shift 從上次點的零件連選到這一個（依畫面上的順序），Ctrl+Shift 把這段加進去。
- 自訂群組：「＋ 用選取的 N 個建群組」（沒有選取時建空群組）並直接進入改名；✎ 或雙擊名稱改名；＋ 把選取的加進群組；列尾 × 從群組拿掉；🗑 刪除群組（會先問，零件不會被刪）。
- 從 3D 選到零件時，樹會打開它所在的群組或上層，並捲到看得見。

## 自動分組（`subsystems(doc, R)`）

回傳 `{ key, name, ids }[]`，只列有零件的子系統，固定順序：軀幹、底盤、底座、左臂、右臂、手臂、夾爪、左腿、右腿、腿、懸吊與轉向、驅動、電源、控制與感測、場地與物件。每個零件剛好在一組。

判斷順序（`classify`）：
1. `robotParts` 以外的獨立物件（木塊、場地）→ 場地與物件。
2. 名稱有肢體字，而且零件是關節或被關節帶著（`riderOf`）：爪／夾／指 → 夾爪；髖腿膝踝腳足 → 左腿／右腿／腿；肩臂肘腕手 → 左臂／右臂／手臂。名稱有「左」「右」就分邊。只看會動的零件，所以「左引擎腳」不會變成腿。
3. 名稱有避震器／懸吊／輪架／轉向，或有彈簧的滑軌 → 懸吊與轉向。
4. 零件類別：電源 → 電源；控制與感測、馬達驅動板、伺服轉接板、電平轉換 → 控制與感測；引擎與傳動、輪子、非伺服的馬達 → 驅動。
5. 沒有線索的結構件跟著父零件（父零件在肢體、夾爪、懸吊時）。
6. 其餘是機身：有腿叫「軀幹」，有輪子或引擎叫「底盤」，只有手臂叫「底座」。

四個範例的結果（測試鎖住）：
- 人形 54：軀幹 13、左臂 6、右臂 6、左腿 12、右腿 12、電源 2、控制與感測 3。
- 平衡車 24：底盤 13、驅動 4、電源 2、控制與感測 5。
- 引擎車 45：底盤 17、懸吊與轉向 12、驅動 12、電源 2、控制與感測 2。
- 桌上手臂 20：底座 3、手臂 6、夾爪 6、電源 2、控制與感測 2、場地與物件 1。

## 主工作階段要做的事

### 1. Doc 加自訂群組欄位（`src/core/doc.ts`）

```ts
export interface Doc {
  // …
  /** 使用者自訂的零件群組，只影響結構樹的顯示 */
  groups?: { name: string; ids: string[] }[];
}
```

`sanitizeDoc` 的回傳要保留它（現在會被丟掉，存檔再開會不見）：

```ts
groups: (Array.isArray(r.groups) ? r.groups : []).filter((g) => g && typeof g.name === 'string' && Array.isArray(g.ids)).map((g) => ({ name: g.name, ids: g.ids.filter((x) => typeof x === 'string' && ids.has(x)) })),
```

加好之後 `groups.ts` 的 `GroupedDoc` 可以改成直接用 `Doc`，測試裡的 `Doc & {...}` 也可以拿掉（不拿也能過）。刪零件、複製時不用處理群組：`customGroups()` 讀的時候會濾掉不存在的零件，下次改群組時也會清掉。

### 2. 取代 Workbench 的結構分頁（`src/ui/Workbench.tsx`）

```ts
import { Library } from './Library.tsx';        // 原本是 { Library, Tree }
import { Tree } from './Tree.tsx';
```

多選的新回呼（現有的 `select(id, add)` 照舊留給 3D 用）：

```ts
const selectMany = (ids: string[], add: boolean) => setSel((s) => !add ? ids : ids.every((x) => s.includes(x)) ? s.filter((x) => !ids.includes(x)) : [...s, ...ids.filter((x) => !s.includes(x))]);
const [hidden, setHidden] = useState<Set<string>>(new Set()), [isolated, setIsolated] = useState<string[] | null>(null);
```

第 220 行換成：

```tsx
<Tree doc={doc} R={R} selected={selected} select={selectMany} hidden={hidden} setHidden={setHidden} isolated={isolated} isolate={setIsolated} change={change} />
```

`hidden`、`isolated` 交給 Viewport 的 `setHidden`、`isolate`（例如在 useEffect 裡呼叫）。`isolated` 是選填的，沒給的話元件自己記目前隔離的是哪一組；有給就以它為準（例如在 3D 那邊取消隔離時，樹的提示會跟著消失）。換範例或開新檔時建議把 `hidden` 清空、`isolated` 設成 null。

`R` 用現在傳給 Inspector 的那一份（設計模式的 `resolveAll`）。左側面板 `.panel` 有 12px padding，樹的搜尋列用 `position: sticky; top: -12px` 黏在上面；如果 padding 改了，`tree.css` 的 `.rt-top` 要一起改。

### 3. 舊的可以刪

`Library.tsx` 的 `Tree` 函式與 `childrenOf` 匯入、`style.css` 的 `.tree`、`.node`、`.fold-btn`、`.node-name` 規則，換好之後沒人用。

## 限制

- 沒有在瀏覽器裡實際操作過；鍵盤只支援 Tab 到按鈕，沒有上下鍵移動。
- 自動分組靠中文名稱的關鍵字。使用者把關節改成沒有肢體字的名字（例如「伺服 3」），那顆會掉到軀幹；裝在它下面、沒名稱線索的零件也跟著。英文名稱不認得。
- 四足或多手臂：名稱「左前腿」「左後腿」會一起進「左腿」。
- 群組改動走 `change`（可以復原），沒有加 tag。
- 群組功能只在「依子系統」檢視出現；零件樹檢視只看結構。
