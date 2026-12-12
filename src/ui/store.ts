/** 存檔放在這台電腦的瀏覽器裡（IndexedDB）：機器人、我的零件 */
import type { Chunk } from '../core/edit.ts';
import { fromJson, sanitizeDoc, toJson, type Doc } from '../core/doc.ts';
import { migrateV1 } from '../core/migrate.ts';
import { carDoc } from '../examples/car.ts';

export interface Saved { id: string; name: string; at: number; parts: number; json: string }
export interface SavedChunk { id: string; name: string; chunk: Chunk }
const open = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('robotbench', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('docs', { keyPath: 'id' }); r.result.createObjectStore('chunks', { keyPath: 'id' }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
let db: Promise<IDBDatabase> | null = null;
async function run<T>(store: string, mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await (db ??= open()), t = d.transaction(store, mode), r = f(t.objectStore(store));
  return new Promise((ok, no) => { t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error ?? r.error); });
}
export const listDocs = async () => (await run<Saved[]>('docs', 'readonly', (s) => s.getAll())).sort((a, b) => b.at - a.at);
export const saveDoc = (id: string, doc: Doc) => run('docs', 'readwrite', (s) => s.put({ id, name: doc.name, at: Date.now(), parts: doc.parts.length, json: toJson(doc) } satisfies Saved));
export const deleteDoc = (id: string) => run('docs', 'readwrite', (s) => s.delete(id));
export const listChunks = () => run<SavedChunk[]>('chunks', 'readonly', (s) => s.getAll());
export const saveChunk = (c: SavedChunk) => run('chunks', 'readwrite', (s) => s.put(c));
export const deleteChunk = (id: string) => run('chunks', 'readwrite', (s) => s.delete(id));

const CURRENT = 'robotbench.current', local = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
export const setCurrent = (id: string) => { try { localStorage.setItem(CURRENT, id); } catch { /* 儲存空間被停用時，仍可使用 */ } };
export const freshId = (): string => crypto.randomUUID();
/** 開啟上次的機器人；第一次用新版時把舊存檔轉進來（舊存檔保留不動） */
export async function loadFirst(): Promise<{ id: string; doc: Doc; note: string | null }> {
  const id = local(CURRENT), docs = await listDocs();
  const hit = docs.find((d) => d.id === id) ?? docs[0];
  if (hit) return { id: hit.id, doc: fromJson(hit.json), note: null };
  const old = migrateV1(local('robotbench.robot.v1'), local('robotbench.code.v1')), fresh = freshId();
  return old ? { id: fresh, doc: old, note: '已把舊版的平衡車轉成新格式，可以自由修改' } : { id: fresh, doc: sanitizeDoc(carDoc()), note: null };
}
