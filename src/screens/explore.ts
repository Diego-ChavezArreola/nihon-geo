import { h, go, type Screen, esc } from '../ui';
import { icon } from '../icons';
import { MapView, allPrefDefs, muniDefs, type RegionDef, type Scene } from '../map';
import { db, nameOf, readingOf } from '../data';
import { landmarkCard, placeCard, type CardOpts } from '../card';
import { stepCarousel } from '../carousel';
import { speak, stopVoice, audioKey } from '../voice';
import { config, setConfig, type ColorView } from '../config';
import { playClick, playOpen } from '../sound';
import { toHiragana } from 'wanakana';
import { learned, isLearned, setLearned, onLearnedChange, kindOf, categoryOf, type ListKind } from '../learn';
import { studyList, type StudyList } from '../studylist';
import type { GameSettings } from '../game';
import { COLOR_VIEWS, STAT_VIEWS, otherSameName, otherSameReading, placeById, PAINT, paintColor, colorsFor, getPaint, setPaint, clearPaint, allPlaces, sameName, sameReading, type LegendEntry, type Place } from '../colorviews';
import { ruby } from './play';
import { prefSummary } from './home';
import { openPrefPicker } from '../prefpicker';
import { CREDITS, loadStats, statsNow, loadRail, loadPeaks, loadLayerWiki, type LayerName, type LayerItem, type RailData, type PeaksData, type LayerWiki } from '../layers';
import { layerCard, type LayerCardData } from '../card';
import { addons, pictureMode, type ExploreAddon } from '../addons';

/** Short konbini chain names for tooltips and credits. */
const short = (name: string) => name.replace(/‐.*$/, '').replace('ファミリーマート', 'ファミマ').replace('セイコーマート', 'セコマ');
const LAYER_MENU: [LayerName, string][] = [['sea', '海の深さ・周りの国'], ['shinkansen', '新幹線'], ['rail', '在来線・私鉄'], ['peaks', '山（主な山・各県の最高地点）'], ['volcanoes', '活火山']];

/** 'lm' (landmarks) is a 学習 list only: the prefecture map with pins. */
type Layer = ListKind;

/**
 * 自由探索. With 学習 on, a list of places sits on the left (tick them off as 覚えた, step through with ↑↓),
 * cards open with the memo pad, and the ticked places are green on the map.
 */
