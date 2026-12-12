# 審查問題清單（第一輪，2026-12-12）

審查員：獨立審查工作階段。測試放在 `test/review/`，執行 `npx vitest run --dir test/review`。
嚴重度：1 錯的物理或數據、2 壞掉的功能、3 看不懂或不順、4 小問題。
狀態：已回報＝已傳給主工作階段要求修正；已修＝複驗通過；未修＝複驗仍失敗。

## 複驗紀錄

- 第三次複驗：`test/review` 48 項全過。R-001～R-011 全部已修。

- 第二次複驗：`test/review` 46 項全過；主工作階段回報整套 626 項通過、建置成功。R-001 改為「多點支撐」並略過，人形脖子只剩軸向壓力，0.0037 MPa，和手算一致（介面顯示成 0.00 MPa，小數位數不夠，屬小問題）。
- 2026-12-12 第一輪結束時：R-001～R-009 已修（審查測試通過，另外抽查實際數值）；R-010、R-011 還沒修（`test/review` 有 10 項失敗）。原本的 `test/` 全部通過。

## 基線（2026-12-12 01:33）

- `npx tsc --noEmit`：通過。
- `npx vitest run --dir test`：598 項中 1 項失敗（`features.test.ts`「二十個孔的板，算一次不到一秒」量到 1473 ms）。見 R-004。
- `vite build`：通過（只有 chunk 過大的警告）。

## 問題

### R-001【1 錯的物理】平衡車四根支柱：一根算 11 MPa、另外三根 0 MPa
- 負責：主工作階段（strength.ts 已接進「整台機器人 → 結構強度」）。
- 重現：開「雙輪平衡車」→ 整台機器人 → 結構強度。「下層支柱 1」懸臂 47 mm、11.1 MPa；「下層支柱 2–4」0.00 MPa；上層同樣。
- 證據：`src/core/strength.ts:356-371` 只沿零件樹找載重與支撐。中層板掛在 `posts0a` 底下，所以整個上層（約 0.5 kg）連同重心偏離支柱 81 mm 造成的力偶，全部算在第一根支柱，當成懸臂彎曲。其他三根碰得到板，卻不在樹上，載重 0。
  手算：上層約 5 N 由 4 根 Ø6 mm 黃銅支柱分擔，每根軸向壓應力 1.25 N ÷ 28.3 mm² ≈ 0.044 MPa；顯示的 11.1 MPa 大了約 250 倍，另外三根是 0。
  README 說「三點以上支撐不算，表格會列出略過原因」，但這裡沒有被判成超靜定而略過，反而給了一個看起來可信的數字。
- 同一原因也出現在：小型人形「軀幹支柱 1」24.8 MPa、「軀幹支柱 5」20.2 MPa，其餘 6 根 0 MPa；汽油引擎車（兩版）「後橫樑」被當成 660 mm 懸臂算 24–27 MPa，實際兩端都鎖在縱樑上。
- 建議：碰到同一顆子零件的兄弟零件（多根支柱撐同一片板）要判成多點支撐 → 略過並寫明原因，或平均分配軸向力；至少不能顯示 0 MPa 與「安全係數 > 999」。
- 測試：`test/review/strength.review.test.ts`（2 項失敗）。
- 狀態：已修（複驗：平衡車、人形支柱與引擎車後橫樑都改列「多點支撐、超靜定」略過，不再顯示 0 MPa；測試通過）

### R-002【2 壞掉的功能】程式編輯器會換回「第一次載入的那台」的程式，執行的卻是另一份
- 負責：主工作階段（`src/ui/Workbench.tsx`）。
- 重現：在 dev server（5190）開「雙輪平衡車」→ 檔案 → 開「桌上手臂」→ 程式與測試 → 執行（輸出 PASS）。接著 src 下任何檔案被存檔觸發熱更新（主工作階段改檔時就會發生）。之後機器人名稱仍是「桌上手臂」，編輯器卻顯示「# 雙輪平衡車：狀態回授控制」。2026-12-12 01:41 在 review3.localhost 實際遇到，頁面沒有重新載入（performance.now 156 s）。
- 證據：`Workbench.tsx:139` 建立 `EditorView` 時用 `first.doc.program`，`first` 是第一次載入的文件。這個 effect 在熱更新或重新掛載時會重跑，編輯器就換成第一台的程式。新建的編輯器不會觸發 docChanged，所以 `doc.program` 仍是手臂的程式；「執行」送出的是 `doc`（第 195 行）。結果是畫面上看到一份程式，執行的卻是另一份。使用者這時若在編輯器裡打字，`program()` 會用平衡車程式加上修改覆蓋掉手臂程式，而且會自動存檔。
- 建議：建立編輯器時改用目前文件的程式（用 ref 保存最新的 `doc.program`），或在 effect 之後用 `setCode(docRef.current.program)` 同步一次。
- 測試：`test/review/editor.review.test.ts`。這是靜態檢查；要確認行為，可以在瀏覽器開另一台範例後存一下 Workbench.tsx。
- 狀態：已修（複驗：Workbench.tsx:141 改用 programRef.current；測試通過）

### R-003【1 錯的物理】串聯電池的容量被加總，靜止續航高估 N 倍
- 負責：主工作階段（insight.ts 已接進「設計判讀」；原作者是白話化與判讀幫手）。
- 重現：三顆 Molicel p45b 串聯 → 5 V 降壓板 → ESP32。設計判讀顯示「電池可用 10.80 Ah」。
- 證據：`src/core/insight.ts:289` 把每顆電池的「容量 × 可用比例」直接相加。`analyze()` 已經判定這三顆串在同一條供電上（`feeds.*.batteries` 長度 3）。串聯時電壓相加，安時數不變：4.5 Ah × 0.8 = 3.6 Ah。現在算成 10.8 Ah，續航高估 3 倍，可能把「要改」誤判成「沒問題」。模擬裡的 `sim.ts:383` 取最先沒電的那顆，那邊是對的。
- 建議：依 `analyze().circuit.feeds` 分組。同一串取最小的「容量 × 可用比例」，不同供電鏈再相加；沒接線的電池各算一組。
- 測試：`test/review/battery.review.test.ts`。
- 狀態：已修（複驗：串聯三顆顯示 3.60 Ah；測試通過）

