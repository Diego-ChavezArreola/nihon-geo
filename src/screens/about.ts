import { h, type Screen } from '../ui';
import { icon } from '../icons';

export function aboutScreen(): Screen {
  const el = h(`<section class="about">
    <h2>日本<span>geo</span> について</h2>
    <p class="lead">日本の都道府県・市区町村・ランドマークを、地図の上で記憶だけで答えるゲーム。デザインとサウンドは <a href="https://github.com/monkeytypegame/monkeytype" target="_blank" rel="noopener">monkeytype</a> から大きな影響を受けています。</p>
    <div class="about-grid">
      <div><h4>${icon('mouse')}遊び方</h4>
        <ul>
          <li><b>クリック</b>：表示された名前の場所を地図でクリック。</li>
          <li><b>読み方</b>：地図で場所を選び、読み方をローマ字で入力して <kbd>enter</kbd>。ひらがなへは自前で変換するので、IME の予測変換には頼れません。</li>
          <li><b>読みだけ</b>：地名が出たら読み方を入力するだけ。地図はクリックしない（場所は地図にハイライトされる）。</li>
          <li><b>かんたん</b>：答えた場所は緑・赤で塗られたまま。塗った場所をクリックすると名前が見える。</li>
          <li><b>むずかしい</b>：塗りつぶしは少しで消える。</li>
          <li><b>学習</b>：テストなしで自由に見て覚えるモード（自由探索でも <kbd>l</kbd> で切り替え）。左の学習リストか地図で好きな場所を開き、カードの記憶メモ（お絵かき・形／旗／写真のスタンプ・メモ）で覚え方を残す。覚えたらチェック（<kbd>enter</kbd> で覚えた→次、<kbd>↑</kbd><kbd>↓</kbd> で前後）、仕上げにリストからテスト。</li>
          <li><b>自由探索</b>：都道府県・市区町村の境界を切り替えて、クリックで名前や解説、ランドマークを見る。</li>
        </ul></div>
      <div><h4>${icon('keyboard')}ショートカット</h4>
        <ul>
          <li><kbd>esc</kbd> コマンドライン（テーマ・音・フォント変更など）</li>
          <li><kbd>tab</kbd> リスタート（テスト中と結果画面）。ほかの画面では次のボタンへ移動</li>
          <li><kbd>shift</kbd>+<kbd>enter</kbd> スキップ</li>
          <li><kbd>+</kbd> <kbd>-</kbd> <kbd>0</kbd> ズーム（クリックモード）</li>
          <li><kbd>1</kbd>〜<kbd>4</kbd> ホームでモード選択</li>
        </ul></div>
      <div><h4>${icon('map')}データ</h4>
        <ul>
          <li>境界：国土交通省「国土数値情報（行政区域データ）」N03 2026年1月1日版（ランベルト正角円錐図法・全国約100m／拡大時約15m精度）</li>
          <li>読み方：総務省「全国地方公共団体コード」</li>
          <li>海底地形・周りの国の海岸線：GEBCO Compilation Group (2026) GEBCO 2026 Grid（GEBCO の利用条件に従い出典表示）</li>
          <li>鉄道・新幹線：国土交通省「国土数値情報（鉄道データ）」N02 2025年版（CC BY 4.0）を加工して作成</li>
          <li>山・各県の最高地点：国土地理院「日本の主な山岳標高」「都道府県の最高地点」（公共データ利用規約 PDL1.0）を加工して作成</li>
          <li>活火山・常時観測火山：気象庁「日本の活火山表」（公共データ利用規約 PDL1.0）を加工して作成</li>
          <li>人口・人口密度・人口の増減：総務省統計局「令和7年国勢調査 人口等基本集計」（e-Stat）を加工して作成</li>
          <li>コンビニ店舗数：セブン‐イレブン（2026年11月末）・ファミリーマート（2026年10月31日）・ローソン（2026年2月末）・セコマ（2026年9月末）各社の公表値</li>
          <li>解説・写真・座標（市区町村・ランドマーク・山・火山・新幹線の駅と路線）：Wikipedia 日本語版 / Wikimedia Commons / Wikidata（CC BY-SA）</li>
          <li>動画：YouTube（各ランドマークの日本語動画）</li>
          <li>発音：NHK・JapanesePod101・新明解・Forvo のネイティブ録音（1,487 地点）。録音のない地名は音声合成でひらがなの読みを再生</li>
        </ul></div>
      <div><h4>${icon('volume')}クレジット</h4>
        <ul>
          <li>テーマ・クリック音・エラー音：monkeytype（GPL-3.0）</li>
          <li>アイコン：Lucide（ISC）</li>
          <li>フォント：Lexend Deca, Roboto Mono, Zen Kaku Gothic New ほか（OFL）</li>
          <li>ローマ字変換：WanaKana（MIT）</li>
        </ul></div>
    </div>
  </section>`);
  return { el, name: 'about' };
}
