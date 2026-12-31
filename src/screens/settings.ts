import { h, type Screen, esc, toast, confirmDanger } from '../ui';
import { keepFocus } from '../focus';
import { icon } from '../icons';
import { config, setConfig, resetConfig, clearBests, type Config } from '../config';
import { THEME_NAMES, THEMES, themeInk, setTheme, setThemeLook, previewTheme, clearPreview, FONTS, applyFont } from '../theme';
import { CLICK_SOUNDS, ERROR_SOUNDS, playClick, playWrong, playCorrect, preloadSounds } from '../sound';
import { speak, lookupSource, clearSourceCache } from '../voice';
import { applyCursor, cursorSvg, cursorColor, imageToCursor } from '../cursor';
import type { CursorStyle } from '../config';
import { backupSection, bindBackup } from '../backup';
import { cursorTransform } from './play';

type Opt = [string, string];

const CURSORS: [CursorStyle, string][] = [['default', '標準'], ['crosshair', '十字'], ['dot', 'ドット'], ['ring', 'リング'], ['crossdot', '十字＋点'], ['image', '画像']];
const CURSOR_TEST = 'ここはどこ？';
/** Small preview of a cursor choice for the picker. */
function curPreview(v: CursorStyle): string {
  if (v === 'default') return icon('pointer');
  if (v === 'image') return config.cursorImage ? `<img src="${config.cursorImage}" alt="">` : icon('image');
  return cursorSvg(v, cursorColor(), Math.min(config.cursorSize, 30));
}