### R-004【1 錯的物理】FT5313M、FT5121M 的 kt 大於 ke，模擬出來的效率超過 100%
- 負責：主工作階段（`src/core/parts/extra.ts` 已併入；原作者是零件擴充幫手）。
- 重現：`motorConstants(resolve(ft5313m).s)` 得到 R = 3.333 Ω、ke = 0.4918 V·s/rad、kt = 0.9022 N·m/A，kt/ke = 1.83；FT5121M 是 1.80。其他所有馬達與伺服都 ≤ 1。
- 手算（FT5313M）：ω0 = 60° ÷ 0.103 s = 10.17 rad/s。R = 6 V ÷ 1.8 A = 3.33 Ω，ke = (6 − 0.3 × 3.33) ÷ 10.17 = 0.492。kt = 13.8 kg·cm ÷（1.8 − 0.3）A = 0.902。減速馬達折算到輸出軸後應該 kt = η·ke ≤ ke。在半速時，電功率只有 2.6 W，算出的機械功率卻是 4.8 W。
- 原因：規格書的堵轉電流 1.8 A 和堵轉扭力兜不起來（零件自己的說明也寫 Pololu 實測超過 4–5 A）。`servoSpec()`（`extra.ts:110`）用 1.8 A 去推每安培扭力，所以耗電、線材、電池、發熱都被低估約一半。
- 建議：堵轉電流改用 Pololu 實測值，或由「堵轉扭力 ÷ ke」反推（約 3 A），並標成 C 級。在零件測試裡加一條 kt ≤ ke 的檢查。
- 測試：`test/review/motorconst.review.test.ts`（每個馬達型號一項，現在 2 項失敗）。
- 狀態：已修（複驗：FT5313M／FT5121M 堵轉電流改成反推的 2.86／2.87 A、C 級並寫明原因；所有馬達 kt/ke ≤ 1.02）

### R-005【1 錯的數據】刪掉零件後，新零件沿用舊 ID，會繼承舊的算式、對稱與群組
- 負責：主工作階段（`src/core/edit.ts`；變數與結構樹幫手的資料）。
- 重現：plate2 綁了算式 `plate2.x = w`、設成跟著 plate1 左右對稱，也放進群組「右邊」。刪掉 plate2 後，再加一顆 10 mm 的板放在左邊 +y。新板拿到 ID `plate2`，套用變數後尺寸變成 30 mm，被搬到 −y，還自動進了群組「右邊」。
- 證據：`edit.ts:43-50` 的 `removeParts` 沒有清 `exprs`、`mirrors`、`groups`、`gauges`；`edit.ts:6` 的 `newId` 會重用空出來的編號。
- 建議：刪零件時一起清掉這四處指到它的資料（或 ID 不重用）。
- 測試：`test/review/edit.review.test.ts`「R-005」。
- 狀態：已修（複驗：測試通過）

### R-006【1 錯的數據】左右鏡射不會鏡射加工特徵（孔、槽、圓角）
- 負責：主工作階段（`edit.ts:127` 的 mirror、`vars.ts:340` 的 mirroredDesign；加工板幫手的資料）。
- 重現：加工板在 y = +80 mm，孔在 at = [15, 10] mm（世界座標 y = 90 mm）。按「左右鏡射」後，複本的孔在 y = −70 mm，應該在 −90 mm。圓角的 `edge` 編號在多邊形反向後沒有跟著改，圓角會跑到另一個角。用變數設的左右同步，跟隨那一顆的 features 完全沒有同步。
- 建議：加一個 `mirrorFeatures(features, n)`：y 座標反號、slot 角度反號、頂點編號依反向順序換算。edit.mirror 和 mirroredDesign 都改用它。
- 測試：`test/review/edit.review.test.ts`「R-006」。
- 狀態：已修（複驗：鏡射後孔在 y = −90 mm；測試通過）

### R-007【2 壞掉的功能】匯入的檔案裡，彈簧連結缺 k、c、rest，整個介面會壞掉；連結 ID 重複照收
- 負責：主工作階段（`doc.ts:258-259` 的 sanitizeDoc）。
- 重現：`.robot.json` 的 links 放 `{id:'l1', kind:'spring', a, b}`，沒有數值。讀檔成功，但 `compile()` 丟出 `TypeError ... reading 'toPrecision'`（compile.ts:21）。compile 在 Workbench.tsx:55 的 useMemo 裡呼叫，專案沒有 ErrorBoundary，所以整個畫面會壞掉。重複的連結 ID 會原樣保留，`t_${id}` 這個 tendon 名稱就會重複；ID 帶引號還會弄壞 XML。
- 建議：sanitize 時用 `num()` 檢查 spring 的 k、c、rest，以及 gear、pin 的欄位；連結 ID 要檢查格式並去掉重複。
- 測試：`test/review/import.review.test.ts`「R-007」。
- 狀態：已修（複驗：測試通過）

### R-008【2 壞掉的功能】次要欄位壞掉，整份檔案就打不開
- 負責：主工作階段（`doc.ts:266`、`282`）。
- 重現：`allow: {}`、`allow: [null]`、`meshes: {m1: null}`、`poly: "abc"` 都會在讀檔或後續流程丟出 TypeError，介面顯示的是英文技術訊息。這和 doc.ts 註解寫的「壞資料丟掉，不讓整份失效」不符。
- 建議：每個欄位先檢查型別（`Array.isArray`、物件、`[number, number][]`），壞的只丟那一筆。
- 測試：`test/review/import.review.test.ts`「R-008」（4 項）。
- 狀態：已修（複驗：4 種壞欄位都能讀入；測試通過）

