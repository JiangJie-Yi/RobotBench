// 產生 notes/uiux/icons.html（圖示總覽，可直接用瀏覽器開）。
// 用法：在 RobotBench 資料夾執行 `node notes/uiux/make-icons-html.mjs`
// 不會啟動伺服器，只用 Vite 在記憶體裡載入 src/ui/icons.tsx。
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
const vite = await createServer({ root, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null }, css: { postcss: {} } });
try {
  const need = createRequire(new URL('../../package.json', import.meta.url));
  const { createElement } = need('react'), { renderToStaticMarkup } = need('react-dom/server');
  const I = await vite.ssrLoadModule('/src/ui/icons.tsx');
  const { TYPES: CORE } = await vite.ssrLoadModule('/src/core/doc.ts');
  // 加工板還沒併進 TYPES 時也列出來
  const { FEATURED } = await vite.ssrLoadModule('/src/core/parts/featured.ts').catch(() => ({ FEATURED: {} }));
  const TYPES = { ...FEATURED, ...CORE };
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  const icon = (name, size = 28, cls) => renderToStaticMarkup(createElement(I.Icon, { name, size, className: cls }));
  const sections = [...new Set(I.ICON_NAMES.map((n) => I.ICONS[n].section))];
  const cards = sections.map((s) => `<h2>${s}</h2><div class="grid">${I.ICON_NAMES.filter((n) => I.ICONS[n].section === s).map((n) => `<figure title="${n}">${icon(n, 32, s === '判讀' ? `tone-${n}` : undefined)}<figcaption><b>${esc(I.ICONS[n].label)}</b><code>${n}</code></figcaption></figure>`).join('')}</div>`).join('');
  const groups = [...new Set(Object.values(TYPES).map((t) => t.group)), '我的'];
  const rows = groups.map((g) => `<tr class="grp"><td>${icon(I.iconFor(g), 20)}</td><td colspan="3"><b>${esc(g)}</b></td></tr>` + Object.entries(TYPES).filter(([, t]) => t.group === g).map(([id, t]) => `<tr><td>${icon(I.iconFor(id), 20)}</td><td>${esc(t.name)}</td><td><code>${id}</code></td><td><code>${I.iconFor(id)}</code></td></tr>`).join('')).join('');
  const sizes = ['catMotor', 'busServo', 'mate', 'warn', 'gradeD'].map((n) => `<div class="sizes">${[14, 16, 18, 20, 24, 32].map((z) => icon(n, z)).join('')}<span>${esc(I.ICONS[n].label)}</span></div>`).join('');
  const tones = ['good', 'warn', 'bad', 'info'].map((t) => `<li>${renderToStaticMarkup(createElement(I.ToneIcon, { tone: t }))} ${esc(I.ICONS[t].label)}</li>`).join('');
  const grades = ['A', 'B', 'C', 'D'].map((g) => renderToStaticMarkup(createElement(I.GradeBadge, { grade: g, words: true }))).join(' ');
  const css = readFileSync(new URL('../../src/ui/icons.css', import.meta.url), 'utf8');
  const html = `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><title>RobotBench 圖示總覽</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root { --ink:#1b2521; --dim:#5b6963; --line:#c5cec7; --paper:#f4f6f3; --pine:#234a42; --signal:#b84a18; font:14px/1.55 "Noto Sans TC","Microsoft JhengHei",system-ui,sans-serif; color:var(--ink); background:var(--paper); }
body { margin:0 auto; padding:24px 28px 60px; max-width:1180px; }
h1 { font-size:20px; margin:0 0 4px; } h2 { font-size:15px; margin:28px 0 10px; border-bottom:1px solid var(--line); padding-bottom:4px; }
p { margin:0 0 8px; color:var(--dim); }
.grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(118px,1fr)); gap:8px; }
figure { margin:0; background:#fff; border:1px solid var(--line); border-radius:6px; padding:14px 6px 8px; text-align:center; }
figure:hover { border-color:var(--pine); }
figcaption b { display:block; font-weight:600; font-size:13px; margin-top:6px; }
code { font:11px Consolas,monospace; color:var(--dim); }
.sizes { display:flex; align-items:end; gap:14px; margin-bottom:8px; } .sizes span { color:var(--dim); font-size:12px; }
table { border-collapse:collapse; width:100%; font-size:13px; background:#fff; } td { border-bottom:1px solid var(--line); padding:4px 8px; vertical-align:middle; }
tr.grp td { background:#e9ede8; }
ul.tones { list-style:none; padding:0; display:flex; gap:22px; } ul.tones li { display:flex; gap:6px; align-items:center; }
.dark { background:#1d2126; color:#dfe5e1; padding:12px; border-radius:6px; display:flex; gap:14px; flex-wrap:wrap; }
.cols { display:grid; grid-template-columns:1fr 1fr; gap:24px; } @media (max-width:800px) { .cols { grid-template-columns:1fr; } }
${css}
</style></head><body>
<h1>RobotBench 圖示總覽</h1>
<p>共 ${I.ICON_NAMES.length} 個圖示。24 × 24 格線、線寬 1.75、圓頭圓角、顏色跟著文字。滑過圖示可以看到英文名稱（程式裡用的 <code>name</code>）。</p>
<p>這頁由 <code>node notes/uiux/make-icons-html.mjs</code> 從 <code>src/ui/icons.tsx</code> 產生，改了圖示要重新產生。</p>
${cards}
<div class="cols"><div>
<h2>判讀：形狀不同，顏色只是加強</h2><ul class="tones">${tones}</ul>
<h2>來源等級徽章</h2><p>${grades}</p>
<h2>尺寸（14、16、18、20、24、32 px）</h2>${sizes}
<h2>深色主題（data-theme="dark"）</h2><div class="dark" data-theme="dark">${['run', 'stop', 'push', 'modeTest', 'live', 'heat', 'magnet', 'themeDark'].map((n) => icon(n, 22)).join('')}</div>
<div class="dark" data-theme="dark" style="margin-top:6px"><ul class="tones" style="margin:0">${['good', 'warn', 'bad', 'info'].map((t) => `<li>${renderToStaticMarkup(createElement(I.ToneIcon, { tone: t }))} ${esc(I.ICONS[t].label)}</li>`).join('')}</ul></div>
<div class="dark" data-theme="dark" style="margin-top:6px">${grades}　${['x', 'y', 'z'].map((k) => icon(I.AXIS_LABEL[k].icon, 22, `axis-${k}`)).join('')}</div>
</div><div>
<h2>零件對照（iconFor）</h2><table><tbody>${rows}</tbody></table>
</div></div>
</body></html>
`;
  writeFileSync(new URL('./icons.html', import.meta.url), html);
  console.log(`icons.html：${I.ICON_NAMES.length} 個圖示、${Object.keys(TYPES).length} 個零件`);
} finally { await vite.close(); }
