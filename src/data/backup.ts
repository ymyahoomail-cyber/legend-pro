import { db } from './db';
import type { Dataset } from '../types';
/** Everything stored on this device, so it can be moved to another address or phone. No passwords or tokens. */
export async function exportBackup(): Promise<string> {
  const datasets: Dataset[] = [];
  for (const m of await db.metas()) { const d = await db.dataset(m.id); if (d) datasets.push(d); }
  return JSON.stringify({ app: 'legend-pro', version: 2, datasets, chats: await db.chats(), history: await db.history(), settings: await db.settings() });
}
export async function importBackup(text: string): Promise<string> {
  const j = JSON.parse(text);
  if ((j?.app !== 'legend-pro' && j?.app !== 'ashraf-ai-trading-pro') || !Array.isArray(j.datasets)) throw new Error('This is not a Legend Pro backup file.');
  const have = new Set((await db.metas()).map(m => m.id));
  let added = 0, kept = 0;
  for (const d of j.datasets as Dataset[]) {
    if (have.has(d.id)) { kept++; continue; } // never overwrite data already on this device
    d.candles = d.candles.map(c => ({ ...c, v: c.v === null ? NaN : c.v })); // JSON stores a missing volume as null
    await db.putDataset(d); added++;
  }
  const chats = new Set((await db.chats()).map(c => c.id));
  for (const c of j.chats ?? []) if (!chats.has(c.id)) await db.putChat(c);
  for (const h of j.history ?? []) if (!(await db.historyItem(h.id))) await db.putHistory(h);
  if (j.settings && !(await db.settings())) await db.putSettings(j.settings);
  return `Restored ${added} data set(s); ${kept} already here were left unchanged.`;
}
