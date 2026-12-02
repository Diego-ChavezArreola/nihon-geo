import { h, type Screen, esc, toast } from '../ui';
import { icon } from '../icons';
import { config, setConfig, resetConfig, clearBests, type Config } from '../config';
import { THEME_NAMES, THEMES, setTheme, previewTheme, clearPreview, FONTS, applyFont } from '../theme';
import { CLICK_SOUNDS, ERROR_SOUNDS, playClick, playWrong, playCorrect, preloadSounds } from '../sound';
import { speak, lookupSource, clearSourceCache } from '../voice';

type Opt = [string, string];

export function settingsScreen(): Screen {
  const el = h(`<section class="settings">
    <div class="set-nav"><a data-sec="sound">音</a><a data-sec="look">見た目</a><a data-sec="game">ゲーム</a><a data-sec="data">データ</a></div>
    <div class="set-body"></div>
  </section>`);
  const body = el.querySelector('.set-body') as HTMLElement;

  const row = (key: string, title: string, desc: string, opts: Opt[], value: string, cls = '') => `
    <div class="set-row ${cls}" data-key="${key}">
      <div class="set-text"><h4>${title}</h4><p>${desc}</p></div>
      <div class="set-opts">${opts.map(([v, l]) => `<button class="opt ${v === value ? 'active' : ''}" data-v="${esc(v)}">${l}</button>`).join('')}</div>
    </div>`;

  function render(): void {
    const themeFilter = (body.querySelector('.theme-search') as HTMLInputElement | null)?.value ?? '';
    body.innerHTML = `
      <h3 id="sec-sound">${icon('volume')}音</h3>
      ${row('clickSound', 'クリック音', 'マップのクリックやキー入力のたびに鳴る音（monkeytype のサウンドセット）。ホバーで試聴。', [['off', 'オフ'], ...Object.entries(CLICK_SOUNDS).map(([k, v]) => [k, v.name] as Opt)], config.clickSound, 'wrap')}
      ${row('errorSound', 'エラー音', '間違えたときの音。', [['off', 'シンセ'], ...Object.entries(ERROR_SOUNDS) as Opt[]], config.errorSound)}
      ${row('correctSound', '正解音', '正解すると鳴るチャイム。コンボが続くほど音が上がっていく。', [['chime', 'chime'], ['bell', 'bell'], ['off', 'オフ']], config.correctSound)}
      ${row('autoSpeak', '発音の自動再生', '答えたあと（自由探索では場所を開いたとき）に、地名の発音を再生する。🔊 ボタンでいつでも聞ける。', [['1', 'オン'], ['0', 'オフ']], config.autoSpeak ? '1' : '0')}
      <div class="set-row audio-src"><div class="set-text"><h4>自分の音声サーバー</h4>
        <p>自分のローカル音声エンドポイント（Yomitan の「ローカル音声サーバー」など）の URL。<code>{term}</code> と <code>{reading}</code> が地名と読みに置き換わる（例：<code>http://127.0.0.1:5050/?term={term}&amp;reading={reading}</code>）。サイトには録音が入っていないので、設定すると地名をネイティブの声で聞ける。URL はこのブラウザにだけ保存される。</p>
        <p class="warn">⚠ 録音のない地名を初めて再生するたびにサーバーへ 1〜2 回問い合わせる（結果はこのブラウザに保存されるので、同じ場所では二度と呼ばない）。発音の自動再生がオンだと、新しい地名に答えるたびに呼ばれる。回数制限や料金のあるサービスにつなぐ場合は使いすぎに注意。ブラウザから読めない（CORS 非対応の）サーバーは使えない。</p></div>
        <div class="set-opts col"><input class="src-url" type="text" spellcheck="false" placeholder="空欄 = 使わない" value="${esc(config.audioSource)}">
          <div class="src-btns"><button class="opt src-test">テスト（東京都）</button><button class="opt src-clear">保存した結果を消す</button><span class="src-msg dim"></span></div></div></div>
      ${row('ttsFallback', '録音がない地名', '録音が見つからない地名は、ひらがなの読みを音声合成で読み上げる。', [['1', '読み上げる'], ['0', '鳴らさない']], config.ttsFallback ? '1' : '0')}
      <div class="set-row" data-key="voiceVolume"><div class="set-text"><h4>発音の音量</h4><p>地名の発音の音量（効果音とは別）。</p></div>
        <div class="set-opts"><input type="range" class="vvol" min="0" max="1" step="0.05" value="${config.voiceVolume}"><span class="vvol-val">${Math.round(config.voiceVolume * 100)}%</span></div></div>
      <div class="set-row" data-key="volume"><div class="set-text"><h4>音量</h4><p>すべての効果音の音量。</p></div>
        <div class="set-opts"><input type="range" class="vol" min="0" max="1" step="0.05" value="${config.volume}"><span class="vol-val">${Math.round(config.volume * 100)}%</span></div></div>

      <h3 id="sec-look">${icon('palette')}見た目</h3>
      <div class="set-row wide" data-key="theme"><div class="set-text"><h4>テーマ</h4><p>monkeytype の ${THEME_NAMES.length} テーマ。ホバーでプレビュー、クリックで決定。<kbd>esc</kbd> のコマンドからも変更できます。</p></div>
        <input class="theme-search" placeholder="テーマを検索…" value="${esc(themeFilter)}">
        <div class="theme-grid">${THEME_NAMES.filter((n) => n.includes(themeFilter.toLowerCase().replace(/ /g, '_'))).map((n) => {
          const t = THEMES[n];
          return `<button class="theme-btn ${n === config.theme ? 'active' : ''}" data-theme="${n}" style="background:${t[0]};color:${t[5]}"><span>${n.replace(/_/g, ' ')}</span><i style="background:${t[1]}"></i><i style="background:${t[3]}"></i></button>`;
        }).join('')}</div></div>
      ${row('font', 'フォント', '日本語フォント。英数字は Lexend Deca。', FONTS.map((f) => [f, `<span style="font-family:'${f}'">${f}</span>`] as Opt), config.font, 'wrap')}
      ${row('colorMode', '正誤の色', 'クラシック＝正解は緑・不正解は赤。テーマ＝テーマのメイン色とエラー色。', [['classic', 'クラシック'], ['theme', 'テーマ']], config.colorMode)}

      <h3 id="sec-game">${icon('map')}ゲーム</h3>
      ${row('fadeDelay', 'むずかしい：色が消えるまで', '答えた場所の塗りつぶしが消えるまでの時間。', [['800', '0.8秒'], ['1600', '1.6秒'], ['3000', '3秒'], ['5000', '5秒']], String(config.fadeDelay))}
      ${row('labelTime', '名前ラベルの表示時間', 'かんたんモードで塗った場所をクリックしたときなど。', [['900', '短い'], ['1400', '普通'], ['2400', '長い']], String(config.labelTime))}
      ${row('strikes', 'ミスできる回数', '間違えた場所は黄色に光って「そこじゃない！」。この回数まちがえると答えが表示される。1 回 = すぐ答えを表示。', [['1', '1 回'], ['3', '3 回'], ['5', '5 回']], String(config.strikes))}
      ${row('strictSuffix', '読み方の判定', 'ゆるい＝「とうきょう」でも「とうきょうと」でも正解。厳密＝「市・町・村・区・県」の読み（し／ちょう・まち／むら・そん）まで必要。', [['0', 'ゆるい'], ['1', '厳密']], config.strictSuffix ? '1' : '0')}
      ${row('showReadingOnAnswer', '回答後に読み方を表示', 'クリックモードでも答えのあとに読み方を表示する。', [['1', 'オン'], ['0', 'オフ']], config.showReadingOnAnswer ? '1' : '0')}
      ${row('smoothZoom', 'なめらかなズーム', 'ズームや移動をアニメーションする。', [['1', 'オン'], ['0', 'オフ']], config.smoothZoom ? '1' : '0')}

      <h3 id="sec-data">${icon('settings')}データ</h3>
      <div class="set-row"><div class="set-text"><h4>自己ベストをリセット</h4><p>保存されたすべての記録を削除します。</p></div><div class="set-opts"><button class="opt danger clear-pb">リセット</button></div></div>
      <div class="set-row"><div class="set-text"><h4>設定をリセット</h4><p>すべての設定を初期値に戻します。</p></div><div class="set-opts"><button class="opt danger reset-cfg">リセット</button></div></div>
    `;
  }

  body.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const th = t.closest('.theme-btn') as HTMLElement | null;
    if (th) { setTheme(th.dataset.theme!); playClick(); render(); return; }
    if (t.closest('.src-test')) {
      const url = (body.querySelector('.src-url') as HTMLInputElement).value.trim();
      const msg = body.querySelector('.src-msg') as HTMLElement;
      if (!url) { msg.textContent = 'URL を入れてください'; return; }
      msg.textContent = '問い合わせ中…';
      lookupSource(url, '東京都', 'とうきょうと')
        .then((clip) => { msg.textContent = clip ? '✓ 見つかりました' : '△ つながったが、東京都の録音はなし'; if (clip) { const a = new Audio(clip); a.volume = Math.min(1, config.voiceVolume); void a.play(); } })
        .catch((err) => { msg.textContent = `✗ 読めませんでした（${err.message}。サーバーが起動していないか CORS 非対応）`; });
      return;
    }
    if (t.closest('.src-clear')) { clearSourceCache(); toast('保存した結果を消しました'); return; }
    if (t.closest('.clear-pb')) { if (confirm('自己ベストをすべて削除しますか？')) { clearBests(); toast('自己ベストを削除しました'); } return; }
    if (t.closest('.reset-cfg')) { if (confirm('設定をすべて初期値に戻しますか？')) resetConfig(); return; }
    const opt = t.closest('.opt') as HTMLElement | null;
    const rowEl = t.closest('.set-row') as HTMLElement | null;
    if (!opt || !rowEl?.dataset.key) return;
    const key = rowEl.dataset.key as keyof Config;
    const v = opt.dataset.v!;
    switch (key) {
      case 'clickSound': setConfig('clickSound', v); preloadSounds(); break;
      case 'errorSound': setConfig('errorSound', v); preloadSounds(); playWrong(); break;
      case 'correctSound': setConfig('correctSound', v as Config['correctSound']); playCorrect(4); break;
      case 'font': setConfig('font', v); applyFont(v); break;
      case 'colorMode': setConfig('colorMode', v as Config['colorMode']); document.documentElement.dataset.colors = v; break;
      case 'fadeDelay': setConfig('fadeDelay', Number(v)); break;
      case 'labelTime': setConfig('labelTime', Number(v)); break;
      case 'strictSuffix': setConfig('strictSuffix', v === '1'); break;
      case 'strikes': setConfig('strikes', Number(v)); break;
      case 'showReadingOnAnswer': setConfig('showReadingOnAnswer', v === '1'); break;
      case 'smoothZoom': setConfig('smoothZoom', v === '1'); break;
      case 'autoSpeak': setConfig('autoSpeak', v === '1'); break;
      case 'ttsFallback': setConfig('ttsFallback', v === '1'); break;
    }
    playClick();
    render();
  });
  body.addEventListener('mouseover', (e) => {
    const t = e.target as HTMLElement;
    const th = t.closest('.theme-btn') as HTMLElement | null;
    if (th) previewTheme(th.dataset.theme!);
    const opt = t.closest('.set-row[data-key="clickSound"] .opt') as HTMLElement | null;
    if (opt && opt.dataset.v !== 'off' && opt.dataset.v !== config.clickSound && !opt.dataset.heard) {
      opt.dataset.heard = '1';
      const prev = config.clickSound;
      config.clickSound = opt.dataset.v!;
      preloadSounds();
      playClick(opt.dataset.v!);
      config.clickSound = prev;
      window.setTimeout(() => delete opt.dataset.heard, 600);
    }
  });
  body.addEventListener('mouseout', (e) => {
    if ((e.target as HTMLElement).closest('.theme-grid') && !(e.relatedTarget as HTMLElement | null)?.closest?.('.theme-grid')) clearPreview();
  });
  body.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (t.classList.contains('vol')) {
      setConfig('volume', Number(t.value));
      body.querySelector('.vol-val')!.textContent = `${Math.round(config.volume * 100)}%`;
    }
    if (t.classList.contains('vvol')) {
      setConfig('voiceVolume', Number(t.value));
      body.querySelector('.vvol-val')!.textContent = `${Math.round(config.voiceVolume * 100)}%`;
    }
    if (t.classList.contains('theme-search')) {
      const pos = t.selectionStart;
      render();
      const n = body.querySelector('.theme-search') as HTMLInputElement;
      n.focus();
      n.setSelectionRange(pos, pos);
    }
  });
  body.addEventListener('change', (e) => {
    const t = e.target as HTMLElement;
    if (t.classList.contains('src-url')) { setConfig('audioSource', (t as HTMLInputElement).value.trim()); clearSourceCache(); }
    if (t.classList.contains('vol')) playClick();
    if (t.classList.contains('vvol')) speak('13', 'とうきょうと');
  });
  el.querySelector('.set-nav')!.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('[data-sec]') as HTMLElement | null;
    if (a) body.querySelector(`#sec-${a.dataset.sec}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  render();
  return {
    el,
    name: 'settings',
    onKey() { return document.activeElement?.classList.contains('theme-search') ? true : undefined; },
    destroy() { clearPreview(); },
  };
}
