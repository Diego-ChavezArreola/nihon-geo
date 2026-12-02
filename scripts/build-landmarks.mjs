// Projects landmark coordinates with the map projection, finds the containing municipality
// (point-in-polygon against N03) and writes public/data/landmarks.json.
// Usage: node scripts/build-landmarks.mjs <work dir>
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LANDMARKS } from './landmarks.list.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = process.argv[2];
const PROJ = '+proj=lcc +lat_1=30 +lat_2=42 +lat_0=36 +lon_0=137 +datum=WGS84 +units=m +no_defs';
const raw = JSON.parse(fs.readFileSync(path.join(work, 'landmarks.raw.json'), 'utf8'));
const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/meta.json'), 'utf8'));
const muniByCode = new Map(meta.municipalities.map((m) => [m.code, m]));

// Points that sit just offshore (straits, rocks, island groups) – nearest municipality by hand.
const OFFSHORE = {
  naruto: '36202', meotoiwa: '24211', ogasawara: '13421', matsushima: '04401', shirahige: '25212', kokyo: '13101',
  'akashi-bridge': '28108', itsukushima: '34213', tsunoshima: '35201', katsurahama: '39201', tojinbo: '18210',
};

// Landmarks that straddle a border.
const PLACE = { fujisan: '静岡県・山梨県（県境）' };

const ids = LANDMARKS.map((l) => l[0]).filter((id) => raw[id]?.lat != null);
const fc = {
  type: 'FeatureCollection',
  features: ids.map((id) => ({ type: 'Feature', properties: { id }, geometry: { type: 'Point', coordinates: [raw[id].lon, raw[id].lat] } })),
};
const inFile = path.join(work, 'lm_points.json');
const outFile = path.join(work, 'lm_points_proj.json');
fs.writeFileSync(inFile, JSON.stringify(fc));
execFileSync(process.execPath, [
  '--max-old-space-size=8000', path.join(ROOT, 'node_modules/mapshaper/bin/mapshaper'),
  '-i', inFile, '-proj', 'match=' + path.join(work, 'muni_proj.prj'), '-join', path.join(work, 'muni_proj.shp'), 'encoding=utf8', 'fields=code',
  '-o', outFile, 'format=geojson', 'precision=0.1',
], { stdio: 'inherit' });
const proj = JSON.parse(fs.readFileSync(outFile, 'utf8'));

const out = [];
for (const f of proj.features) {
  const r = raw[f.properties.id];
  let code = f.properties.code || OFFSHORE[r.id];
  if (!code) { console.warn('NO MUNICIPALITY (offshore?)', r.id, r.lat, r.lon); continue; }
  const m = muniByCode.get(code);
  const pref = meta.prefectures.find((p) => p.code === code.slice(0, 2));
  out.push({
    id: r.id, name: r.name, kana: r.kana, alt: r.alt,
    x: f.geometry.coordinates[0], y: f.geometry.coordinates[1], lat: r.lat, lon: r.lon,
    pref: pref.code, muni: code, place: PLACE[r.id] ?? pref.name + (m ? (m.city ? m.city + m.name : m.name) : ''),
    summary: r.summary, image: r.image, imageName: r.imageName,
    wikiTitle: r.wikiTitle, wikiUrl: r.wikiUrl, video: r.video || null,
  });
}
fs.writeFileSync(path.join(ROOT, 'public/data/landmarks.json'), JSON.stringify(out));
console.log('landmarks', out.length, 'prefectures covered', new Set(out.map((l) => l.pref)).size, 'videos', out.filter((l) => l.video).length);
