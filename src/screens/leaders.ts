// ランキング: overall (points summed over every board) and per board (category × mode × difficulty × count × scope).
// The board (including its 範囲) is picked right here; the top three get a podium, and your own rank shows even
// when you're outside the list.
import { h, esc, fmtTime, type Screen } from '../ui';
import { icon } from '../icons';
import { config, getBests } from '../config';
import { db } from '../data';
import { onlineEnabled, topBoard, topOverall, currentUser, onAuth, myBoardRank, myOverallRank, type Entry } from '../online';
import { openAccount } from '../account';
import { currentSettings, prefSummary, poolSize, countOptions, fitCount } from './home';
import { openPrefPicker } from '../prefpicker';
import { playClick } from '../sound';
import type { GameSettings } from '../game';

const CAT = { pref: '県', muni: '市区町村', landmark: 'ランドマーク' } as const;
const MODE = { click: 'クリック', reading: '読み方', yomi: '読みだけ', flag: '旗' } as const;
const DIFF = { easy: 'かんたん', hard: 'むずかしい', hardcore: 'ハードコア' } as const;
const MEDAL = ['gold', 'silver', 'bronze'];

/** Same key as personal bests (game.key()). */
export function boardKey(s: GameSettings): string {
  const scope = s.category === 'pref' ? '' : [...s.prefs].sort().join(',') || 'all';
  return [s.category, s.mode, s.difficulty, s.count || 'all', scope, s.category === 'muni' ? s.wards + (s.northern ? '+nt' : '') : ''].join('|');
}

type Row = { uid: string; name: string; main: string; sub: string; bar: number };

