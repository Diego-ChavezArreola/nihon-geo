// 学習リスト: the side checklist of the study mode. Click a place to open it, tick it off as 覚えた,
// fold prefecture groups, hide the ticked ones, or start a test on the list.
import { pictureMode } from './addons';
import { h, esc, shake } from './ui';
import { icon } from './icons';
import { db } from './data';
import { config, setConfig } from './config';
import { memoKeys, onMemoChange } from './memo';
import { listItems, studyOrder, setLearned, onLearnedChange, learned, type ListKind, type Group } from './learn';
import { openPrefPicker } from './prefpicker';
import { muniCount, landmarkCount, prefSummary } from './screens/home';
import { playClick } from './sound';
import { ggMap } from './geoguessr';
import type { Item } from './game';

export interface StudyListOpts {
  onPick(id: string): void;
  /** the list's contents changed (scope / order): the map refits to them */
  onScope(): void;
  /** folded or unfolded */
  onLayout(): void;
  /** a prefecture group was opened */
  onGroup(ids: string[]): void;
  /** start a test on the whole list, or only on these ids */
  onTest(only?: string[]): void;
}

export interface StudyList {
  el: HTMLElement;
  readonly kind: ListKind;
  setKind(kind: ListKind, wards: 'city' | 'ward'): void;
  ids(): string[];
  size(): number;
  /** 0-based position in the list, -1 if not in it */
  posOf(id: string): number;
  /** move the cursor to a place (ignored when it is not in the list) */
  setCurrent(id: string | null): void;
  /** next / previous place from the cursor (skips hidden ticked ones); from nothing: the first unticked */
  neighbor(dir: 1 | -1): string | null;
  bump(): void;
  folded(): boolean;
  destroy(): void;
}

const OPEN_LIMIT = 250; // longer multi-prefecture lists start with their groups folded

// ---------------------------------------------------------------- GeoGuessr practice maps
// The dev server (vite.config.js) talks to map-making.app with the key from .env.local; the row stays hidden without it.
let ggEnabled = false;
let ggPractice = '';
const ggReady = (import.meta.env.DEV ? fetch('/api/mma/status') : Promise.reject(new Error('dev only'))).then((r) => r.json()).then((s) => { ggEnabled = !!s.enabled; ggPractice = s.practiceUrl ?? ''; }).catch(() => {});