### R-009【1 錯的數據】匯入值沒有驗證：等級亂值讓公差抽樣的重量變 NaN；試驗秒數與 fixed 沒檢查
- 負責：主工作階段（`doc.ts:252`、`266`）。
- 重現：
  - 覆寫重量的等級設成 'Z'：標稱重量 0.5 正常，公差抽樣後卻是 NaN，因為 `doc.ts:128` 的 `byGrade['Z']` 是 undefined。
  - `trial.seconds: "abc"` 原樣保留；`1e9` 也照收，run.ts:56 會跑非常久（介面輸入框限制 1–120）。
  - `fixed: "no"` 被當成真，零件就被固定了。
- 建議：等級不是 A～D 就改成 D；trial 每個欄位用 `num` 檢查並套和介面一樣的範圍；fixed 用 `=== true`。
- 測試：`test/review/import.review.test.ts`「R-009」（3 項）。
- 狀態：已修（複驗：3 項測試通過）

### R-010【1 數據等級與標示】8 處等級標錯、來源對錯型號，或標示比規格書樂觀
- 負責：主工作階段（各零件原作者：零件擴充、引擎車電氣、結構強度幫手）。
- 抽查範圍：50 多個標 B 的數值逐一對照原廠資料，**沒有找到編造的數值**。下面是有問題的：
  - a. `drives.ts:122`：STS3215 的 70 °C 保護標 B，但引的 akizuki ST-3215-C044 規格書是 5–8.4 V、1:191、16 kg·cm 的版本，不是 12 V 1:345。應改 C，寫「同系列規格書＋暫存器出廠值」。同一行的重量 55 g 標 B、來源寫 Waveshare 頁，但那頁沒有重量（55 g 出自 C044 規格書）。
  - b. `automotive.ts:210`：EV14 0 280 158 038 的線圈電阻 12 Ω 標 B。規格書對這一型寫「See variations」，12 Ω 只列給賽車版。應改 C。規格書現行版日期是 28 Sep 2026，程式寫的是 27 Jan 2026。
  - c. `drives.ts:237`：MX-5 倒檔 4.696 標 C、引 racer.com 第三方摘要，但所引的 2019 MX-5 原廠規格表就有這個數字。應改 B、改引原廠。
  - d. 銅電阻溫度係數 0.00393：`thermal.ts:10` 標 C，`harness.ts:22` 標 B，同值同來源（IEC 60028），等級要一致。
  - e. `strength.ts:28`：6061-T6 的 E = 68.9 GPa 標 B，引的是 ASM/MatWeb 第三方資料庫；其他手冊值（EN 1993、engineeringtoolbox）都標 C。
  - f. `automotive.ts:147`：TPS7B6950 最低輸入 5.45 V 是用典型壓降 450 mV 算的，規格書（SLVSCJ8B）寫 100 mA 時最大壓降 800 mV，±3% 精度只保證在 6.5–40 V。起動壓降的判定（電瓶端 7.9 V 時是否還夠）會因此偏樂觀。應改成 5.8 V（最差）或 6.5 V。
  - g. `automotive.ts:172`：VNLD5090 標「導通電阻（25 °C）0.09 Ω」，DS9044 表 6 寫典型 46 mΩ、最大 90 mΩ。標籤要寫「最大值」。
  - h. `automotive.ts:306`：Ultra Motion A2 的連續推力 1200 N、速度 0.356 m/s、行程 197 mm 都標 B，但速查表每項都寫「Up to」，是整個系列不同導程與配置的最大值。1200 N × 0.356 m/s ≈ 427 W，同一顆做不到。限制說明要寫明，或依實際型號擇一。
- 較小（沒有寫測試）：
  - `engine.ts:16-32` 的扭力表常數與汽油密度 740.1 g/L 沒有逐值的等級與來源；GX200 在 0／600／1200 rpm 的外插點放在 B 級的 torqueScale 底下。
  - `electronics.ts:158`：busAdapter 重量 16 g 標 B，附註自己寫「可能含包裝」。
  - `automotive.ts:220`：P65-TWG 初級電流 7 A 是量測條件，被寫成「上限」。
  - `extra.ts:279`、`extra.ts:293`：Molicel 原廠只寫「Discharge Current」，程式寫成「最大連續」。
  - `drives.ts:208`：A25A 的慣量與怠速是 EPA「依類似引擎估計」，比較接近 D。
- 測試：`test/review/data.review.test.ts`（8 項失敗）。
- 狀態：已修（複驗：8 項測試通過。抽查：TPS7B6950 最低輸入改 5.8 V、C 級；VNLD5090 標籤寫「25 °C 最大值」；MX-5 倒檔改 B 並引原廠；A2 限制說明寫明「up to」不能同時成立。次要項目沒有寫測試，沒有逐一複驗）

