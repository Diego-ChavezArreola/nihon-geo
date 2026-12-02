// ランキング: overall (points summed over every board) and per board (category × mode × difficulty × count × scope).
import { h, esc, fmtTime, type Screen } from '../ui';
import { icon } from '../icons';
import { config } from '../config';
import { onlineEnabled, topBoard, topOverall, currentUser } from '../online';
import { openAccount } from '../account';
import { currentSettings, prefSummary } from './home';
import type { GameSettings } from '../game';

const CAT = { pref: '県', muni: '市区町村', landmark: 'ランドマーク' } as const;
const MODE = { click: 'クリック', reading: '読み方', yomi: '読みだけ', flag: '旗' } as const;
const DIFF = { easy: 'かんたん', hard: 'むずかしい', hardcore: 'ハードコア' } as const;

/** Same key as personal bests (game.key()). */
export function boardKey(s: GameSettings): string {
  const scope = s.category === 'pref' ? '' : [...s.prefs].sort().join(',') || 'all';
  return [s.category, s.mode, s.difficulty, s.count || 'all', scope, s.category === 'muni' ? s.wards + (s.northern ? '+nt' : '') : ''].join('|');
}

export function leadersScreen(): Screen {
  const base = currentSettings();
  const sel = { category: base.category, mode: base.mode, difficulty: base.difficulty === 'learn' ? 'easy' : base.difficulty, count: base.count };
  const el = h(`<section class="leaders">
    <div class="lb-tabs"><button class="cb-btn" data-tab="overall">${icon('trophy')}総合</button><button class="cb-btn" data-tab="board">${icon('list')}カテゴリー別</button></div>
    <div class="lb-pick"></div>
    <div class="lb-list"></div>
  </section>`);
  const pick = el.querySelector('.lb-pick') as HTMLElement;
  const list = el.querySelector('.lb-list') as HTMLElement;
  let tab: 'overall' | 'board' = 'overall';
  const me = () => currentUser()?.uid;

  const group = (k: string, opts: [string, string][], v: string) =>
    `<div class="cb-group">${opts.map(([o, l]) => `<button class="cb-btn ${o === v ? 'active' : ''}" data-k="${k}" data-v="${o}">${l}</button>`).join('')}</div>`;

  async function render(): Promise<void> {
    el.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.tab === tab));
    if (!onlineEnabled()) { pick.innerHTML = ''; list.innerHTML = '<p class="dim">オンライン機能はまだ設定されていません。</p>'; return; }
    if (tab === 'overall') {
      pick.innerHTML = '<p class="dim">各ランキングでの自己ベストのポイントの合計（正解数 × 難易度：かんたん 1・むずかしい 1.5・ハードコア 2 × 正解率 × スピード：速いほど最大 +50%）。</p>';
    } else {
      const modes = Object.entries(MODE).filter(([m]) => !(sel.category === 'landmark' && m === 'flag'));
      const diffs = Object.entries(DIFF).filter(([d]) => !(sel.mode === 'yomi' && d === 'hard'));
      pick.innerHTML = group('category', Object.entries(CAT), sel.category) + group('mode', modes, sel.mode) + group('difficulty', diffs, sel.difficulty)
        + (sel.difficulty === 'hardcore' ? '' : group('count', [...new Set([10, 20, 25, 50, 0, sel.count])].map((n) => [String(n), n ? String(n) : '全部']), String(sel.count)))
        + (sel.category === 'pref' ? '' : `<span class="dim lb-scope">範囲：${esc(prefSummary(sel.category === 'muni' ? config.muniPrefs : config.landmarkPrefs, '全国'))}（ホームで変更）</span>`);
    }
    list.innerHTML = '<p class="dim">読み込み中…</p>';
    try {
      if (tab === 'overall') {
        const rows = await topOverall();
        list.innerHTML = rows.length ? `<table class="lb-table"><tr><th>#</th><th>名前</th><th>ポイント</th><th>記録</th></tr>${rows.map((r, i) => `<tr class="${r.uid === me() ? 'me' : ''}"><td>${i + 1}</td><td>${esc(r.name ?? '')}</td><td>${r.total}</td><td>${r.boards}</td></tr>`).join('')}</table>` : '<p class="dim">まだ記録がありません</p>';
      } else {
        const s = { ...base, ...sel, difficulty: sel.difficulty as GameSettings['difficulty'], count: sel.difficulty === 'hardcore' ? 0 : sel.count } as GameSettings;
        const rows = await topBoard(boardKey(s));
        const hc = sel.difficulty === 'hardcore';
        list.innerHTML = rows.length ? `<table class="lb-table"><tr><th>#</th><th>名前</th><th>${hc ? '連続正解' : '正解率'}</th><th>タイム</th></tr>${rows.map((r, i) => `<tr class="${r.uid === me() ? 'me' : ''}"><td>${i + 1}</td><td>${esc(r.name ?? '')}</td><td>${hc ? `${r.correct} / ${r.total}` : `${Math.round(r.acc * 100)}%`}</td><td>${fmtTime(r.time)}</td></tr>`).join('')}</table>` : '<p class="dim">まだ記録がありません</p>';
      }
      if (!me()) list.insertAdjacentHTML('beforeend', `<p class="dim">ログインすると記録がランキングに載ります。<button class="btn small lb-login">${icon('user')}ログイン</button></p>`);
    } catch (e) {
      list.innerHTML = `<p class="dim">読み込めませんでした：${esc(String((e as Error).message ?? e))}</p>`;
    }
  }

  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const tb = t.closest('[data-tab]') as HTMLElement | null;
    if (tb) { tab = tb.dataset.tab as typeof tab; void render(); return; }
    if (t.closest('.lb-login')) { openAccount(); return; }
    const b = t.closest('[data-k]') as HTMLElement | null;
    if (!b) return;
    const k = b.dataset.k!, v = b.dataset.v!;
    if (k === 'count') sel.count = Number(v);
    else (sel as Record<string, unknown>)[k] = v;
    if (sel.category === 'landmark' && sel.mode === 'flag') sel.mode = 'click';
    if (sel.mode === 'yomi' && sel.difficulty === 'hard') sel.difficulty = 'easy';
    void render();
  });
  void render();
  return { el, name: 'leaders' };
}
