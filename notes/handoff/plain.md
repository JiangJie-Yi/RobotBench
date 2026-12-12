# 白話介面與設計判讀交接（`plain.ts`、`insight.ts`、`Insight.tsx`）

新檔案，沒有改任何既有檔案：

- `src/ui/plain.ts`：白話對照（純函式）
- `src/core/insight.ts`：設計判讀（純函式）
- `src/ui/Insight.tsx` ＋ `src/ui/insight.css`：判讀清單元件（class 前綴 `ins-`，元件自己 import CSS）
- `test/insight.test.ts`：18 項

不需要新增 Doc 欄位。

## 1. 把判讀掛到「總覽」

建議放在 `Overview.tsx` 的數字（總重、重心高）下面、`<Checks>` 上面：

```tsx
import { useMemo } from 'react';
import { insight } from '../core/insight.ts';
import { Insight } from './Insight.tsx';

// Overview 裡（R、P、findings 都已經有）
const items = useMemo(() => insight(doc, R, P, findings), [doc, R, P, findings]);
<Insight items={items} select={select} focus={focus} />
```

- `Insight` 的 props：`{ items, select(ids: string[]), focus(at: Vec3) }`。
- `focus` 需要主工作階段補：`Viewport` 目前只有 `look('part', id)`，沒有「看某一點」。可以加一個 `lookAt(p: Vec3)`，在 `Workbench` 傳 `focus={(p) => view.current!.lookAt(p)}` 給 `Overview` 再轉給 `Insight`。暫時沒有的話，可以傳 `() => {}`，按鈕還是會出現但不動；或先用 `select(item.parts)` 加 `look('part', parts[0])` 代替。
- `insight()` 會把設計檢查的 bad／warn 也轉成卡片（加上標題與「怎麼改」）。`<Checks>` 保留沒關係（它有「放到地面」「允許重疊」按鈕）；想只留一份，可以把 `<Checks>` 收到折疊裡。
- 計算量：每次 `doc` 變動跑一次，整個測試檔（含四個範例）跑完約 50 ms；拖曳時若覺得卡，可以只在 `checking` 為 false 時算。

### 回傳格式

```ts
interface Insight {
  title: string; verdict: 'good' | 'watch' | 'bad'; why: string; fix: string;
  basis: string;          // 多加的：怎麼算、門檻與來源（元件放在「怎麼算的」折疊裡）
  parts: string[]; at?: Vec3;
  kind: 'mass' | 'tip' | 'climb' | 'actuator' | 'battery' | 'check';
}
```

已經依「要改 → 要注意 → 沒問題」排好。

## 2. 判讀內容與門檻（全部在 `LIMITS`，`on('2026-12-11')`）

| 項目 | 算法 | 門檻 |
|---|---|---|
| 會不會倒（每個最上層零件組一張） | 著地點（最低點 1.5 mm 內，和 `supportMargin` 同法；輪子收成沿輪軸的一條線、滾珠收成一點）取凸包；傾倒角 = atan(b / h)，b 是重心到最近邊緣的水平距離，h 是重心離地高 | 要改：< atan(1/12) = 4.76°（C 級，ADA 2010 405.2 輪椅坡道上限）；要注意：< 15°（D 級假設）。有慣性感測器時把「要改」降為「要注意」並說明靠程式平衡。底座鎖在世界上的，照算但註明「沒鎖時」 |
| 爬坡（直流馬達直接帶輪子時） | asin(Σ 連續扭力 ÷ 輪半徑 ÷ 重量) | 要改：< 4.76°；要注意：< 2 × 4.76°（倍數 D 級假設）。不算打滑 |
| 每顆馬達出力餘裕 | 懸空的關節用 `checks.ts` 的 `holding()`；外側有零件著地的（腿、輪子）改用地面反力：外側重量 × 力臂 ＋ 地面反力 × 腳底到轉軸的距離。地面反力 1 處全部、2 處槓桿、3 處以上最小平方（假設剛體、地面不變形） | 要改：需要 ≥ 堵轉扭力；要注意：剩不到 30%（D 級假設）。可用扭力取原廠額定（`continuous`），沒有就用堵轉一半（直流馬達最大功率點）。「沒問題」的合成一張卡 |
| 總重 | 列最重三個零件與比例 | 跟著馬達與爬坡項目的最差結果 |
| 靜止續航 | 電池容量 × 可用比例 ÷（控制板耗電 ＋ Σ 撐住姿勢的扭力 ÷ 每安培扭力 ＋ 待機電流；直流馬達再加空轉電流） | 要改：< 10 分鐘；要注意：< 30 分鐘（都是 D 級假設）。是最樂觀估計，文字有說明 |