### R-011【3／4 看不懂或小問題】一批小問題
- 負責：主工作階段。
- a.（4）`math.ts:171` 的 toEuler：輸入 (−120, 90, 70) 會得到 yaw 190°，超出 ±180°；接近 ±90° 時把 roll 設成 0，誤差最多約 0.08°。只影響介面角度欄位。測試：`test/review/minor.review.test.ts` a。
- b.（3）`Inspector.tsx:50` 引擎的「簡化接線」說明最後寫「這些零件與接法還沒有放進零件庫」，但 AUTOMOTIVE（保險絲、繼電器、點火線圈、電子節氣門、曲軸感測器）已經併進零件庫。應改成指到「汽油引擎車（真實電氣）」範例與這些零件。測試：`minor.review.test.ts` b。
- c.（3）開啟有程式的範例後，提示「這台附有控制程式（89 行），在上方『程式與測試』分頁」在切到「程式與測試」以後還一直顯示（2026-12-12 01:40 在手臂範例看到）。切過去就該收起。
- d.（3）`Inspector.tsx:49`：被變數或左右同步綁住的欄位只顯示「改了會被蓋回」，欄位本身沒有停用，使用者還是能改，然後被默默蓋回。應停用或加鎖頭圖示。
- e.（4）`harness.ts:201`：線接到不存在的腳位時（`pinOf(t)!`）丟 TypeError，整個設計檢查跟著中斷；analyze 遇到同樣情況不會。一般讀檔會濾掉，只有程式組裝的文件會遇到。
- f.（4）`pinout.ts:153-166`：直接拿零件 ID 當 Python 變數名。匯入的檔案 ID 若是 `2-YAW`，「把腳位設定加到程式開頭」會產生語法錯誤。
- g.（4）`doc.ts:256`：父子循環的零件讀檔時被默默丟掉（24 顆變 21 顆、線 38 條變 32 條），沒有任何提示。
- h.（4）`vars.ts:460`：有變數時，什麼都沒改的編輯也會多一步復原，並清掉重做紀錄（applyVars 每次都回傳新物件）。
- i.（4）`test/features.test.ts:276`「二十個孔的板，算一次不到一秒」在共用電腦上量到 1473 ms，是整套測試唯一的失敗。門檻跟機器負載有關，容易誤報。
- 待查：`worker.ts:53-54` 的 live() 程式結束後物理多跑 20 秒，那段時間如果掉電或發散，會送 crash 而不是 end，stats、heat 會遺失；live() 也沒有呼叫 `sim.dispose()`，每跑一次都會留下 MuJoCo 的記憶體沒有釋放。
- 狀態：全部已修（f 在第二次修正後複驗通過：pinout.ts:21 改用 py()，2-YAW 輸出 P_2_YAW）。
  - 複驗方式：a、b、e 用測試；c、d、g、h、i 讀程式確認。c 是 Workbench.tsx:89 切到程式分頁時收起提示；d 是 Inspector.tsx:73-91 被綁住的欄位 `disabled`；g 是 FileMenu.tsx:11 比對零件數並提示；h 是 useDoc.ts:14 沒有實際改動就直接返回；i 是門檻改成 3 秒並加註解。
  - f 第一次沒修完整：`pinout.ts:21` 產生匯流排伺服 ID 常數時用 `s.toUpperCase()`，沒有經過新加的 `py()`，ID 是 `2-YAW` 時仍輸出 `2-YAW = 1`。測試：`minor.review.test.ts`「R-011 複驗 f」。
  - 強度表小應力的顯示已修：小於 0.01 MPa 改用三位有效數字（Strength.tsx:6）。

## 幫手交件驗證（2026-12-12）

✓ 已接上且畫面有用到；◐ 部分；✗ 沒做。

| 交件 | 項目 | 狀態 | 證據 |
|---|---|---|---|
| automotive | 零件併入 TYPES | ✓ | doc.ts:15 |
| automotive | 範例「汽油引擎車（真實電氣）」 | ◐ | 主工作階段正在改，01:39 選單有、01:45 沒有；examples/index.ts 目前只有四個範例 |
| automotive | 模擬器驅動新電氣（保險絲、繼電器、低邊驅動、事件驅動引擎、起動馬達、電子節氣門、煞車、離合與換檔） | ✗ | sim.ts、compile.ts、circuit.ts 都還沒有 fuse、relay、lowside |
| automotive | 開範例時提示有程式 | ✓ | Workbench.tsx:111（但切頁後不收，見 R-011 c） |
| parts（extra） | 併入 TYPES | ✓ | doc.ts:15（FT5313M、FT5121M 的數據問題見 R-004） |
| features（加工板） | 型別、resolve、sanitize、Maker、Inspector 編輯器 | ✓ | doc.ts:34、121、251；Inspector.tsx:94 |
| features | 鏡射 | ✗ | 見 R-006 |
| harness（線材） | 線徑壓降表、峰值電流、checks、存檔 | ✓ | Harness.tsx、checks.ts:105、doc.ts:269 |
| harness | 零件與成本列出線材用量 | ✗ | bom.ts、Bom.tsx 沒有線材 |
| strength（結構強度） | checks、強度表 | ✓ | checks.ts:103、Overview.tsx:28（多點支撐算錯，見 R-001） |
| terrain（場地） | 「測試場地」加入 | ✓ | Overview.tsx:30、Terrain.tsx |
| terrain | 範例清單加場地範例（建議項） | ✗ | examples/index.ts 沒有 |
| tree（結構樹） | groups、Tree 換上、多選、隱藏、只顯示 | ✓ | doc.ts:80、Workbench.tsx:23、243 |
| vars（變數） | vars/exprs/mirrors、sanitize、change 管線、Vars 分頁 | ✓ | doc.ts:82-84、useDoc.ts:49、Workbench.tsx:291 |
| vars | Inspector 標出被綁的欄位 | ◐ | 只有提示，欄位沒停用（R-011 d）；刪除零件不清綁定（R-005） |
| vars | emptyDoc 預設值 | ✗ | doc.ts:87 沒加（sanitize 會補，影響小） |
| plain／insight（判讀） | 設計判讀、移過去看、白話用語、等級文字 | ✓ | Overview.tsx:21、26；Inspector.tsx:11、67、101（串聯電池算錯見 R-003） |
| plain | axisText、dirText、placeText、gradeText | ✗ | src/ui 沒有地方用到 |
| icons（圖示） | 零件庫、結構樹、工具列、模式、來源等級徽章 | ✓ | Library.tsx:18、Tree.tsx:108、Workbench.tsx:236-258 |
| icons | 接線、判讀卡、強度表、線材表的判讀圖示；Inspector 按鈕（複製、鏡射、刪除）；拖曳游標與按鍵提示 | ✗ | WireSide、Insight、Strength、Harness、Inspector 都沒匯入 icons；使用者要求「每樣東西要有圖示」 |

