import type { Dataset, DatasetMeta, Query, Chat, AppSettings } from '../types';
export interface HistoryItem { id: string; symbol: string; exchange: string; timeframe: string; description: string; analysedAt: string; period: string; occurrences: number; query: Query; datasetId: string; saved?: boolean; title?: string }
let dbp: Promise<IDBDatabase>|null = null;
export const metaOf = ({ candles, ...d }: Dataset): DatasetMeta => ({ ...d, count: candles.length, first: candles[0]?.t ?? '', last: candles[candles.length - 1]?.t ?? '' });
/** Version 2 adds 'meta' (so start-up never loads all candles) and 'chats'. Existing stores are kept as they are. */
function open(): Promise<IDBDatabase> {
  return dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('legend-pro', 2);
    r.onupgradeneeded = e => {
      const db = r.result, tx = r.transaction!;
      if (e.oldVersion < 1) { db.createObjectStore('datasets', { keyPath: 'id' }); db.createObjectStore('history', { keyPath: 'id' }); db.createObjectStore('kv'); }
      if (e.oldVersion < 2) {
        const meta = db.createObjectStore('meta', { keyPath: 'id' });
        db.createObjectStore('chats', { keyPath: 'id' });
        const cur = tx.objectStore('datasets').openCursor();
        cur.onsuccess = () => { const c = cur.result; if (c) { meta.put(metaOf(c.value)); c.continue(); } };
        tx.objectStore('kv').delete('api'); // the old Upstox token is no longer used
      }
    };
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); dbp = null; }; res(r.result); };
    r.onerror = () => { dbp = null; rej(r.error); };
    r.onblocked = () => rej(new Error('Close other tabs of this app and reload.'));
  });
}
async function tx<T>(stores: string[], mode: IDBTransactionMode, f: (t: IDBTransaction) => IDBRequest|void): Promise<T> {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(stores, mode), req = f(t);
    t.oncomplete = () => res((req ? req.result : undefined) as T); t.onerror = t.onabort = () => rej(t.error);
  });
}
const one = <T>(s: string, mode: IDBTransactionMode, f: (o: IDBObjectStore) => IDBRequest) => tx<T>([s], mode, t => f(t.objectStore(s)));
export const db = {
  metas: () => one<DatasetMeta[]>('meta', 'readonly', s => s.getAll()),
  dataset: (id: string) => one<Dataset|undefined>('datasets', 'readonly', s => s.get(id)),
  putDataset: (d: Dataset) => tx<void>(['datasets', 'meta'], 'readwrite', t => { t.objectStore('datasets').put(d); t.objectStore('meta').put(metaOf(d)); }),
  deleteDataset: (id: string) => tx<void>(['datasets', 'meta'], 'readwrite', t => { t.objectStore('datasets').delete(id); t.objectStore('meta').delete(id); }),
  history: () => one<HistoryItem[]>('history', 'readonly', s => s.getAll()),
  historyItem: (id: string) => one<HistoryItem|undefined>('history', 'readonly', s => s.get(id)),
  putHistory: (h: HistoryItem) => one('history', 'readwrite', s => s.put(h)),
  deleteHistory: (id: string) => one('history', 'readwrite', s => s.delete(id)),
  chats: () => one<Chat[]>('chats', 'readonly', s => s.getAll()),
  putChat: (c: Chat) => one('chats', 'readwrite', s => s.put(c)),
  deleteChat: (id: string) => one('chats', 'readwrite', s => s.delete(id)),
  settings: () => one<AppSettings|undefined>('kv', 'readonly', s => s.get('settings')),
  putSettings: (v: AppSettings) => one('kv', 'readwrite', s => s.put(v, 'settings')),
  get: <T>(k: string) => one<T|undefined>('kv', 'readonly', s => s.get(k)),
  del: (k: string) => one('kv', 'readwrite', s => s.delete(k)),
};
