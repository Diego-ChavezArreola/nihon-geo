// スーツ旅行 (Suit Travel, youtube.com/channel/UCuDdJRJ6qR-wGILbpq-FXCw) videos for each prefecture.
//   node scripts/fetch-videos.mjs            → public/data/videos.json  { prefCode: [{ id, title, length }] }
// The channel's own search is asked for the prefecture's name (and a few well-known places in it); titles are
// scored by how clearly they are about that prefecture: up to three embeddable videos per prefecture.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHANNEL = 'UCuDdJRJ6qR-wGILbpq-FXCw';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/meta.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Places whose name in a title means the video is about that prefecture. */
const ALIAS = {
  '01': ['札幌', '函館', '小樽', '旭川', '知床', '稚内', '釧路', '富良野', '道東', '道北'], '02': ['弘前', '八戸', '下北', '津軽', '十和田'],
  '03': ['盛岡', '平泉', '花巻', '三陸'], '04': ['仙台', '松島', '気仙沼'], '05': ['角館', '男鹿', '田沢湖', '乳頭温泉'],
  '06': ['銀山温泉', '蔵王', '米沢', '酒田', '山寺'], '07': ['会津', '郡山', 'いわき', '喜多方', '只見'], '08': ['水戸', '筑波', 'つくば', '大洗'],
  '09': ['日光', '宇都宮', '那須', '鬼怒川'], '10': ['草津', '高崎', '前橋', '伊香保', '尾瀬'], '11': ['川越', '秩父', '大宮', '長瀞'],
  '12': ['房総', '銚子', '成田', '館山', '鴨川'], '13': ['奥多摩', '伊豆諸島', '小笠原', '八丈島', '新宿', '渋谷', '浅草', '23区'],
  '14': ['横浜', '鎌倉', '箱根', '江ノ島', '湘南', '小田原', '三浦'], '15': ['佐渡', '越後', '上越', '妙高'], '16': ['黒部', '立山', '宇奈月', '五箇山', '高岡'],
  '17': ['金沢', '能登', '輪島', '加賀'], '18': ['東尋坊', '永平寺', '敦賀', '若狭', '芦原'], '19': ['甲府', '富士五湖', '河口湖', '甲州'],
  '20': ['信州', '松本', '軽井沢', '上高地', '善光寺', '白馬', '木曽'], '21': ['飛騨', '高山', '白川郷', '下呂', '郡上'], '22': ['伊豆', '熱海', '浜松', '浜名湖', '大井川'],
  '23': ['名古屋', '知多', '犬山', '豊橋'], '24': ['伊勢', '鳥羽', '志摩', '熊野古道'], '25': ['琵琶湖', '彦根', '近江'],
  '26': ['嵐山', '天橋立', '宇治', '舞鶴'], '27': ['大阪', '難波', '道頓堀', '堺', '梅田'], '28': ['神戸', '姫路', '淡路', '城崎', '有馬'],
  '29': ['吉野', '明日香', '東大寺'], '30': ['熊野', '白浜', '高野山', '那智'], '31': ['鳥取砂丘', '砂丘', '米子', '大山', '倉吉'],
  '32': ['出雲', '松江', '石見', '隠岐'], '33': ['倉敷', '後楽園'], '34': ['宮島', '尾道', '呉', 'しまなみ'], '35': ['下関', '萩', '秋芳洞', '角島', '岩国'],
  '36': ['鳴門', '祖谷', '大歩危'], '37': ['讃岐', '高松', '小豆島', '琴平', 'こんぴら', '直島'], '38': ['松山', '道後', '宇和島', 'しまなみ'],
  '39': ['四万十', '足摺', '室戸', '桂浜'], '40': ['博多', '北九州', '小倉', '門司', '太宰府', '柳川'], '41': ['唐津', '嬉野', '有田', '武雄'],
  '42': ['佐世保', '五島', '対馬', '壱岐', '軍艦島', '雲仙', 'ハウステンボス'], '43': ['阿蘇', '天草', '黒川温泉', '人吉'],
  '44': ['別府', '湯布院', '由布院', '国東'], '45': ['高千穂', '日南', '椎葉'], '46': ['屋久島', '奄美', '桜島', '種子島', '指宿', '与論', '徳之島'],
  '47': ['那覇', '石垣', '宮古島', '与那国', '西表', '竹富', '首里', '八重山', '久米島'],
};