## 已核對、確認正確（不需要修）

- 存檔→讀檔：五個範例欄位、數值、順序完全一致。磁吸門檻確實夾在 4–15 mm（Viewport.ts:123）。鏡射四元數、關節角與範圍反號正確。變數循環參照會被擋下。
- 物理公式：馬達 R、ke、kt、摩擦；驅動板損耗；銅溫度係數；單節點與兩節點熱模型（時間常數、穩態、到上限時間）；降壓板電流；電池壓降與發熱；AWG 直徑與電阻；線材往返壓降；懸臂與簡支樑應力、撓度、Euler 挫屈；扭轉（Roark、Bredt、開口薄壁）；角材斷面性質；傾倒角；爬坡角；四元數與慣量轉換；平行軸定理；空氣阻力；感測器 LSB 換算；Wilson 區間。
- 數據：Pololu 25D／37D、STS3215／STS3250、FS5115M、FS5106B、FT5313M 規格書值、Honda GX200、Molicel P45B／P28A、VNH5019、Pololu 2831、VARTA E38、Littelfuse ATOF、Panasonic CB、Yuasa NP7、Bosch EV14／P65-TWG／FP165-E／ETB／HA-P2、起動馬達負載點、TPS7B69、VNLD5090、LSM6DSO、Prusament PLA、MX-5 齒比、PowerStream 載流量，都和原廠資料一致。
- 介面：平衡車「只靠一點或一條線著地」說明正確（atan、重心 96 mm）；平板傾倒角 87.1° 手算一致（atan(30/1.5)）；鋁板 100×60×3 mm 重 48.6 g 手算一致；固定在桌上的手臂已改成「底座鎖在世界上，只能推某個零件」；手臂執行 PASS，肘伺服電流與扭力比 1.08 N·m/A 和規格一致。
- 公差模擬（每個範例 20 台，2026-12-12）：平衡車推 6 N、汽油引擎車、桌上手臂、小型人形都是 20／20 過關。

## 這一輪沒做完

- 3D 拖曳吸附、加關節、接線、推一下、公差模擬：只做了放零件（伺服放到板上會坐上去、提示吸附位置、設計檢查無重疊），沒有逐個範例完整操作。主工作階段一直在改檔，頁面約每 1–2 分鐘重新載入一次，操作常被打斷。建議等主程式穩定後再做一輪介面全流程。
- 「汽油引擎車（真實電氣）」範例：審查時從選單消失，沒有在瀏覽器裡走過。

## 第二輪：料件工坊與新致動器（2026-12-12）

複驗範圍：料件工坊（partTypes）、步進馬達與無刷馬達的裝置種類、`models/stepper.ts`、`models/bldc.ts` 接進模擬、circuit、pinout。
基線：tsc 沒有錯誤、981 項測試全過、vite build 通過。

### R-012【2 壞掉的功能】自訂步進馬達、無刷馬達、驅動板、電調沒有必填規格，缺值會讓模擬變成 NaN
- 負責：主工作階段（`src/core/partSchema.ts`）。
- 重現：用「匯出零件」把內建 `nema17x38` 匯出成自訂零件（id 改成 u_ 開頭），刪掉 `inductance`、`steps`、`holding`、`resistance`，`validatePart()` 還是 ok。`mn3110` 刪掉 `kv`、`resistance`、`polePairs` 也一樣。這樣的步進馬達接到內建 DRV8825 後，`stepperFromSpec` 得到 L = NaN，`step()` 回傳的電流與扭矩都是 NaN，送進 `rail.take()` 後整個供電與模擬都會變成 NaN。
- 證據：`partSchema.ts:89` 的 `DATA_DEVICES` 已經加了 stepper、stepDriver、bldc、esc，但 `partSchema.ts:94-107` 的 `DEVICE_SPEC` 沒有這四種。所以 `partSchema.ts:434` 的必填檢查和單位檢查（例如電感要 H，不能寫 mH）都沒有作用。
- 建議：`DEVICE_SPEC` 補上四種：
  - stepper：steps、resistance Ω、inductance H、rated A、holding N·m、rotorInertia kg·m²，加上熱參數。
  - stepDriver：maxCurrent A、rds Ω、vMin／vMax V、tshut °C。
  - bldc：kv rpm/V、resistance Ω、noLoadCurrent A、polePairs、rotorInertia、maxCurrent。
  - esc：continuous A、ron Ω、熱參數。
  另外，`stepperFromSpec`／`bldcFromSpec` 遇到非有限值時應拒絕建立，並在設計檢查列出。
- 測試：`test/review/forge.review.test.ts`（7 項失敗）。
- 狀態：已修，複驗通過（test/review 58/58；stepper.ts:105 stepperUsable 擋缺規格不出 NaN；checks.ts:107 列「缺規格」錯誤）。

### 第二輪核對過、確認正確
- `models/stepper.ts`：
  - k_m 由保持轉矩反推，T_hold = √2·k_m·I。
  - 定位轉矩週期是每個全步一次（4N_r）。
  - 斬波用的平均電壓：在一個子步長內剛好追到目標。
  - 關斷時電流經二極體回流到零，不反向。
  - 失步門檻 2 個全步、每次跳 4 個全步。
  - 拉出轉矩 dq 解析式 i_q,max = (VZ − R·k_m·ω)/Z²，自行推導一致；方波基本波 4V/π。
