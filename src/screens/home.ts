import { h, go, type Screen, fmtTime } from '../ui';
import { keepFocus } from '../focus';
import { icon } from '../icons';
import { config, setConfig, getBests, type Category } from '../config';
import { db } from '../data';
import { playClick } from '../sound';
import { openPrefPicker } from '../prefpicker';
import { homeBackground } from '../homebg';
import type { GameSettings } from '../game';
import { listItems, kindOf, isLearned } from '../learn';
import { memoKeys } from '../memo';
import { audioKey } from '../voice';
import { addons, pictureMode } from '../addons';

/** Question counts: round steps that are clearly smaller than the pool, then 全部 (0). 41 places → 10 · 20 · 全部. */
const STEPS = [10, 20, 50, 100];
export function countOptions(pool: number): number[] { return [...STEPS.filter((n) => n <= pool * 0.75), 0]; }
/** A remembered count as it applies to this pool: the nearest offered option (0 = 全部). Your choice is kept,
 *  so 50 comes back when you go back from 沖縄 to 全国. */
export function fitCount(n: number, pool: number): number {
  if (!n) return 0;
  let best = 0, gap = Math.abs(pool - n);
  for (const o of countOptions(pool)) if (o && Math.abs(o - n) < gap) { best = o; gap = Math.abs(o - n); }
  return best;
}
/** How many places a game with these settings draws from. */
export function poolSize(s: Pick<GameSettings, 'category' | 'mode' | 'prefs' | 'wards' | 'northern'>): number {
  if (s.category === 'pref') return s.mode === 'flag' || pictureMode(s.mode) ? db.prefs.filter((p) => hasPic(p.code, s.mode)).length : 47;
  if (s.category === 'muni') return muniCount(s.prefs, s.wards, s.northern, s.mode);
  return landmarkCount(s.prefs);
}

/** Picture modes (旗, an add-on's) only ask places that have a picture. */
const hasPic = (code: string, mode: string) => (mode === 'flag' ? !!db.flags[code] : pictureMode(mode)?.has(code) ?? true);
/** The mode to play: picture modes don't do landmarks, and an add-on's waits for its pictures. */
const playMode = (c: string, mode: string) => (c === 'landmark' && (mode === 'flag' || pictureMode(mode))) || (pictureMode(mode) && !pictureMode(mode)!.ready()) ? 'click' : mode;
export function muniCount(prefs: string[], wards = config.wards, northern = config.northern, mode: string = config.mode): number {
  const set = new Set(prefs);
  const ok = (code: string) => hasPic(code, mode);
  let n = 0;
  for (const m of db.munis) {
    if (!set.has(m.pref)) continue;
    if (m.nt && !northern) continue;
    if (m.type === 'ward' && wards === 'city') continue;
    if (ok(m.code)) n++;
  }
  if (wards === 'city') n += db.designated.filter((d) => set.has(d.pref) && ok(d.code)).length;
  return n;
}
export function landmarkCount(prefs: string[]): number {
  const set = new Set(prefs);
  return db.landmarks.filter((l) => !set.size || set.has(l.pref)).length;
}

export function currentSettings(): GameSettings {
  const c = config.category;
  const s: GameSettings = {
    category: c, mode: playMode(c, config.mode),
    difficulty: config.mode === 'yomi' && config.difficulty === 'hard' ? 'easy' : config.difficulty,
    count: 0,
    prefs: c === 'muni' ? config.muniPrefs : c === 'landmark' ? config.landmarkPrefs : [],
    wards: config.wards, northern: config.northern,
  };
  if (s.difficulty !== 'hardcore') s.count = fitCount(config.count[c], poolSize(s));
  return s;
}

export function prefSummary(codes: string[], emptyLabel: string): string {
  if (!codes.length || codes.length === 47) return emptyLabel;
  if (codes.length <= 2) return codes.map((c) => db.prefByCode.get(c)!.name).join('・');
  return `${db.prefByCode.get(codes[0])!.name} ほか${codes.length - 1}`;
}