export function exploreScreen(arg?: unknown): Screen {
  // 色分け and 地図 menus: the built-in entries and the add-ons' (theirs before 自分で塗る)
  const VIEWS: [ColorView, string][] = [...COLOR_VIEWS.filter(([v]) => v !== 'paint'), ...addons.flatMap((a) => a.views ?? []), ...COLOR_VIEWS.filter(([v]) => v === 'paint')];
  const LAYERS: [string, string][] = [...LAYER_MENU, ...addons.flatMap((a) => a.layers ?? [])];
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
        <button class="cb-btn toggle furi-toggle" data-t="furi" title="ふりがな（f）"><span class="furi-ico">ふ</span></button>
      </div>
      <div class="cb-group colors-group">
        <button class="cb-btn toggle" data-t="colors" title="色分け（c）">${icon('palette')}<span class="cv-label">色分け</span>${icon('chevron', 'cv-chev')}</button>
        <div class="ex-colors hidden">${VIEWS.map(([v, l]) => `<button class="ex-cv" data-cv="${v}">${l}</button>`).join('')}</div>
      </div>
      <div class="cb-group layers-group">
        <button class="cb-btn toggle" data-t="layers" title="地図の表示">${icon('layers')}地図${icon('chevron', 'cv-chev')}</button>
        <div class="ex-layers hidden">${LAYERS.map(([k, l]) => `<button class="ex-cv ex-ly" data-ly="${k}">${l}</button>`).join('')}<div class="ly-credit"></div></div>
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
    <div class="ex-legends"><div class="ex-legend ly-legend hidden"></div><div class="ex-legend cv-legend hidden"></div><div class="ex-legend x-panel hidden"></div></div>
    <div class="play-hints"></div>
    <div class="card-slot"></div>
  </section>`);
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;
  const slot = $('.card-slot');
  const input = $<HTMLInputElement>('.ex-search input');
  const results = $('.ex-results');

  const map = new MapView($('.map-wrap'));
  map.hoverNames = true;
  // add-ons: what they show in 自由探索
  const xPanel = $('.x-panel');
  const xs: (ExploreAddon & { name: string })[] = addons.flatMap((a) => (a.explore ? [{ ...a.explore({
    map, panel: xPanel,
    layer: () => layer, setLayer: (l) => setLayer(l), mapIds: (c) => mapIds(c), goPlace: (id) => goPlace(id), view: () => view,
    picked: () => legend.find((e) => e.key === pickedLegend)?.ids ?? null,
    layerOn: (k) => !!config.mapLayers[k], refresh: () => applyColors(),
    resetHighlights: () => map.setHighlights(hlIds.length ? hlIds.flatMap(mapIds) : addonHighlights() ?? []),
  }), name: a.name }] : []));
  const addonHighlights = () => xs.map((x) => x.highlights?.()).find(Boolean) ?? null;
  const overlays = () => xs.forEach((x) => x.overlay?.());
  const cardExtra = () => Object.fromEntries(xs.map((x) => [x.name, x.card]));
  const lmById = new Map(db.landmarks.map((l) => [l.id, l]));
  map.tooltipText = (id) => {
    const lm = lmById.get(id);
    const base = lm ? `${lm.name}　${lm.kana}` : `${nameOf(id)}　${readingOf(id)}`;
    return lm ? base : base + statLine(id);
  };
  /** The numbers behind the konbini / population colours, for the tooltip. */
  function statLine(id: string): string {
    const pre = xs.map((x) => x.tipPrefix?.(id) ?? '').join('');
    for (const x of xs) { const t = x.tooltip?.(id, view); if (t != null) return pre + t; }
    return pre + statLineOf(id);
  }
  function statLineOf(id: string): string {
    if (view === 'samename') {
      const p = placeById(id);
      if (!p) return '';
      const where = (q: Place) => q.name + (q.kind === 'pref' ? '' : `（${db.prefByCode.get(q.pref)?.name ?? ''}）`);
      const list = (a: Place[]) => a.slice(0, 4).map(where).join('・') + (a.length > 4 ? ` ほか${a.length - 4}` : '');
      const same = otherSameName(p), read = otherSameReading(p).filter((q) => !same.includes(q));
      return (same.length ? `
同じ名前: ${list(same)}` : '') + (read.length ? `
同じ読み: ${list(read)}` : '');
    }
    const st = statsNow();
    if (!st) return '';
    if (view === 'pop' || view === 'density') {
      const p = st.census.pop[id];
      return p ? `
人口 ${p[0].toLocaleString()} 人・${p[2].toLocaleString()} 人/km²` : '';
    }
    if (view === 'konbini') {
      const n = st.konbini.n[id.length === 2 ? id : id.slice(0, 2)];
      if (!n) return '';
      return `
${id.length === 2 ? '' : '（県全体）'}` + st.konbini.chains.map((c, i) => [short(c.name), n[i]] as const).filter(([, v]) => v).sort((a, b) => b[1] - a[1]).map(([nm, v]) => `${nm} ${v.toLocaleString()}`).join('・');
    }
    if (view === 'popchange') {
      const p = st.census.pop[id];
      if (!p) return '';
      if (!(p[1] > 0)) return `
${p[0].toLocaleString()} 人（2020年は避難指示で 0 人）`;
      const ch = ((p[0] - p[1]) / p[1]) * 100;
      return `
${p[1].toLocaleString()} → ${p[0].toLocaleString()} 人（${ch >= 0 ? '+' : '−'}${Math.abs(ch).toFixed(1)}%）`;
    }
    return '';
  }
  map.nameFor = (id) => lmById.get(id)?.name ?? (layer === 'muni' ? db.muniByCode.get(id)?.name ?? nameOf(id) : nameOf(id));
  map.nameKana = (id) => {
    if (!config.furigana) return undefined;
    const lm = lmById.get(id);
    if (lm) return lm.kana;
    const m = layer === 'muni' ? db.muniByCode.get(id) : undefined;
    return m ? m.kana : readingOf(id);
  };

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
      mode: category === 'landmark' && (config.mode === 'flag' || pictureMode(config.mode)) ? 'click' : config.mode,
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
      : `<span>${icon('mouse')}クリックで詳細</span><span>ホイールでズーム・ドラッグで移動</span><span><kbd>/</kbd> 検索</span><span><kbd>c</kbd> 色分け</span><span><kbd>f</kbd> ふりがな</span><span><kbd>l</kbd> 学習</span><span><kbd>esc</kbd> コマンド</span>`;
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
    el.querySelector('[data-t="furi"]')!.classList.toggle('active', config.furigana);
    applyColors();
    if (hlIds.length) map.setHighlights(hlIds.flatMap(mapIds));
    else map.setHighlights(addonHighlights() ?? []);
    renderHints();
  }

  function select(id: string | null): void {
    selected = id;
    map.setSelected(id);
    map.setLayerSelected(null);
    if (id) list?.setCurrent(id);
  }

  function showCard(card: HTMLElement): void {
    const old = slot.firstElementChild;
    slot.replaceChildren(card);
    if (old?.classList.contains('show')) card.classList.add('show', 'instant'); // stepping through: no slide-in
    else requestAnimationFrame(() => card.classList.add('show'));
    card.querySelectorAll('[data-lm]').forEach((b) => b.addEventListener('click', () => openLandmark((b as HTMLElement).dataset.lm!, true)));
    card.querySelectorAll('[data-place]').forEach((b) => b.addEventListener('click', () => { playClick(); goPlace((b as HTMLElement).dataset.place!); }));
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
    ? { memo: 'open', head: learnBar(id), onSubmit: doneNext, submitLabel: '覚えた→次へ', related: true, extra: cardExtra() }
    : { memo: 'folded', related: true, extra: cardExtra() };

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
    scoped = on && config.searchScoped;
    if (results.classList.contains('open')) search(input.value);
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

  map.onRegionClick = (id) => {
    playClick();
    if (view === 'paint') { paintAt(id); return; }
    openPlace(id);
  };
  map.onPinClick = (id) => { playClick(); openLandmark(id); };
  map.onLayerClick = (item) => { playClick(); void openLayerItem(item); };

  // ---------------------------------------------------------- colour views (色分け)
  let view: ColorView = VIEWS.some(([v]) => v === config.colorView) ? config.colorView : 'none';
  let brush = PAINT[0];
  let erasing = false;
  let legend: LegendEntry[] = [];
  let pickedLegend: string | null = null;
  const legendEl = $('.cv-legend');
  function applyColors(): void {
    if (STAT_VIEWS.includes(view) && !statsNow()) { loadStats().then(() => applyColors(), (e) => console.warn('stats', e)); }
    const r = colorsFor(view, layer === 'muni' ? 'muni' : 'pref', map.regionIds());
    // an add-on showing something of its own colours over any 色分け
    const over = xs.map((x) => x.tints?.()).find(Boolean);
    map.setTints(over ?? (view === 'none' ? null : r.tints));
    legend = r.legend;
    if (pickedLegend && !legend.some((e) => e.key === pickedLegend)) pickedLegend = null;
    overlays();
    renderLegend();
    const cvName = VIEWS.find(([v]) => v === view)![1].replace(/（.*$/, '');
    el.querySelector('.cv-label')!.textContent = view === 'none' ? '色分け' : `色分け：${cvName}`;
    el.querySelector('[data-t="colors"]')!.classList.toggle('active', view !== 'none');
    el.querySelectorAll<HTMLElement>('.ex-cv[data-cv]').forEach((b) => b.classList.toggle('on', b.dataset.cv === view));
  }
  function renderLegend(): void {
    legendEl.classList.toggle('hidden', view === 'none' || xs.some((x) => x.hidesLegend?.()));
    if (view === 'none') return;
    if (view === 'paint') {
      const n = Object.keys(getPaint()).filter((id) => map.hasRegion(id)).length;
      legendEl.innerHTML = `<div class="lg-title">${icon('brush')}自分で塗る <span class="dim">${n} か所</span></div>
        <div class="lg-paint">${PAINT.map((c) => `<button class="lg-sw ${!erasing && c === brush ? 'on' : ''}" data-brush="${c}" style="--c:${paintColor(c)}" title="この色で塗る"></button>`).join('')}
          <button class="lg-erase ${erasing ? 'on' : ''}" title="消しゴム">${icon('eraser')}</button></div>
        <div class="lg-hint">クリックで塗る・同じ色をもう一度で消す</div>
        <div class="lg-row-btns">${legend.filter((e) => e.ids.length).map((e) => `<button class="lg-item ${pickedLegend === e.key ? 'on' : ''}" data-lg="${e.key}" style="--c:${e.color}"><i></i>${e.ids.length}</button>`).join('')}
          ${n ? '<button class="lg-clear">全部消す</button>' : ''}</div>`;
      return;
    }
    legendEl.innerHTML = `<div class="lg-title">${icon('palette')}${esc(VIEWS.find(([v]) => v === view)![1])}</div>`
      + legend.map((e) => `<button class="lg-item ${pickedLegend === e.key ? 'on' : ''}" data-lg="${esc(e.key)}" style="--c:${e.color}" title="${pickedLegend === e.key ? 'もう一度クリックで全部の色に戻す' : 'クリックでこの色の場所だけ表示'}"><i></i><span>${esc(e.label)}</span><b>${e.ids.length}</b></button>`).join('')
      + `<div class="lg-hint">${pickedLegend ? 'もう一度クリックで全部の色に戻す' : '項目をクリックでその場所だけ表示'}</div>`
      + (view === 'konbini' ? `<div class="lg-hint lg-src">${esc(CREDITS.konbini)}（${statsNow()?.konbini.chains.map((c) => `${short(c.name)} ${c.asOf}`).join('・') ?? ''}）</div>` : '')
      + (view === 'popchange' || view === 'pop' || view === 'density' ? `<div class="lg-hint lg-src">${esc(CREDITS.census)}</div>` : '')
      + xs.map((x) => x.source?.(view) ?? '').join('');
  }
  function setView(v: ColorView): void {
    view = v;
    setConfig('colorView', v);
    pickedLegend = null;
    if (!hlIds.length) map.setHighlights([]);
    if (v === 'suffix' && layer === 'pref') { setLayer('muni'); return; } // 市・町・村 readings live on the municipality layer
    applyColors();
  }
  function paintAt(id: string): void {
    const cur = getPaint()[id];
    setPaint(id, erasing || cur === brush ? null : brush);
    applyColors();
  }
  // the colours come from the theme: a new theme → recolour
  let themeNow = document.documentElement.dataset.theme;
  const themeWatch = new MutationObserver(() => {
    if (document.documentElement.dataset.theme === themeNow) return;
    themeNow = document.documentElement.dataset.theme;
    if (view !== 'none') applyColors();
    void renderLayerLegend(); // its line and sea colours too
  });
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  legendEl.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const sw = t.closest('[data-brush]') as HTMLElement | null;
    if (sw) { brush = sw.dataset.brush!; erasing = false; renderLegend(); return; }
    if (t.closest('.lg-erase')) { erasing = !erasing; renderLegend(); return; }
    if (t.closest('.lg-clear')) {
      const ids = map.regionIds().filter((id) => getPaint()[id]);
      if (confirm(`この地図で塗った ${ids.length} か所を消しますか？`)) { clearPaint(ids); applyColors(); }
      return;
    }
    const item = t.closest('[data-lg]') as HTMLElement | null;
    if (!item) return;
    playClick();
    pickedLegend = pickedLegend === item.dataset.lg ? null : item.dataset.lg!;
    const e2 = legend.find((x) => x.key === pickedLegend);
    map.setHighlights(e2 ? e2.ids : hlIds.flatMap(mapIds));
    if (e2?.ids.length) map.fitRegions(e2.ids, 650, 40);
    overlays();
    renderLegend();
  });

  // ---------------------------------------------------------- search
  // すべて = name / reading / rōmaji match; 同じ読み = places read the same (written differently);
  // 同じ名前 = places written the same (maybe read differently). Limited to the 範囲 when the filter is on.
  type Hit = { kind: 'pref' | 'muni' | 'lm' | 'x'; id: string; name: string; kana: string; sub: string; diff?: boolean; icon?: string; pick?: () => void };
  type Tab = 'all' | 'reading' | 'name';
  type Group = { title: string; note: string; hits: Hit[] };
  let tab: Tab = 'all';
  let tabs: Record<Tab, Group[]> = { all: [], reading: [], name: [] };
  let flat: Hit[] = [];
  let hi = 0;
  let hlIds: string[] = []; // search results lit up on the map
  let scoped = learn && config.searchScoped;
  const scopePrefs = () => (layer === 'lm' ? config.landmarkPrefs : config.muniPrefs);
  const inScope = (pref: string) => { if (!scoped) return true; const s = scopePrefs(); return !s.length || s.length >= 47 || s.includes(pref); };
  const prefName = (c: string) => db.prefByCode.get(c)?.name ?? '';
  const hitOf = (p: Place): Hit => ({ kind: p.kind, id: p.id, name: p.name, kana: p.kana, sub: p.kind === 'pref' ? p.kana : `${prefName(p.pref)}・${p.kana}` });
  /** Region ids on the current map for a place (a ward ↔ its city depending on 政令市＝市／区). */
  function mapIds(id: string): string[] {
    if (lmById.has(id)) return [id];
    if (id.startsWith('x:')) return [];
    if (id.length === 2) return layer === 'muni' ? [] : [id];
    if (layer !== 'muni') return [];
    const m = db.muniByCode.get(id);
    if (m?.type === 'ward' && wards === 'city' && m.cityCode) return [m.cityCode];
    if (m?.type === 'designated' && wards === 'ward') return m.wards ?? [];
    return [id];
  }

  function search(q: string): void {
    q = q.trim();
    if (!q) { closeResults(); return; }
    const kana = toHiragana(q, { passRomaji: false }).replace(/[a-z]/gi, '');
    const test = (name: string, reading: string) => name.includes(q) || (kana.length > 0 && reading.startsWith(kana));
    const exact = (p: Place) => p.name === q || p.base === q || p.short === q || (!!kana && (p.kana === kana || p.baseKana === kana));
    const found: Place[] = [];
    for (const p of allPlaces()) {
      if (!inScope(p.pref)) continue;
      if (test(p.name, p.kana) || (p.short && test(p.short, p.shortKana ?? '')) || (!!kana && p.baseKana.startsWith(kana))) found.push(p);
    }
    found.sort((a, b) => Number(exact(b)) - Number(exact(a)) || (a.kind === 'pref' ? -1 : 0) - (b.kind === 'pref' ? -1 : 0) || a.name.length - b.name.length);
    const all: Hit[] = found.map(hitOf);
    for (const l of db.landmarks) {
      if (!inScope(l.pref)) continue;
      if (test(l.name, l.kana) || l.alt.some((a) => kana && a.startsWith(kana))) all.push({ kind: 'lm', id: l.id, name: l.name, kana: l.kana, sub: `${l.place}・${l.kana}` });
    }
    // the add-ons' own results
    for (const x of xs) for (const r of x.search?.(q, kana) ?? []) all.push({ kind: 'x', id: `x:${all.length}`, name: r.name, kana: r.kana, sub: r.sub, icon: r.icon, pick: r.pick });
    // keys to group by: what was typed, then what the best matches are called / read
    const seeds = found.slice(0, 8);
    const readKeys = [...new Set([...(kana && sameReading(kana).length ? [kana] : []), ...seeds.map((p) => p.baseKana)])].slice(0, 8);
    const nameKeys = [...new Set([...(sameName(q).length ? [q] : []), ...seeds.map((p) => p.base)])].slice(0, 8);
    const grouped = (keys: string[], members: (k: string) => Place[], title: (k: string, ps: Place[]) => Group['title'], note: (ps: Place[]) => string, diff: (p: Place, ps: Place[]) => boolean): Group[] => {
      const out: Group[] = [];
      const seen = new Set<string>();
      for (const k of keys) {
        const ps = members(k).filter((p) => inScope(p.pref));
        if (ps.length < 2 || seen.has(k)) continue;
        seen.add(k);
        out.push({ title: title(k, ps), note: note(ps), hits: ps.map((p) => ({ ...hitOf(p), diff: diff(p, ps) })) });
      }
      return out;
    };
    const majority = (vals: string[]) => { const c = new Map<string, number>(); for (const v of vals) c.set(v, (c.get(v) ?? 0) + 1); return [...c].sort((a, b) => b[1] - a[1])[0]?.[0]; };
    tabs = {
      all: all.length ? [{ title: '', note: '', hits: all.slice(0, 300) }] : [],
      reading: grouped(readKeys, sameReading, (k) => `「${k}」と読む`, (ps) => `書き方 ${new Set(ps.map((p) => p.base)).size} 通り`, (p, ps) => p.base !== majority(ps.map((x) => x.base))),
      name: grouped(nameKeys, sameName, (k) => `「${k}」`, (ps) => { const n = new Set(ps.map((p) => p.baseKana)).size; return n > 1 ? `読み ${n} 通り` : '読みは同じ'; }, (p, ps) => p.baseKana !== majority(ps.map((x) => x.baseKana))),
    };
    if (!tabs[tab].length && tab !== 'all') tab = tabs.all.length ? 'all' : tab;
    hi = 0;
    renderHits();
  }

  function renderHits(): void {
    const gs = tabs[tab];
    flat = gs.flatMap((g) => g.hits);
    const count = (t: Tab) => tabs[t].reduce((n, g) => n + g.hits.length, 0);
    const scopeLabel = prefSummary(scopePrefs(), '全国');
    let i = 0;
    const row = (x: Hit) => `<button class="ex-hit ${i === hi ? 'sel' : ''} ${x.diff ? 'diff' : ''} ${x.kind === 'x' ? 'xhit' : ''}" data-i="${i++}">${icon(x.icon ?? (x.kind === 'lm' ? 'pin' : 'map'))}<b>${config.furigana ? ruby(x.name, x.kana) : esc(x.name)}</b><small>${esc(x.sub)}</small></button>`;
    const body = gs.length
      ? gs.map((g) => `${g.title ? `<div class="ex-group"><b>${esc(g.title)}</b><span>${esc(g.note)}</span></div>` : ''}${g.hits.map(row).join('')}`).join('')
      : `<div class="ex-none">${tab === 'all' ? '見つかりません' : tab === 'reading' ? '同じ読みの場所はありません' : '同じ名前の場所はありません'}${scoped ? '（範囲内）' : ''}</div>`;
    results.innerHTML = `<div class="ex-res-head">
        <div class="ex-tabs">${(['all', 'reading', 'name'] as Tab[]).map((t) => `<button class="${t === tab ? 'on' : ''}" data-tab="${t}">${{ all: 'すべて', reading: '同じ読み', name: '同じ名前' }[t]}<i>${count(t)}</i></button>`).join('')}</div>
        <button class="ex-scope ${scoped ? 'on' : ''}" title="${scoped ? '範囲の中だけ検索中（クリックで全国）' : '全国を検索中（クリックで範囲だけ）'}">${icon('filter')}<span>${scoped ? esc(scopeLabel) : '全国'}</span></button>
        <button class="ex-scope-edit" title="範囲を変える">${icon('settings')}</button>
        <button class="ex-close" title="閉じる（esc）">${icon('x')}</button>
      </div>
      <div class="ex-res-body">${body}</div>
      ${flat.length ? `<div class="ex-res-foot"><button class="ex-showmap">${icon('scan')}地図で全部見る（${flat.length}）</button><span class="dim"><kbd>↑</kbd><kbd>↓</kbd> <kbd>enter</kbd> · <kbd>tab</kbd> 切替</span></div>` : ''}`;
    results.classList.add('open');
    results.querySelector('.ex-hit.sel')?.scrollIntoView({ block: 'nearest' });
    // light the results up on the map
    hlIds = flat.map((x) => x.id);
    if (!pickedLegend) map.setHighlights(hlIds.flatMap(mapIds));
  }
  function closeResults(): void {
    results.innerHTML = '';
    results.classList.remove('open');
    tabs = { all: [], reading: [], name: [] };
    flat = [];
    hlIds = [];
    if (!pickedLegend) map.setHighlights(addonHighlights() ?? []);
  }

  /** Open any place from a search result / card chip, switching the layer if needed. */
  function goPlace(id: string, fly = true): void {
    if (lmById.has(id)) return openLandmark(id, fly);
    if (id.length === 2) {
      if (layer === 'muni') {
        // keep the municipality layer, just frame the prefecture
        map.fitRegions(db.munis.filter((m) => m.pref === id).map((m) => (wards === 'city' && m.cityCode ? m.cityCode : m.code)), 700, 50);
        showCard(placeCard(id, closeCard, cardOpts(id)));
        return;
      }
      return openPlace(id, fly);
    }
    const m = db.muniByCode.get(id)!;
    const w = m.type === 'ward' ? 'ward' : m.type === 'designated' ? 'city' : wards;
    if (w !== wards) { wards = w; setConfig('wards', w); }
    if (layer !== 'muni') setLayer('muni');
    else if (!map.hasRegion(id)) { build(); if (learn) list!.setKind(layer, wards); }
    openPlace(id, fly);
  }
  function choose(x: Hit | undefined): void {
    if (!x) return;
    input.blur();
    if (tab === 'all') { input.value = ''; closeResults(); }
    else { hi = flat.indexOf(x); renderHits(); } // browsing a group: keep the list open
    if (x.pick) { playClick(); x.pick(); return; }
    goPlace(x.id);
  }
  function showAllOnMap(): void {
    const ids = flat.filter((x) => x.kind !== 'x').map((x) => x.id);
    if (!ids.length) return;
    if (layer !== 'muni' && ids.some((id) => id.length > 2 && !lmById.has(id))) setLayer('muni');
    if (ids.some((id) => lmById.has(id)) && !pins && layer !== 'lm') { pins = true; build(); }
    const onMap = ids.flatMap(mapIds);
    map.setHighlights(onMap);
    map.fitRegions(onMap, 700, 50);
  }
  input.addEventListener('input', () => search(input.value));
  input.addEventListener('focus', () => { if (input.value.trim() && !results.classList.contains('open')) search(input.value); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { hi = Math.min(flat.length - 1, hi + 1); renderHits(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { hi = Math.max(0, hi - 1); renderHits(); e.preventDefault(); }
    else if (e.key === 'Enter' && !e.isComposing) { choose(flat[hi]); e.preventDefault(); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      const order: Tab[] = ['all', 'reading', 'name'];
      tab = order[(order.indexOf(tab) + (e.shiftKey ? 2 : 1)) % 3];
      hi = 0;
      renderHits();
    } else if (e.key === 'Escape') { input.value = ''; closeResults(); input.blur(); e.preventDefault(); e.stopPropagation(); }
  });
  results.addEventListener('mousedown', (e) => {
    const t = e.target as Element;
    e.preventDefault(); // keep the input focused
    const b = t.closest('.ex-hit') as HTMLElement | null;
    if (b) { choose(flat[Number(b.dataset.i)]); return; }
    const tb = t.closest('[data-tab]') as HTMLElement | null;
    if (tb) { tab = tb.dataset.tab as Tab; hi = 0; playClick(); renderHits(); return; }
    if (t.closest('.ex-scope')) {
      scoped = !scoped;
      if (learn) setConfig('searchScoped', scoped);
      playClick();
      search(input.value);
      return;
    }
    if (t.closest('.ex-scope-edit')) {
      const muni = layer !== 'lm';
      openPrefPicker(muni ? '検索する範囲（市区町村）' : '検索する範囲（ランドマーク）', scopePrefs().length ? scopePrefs() : db.prefs.map((p) => p.code), () => '', (codes) => {
        setConfig(muni ? 'muniPrefs' : 'landmarkPrefs', !muni && codes.length === 47 ? [] : codes);
        scoped = true;
        if (learn) { setConfig('searchScoped', true); list?.setKind(layer, wards); }
        search(input.value);
      });
      return;
    }
    if (t.closest('.ex-showmap')) { playClick(); showAllOnMap(); return; }
    if (t.closest('.ex-close')) { input.value = ''; closeResults(); input.blur(); }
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
    else if (b.dataset.t === 'furi') toggleFuri();
    else if (b.dataset.t === 'colors') $('.ex-colors').classList.toggle('hidden');
    else if (b.dataset.t === 'layers') $('.ex-layers').classList.toggle('hidden');
  });
  el.querySelector('.ex-colors')!.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('[data-cv]') as HTMLElement | null;
    if (!b) return;
    playClick();
    $('.ex-colors').classList.add('hidden');
    setView(b.dataset.cv as ColorView);
  });
  document.addEventListener('pointerdown', closeColorMenu);
  function closeColorMenu(e: PointerEvent): void {
    if (!(e.target as HTMLElement).closest?.('.colors-group')) $('.ex-colors').classList.add('hidden');
    if (!(e.target as HTMLElement).closest?.('.layers-group')) $('.ex-layers').classList.add('hidden');
  }
  // ---------------------------------------------------------- extra layers (地図): sea, rail, mountains, volcanoes
  function applyLayers(): void {
    const L = config.mapLayers;
    map.setLayers(L);
    el.querySelectorAll<HTMLElement>('.ex-ly').forEach((b) => b.classList.toggle('on', L[b.dataset.ly as LayerName]));
    const on = LAYER_MENU.map(([k]) => k).filter((k) => L[k]);
    el.querySelector('[data-t="layers"]')!.classList.toggle('active', on.some((k) => k !== 'sea'));
    const xOn = LAYERS.slice(LAYER_MENU.length).map(([k]) => k).filter((k) => L[k]);
    el.querySelector('.ly-credit')!.innerHTML = [...new Set([...on.map((k) => CREDITS[k]), ...xOn.flatMap((k) => xs.map((x) => x.credit?.(k) ?? '').filter(Boolean))])].map(esc).join('<br>');
    overlays();
    void renderLayerLegend();
  }

  // the layer legend: what each colour / symbol is; picking an entry shows just those (and frames a line)
  let railD: RailData | null = null, peaksD: PeaksData | null = null;
  let layerFocus: string | null = null;
  let legendFolded = false;
  const lyLegend = $('.ly-legend');
  async function renderLayerLegend(): Promise<void> {
    const L = config.mapLayers;
    const xOn = LAYERS.slice(LAYER_MENU.length).map(([k]) => k).filter((k) => L[k]);
    const any = L.shinkansen || L.rail || L.peaks || L.volcanoes || L.sea || xOn.length > 0;
    if (L.shinkansen || L.rail) railD ??= await loadRail().catch(() => null);
    if (L.peaks || L.volcanoes) peaksD ??= await loadPeaks().catch(() => null);
    // a pick whose layer was switched off goes away
    const live = (f: string) => (f.startsWith('line:') ? L.shinkansen : f === 'jr' || f === 'other' ? L.rail : f === 'high' || f === 'peak' ? L.peaks : L.volcanoes);
    if (layerFocus && !live(layerFocus)) { layerFocus = null; map.setLayerFocus(null); }
    lyLegend.classList.toggle('hidden', !any);
    if (!any) return;
    const item = (key: string, label: string, color: string, n: number | string, shape = '') =>
      `<button class="lg-item ${layerFocus === key ? 'on' : ''}" data-lf="${esc(key)}" style="--c:${color}"><i class="${shape}"></i><span>${esc(label)}</span><b>${n}</b></button>`;
    const parts: string[] = [];
    if (L.sea) parts.push(`<div class="ly-sec">海の深さ</div><div class="ly-depth">${map.seaKey().map((s) => `<span style="--c:${s.color}" title="${esc(s.title)}"><i></i><small>${esc(s.label)}</small></span>`).join('')}</div>`);
    if (L.shinkansen && railD) {
      const nSt = (line: string) => railD!.stations.filter((s) => s.lines.includes(line)).length;
      parts.push(`<div class="ly-sec">新幹線 <small>駅数</small></div><div class="ly-grid">${railD.lines.map((l) => item('line:' + l, l.replace('新幹線', ''), map.lineColor(l), nSt(l), 'bar')).join('')}</div>`);
    }
    if (L.rail) parts.push(`<div class="ly-sec">在来線・私鉄</div><div class="ly-grid">${item('jr', 'JR', 'var(--text-color)', '', 'thin')}${item('other', '私鉄・その他', 'var(--sub-color)', '', 'thin')}</div>`);
    if (L.peaks && peaksD) parts.push(`<div class="ly-sec">山</div>${item('high', '都道府県の最高地点', 'var(--t-correct)', peaksD.high.length, 'tri')}${item('peak', '主な山', 'color-mix(in srgb, var(--text-color) 65%, var(--sub-color))', peaksD.peaks.length, 'tri')}`);
    if (L.volcanoes && peaksD) parts.push(`<div class="ly-sec">火山</div>${item('watch', '常時観測火山', 'var(--wrong)', peaksD.volcanoes.filter((v) => v.watch).length, 'cone')}${item('volc', 'その他の活火山', 'var(--wrong)', peaksD.volcanoes.filter((v) => !v.watch).length, 'cone hollow')}`);
    for (const k of xOn) for (const x of xs) parts.push(x.layerLegend?.(k) ?? '');
    lyLegend.classList.toggle('folded', legendFolded);
    lyLegend.innerHTML = `<button class="lg-title ly-fold" title="たたむ／ひらく">${icon('layers')}地図の表示${icon('chevron', 'ly-chev')}</button><div class="ly-body">${parts.join('')}
      <div class="lg-hint">${layerFocus ? 'もう一度クリックで全部表示' : '項目をクリックでそれだけ表示・地図の記号をクリックで詳細'}</div></div>`;
  }
  lyLegend.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.ly-fold')) { legendFolded = !legendFolded; lyLegend.classList.toggle('folded', legendFolded); return; }
    const b = t.closest('[data-lf]') as HTMLElement | null;
    if (!b) return;
    playClick();
    const key = b.dataset.lf!;
    layerFocus = layerFocus === key ? null : key;
    map.setLayerFocus(layerFocus);
    if (layerFocus?.startsWith('line:')) {
      const bb = map.layerItemBounds({ kind: 'line', key: 'l:' + key.slice(5), line: key.slice(5) });
      if (bb) map.fitBounds(bb, 700, 90);
    }
    void renderLayerLegend();
  });

  // cards for stations, lines, mountains, volcanoes: name, numbers, the Wikipedia intro and photos
  let lwiki: Record<string, LayerWiki> | null = null;
  const prefNm = (c: string) => db.prefByCode.get(c)?.name ?? c;
  async function openLayerItem(item: LayerItem, fly = false): Promise<void> {
    lwiki ??= await loadLayerWiki().catch(() => ({}));
    railD ??= item.kind === 'line' || item.kind === 'station' ? await loadRail().catch(() => null) : railD;
    const w = lwiki![item.key];
    let d: LayerCardData;
    if (item.kind === 'line') {
      const st = railD?.stations.filter((s) => s.lines.includes(item.line)) ?? [];
      d = {
        key: item.key, name: item.line, kind: '新幹線', credit: CREDITS.shinkansen,
        rows: [['運営', (railD?.opsOf.get(item.line) ?? []).join('・')], ['駅数', `${st.length}`]],
        wiki: w,
        chips: { title: '駅', items: st.map((s) => ({ label: s.name, key: s.key })) },
      };
    } else if (item.kind === 'station') {
      const s = item.station;
      d = {
        key: item.key, name: s.name + '駅', kind: s.lines.length > 1 ? '新幹線の駅（乗り換え）' : '新幹線の駅', credit: CREDITS.shinkansen,
        rows: [], wiki: w,
        chips: { title: '路線', items: s.lines.map((l) => ({ label: l, key: 'l:' + l, color: map.lineColor(l) })) },
      };
    } else {
      const q = item.peak;
      const rows: [string, string][] = [['標高', `${q.h.toLocaleString()} m`]];
      if (q.prefs?.length) rows.push(['都道府県', q.prefs.map(prefNm).join('・')]);
      if (q.kind === 'volcano') {
        rows.push(['観測', q.watch ? '常時観測火山（24時間体制）' : '活火山']);
        if (q.roma) rows.push(['ローマ字', q.roma]);
        if (q.nt) rows.push(['', '北方領土の火山']);
      }
      d = {
        key: item.key, name: q.name, kana: q.kana || undefined,
        kind: q.kind === 'high' ? '都道府県の最高地点' : q.kind === 'volcano' ? (q.watch ? '常時観測火山' : '活火山') : '山',
        credit: q.kind === 'volcano' ? CREDITS.volcanoes : CREDITS.peaks, rows, wiki: w,
      };
    }
    playOpen();
    select(null);
    map.setLayerSelected(item.key);
    showCard(layerCard(d, closeCard, (key) => {
      playClick();
      const next: LayerItem | null = key.startsWith('l:') ? { kind: 'line', key, line: key.slice(2) }
        : (() => { const s = railD?.stations.find((x) => x.key === key); return s ? { kind: 'station' as const, key, station: s } : null; })();
      if (next) void openLayerItem(next, true);
    }));
    if (fly) { const bb = map.layerItemBounds(item); if (bb) map.fitBounds(bb, 700, 80, item.kind === 'line' ? 40 : 12); }
  }
  el.querySelector('.ex-layers')!.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest('[data-ly]') as HTMLElement | null;
    if (!b) return;
    playClick();
    const k = b.dataset.ly as LayerName;
    setConfig('mapLayers', { ...config.mapLayers, [k]: !config.mapLayers[k] });
    applyLayers();
  });
  applyLayers();
  function toggleFuri(): void {
    setConfig('furigana', !config.furigana);
    el.querySelector('[data-t="furi"]')!.classList.toggle('active', config.furigana);
    map.refreshNames();
    if (results.classList.contains('open')) renderHits();
  }
  el.querySelector('.map-controls')!.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.zin')) map.zoomBy(1.7);
    else if (t.closest('.zout')) map.zoomBy(1 / 1.7);
    else if (t.closest('.zfit')) learn ? fitList(650) : map.fitAll(650);
  });

  build();
  if (learn) { const l = ensureList(); l.setKind(layer, wards); }
  setInsets();
  void map.ready.then(() => {
    learn ? fitList(0) : map.fitAll(0);
    // another screen asked for a place: a prefecture / municipality code or a landmark id
    const open = (arg as { open?: string } | undefined)?.open;
    if (open && (lmById.has(open) || db.prefByCode.has(open) || db.muniByCode.has(open))) goPlace(open);
    for (const x of xs) x.open?.(arg);
  });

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
      if (e.key === 'f') { toggleFuri(); return true; }
      if (e.key === 'c') { const order = VIEWS.map(([v]) => v); setView(order[(order.indexOf(view) + 1) % order.length]); return true; }
      if (e.key === 'l') { playClick(); setLearn(!learn); return true; }
      if (!learn) return;
      if (e.key === 'ArrowDown') { step(1); return true; }
      if (e.key === 'ArrowUp') { step(-1); return true; }
      if (e.key === 'Enter' && selected) { doneNext(); return true; }
      if (e.key === ' ' && selected) { playClick(); setLearned(selected, !isLearned(selected)); return true; }
      if (e.key === 'm' && cardOpen) { slot.querySelector<HTMLTextAreaElement>('.memo-text')?.focus(); return true; }
    },
    destroy() { offLearned(); themeWatch.disconnect(); list?.destroy(); stopVoice(); map.destroy(); document.removeEventListener('pointerdown', closeColorMenu); },
  };
}
