// Romaji → hiragana input that never touches the OS IME (so predictive conversion can't help you).
// Keys are read from KeyboardEvent.code when an IME is active, and the text is converted ourselves.
import { toHiragana, toRomaji, isHiragana } from 'wanakana';

const VOWEL: Record<string, string> = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お' };

export function normalizeReading(s: string): string {
  // katakana → hiragana by code point (keeps ー), then ー → the preceding vowel (たわー = たわあ)
  const hira = s
    .normalize('NFKC')
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
  return toHiragana(hira, { passRomaji: false })
    .replace(/(.)ー/g, (_m, p: string) => p + (VOWEL[toRomaji(p).slice(-1)] ?? ''))
    .replace(/[\s・･、。.,ー]/g, '')
    .replace(/ぢ/g, 'じ')
    .replace(/づ/g, 'ず')
    .replace(/ゐ/g, 'い')
    .replace(/ゑ/g, 'え');
}

/** Finalise a buffer: trailing "n" → ん, drop leftover latin letters. */
export function finalize(buffer: string): string {
  return toHiragana(buffer).replace(/[a-zA-Z']/g, '');
}

const CODE_MAP: Record<string, string> = { Minus: '-', Quote: "'", Space: ' ' };

/** Returns the latin char for a key event, or null. Works even if the Japanese IME is switched on. */
export function keyChar(e: KeyboardEvent): string | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  let k = e.key;
  if (k === 'Process' || k === 'Unidentified' || e.isComposing) {
    if (/^Key[A-Z]$/.test(e.code)) k = e.code.slice(3).toLowerCase();
    else k = CODE_MAP[e.code] ?? '';
  }
  if (k.length !== 1) return null;
  k = k.normalize('NFKC').toLowerCase();
  if (/^[a-z'\-]$/.test(k)) return k;
  if (isHiragana(k)) return k;
  return null;
}

export class KanaBuffer {
  value = '';
  push(ch: string): void {
    this.value = toHiragana(this.value + ch, { IMEMode: true });
  }
  backspace(word = false): void {
    if (word) this.value = '';
    else this.value = Array.from(this.value).slice(0, -1).join('');
  }
  clear(): void {
    this.value = '';
  }
  get final(): string {
    return finalize(this.value);
  }
}
