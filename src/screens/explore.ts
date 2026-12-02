import { h, go, type Screen, esc } from '../ui';
import { icon } from '../icons';
import { MapView, allPrefDefs, muniDefs, type RegionDef, type Scene } from '../map';
import { db, nameOf, readingOf } from '../data';
import { landmarkCard, placeCard, type CardOpts } from '../card';
import { stepCarousel } from '../carousel';
import { speak, stopVoice, audioKey } from '../voice';
import { config, setConfig } from '../config';
import { playClick, playOpen } from '../sound';
import { toHiragana } from 'wanakana';
import { learned, isLearned, setLearned, onLearnedChange, kindOf, categoryOf, type ListKind } from '../learn';
import { studyList, type StudyList } from '../studylist';
import type { GameSettings } from '../game';

/** 'lm' (landmarks) is a 学習 list only: the prefecture map with pins. */
type Layer = ListKind;

/**
 * 自由探索. With 学習 on, a list of places sits on the left (tick them off as 覚えた, step through with ↑↓),
 * cards open with the memo pad, and the ticked places are green on the map.
 */
export function exploreScreen(arg?: unknown): Screen {
  let learn = !!(arg as { learn?: boolean } | undefined)?.learn;
  let layer: Layer = learn ? kindOf(config.category) : 'pref';
  let wards = config.wards;
  let pins = !learn; // landmark pins: off in 学習 unless the list is landmarks
  let names = false;
  let selected: string | null = null;
  let cardOpen = false;

  const el = h(`<section class="explore">
    <div class="map-wrap"></div>
    <div class="ex-toolbar">
      <div class="cb-group"><button class="cb-btn toggle learn-btn" data-t="learn" title="学習モード（l）">${icon('book')}学習</button></div>
      <div class="cb-group layer">
        <button class="cb-btn" data-layer="pref">都道府県</button>
        <button class="cb-btn" data-layer="muni">市区町村</button>
        <button class="cb-btn lm-layer" data-layer="lm">ランドマーク</button>
      </div>
      <div class="cb-group wards">
        <button class="cb-btn" data-wards="city">政令市＝市</button>
        <button class="cb-btn" data-wards="ward">政令市＝区</button>
      </div>
      <div class="cb-group">
        <button class="cb-btn toggle" data-t="pins">${icon('pin')}ランドマーク</button>
        <button class="cb-btn toggle" data-t="names">${icon('type')}名前を表示</button>
      </div>
      <div class="ex-search">
        ${icon('search')}<input placeholder="地名・読み・ローマ字で検索" spellcheck="false" autocomplete="off">
        <div class="ex-results"></div>
      </div>
    </div>
    <div class="map-controls">
      <button class="icon-btn zin" title="ズームイン">${icon('plus')}</button>
      <button class="icon-btn zout" title="ズームアウト">${icon('minus')}</button>
      <button class="icon-btn zfit" title="全体表示">${icon('scan')}</button>
    </div>
    <div class="play-hints"></div>
    <div class="card-slot"></div>
  </section>`);
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;
  const slot = $('.card-slot');
  const input = $<HTMLInputElement>('.ex-search input');
  const results = $('.ex-results');

  const map = new MapView($('.map-wrap'));
  map.hoverNames = true;
  const lmById = new Map(db.landmarks.map((l) => [l.id, l]));
  map.tooltipText = (id) => {
    const lm = lmById.get(id);
    return lm ? `${lm.name}　${lm.kana}` : `${nameOf(id)}　${readingOf(id)}`;
  };
  map.nameFor = (id) => lmById.get(id)?.name ?? (layer === 'muni' ? db.muniByCode.get(id)?.name ?? nameOf(id) : nameOf(id));

  // ---------------------------------------------------------- 学習 list
  let list: StudyList | null = null;
  function ensureList(): StudyList {
    if (list) return list;
    list = studyList({
      onPick: (id) => { playClick(); openItem(id, true); },
      onScope: () => fitList(650),
      onLayout: setInsets,
      onGroup: (ids) => map.fitRegions(ids, 650, 50),
      onTest: startTest,
    });
    el.append(list.el);
    return list;
  }
  function fitList(duration: number): void {
    if (!list) return;
    const ids = list.ids();
    if (layer === 'pref' || (layer === 'lm' && !config.landmarkPrefs.length) || (layer === 'muni' && config.muniPrefs.length >= 40)) map.fitAll(duration);
    else if (ids.length) map.fitCore(ids, duration);
  }

  function startTest(only?: string[]): void {
    const category = categoryOf(layer);
    const s: GameSettings = {
      category,
      mode: category === 'landmark' && config.mode === 'flag' ? 'click' : config.mode,
      difficulty: config.difficulty === 'hard' ? 'hard' : 'easy',
      count: 0,
      prefs: category === 'muni' ? config.muniPrefs : category === 'landmark' ? config.landmarkPrefs : [],
      wards, northern: config.northern,
      ...(only ? { only } : {}),
    };
    go('play', s);
  }

  /** Ticked places of the list's kind (prefectures / municipalities / landmarks) are green while 学習 is on. */
  const painted = (key: string) => (layer === 'lm' ? key.startsWith('lm:') : !key.startsWith('lm:') && (key.length === 2) === (layer === 'pref'));
  const idOfKey = (key: string) => (key.startsWith('lm:') ? key.slice(3) : key);
  function paintLearned(): void {
    if (!learn) return;
    for (const key of learned) if (painted(key)) map.setState(idOfKey(key), 'correct', 0);
  }

  function setInsets(): void {
    const w = el.clientWidth;
    const left = learn && list && !list.folded() && w > 900 ? 270 : 0;
    map.insets = { top: 56, right: cardOpen && w > 900 ? 440 : 0, bottom: 24, left };
  }

  function renderHints(): void {
    $('.play-hints').innerHTML = learn
      ? `<span><kbd>↑</kbd><kbd>↓</kbd> 前／次</span><span><kbd>enter</kbd> 覚えた→次</span><span><kbd>space</kbd> 覚えた</span><span><kbd>m</kbd> メモを書く</span><span><kbd>l</kbd> 学習をとじる</span>`
      : `<span>${icon('mouse')}クリックで詳細</span><span>ホイールでズーム・ドラッグで移動</span><span><kbd>/</kbd> 検索</span><span><kbd>l</kbd> 学習</span><span><kbd>esc</kbd> コマンド</span>`;
  }

  function build(): void {
    let scene: Scene;
    if (layer !== 'muni') scene = { regions: allPrefDefs(), brightContext: true };
    else {
      const regions: RegionDef[] = [];
      const context: RegionDef[] = [];
      for (const p of db.prefs) {
        const d = muniDefs(p.code, wards, true);
        regions.push(...d.regions);
        context.push(...d.context);
      }
      scene = { regions, context, outlines: allPrefDefs(), brightContext: true };
    }
    if (pins || layer === 'lm') scene.pins = db.landmarks.map((l) => ({ id: l.id, x: l.x, y: l.y }));
    map.setScene(scene);
    map.setShowNames(names);
    if (selected && map.hasRegion(selected)) map.setSelected(selected);
    paintLearned();
    el.classList.toggle('learning', learn);
    el.querySelectorAll('[data-layer]').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.layer === layer));
    el.querySelectorAll('[data-wards]').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.wards === wards));
    $('.wards').classList.toggle('hidden', layer !== 'muni');
    el.querySelector('[data-t="learn"]')!.classList.toggle('active', learn);
    el.querySelector('[data-t="pins"]')!.classList.toggle('active', pins || layer === 'lm');
    el.querySelector('[data-t="names"]')!.classList.toggle('active', names);
    renderHints();
  }

  function select(id: string | null): void {
    selected = id;
    map.setSelected(id);
    if (id) list?.setCurrent(id);
  }

  function showCard(card: HTMLElement): void {
    const old = slot.firstElementChild;
    slot.replaceChildren(card);
    if (old?.classList.contains('show')) card.classList.add('show', 'instant'); // stepping through: no slide-in
    else requestAnimationFrame(() => card.classList.add('show'));
    card.querySelectorAll('[data-lm]').forEach((b) => b.addEventListener('click', () => openLandmark((b as HTMLElement).dataset.lm!, true)));
    cardOpen = true;
    setInsets();
  }
  function closeCard(): void {
    const c = slot.firstElementChild;
    c?.classList.remove('show', 'instant');
    window.setTimeout(() => c?.isConnected && !c.classList.contains('show') && c.remove(), 220);
    cardOpen = false;
    bar = null;
    setInsets();
    select(null);
  }

  // 学習 bar on top of the card: ↑ n / N ↓ and the 覚えた tick
  let bar: HTMLElement | null = null;
  function learnBar(id: string): HTMLElement {
    const p = list?.posOf(id) ?? -1;
    const b = h(`<div class="learn-bar">
      ${p >= 0
        ? `<button class="lb-btn" data-nav="-1" title="前へ（↑）">${icon('chevron', 'up')}</button><span class="lb-pos">${p + 1} / ${list!.size()}</span><button class="lb-btn" data-nav="1" title="次へ（↓）">${icon('chevron')}</button>`
        : '<span class="lb-pos out">リスト外</span>'}
      <button class="lb-learned ${isLearned(id) ? 'on' : ''}" title="覚えた（space）／ enter で覚えた→次へ">${icon('check')}<span>覚えた</span></button>
    </div>`);
    b.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      const nav = t.closest('[data-nav]') as HTMLElement | null;
      if (nav) { playClick(); step(Number(nav.dataset.nav) as 1 | -1); }
      else if (t.closest('.lb-learned')) { playClick(); setLearned(id, !isLearned(id)); }
    });
    bar = b;
    return b;
  }
  const cardOpts = (id: string): CardOpts => learn
    ? { memo: 'open', head: learnBar(id), onSubmit: doneNext, submitLabel: '覚えた→次へ' }
    : { memo: 'auto' };

  /** Bring a place into view without jumping around when it is already well visible. */
  function focus(id: string): void {
    const s = map.shownSize(id);
    if (lmById.has(id)) { if (!s) map.fitRegions([id], 650, 140, 9); return; } // pin + the area around it
    const { top, right, bottom, left } = map.insets;
    const view = Math.min(el.clientWidth - left - right, el.clientHeight - top - bottom);
    if (s >= 36 && s <= view * 0.85) return; // already well visible: keep the map still
    map.fitRegions([id], 650, Math.max(40, view * 0.3), 60); // the place fills ~40% of the view, with its neighbours around it
  }

  function openPlace(id: string, fly = false): void {
    playOpen();
    if (config.autoSpeak) speak(id, readingOf(id));
    select(id);
    showCard(placeCard(id, closeCard, cardOpts(id)));
    if (fly) learn ? focus(id) : map.fitRegions([id], 700, 70, 40);
  }
  function openLandmark(id: string, fly = false): void {
    playOpen();
    if (config.autoSpeak) speak('lm:' + id, lmById.get(id)?.kana ?? '');
    select(id);
    const lm = lmById.get(id)!;
    showCard(landmarkCard(lm, { onClose: closeCard, ...cardOpts(id) }));
    if (fly) {
      if (!pins && layer !== 'lm') { pins = true; build(); }
      if (learn) focus(id);
      else map.fitRegions([id], 700, 140, 25);
    }
  }
  const openItem = (id: string, fly: boolean) => (lmById.has(id) ? openLandmark(id, fly) : openPlace(id, fly));

  function step(dir: 1 | -1): void {
    if (!list) return;
    const id = list.neighbor(dir);
    if (id) openItem(id, true);
    else list.bump();
  }
  function doneNext(): void {
    if (selected) setLearned(selected, true);
    step(1);
  }

  const offLearned = onLearnedChange((key, on) => {
    if (!learn) return;
    if (painted(key)) map.setState(idOfKey(key), on ? 'correct' : null, 200);
    if (selected && audioKey(selected) === key) bar?.querySelector('.lb-learned')?.classList.toggle('on', on);
  });

  function setLearn(on: boolean): void {
    learn = on;
    if (!on && layer === 'lm') layer = 'pref';
    if (on) {
      const l = ensureList();
      l.el.classList.remove('hidden');
      l.setKind(layer, wards);
    } else {
      list?.el.classList.add('hidden');
      map.clearStates();
    }
    build();
    setInsets();
    if (selected && cardOpen) openItem(selected, false); // same place, card in the other style
    else if (on) fitList(650);
  }

  function setLayer(l: Layer): void {
    if (l === layer) return;
    layer = l;
    closeCard();
    build();
    if (learn) { list!.setKind(layer, wards); fitList(650); }
  }

  map.onRegionClick = (id) => { playClick(); openPlace(id); };
  map.onPinClick = (id) => { playClick(); openLandmark(id); };

  // ---------------------------------------------------------- search
  type Hit = { kind: 'pref' | 'muni' | 'lm'; id: string; name: string; sub: string };
  let hits: Hit[] = [];
  let hi = 0;
  function search(q: string): void {
    q = q.trim();
    if (!q) { results.innerHTML = ''; hits = []; return; }
    const kana = toHiragana(q, { passRomaji: false }).replace(/[a-z]/gi, '');
    const out: Hit[] = [];
    const test = (name: string, reading: string) => name.includes(q) || (kana.length > 0 && reading.startsWith(kana));
    for (const p of db.prefs) if (test(p.name, p.kana)) out.push({ kind: 'pref', id: p.code, name: p.name, sub: p.kana });
    for (const d of db.designated) if (test(d.name, d.kana)) out.push({ kind: 'muni', id: d.code, name: d.name, sub: `${db.prefByCode.get(d.pref)!.name}・${d.kana}` });
    for (const m of db.munis) {
      const reading = m.type === 'ward' ? (m.cityKana ?? '') + m.kana : m.kana;
      if (test(m.display, reading) || (m.type === 'ward' && test(m.name, m.kana))) out.push({ kind: 'muni', id: m.code, name: m.display, sub: `${db.prefByCode.get(m.pref)!.name}・${reading}` });
    }
    for (const l of db.landmarks) if (test(l.name, l.kana) || l.alt.some((a) => kana && a.startsWith(kana))) out.push({ kind: 'lm', id: l.id, name: l.name, sub: `${l.place}・${l.kana}` });
    hits = out.slice(0, 9);
    hi = 0;
    renderHits();
  }
  function renderHits(): void {
    results.innerHTML = hits.length
      ? hits.map((x, i) => `<button class="ex-hit ${i === hi ? 'sel' : ''}" data-i="${i}">${icon(x.kind === 'lm' ? 'pin' : 'map')}<b>${esc(x.name)}</b><small>${esc(x.sub)}</small></button>`).join('')
      : '<div class="ex-none">見つかりません</div>';
  }
  function choose(x: Hit | undefined): void {
    if (!x) return;
    input.value = '';
    results.innerHTML = '';
    input.blur();
    if (x.kind === 'lm') return openLandmark(x.id, true);
    if (x.kind === 'pref') {
      if (layer === 'muni') {
        // keep the municipality layer, just frame the prefecture
        map.fitRegions(db.munis.filter((m) => m.pref === x.id).map((m) => (wards === 'city' && m.cityCode ? m.cityCode : m.code)), 700, 50);
        showCard(placeCard(x.id, closeCard, cardOpts(x.id)));
        return;
      }
      return openPlace(x.id, true);
    }
    const m = db.muniByCode.get(x.id)!;
    const w = m.type === 'ward' ? 'ward' : m.type === 'designated' ? 'city' : wards;
    if (w !== wards) { wards = w; setConfig('wards', w); }
    if (layer !== 'muni') setLayer('muni');
    else { build(); if (learn) list!.setKind(layer, wards); }
    openPlace(x.id, true);
  }
  input.addEventListener('input', () => search(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { hi = Math.min(hits.length - 1, hi + 1); renderHits(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { hi = Math.max(0, hi - 1); renderHits(); e.preventDefault(); }
    else if (e.key === 'Enter' && !e.isComposing) { choose(hits[hi]); e.preventDefault(); }
    else if (e.key === 'Escape') { input.value = ''; results.innerHTML = ''; input.blur(); e.preventDefault(); e.stopPropagation(); }
  });
  results.addEventListener('mousedown', (e) => {
    const b = (e.target as Element).closest('.ex-hit') as HTMLElement | null;
    if (b) { e.preventDefault(); choose(hits[Number(b.dataset.i)]); }
  });

  // ---------------------------------------------------------- toolbar
  el.querySelector('.ex-toolbar')!.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('.cb-btn') as HTMLElement | null;
    if (!b) return;
    playClick();
    if (b.dataset.layer) setLayer(b.dataset.layer as Layer);
    else if (b.dataset.wards) {
      wards = b.dataset.wards as 'city' | 'ward';
      setConfig('wards', wards);
      closeCard();
      build();
      if (learn) list!.setKind(layer, wards);
    } else if (b.dataset.t === 'learn') setLearn(!learn);
    else if (b.dataset.t === 'pins') { pins = !pins; build(); }
    else if (b.dataset.t === 'names') { names = !names; map.setShowNames(names); b.classList.toggle('active', names); }
  });
  el.querySelector('.map-controls')!.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.zin')) map.zoomBy(1.7);
    else if (t.closest('.zout')) map.zoomBy(1 / 1.7);
    else if (t.closest('.zfit')) learn ? fitList(650) : map.fitAll(650);
  });

  build();
  if (learn) { const l = ensureList(); l.setKind(layer, wards); }
  setInsets();
  void map.ready.then(() => (learn ? fitList(0) : map.fitAll(0)));

  return {
    el,
    name: 'explore',
    onKey(e) {
      if (document.activeElement === input) return true;
      if (document.activeElement?.tagName === 'TEXTAREA') return; // typing a memo
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && stepCarousel(slot, e.key === 'ArrowLeft' ? -1 : 1)) return true;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); input.focus(); return true; }
      if (e.key === '+' || e.key === '=') { map.zoomBy(1.7); return true; }
      if (e.key === '-') { map.zoomBy(1 / 1.7); return true; }
      if (e.key === '0') { learn ? fitList(650) : map.fitAll(650); return true; }
      if (e.key === 'n') { names = !names; map.setShowNames(names); el.querySelector('[data-t="names"]')!.classList.toggle('active', names); return true; }
      if (e.key === 'l') { playClick(); setLearn(!learn); return true; }
      if (!learn) return;
      if (e.key === 'ArrowDown') { step(1); return true; }
      if (e.key === 'ArrowUp') { step(-1); return true; }
      if (e.key === 'Enter' && selected) { doneNext(); return true; }
      if (e.key === ' ' && selected) { playClick(); setLearned(selected, !isLearned(selected)); return true; }
      if (e.key === 'm' && cardOpen) { slot.querySelector<HTMLTextAreaElement>('.memo-text')?.focus(); return true; }
    },
    destroy() { offLearned(); list?.destroy(); stopVoice(); map.destroy(); },
  };
}