四個範例目前的判讀：平衡車「只靠一條線著地、要靠程式平衡」（要注意），其他沒問題；汽油引擎車全部沒問題（傾倒角 61°）；桌上手臂全部沒問題（註明底座實際要鎖）；小型人形「傾斜 9.5° 就會倒」（要注意），16 顆伺服都還有 ≥ 93% 力氣。

## 3. 套用白話覆寫表（`plain.ts`）

| 用在哪裡 | 現在 | 換成 |
|---|---|---|
| `Inspector.tsx`「說明」折疊 | `t.desc`、`t.limits` | `const pl = plainOf(p.type)` → `pl.desc`、`pl.limits`（`plainOf` 沒有覆寫時退回型錄原文） |
| `Library.tsx` 零件按鈕的小字 | `t.desc` | `plainOf(id).desc`（搜尋字串可以兩者都放，舊關鍵字還找得到） |
| `Inspector.tsx`「裝在」下拉、`Overview.tsx` `NewLink` 的接點下拉 | `` `${x.name}・${f.label}${f.moving ? '（會動）' : ''}` `` | `` `${x.name}・${frameText(f.label, f.moving)}` ``；或 `placeText(x.name, f.label, f.moving)` 得到「左膝的轉動的正中心（裝在這裡會跟著轉）」這種整句 |
| `Inspector.tsx` 規格旁的 A/B/C/D 徽章 | `GRADES` 表 | 徽章文字 `gradeText(g).word`（實測／原廠／推算／假設），`title` 放 `gradeText(g).note`；下拉選單可用 `` `${gradeText(g).word}：${gradeText(g).note}` `` |
| 位置欄位 `x`、`y`、`z`、`繞 x`… | 字母 | `` `${axisText(k)}（${k}）` ``、`` `繞${axisText(k)}軸` `` |
| 任意方向（例如關節轉軸） | 向量 | `dirText(v)` → 前後／左右／上下 |

- `PLAIN` 涵蓋 `TYPES` 的每一個零件（測試會檢查；新增零件時沒寫覆寫會讓測試失敗，提醒補白話）。
- 馬達說明裡的轉速與堵轉數字是從型錄原文用正規式讀出來的，不重打，型錄改了會跟著變。
- `FRAME_WORDS` 列出型錄裡所有接點名稱；沒列到的原樣顯示。

## 4. 限制

- 只看目前的靜止姿勢；動作中的加速度、衝擊、耗電要看測試結果。
- 腳著地時的分攤是剛體假設；兩腳以上、重心在支撐面外時把負的反力歸零再按比例分。
- `designChecks` 的「撐不住」仍以外側懸空計算，腿的關節數字可能和判讀卡不同（判讀卡有寫是用地面反力算的）。
- 爬坡不算打滑和滾動阻力；引擎車沒有做爬坡／馬力判讀。
- 續航沒有算降壓板效率與 PWM 伺服的實際耗電，偏樂觀。

## 5. 驗證

- `npx vitest run --dir test insight`：18 項通過（傾倒角公式與門檻、方塊的 b、h、底面大小、爬坡與地面分攤公式、伺服懸臂扭力 = 重量 × 距離與三段判定、四個範例的判讀、白話表覆蓋全部零件且沒有「z=」「軸向為」這類詞）。
- `npx tsc --noEmit`：這次新增的檔案沒有錯誤。檢查當下（2026-12-11 15:12）只有 `test/features.test.ts` 有 2 個型別錯誤，那是別的工作階段正在改的檔案，與這次無關。
- 沒有開瀏覽器看畫面；元件的樣子未經目視確認。