async function geoguessrMap(codes: string[], scope: string): Promise<void> {
  const el = h(`<div class="modal-bg"><div class="modal gg-modal">
    <div class="modal-head"><h3>${icon('map')}GeoGuessr 練習マップ</h3><button class="icon-btn close">${icon('x')}</button></div>
    <div class="gg-body"><p class="dim">「日本geo 練習」を ${codes.length} か所に書き換えています…</p></div>
  </div></div>`);
  document.body.append(el);
  const close = () => el.remove();
  el.addEventListener('click', (e) => { if (e.target === el || (e.target as HTMLElement).closest('.close')) close(); });
  const bodyEl = el.querySelector('.gg-body') as HTMLElement;
  const post = (path: string) => fetch('/api/mma/' + path, { method: 'POST', body: JSON.stringify({ codes, name: `日本geo 練習 – ${scope}` }) })
    .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? r.status); return j; });
  try {
    const r = await post('practice');
    const miss = (r.missing as string[]).map((c) => db.muniByCode.get(c)?.display ?? c);
    bodyEl.innerHTML = `<p>「日本geo 練習」を <b>${r.count}</b> か所（${esc(scope)}）に更新しました。地点は Sumomo さんの「市町村学習用マップ」から：動かなくても市町村名が見える場所です。</p>
      ${miss.length ? `<p class="dim">ベースマップにない場所：${esc(miss.join('、'))}</p>` : ''}
      <ol class="gg-steps">
        <li><a class="btn" href="${r.url}" target="_blank" rel="noopener">${icon('external')}map-making.app で開く</a><small>地点の確認・調整</small></li>
        <li><button class="btn gg-json">${icon('arrow')}GeoGuessr 用 JSON を保存</button><small>GeoGuessr の Map Maker → Import に読み込む</small></li>
      </ol>`;
    bodyEl.querySelector('.gg-json')!.addEventListener('click', async () => {
      const j = await post('geoguessr');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify({ name: j.name, customCoordinates: j.customCoordinates }, null, 1)], { type: 'application/json' }));
      a.download = `nihongeo-practice-${codes.length}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
  } catch (e) {
    bodyEl.innerHTML = `<p>うまくいきませんでした：${esc(String((e as Error).message ?? e))}</p>${ggPractice ? `<p><a href="${ggPractice}" target="_blank" rel="noopener">map-making.app を開く</a></p>` : ''}`;
  }
}

export function studyList(o: StudyListOpts): StudyList {
  let kind: ListKind = 'pref';
  let wards: 'city' | 'ward' = config.wards;
  let groups: Group[] = [];
  let flat: Item[] = [];
  const pos = new Map<string, number>();
  const groupOf = new Map<string, number>();
  const byKey = new Map<string, string>(); // memo / tick key → id
  let current: string | null = null;
  let hideDone = false;

  const el = h(`<div class="study">
    <button class="sl-head" title="たたむ／ひらく">${icon('book')}<span>学習リスト</span><b class="sl-count"></b>${icon('chevron', 'sl-chev')}</button>
    <div class="sl-body">
      <div class="sl-tools">
        <div class="sl-seg"><button data-o="geo">北から順</button><button data-o="random">ランダム</button></div>
        <button class="sl-tool sl-scope" title="範囲を変える">${icon('filter')}<span></span></button>
        <button class="sl-tool sl-hide" title="覚えたものを隠す">${icon('eye')}</button>
      </div>
      <div class="sl-bar"><i></i></div>
      <div class="sl-items"></div>
      <div class="sl-foot">
        <span>テスト</span>
        <button class="sl-test" data-t="all" title="このリスト全部をかんたんモードでテスト">全部 <b></b></button>
        <button class="sl-test" data-t="learned" title="覚えたものだけテスト">覚えた <b></b></button>
      </div>
      <div class="sl-foot sl-gg hidden">
        <span>GeoGuessr</span>
        <a class="sl-test sl-gg-open" target="_blank" rel="noopener" title="Sumomo さんの「市町村学習用マップ」を GeoGuessr で開く"></a>
        <button class="sl-test gg-custom" data-g="all" title="このリストで GeoGuessr 練習マップを作る">全部 <b></b></button>
        <button class="sl-test gg-custom" data-g="todo" title="まだ覚えていない場所だけで練習マップを作る">まだ <b></b></button>
      </div>
    </div>
  </div>`);
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;
  const box = $('.sl-items');

  const keyOf = (id: string) => (kind === 'lm' ? 'lm:' + id : id);
  const rowOf = (id: string) => box.querySelector(`.sl-row[data-id="${CSS.escape(id)}"]`) as HTMLElement | null;

  function rowHtml(it: Item): string {
    const key = keyOf(it.id);
    const flag = (config.mode === 'flag' || pictureMode(config.mode)) && kind !== 'lm'
      ? it.flag ? `<img class="sl-flag" src="${it.flag}" loading="lazy" alt="">` : '<i class="sl-flag"></i>'
      : '';
    const kana = config.mode === 'reading' || config.mode === 'yomi' ? `<small>${esc(it.kana)}</small>` : '';
    return `<div class="sl-row ${learned.has(key) ? 'on' : ''}" data-id="${esc(it.id)}">
      <button class="sl-check" title="覚えた"></button>${flag}
      <span class="sl-name">${esc(it.name)}${kana}</span>
      <span class="sl-memo">${memoKeys.has(key) ? icon('pencil') : ''}</span></div>`;
  }

  /** Rows of a folded group are only created when it is first opened (a full list has 1,741 places). */
  function openGroup(gi: number): HTMLElement {
    const g = box.children[gi] as HTMLElement;
    const rows = g.querySelector('.sl-rows') as HTMLElement;
    if (!rows.childElementCount) rows.innerHTML = groups[gi].items.map(rowHtml).join('');
    g.classList.add('open');
    return g;
  }

  function build(): void {
    groups = studyOrder(listItems(kind, wards), config.learnOrder, kind);
    flat = groups.flatMap((g) => g.items);
    pos.clear();
    groupOf.clear();
    byKey.clear();
    flat.forEach((it, i) => { pos.set(it.id, i); byKey.set(keyOf(it.id), it.id); });
    groups.forEach((g, gi) => g.items.forEach((it) => groupOf.set(it.id, gi)));
    const multi = groups.length > 1;
    const open = !multi || flat.length <= OPEN_LIMIT;
    box.innerHTML = flat.length
      ? groups.map((g) => `<div class="sl-group" data-pref="${g.pref ?? ''}">${multi
        ? `<button class="sl-pref">${icon('chevron', 'sl-gchev')}<span>${esc(db.prefByCode.get(g.pref!)?.name ?? '')}</span><small></small></button>`
        : ''}<div class="sl-rows"></div></div>`).join('')
      : `<div class="sl-empty">${kind === 'lm' ? 'この範囲にランドマークはありません' : '場所がありません'}</div>`;
    if (open) groups.forEach((_, gi) => openGroup(gi));
    box.scrollTop = 0;
    el.querySelectorAll<HTMLElement>('.sl-seg button').forEach((b) => b.classList.toggle('active', b.dataset.o === config.learnOrder));
    const scope = $('.sl-scope');
    scope.classList.toggle('hidden', kind === 'pref');
    ggRow();
    scope.querySelector('span')!.textContent = kind === 'muni' ? prefSummary(config.muniPrefs, '全国') : prefSummary(config.landmarkPrefs, '全国');
    counts();
    if (current && pos.has(current)) setCurrent(current);
    else current = null;
  }

  function counts(): void {
    let done = 0;
    const per = new Map<string, number>();
    for (const it of flat) {
      if (!learned.has(keyOf(it.id))) continue;
      done++;
      per.set(it.pref, (per.get(it.pref) ?? 0) + 1);
    }
    $('.sl-count').textContent = `${done}/${flat.length}`;
    $('.sl-bar i').style.width = `${flat.length ? (done / flat.length) * 100 : 0}%`;
    $('.sl-test[data-t="all"] b').textContent = String(flat.length);
    $('.sl-test[data-t="learned"] b').textContent = String(done);
    ($('.sl-test[data-t="learned"]') as HTMLButtonElement).disabled = !done;
    ($('.sl-test[data-t="all"]') as HTMLButtonElement).disabled = !flat.length;
    $('.sl-test[data-g="all"] b').textContent = String(flat.length);
    $('.sl-test[data-g="todo"] b').textContent = String(flat.length - done);
    ($('.sl-test[data-g="todo"]') as HTMLButtonElement).disabled = flat.length === done;
    if (groups.length > 1) {
      box.querySelectorAll<HTMLElement>('.sl-group').forEach((g, i) => {
        const n = groups[i].items.length;
        const d = per.get(groups[i].pref!) ?? 0;
        g.querySelector('.sl-pref small')!.textContent = `${d}/${n}`;
        g.classList.toggle('done', d === n);
      });
    }
  }

  function setCurrent(id: string | null): void {
    if (id && !pos.has(id)) return;
    box.querySelector('.sl-row.cur')?.classList.remove('cur');
    current = id;
    if (!id) return;
    openGroup(groupOf.get(id)!);
    const row = rowOf(id);
    if (!row) return;
    row.classList.add('cur');
    const r = row.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (!b.height) return; // folded
    if (r.top < b.top + 30 || r.bottom > b.bottom - 4) box.scrollTop += r.top - b.top - b.height * 0.35;
  }

  function neighbor(dir: 1 | -1): string | null {
    if (!flat.length) return null;
    const ok = (it: Item) => !hideDone || !learned.has(keyOf(it.id));
    if (current === null) return (flat.find((it) => !learned.has(keyOf(it.id))) ?? flat[0]).id;
    for (let i = pos.get(current)! + dir; i >= 0 && i < flat.length; i += dir) if (ok(flat[i])) return flat[i].id;
    return null;
  }

  function pickScope(): void {
    const muni = kind === 'muni';
    openPrefPicker(
      muni ? '学習する都道府県' : 'ランドマークの地域',
      muni ? config.muniPrefs : config.landmarkPrefs.length ? config.landmarkPrefs : db.prefs.map((p) => p.code),
      (codes) => (muni ? `${muniCount(codes, wards, config.northern, 'click').toLocaleString()} 自治体` : `${landmarkCount(codes)} か所`),
      (codes) => {
        if (muni) setConfig('muniPrefs', codes.length ? codes : db.prefs.map((p) => p.code));
        else setConfig('landmarkPrefs', codes.length === 47 ? [] : codes);
        build();
        o.onScope();
      },
    );
  }

  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.sl-head')) { el.classList.toggle('folded'); playClick(); o.onLayout(); return; }
    const seg = t.closest('.sl-seg button') as HTMLElement | null;
    if (seg) {
      playClick();
      if (seg.dataset.o === config.learnOrder && seg.dataset.o !== 'random') return;
      setConfig('learnOrder', seg.dataset.o as 'geo' | 'random'); // ランダム again = reshuffle
      build();
      return;
    }
    if (t.closest('.sl-hide')) {
      hideDone = !hideDone;
      el.classList.toggle('hide-done', hideDone);
      $('.sl-hide').classList.toggle('active', hideDone);
      $('.sl-hide').innerHTML = icon(hideDone ? 'eyeOff' : 'eye');
      playClick();
      return;
    }
    if (t.closest('.sl-scope')) { playClick(); pickScope(); return; }
    const gg = t.closest('[data-g]') as HTMLButtonElement | null;
    if (gg) {
      playClick();
      const items = gg.dataset.g === 'todo' ? flat.filter((it) => !learned.has(keyOf(it.id))) : flat;
      void geoguessrMap(items.map((it) => it.id), $('.sl-scope span').textContent ?? '');
      return;
    }
    const test = t.closest('.sl-test') as HTMLButtonElement | null;
    if (test) {
      playClick();
      o.onTest(test.dataset.t === 'learned' ? flat.filter((it) => learned.has(keyOf(it.id))).map((it) => it.id) : undefined);
      return;
    }
    const gh = t.closest('.sl-pref');
    if (gh) {
      const g = gh.parentElement!;
      const gi = [...box.children].indexOf(g);
      playClick();
      if (g.classList.contains('open')) g.classList.remove('open');
      else { openGroup(gi); o.onGroup(groups[gi].items.map((it) => it.id)); }
      return;
    }
    const row = t.closest('.sl-row') as HTMLElement | null;
    if (!row) return;
    const id = row.dataset.id!;
    if (t.closest('.sl-check')) { playClick(); setLearned(id, !row.classList.contains('on')); return; }
    o.onPick(id);
  });

  const offs = [
    onLearnedChange((key, on) => {
      const id = byKey.get(key);
      if (!id) return;
      rowOf(id)?.classList.toggle('on', on);
      counts();
    }),
    onMemoChange((key) => {
      const id = byKey.get(key);
      const m = id ? rowOf(id)?.querySelector('.sl-memo') : null;
      if (m) m.innerHTML = memoKeys.has(key) ? icon('pencil') : '';
    }),
  ];

  /** GeoGuessr row: Sumomo's map for the prefecture being studied (or the whole country), and – through the dev
   *  server – a custom practice map from this list. */
  function ggRow(): void {
    const g = ggMap(kind === 'muni' ? config.muniPrefs : []);
    const a = $('.sl-gg-open') as HTMLAnchorElement;
    a.href = g.url;
    a.textContent = g.label + ' ↗';
    $('.sl-gg').classList.toggle('hidden', kind === 'lm');
    el.querySelectorAll('.gg-custom').forEach((b) => b.classList.toggle('hidden', !(ggEnabled && kind === 'muni')));
  }
  void ggReady.then(ggRow);

  return {
    el,
    get kind() { return kind; },
    setKind(k, w) {
      if (k !== kind) current = null;
      kind = k;
      wards = w;
      build();
    },
    ids: () => flat.map((it) => it.id),
    size: () => flat.length,
    posOf: (id) => pos.get(id) ?? -1,
    setCurrent,
    neighbor,
    bump: () => shake($('.sl-count')),
    folded: () => el.classList.contains('folded'),
    destroy: () => offs.forEach((f) => f()),
  };
}
