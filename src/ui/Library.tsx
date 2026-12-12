import { useState } from 'react';
import { TYPES } from '../core/doc.ts';
import { plainOf } from './plain.ts';
import { GROUP_ICON, Icon, iconFor, PartIcon } from './icons.tsx';
import type { Group } from '../core/types.ts';
import type { SavedChunk } from './store.ts';
import type { Item } from './Viewport.ts';
import type { PartSpecJson } from '../core/partSchema.ts';

const GROUPS: Group[] = ['結構', '關節', '馬達', '引擎與傳動', '輪子', '電源', '控制與感測'];

export function Library({ placing, start, chunks, removeChunk, forge = [], openForge }: { placing: Item | null; start: (i: Item) => void; chunks: SavedChunk[]; removeChunk: (id: string) => void; forge?: readonly PartSpecJson[]; openForge?: () => void }) {
  const [q, setQ] = useState(''), [group, setGroup] = useState<Group | '我的'>('結構'), [hover, setHover] = useState<string | null>(null);
  const all = Object.entries(TYPES), words = q.trim().toLowerCase();
  // 自訂零件（u_ 開頭）只放在「我的」，不混進內建分類
  const mine = new Set(forge.map((j) => j.id));
  const list = words ? all.filter(([id, t]) => `${t.name}${t.model ?? ''}${t.desc}${plainOf(id).desc}`.toLowerCase().includes(words)) : all.filter(([id, t]) => t.group === group && !mine.has(id));
  return (
    <div className="library">
      <input type="search" placeholder="找零件，例如 伺服、引擎、軸承" aria-label="找零件" value={q} onChange={(e) => setQ(e.target.value)} />
      {!words && <div className="chips">{[...GROUPS, '我的' as const].map((g) => <button key={g} className="with-ico" aria-pressed={g === group} onClick={() => setGroup(g)}><Icon name={GROUP_ICON[g]} size={16} decorative />{g}</button>)}</div>}
      <ul>
        {(words || group !== '我的') && list.map(([id, t]) => (
          <li key={id}><button aria-pressed={placing?.kind === 'new' && placing.type === id} aria-describedby="lib-about" onClick={() => start({ kind: 'new', type: id })} onMouseEnter={() => setHover(id)} onFocus={() => setHover(id)}><span className="lib-row"><PartIcon type={id} size={20} decorative /><span><b>{t.name}</b>{t.model && <small className="lib-model">{t.model}</small>}</span></span></button></li>
        ))}
        {!words && group === '我的' && forge.filter((j) => TYPES[j.id]).map((j) => (
          <li key={j.id}><button aria-pressed={placing?.kind === 'new' && placing.type === j.id} aria-describedby="lib-about" onClick={() => start({ kind: 'new', type: j.id })} onMouseEnter={() => setHover(j.id)} onFocus={() => setHover(j.id)}><span className="lib-row"><Icon name={iconFor(j.device ?? 'plate')} size={20} decorative /><span><b>{j.name}</b>{j.model && <small className="lib-model">{j.model}</small>}</span></span></button></li>
        ))}
        {!words && group === '我的' && openForge && <li><button className="with-ico" onClick={openForge}><Icon name="add" size={18} decorative />料件工坊：匯入或建立零件</button></li>}
        {!words && group === '我的' && chunks.map((c) => (
          <li key={c.id}><button onClick={() => start({ kind: 'chunk', chunk: c.chunk })}><b>{c.name}</b><small>{c.chunk.parts.length} 個零件</small></button><button className="link" onClick={() => confirm(`刪除「${c.name}」？用到它的機器人不受影響。`) && removeChunk(c.id)}>刪除</button></li>
        ))}
      </ul>
      {words && !list.length && <p className="dim">找不到。可以用「自訂」零件自己填規格，或匯入 STL。</p>}
      {!words && group === '我的' && !chunks.length && !forge.length && <p className="dim">選一個零件，按「存成我的零件」，連同裝在上面的東西會收到這裡，其他機器人也能用。</p>}
      {/* 說明固定在清單下方：滑過或用鍵盤移到哪一列就顯示哪一顆 */}
      {(() => {
        const id = hover && TYPES[hover] ? hover : placing?.kind === 'new' ? placing.type : null;
        if (!id) return <div className="lib-about" id="lib-about"><p className="dim">滑到零件上，這裡會顯示它是什麼、模擬沒有算到什麼。</p></div>;
        const pl = plainOf(id), lim = pl.limits?.replace(/^(模擬沒有算到|沒有模擬到)：/, '');
        return (
          <div className="lib-about" id="lib-about" aria-live="polite">
            <h4><Icon name="details" size={16} decorative />{TYPES[id].name}</h4>
            <p>{pl.desc}</p>
            {lim && <p className="lib-lim"><Icon name="info" size={14} decorative />模擬沒有算到：{lim}</p>}
          </div>
        );
      })()}
    </div>
  );
}

