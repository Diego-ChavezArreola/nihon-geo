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
  if (!config.ttsFallback || !('speechSynthesis' in window) || !kana) return false;
  if (voice === undefined) voice = pickVoice();
  const u = new SpeechSynthesisUtterance(kana);
  u.lang = 'ja-JP';
  u.rate = 0.9;
  u.volume = Math.min(1, config.voiceVolume);
  if (voice) u.voice = voice;
  speechSynthesis.speak(u);
  return true;
}

/** Play the pronunciation of a place. `key` = prefecture / municipality code or "lm:<landmark id>". */
export function speak(key: string, kana: string): void {
  stopVoice();
  if (config.voiceVolume <= 0) return;
  const file = db.audio[key];
  if (file) {
    const a = new Audio('audio/' + file);
    a.volume = Math.min(1, config.voiceVolume);
    current = a;
    a.play().catch(() => tts(kana));
    return;
  }
  tts(kana);
}
