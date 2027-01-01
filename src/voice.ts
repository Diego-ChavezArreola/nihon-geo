// Public pronunciations use pre-generated clips. The device voice requires explicit opt-in.
import { db } from './data.ts';
import { config } from './config.ts';

let current: HTMLAudioElement | null = null;
let ticket = 0;
let utterance: SpeechSynthesisUtterance | null = null;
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
  ticket++; // also invalidate any pending custom-server lookup
  current?.pause();
  current = null;
  if (utterance) {
    utterance = null;
    speechSynthesis.cancel();
  }
}

function browserVoice(kana: string): void {
  if (!config.browserVoiceOptIn || !config.ttsFallback || config.voiceVolume <= 0 || !('speechSynthesis' in window) || !kana) return;
  if (voice === undefined) voice = pickVoice();
  const u = new SpeechSynthesisUtterance(kana);
  u.lang = 'ja-JP';
  u.rate = 0.9;
  u.volume = Math.min(1, config.voiceVolume);
  if (voice) u.voice = voice;
  utterance = u;
  u.onend = u.onerror = () => { if (utterance === u) utterance = null; };
  speechSynthesis.speak(u);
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

function play(src: string, gain: number, fallback: () => void): void {
  const a = new Audio(src);
  a.volume = Math.min(1, config.voiceVolume) * gain;
  current = a;
  const failed = () => {
    // A media error and a rejected play() can both fire for one failure.
    if (current !== a) return;
    current = null;
    fallback();
  };
  a.onerror = failed;
  a.onended = () => { if (current === a) current = null; };
  void a.play().catch(failed);
}

function synth(key: string, kana: string): void {
  if (!config.ttsFallback || config.voiceVolume <= 0) return;
  const clip = db.tts[key];
  if (!clip) return browserVoice(kana);
  const gain = db.ttsGain[key];
  // A missing level file should never cause a sudden jump to full volume.
  play('tts/' + clip, gain > 0 && gain <= 1 ? gain : 0.4, () => browserVoice(kana));
}

/** Play the pronunciation of a place. `key` = prefecture / municipality code or "lm:<landmark id>".
 *  Order: local recording → custom server → bundled clip → optional browser voice. */
export function speak(key: string, kana: string): void {
  stopVoice();
  const t = ticket;
  if (config.voiceVolume <= 0) return;
  const file = db.audio[key];
  if (file) return play('audio/' + file, 1, () => synth(key, kana));
  if (!config.audioSource.trim()) { synth(key, kana); return; }
  void fromSource(key, kana).then((url) => {
    if (t !== ticket || config.voiceVolume <= 0) return;
    if (url) play(url, 1, () => synth(key, kana));
    else synth(key, kana);
  });
}
