# 測試場地產生器（`src/examples/terrain.ts`）交接

2026-12-11。檔案：`src/examples/terrain.ts`、`test/terrain.test.ts`。其他檔案都沒改。

## 介面

全部都用 `plate` 零件，最上層（`parent: null`）、`fixed: true`，也就是固定在世界上。compile 會把它編成沒有 freejoint 的剛體，designChecks 會跳過 fixed 的根零件，`robotParts` 也會把它排除，因為它沒有關節也沒有電子零件。座標方向：x 往前，y 往左，z 往上，地面在 z = 0。長度單位 m，角度單位度。

```ts
ramp(m: Maker, deg: number, o?: { length=1, width=0.4, thick=0.012, support, x=0, y=0, yaw=0, id='ramp', material='plywood' }): Ramp
//   Ramp = { ids, deck, deg, low, high, at(s, lift=0, side=0): Pose }
steps(m: Maker, h: number, n: number, o?: { depth=0.25, width=0.6, landing, x, y, yaw, id='steps', material }): { ids, nosings, top }
wall(m, a: [x,y], b: [x,y], o?: { height=0.3, thick=0.018, id, material }): string
obstacle(m, [長, 寬, 高], o?: { x, y, yaw, id, material }): string
arena(m, o?: { size=[4,3], deg=10, stepHeight=0.03, stepCount=3, material }): { walls, ramp, steps, obstacles, ids }
```

- **斜坡**：一片傾斜的坡面板（`<id>_deck`），低端的下緣正好貼在地面的 (x, y)，往 yaw 方向往上爬。高端底下有一塊支撐塊（`<id>_post`），站在地上，頂面靠低端的那條邊碰到坡面下緣。`support: 0` 可以不放支撐塊。
  - 坡面上緣在低端有一道 `thick·cosθ` 的小坎，因為板子沒有削尖。輪子太小時，要把 thick 調薄。
  - 用 `r.at(s, lift)` 把東西擺到坡面上：s 是從低端上緣沿坡面量的距離，lift 是離坡面的高度，例如方塊就給半高。擺上去的零件要另外用 `m.add(..., { world: r.at(...) })` 加成最上層的零件。**不可以用 `on: [deck, 'top']` 接在坡面上**，那樣會跟坡面變成同一個剛體，被固定住。
- **台階**：n 級，每一級是從地面砌上去的實心方塊（`<id>_1..n`），高 i·h，彼此緊貼。`landing` 是最上一級的平台深度。
- 尺寸超出 plate 的上下限（1 mm–5 m，厚度 0.5 mm–3 m）時直接報錯，不讓 `designOf` 偷偷夾住。編號重複、材料不存在也會報錯。

## 驗證（`npx vitest run --dir test terrain`，12 項）

- 幾何：從 compile 出來的 MuJoCo 模型（`mj_kinematics` 之後的 geom_xpos、xmat、size）量每塊板的八個角。
  - 斜坡在 5°、15°、30° 時，坡角都等於設定值。最低點在 z = 0，不穿地也不懸空。支撐塊頂到坡面下緣。
  - 台階每一級頂面都是 i·h，級深、方向都正確。牆和障礙物都站在地上。
  - 場地組合跑過 `interference()`，結果是空的，沒有零件互相穿過。
  - MuJoCo 的 XML 只寫到 9 位有效數字，所以比到 µm。
- 物理：鋁方塊放在鋁坡面上，直接用 `mj_step` 跑 1 秒。μ = `MATERIALS.al.friction` = 0.4，臨界角 atan 0.4 = 21.8°。

  | 坡角 | 結果 |
  |---|---|
  | 10° | 不動 |
  | 18.8° | 不動，蠕動 16 µm |
  | 24.8° | 下滑，量到 a 0.575 m/s²，理論 0.553 |
  | 30° | 下滑，量到 a 1.566 m/s²，理論 1.506 |

  下滑時量到的 a 偏大約 4%，是因為從 0.02 s 起算時已經有初速度。

## 限制與要注意的事

1. **摩擦全部是材料表的 D 級假設**。合板、鋁都是 0.4，公差 ±40%，沒有實測。要給量產參考，請實測後在零件上用 `over.friction` 覆寫。這裡沒有另外編接觸參數。
2. compile 給每個零件的 geom 都是 `priority="1"`，所以兩個零件接觸時，MuJoCo 取兩邊摩擦的**較大值**，不是真實的材料配對值。例如橡膠輪壓在合板上就是 0.8。真實數值要靠配對表，這件事要改 compile，不在這次的範圍內。
3. 地面 plane 的摩擦是 0.01、priority 0，所以接觸時一律用零件自己的摩擦。場地板跟地面都是靜止的，兩者之間不算碰撞。
4. 台階是實心方塊，重量很大，但因為固定在世界上，不影響模擬。BOM 或總重如果有把它算進去，要排除。目前 `robotParts` 已經排除了。
5. 軟接觸有微小蠕動，接近臨界角時會慢慢爬，1 秒約 0.02 mm。

## 怎麼接到範例和 UI（主工作階段做）

- 範例：在 `src/examples/index.ts` 加一筆，例如：
  `{ id: 'terrain', name: '測試場地', desc: '斜坡、台階、圍牆和障礙物。', make: () => { const m = new Maker('測試場地'); arena(m); return m.doc; } }`
  也可以讓既有的範例接受一個 Maker 加上場地。例如在 `carDoc` 產生文件之後再呼叫 `ramp(m, ...)`。不過 `carDoc` 內部自己 new Maker，要改成可以傳入 Maker，或者把場地零件 push 進 doc.parts。push 時 Maker 會用到 world pose，所以建議改成可以傳入 Maker。
- UI：零件面板可以加「場地」群組，裡面放「斜坡」「台階」「牆」「障礙物」四個按鈕，各開一個小表單，填入上面列的參數，再呼叫對應的函式。把零件加進目前的文件時要注意兩件事：
  - 編號前綴要避開已經用過的，例如 `ramp2`。
  - 函式需要一個 Maker。目前 Maker 只能從空文件開始；要嘛在 Maker 加一個「從現有 doc 建立」的建構方式，要嘛用暫時的 Maker 產生零件，再把 `doc.parts` 合併進去。最上層零件的 pos/rot 就是世界座標，所以直接合併是安全的。
- 試驗：如果要做「爬坡」自動測試，可以用 `r.at(0.05, 半高)` 把車放在坡底，跑完以後看 `Sim.mainPos()` 有沒有超過 `r.high`。
