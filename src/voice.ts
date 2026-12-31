// Pronunciation playback: recordings from the local audio server (NHK / JapanesePod101 / Forvo …) when available,
// otherwise Japanese TTS reading the hiragana (so the reading is always the correct one).
import { db } from './data';
import { config } from './config';

let current: HTMLAudioElement | null = null;
let voice: SpeechSynthesisVoice | null | undefined;

function pickVoice(): SpeechSynthesisVoice | null {
  if (!('speechSynthesis' in window)) return null;
  const vs = speechSynthesis.getVoices().filter((v) => /^ja(-|_|$)/i.test(v.lang));
  if (!vs.length) return null;
  const pref = [/nanami/i, /google/i, /keita/i, /haruka/i, /ayumi/i, /kyoko/i, /otoya/i];
  for (const re of pref) {
    const v = vs.find((x) => re.test(x.name));
    if (v) return v;
  }
  return vs[0];
}
if ('speechSynthesis' in window) {
  speechSynthesis.addEventListener?.('voiceschanged', () => (voice = pickVoice()));
}

export function audioKey(id: string): string {
  return db.landmarks.some((l) => l.id === id) ? 'lm:' + id : id;
}
export function hasRecording(key: string): boolean {
  return !!db.audio[key];
}

export function stopVoice(): void {
  current?.pause();
  current = null;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}

function tts(kana: string): boolean {
  if (!config.ttsFallback || !config.browserVoice || !('speechSynthesis' in window) || !kana) return false;
  if (voice === undefined) voice = pickVoice();
  const u = new SpeechSynthesisUtterance(kana);
  u.lang = 'ja-JP';
  u.rate = 0.9;
  u.volume = Math.min(1, config.voiceVolume);
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
  return true;
}

// ---------------------------------------------------------------- your own audio server
// Yomitan's audio-source format: GET <url with {term} and {reading}> → { audioSources: [{ name, url }] }.
// Each place is asked only once per source URL; the answer (a clip URL, or "none") is remembered in this browser.
const SRC_KEY = 'nihongeo-audio-src';
let srcCache: Record<string, string> = (() => { try { return JSON.parse(localStorage.getItem(SRC_KEY) || '{}'); } catch { return {}; } })();
const saveSrc = () => { try { localStorage.setItem(SRC_KEY, JSON.stringify(srcCache)); } catch { /* full */ } };
export function clearSourceCache(): void { srcCache = {}; localStorage.removeItem(SRC_KEY); }

/** Names to look up for a place, each with its reading (a ward: 札幌市中央区, then 中央区). */
function termsFor(key: string, kana: string): [string, string][] {
  if (key.startsWith('lm:')) { const l = db.landmarks.find((x) => x.id === key.slice(3)); return l ? [[l.name, l.kana]] : []; }
  const p = db.prefByCode.get(key);
  if (p) return [[p.name, p.kana]];
  const m = db.muniByCode.get(key);
  if (!m) return [];
  return m.type === 'ward' ? [[m.display, kana], [m.name, m.kana]] : [[m.name, m.kana]];
}

/** Ask the configured server for a clip. Throws when the server can't be read (offline, CORS). */
export async function lookupSource(url: string, term: string, reading: string): Promise<string | null> {
  const u = url.replace('{term}', encodeURIComponent(term)).replace('{reading}', encodeURIComponent(reading));
  const r = await fetch(u);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  const s = (j.audioSources ?? []).find((a: { name?: string; url?: string }) => a.url && !/tts/i.test(a.name ?? '') && !/\/tts\?/.test(a.url));
  return s?.url ?? null;
}

async function fromSource(key: string, kana: string): Promise<string | null> {
  const src = config.audioSource.trim();
  if (!src) return null;
  const ck = src + '|' + key;
  if (ck in srcCache) return srcCache[ck] || null;
  for (const [term, reading] of termsFor(key, kana)) {
    const url = await lookupSource(src, term, reading).catch(() => undefined);
    if (url === undefined) return null; // server unreachable: don't remember, try again next time
    if (url) { srcCache[ck] = url; saveSrc(); return url; }
  }
  srcCache[ck] = '';
  saveSrc();
  return null;
}

let ticket = 0;
function play(src: string, kana: string): void {
  const a = new Audio(src);
  a.volume = Math.min(1, config.voiceVolume);
  current = a;
  // stopping a clip that is still loading also rejects play(); only a clip that is still wanted falls back
  a.play().catch(() => { if (current === a) tts(kana); });
}

/** Synthesized voice when there is no recording: the bundled high-quality TTS clip (accent from a dictionary
 *  where one lists the place), else the browser's own Japanese voice reading the kana. */
function synth(key: string, kana: string): void {
  const clip = db.tts[key];
  if (clip && config.ttsFallback) play('tts/' + clip, kana);
  else tts(kana);
}

/** Play the pronunciation of a place. `key` = prefecture / municipality code or "lm:<landmark id>".
 *  Order: bundled recording → your own audio server → bundled TTS clip → browser TTS of the kana. */
export function speak(key: string, kana: string): void {
  stopVoice();
  const t = ++ticket;
  if (config.voiceVolume <= 0) return;
  const file = db.audio[key];
  if (file) return play('audio/' + file, kana);
  if (!config.audioSource.trim()) { synth(key, kana); return; }
  void fromSource(key, kana).then((url) => {
    if (t !== ticket) return; // another place was played meanwhile
    if (url) play(url, kana);
    else synth(key, kana);
  });
}
