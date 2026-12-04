// Your data in one file: everything the site stores in this browser (settings, 自己ベスト, 覚えた, colours,
// 記憶メモ) — save it, and load it back here or in another browser.
import { esc, toast } from './ui';
import { icon } from './icons';
import { allMemos, importMemos } from './memo';

const PREFIX = 'nihongeo-';
export interface Backup { app: 'nihongeo'; v: 1; at: number; local: Record<string, string>; memos: Record<string, unknown> }

async function collect(): Promise<Backup> {
  const local: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!;
    if (k.startsWith(PREFIX)) local[k] = localStorage.getItem(k) ?? '';
  }
  return { app: 'nihongeo', v: 1, at: Date.now(), local, memos: await allMemos() };
}

function parse(text: string): Backup {
  let b: Backup;
  try { b = JSON.parse(text) as Backup; } catch { throw new Error('ファイルが読めませんでした'); }
  if (!b || b.app !== 'nihongeo' || typeof b.local !== 'object') throw new Error('日本Geo のデータファイルではありません');
  return b;
}

/** Merge a file into this browser: records keep the better of the two, 覚えた / colours are combined,
 *  settings come from the file, memos keep the newer version. */
async function restore(b: Backup): Promise<void> {
  const json = <T>(s: string | null | undefined, d: T): T => { try { return s ? (JSON.parse(s) as T) : d; } catch { return d; } };
  for (const [k, v] of Object.entries(b.local ?? {})) {
    if (!k.startsWith(PREFIX)) continue;
    const mine = localStorage.getItem(k);
    if (k === 'nihongeo-pb') {
      type Best = { acc: number; time: number; date: number };
      const a = json<Record<string, Best>>(mine, {}), o = json<Record<string, Best>>(v, {});
      for (const [key, x] of Object.entries(o)) {
        const y = a[key];
        if (!y || x.acc > y.acc || (x.acc === y.acc && x.time < y.time)) a[key] = x;
      }
      localStorage.setItem(k, JSON.stringify(a));
    } else if (k === 'nihongeo-learned') {
      localStorage.setItem(k, JSON.stringify([...new Set([...json<string[]>(mine, []), ...json<string[]>(v, [])])]));
    } else if (k === 'nihongeo-paint') {
      localStorage.setItem(k, JSON.stringify({ ...json<Record<string, string>>(mine, {}), ...json<Record<string, string>>(v, {}) }));
    } else localStorage.setItem(k, v);
  }
  await importMemos(b.memos ?? {});
}

async function download(): Promise<void> {
  const blob = new Blob([JSON.stringify(await collect())], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `nihongeo-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Ask the browser not to clear this site's storage when space runs low (call once at startup). */
export function initBackup(): void {
  void navigator.storage?.persist?.().catch(() => false);
}

/** The row for 設定 → データ. */
export function backupSection(): string {
  return `
    <div class="set-row backup"><div class="set-text"><h4>データの保存・読み込み</h4>
      <p>設定・自己ベスト・覚えた・色分け・記憶メモを 1 つのファイルに保存する。ブラウザのデータを消すときや、別のパソコンに移るときに。読み込むと、記録はよい方・メモは新しい方が残る。</p></div>
      <div class="set-opts"><button class="opt bk-down">${icon('download')}保存</button>
        <label class="opt bk-up">${icon('upload')}読み込み<input type="file" accept="application/json,.json" hidden></label></div></div>`;
}

/** Wire up the row (`body` = the settings body). */
export function bindBackup(body: HTMLElement): void {
  body.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('.bk-down')) return;
    download().then(() => toast('保存しました')).catch((err) => toast(`${icon('x')}${esc(String(err?.message ?? err))}`, 4000));
  });
  body.addEventListener('change', async (e) => {
    const inp = e.target as HTMLInputElement;
    if (!inp.closest('.bk-up') || !inp.files?.[0]) return;
    try {
      const b = parse(await inp.files[0].text());
      const n = Object.keys(b.memos ?? {}).length;
      if (confirm(`${new Date(b.at).toLocaleString('ja-JP')} に保存したデータを読み込みますか？\n設定・記録・記憶メモ ${n} 件を取り込んで、ページを再読み込みします。`)) {
        await restore(b);
        toast('読み込みました。再読み込みします…');
        window.setTimeout(() => location.reload(), 700);
      }
    } catch (err) {
      toast(`${icon('x')}${esc(String((err as Error).message ?? err))}`, 4000);
    }
    inp.value = '';
  });
}
