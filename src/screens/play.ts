import { h, go, type Screen, fmtTime, shake, esc, toast } from '../ui';
import { pictureMode } from '../addons';
import { icon } from '../icons';
import type { ZoomTransform } from 'd3-zoom';
import { MapView, allPrefDefs, prefDef, muniDefs, type RegionDef, type Scene } from '../map';
import { Game, prefItems, muniItems, landmarkItems, type GameSettings, type Item, type Answer } from '../game';
import { KanaBuffer, keyChar } from '../kana';
import { config, setConfig } from '../config';
import { playClick, playCorrect, playWrong, playFinish, playStrike, preloadSounds } from '../sound';
import { db, nameOf, readingOf } from '../data';
import { landmarkCard, placeCard } from '../card';
import { stepCarousel } from '../carousel';
import { speak, audioKey, stopVoice } from '../voice';

const STRIKE_LINES = ['そこじゃないって！', 'ちゃうちゃう！', 'ハズレ〜', 'ブッブー！', 'ちがうよ〜', 'おしい…？'];
const FOCUS_LABEL = { off: '答えにズーム：オフ', miss: '答えにズーム：まちがえた時だけ', all: '答えにズーム：毎回' } as const;

export const ruby = (name: string, kana: string) => `<ruby>${esc(name)}<rt>${esc(kana)}</rt></ruby>`;

/** Map scene, question pool and fitted view of a quiz (the result screen's recap map uses the same). */
export function quizScene(settings: GameSettings): { scene: Scene; pool: Item[]; fit: (map: MapView, ms?: number) => void; whole: boolean } {
  const cat = settings.category;
  if (cat === 'pref') {
    return {
      // 沖縄 as an inset and clickable sea around the island prefectures (both in 設定)
      scene: { regions: allPrefDefs(), inset: config.okinawaInset ? '47' : undefined, zones: config.waterZones ? ['42', '46', '47'] : undefined },
      pool: prefItems(),
      whole: true,
      fit: (map, ms = 0) => map.fitAll(ms),
    };
  }
  if (cat === 'muni') {
    const sel = new Set(settings.prefs);
    const regions: RegionDef[] = [];
    const context: RegionDef[] = [];
    for (const p of db.prefs) {
      if (sel.has(p.code)) {
        const d = muniDefs(p.code, settings.wards, settings.northern);
        regions.push(...d.regions);
        context.push(...d.context);
      } else context.push(prefDef(p.code));
    }
    return {
      scene: { context, regions, outlines: settings.prefs.map(prefDef) },
      pool: muniItems(regions),
      whole: sel.size >= 40,
      fit: (map, ms = 0) => (sel.size >= 40 ? map.fitAll(ms) : map.fitCore(regions.map((r) => r.id), ms)),
    };
  }
  const pool = landmarkItems(settings.prefs);
  const ids = new Set(pool.map((i) => i.id));
  return {
    scene: { context: allPrefDefs(), brightContext: true, pins: db.landmarks.filter((l) => ids.has(l.id)).map((l) => ({ id: l.id, x: l.x, y: l.y })) },
    pool,
    whole: !settings.prefs.length,
    fit: (map, ms = 0) => (settings.prefs.length ? map.fitCore(pool.map((i) => i.id), ms) : map.fitAll(ms)),
  };
}