export function leadersScreen(): Screen {
  const base = currentSettings();
  const sel = {
    category: base.category, mode: base.mode, difficulty: base.difficulty === 'learn' ? 'easy' : base.difficulty, count: base.count,
    muniPrefs: [...config.muniPrefs], landmarkPrefs: [...config.landmarkPrefs], wards: config.wards, northern: config.northern,
  };
  const el = h(`<section class="leaders">
    <div class="lb-head">
      <div><h2>${icon('trophy')}ランキング</h2><p class="dim">ログインして遊ぶと、自己ベストが記録されます。</p></div>
      <div class="lb-tabs seg"><button data-tab="overall">${icon('crown')}総合</button><button data-tab="board">${icon('list')}カテゴリー別</button></div>
    </div>
    <div class="lb-pick"></div>
    <div class="lb-mine"></div>
    <div class="lb-podium"></div>
    <div class="lb-list"></div>
  </section>`);
  const $ = (s: string) => el.querySelector(s) as HTMLElement;
  const pick = $('.lb-pick'), list = $('.lb-list'), podium = $('.lb-podium'), mine = $('.lb-mine');
  let tab: 'overall' | 'board' = 'board';
  let ticket = 0;
  const me = () => currentUser()?.uid;

  const group = (label: string, k: string, opts: [string, string][], v: string) =>
    `<div class="lb-field"><span class="lb-label">${label}</span><div class="cb-group">${opts.map(([o, l]) => `<button class="cb-btn ${o === v ? 'active' : ''}" data-k="${k}" data-v="${o}">${l}</button>`).join('')}</div></div>`;

  const settings = (): GameSettings => {
    const s: GameSettings = {
      ...base,
      category: sel.category,
      mode: sel.mode,
      difficulty: sel.difficulty as GameSettings['difficulty'],
      count: 0,
      prefs: sel.category === 'muni' ? sel.muniPrefs : sel.category === 'landmark' ? sel.landmarkPrefs : [],
      wards: sel.wards,
      northern: sel.northern,
    };
    if (s.difficulty !== 'hardcore') s.count = fitCount(sel.count, poolSize(s));
    return s;
  };

  function renderPick(): void {
    el.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.tab === tab));
    if (tab === 'overall') {
      pick.innerHTML = `<div class="lb-note">${icon('info')}<span>すべてのランキングでの自己ベストのポイントの合計。ポイント＝正解数 × 難易度（かんたん 1・むずかしい 1.5・ハードコア 2）× 正解率 × スピード（速いほど最大 +50%）。</span></div>`;
      return;
    }
    const modes = Object.entries(MODE).filter(([m]) => !(sel.category === 'landmark' && m === 'flag')) as [string, string][];
    const diffs = Object.entries(DIFF).filter(([d]) => !(sel.mode === 'yomi' && d === 'hard')) as [string, string][];
    const scope = sel.category === 'muni' ? sel.muniPrefs : sel.landmarkPrefs;
    let html = group('カテゴリー', 'category', Object.entries(CAT) as [string, string][], sel.category)
      + group('モード', 'mode', modes, sel.mode)
      + group('難易度', 'difficulty', diffs, sel.difficulty);
    if (sel.difficulty !== 'hardcore') {
      const cur = settings(), pool = poolSize(cur);
      html += group('問題数', 'count', countOptions(pool).map((n) => [String(n), n ? String(n) : `全部 <small>${pool}</small>`]), String(cur.count));
    }
    if (sel.category !== 'pref') {
      const home = sel.category === 'muni' ? config.muniPrefs : config.landmarkPrefs;
      const same = [...scope].sort().join() === [...home].sort().join();
      html += `<div class="lb-field"><span class="lb-label">範囲</span><div class="cb-group">
        <button class="cb-btn active lb-scope-pick">${icon('filter')}${esc(prefSummary(scope, '全国'))}</button>
        ${scope.length && scope.length < 47 ? '<button class="cb-btn lb-scope-all">全国</button>' : ''}
        ${same ? '' : '<button class="cb-btn lb-scope-home" title="ホームで選んでいる範囲に戻す">ホームの範囲</button>'}</div></div>`;
    }
    if (sel.category === 'muni') {
      html += group('政令市', 'wards', [['city', '市'], ['ward', '区']], sel.wards);
      html += group('北方領土', 'northern', [['0', 'なし'], ['1', 'あり']], sel.northern ? '1' : '0');
    }
    pick.innerHTML = `<div class="lb-fields">${html}</div>`;
  }

  const podiumHtml = (rows: Row[]) => {
    if (!rows.length) return '';
    // 2nd · 1st · 3rd
    const order = [rows[1], rows[0], rows[2]].map((r, i) => (r ? { r, place: [2, 1, 3][i] } : null)).filter(Boolean) as { r: Row; place: number }[];
    return order.map(({ r, place }) => `<div class="pod ${MEDAL[place - 1]} ${r.uid === me() ? 'me' : ''}">
      <div class="pod-medal">${place}</div>
      <div class="pod-name">${esc(r.name)}</div>
      <div class="pod-main">${r.main}</div>
      <div class="pod-sub">${r.sub}</div>
      <div class="pod-step"></div></div>`).join('');
  };
  const tableHtml = (rows: Row[], from: number, head: [string, string]) => rows.length
    ? `<div class="lb-table">${rows.map((r, i) => `<div class="lb-row ${r.uid === me() ? 'me' : ''}">
        <span class="lb-rank">${from + i}</span><span class="lb-name">${esc(r.name)}</span>
        <span class="lb-bar"><i style="width:${Math.round(r.bar * 100)}%"></i></span>
        <span class="lb-main" title="${head[0]}">${r.main}</span><span class="lb-sub" title="${head[1]}">${r.sub}</span></div>`).join('')}</div>`
    : '';
  const skeleton = () => `<div class="lb-table">${Array.from({ length: 6 }, () => '<div class="lb-row skel"><span></span><span></span><span></span></div>').join('')}</div>`;

  async function render(): Promise<void> {
    renderPick();
    const t = ++ticket;
    if (!onlineEnabled()) { podium.innerHTML = mine.innerHTML = ''; list.innerHTML = '<p class="dim">オンライン機能はまだ設定されていません。</p>'; return; }
    podium.innerHTML = '';
    mine.innerHTML = '';
    list.innerHTML = skeleton();
    try {
      let rows: Row[] = [];
      let head: [string, string] = ['', ''];
      if (tab === 'overall') {
        const r = await topOverall();
        const top = Math.max(1, ...r.map((x) => x.total));
        rows = r.map((x) => ({ uid: x.uid, name: x.name ?? '', main: `${x.total.toLocaleString()}<small>pt</small>`, sub: `${x.boards} 記録`, bar: x.total / top }));
        head = ['ポイント', '記録の数'];
        if (t !== ticket) return;
        const m = me() && !rows.some((x) => x.uid === me()) ? await myOverallRank().catch(() => null) : null;
        if (t !== ticket) return;
        if (m) mine.innerHTML = `<div class="lb-you">${icon('user')}<span>あなた</span><b>${m.rank} 位</b><span>${m.total.toLocaleString()} pt · ${m.boards} 記録</span></div>`;
      } else {
        const s = settings();
        const key = boardKey(s);
        const hc = s.difficulty === 'hardcore';
        const r = await topBoard(key);
        const fmt = (x: Entry): Row => ({
          uid: x.uid, name: x.name ?? '',
          main: hc ? `${x.correct}<small>/${x.total}</small>` : `${Math.round(x.acc * 100)}<small>%</small>`,
          sub: fmtTime(x.time),
          bar: hc ? x.correct / Math.max(1, x.total) : x.acc,
        });
        rows = r.map(fmt);
        head = [hc ? '連続正解' : '正解率', 'タイム'];
        if (t !== ticket) return;
        const m = me() && !rows.some((x) => x.uid === me()) ? await myBoardRank(key).catch(() => null) : null;
        if (t !== ticket) return;
        const pb = getBests()[key];
        const parts: string[] = [];
        if (m) parts.push(`<div class="lb-you">${icon('user')}<span>あなた</span><b>${m.rank} 位</b><span>${fmt(m.entry).main} · ${fmt(m.entry).sub}</span></div>`);
        if (pb) parts.push(`<div class="lb-you pb">${icon('crown')}<span>この端末の自己ベスト</span><b>${Math.round(pb.acc * 100)}%</b><span>${fmtTime(pb.time)}</span></div>`);
        mine.innerHTML = parts.join('');
      }
      if (!rows.length) {
        list.innerHTML = `<div class="lb-empty">${icon('trophy')}<p>まだ記録がありません。<br>最初の 1 位になろう！</p></div>`;
      } else {
        podium.innerHTML = podiumHtml(rows.slice(0, 3));
        list.innerHTML = tableHtml(rows.slice(3), 4, head);
      }
      if (!me()) list.insertAdjacentHTML('beforeend', `<p class="dim lb-login-row">ログインすると記録がランキングに載ります。<button class="btn small lb-login">${icon('user')}ログイン</button></p>`);
    } catch (e) {
      if (t === ticket) list.innerHTML = `<p class="dim">読み込めませんでした：${esc(String((e as Error).message ?? e))}</p>`;
    }
  }

  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const tb = t.closest('[data-tab]') as HTMLElement | null;
    if (tb) { playClick(); tab = tb.dataset.tab as typeof tab; void render(); return; }
    if (t.closest('.lb-login')) { openAccount(); return; }
    const muni = sel.category === 'muni';
    if (t.closest('.lb-scope-pick')) {
      playClick();
      const cur = muni ? sel.muniPrefs : sel.landmarkPrefs;
      openPrefPicker(muni ? 'ランキングの範囲（市区町村）' : 'ランキングの範囲（ランドマーク）', cur.length ? cur : db.prefs.map((p) => p.code), () => '', (codes) => {
        if (muni) sel.muniPrefs = codes;
        else sel.landmarkPrefs = codes.length === 47 ? [] : codes;
        void render();
      });
      return;
    }
    if (t.closest('.lb-scope-all')) { playClick(); if (muni) sel.muniPrefs = db.prefs.map((p) => p.code); else sel.landmarkPrefs = []; void render(); return; }
    if (t.closest('.lb-scope-home')) { playClick(); sel.muniPrefs = [...config.muniPrefs]; sel.landmarkPrefs = [...config.landmarkPrefs]; void render(); return; }
    const b = t.closest('[data-k]') as HTMLElement | null;
    if (!b) return;
    playClick();
    const k = b.dataset.k!, v = b.dataset.v!;
    if (k === 'count') sel.count = Number(v);
    else if (k === 'northern') sel.northern = v === '1';
    else (sel as Record<string, unknown>)[k] = v;
    if (sel.category === 'landmark' && sel.mode === 'flag') sel.mode = 'click';
    if (sel.mode === 'yomi' && sel.difficulty === 'hard') sel.difficulty = 'easy';
    void render();
  });
  const off = onlineEnabled() ? onAuth(() => void render()) : () => {};
  void render();
  return { el, name: 'leaders', destroy() { off(); } };
}
