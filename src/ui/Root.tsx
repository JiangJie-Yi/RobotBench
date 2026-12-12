import { useEffect, useState } from 'react';
import { sanitizeDoc } from '../core/doc.ts';
import { carDoc } from '../examples/car.ts';
import { freshId, loadFirst } from './store.ts';
import { Workbench } from './Workbench.tsx';

export function Root() {
  const [first, setFirst] = useState<Awaited<ReturnType<typeof loadFirst>> | null>(null);
  useEffect(() => { loadFirst().then(setFirst, (e) => setFirst({ id: freshId(), doc: sanitizeDoc(carDoc()), note: `讀不到存檔（${e instanceof Error ? e.message : e}），先開範例` })); }, []);
  return first ? <Workbench first={first} /> : <p className="booting">載入中</p>;
}