- `models/bldc.ts`：
  - 六步換相：線間 Ke = 1/Kv_rad、T = Ke·i、電源電流 = d·i，限流時反解占空比。
  - FOC：λ = Ke/√3、T = (√3/2)·Ke·i_q、電壓上限 Vdc/√3、電壓圓上 i_q 的二次式範圍。
  - 電調損耗 1.5·(R_on/2)·i_q²，和三相有效值一致。
- `circuit.ts`：
  - 步進馬達：單一線圈內兩條對調、或兩組線圈整組對調，都會反轉。
  - 無刷馬達：三條相線用排列的奇偶判斷，換任兩條反轉，循環換位不反轉。
- `sim.ts`：
  - 步進馬達：EN 低電位致能，沒接時用板上的下拉；轉子慣量與阻尼放在關節上，模型的 B 設 0，不重複算。
  - 無刷馬達：相線對調用 sign 處理轉速與扭矩。
  - 兩者的轉子慣量都放進 armature。

### R-013【1 錯的物理】步進驅動器選「全步」時，每相電流算成設定值的 100%，實際只有 71%
- 負責：主工作階段（`src/core/models/stepper.ts`）。
- 重現：`microsteps: 1`、設定電流 I = 1 A，靜止時 `step()` 給 ia = ib = 1.00 A；`holdingAt()` = √2·k_m·I。
- 證據：DRV8825（SLVSA73F 的細分相位表）和 A4988 的全步模式，都是走細分表上 45° 的那一格，兩相各為設定電流的 cos 45° ≈ 71%。Pololu 兩個產品頁的「current limiting」段落也寫，全步模式時線圈電流只有設定值的約 70%。電流向量大小因此和細分模式一樣，都是 I。
  `stepper.ts:96-99` 的 `targets()` 在 microsteps = 1 時給每相 ±I，`holdingAt()`、`pullOut()` 也乘了 √2。結果是全步模式的保持轉矩高估 41%、銅損與驅動板發熱高估 2 倍。
  模型檔頭寫「全步、兩相激磁 → T_hold = √2·k_m·I_rated」，這是用額定電流反推馬達常數，那裡沒有錯；錯的是驅動器在全步時給的電流。
- 建議：驅動器的全步模式改成每相 ±I/√2（`holdingAt`、`pullOut` 的 amp 一律用 I）。如果之後要支援「不經過細分表的全步驅動器」，再另外加選項。
- 測試：`test/review/stepper.review.test.ts`（2 項失敗）。
- 狀態：已修，複驗通過（stepper.ts:98 全步每相 I/√2；test/review 58/58）。

### R-014【3 看不懂或不順】步進驅動器的設定電流被悄悄降到「不加散熱上限」
- 負責：主工作階段（`src/core/models/stepper.ts` 的 stepperFromSpec、`sim.ts:235`）。
- 重現：DRV8825 的「設定電流」欄位可以填到 2.2 A。填 2.0 A 時，`stepperFromSpec` 用 `Math.min(I, driver.maxCurrent)`，模擬實際用的是 1.5 A，介面上沒有任何提示。
- 影響：真實世界裡，電位器調到 2 A 就是 2 A；不加散熱的話，晶片會過熱關斷。現在模擬給的扭力比設定值小 25%，卻不會出現過熱，兩邊都和實物不同。
- 建議：模擬用使用者設定的電流，讓驅動板的升溫模型決定會不會過熱關斷（`boardHeat` 已經有了）。設計檢查在設定電流超過 1.5 A 時提醒「要加散熱片」，超過 2.2 A 時報錯。
- 測試：`test/review/stepper.review.test.ts`「R-014」。
- 狀態：已修，複驗通過（stepper.ts:183 只夾到加散熱上限；checks.ts:109–113 超過不加散熱上限給警告、超過加散熱上限給錯誤）。

## 第三輪：actuators2.ts 規格書核對（2026-12-12）

我逐一打開原廠頁面和規格書核對。以下各點都核對正確：

- nema17x38、nema17x47 的大部分數值
- DRV8825、A4988 的電壓、電流、檢流電阻、導通電阻、過熱溫度
- D5065、MN3110、ODrive S1、XRotor
- Lee 三種彈簧（用公式驗算過 k）
- Sava 鋼索、AmSteel 繩
- CJ2 理論出力
- RC50 的 700 bar × 0.99 in² ≈ 45 kN

測試檔：`test/review/actuators2.review.test.ts`（目前 7 個失敗）。

### R-015【1 錯的物理】步進驅動板少了 RST、SLP 腳：實物預設不會動，模擬卻會動
- 負責：主 session
- 重現：
  1. 放 DRV8825 或 A4988，只接 VMOT、GND、STEP、DIR，EN 不接。
  2. 模擬裡馬達會轉（sim.ts:366：EN 沒接就視為致能）。
- 證據：
  - Pololu 2133 寫：SLEEP 經 1 MΩ、RESET 經 100 kΩ 下拉。原文「These default RESET and SLEEP states are ones that prevent the driver from operating; both of these pins must be high to enable the driver」。
  - Pololu 1182 寫「the RST pin is floating; … connect it to the adjacent SLP pin … to enable the board」。
  - 程式腳位（actuators2.ts:232、:251）只有 VMOT、GND、(VDD)、STEP、DIR、EN 和馬達線。
  - a4988 的 limits 寫「EN 沒接時板上下拉」，但原廠頁沒這句話；Allegro 規格書也只列 MS1 到 MS3 有下拉。
- 建議：
  - 兩塊板加上 RST、SLP 腳，模擬時要求兩腳都接高才致能（DRV8825 的 SLP 預設下拉）。
  - 至少要在 limits 寫明「假設 RST、SLP 已接高，實物需跳線」。
  - A4988 的 EN 說明改成「浮接，建議接 GND」。