async function channelSearch(q, attempt = 0) {
  const url = `https://www.youtube.com/channel/${CHANNEL}/search?hl=ja&gl=JP&query=${encodeURIComponent(q)}`;
  const html = await (await fetch(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'ja-JP,ja;q=0.9' } })).text();
  const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!m) {
    if (attempt < 3) { await sleep(5000 * (attempt + 1)); return channelSearch(q, attempt + 1); }
    console.warn('no results page for', q);
    return [];
  }
  const vids = [];
  (function walk(o) {
    if (!o || typeof o !== 'object') return;
    if (o.videoRenderer) vids.push(o.videoRenderer);
    for (const v of Object.values(o)) walk(v);
  })(JSON.parse(m[1]));
  return vids.map((v) => ({
    id: v.videoId,
    title: v.title?.runs?.map((r) => r.text).join('') ?? '',
    length: v.lengthText?.simpleText ?? '',
    ago: v.publishedTimeText?.simpleText ?? '',
  }));
}

const secs = (len) => len.split(':').map(Number).reduce((a, b) => a * 60 + b, 0);
const years = (ago) => { const m = ago.match(/(\d+)\s*年前/); return m ? Number(m[1]) : 0; };
const bases = meta.prefectures.map((p) => [p.code, p.name, p.name.replace(/[都府県]$/, '')]);

function score(code, name, base, v) {
  const t = v.title;
  let s = 0;
  if (t.includes(name)) s += 4;
  else if (t.includes(base)) s += 3;
  if ((ALIAS[code] ?? []).some((a) => t.includes(a))) s += 2;
  if (!s) return 0;
  // roundups of many prefectures, or trips that only pass through, are less about this one
  const others = bases.filter(([c, n, b]) => c !== code && (t.includes(n) || t.includes(b))).length;
  s -= others * 1.2;
  if (t.match(new RegExp(`【[^】]*(${[base, ...(ALIAS[code] ?? [])].join('|')})[^】]*】`))) s += 1; // the place is the title's topic
  if (/日本一周|縦断|往復切符|きっぷの旅/.test(t)) s -= 1.5; // long series episodes: a stop along the way
  // reviews of a train / ship / plane / hotel are about the ride or the room, not the prefecture
  if (/乗ってみた|客室|個室|スイート|エコノミー|ビジネスクラス|ガラガラ便|ホテルに泊|に泊まってみた|ビジネスホテル|ベストホテル/.test(t)) s -= 2.5;
  if (/→(ハワイ|ニューヨーク|グアム|台湾|ソウル|釜山|上海|香港)|国際線|客船|海外旅行(?!気分)/.test(t)) s -= 4; // going abroad from here
  s -= Math.min(years(v.ago), 8) * 0.15; // newer videos first, all else equal
  return s;
}

const out = {};
for (const [code, name, base] of bases) {
  const seen = new Map();
  for (const q of [base, ...(ALIAS[code] ?? []).slice(0, 2)]) {
    for (const v of await channelSearch(q)) if (!seen.has(v.id)) seen.set(v.id, v);
    await sleep(700);
  }
  const ranked = [...seen.values()]
    .filter((v) => v.length && secs(v.length) >= 180) // no Shorts
    .map((v) => ({ v, s: score(code, name, base, v) }))
    .filter((x) => x.s >= 2)
    .sort((a, b) => b.s - a.s);
  const keep = [];
  for (const { v } of ranked) {
    if (keep.length >= 3) break;
    const ok = await fetch(`https://www.youtube.com/oembed?format=json&url=https://www.youtube.com/watch?v=${v.id}`);
    if (!ok.ok) continue; // not embeddable
    keep.push({ id: v.id, title: v.title, length: v.length });
  }
  if (keep.length) out[code] = keep;
  console.log(code, name, keep.length ? keep.map((k) => k.title.slice(0, 40)).join(' / ') : '— none');
}
fs.writeFileSync(path.join(ROOT, 'public/data/videos.json'), JSON.stringify(out));
console.log(`videos for ${Object.keys(out).length}/47 prefectures`);
