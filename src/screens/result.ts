import { h, go, type Screen, fmtTime, esc } from '../ui';
import { pictureMode } from '../addons';
import { icon } from '../icons';
import { saveBest, getBests } from '../config';
import { db, nameOf, readingOf } from '../data';
import type { Game, GameSettings } from '../game';
import { playClick } from '../sound';
import { submitRun, currentUser, onlineEnabled } from '../online';
import { MapView } from '../map';
import { themeVar } from '../colorviews';
import { quizScene } from './play';

const CAT = { pref: '県', muni: '市区町村', landmark: 'ランドマーク' };

export function resultScreen(arg: unknown): Screen {
  const { game, settings } = arg as { game: Game; settings: GameSettings };
  const acc = game.accuracy;
  const time = game.elapsed;
  const key = game.key();
  const prev = getBests()[key];
  const isPb = !settings.only && game.total > 0 && saveBest(key, { acc, time, date: Date.now() });
  const yomi = settings.mode === 'yomi';
  const reading = settings.mode === 'reading' || yomi;
  const misses = game.answers.filter((a) => !a.ok);
  const avg = game.answers.length ? game.answers.reduce((s, a) => s + a.ms, 0) / game.answers.length : 0;
  const placeAcc = game.answers.filter((a) => a.placeOk).length / Math.max(1, game.answers.length);
  const readAcc = game.answers.filter((a) => a.readingOk).length / Math.max(1, game.answers.length);
  const nameFor = (id: string) => db.landmarks.find((l) => l.id === id)?.name ?? nameOf(id);
  const kanaFor = (id: string) => db.landmarks.find((l) => l.id === id)?.kana ?? readingOf(id);

  const scope = settings.category === 'pref' ? '全国' : settings.prefs.length && settings.prefs.length < 47
    ? settings.prefs.slice(0, 3).map((c) => db.prefByCode.get(c)!.name).join('・') + (settings.prefs.length > 3 ? ` ほか${settings.prefs.length - 3}` : '')
    : '全国';

  const el = h(`<section class="result">
    <div class="res-top">
      <div class="res-big">
        <div class="res-group"><div class="res-label">正解率</div><div class="res-value">${Math.round(acc * 100)}<small>%</small></div></div>
        <div class="res-group"><div class="res-label">タイム</div><div class="res-value">${fmtTime(time)}</div></div>
        ${isPb ? `<div class="res-pb">${icon('crown')}<span>${prev ? '自己ベスト更新！' : '初記録！'}</span></div>` : prev ? `<div class="res-prev">自己ベスト ${Math.round(prev.acc * 100)}% · ${fmtTime(prev.time)}</div>` : ''}
      </div>
      <div class="res-strip">${game.answers.map((a, i) => `<i class="${a.ok ? (a.strikes ? 'okish' : 'ok') : a.placeOk ? 'half' : 'ng'}" title="${i + 1}. ${esc(a.item.name)}${a.strikes ? `（ミス${a.strikes}）` : ''}"></i>`).join('')}</div>
      <div class="res-stats">
        <div><span>モード</span><b>${CAT[settings.category]} · ${yomi ? '読みだけ' : reading ? '読み方' : settings.mode === 'flag' ? '旗' : pictureMode(settings.mode)?.short ?? 'クリック'} · ${settings.difficulty === 'hard' ? 'むずかしい' : settings.difficulty === 'hardcore' ? 'ハードコア' : 'かんたん'}</b></div>
        <div><span>範囲</span><b>${esc(scope)}${settings.only ? '（復習）' : ''}</b></div>
        <div><span>問題数</span><b>${game.total}</b></div>
        <div><span>正解 / 不正解</span><b>${game.correct} / ${misses.length}</b></div>
        <div><span>ノーミス正解</span><b>${game.firstTry} / ${game.total}</b></div>
        <div><span>最大コンボ</span><b>${game.maxCombo}</b></div>
        <div><span>平均回答時間</span><b>${(avg / 1000).toFixed(1)}秒</b></div>
        ${reading && !yomi ? `<div><span>場所の正解率</span><b>${Math.round(placeAcc * 100)}%</b></div><div><span>読みの正解率</span><b>${Math.round(readAcc * 100)}%</b></div>` : ''}
      </div>
    </div>
    <div class="res-online"></div>
    <div class="res-buttons">
      <button class="btn res-again">${icon('restart')}もう一度 <kbd>tab</kbd></button>
      ${misses.length ? `<button class="btn res-review">${icon('filter')}間違えた ${misses.length} 問を復習 <kbd>r</kbd></button>` : ''}
      <button class="btn res-home">${icon('home')}ホーム <kbd>h</kbd></button>
    </div>
    ${misses.length ? `<div class="res-detail">
    <div class="res-recap">
      <div class="recap-head">
        <span class="recap-title">${icon('route')}ふりかえりマップ</span>
        <div class="recap-tools">
          <button class="btn recap-back" hidden>${icon('map')}全体に戻る</button>
          <div class="seg recap-show"><button data-v="miss" class="on">まちがい</button><button data-v="all">すべて</button></div>
        </div>
      </div>
      <div class="recap-map"></div>
      <div class="recap-legend"><span><i class="lg ng"></i>正解の場所</span><span><i class="lg you"></i>あなたが選んだ場所</span><span class="lg-ok-wrap"><i class="lg ok"></i>正解した問題</span><span class="lg-arrow"><i class="lg arrow"></i>あなたの回答 → 正解</span><span class="dim recap-hint">問題を選ぶと、その場所と矢印を表示（<kbd>↑</kbd><kbd>↓</kbd>）</span></div>
    </div>
    <div class="res-misses"><div class="res-misses-title">間違えた問題 <span class="dim">${misses.length}問 · 選んで地図で確認</span></div><table>
      <tr><th><i class="lg ng"></i>正解</th><th>読み方</th><th><i class="lg you"></i>あなたの回答</th></tr>
      ${misses.map((a) => `<tr data-id="${esc(a.item.id)}"><td>${esc(a.item.name)}${a.item.hint ? `<small>（${esc(a.item.hint)}）</small>` : ''}</td><td class="kana">${esc(a.item.kana)}</td>
        <td class="you">${a.skipped ? 'スキップ' : [a.clicked && a.clicked !== a.item.id ? esc(nameFor(a.clicked)) : a.placeOk ? '場所○' : '', reading && a.readingOk === false ? `「${esc(a.typed || '—')}」` : ''].filter(Boolean).join(' / ')}</td></tr>`).join('')}
    </table></div></div>` : `<div class="res-perfect">${game.total ? 'パーフェクト！全問正解 🎉' : ''}</div>`}
  </section>`);

  // ランキング: save the run online when logged in (not for review runs of missed questions)
  const online = el.querySelector('.res-online') as HTMLElement;
  if (onlineEnabled() && !settings.only && game.total > 0 && !pictureMode(settings.mode)) { // add-on modes stay off the ランキング
    if (!currentUser()) online.innerHTML = '<span class="dim">ログインするとランキングに記録されます</span>';
    else {
      online.innerHTML = '<span class="dim">ランキングに送信中…</span>';
      submitRun({ board: key, acc, time, correct: game.correct, total: game.total, difficulty: settings.difficulty })
        .then((r) => { online.innerHTML = r ? `${icon('trophy')}ランキング <b>${r.rank}</b> 位${r.best ? '（自己ベストを登録）' : ''}` : ''; })
        .catch((e) => { online.innerHTML = `<span class="dim">送信できませんでした：${esc(String(e.message ?? e))}</span>`; });
    }
  }

  // ふりかえりマップ: every miss in red, where you clicked instead in yellow. Picking a row (or a red place) zooms to
  // that one question, dims the rest of the map and draws the arrow from your click to the answer; arrows for every
  // miss at once turn into a tangle, so the overview shows none.
  let map: MapView | null = null;
  let stepPick = (_d: number): void => {};
  const recapEl = el.querySelector('.recap-map') as HTMLElement | null;
  if (recapEl) {
    const m = new MapView(recapEl);
    map = m;
    const qs = quizScene(settings);
    m.setScene(qs.scene);
    m.hoverNames = true;
    m.tooltipText = (id) => `${nameFor(id)}（${kanaFor(id)}）`;
    const tag = (id: string) => `${esc(nameFor(id))}<small>${esc(kanaFor(id))}</small>`;
    const maxRel = settings.category === 'landmark' ? 12 : 30;
    const missOf = new Map(misses.map((a) => [a.item.id, a]));
    const overviewLabels = misses.length <= 8; // past that the names pile on top of each other; hover still names them
    let showAll = false;
    let sel: string | null = null;
    let home: ReturnType<MapView['saveView']> | null = null;
    const backBtn = el.querySelector('.recap-back') as HTMLElement;
    const apply = () => {
      m.clearStates();
      m.clearLabels();
      const YOU = themeVar('--strike'); // where you clicked instead: the map's strike yellow
      const tints = new Map<string, string>();
      const pick = sel ? missOf.get(sel) : undefined;
      if (pick) {
        // one question: the answer (red), what you picked (yellow) and an arrow between them; everything else steps back
        const tries = pick.tries.filter((t) => t !== pick.item.id);
        for (const t of tries) { tints.set(t, YOU); if (!m.hasRegion(t)) m.setState(t, 'revealed', 0); }
        m.setTints(tints);
        m.mark(pick.item.id, 'wrong');
        m.setHighlights([pick.item.id, ...tries]);
        m.setArrows(tries.map((t) => ({ from: t, to: pick.item.id })));
        m.showLabel(pick.item.id, tag(pick.item.id), 'recap', Infinity);
        for (const t of tries) m.showLabel(t, esc(nameFor(t)), 'strike', Infinity);
      } else {
        for (const a of game.answers) {
          if (!a.ok || (showAll && a.strikes)) for (const t of a.tries) if (t !== a.item.id) tints.set(t, YOU);
          if (!a.ok) m.setState(a.item.id, 'wrong', 0);
          else if (showAll) m.setState(a.item.id, 'correct', 0);
        }
        for (const t of tints.keys()) if (!m.hasRegion(t)) m.setState(t, 'revealed', 0); // pins can't be tinted
        m.setTints(tints);
        m.setHighlights([]);
        m.setArrows([]);
        if (overviewLabels) for (const a of misses) m.showLabel(a.item.id, esc(nameFor(a.item.id)), 'recap', Infinity);
      }
      el.querySelector('.lg-ok-wrap')?.classList.toggle('show', showAll && !pick);
      el.querySelector('.lg-arrow')?.classList.toggle('show', !!pick);
      backBtn.hidden = !pick;
      rows.forEach((r) => r.classList.toggle('active', r.dataset.id === sel));
      el.querySelector('.res-detail')?.classList.toggle('picking', !!pick);
    };
    const rows = el.querySelectorAll<HTMLElement>('.res-misses tr[data-id]');
    const pickRow = (id: string | null, move: boolean) => { void m.ready.then(() => pickNow(id, move)); }; // before the map is up there is nothing to draw on
    const pickNow = (id: string | null, move: boolean) => {
      if (id === sel) id = null; // picking the same one again goes back to the overview
      if (!sel && id) home = m.saveView();
      sel = id;
      apply();
      const a = id ? missOf.get(id) : undefined;
      if (a && move) m.fitRegions([a.item.id, ...a.tries], 650, 70, maxRel);
      if (!id && home) { m.restoreView(home); home = null; }
      if (a) rows.forEach((r) => { if (r.dataset.id === id) r.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
    };
    // ↑ / ↓ step through the misses in table order
    stepPick = (d) => {
      const order = [...rows].map((r) => r.dataset.id!);
      const i = sel ? order.indexOf(sel) : d > 0 ? -1 : order.length;
      const next = order[i + d];
      if (next) pickRow(next, true);
    };
    void m.ready.then(() => {
      m.insets = { top: 16, right: 16, bottom: 16, left: 16 };
      qs.fit(m, 0);
      // frame the misses and where you clicked (whole map when they are all over the place)
      const ids = [...new Set(misses.flatMap((a) => [a.item.id, ...a.tries]))];
      if (ids.length && ids.length <= 25) m.fitRegions(ids, 0, 60, maxRel);
      apply();
    });
    rows.forEach((r) => r.addEventListener('click', () => { playClick(); pickRow(r.dataset.id!, true); }));
    backBtn.addEventListener('click', () => { playClick(); if (sel) pickRow(null, false); });
    m.onRegionClick = (id) => {
      if (missOf.has(id)) pickRow(id, true);
      else m.showLabel(id, tag(id), 'info', 2200);
    };
    m.onPinClick = m.onRegionClick;
    el.querySelector('.recap-show')!.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button') as HTMLElement | null;
      if (!b) return;
      showAll = b.dataset.v === 'all';
      el.querySelectorAll('.recap-show button').forEach((x) => x.classList.toggle('on', x === b));
      if (sel) pickRow(null, false);
      else apply();
    });
  }

  const again = () => { playClick(); go('play', { ...settings, only: settings.only }); };
  const review = () => { if (!misses.length) return; playClick(); go('play', { ...settings, only: misses.map((a) => a.item.id) }); };
  const home = () => { playClick(); go('home'); };
  el.querySelector('.res-again')?.addEventListener('click', again);
  el.querySelector('.res-review')?.addEventListener('click', review);
  el.querySelector('.res-home')?.addEventListener('click', home);

  return {
    el,
    name: 'result',
    restart: again,
    onKey(e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { stepPick(e.key === 'ArrowDown' ? 1 : -1); return true; }
      if (e.key === 'Tab') { e.preventDefault(); again(); return true; }
      if (e.key === 'r') { review(); return true; }
      if (e.key === 'h' || e.key === 'Enter') { home(); return true; }
    },
    destroy() { map?.destroy(); },
  };
}
