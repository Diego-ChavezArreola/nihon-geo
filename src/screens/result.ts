import { h, go, type Screen, fmtTime, esc } from '../ui';
import { icon } from '../icons';
import { saveBest, getBests } from '../config';
import { db, nameOf } from '../data';
import type { Game, GameSettings } from '../game';
import { playClick } from '../sound';
import { submitRun, currentUser, onlineEnabled } from '../online';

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
        <div><span>モード</span><b>${CAT[settings.category]} · ${yomi ? '読みだけ' : reading ? '読み方' : settings.mode === 'flag' ? '旗' : 'クリック'} · ${settings.difficulty === 'hard' ? 'むずかしい' : settings.difficulty === 'hardcore' ? 'ハードコア' : 'かんたん'}</b></div>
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
    ${misses.length ? `<div class="res-misses"><div class="res-misses-title">間違えた問題</div><table>
      <tr><th>正解</th><th>読み方</th><th>あなたの回答</th></tr>
      ${misses.map((a) => `<tr><td>${esc(a.item.name)}${a.item.hint ? `<small>（${esc(a.item.hint)}）</small>` : ''}</td><td class="kana">${esc(a.item.kana)}</td>
        <td class="you">${a.skipped ? 'スキップ' : [a.clicked && a.clicked !== a.item.id ? esc(nameFor(a.clicked)) : a.placeOk ? '場所○' : '', reading && a.readingOk === false ? `「${esc(a.typed || '—')}」` : ''].filter(Boolean).join(' / ')}</td></tr>`).join('')}
    </table></div>` : `<div class="res-perfect">${game.total ? 'パーフェクト！全問正解 🎉' : ''}</div>`}
  </section>`);

  // ランキング: save the run online when logged in (not for review runs of missed questions)
  const online = el.querySelector('.res-online') as HTMLElement;
  if (onlineEnabled() && !settings.only && game.total > 0) {
    if (!currentUser()) online.innerHTML = '<span class="dim">ログインするとランキングに記録されます</span>';
    else {
      online.innerHTML = '<span class="dim">ランキングに送信中…</span>';
      submitRun({ board: key, acc, time, correct: game.correct, total: game.total, difficulty: settings.difficulty })
        .then((r) => { online.innerHTML = r ? `${icon('trophy')}ランキング <b>${r.rank}</b> 位${r.best ? '（自己ベストを登録）' : ''}` : ''; })
        .catch((e) => { online.innerHTML = `<span class="dim">送信できませんでした：${esc(String(e.message ?? e))}</span>`; });
    }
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
      if (e.key === 'Tab') { e.preventDefault(); again(); return true; }
      if (e.key === 'r') { review(); return true; }
      if (e.key === 'h' || e.key === 'Enter') { home(); return true; }
    },
  };
}