export function homeScreen(): Screen {
  const el = h(`<section class="home">
    <div class="hero">
      <div class="hero-title">地図で覚える、<span>日本</span>。</div>
      <div class="hero-sub">都道府県・市区町村・ランドマークを、記憶だけで。</div>
    </div>
    <div class="cats">
      <button class="cat" data-cat="pref"><span class="cat-kanji">県</span><span class="cat-name">県</span><span class="cat-count">47 都道府県</span><kbd>1</kbd></button>
      <button class="cat" data-cat="muni"><span class="cat-kanji">市</span><span class="cat-name">市区町村</span><span class="cat-count">1,741 自治体</span><kbd>2</kbd></button>
      <button class="cat" data-cat="landmark"><span class="cat-kanji">名</span><span class="cat-name">ランドマーク</span><span class="cat-count">${db.landmarks.length} か所</span><kbd>3</kbd></button>
      <button class="cat explore" data-go="explore"><span class="cat-kanji">探</span><span class="cat-name">自由探索</span><span class="cat-count">フリーモード</span><kbd>4</kbd></button>
    </div>
    <div class="config-bar"></div>
    <div class="mode-desc"></div>
    <div class="start-row">
      <button class="btn start">スタート ${icon('arrow')}</button>
      <div class="pb"></div>
    </div>
  </section>`);

  const bar = el.querySelector('.config-bar') as HTMLElement;
  const desc = el.querySelector('.mode-desc') as HTMLElement;
  const pb = el.querySelector('.pb') as HTMLElement;

  const group = (key: string, opts: [string, string][], active: string) =>
    `<div class="cb-group">${opts.map(([v, l]) => `<button class="cb-btn ${v === active ? 'active' : ''}" aria-pressed="${v === active}" data-k="${key}" data-v="${v}">${l}</button>`).join('')}</div>`;

  const render = () => {
    const c = config.category;
    el.querySelectorAll<HTMLElement>('.cat[data-cat]').forEach((b) => {
      b.classList.toggle('active', b.dataset.cat === c);
      b.setAttribute('aria-pressed', String(b.dataset.cat === c));
    });
    const mode = playMode(c, config.mode);
    const cur = currentSettings();
    const pool = poolSize(cur);
    const modes: [string, string][] = [['click', `${icon('mouse')}クリック`], ['reading', `${icon('keyboard')}読み方`], ['yomi', `${icon('type')}読みだけ`]];
    if (c !== 'landmark') modes.push(['flag', `${icon('flag')}旗`]);
    if (c !== 'landmark') for (const m of addons.flatMap((a) => a.pictureModes ?? [])) if (m.ready()) modes.push([m.id, m.label]);
    let html = group('mode', modes, mode);
    html += '<div class="cb-sep"></div>';
    const diffs: [string, string][] = [['easy', 'かんたん'], ['hard', 'むずかしい'], ['hardcore', `${icon('skull')}ハードコア`], ['learn', `${icon('book')}学習`]];
    // 読みだけ has no map to remember, so むずかしい makes no sense there
    html += group('difficulty', mode === 'yomi' ? diffs.filter(([v]) => v !== 'hard') : diffs, mode === 'yomi' && config.difficulty === 'hard' ? 'easy' : config.difficulty);
    html += '<div class="cb-sep"></div>';
    if (config.difficulty === 'learn') html += group('learnOrder', [['geo', '北から順'], ['random', 'ランダム']], config.learnOrder);
    else if (config.difficulty === 'hardcore') html += `<div class="cb-group"><span class="cb-note">全部・ノーミス</span></div>`;
    else html += group('count', countOptions(pool).map((n) => [String(n), n === 0 ? `全部 <small>${pool}</small>` : String(n)] as [string, string]), String(cur.count));
    if (c === 'muni') {
      html += '<div class="cb-sep"></div>';
      html += `<div class="cb-group"><button class="cb-btn active pick" data-pick="muni">${icon('filter')}${prefSummary(config.muniPrefs, '全国')}</button></div>`;
      html += '<div class="cb-sep"></div>';
      html += group('wards', [['city', '政令市＝市'], ['ward', '政令市＝区']], config.wards);
      html += '<div class="cb-sep"></div>';
      html += group('northern', [['0', '北方領土なし'], ['1', 'あり']], config.northern ? '1' : '0');
    }
    if (c === 'landmark') {
      html += '<div class="cb-sep"></div>';
      html += `<div class="cb-group"><button class="cb-btn active pick" data-pick="landmark">${icon('filter')}${prefSummary(config.landmarkPrefs, '全国')}</button></div>`;
    }
    keepFocus(bar, () => { bar.innerHTML = html; });
    const m = mode === 'click'
      ? '名前が出たら、地図上の場所をクリック。'
      : mode === 'flag'
        ? '旗だけを見て、その自治体を地図でクリック。答えると名前がわかる。'
        : pictureMode(mode)
        ? pictureMode(mode)!.hint(c)
        : mode === 'yomi'
        ? '地名が出たら、読み方をローマ字で入力するだけ（地図はクリックしない。場所は地図に表示される）。IMEの予測変換は使えません。'
        : '地図で場所を選んで、読み方をローマ字で入力（自動でひらがなに変換）。IMEの予測変換は使えません。';
    const s3 = config.strikes > 1 ? `ミスは ${config.strikes} 回まで。間違えた場所は黄色に光り、${config.strikes} 回目で答えが表示される。` : '1 回まちがえると、すぐに答えが表示される。';
    const d = config.difficulty === 'easy'
      ? 'かんたん：答えた場所は緑／赤のまま。塗った場所をクリックすると名前が見える。'
      : config.difficulty === 'hard'
        ? 'むずかしい：塗りつぶしは少しで消える。どこを答えたか、自分で覚えておこう。'
        : config.difficulty === 'hardcore'
        ? 'ハードコア：ミスは一回も許されない。一度でも間違えたら（スキップも）その場で終了。何問連続で正解できるか。'
        : `学習：テストではなく、自由に見て覚えるモード。${config.learnOrder === 'geo' ? '北から南へ、左から右の順に並んだ' : 'シャッフルした'}リストから、地図やリストで好きな場所を開いて、カードの記憶メモ（お絵かき・形や旗のスタンプ・メモ）で覚え方を残そう。覚えたらチェック、仕上げにリストからテスト。`;
    desc.innerHTML = config.difficulty === 'learn' ? `<span>${d}</span>` : config.difficulty === 'hardcore' ? `<span>${m}</span><span>${d}</span>` : `<span>${m}</span><span>${d}</span><span>${s3}</span>`;
    const s = cur;
    if (s.difficulty === 'learn') {
      const items = listItems(kindOf(c));
      const done = items.filter((it) => isLearned(it.id)).length;
      const memos = items.filter((it) => memoKeys.has(audioKey(it.id))).length;
      pb.innerHTML = `${icon('check')}覚えた <b>${done}</b> / ${items.length}${memos ? `<span class="dim"> · メモ ${memos}</span>` : ''}`;
      return;
    }
    const best = getBests()[[s.category, s.mode, s.difficulty, s.count || 'all', s.category === 'pref' ? '' : [...s.prefs].sort().join(',') || 'all', s.category === 'muni' ? s.wards + (s.northern ? '+nt' : '') : ''].join('|')];
    pb.innerHTML = best ? `${icon('crown')}自己ベスト <b>${Math.round(best.acc * 100)}%</b> · ${fmtTime(best.time)}` : `<span class="dim">自己ベストなし</span>`;
  };

  const start = () => {
    playClick();
    if (config.difficulty === 'learn') go('explore', { learn: true });
    else go('play', currentSettings());
  };

  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const cat = t.closest('.cat') as HTMLElement | null;
    if (cat?.dataset.go) { playClick(); go(cat.dataset.go); return; }
    if (cat?.dataset.cat) { setConfig('category', cat.dataset.cat as Category); playClick(); render(); return; }
    const b = t.closest('.cb-btn') as HTMLElement | null;
    if (b?.dataset.pick) {
      playClick();
      const isMuni = b.dataset.pick === 'muni';
      openPrefPicker(
        isMuni ? '出題する都道府県' : 'ランドマークの地域',
        isMuni ? config.muniPrefs : config.landmarkPrefs.length ? config.landmarkPrefs : db.prefs.map((p) => p.code),
        (codes) => (isMuni ? `${muniCount(codes).toLocaleString()} 自治体` : `${landmarkCount(codes)} か所`),
        (codes) => { setConfig(isMuni ? 'muniPrefs' : 'landmarkPrefs', !isMuni && codes.length === 47 ? [] : codes); render(); },
      );
      return;
    }
    if (b?.dataset.k) {
      const k = b.dataset.k, v = b.dataset.v!;
      if (k === 'mode') setConfig('mode', v);
      if (k === 'difficulty') setConfig('difficulty', v as 'easy' | 'hard' | 'hardcore' | 'learn');
      if (k === 'learnOrder') setConfig('learnOrder', v as 'geo' | 'random');
      if (k === 'count') setConfig('count', { ...config.count, [config.category]: Number(v) });
      if (k === 'wards') setConfig('wards', v as 'city' | 'ward');
      if (k === 'northern') setConfig('northern', v === '1');
      playClick();
      render();
      return;
    }
    if (t.closest('.start')) start();
  });

  render();
  addEventListener('addon-ready', () => { if (el.isConnected) render(); }); // an add-on's picture mode appears once its pictures are in
  const bg = homeBackground(el);
  return {
    el,
    name: 'home',
    destroy() { bg.destroy(); },
    onKey(e) {
      if (e.key === 'Enter') { start(); return true; }
      const n = ['1', '2', '3'].indexOf(e.key);
      if (n >= 0) { setConfig('category', (['pref', 'muni', 'landmark'] as Category[])[n]); playClick(); render(); return true; }
      if (e.key === '4') { go('explore'); return true; }
    },
  };
}
