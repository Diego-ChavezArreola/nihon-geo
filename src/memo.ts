// 記憶メモ: drawing pads + notes for each place (mnemonics, memory palace), saved in IndexedDB.
// A place can have several memos (one for the name, one for the flag …), shown as tabs; any of them can be
// opened big. Drawings are stored as vectors (strokes and stamps), so they stay sharp at any size and undo is free.
import { h } from './ui';
import { icon } from './icons';
import { geo, regionDef } from './map';

export type PadItem =
  | { t: 'line'; c: string; w: number; e?: 1; p: number[] } // p: normalized x,y pairs; w: width / pad height; e: eraser
  | { t: 'shape'; id: string; c: string; x: number; y: number; s: number } // place outline, centre + size / pad height
  | { t: 'img'; src: string; x: number; y: number; s: number } // flag / photo, centre + longer side / pad height
  | { t: 'text'; v: string; c: string; x: number; y: number; s: number }; // the place's characters, centre + glyph height / pad height
export interface MemoPage { title: string; text: string; items: PadItem[] }
export interface Memo { pages: MemoPage[]; at: number }
/** memos saved before there were several per place */
type OldMemo = { text?: string; items?: PadItem[]; at?: number };

/** Any stored shape → the current one. */
export function normMemo(m: unknown): Memo | null {
  if (!m || typeof m !== 'object') return null;
  const x = m as Partial<Memo> & OldMemo;
  if (Array.isArray(x.pages)) {
    const pages = x.pages.filter((p) => p && typeof p === 'object').map((p) => ({ title: String(p.title ?? ''), text: String(p.text ?? ''), items: Array.isArray(p.items) ? p.items : [] }));
    return pages.length ? { pages, at: Number(x.at) || Date.now() } : null;
  }
  return { pages: [{ title: '', text: String(x.text ?? ''), items: Array.isArray(x.items) ? x.items : [] }], at: Number(x.at) || Date.now() };
}
const pageEmpty = (p: MemoPage) => !p.text.trim() && !p.items.length;

