import { useRef, useState } from 'react';
import { emptyDoc, fromJson, toJson, type Doc } from '../core/doc.ts';
import { EXAMPLES } from '../examples/index.ts';
import { deleteDoc, listDocs, type Saved } from './store.ts';

/** 開新的一律另存一份，不會蓋掉現在這台 */
export function FileMenu({ doc, id, open, copy, flush, say }: { doc: Doc; id: string; open: (doc: Doc, id?: string, note?: string) => void; copy: () => void; flush: () => Promise<void>; say: (s: string) => void }) {
  const box = useRef<HTMLDialogElement>(null), [docs, setDocs] = useState<Saved[]>([]);
  const show = async () => { box.current!.showModal(); try { await flush(); setDocs(await listDocs()); } catch { say('讀不到瀏覽器裡的存檔'); } };
  /** 讀進來的零件比檔案裡少（ID 重複、型號不認得、父子互相循環）時要說，不能默默丟掉 */
  const lost = (text: string, d: Doc) => { try { const n = (JSON.parse(text) as { parts?: unknown[] }).parts?.length ?? 0, k = n - d.parts.length; return k > 0 ? `檔案裡有 ${k} 個零件讀不進來（ID 重複、型號不認得，或互相當父零件形成循環），已經略過；存檔前請確認。` : undefined; } catch { return undefined; } };
  const pick = (d: Doc, key?: string, note?: string) => { box.current!.close(); open(d, key, note); };
  const save = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([toJson(doc)], { type: 'application/json' })); a.download = `${doc.name.replace(/[\\/:*?"<>|]/g, '_') || '機器人'}.robot.json`; a.click(); URL.revokeObjectURL(a.href); };
  const load = async (f: File) => { try { const text = await f.text(), d = fromJson(text); pick(d, undefined, lost(text, d)); } catch (e) { say(`打不開這個檔案：${e instanceof Error ? e.message : e}`); } };
  const read = (d: Saved) => { try { const x = fromJson(d.json); pick(x, d.id, lost(d.json, x)); } catch (e) { say(`打不開：${e instanceof Error ? e.message : e}`); } };
  return (
    <>
      <button onClick={() => void show()}>檔案</button>
      <dialog ref={box} className="files" aria-label="檔案" onClick={(e) => { if (e.target === box.current) box.current.close(); }}>
        <div>
          <h2>新的機器人</h2>
          <ul><li><button onClick={() => pick(emptyDoc())}><b>空白工作區</b><small>從第一個零件開始自己設計</small></button></li>{EXAMPLES.map((e) => <li key={e.id}><button onClick={() => pick(e.make())}><b>範例：{e.name}</b><small>{e.desc}</small></button></li>)}</ul>
          <h2>這台電腦上的機器人</h2>
          <ul>{docs.map((d) => <li key={d.id} className="saved"><button aria-current={d.id === id || undefined} onClick={() => read(d)}><b>{d.name}{d.id === id && '（正在編輯）'}</b><small>{d.parts} 個零件，{new Date(d.at).toLocaleString('zh-TW', { dateStyle: 'medium', timeStyle: 'short' })}</small></button>{d.id !== id && <button className="link" onClick={async () => { if (!confirm(`刪除「${d.name}」？刪掉後無法復原。`)) return; await deleteDoc(d.id); setDocs(await listDocs()); }}>刪除</button>}</li>)}</ul>
          <div className="row"><button onClick={() => { box.current!.close(); copy(); }}>另存一份</button><button onClick={save}>匯出檔案</button><label className="file">匯入檔案<input type="file" accept=".json" onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f); e.target.value = ''; }} /></label><button onClick={() => box.current!.close()}>關閉</button></div>
          <small>修改會自動存在這個瀏覽器。清除瀏覽資料會一起刪掉，重要的設計請匯出檔案。</small>
        </div>
      </dialog>
    </>
  );
}
