import fs from 'node:fs';
import { decodeClip } from './tts-audio.mjs';

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const data = 'public/data/';
const meta = read(data + 'meta.json');
const keys = [
  ...[...meta.prefectures, ...meta.municipalities, ...meta.designatedCities].map(x => x.code),
  ...read(data + 'landmarks.json').map(x => 'lm:' + x.id),
];
const index = read(data + 'tts.json');
const pitch = read('scripts/tts-pitch.json');
const gainFile = data + 'tts-gain.json';
const gains = {};
const missing = [], errors = [], levels = [], adjusted = [];
let peak = 0;
for (const key of keys) {
  const file = index[key];
  if (!file) { missing.push(key); continue; }
  try {
    if (file !== key.replace(':', '-') + '.mp3') throw new Error('unexpected filename');
    if (typeof pitch[key]?.p !== 'string') throw new Error('missing pitch metadata');
    const stats = await decodeClip(fs.readFileSync('public/tts/' + file));
    gains[key] = stats.gain;
    levels.push(stats.rms);
    adjusted.push(stats.rms * stats.gain);
    peak = Math.max(peak, stats.peak * stats.gain);
  } catch (e) { errors.push(key + ': ' + e.message); }
}
const expected = new Set(keys);
if (expected.size !== keys.length) errors.push('Duplicate place keys');
for (const key of Object.keys(index)) if (!expected.has(key)) errors.push('Unknown key ' + key);
const filenames = new Set(Object.values(index));
for (const file of fs.readdirSync('public/tts')) if (!filenames.has(file)) errors.push('Unindexed file ' + file);
if (missing.length) errors.push(`${missing.length} missing pronunciations, including ${missing.slice(-5).join(', ')}`);
const range = xs => [Math.min(...xs), Math.max(...xs)].map(x => x.toFixed(4)).join('–');
console.log(`${levels.length}/${keys.length} clips decoded. Active RMS ${range(levels)} → ${range(adjusted)}. Adjusted peak ${peak.toFixed(4)}.`);
if (!errors.length && process.argv.includes('--write')) {
  fs.writeFileSync(gainFile, JSON.stringify(gains, null, 2) + '\n');
} else if (!fs.existsSync(gainFile) || JSON.stringify(read(gainFile)) !== JSON.stringify(gains)) {
  errors.push('Playback levels need updating. Run npm run check:audio -- --write after resolving clip errors.');
}
if (errors.length) {
  console.error(errors.slice(0, 12).join('\n'));
  process.exitCode = 1;
}
