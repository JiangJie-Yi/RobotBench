# 結構強度檢查（`src/core/strength.ts`）交接

## 介面

```ts
import { strength, strengthReport } from './strength.ts';

strength(doc, R, P): Finding[]          // 給 designChecks 用，Finding 格式同 checks.ts
strengthReport(doc, R, P): StrengthItem[] // 給 UI 表格用：每顆結構件一筆，算了或略過（附原因）
```

- `R = resolveAll(doc)`、`P = placeAll(doc, R)`，和 `designChecks` 用同一組。只看目前姿勢（`doc.pose`）。
- 其他匯出：`STRENGTH`（各材料的 E、降伏強度，`Param` 附來源與等級）、`LIMITS`（安全係數 2、撓度 2% 門檻，D 級工程判斷）、`solveBeam`、`sectionOf`、`rectTorsion`（測試和之後的 UI 用）。
- `strength()` 產生的 Finding：
  - `bad`：安全係數 < 1（放著不動就會降伏／裂開／挫屈）
  - `warn`：安全係數 < 2；或撓度 > 跨距 2%
  - `info`：略過的零件，同一原因合併成一行，`parts` 列出零件
  - 已依 bad → warn → info 排好。
- `StrengthItem`（`ok: true`）有：`kind`（`cantilever` 懸臂／`simple` 兩點支撐）、`section` 斷面說明、`result`（`sigma` 正向應力、`tau` 扭轉剪應力、`vm`、`sag` 最大撓度、`span`、`compress` 最大壓力、`critical` Euler 挫屈臨界力，皆 SI）、`eq`（拿來比的等效應力）、`sf`、`buckle`、`at`（最大應力的世界座標，可用來在 3D 上標點）、`params.E / params.yield`（含等級與來源）、`notes`（這筆結果的限制）。`ok: false` 有 `why`（完整原因）和 `short`（合併用）。

## 怎麼算

1. 只看型號 `plate`、`rod`、`tube`、`boxTube`、`angle`、`channel`；`poly`、`ball`、`stl` 一律略過並說明。
2. 以零件樹把每顆零件切開：父零件那一側＋每個子零件那一側。某一側含有碰地的零件（最低點 1.5 mm 以內，和 `supportMargin` 同法）或鎖在世界上的最上層零件，就是「支撐側」；其他側是載重，重量經接觸面中心傳進來，重心偏移再加一個力偶。和 `holding()` 同一假設：外側懸空、關節都撐住。
3. 支撐 1 處 → 懸臂；2 處 → 兩點簡支（可外伸）；3 處以上 → 超靜定，略過。零件自己碰地時，地面當固定端（例如立在地上的柱子）。
4. 接觸位置：兩零件外形外框（零件座標）的交集，相距 1 mm 內算貼合。載重和支撐都在接觸區內均勻分布。
5. 沿樑軸取 1600 個斷面，算軸力、兩向彎矩、扭矩：
   - 正向應力用一般（不對稱）彎曲公式，角材這種斜主軸斷面也對；
   - 扭轉：圓 `Tr/J`、方管 Bredt 薄壁 `T/(2·Am·t)`、實心矩形 Roark 表 10.7、開口斷面 `T·t/J`；
   - 延性材料比 von Mises，脆性（壓克力）比最大主應力；
   - 受壓時加 Euler 挫屈（懸臂有效長度 2L、簡支 1L、用最小主慣量）；
   - 撓度：曲率積分兩次，套支撐邊界條件。
6. `plate` 的樑軸自動選「跨距／斷面寬」最大的方向。

## 驗證（`npx vitest run --dir test strength`，20 項通過；`npx tsc --noEmit` 通過）

- 懸臂尖端集中載重：σ = M·c/I、δ = PL³/3EI + M₀L²/2EI（誤差 < 0.3%）
- 懸臂自重：M = wL²/2、δ = wL⁴/8EI
- 空心圓管懸臂：I = π(r⁴ − rᵢ⁴)/4
- 簡支中央載重：M = PL/4、δ = PL³/48EI
- 立在地上的柱子：壓力 = 頂端重量、Pcr = π²EI/(2L)²
- 圓棒偏心載重的扭轉與 von Mises；實心正方形扭轉對 Timoshenko 0.208；等邊角材形心公式
- 門檻：鋁板 10 kg 不報、20 kg 警告、40 kg 報錯；壓克力用「裂開」；下垂 > 2% 警告
- 略過情況：木材、自由外形、太短、外形沒碰到、填充率 < 100%、鎖在世界上、三點支撐、經地面的迴路
- 四個範例（平衡車、引擎車、手臂、人形）都沒有 bad／warn

範例裡實際算到的大多是支柱、立柱、手指；板子多半太寬（板理論範圍）、U 形支架是框架受力、引擎車大樑是四輪超靜定，都會出現在 info 的略過清單。這是刻意的：算不準的就不算。

## 限制（UI 上應該讓使用者看得到）

- 只算靜止重量。動作時的加速度、衝擊、馬達力矩（除了撐住重量那部分）、疲勞、螺絲孔應力集中都沒算，所以警告門檻放 2。
- 載重路徑只照零件樹。樹上沒相連、只是碰在一起的零件（例如平衡車四根支柱只有一根是中層板的父零件）不分擔也不加載；結果裡會有一行 note 指出碰到了誰。
- 兩點支撐當作不抗彎的鉸支；軸向力兩端各一半。
- 剪切變形沒算（短樑會加 note）；薄壁局部挫屈、開口斷面的剪力中心扭轉、折角應力集中沒算。
- 接觸區用外框交集，零件斜放時會偏大一些。
- 材料：6061 假設 T6、「鋼」假設 S235、黃銅取 C36000 下限、ABS 的 E 和尼龍的降伏強度是 D 級假設；合板、碳纖維、橡膠不算。零件上可以用 `over.yield`、`over.E`（單位 Pa）覆寫，覆寫會連等級、來源一起帶進結果。

## 主工作階段要接的地方

1. `checks.ts` 的 `designChecks()`：在最後排序前加一行
   ```ts
   out.push(...strength(doc, R, P));
   ```
   並 `import { strength } from './strength.ts';`。`strength.ts` 對 `checks.ts` 只有 `import type { Finding }`，不會循環載入。注意 info 會多幾行略過說明；如果覺得太吵，可以改成 `strength(doc, R, P).filter((f) => f.level !== 'info')`，略過清單只放到下面的表格。
2. `test/examples.test.ts` 已經要求 designChecks 沒有 `bad`；接上後強度的 `bad` 也會被涵蓋（目前範例都是 0 個 bad、0 個 warn）。
3. UI：在設計檢查旁邊加「結構強度」表，資料來自 `strengthReport()`：
   - 有算的：零件、懸臂／兩點支撐、跨距、斷面、最大應力、材料強度（顯示 `params.yield` 的等級與來源）、安全係數（`min(sf, buckle)`）、撓度、notes；
   - 略過的：零件與 `why`；
   - 點一列就選取零件；`at` 可以在 3D 上畫一個標記表示最危險的位置。
   - 零件屬性面板若要讓使用者填實際材料強度，寫到 `part.over.yield`／`part.over.E`（Pa）。`sanitizeDoc` 會保留這兩個鍵；`resolve()` 不讀它們，只有 `strength.ts` 讀。
4. 改材料表時：`STRENGTH` 的鍵要和 `materials.ts` 的 `MATERIALS` 一樣；新增材料沒有強度資料時會略過並寫「這種材料還沒有強度資料」，不會報錯。