/** `arg.row`: open at that setting and point it out. */
export function settingsScreen(arg?: unknown): Screen {
  const el = h(`<section class="settings">
    <div class="set-nav"><a href="#sec-sound" data-sec="sound">音</a><a href="#sec-look" data-sec="look">見た目</a><a href="#sec-cursor" data-sec="cursor">カーソル</a><a href="#sec-game" data-sec="game">ゲーム</a><a href="#sec-map" data-sec="map">地図</a><a href="#sec-data" data-sec="data">データ</a><a href="#sec-danger" data-sec="danger" class="danger">危険ゾーン</a></div>
    <div class="set-body"></div>
  </section>`);
  const body = el.querySelector('.set-body') as HTMLElement;

  const row = (key: string, title: string, desc: string, opts: Opt[], value: string, cls = '') => `
    <div class="set-row ${cls}" data-key="${key}">
      <div class="set-text"><h4>${title}</h4><p>${desc}</p></div>
      <div class="set-opts">${opts.map(([v, l]) => `<button class="opt ${v === value ? 'active' : ''}" aria-pressed="${v === value}" data-v="${esc(v)}">${l}</button>`).join('')}</div>
    </div>`;

  /** Redraw everything; the page stays exactly where it was (the clicked row doesn't move under the mouse). */
  function render(anchor?: HTMLElement | null): void {
    const top = body.scrollTop;
    const key = (anchor?.closest('.set-row') as HTMLElement | null)?.dataset.key;
    const before = anchor?.getBoundingClientRect().top ?? 0;
    const gridTop = body.querySelector('.theme-grid')?.scrollTop ?? 0; // the theme list scrolls on its own
    keepFocus(body, paint);
    body.scrollTop = top;
    const grid = body.querySelector('.theme-grid');
    if (grid) grid.scrollTop = gridTop;
    const again = key && body.querySelector<HTMLElement>(`.set-row[data-key="${key}"]`);
    if (again) body.scrollTop += again.getBoundingClientRect().top - before;
  }
  function paint(): void {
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
      ${row('ttsFallback', '録音がない地名', '録音が見つからない地名は、高品質の合成音声で読み上げる（アクセントは NHK・大辞泉などの辞書に載っている地名だけ辞書どおり。載っていない地名は推測せず、合成音声の標準のまま）。合成音声のファイルもない地名はブラウザの音声合成で読む。', [['1', '読み上げる'], ['0', '鳴らさない']], config.ttsFallback ? '1' : '0')}
      ${row('browserVoice', 'ブラウザの音声', '合成音声のファイルがない地名（ランドマークの多くなど）を、ブラウザや OS に入っている日本語の声で読む。その声で雑音や大きな音が出る場合はオフに。', [['1', 'オン'], ['0', 'オフ']], config.browserVoice ? '1' : '0')}
      <div class="set-row" data-key="voiceVolume"><div class="set-text"><h4>発音の音量</h4><p>地名の発音の音量（効果音とは別）。</p></div>
        <div class="set-opts"><input type="range" class="vvol" min="0" max="1" step="0.05" value="${config.voiceVolume}"><span class="vvol-val">${Math.round(config.voiceVolume * 100)}%</span></div></div>
      <div class="set-row" data-key="volume"><div class="set-text"><h4>音量</h4><p>すべての効果音の音量。</p></div>
        <div class="set-opts"><input type="range" class="vol" min="0" max="1" step="0.05" value="${config.volume}"><span class="vol-val">${Math.round(config.volume * 100)}%</span></div></div>

      <h3 id="sec-look">${icon('palette')}見た目</h3>
      ${row('themeLook', 'テーマの配色', '新しい色＝文字や境界線が読みやすいように、全テーマの色を整えたもの。前の色＝以前のままの色。', [['new', '新しい色'], ['old', '前の色']], config.themeLook)}
      <div class="set-row wide" data-key="theme"><div class="set-text"><h4>テーマ</h4><p>${THEME_NAMES.length} テーマ（monkeytype と tinted-theming から）。ホバーでプレビュー、クリックで決定。<kbd>esc</kbd> のコマンドからも変更できます。</p></div>
        <input class="theme-search" placeholder="テーマを検索…" value="${esc(themeFilter)}">
        <div class="theme-grid">${THEME_NAMES.filter((n) => n.includes(themeFilter.toLowerCase().replace(/ /g, '_'))).map((n) => {
          const t = THEMES[n];
          return `<button class="theme-btn ${n === config.theme ? 'active' : ''}" aria-pressed="${n === config.theme}" data-theme="${n}" style="background:${t[0]};color:${themeInk(n)}"><span>${n.replace(/_/g, ' ')}</span><i style="background:${t[1]}"></i><i style="background:${t[3]}"></i></button>`;
        }).join('')}</div></div>
      ${row('font', 'フォント', '日本語フォント。英数字は Lexend Deca。', FONTS.map((f) => [f, `<span style="font-family:'${f}'">${f}</span>`] as Opt), config.font, 'wrap')}
      ${row('colorMode', '正誤の色', 'クラシック＝正解は緑・不正解は赤。テーマ＝テーマのメイン色とエラー色。', [['classic', 'クラシック'], ['theme', 'テーマ']], config.colorMode)}

      <h3 id="sec-cursor">${icon('pointer')}カーソル</h3>
      <div class="set-row wide" data-key="cursorStyle"><div class="set-text"><h4>カーソルの形</h4><p>地図の上のマウスポインター。十字やドットにすると、小さな市町村もねらいやすい。「画像」は自分の画像（下でアップロード）。</p></div>
        <div class="cursor-grid">${CURSORS.map(([v, l]) => `<button class="opt cur-opt ${v === config.cursorStyle ? 'active' : ''}" aria-pressed="${v === config.cursorStyle}" data-v="${v}"><span class="cur-prev">${curPreview(v)}</span>${l}</button>`).join('')}</div></div>
      ${row('cursorColor', 'カーソルの色', 'テーマのメイン色・文字色、または好きな色。', [['main', 'メイン色'], ['text', '文字色']], config.cursorColor.startsWith('#') ? '' : config.cursorColor)}
      <div class="set-row"><div class="set-text"><h4>好きな色</h4><p>色を選ぶとカーソルがその色になる。</p></div><div class="set-opts"><input type="color" class="cur-color" value="${config.cursorColor.startsWith('#') ? config.cursorColor : cursorColor()}"></div></div>
      <div class="set-row" data-key="cursorSize"><div class="set-text"><h4>カーソルの大きさ</h4><p>描いたカーソルの大きさ（px）。</p></div>
        <div class="set-opts"><input type="range" class="cur-size" min="16" max="64" step="2" value="${config.cursorSize}"><span class="cur-size-val">${config.cursorSize}px</span></div></div>
      <div class="set-row"><div class="set-text"><h4>自分のカーソル画像</h4><p>PNG・SVG・GIF など。64px 以内に縮小して、このブラウザに保存する。矢印の画像なら「左上」を選ぶと先端でクリックできる。</p></div>
        <div class="set-opts col"><div class="cur-upload-row">
          <label class="opt cur-upload">${icon('upload')}画像を選ぶ<input type="file" accept="image/*" hidden></label>
          ${config.cursorImage ? `<img class="cur-img" src="${config.cursorImage}" alt="">` : '<span class="dim">未設定</span>'}
          ${config.cursorImage ? '<button class="opt cur-img-clear">消す</button>' : ''}</div></div></div>
      ${row('cursorHot', '画像のクリック位置', '自分の画像のどこでクリックするか。', [['center', '中心'], ['tip', '左上（矢印の先）']], config.cursorHot)}
      ${row('cursorScope', 'カーソルを使う場所', '地図の上だけ、またはサイト全体。', [['map', '地図だけ'], ['all', 'サイト全体']], config.cursorScope)}
      ${row('cursorLabel', '問題の表示位置', 'クリック・旗モードで、問題の地名がマウスについてくる位置。', [['right', '右'], ['below-right', '右下'], ['below', '下'], ['above', '上'], ['left', '左'], ['off', '表示しない']], config.cursorLabel)}
      <div class="cursor-test"><span>ここでカーソルを試す</span><span class="cursor-test-q">${CURSOR_TEST}</span></div>

      <h3 id="sec-game">${icon('map')}ゲーム</h3>
      ${row('fadeDelay', 'むずかしい：色が消えるまで', '答えた場所の塗りつぶしが消えるまでの時間。', [['800', '0.8秒'], ['1600', '1.6秒'], ['3000', '3秒'], ['5000', '5秒']], String(config.fadeDelay))}
      ${row('labelTime', '名前ラベルの表示時間', 'かんたんモードで塗った場所をクリックしたときなど。', [['900', '短い'], ['1400', '普通'], ['2400', '長い']], String(config.labelTime))}
      ${row('strikes', 'ミスできる回数', '間違えた場所は黄色に光って「そこじゃない！」。この回数まちがえると答えが表示される。1 回 = すぐ答えを表示。', [['1', '1 回'], ['3', '3 回'], ['5', '5 回']], String(config.strikes))}
      ${row('strictSuffix', '読み方の判定', 'ゆるい＝「とうきょう」でも「とうきょうと」でも正解。厳密＝「市・町・村・区・県」の読み（し／ちょう・まち／むら・そん）まで必要。', [['0', 'ゆるい'], ['1', '厳密']], config.strictSuffix ? '1' : '0')}
      ${row('showReadingOnAnswer', '回答後に読み方を表示', 'クリックモードでも答えのあとに読み方を表示する。', [['1', 'オン'], ['0', 'オフ']], config.showReadingOnAnswer ? '1' : '0')}
      ${row('smoothZoom', 'なめらかなズーム', 'ズームや移動をアニメーションする。', [['1', 'オン'], ['0', 'オフ']], config.smoothZoom ? '1' : '0')}

      <h3 id="sec-map">${icon('globe')}地図</h3>
      ${row('answerFocus', '答えにズーム', '答えたあと、その場所が真ん中に大きく来るようにゆっくり移動して、少ししたら元の位置に戻る。自分で地図を動かすとそこで止まる。ゲーム中は右下の ◎ ボタンでも切り替えられる。', [['off', 'オフ'], ['miss', 'まちがえた時だけ'], ['all', '毎回']], config.answerFocus)}
      ${row('quizCamera', '読みクイズの地図の動き', '「読みだけ」クイズで、出題された場所をどう見せるか。中央へ＝毎回その場所が真ん中に来るように動く（ズームは小さすぎる・大きすぎるときだけ変える）。固定＝最初の全体表示のまま動かず、小さすぎる・画面の外にある場所は右下のルーペで拡大する。', [['follow', '毎回中央へ'], ['fit', '固定＋ルーペ']], config.quizCamera)}
      ${row('mapLock', '地図を固定', 'ドラッグやホイールで地図が動かないようにする（ズームボタン・キーは使える）。ゲーム中は 🔒 ボタンか <kbd>l</kbd> キー。', [['0', 'オフ'], ['1', '固定']], config.mapLock ? '1' : '0')}
      ${row('okinawaInset', '沖縄を枠で表示（県クイズ）', '沖縄本島とそのまわりの島を拡大して、右下の枠に表示する（日本地図でよくある配置）。地図を大きく使えて、沖縄も押しやすい。ズームアウトすると本来の位置に戻る。', [['1', 'オン'], ['0', 'オフ']], config.okinawaInset ? '1' : '0')}
      ${row('waterZones', '島のまわりの海もクリック（県クイズ）', '長崎・鹿児島・沖縄の島のまわりの海をクリックしても、その県として答えられる。', [['1', 'オン'], ['0', 'オフ']], config.waterZones ? '1' : '0')}
      ${row('furigana', 'ふりがな', 'クリックモードの問題と自由探索の地名にふりがなをつける。ゲーム中は「ふ」ボタンか <kbd>f</kbd> キー。', [['1', 'オン'], ['0', 'オフ']], config.furigana ? '1' : '0')}

      <h3 id="sec-data">${icon('database')}データ</h3>
      ${backupSection()}

      <h3 id="sec-danger" class="danger">${icon('alert')}危険ゾーン</h3>
      <div class="danger-zone">
        <div class="set-row"><div class="set-text"><h4>自己ベストをリセット</h4><p>保存されたすべての記録を削除します。元に戻せません（先に上の「保存」でファイルに残しておけば、読み込みで戻せます）。</p></div><div class="set-opts"><button class="opt danger clear-pb">${icon('trash')}リセット</button></div></div>
        <div class="set-row"><div class="set-text"><h4>設定をリセット</h4><p>すべての設定を初期値に戻して、ページを再読み込みします。自己ベスト・覚えた・色分け・記憶メモはそのまま残ります。</p></div><div class="set-opts"><button class="opt danger reset-cfg">${icon('restart')}リセット</button></div></div>
      </div>
    `;
  }

  body.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const th = t.closest('.theme-btn') as HTMLElement | null;
    if (th) { setTheme(th.dataset.theme!); playClick(); render(th.closest('.set-row') as HTMLElement); return; }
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
    if (t.closest('.cur-img-clear')) { setConfig('cursorImage', ''); if (config.cursorStyle === 'image') setConfig('cursorStyle', 'default'); applyCursor(); render(); return; }
    if (t.closest('.clear-pb')) {
      void confirmDanger('自己ベストをリセットしますか？', '保存されたすべての記録が削除されます。この操作は元に戻せません。', '削除する')
        .then((yes) => { if (yes) { clearBests(); toast('自己ベストを削除しました'); } });
      return;
    }
    if (t.closest('.reset-cfg')) {
      void confirmDanger('設定をリセットしますか？', 'すべての設定が初期値に戻り、ページを再読み込みします。この操作は元に戻せません。', 'リセットする')
        .then((yes) => { if (yes) resetConfig(); });
      return;
    }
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
      case 'themeLook': void setThemeLook(v as Config['themeLook']); break;
      case 'fadeDelay': setConfig('fadeDelay', Number(v)); break;
      case 'labelTime': setConfig('labelTime', Number(v)); break;
      case 'strictSuffix': setConfig('strictSuffix', v === '1'); break;
      case 'strikes': setConfig('strikes', Number(v)); break;
      case 'showReadingOnAnswer': setConfig('showReadingOnAnswer', v === '1'); break;
      case 'smoothZoom': setConfig('smoothZoom', v === '1'); break;
      case 'autoSpeak': setConfig('autoSpeak', v === '1'); break;
      case 'ttsFallback': setConfig('ttsFallback', v === '1'); break;
      case 'browserVoice': setConfig('browserVoice', v === '1'); break;
      case 'cursorStyle':
        if (v === 'image' && !config.cursorImage) { toast('先に下の「画像を選ぶ」で画像をアップロードしてください'); return; }
        setConfig('cursorStyle', v as CursorStyle); applyCursor(); break;
      case 'cursorColor': setConfig('cursorColor', v); applyCursor(); break;
      case 'cursorHot': setConfig('cursorHot', v as Config['cursorHot']); applyCursor(); break;
      case 'cursorScope': setConfig('cursorScope', v as Config['cursorScope']); applyCursor(); break;
      case 'cursorLabel': setConfig('cursorLabel', v as Config['cursorLabel']); break;
      case 'answerFocus': setConfig('answerFocus', v as Config['answerFocus']); break;
      case 'mapLock': setConfig('mapLock', v === '1'); break;
      case 'quizCamera': setConfig('quizCamera', v as Config['quizCamera']); break;
      case 'okinawaInset': setConfig('okinawaInset', v === '1'); break;
      case 'waterZones': setConfig('waterZones', v === '1'); break;
      case 'furigana': setConfig('furigana', v === '1'); break;
    }
    playClick();
    render(rowEl);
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
  // try the cursor here, with the question name placed where the quiz puts it
  body.addEventListener('pointermove', (e) => {
    const q = body.querySelector('.cursor-test-q') as HTMLElement | null;
    if (!q) return;
    const box = (e.target as HTMLElement).closest('.cursor-test') as HTMLElement | null;
    if (!box || config.cursorLabel === 'off') { q.classList.remove('show'); return; }
    const r = box.getBoundingClientRect();
    q.style.transform = cursorTransform(e.clientX - r.left, e.clientY - r.top);
    q.classList.add('show');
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
    if (t.classList.contains('cur-size')) {
      setConfig('cursorSize', Number(t.value));
      body.querySelector('.cur-size-val')!.textContent = `${config.cursorSize}px`;
      applyCursor();
      body.querySelectorAll<HTMLElement>('.cur-opt').forEach((b) => (b.querySelector('.cur-prev')!.innerHTML = curPreview(b.dataset.v as CursorStyle)));
    }
    if (t.classList.contains('cur-color')) {
      setConfig('cursorColor', t.value);
      applyCursor();
      body.querySelectorAll<HTMLElement>('.cur-opt').forEach((b) => (b.querySelector('.cur-prev')!.innerHTML = curPreview(b.dataset.v as CursorStyle)));
      body.querySelectorAll('.set-row[data-key="cursorColor"] .opt').forEach((b) => b.classList.remove('active'));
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
    const file = (t as HTMLInputElement).files?.[0];
    if (t.closest('.cur-upload') && file) {
      imageToCursor(file)
        .then((data) => { setConfig('cursorImage', data); setConfig('cursorStyle', 'image'); applyCursor(); render(); toast('カーソル画像を設定しました'); })
        .catch((err) => toast(String(err.message ?? err)));
    }
  });
  bindBackup(body);
  el.querySelector<HTMLElement>('.set-nav')!.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('[data-sec]') as HTMLElement | null;
    if (!a) return;
    e.preventDefault();
    const head = body.querySelector<HTMLElement>(`#sec-${a.dataset.sec}`);
    head?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (head && e.detail === 0) { head.tabIndex = -1; head.focus({ preventScroll: true }); } // from the keyboard: tab goes on from here
  });

  render();
  const target = (arg as { row?: string } | undefined)?.row;
  if (target) requestAnimationFrame(() => { // (once the screen is on the page)
    const r = body.querySelector<HTMLElement>(`.set-row[data-key="${target}"]`);
    r?.scrollIntoView({ block: 'center' });
    r?.classList.add('pointed');
  });
  return {
    el,
    name: 'settings',
    onKey() { return document.activeElement?.classList.contains('theme-search') ? true : undefined; },
    destroy() { clearPreview(); },
  };
}
