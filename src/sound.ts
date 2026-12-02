// Sound engine. Click/error samples come from monkeytype (GPL-3.0); synth sounds are generated with Web Audio.
import { config } from './config';

export const CLICK_SOUNDS: Record<string, { name: string; files?: number; osc?: OscillatorType; scale?: string[] }> = {
  '1': { name: 'click', files: 3 },
  '2': { name: 'beep', files: 3 },
  '3': { name: 'pop', files: 3 },
  '4': { name: 'nk creams', files: 6 },
  '5': { name: 'typewriter', files: 6 },
  '6': { name: 'osu', files: 3 },
  '7': { name: 'hitmarker', files: 3 },
  '8': { name: 'sine', osc: 'sine' },
  '9': { name: 'sawtooth', osc: 'sawtooth' },
  '10': { name: 'square', osc: 'square' },
  '11': { name: 'triangle', osc: 'triangle' },
  '12': { name: 'pentatonic', scale: ['C', 'D', 'E', 'G', 'A'] },
  '13': { name: 'wholetone', scale: ['C', 'D', 'E', 'Gb', 'Ab', 'Bb'] },
  '14': { name: 'fist fight', files: 8 },
  '15': { name: 'rubber keys', files: 5 },
  '17': { name: 'akko lavenders', files: 10 },
  '18': { name: 'cherrymx black abs', files: 10 },
  '19': { name: 'cherrymx black pbt', files: 10 },
  '20': { name: 'cherrymx blue abs', files: 10 },
  '21': { name: 'cherrymx blue pbt', files: 10 },
  '22': { name: 'cherrymx brown pbt', files: 10 },
  '23': { name: 'kalih box white', files: 10 },
  '24': { name: 'razer green', files: 10 },
  '25': { name: 'tealios v2', files: 10 },
  '26': { name: 'trust gxt', files: 10 },
};
export const ERROR_SOUNDS: Record<string, string> = { '1': 'damage', '2': 'triangle', '3': 'square', '4': 'punch miss' };

const NOTE: Record<string, number> = { C: 0, Db: 1, D: 2, Eb: 3, E: 4, F: 5, Gb: 6, G: 7, Ab: 8, A: 9, Bb: 10, B: 11 };
const freq = (semisFromA4: number) => 440 * Math.pow(2, semisFromA4 / 12);
const PENTA = [0, 2, 4, 7, 9];

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
const buffers = new Map<string, Promise<AudioBuffer | null>>();

function ac(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') void ctx.resume();
  master!.gain.value = config.volume;
  return ctx;
}

function load(url: string): Promise<AudioBuffer | null> {
  let p = buffers.get(url);
  if (!p) {
    p = fetch(url)
      .then((r) => r.arrayBuffer())
      .then((b) => ac().decodeAudioData(b))
      .catch(() => null);
    buffers.set(url, p);
  }
  return p;
}

export function preloadSounds(): void {
  const c = CLICK_SOUNDS[config.clickSound];
  if (c?.files) for (let i = 1; i <= c.files; i++) void load(`sounds/click${config.clickSound}/${i}.wav`);
  if (config.errorSound !== 'off') void load(`sounds/error${config.errorSound}/1.wav`);
}

async function playBuffer(url: string, gain = 1, rate = 1): Promise<void> {
  const a = ac();
  const buf = await load(url);
  if (!buf) return;
  const src = a.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rate;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(g).connect(master!);
  src.start();
}

function tone(f: number, type: OscillatorType, start: number, dur: number, peak = 0.3, attack = 0.005): void {
  const a = ac();
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.value = f;
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(peak, start + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(master!);
  o.start(start);
  o.stop(start + dur + 0.05);
}

/** Key / map click sound. */
export function playClick(sound = config.clickSound): void {
  if (sound === 'off' || config.volume <= 0) return;
  const c = CLICK_SOUNDS[sound];
  if (!c) return;
  if (c.files) {
    const i = 1 + Math.floor(Math.random() * c.files);
    void playBuffer(`sounds/click${sound}/${i}.wav`, 1, 0.97 + Math.random() * 0.06);
    return;
  }
  const a = ac();
  if (c.osc) {
    const semis = -9 + Math.floor(Math.random() * 24);
    tone(freq(semis), c.osc, a.currentTime, 0.12, c.osc === 'sine' || c.osc === 'triangle' ? 0.35 : 0.12);
  } else if (c.scale) {
    const n = c.scale[Math.floor(Math.random() * c.scale.length)];
    const oct = Math.floor(Math.random() * 2);
    tone(freq(NOTE[n] - 9 + 12 * oct), 'sine', a.currentTime, 0.18, 0.35);
  }
}

/** Correct answer: a bright two-note chime that climbs the pentatonic scale with the combo. */
export function playCorrect(combo: number): void {
  if (config.correctSound === 'off' || config.volume <= 0) return;
  const a = ac();
  const step = Math.max(0, Math.min(Math.floor(combo) || 0, 14));
  const deg = PENTA[step % 5] + 12 * Math.floor(step / 5);
  const base = 3 + deg; // starts at C5
  const t = a.currentTime;
  if (config.correctSound === 'chime') {
    tone(freq(base), 'triangle', t, 0.22, 0.28);
    tone(freq(base + 7), 'sine', t + 0.07, 0.32, 0.22);
    if (combo > 0 && combo % 10 === 0) tone(freq(base + 12), 'sine', t + 0.15, 0.5, 0.2);
  } else {
    tone(freq(base + 12), 'sine', t, 0.9, 0.18, 0.002);
    tone(freq(base + 19), 'sine', t, 0.6, 0.08, 0.002);
  }
}

/** Wrong answer: monkeytype error sample, or a short low buzz. */
export function playWrong(): void {
  if (config.volume <= 0) return;
  if (config.errorSound !== 'off') {
    void playBuffer(`sounds/error${config.errorSound}/1.wav`, 1);
    return;
  }
  const a = ac();
  tone(110, 'sawtooth', a.currentTime, 0.18, 0.12);
  tone(104, 'square', a.currentTime, 0.18, 0.06);
}

/** Strike (wrong try, answer not revealed yet): a short soft "bonk". */
export function playStrike(n: number): void {
  if (config.volume <= 0) return;
  const a = ac();
  const t = a.currentTime;
  const base = -14 - n * 2;
  tone(freq(base), 'triangle', t, 0.12, 0.3);
  tone(freq(base - 5), 'triangle', t + 0.07, 0.16, 0.26);
}

export function playFinish(good: boolean): void {
  if (config.volume <= 0) return;
  const a = ac();
  const seq = good ? [0, 4, 7, 12, 16] : [0, 3, 7];
  seq.forEach((s, i) => tone(freq(3 + s), 'triangle', a.currentTime + i * 0.09, 0.4, 0.22));
}

export function playOpen(): void {
  if (config.volume <= 0 || config.clickSound === 'off') return;
  const a = ac();
  tone(freq(15), 'sine', a.currentTime, 0.12, 0.12);
}