- 測試：R-015 三條
- 狀態：已修，複驗通過（腳位加 RST、SLP 及上下拉；circuit.ts:244–260 算固定電位並提醒；sim.ts:368 RST、SLP 為 1 且 EN 為 0 才致能；test/review 65/65）。小建議：A4988 的 SLP 上拉可升 B，Pololu 2133 原文「the A4988 has an internal pull-up on its SLEEP pin」；sim.ts:364 舊註解「沒接時板上下拉」還在。

### R-016【4 小問題】DRV8825、A4988 重量原廠有寫，卻標成 D
- 負責：主 session
- 證據：
  - actuators2.ts:229、:248 都寫 `d('重量', 0.0015)`。
  - Pololu 2133/specs 寫「Weight: 1.6 g」，1182/specs 寫「Weight: 1.3 g」（不含排針）。
- 建議：改成 `b(1.6 g)`、`b(1.3 g)`，來源填 /specs 頁，並註明不含排針。
- 測試：R-016 兩條
- 狀態：已修，複驗通過。

### R-017【3 看不懂】nema17x47（Pololu 1200）是六線馬達，說明卻寫四條線；額定值可能是半繞組（待查）
- 負責：主 session
- 證據：
  - nema17() 共用的 limits（actuators2.ts:50）寫「四條線 1A、1B、2A、2B」。
  - Pololu 1200 寫「six color-coded wires」，接雙極驅動器時黃、白中心抽頭不接。
  - 規格表的 1.2 A、3.3 Ω 只註「Per coil」，沒說是半繞組還是串聯。
  - 如果是半繞組：4 V ÷ 1.2 A = 3.3 Ω。雙極串聯時應為約 6.6 Ω、約 11 mH、約 0.85 A。這也能解釋程式註解提到的矛盾：拉出曲線低速段約 45 N·cm，比保持轉矩還高。
- 建議：
  - 六線款的 limits 改寫成「六條線，中心抽頭黃、白不接」。
  - R、L、I 加註「可能是半繞組值，未證實」，等實測紅–藍與紅–白之間的電阻。
- 測試：R-017 一條（只測文字部分）
- 狀態：已修，複驗通過（文字部分；半繞組問題仍待實測）。

### R-018【4 小問題】RC50 名稱噸數、XRotor 的 V+ 最低電壓沒有出處
- 負責：主 session
- 證據：
  - RC50 名稱寫「4.9 t」，但 45 kN = 4.59 公噸 = 5.06 美噸，對不上（actuators2.ts:438）。
  - maxP、capacity 引用產品頁，但頁面文字裡沒有這兩個數，可能出自型錄 RCC。
  - XRotor 的 V+ 腳寫 `min: 9`（actuators2.ts:325），沒有等級和來源，應該是 3S × 3.0 V 推出來的。
- 建議：
  - 名稱改成「5 ton（45 kN）」。
  - maxP、capacity 的來源改指型錄。
  - V+ 最低電壓加註「3S × 3.0 V（C）」。
- 測試：R-018 一條（RC50 名稱）
- 狀態：已修，複驗通過。

待查（沒核到）：
- SMC CJ2、SYJ3000、Marzocchi ALP1、Shell Tellus 的型錄數值
- RC50 的面積、油容量（型錄 PDF）
- SOYO 47 mm 規格書的電阻公差
- SOYO 38 mm 拉出曲線的逐點數值

## 第四輪：Arduino C++（模擬 API）交接驗收（2026-12-12）

交接說明：notes/handoff/arduino.md。負責的是「RobotBench Arduino C++ 程式支援」session（local_64b36519）。

基線：
- tsc 乾淨
- 38 個測試檔、1014 個測試全過
- build 通過

測試檔：`test/review/arduino.review.test.ts`（目前 8 個失敗）。

核對正確的項目：
- 時間：`millis`、`micros` 是 32 位元，溢位和實機一樣
- Print 輸出格式：`println` 換行是 `\r\n`；超過範圍印 ovf，另有 nan、inf；負數用 HEX 印成補數
- Servo：544～2400 µs；小於 500 當角度
- ESP32Encoder：倍頻 4、2、1
- Wire：位址沒回應時回傳 2；重新起始後接讀取，合成一次呼叫
- `analogWrite(255)` 是全開
- `ledcAttach` 的位元數上限檢查
- `.ino` 前處理（自動補函式宣告，行為和 Arduino IDE 相同）
- 編譯器下載的取消與快取完成記號

### R-019【2 壞掉的功能】`ledcChangeFrequency` 和 2.x 寫法的 `ledcWriteTone` 沒有把新頻率送到腳上
- 重現：
  - `ledcAttach(27,1000,8); ledcWrite(27,128); ledcChangeFrequency(27,2000,8);` → 腳上仍是 1000 Hz。
  - `ledcSetup(0,1000,8); ledcAttachPin(27,0); ledcWriteTone(0,440);` → 腳上完全沒有輸出。
- 證據：
  - core.cpp 的 `ledcChangeFrequency` 只改了結構裡的頻率，沒有呼叫 `ledcOut`。
  - `ledcWriteTone` 寫了 `if (!oldApi) ledcOut`，所以 2.x 寫法不會輸出。
  - 實機的 `ledcChangeFrequency` 會立刻呼叫 `ledc_timer_config`（arduino-esp32 esp32-hal-ledc.c）。
- 影響：用改頻率控制步進馬達速度的程式（STEP 腳的速率就是 PWM 頻率），在模擬裡速度不會變。
- 建議：兩個函式都在最後對所有接到該通道的腳重送一次輸出（沿用 `ledcWrite` 裡 oldApi 的迴圈）。
- 測試：R-019 兩條
- 狀態：已修，複驗通過（core.cpp 新增 ledcRefresh，ledcWrite、ledcWriteTone、ledcChangeFrequency 都會重送到腳上）。

