// Builds public/data/meta.json: prefectures + municipalities with hiragana readings.
// Usage: node scripts/build-data.mjs <work dir with muni_attrs.csv> <総務省 code xlsx>
// Readings: 総務省「全国地方公共団体コード」 https://www.soumu.go.jp/denshijiti/code.html
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const XLSX = require('xlsx');

const [work, xlsxPath] = process.argv.slice(2);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const toHira = (s) =>
  (s || '')
    .normalize('NFKC')
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s/g, '');

function parseCsv(text) {
  const lines = text.replace(/^﻿/, '').trim().split(/\r?\n/);
  const head = lines[0].split(',');
  return lines.slice(1).map((l) => {
    const v = l.split(',');
    return Object.fromEntries(head.map((h, i) => [h, (v[i] ?? '').trim()]));
  });
}

const attrs = parseCsv(fs.readFileSync(path.join(work, 'muni_attrs.csv'), 'utf8'));
const wb = XLSX.readFile(xlsxPath);
const [s1, s2] = wb.SheetNames.map((n) => XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1 }).slice(1));

const kana = new Map(); // 5-digit code -> {name, kana}
for (const r of [...s1, ...s2]) {
  if (!r[0]) continue;
  const code = String(r[0]).padStart(6, '0').slice(0, 5);
  kana.set(code, { pref: r[1], name: r[2] || null, prefKana: toHira(r[3]), kana: toHira(r[4]) });
}

const REGIONS = [
  ['北海道', ['01']],
  ['東北', ['02', '03', '04', '05', '06', '07']],
  ['関東', ['08', '09', '10', '11', '12', '13', '14']],
  ['中部', ['15', '16', '17', '18', '19', '20', '21', '22', '23']],
  ['近畿', ['24', '25', '26', '27', '28', '29', '30']],
  ['中国', ['31', '32', '33', '34', '35']],
  ['四国', ['36', '37', '38', '39']],
  ['九州・沖縄', ['40', '41', '42', '43', '44', '45', '46', '47']],
];
const regionOf = Object.fromEntries(REGIONS.flatMap(([r, cs]) => cs.map((c) => [c, r])));

const prefectures = [];
for (let i = 1; i <= 47; i++) {
  const pc = String(i).padStart(2, '0');
  const k = kana.get(pc + '000');
  const name = k.pref;
  const suffix = name.endsWith('都') ? 'と' : name.endsWith('府') ? 'ふ' : name.endsWith('県') ? 'けん' : '';
  prefectures.push({
    code: pc,
    name,
    kana: k.prefKana,
    base: name === '北海道' ? name : name.slice(0, -1),
    baseKana: suffix ? k.prefKana.slice(0, -suffix.length) : k.prefKana,
    region: regionOf[pc],
  });
}

// Northern territories villages (北方領土) – part of 北海道 in N03 and the code list.
const NT = new Set(['01695', '01696', '01697', '01698', '01699', '01700']);

const SUFFIX = { 市: ['し'], 区: ['く'], 町: ['ちょう', 'まち'], 村: ['むら', 'そん'] };
function splitSuffix(name, reading) {
  const s = name.slice(-1);
  for (const k of SUFFIX[s] || []) if (reading.endsWith(k)) return [reading.slice(0, -k.length), k];
  return [reading, ''];
}

const municipalities = [];
const designated = new Map(); // pref+city -> designated city record
const missing = [];
for (const a of attrs) {
  if (!a.code || a.city === '所属未定地') continue;
  const pc = a.code.slice(0, 2);
  const k = kana.get(a.code);
  if (a.ward) {
    // 政令指定都市の区
    const full = k?.kana ?? '';
    const key = pc + a.city;
    let d = designated.get(key);
    if (!d) {
      const cityRow = [...kana.entries()].find(([c, v]) => c.startsWith(pc) && v.name === a.city);
      d = { code: cityRow?.[0], name: a.city, kana: cityRow?.[1].kana ?? '', pref: pc, wards: [] };
      designated.set(key, d);
    }
    const wardKana = full.startsWith(d.kana) ? full.slice(d.kana.length) : full;
    if (!k) missing.push(a);
    const [base, suf] = splitSuffix(a.ward, wardKana);
    municipalities.push({
      code: a.code, pref: pc, type: 'ward', name: a.ward, display: a.city + a.ward,
      kana: wardKana, base: a.ward.slice(0, -1), baseKana: base, suffixKana: suf,
      city: d.name, cityKana: d.kana, cityCode: d.code, sub: a.sub || undefined,
    });
    d.wards.push(a.code);
  } else {
    if (!k) missing.push(a);
    const reading = k?.kana ?? '';
    const [base, suf] = splitSuffix(a.city, reading);
    const type = a.city.endsWith('市') ? 'city' : a.city.endsWith('区') ? 'special' : a.city.endsWith('町') ? 'town' : 'village';
    municipalities.push({
      code: a.code, pref: pc, type, name: a.city, display: a.city, kana: reading,
      base: a.city.slice(0, -1), baseKana: base, suffixKana: suf,
      gun: a.gun || undefined, sub: a.sub || undefined, nt: NT.has(a.code) || undefined,
    });
  }
}
const designatedCities = [...designated.values()].map((d) => {
  const [base, suf] = splitSuffix(d.name, d.kana);
  return { ...d, type: 'designated', display: d.name, base: d.name.slice(0, -1), baseKana: base, suffixKana: suf };
});

if (missing.length) console.warn('No reading for:', missing.map((m) => m.code + m.city + m.ward));
const empty = municipalities.filter((m) => !m.kana);
if (empty.length) console.warn('Empty kana:', empty.map((m) => m.code + m.display));

// The code list writes small kana as big ones (ちやたん). These were checked against Wikidata (P1814).
const KANA_FIX = {
  '06428': 'しょうないまち', '10421': 'なかのじょうまち', '11206': 'ぎょうだし', '11211': 'ほんじょうし', '11216': 'はにゅうし',
  '12403': 'くじゅうくりまち', '12443': 'おんじゅくまち', '12463': 'きょなんまち', '25383': 'りゅうおうちょう', '27229': 'しじょうなわてし',
  '29424': 'こうりょうちょう', '33208': 'そうじゃし', '33586': 'しんじょうそん', '47326': 'ちゃたんちょう',
};
for (const m of municipalities) {
  const k = KANA_FIX[m.code];
  if (k && k.endsWith(m.suffixKana)) { m.kana = k; m.baseKana = k.slice(0, k.length - m.suffixKana.length); }
}

municipalities.sort((a, b) => a.code.localeCompare(b.code));
const out = { source: 'MLIT N03 2026-01-01 / 総務省 全国地方公共団体コード', prefectures, regions: REGIONS, municipalities, designatedCities };
fs.writeFileSync(path.join(ROOT, 'public/data/meta.json'), JSON.stringify(out));
console.log('prefectures', prefectures.length, 'municipalities', municipalities.length,
  'wards', municipalities.filter((m) => m.type === 'ward').length, 'designated', designatedCities.length,
  'NT', municipalities.filter((m) => m.nt).length);