export function playScreen(arg: unknown): Screen {
  const settings = arg as GameSettings;
  const cat = settings.category;
  const mode = cat === 'landmark' && (settings.mode === 'flag' || pictureMode(settings.mode)) ? 'click' : settings.mode;
  const yomi = mode === 'yomi'; // 読みだけ: the place is given, only the reading is asked
  const reading = mode === 'reading' || yomi;
  const pm = pictureMode(mode);
  const flagMode = mode === 'flag' || !!pm; // a picture instead of the name: a flag or an add-on's picture
  const hard = settings.difficulty === 'hard';
  const hardcore = settings.difficulty === 'hardcore'; // one miss ends the run, no strikes
  const maxStrikes = hardcore ? 1 : Math.max(1, config.strikes);
  const furiOk = mode === 'click'; // furigana would give the answer away in the reading modes (and flags have no name)

  const el = h(`<section class="play ${reading ? 'reading' : 'click'} ${flagMode ? 'flag-mode' : ''} ${pm ? `pic-${pm.id}` : ''} cat-${cat}">
    <div class="map-wrap"></div>
    <div class="hud">
      <div class="hud-stats">
        <span class="st-progress"><b>0</b><i>/0</i></span>
        <span class="st-time">0:00</span>
        <span class="st-acc">100%</span>
        <span class="st-combo"><b>0</b> コンボ</span>
        ${maxStrikes > 1 ? `<span class="st-strikes" title="ミス">${'<i></i>'.repeat(maxStrikes)}</span>` : ''}
      </div>
      <div class="prompt">
        <div class="q-label">${pm ? pm.question : flagMode ? 'この旗はどこ？' : yomi ? 'なんと読む？' : reading ? '地図で選んで、読み方を入力' : 'ここはどこ？'}</div>
        ${flagMode ? `<div class="q-flag"><img alt="${pm ? pm.short : '旗'}" referrerpolicy="no-referrer"></div>` : ''}
        <div class="q-name" aria-live="polite"></div>
        <div class="q-hint"></div>
        <div class="q-facts"></div>
        ${reading ? '<div class="kana-input"><span class="ki-text"></span><span class="ki-caret"></span><span class="ki-ph">yomikata…</span></div><div class="q-sel"></div>' : ''}
      </div>
      <div class="feedback" role="status"></div>
    </div>
    <div class="map-controls">
      <button class="icon-btn zin" title="ズームイン">${icon('plus')}</button>
      <button class="icon-btn zout" title="ズームアウト">${icon('minus')}</button>
      <button class="icon-btn zfit" title="全体表示">${icon('scan')}</button>
      <button class="icon-btn lock-btn" title="地図を固定（l）：ドラッグ・ホイールで動かない"></button>
      ${yomi ? '' : `<button class="icon-btn focus-btn" title="">${icon('locate')}<i class="focus-dot"></i></button>`}
      ${furiOk ? '<button class="icon-btn furi-btn" title="ふりがな（f）"><span class="furi-ico">ふ</span></button>' : ''}
      <button class="icon-btn skip" title="スキップ（shift+enter）">${icon('skip')}</button>
    </div>
    <div class="play-hints">
      ${reading ? '<span><kbd>enter</kbd> 回答</span>' : ''}
      <span><kbd>shift</kbd>+<kbd>enter</kbd> スキップ</span>
      ${reading ? '' : `<span><kbd>l</kbd> 固定</span>${furiOk ? '<span><kbd>f</kbd> ふりがな</span>' : ''}`}
      <span><kbd>tab</kbd> リスタート</span>
      <span><kbd>esc</kbd> コマンド</span>
    </div>
    <div class="card-slot"></div>
    ${reading ? '' : '<div class="cursor-q"></div>'}
  </section>`);
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;
  const qName = $('.q-name'), qHint = $('.q-hint'), qFacts = $('.q-facts'), fb = $('.feedback'), slot = $('.card-slot');

  // ---------------------------------------------------------- scene + pool
  const map = new MapView($('.map-wrap'));
  const qs = quizScene(settings);
  const pool: Item[] = qs.pool;
  let fitted = false;
  const fit = (ms = 0) => { fitted = true; homeView = null; qs.fit(map, ms); };
  map.setScene(qs.scene);
  map.setLocked(config.mapLock);
  void map.ready.then(() => {
    const top = $('.prompt').getBoundingClientRect().bottom - map.root.getBoundingClientRect().top;
    map.insets = qs.whole ? { top: 10, right: 0, bottom: 20, left: 0 } : { top: Math.max(0, top - 10), right: 0, bottom: 20, left: 0 };
    fit();
    if (yomi && config.quizCamera === 'follow' && game.current) map.centerOn(game.current.id, 0);
  });
  preloadSounds();

  const game = new Game(pool, { ...settings, mode });
  const kb = new KanaBuffer();
  let selected: string | null = null;
  let placeLocked = false; // reading mode: place already confirmed, only the reading is left
  let state: 'playing' | 'card' | 'done' = 'playing';
  let fbTimer = 0;

  const lmById = new Map(db.landmarks.map((l) => [l.id, l]));
  const nameFor = (id: string) => lmById.get(id)?.name ?? nameOf(id);
  const kanaFor = (id: string) => lmById.get(id)?.kana ?? readingOf(id);
  const labelHtml = (id: string, withKana = config.showReadingOnAnswer) =>
    `${esc(nameFor(id))}${withKana ? `<small>${esc(kanaFor(id))}</small>` : ''}`;
  const furi = () => furiOk && config.furigana;
  const nameHtml = (it: Item) => (furi() ? ruby(it.name, it.kana) : esc(it.name));

  // preload upcoming flags so they appear instantly
  if (flagMode) for (const it of game.queue.slice(0, 6)) if (it.flag) new Image().src = it.flag;

  // ---------------------------------------------------------- render helpers
  function renderKana(): void {
    if (!reading) return;
    $('.ki-text').textContent = kb.value;
    $('.kana-input').classList.toggle('empty', !kb.value);
  }
  function renderSel(): void {
    if (!reading) return;
    if (yomi) { $('.q-sel').innerHTML = `<span class="dim">${icon('keyboard')}ローマ字で入力 → enter</span>`; return; }
    $('.q-sel').innerHTML = placeLocked
      ? `${icon('check')}場所は正解！あとは読み方`
      : selected ? `${icon('pin')}場所を選択中` : `<span class="dim">${icon('mouse')}地図をクリックして場所を選択</span>`;
  }
  function renderStrikes(): void {
    el.querySelectorAll('.st-strikes i').forEach((d, i) => d.classList.toggle('on', i < game.strikes));
  }
  function updateStats(): void {
    $('.st-progress').innerHTML = `<b>${game.index}</b><i>/${game.total}</i>`;
    $('.st-acc').textContent = `${Math.round(game.accuracy * 100)}%`;
    $('.st-combo').innerHTML = `<b>${game.combo}</b> コンボ`;
    $('.st-combo').classList.toggle('hot', game.combo >= 5);
    renderStrikes();
  }
  const timer = window.setInterval(() => ($('.st-time').textContent = fmtTime(game.elapsed)), 250);

  function setSelected(id: string | null): void {
    selected = id;
    map.setSelected(id);
    renderSel();
  }

  function showQuestion(): void {
    const it = game.current!;
    if (flagMode) {
      ($('.q-flag img') as HTMLImageElement).src = it.flag ?? '';
      qName.textContent = '';
      qHint.textContent = '';
      qFacts.textContent = '';
      const next = game.queue[game.index + 3];
      if (next?.flag) new Image().src = next.flag;
    } else {
      qName.innerHTML = nameHtml(it);
      qName.classList.toggle('long', it.name.length > 7);
      qName.classList.toggle('furi', furi());
      qHint.textContent = it.hint ? `（${it.hint}）` : '';
      qFacts.textContent = it.facts ?? '';
    }
    // the question follows the cursor (click / flag modes), so you don't have to look up
    const cq = el.querySelector('.cursor-q') as HTMLElement | null;
    if (cq) cq.innerHTML = flagMode ? (it.flag ? `<img src="${it.flag}" alt="" referrerpolicy="no-referrer">` : '') : nameHtml(it);
    const pop = flagMode ? $('.q-flag') : qName;
    pop.classList.remove('pop');
    void pop.offsetWidth;
    pop.classList.add('pop');
    kb.clear();
    renderKana();
    placeLocked = yomi;
    setSelected(null);
    if (yomi) {
      // show where it is: the map is for looking, not for answering. Either every place glides to the centre,
      // or the map stays put and a place too small to see is shown magnified in a lens (設定 → 地図)
      map.setSelected(it.id);
      if (config.quizCamera === 'fit' && cat !== 'landmark') map.setLoupe(it.id);
      else if (fitted) map.centerOn(it.id);
    }
    game.begin();
    updateStats();
  }

  function feedback(a: Answer): void {
    const it = a.item;
    const showKana = reading || config.showReadingOnAnswer;
    let html = `<span class="fb-mark">${a.ok ? icon('check') : icon('x')}<span class="sr-only">${a.ok ? '正解' : '不正解'}</span></span>`;
    if (flagMode && it.flag) html += `<img class="fb-flag" src="${it.flag}" alt="" referrerpolicy="no-referrer">`;
    html += `<b>${esc(it.name)}</b>${showKana ? `<span class="fb-kana">${esc(it.kana)}</span>` : ''}`;
    html += `<button class="fb-btn fb-say" data-say="${esc(audioKey(it.id))}" data-kana="${esc(it.kana)}" title="発音を聞く">${icon('volume')}</button>`;
    if (reading && !yomi && !a.skipped) {
      html += `<span class="fb-part ${a.placeOk ? 'ok' : 'ng'}">場所${a.placeOk ? '○' : '×'}</span>`;
      html += `<span class="fb-part ${a.readingOk ? 'ok' : 'ng'}">読み${a.readingOk ? '○' : '×'}</span>`;
    }
    if (a.ok && a.strikes) html += `<span class="fb-you">ミス ${a.strikes} 回</span>`;
    if (reading && a.readingOk === false && a.typed) html += `<span class="fb-you">入力：${esc(a.typed)}</span>`;
    if (a.skipped) html += '<span class="fb-you">スキップ</span>';
    if (!a.ok && cat !== 'landmark' && !map.inView(it.id)) html += `<button class="fb-btn fb-show" data-id="${it.id}">${icon('scan')}地図で見る</button>`;
    if (cat !== 'landmark') html += `<button class="fb-btn fb-info" data-id="${it.id}">${icon('info')}詳しく</button>`;
    fb.innerHTML = `<div class="fb ${a.ok ? 'ok' : 'ng'}">${html}</div>`;
    fb.classList.add('show');
    clearTimeout(fbTimer);
    fbTimer = window.setTimeout(() => fb.classList.remove('show'), a.ok ? 2600 : 4200);
  }

  const strikeLine = () => STRIKE_LINES[Math.floor(Math.random() * STRIKE_LINES.length)];

  /** A wrong try. Returns true when the strikes are used up (caller then reveals the answer). */
  function strike(clicked: string | null, why: 'place' | 'reading'): boolean {
    const n = game.strike(why === 'place' ? clicked : null);
    renderStrikes();
    if (n >= maxStrikes) return true;
    playStrike(n);
    shake($('.prompt'));
    const line = strikeLine();
    if (why === 'place' && clicked) {
      map.flash(clicked, 'strike', 1000);
      const sub = !hard && !flagMode ? `<small>${esc(nameFor(clicked))}</small>` : '';
      map.showLabel(clicked, `${line}${sub}`, 'strike', 1100);
    }
    const left = maxStrikes - n;
    fb.innerHTML = `<div class="fb strike"><span class="fb-mark">${icon('x')}</span><b>${why === 'reading' ? '読み方がちがう！' : line}</b><span class="fb-you">あと ${left} 回</span></div>`;
    fb.classList.add('show');
    clearTimeout(fbTimer);
    fbTimer = window.setTimeout(() => fb.classList.remove('show'), 1400);
    const c = el.querySelector('.st-strikes');
    c?.classList.remove('bump');
    void (c as HTMLElement | null)?.offsetWidth;
    c?.classList.add('bump');
    return false;
  }

  // ---------------------------------------------------------- game flow
  function pick(id: string): void {
    if (state !== 'playing') return;
    playClick();
    if (!hard && game.answered.has(id)) {
      map.showLabel(id, labelHtml(id), 'info');
      return;
    }
    if (!reading) {
      if (id === game.current!.id || strike(id, 'place')) submit(id, '');
      return;
    }
    if (placeLocked) return; // place already confirmed – only the reading is left
    setSelected(selected === id ? null : id);
  }

  function submit(clicked: string | null, typed: string, skipped = false): void {
    const item = game.current!;
    const a = game.answer(clicked, typed, skipped);
    setSelected(null);
    map.mark(item.id, a.ok ? 'correct' : 'wrong', hard ? config.fadeDelay : 0);
    if (a.ok) playCorrect(Math.max(0, game.combo - 1));
    else {
      playWrong();
      shake($('.prompt'));
      if (clicked && clicked !== item.id) {
        map.flash(clicked, 'wrong', 900);
        map.showLabel(clicked, esc(nameFor(clicked)), 'wrong', 1700);
      }
      if (cat !== 'landmark') map.showLabel(item.id, labelHtml(item.id, true), 'answer', 2600);
    }
    if (a.ok) {
      const c = $('.st-combo');
      c.classList.remove('bump');
      void c.offsetWidth;
      c.classList.add('bump');
    }
    feedback(a);
    updateStats();
    if (config.autoSpeak) speak(audioKey(item.id), item.kana);
    focusAnswer(item.id, a.ok, cat === 'landmark' ? null : a.ok ? 1100 : 2000);
    if (hardcore && !a.ok) { finish(); return; }
    if (cat === 'landmark') openCard(a);
    else if (game.done) finish();
    else showQuestion();
  }

  function submitReading(): void {
    const item = game.current!;
    const target = placeLocked ? item.id : selected;
    if (!target) {
      shake($('.q-sel'));
      playStrike(0);
      return;
    }
    const typed = kb.final;
    if (!typed) {
      shake($('.kana-input'));
      return;
    }
    const placeOk = target === item.id;
    const readingOk = game.checkReading(item, typed);
    if (placeOk && readingOk) return submit(target, typed);
    if (strike(placeOk ? null : target, placeOk ? 'reading' : 'place')) return submit(target, typed);
    if (placeOk) {
      // keep the confirmed place highlighted; only the reading needs another try
      placeLocked = true;
      map.setState(item.id, 'revealed');
      shake($('.kana-input'));
    } else if (!readingOk) shake($('.kana-input'));
    setSelected(null);
  }

  function skip(): void {
    if (state !== 'playing' || game.done) return;
    submit(null, '', true);
  }

  function showCard(card: HTMLElement): void {
    const old = slot.firstElementChild;
    slot.replaceChildren(card);
    if (old?.classList.contains('show')) card.classList.add('show', 'instant'); // swapping cards: no slide-in
    else requestAnimationFrame(() => card.classList.add('show'));
    map.insets = { ...map.insets, right: el.clientWidth > 900 ? 430 : 0 };
  }

  function hideCard(): void {
    const card = slot.firstElementChild;
    card?.classList.remove('show', 'instant');
    window.setTimeout(() => card?.remove(), 220);
    map.insets = { ...map.insets, right: 0 };
  }

  function openCard(a: Answer): void {
    state = 'card';
    const lm = lmById.get(a.item.id)!;
    showCard(landmarkCard(lm, {
      result: { ok: a.ok, placeOk: a.placeOk, readingOk: a.readingOk, typed: a.typed, strikes: a.strikes },
      onNext: closeCard,
      nextLabel: game.done ? '結果を見る' : '次へ',
      memo: 'folded',
    }));
    if (!a.ok) {
      map.showLabel(lm.id, labelHtml(lm.id, true), 'answer', 2600);
      if (!focusing && !map.inView(lm.id)) map.fitRegions([lm.id], 700, 120, 10);
    }
  }

  /** Non-blocking info panel for a prefecture / municipality / landmark (the game keeps going). */
  function openInfo(id: string): void {
    const lm = lmById.get(id);
    if (lm) showCard(landmarkCard(lm, { onClose: hideCard, memo: 'folded' }));
    else showCard(placeCard(id, hideCard, { memo: 'folded' }));
  }

  // ---------------------------------------------------------- answer focus: glide to the answered place, then back
  let homeView: ZoomTransform | null = null; // where to come back to
  let focusing = false;
  let backTimer = 0;
  /** `hold` = ms before gliding back (null: stay until the card closes). */
  function focusAnswer(id: string, ok: boolean, hold: number | null): void {
    const f = config.answerFocus;
    if (f === 'off' || yomi || (f === 'miss' && ok) || !fitted) return;
    if (!homeView) homeView = map.saveView();
    focusing = true;
    map.focusOn(id, { fill: cat === 'muni' ? 0.22 : 0.3, maxStep: 3 });
    clearTimeout(backTimer);
    if (hold !== null) backTimer = window.setTimeout(focusBack, hold);
  }
  function focusBack(): void {
    clearTimeout(backTimer);
    if (homeView) map.restoreView(homeView);
    homeView = null;
    focusing = false;
  }
  // you moved the map yourself: it stays where you put it
  map.onUserMove = () => { clearTimeout(backTimer); homeView = null; focusing = false; };

  function renderControls(): void {
    const lock = $('.lock-btn');
    lock.innerHTML = icon(config.mapLock ? 'lock' : 'unlock');
    lock.classList.toggle('on', config.mapLock);
    const fbtn = el.querySelector('.focus-btn') as HTMLElement | null;
    if (fbtn) {
      fbtn.title = `${FOCUS_LABEL[config.answerFocus]}（クリックで切り替え）`;
      fbtn.dataset.mode = config.answerFocus;
      fbtn.classList.toggle('on', config.answerFocus !== 'off');
    }
    el.querySelector('.furi-btn')?.classList.toggle('on', config.furigana);
  }
  function toggleLock(): void {
    setConfig('mapLock', !config.mapLock);
    map.setLocked(config.mapLock);
    renderControls();
    toast(config.mapLock ? `${icon('lock')}地図を固定しました（クリックしても動きません）` : `${icon('unlock')}地図の固定を解除`, 1400);
  }
  function cycleFocus(): void {
    const next = { off: 'miss', miss: 'all', all: 'off' } as const;
    setConfig('answerFocus', next[config.answerFocus]);
    renderControls();
    toast(FOCUS_LABEL[config.answerFocus], 1400);
  }
  function toggleFuri(): void {
    if (!furiOk) return;
    setConfig('furigana', !config.furigana);
    renderControls();
    const it = game.current;
    if (it && state === 'playing') {
      qName.innerHTML = nameHtml(it);
      qName.classList.toggle('furi', furi());
      const cq = el.querySelector('.cursor-q');
      if (cq) cq.innerHTML = nameHtml(it);
    }
  }
  renderControls();

  function closeCard(): void {
    if (state !== 'card') return;
    hideCard();
    if (focusing) focusBack();
    state = 'playing';
    playClick();
    if (game.done) finish();
    else showQuestion();
  }

  function finish(): void {
    state = 'done';
    clearInterval(timer);
    playFinish(game.accuracy >= 0.8);
    window.setTimeout(() => go('result', { game, settings: { ...settings, mode } }), 900);
  }

  // ---------------------------------------------------------- events
  // the question follows the mouse; where it sits is a setting (default: just right of the pointer, centred).
  // pointermove, not mousemove: while the map is dragged d3-zoom swallows mousemove, and the name would stay
  // behind where the drag began. (Touch has no pointer to follow.)
  const cursorQ = el.querySelector('.cursor-q') as HTMLElement | null;
  if (cursorQ) {
    el.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const r = el.getBoundingClientRect();
      cursorQ.style.transform = cursorTransform(e.clientX - r.left, e.clientY - r.top);
      cursorQ.classList.toggle('show', state === 'playing' && config.cursorLabel !== 'off' && !!(e.target as HTMLElement).closest('.map-wrap'));
    });
    el.addEventListener('mouseleave', () => cursorQ.classList.remove('show'));
  }
  map.onRegionClick = (id) => pick(id);
  map.onPinClick = (id) => pick(id);
  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('.zin')) map.zoomBy(1.7);
    else if (t.closest('.zout')) map.zoomBy(1 / 1.7);
    else if (t.closest('.zfit')) fit(500);
    else if (t.closest('.lock-btn')) toggleLock();
    else if (t.closest('.focus-btn')) cycleFocus();
    else if (t.closest('.furi-btn')) toggleFuri();
    else if (t.closest('.skip')) skip();
    const show = t.closest('.fb-show') as HTMLElement | null;
    if (show) map.fitRegions([show.dataset.id!], 700, 120, 40);
    const info = t.closest('.fb-info') as HTMLElement | null;
    if (info) openInfo(info.dataset.id!);
  });

  if (!game.total) {
    qName.textContent = pm ? pm.missing : flagMode ? '旗のデータがありません' : '問題がありません';
    state = 'done';
  } else showQuestion();
  renderSel();

  return {
    el,
    name: 'play',
    restart: () => go('play', settings),
    onKey(e) {
      if (e.key === 'Tab') { e.preventDefault(); go('play', settings); return true; }
      if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && slot.firstElementChild && stepCarousel(slot, e.key === 'ArrowLeft' ? -1 : 1)) return true;
      if (state === 'card') {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); closeCard(); return true; }
        return;
      }
      if (state !== 'playing') return;
      if (e.key === 'Enter' && e.shiftKey) { skip(); return true; }
      if (reading) {
        if (e.key === 'Enter') { submitReading(); return true; }
        if (e.key === 'Backspace') { kb.backspace(e.ctrlKey || e.altKey); playClick(); renderKana(); return true; }
        const ch = keyChar(e);
        if (ch) { kb.push(ch); playClick(); renderKana(); return true; }
      } else {
        if (e.key === '+' || e.key === '=') { map.zoomBy(1.7); return true; }
        if (e.key === '-') { map.zoomBy(1 / 1.7); return true; }
        if (e.key === '0') { fit(500); return true; }
        if (e.key === 'l' && !e.ctrlKey && !e.metaKey) { toggleLock(); return true; }
        if (e.key === 'f' && !e.ctrlKey && !e.metaKey && furiOk) { toggleFuri(); return true; }
      }
    },
    destroy() {
      clearInterval(timer);
      clearTimeout(fbTimer);
      clearTimeout(backTimer);
      stopVoice();
      map.destroy();
    },
  };
}

/** Where the question floats next to the pointer (設定 → カーソル). */
export function cursorTransform(x: number, y: number): string {
  const custom = config.cursorStyle !== 'default';
  const gap = custom ? Math.round(config.cursorSize / 2) + 8 : 18;
  const down = custom ? gap : 26; // the OS arrow hangs below its tip
  switch (config.cursorLabel) {
    case 'below-right': return `translate(${x + 16}px, ${y + 20}px)`;
    case 'below': return `translate(${x}px, ${y + down}px) translateX(-50%)`;
    case 'above': return `translate(${x}px, ${y - gap + 2}px) translate(-50%, -100%)`;
    case 'left': return `translate(${x - gap}px, ${y}px) translate(-100%, -50%)`;
    default: return `translate(${x + gap}px, ${y}px) translateY(-50%)`;
  }
}