### R-020【4 小問題】ESP32 的 PWM 責任比算成 duty ÷ (2^位元 − 1)，實機是 duty ÷ 2^位元
- 重現：`analogWrite(27,128)` 得到 50.20%，實機是 50.00%；`ledcWrite(27,255)`（8 位元）得到 100%，實機是 255/256。
- 證據：
  - Arduino.h 的 `analogWrite` 和 core.cpp 的 `ledcOut` 都用 `top = 2^n − 1`。
  - arduino-esp32 的 esp32-hal-ledc.c 寫 `max_duty = 1 << resolution`，只有 duty 大於 max_duty 才夾住。
  - `analogWrite` 會把最大值（255）對到 max_duty，所以 `analogWrite(255)` 是全開。
- 建議：
  - ledc：duty ÷ 2^n，最多夾到 1。
  - analogWrite：v 等於 2^n − 1 時全開，否則 v ÷ 2^n。
- 測試：R-020 兩條失敗；`analogWrite(255)` 全開那條目前通過，修改時不要弄壞。
- 狀態：已修，複驗通過（ledcOut 改成 ÷2^n；analogWrite 的最大值對到全開）。

### R-021【3 看不懂】`Serial1`、`Serial2` 的單一位元組 write 會被緩衝，要等到下一次讀取或 loop 結束才送出
- 重現：`Serial2.write(0xFF); delay(50); Serial2.write(0xFE);` → 第一個位元組在 50 ms 才送出，和第二個合成一次 `uart_write`（實測 `uart_write[17,1000000,"fffe"]@50060`）。
- 證據：core.cpp 的 `HardwareSerial::write(uint8_t)` 只放進 `_out`；`delay` 不會觸發送出。實機呼叫當下就進 FIFO 開始傳送。
- 建議：任何花時間的硬體呼叫（`sleep_us`、`pin_*`、`pwm_*`、`i2c_*`）之前先送出待傳的資料；或者在 `delay`、`delayMicroseconds` 開頭呼叫 `__rb_tx_flush_all()`。
- 測試：R-021 一條
- 狀態：已修，複驗通過（runtime.ts:202 在硬體呼叫前呼叫 __rb_tx_flush）。

### R-022【1 錯的物理或數據】板子自稱「Arduino core 3.x」，`Serial1`、`Serial2` 預設腳位卻是 2.x 的 9/10、16/17
- 重現：`Serial2.begin(115200)` 不指定腳位 → 模擬送到 GPIO17。依 3.x 的原始碼，實機會送到 GPIO25。
- 證據：
  - boards.ts：`rx1: 9, tx1: 10, rx2: 16, tx2: 17`。
  - arduino-esp32 master 的 cores/esp32/HardwareSerial.h（CONFIG_IDF_TARGET_ESP32）：RX1 26、TX1 27、RX2 4、TX2 25。
  - GPIO 9、10 接快閃記憶體，boards.ts 自己的 `pins` 也把它們列為不能用。
  - arm.ino 有明寫 16、17，所以範例不受影響。
- 建議：
  - 改成 26/27、4/25，並在旁邊註明出處。
  - 要確認 3.0.0 正式版的 tag 是否已經是這組值。
  - 如果要保留 2.x 的 16/17，板子名稱和 limits 要寫清楚，並提醒使用者明寫腳位。
- 測試：R-022 兩條
- 狀態：已修，複驗通過（26/27、4/25）。已核對 3.0.0 tag 的 HardwareSerial.h 也是 RX1 26、TX1 27、RX2 4、TX2 25；2.0.17 是 9/10、16/17。

### R-023【4 小問題】升級 @yowasp/clang 後，舊版本約 104 MB 的快取不會清掉
- 證據：快取名稱是 `robotbench-clang-<版本>`，但 src 裡沒有任何 `caches.delete` 或 `caches.keys`。
- 建議：下載完成後刪掉名稱以 `robotbench-clang-` 開頭、但不是目前版本的快取。
- 測試：R-023 一條（靜態檢查）
- 狀態：已修，複驗通過（compiler.worker.ts:60 會刪除舊版本的快取）。

其他觀察（不算缺陷，沒寫測試）：
- `Stream::parseInt`、`parseFloat` 會用 `readString` 一次讀完所有資料，不會停在第一個非數字字元。`readString` 也不等 setTimeout。例如輸入 "12,34" 時，34 會被丟掉。目前 `Serial` 收不到輸入，這只影響 `Serial1`、`Serial2`，建議在交接文件寫明。
- `map()` 在 in_max 等於 in_min 時，ESP32 回傳 −1，這裡回傳 out_min。
- 離線時的錯誤說明，我也沒在瀏覽器裡實測。

追加複驗（Arduino 後續修改，2026-12-12）：
- 改過的 parseInt、parseFloat、readString、readStringUntil 都和 Arduino Stream.cpp 的邏輯一致：先跳過非數字字元，'-' 只在開頭有效，數字讀到非數字就停，每個字元最多等 setTimeout() 毫秒。
- map() 在輸入範圍為 0 時回傳 −1。
- test/arduino.test.ts 加上 test/review 共 88 條，全部通過。
- 第二次追加複驗（主 session 要求）：
  - runtime.ts 的 deliver()：`if (ev.enc) { … } else this.snap.set(irq.pin, …)` 已加上大括號，else 正確接在 `if (ev.enc)` 上。
  - 編碼器分支沒有變動；轉速、開關分支在 ISR 裡會拿到觸發邊緣當下的電位。
  - tsc 乾淨，vitest 1027/1027 通過，build 通過（index 1,939.60 kB）。
  - 離線提示是用「fetch 一律失敗」模擬，沒有真的斷網測，可以接受。
  - 結論：Arduino 這批可以 push。