// ---------------------------------------------------------------- storage
const STORE = 'memos';
const cache = new Map<string, Memo>();
/** keys (place code or "lm:<id>") that have a memo */
export const memoKeys = new Set<string>();
const listeners = new Set<(key: string) => void>();
let dbp: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  return (dbp ??= new Promise((res) => {
    try {
      const r = indexedDB.open('nihongeo', 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch {
      res(null);
    }
  }));
}
async function req<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const d = await openDb();
  if (!d) return undefined;
  return new Promise((res) => {
    try {
      const r = f(d.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(undefined);
    } catch {
      res(undefined);
    }
  });
}

/** Load which places have memos (for the ✎ marks). */
export async function initMemos(): Promise<void> {
  const keys = await req('readonly', (s) => s.getAllKeys());
  for (const k of keys ?? []) memoKeys.add(String(k));
}
export async function loadMemo(key: string): Promise<Memo | null> {
  const c = cache.get(key);
  if (c) return c;
  const m = normMemo(await req<unknown>('readonly', (s) => s.get(key)));
  if (m) cache.set(key, m);
  return m;
}
export function saveMemo(key: string, m: Memo): void {
  if (m.pages.every(pageEmpty) && m.pages.every((p) => !p.title)) {
    cache.delete(key);
    memoKeys.delete(key);
    void req('readwrite', (s) => s.delete(key));
  } else {
    cache.set(key, m);
    memoKeys.add(key);
    void req('readwrite', (s) => s.put(m, key));
  }
  for (const l of listeners) l(key);
}
/** Every memo in this browser (for backups). */
export async function allMemos(): Promise<Record<string, Memo>> {
  const d = await openDb();
  const out: Record<string, Memo> = {};
  if (!d) return out;
  return new Promise((res) => {
    try {
      const c = d.transaction(STORE, 'readonly').objectStore(STORE).openCursor();
      c.onsuccess = () => {
        const cur = c.result;
        if (!cur) { res(out); return; }
        const m = normMemo(cur.value);
        if (m) out[String(cur.key)] = m;
        cur.continue();
      };
      c.onerror = () => res(out);
    } catch {
      res(out);
    }
  });
}
/** Restore memos from a backup (newer ones win unless `overwrite`). Returns how many were written. */
export async function importMemos(all: Record<string, unknown>, overwrite = false): Promise<number> {
  let n = 0;
  for (const [k, raw] of Object.entries(all)) {
    const m = normMemo(raw);
    if (!m) continue;
    if (!overwrite) {
      const have = await loadMemo(k);
      if (have && have.at >= m.at) continue;
    }
    saveMemo(k, m);
    n++;
  }
  return n;
}
export function onMemoChange(l: (key: string) => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

// ---------------------------------------------------------------- pad
const COLORS = ['#f4f4f5', '#e0474f', '#f08c3a', '#f2c037', '#47b36b', '#4aa3df', '#a06cd5', '#1c1c1f'];
const WIDTHS = [0.012, 0.026, 0.055];
const STAMPS = [0.3, 0.55, 0.85];
const ASPECT = 3 / 2;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

const images = new Map<string, HTMLImageElement>();
function image(src: string, onload: () => void): HTMLImageElement {
  let im = images.get(src);
  if (!im) {
    im = new Image();
    im.decoding = 'async';
    im.src = src;
    images.set(src, im);
  }
  if (!im.complete) im.addEventListener('load', onload, { once: true });
  return im;
}

function lightTheme(): boolean {
  const c = getComputedStyle(document.documentElement).getPropertyValue('--bg-color').trim().replace('#', '');
  const n = parseInt(c.length === 3 ? c.split('').map((x) => x + x).join('') : c.slice(0, 6), 16);
  if (Number.isNaN(n)) return false;
  return ((n >> 16) & 255) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 150;
}

export interface PadOpts {
  key: string;
  shape?: string | null; // region code whose outline can be stamped
  flag?: string | null;
  photo?: string | null;
  /** the place's name: its characters can be stamped (whole name or one character) */
  text?: string | null;
  /** start folded up behind a button (it says 見る when the place already has a memo) */
  collapsed?: boolean;
  /** ctrl+enter in the notes */
  onSubmit?: () => void;
  submitLabel?: string;
}

export function memoPad(o: PadOpts): HTMLElement {
  const stampBtn = (k: string, ic: string, label: string, title: string) =>
    `<button class="mt stamp" data-stamp="${k}" title="${title}">${icon(ic)}<span>${label}</span></button>`;
  const el = h(`<div class="memo ${o.collapsed ? 'collapsed' : ''}">
    <button class="memo-open">${icon('pencil')}記憶メモを書く</button>
    <div class="memo-main">
      <div class="memo-head"><span>${icon('note')}記憶メモ</span><span class="memo-state"></span>
        <button class="mt memo-expand" title="大きくする（esc で戻る）">${icon('maximize')}</button></div>
      <div class="memo-tabs"></div>
      <div class="memo-tools">
        <div class="mt-group">
          <button class="mt tool on" data-tool="pen" title="ペン">${icon('pencil')}</button>
          <button class="mt tool" data-tool="eraser" title="消しゴム">${icon('eraser')}</button>
        </div>
        <div class="mt-group colors">${COLORS.map((c) => `<button class="mt-color" data-c="${c}" style="--c:${c}" title="色"></button>`).join('')}</div>
        <div class="mt-group sizes">${WIDTHS.map((_, i) => `<button class="mt-size ${i === 1 ? 'on' : ''}" data-s="${i}" title="太さ・大きさ"><i style="--d:${3 + i * 4}px"></i></button>`).join('')}</div>
        <div class="mt-group stamps">
          ${o.text ? stampBtn('text', 'type', '字', '文字をスタンプ（名前全体か一文字・ホイールで大きさ）') : ''}
          ${o.shape ? stampBtn('shape', 'shape', '形', '形をスタンプ（クリックで置く・ホイールで大きさ）') : ''}
          ${o.flag ? stampBtn('flag', 'flag', '旗', '旗をスタンプ') : ''}
          ${o.photo ? stampBtn('photo', 'image', '写真', '写真をスタンプ') : ''}
        </div>
        <div class="mt-group end">
          <button class="mt undo" title="元に戻す（ctrl+z）">${icon('undo')}</button>
          <button class="mt clear" title="全部消す">${icon('trash')}</button>
        </div>
      </div>
      <div class="memo-chars hidden">${o.text ? [o.text, ...(o.text.length > 1 ? [...o.text] : [])].map((v, i) => `<button class="mc ${i === 0 ? 'on' : ''}" data-v="${v}">${v}</button>`).join('') : ''}</div>
      <div class="memo-pad"><canvas></canvas></div>
      <textarea class="memo-text" rows="3" spellcheck="false" placeholder="覚え方・イメージ・語呂合わせ…${o.onSubmit ? `（ctrl+enter で${o.submitLabel ?? '次へ'}）` : ''}"></textarea>
    </div>
  </div>`);
  const $ = <T extends HTMLElement>(s: string) => el.querySelector(s) as T;
  const cv = $<HTMLCanvasElement>('canvas');
  const ctx = cv.getContext('2d')!;
  const ta = $<HTMLTextAreaElement>('.memo-text');
  const state = $('.memo-state');
  const main = $('.memo-main');

  let pages: MemoPage[] = [{ title: '', text: '', items: [] }];
  let cur = 0;
  let items: PadItem[] = [];
  let history: PadItem[][] = [];
  let live: Extract<PadItem, { t: 'line' }> | null = null;
  let tool: 'pen' | 'eraser' = 'pen';
  let color = lightTheme() ? COLORS[7] : COLORS[0];
  let size = 1;
  let stamp: 'text' | 'shape' | 'flag' | 'photo' | null = null;
  let chars = o.text ?? '';
  let stampMul = 1;
  let ghost: PadItem | null = null;
  let W = 0, H = 0, dpr = 1;
  let saveTimer = 0;
  let loaded = false;

  // ---------- drawing
  const drawItem = (it: PadItem) => {
    if (it.t === 'line') {
      const p = it.p;
      ctx.globalCompositeOperation = it.e ? 'destination-out' : 'source-over';
      ctx.strokeStyle = it.c;
      ctx.lineWidth = Math.max(1, it.w * H);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(p[0] * W, p[1] * H);
      if (p.length === 2) ctx.lineTo(p[0] * W + 0.01, p[1] * H);
      for (let i = 2; i < p.length - 2; i += 2) {
        ctx.quadraticCurveTo(p[i] * W, p[i + 1] * H, ((p[i] + p[i + 2]) / 2) * W, ((p[i + 1] + p[i + 3]) / 2) * H);
      }
      if (p.length >= 4) ctx.lineTo(p[p.length - 2] * W, p[p.length - 1] * H);
      ctx.stroke();
      ctx.globalCompositeOperation = 'source-over';
    } else if (it.t === 'shape') {
      const sh = geo().stampShape(regionDef(it.id));
      if (!sh) return;
      const [[x0, y0], [x1, y1]] = sh.b;
      const k = (it.s * H) / Math.max(x1 - x0, y1 - y0, 1e-6);
      ctx.save();
      ctx.translate(it.x * W, it.y * H);
      ctx.scale(k, k);
      ctx.translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
      ctx.fillStyle = it.c;
      ctx.fill(sh.path);
      ctx.lineWidth = 1.3 / k;
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.stroke(sh.path);
      ctx.restore();
    } else if (it.t === 'text') {
      const px = it.s * H;
      ctx.save();
      ctx.font = `700 ${px}px "Zen Kaku Gothic New", "Noto Sans JP", "Hiragino Sans", "Yu Gothic", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(2, px * 0.08);
      ctx.strokeStyle = 'rgba(0,0,0,0.45)';
      ctx.strokeText(it.v, it.x * W, it.y * H);
      ctx.fillStyle = it.c;
      ctx.fillText(it.v, it.x * W, it.y * H);
      ctx.restore();
    } else {
      const im = image(it.src, render);
      if (!im.complete || !im.naturalWidth) return;
      const r = im.naturalWidth / im.naturalHeight;
      const s = it.s * H;
      const w = r >= 1 ? s : s * r, hh = r >= 1 ? s / r : s;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = 6;
      ctx.drawImage(im, it.x * W - w / 2, it.y * H - hh / 2, w, hh);
      ctx.restore();
    }
  };
  function render(): void {
    if (!W) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const it of items) drawItem(it);
    if (live) drawItem(live);
    if (ghost) {
      ctx.globalAlpha = 0.6;
      drawItem(ghost);
      ctx.globalAlpha = 1;
    }
  }
  let big = false;
  const resize = () => {
    const w = cv.parentElement!.clientWidth;
    if (!w) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    // same shape at any size (drawings are stored relative to the pad), just bigger when expanded
    const maxH = big ? Math.max(220, window.innerHeight - 230) : Infinity;
    W = Math.min(w, Math.floor(maxH * ASPECT));
    H = Math.round(W / ASPECT);
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    cv.style.width = W + 'px';
    cv.style.height = H + 'px';
    render();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(cv.parentElement!);

  // ---------- persistence
  const sync = () => { pages[cur] = { title: pages[cur].title, text: ta.value, items: [...items] }; };
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      if (!loaded) return;
      sync();
      saveMemo(o.key, { pages: pages.map((p) => ({ ...p, items: [...p.items] })), at: Date.now() });
      state.textContent = pages.some((p) => !pageEmpty(p)) ? '保存しました' : '';
      state.classList.remove('flash');
      void state.offsetWidth;
      state.classList.add('flash');
    }, 400);
  };
  const commit = (next: PadItem[]) => {
    history.push(items);
    if (history.length > 80) history.shift();
    items = next;
    render();
    save();
  };
  const undo = () => {
    // this session's history first; for a memo loaded from storage, peel off the newest item
    const prev = history.pop() ?? (items.length ? items.slice(0, -1) : null);
    if (!prev) return;
    items = prev;
    render();
    save();
  };
  // ---------- pages (tabs)
  const PRESETS = ['名前', '旗', '形', '読み'];
  const tabs = $('.memo-tabs');
  const renderTabs = () => {
    tabs.innerHTML = pages.map((p, i) => `<button class="mtab ${i === cur ? 'on' : ''}" data-page="${i}" title="ダブルクリックで名前を変える"><span>${p.title ? p.title.replace(/[<&>"]/g, '') : `メモ${i + 1}`}</span>${pages.length > 1 ? `<i class="mtab-x" data-del="${i}" title="このメモを消す">×</i>` : ''}</button>`).join('')
      + `<button class="mtab-add" title="メモを追加（名前用・旗用など）">${icon('plus')}</button>`;
  };
  const show = (i: number) => {
    sync();
    cur = Math.max(0, Math.min(pages.length - 1, i));
    items = [...pages[cur].items];
    ta.value = pages[cur].text;
    history = [];
    live = null;
    ghost = null;
    renderTabs();
    render();
  };
  const addPage = () => {
    sync();
    if (pages.length === 1 && !pages[0].title) pages[0].title = PRESETS[0]; // the first memo becomes "名前"
    const used = new Set(pages.map((p) => p.title));
    pages.push({ title: PRESETS.find((t) => !used.has(t)) ?? `メモ${pages.length + 1}`, text: '', items: [] });
    show(pages.length - 1);
    save();
  };
  const delPage = (i: number) => {
    if (pages.length < 2) return;
    sync();
    if (!pageEmpty(pages[i]) && !confirm(`「${pages[i].title || `メモ${i + 1}`}」を消しますか？`)) return;
    pages.splice(i, 1);
    if (i < cur || cur >= pages.length) cur--;
    items = [...pages[cur].items];
    ta.value = pages[cur].text;
    history = [];
    renderTabs();
    render();
    save();
  };
  const rename = (i: number) => {
    const tab = tabs.querySelector(`[data-page="${i}"] span`) as HTMLElement | null;
    if (!tab) return;
    const inp = document.createElement('input');
    inp.className = 'mtab-input';
    inp.value = pages[i].title;
    inp.placeholder = `メモ${i + 1}`;
    inp.maxLength = 16;
    tab.replaceWith(inp);
    inp.focus();
    inp.select();
    const done = () => { pages[i].title = inp.value.trim(); renderTabs(); save(); };
    inp.addEventListener('blur', done, { once: true });
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') inp.blur(); });
  };
  tabs.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    e.stopPropagation();
    const del = t.closest('[data-del]') as HTMLElement | null;
    if (del) { delPage(Number(del.dataset.del)); return; }
    if (t.closest('.mtab-add')) { addPage(); return; }
    const tab = t.closest('[data-page]') as HTMLElement | null;
    if (tab && Number(tab.dataset.page) !== cur) show(Number(tab.dataset.page));
  });
  tabs.addEventListener('dblclick', (e) => {
    const tab = (e.target as HTMLElement).closest('[data-page]') as HTMLElement | null;
    if (tab) rename(Number(tab.dataset.page));
  });
  renderTabs();

  // ---------- big canvas: the pad moves into an overlay on top of everything
  let portal: HTMLElement | null = null;
  let spot: Comment | null = null;
  const setBig = (on: boolean) => {
    if (on === big) return;
    big = on;
    if (on) {
      spot = document.createComment('memo');
      main.replaceWith(spot);
      portal = h(`<div class="memo-portal"><div class="memo-big-box"></div></div>`);
      portal.firstElementChild!.append(main);
      portal.addEventListener('pointerdown', (e) => { if (e.target === portal) setBig(false); });
      document.body.append(portal);
      main.classList.add('big');
    } else {
      main.classList.remove('big');
      if (spot?.isConnected) spot.replaceWith(main);
      else el.append(main); // the card went away meanwhile
      portal?.remove();
      portal = null;
      spot = null;
    }
    $('.memo-expand').innerHTML = icon(on ? 'minimize' : 'maximize');
    $('.memo-expand').title = on ? '元の大きさに戻す（esc）' : '大きくする（esc で戻る）';
    requestAnimationFrame(resize);
  };
  main.addEventListener('click', (e) => { if ((e.target as HTMLElement).closest('.memo-expand')) { e.stopPropagation(); setBig(!big); } });
  window.addEventListener('resize', () => { if (big) resize(); });

  void loadMemo(o.key).then((m) => {
    if (m) {
      pages = m.pages.map((p) => ({ ...p, items: [...p.items] }));
      cur = 0;
      items = [...pages[0].items];
      ta.value = pages[0].text;
      // folded pads stay folded: the button only says there is one to look at
      const open = $('.memo-open');
      open.innerHTML = `${icon('note')}記憶メモを見る${pages.length > 1 ? `<span class="dim">（${pages.length}）</span>` : ''}`;
      open.classList.add('has');
      renderTabs();
    }
    loaded = true;
    render();
  });

  // ---------- tools
  const syncTools = () => {
    el.querySelectorAll<HTMLElement>('.tool').forEach((b) => b.classList.toggle('on', !stamp && b.dataset.tool === tool));
    el.querySelectorAll<HTMLElement>('.stamp').forEach((b) => b.classList.toggle('on', b.dataset.stamp === stamp));
    el.querySelectorAll<HTMLElement>('.mt-color').forEach((b) => b.classList.toggle('on', b.dataset.c === color));
    el.querySelectorAll<HTMLElement>('.mt-size').forEach((b) => b.classList.toggle('on', Number(b.dataset.s) === size));
    $('.memo-chars').classList.toggle('hidden', stamp !== 'text');
    el.querySelectorAll<HTMLElement>('.mc').forEach((b) => b.classList.toggle('on', b.dataset.v === chars));
    cv.style.cursor = stamp ? 'copy' : tool === 'eraser' ? 'cell' : 'crosshair';
  };
  syncTools();
  const onTool = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest('.memo-open')) { el.classList.remove('collapsed'); requestAnimationFrame(resize); return; }
    const b = t.closest('button') as HTMLElement | null;
    if (!b || b.closest('.memo-tabs') || b.classList.contains('memo-expand')) return;
    if (b.dataset.tool) { tool = b.dataset.tool as 'pen' | 'eraser'; stamp = null; }
    else if (b.dataset.c) { color = b.dataset.c; if (tool === 'eraser') tool = 'pen'; }
    else if (b.dataset.s) size = Number(b.dataset.s);
    else if (b.dataset.v) { chars = b.dataset.v; stamp = 'text'; }
    else if (b.dataset.stamp) { stamp = stamp === b.dataset.stamp ? null : (b.dataset.stamp as typeof stamp); stampMul = 1; }
    else if (b.classList.contains('undo')) undo();
    else if (b.classList.contains('clear')) { if (items.length) commit([]); }
    ghost = null;
    syncTools();
    render();
  };
  // the tools live in .memo-main, which can move to the big overlay: listen there (and on the fold button)
  main.addEventListener('click', onTool);
  $('.memo-open').addEventListener('click', onTool);

  // ---------- pointer
  const at = (e: PointerEvent | WheelEvent): [number, number] => {
    const r = cv.getBoundingClientRect();
    return [r4((e.clientX - r.left) / r.width), r4((e.clientY - r.top) / r.height)];
  };
  const stampAt = (x: number, y: number): PadItem | null => {
    const s = STAMPS[size] * stampMul;
    if (stamp === 'text' && chars) return { t: 'text', v: chars, c: color, x, y, s: Math.min(s * 0.5, 0.9 / chars.length * ASPECT) };
    if (stamp === 'shape' && o.shape) return { t: 'shape', id: o.shape, c: color, x, y, s };
    if (stamp === 'flag' && o.flag) return { t: 'img', src: o.flag, x, y, s: s * 0.9 };
    if (stamp === 'photo' && o.photo) return { t: 'img', src: o.photo, x, y, s: s * 1.2 };
    return null;
  };
  cv.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const [x, y] = at(e);
    if (stamp) {
      const it = stampAt(x, y);
      ghost = null;
      stamp = null; // back to the pen after placing
      syncTools();
      if (it) commit([...items, it]);
      return;
    }
    cv.setPointerCapture(e.pointerId);
    live = { t: 'line', c: color, w: WIDTHS[size] * (tool === 'eraser' ? 2.4 : 1), p: [x, y] };
    if (tool === 'eraser') live.e = 1;
    render();
  });
  cv.addEventListener('pointermove', (e) => {
    const [x, y] = at(e);
    if (live) {
      const p = live.p;
      const dx = x - p[p.length - 2], dy = y - p[p.length - 1];
      if (dx * dx + dy * dy > 0.000009) { p.push(x, y); render(); }
    } else if (stamp) {
      ghost = stampAt(x, y);
      render();
    }
  });
  const end = () => {
    if (!live) return;
    const l = live;
    live = null;
    commit([...items, l]);
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('pointerleave', () => { if (ghost) { ghost = null; render(); } });
  cv.addEventListener('wheel', (e) => {
    if (!stamp) return;
    e.preventDefault();
    stampMul = Math.min(3, Math.max(0.25, stampMul * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
    const [x, y] = at(e);
    ghost = stampAt(x, y);
    render();
  }, { passive: false });

  // ---------- notes + keys
  ta.addEventListener('input', save);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ta.blur(); o.onSubmit?.(); }
  });
  const onKey = (e: KeyboardEvent) => {
    if (big && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setBig(false); return; }
    if (!el.isConnected && !big) { document.removeEventListener('keydown', onKey, true); ro.disconnect(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey && (e.target as HTMLElement).tagName !== 'TEXTAREA' && (big || (el.isConnected && !el.classList.contains('collapsed')))) {
      e.preventDefault();
      e.stopPropagation();
      undo();
    }
  };
  document.addEventListener('keydown', onKey, true);
  return el;
}
