import { useState } from 'react';
import type { Insight as Item, Verdict } from '../core/insight.ts';
import type { Vec3 } from '../core/math.ts';
import './insight.css';

interface Props { items: readonly Item[]; select: (ids: string[]) => void; focus: (at: Vec3) => void }
export const VERDICT_WORDS: Record<Verdict, string> = { bad: '要改', watch: '要注意', good: '沒問題' };
type Filter = Verdict | 'all';

/** 設計判讀：好不好、為什麼、怎麼改。可以只看某一種，點按鈕選取相關零件或移過去看 */
export function Insight({ items, select, focus }: Props) {
  const [filter, setFilter] = useState<Filter>('all'), count = (v: Verdict) => items.filter((x) => x.verdict === v).length;
  if (!items.length) return null;
  const shown = filter === 'all' ? items : items.filter((x) => x.verdict === filter), chips: Filter[] = ['all', 'bad', 'watch', 'good'];
  return (
    <section className="ins" aria-label="設計判讀">
      <div className="ins-head">
        <strong>設計判讀</strong>
        <div className="ins-chips" role="radiogroup" aria-label="只看">
          {chips.map((f) => { const n = f === 'all' ? items.length : count(f); return (
            <button key={f} role="radio" aria-checked={filter === f} className="ins-chip" data-v={f} disabled={!n && f !== 'all'} onClick={() => setFilter(f)}>{f === 'all' ? '全部' : VERDICT_WORDS[f]} {n}</button>
          ); })}
        </div>
      </div>
      <ul className="ins-list">
        {shown.map((x, i) => (
          <li key={`${x.kind}${i}${x.title}`} className="ins-item" data-v={x.verdict}>
            <details open={x.verdict !== 'good'}>
              <summary><span className="ins-tag" data-v={x.verdict}>{VERDICT_WORDS[x.verdict]}</span><span className="ins-title">{x.title}</span></summary>
              <p className="ins-why">{x.why}</p>
              <p className="ins-fix"><b>{x.verdict === 'good' ? '還可以：' : '怎麼改：'}</b>{x.fix}</p>
              <div className="ins-acts">
                {x.parts.length > 0 && <button onClick={() => select(x.parts)}>選取相關零件{x.parts.length > 1 ? `（${x.parts.length}）` : ''}</button>}
                {x.at && <button onClick={() => focus(x.at!)}>移過去看</button>}
              </div>
              <details className="ins-basis"><summary>怎麼算的</summary><small>{x.basis}</small></details>
            </details>
          </li>
        ))}
      </ul>
      <small className="ins-note">只看目前這個靜止姿勢。動作中的受力、耗電、會不會打滑，要看測試結果。</small>
    </section>
  );
}
