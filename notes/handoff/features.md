# 加工板交接（2026-12-11）

新檔：`src/core/features.ts`（幾何）、`src/core/parts/featured.ts`（零件型號 `machined`「加工板」）、`test/features.test.ts`（22 項）。
沒有改其他檔案，沒有新增套件。`FEATURED` 還沒併進索引，介面上看不到。

## 做法（只用 2D 多邊形＋擠出，不需要 CSG 函式庫）

1. 角落倒角／圓角：直接改輪廓（平面問題）。
2. 沿 z 切成幾層（板的上下面、每個盲孔／凹槽的底、倒角每一階）。每層 = 外形 − 這層有開的孔。
3. 每層把孔橋接到外框 → 耳切法 → Hertel–Mehlhorn 合併成凸多邊形 → 每塊擠出成 `prism`。
4. 這些凸 prism **同時**是碰撞形狀和重量來源（`solid: true, weight: 1`），所以：
   - `volume()`／`shapesProps()`／`resolve()` 的重量、重心、慣量就是扣掉孔以後的值，不用改任何計算。
   - `compile.ts` 對凸 prism 直接產生一個凸網格 geom，孔是空的。
5. 顯示：預設直接畫這些 prism（看起來就是整片板）。若想要一個網格，可用 `machinedTris()` 產生 `doc.meshes` 格式的三角形，放在 `machinedKey(...)` 這個名稱下，`build` 看到就改畫網格、prism 設成不可見（重量不變）。

### 精確度
- 圓孔、長槽：多邊形頂點半徑解成「面積 = 真實面積」，**體積與重心精確**；慣量差在萬分之幾以內（測試容許 5e-4，以最大主慣量為準）。
- 角落圓角：折線中間點的半徑同樣解成等面積（`arcRadius`），面積精確，點離圓弧不到 2%。
- 上下緣倒角／圓角、孔口沉頭（`{feature, side}`）：**階梯近似**，`steps` 層，每層用該層中間高度的內縮量（中點法）。45° 倒角的體積誤差 ≤ r³/(3·steps²)，測試有驗。
- 孔分段：弦長上限 2 mm（`CHORD`，建模取捨，不是量測值），至少 8 段、最多「圓弧分段」欄位的值。每段孔壁一定要一塊凸塊（數學下限），所以 M3 孔 8 塊、Ø20 孔 16 塊。

### 限制（會被擋下，原因列在 `problems`）
- 孔、槽、凹槽不能互相交疊，也不能碰到板邊（壁厚要 > 0.01 mm，`MIN_WALL`）。完全包在另一個孔裡的（沉頭座裡的穿孔）可以。
- 要開口到板邊的缺口、沿邊的階梯（rabbet），請畫在輪廓上；凹槽跨出板邊做不到。要做這些得有一般的多邊形布林運算或 CSG；目前判斷不需要。若之後真的要，候選是 manifold-3d（Apache-2.0），要先問使用者。
- 不能用的特徵會跳過（其餘照做），不會讓整顆零件失敗。

## 特徵清單格式（`Feature`，長度單位 m、角度 rad）

```ts
{ kind: 'hole', at: [x, y], d, through: true }            // 穿孔
{ kind: 'hole', at: [x, y], d, depth, side?: 'top'|'bottom' } // 盲孔；depth ≥ 板厚 = 穿孔
{ kind: 'slot', at, len, w, angle?, through: true | depth… }   // len 是兩圓心距離
{ kind: 'pocket', poly, depth, side? }                          // depth ≥ 板厚 = 窗口
{ kind: 'chamfer' | 'fillet', edge: 3, r }                      // 輪廓第 3 個頂點的直立邊（照使用者畫的順序，順時針也可以）
{ kind: 'chamfer' | 'fillet', edge: 'top' | 'bottom', r }       // 外緣一整圈
{ kind: 'chamfer', edge: { feature: 0, side: 'top' }, r }       // 第 0 個特徵的孔口（沉頭）
```

## 怎麼併進索引（主工作階段做）

1. `src/core/types.ts`：`Context` 加 `features?: readonly Feature[]`（從 `../core/features.ts` 匯入型別）。之後 `featured.ts` 的 `FeaturedContext` 可以刪掉，直接用 `c.features`。
2. `src/core/doc.ts`：
   - `PartInst` 加 `features?: Feature[]`。
   - `import { FEATURED } from './parts/featured.ts'`，`TYPES = { ...STRUCTURE, ...DRIVES, ...ELECTRONICS, ...EXTRA, ...FEATURED }`（id `machined` 沒有重複）。
   - `resolve()` 呼叫 `type.build({ …, features: part.features ?? [] })`。
   - `sanitizeDoc()`：讀檔時保留 `features`（是陣列才留，元素的數字欄位用 `num()` 檢查；壞掉的特徵 `machine()` 會跳過並列入 problems，不會當掉）。
3. `maker.ts` 的 `AddOptions` 想支援的話加上 `'features'`。
4. 重量、碰撞、干涉檢查、STL 匯出（若有）都走 shapes，不用另外改。
5. `test/features.test.ts` 最後一段用 `beforeAll` 暫時登記 `__machinedTest`，併好後可以留著。

## Inspector 怎麼編輯特徵清單（建議）

- 零件 `shape: 'poly'`，輪廓沿用自由外形板的畫法。設計欄位：厚、圓弧分段、上下緣倒角分層、填充率。
- 特徵清單：一列一個特徵，可新增／刪除／上下移（順序有意義：後面的和前面的衝突時，後面的被擋）。
  - 種類下拉：孔、長槽、凹槽、倒角、圓角。
  - 孔：中心 x、y（mm）、直徑（mm）、「穿孔／盲孔」切換＋深度（mm）＋從上面／下面。
  - 長槽：中心、長度（圓心距）、寬、角度（°，存 rad）、穿孔／深度。
  - 凹槽：小型輪廓編輯器（可沿用自由外形板的編輯元件），深度、從上面／下面。
  - 倒角／圓角：位置下拉＝「頂點 1…N」「上緣一圈」「下緣一圈」「特徵 k 的孔口（上／下）」，尺寸 r（mm）。
- 每次修改後呼叫 `machine(poly, h, features, { seg, steps })`（有快取），把 `problems` 顯示在對應列旁邊（`problem.feature` 是列的索引；-1 表示外形本身）。
- 3D 畫面可以把 `machine().outline` 和每個孔的輪廓畫成線框，點選孔就跳到該列。
- 接點：每個穿孔／穿槽自動有 `hole{i}`（上緣）與 `hole{i}b`（下緣），可以直接把螺絲柱、軸承座接上去。

## 驗證

- `npx tsc --noEmit` 通過；`npx vitest run --dir test features` 22 項通過；整套 `npx vitest run --dir test` 也全過（當時 14 檔 483 項）。
- 手算：正中圓孔、偏心孔（重心與慣性積）、水平與斜長槽、盲孔＋底面凹槽（z 重心）、沉頭座、窗口＋四角孔、四角圓角、角落倒角（順時針輸入）、上緣倒角誤差上限、L 形內圓角＋孔。
- 碰撞：每塊都是凸的、隨機 3000 點不會落在兩塊裡、孔／槽／凹槽中心與孔內 0.98r 的點都不在任何碰撞形狀裡、旁邊材料在。
- 接上 resolve／compile：重量 = 2700 × 扣孔體積；XML 裡每塊一個凸網格。二十孔板計算 < 1 秒。
