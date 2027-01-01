// User settings, persisted in localStorage (monkeytype-style config object).
import type { LayerSet } from './layers';
export type Category = 'pref' | 'muni' | 'landmark';
/** yomi = 読みだけ: type the reading of the shown name, no pointing on the map; any other string: an add-on's picture mode */
export type Mode = 'click' | 'reading' | 'flag' | 'yomi' | (string & {});
/** learn = 学習: no test – スタート opens the map with the study list (自由探索 with 学習 on) */
export type Difficulty = 'easy' | 'hard' | 'hardcore' | 'learn';
export type LearnOrder = 'geo' | 'random';
export type CursorLabel = 'right' | 'below-right' | 'below' | 'above' | 'left' | 'off';
export type CursorStyle = 'default' | 'crosshair' | 'dot' | 'ring' | 'crossdot' | 'image';
export type ColorView = 'none' | 'suffix' | 'type' | 'region' | 'paint' | 'konbini' | 'popchange' | 'pop' | 'density' | 'gyo' | 'nchars' | 'kanji' | 'samename' | (string & {}); // other strings: add-on views

export interface Config {
  theme: string;
  favThemes: string[];
  font: string;
  clickSound: string; // 'off' | '1'..'26'
  errorSound: string; // 'off' | '1'..'4'
  correctSound: 'off' | 'chime' | 'bell';
  volume: number;
  colorMode: 'classic' | 'theme';
  /** theme shades: 'new' = tuned to read (tokens.ts), 'old' = as they were before v1.3 */
  themeLook: 'new' | 'old';
  fadeDelay: number; // ms before a hard-mode fill fades
  labelTime: number; // ms a peek label stays visible
  strictSuffix: boolean; // reading must include 市/町/村/県 suffix
  strikes: number; // wrong tries allowed before the answer is revealed (1 = instant)
  showReadingOnAnswer: boolean;
  autoSpeak: boolean; // play the pronunciation after each answer / when opening a place
  ttsFallback: boolean; // speak the reading with TTS when there is no recording
  browserVoiceOptIn: boolean; // v1.4.0 saved browserVoice=true even without an explicit choice
  voiceVolume: number;
  /** your own pronunciation server (Yomitan audio-source format: {term} / {reading}); '' = off */
  audioSource: string;
  smoothZoom: boolean;
  /** where the question follows the mouse (click / flag modes) */
  cursorLabel: CursorLabel;
  /** map cursor: the OS pointer, a drawn shape, or your own image */
  cursorStyle: CursorStyle;
  cursorColor: string; // 'main' | 'text' | '#rrggbb'
  cursorSize: number; // px
  cursorImage: string; // data: URL of your own cursor ('' = none)
  cursorHot: 'center' | 'tip'; // where your own image clicks: its centre or its top-left corner (an arrow's tip)
  cursorScope: 'map' | 'all';
  /** furigana over the question / map names */
  furigana: boolean;
  /** after an answer, glide the map so the place is centred and bigger */
  answerFocus: 'off' | 'miss' | 'all';
  /** 読みだけ quiz: centre each place ('follow') or keep the whole map still with a lens for tiny places ('fit') */
  quizCamera: 'follow' | 'fit';
  /** map can't be dragged or zoomed by the mouse (buttons and keys still work) */
  mapLock: boolean;
  /** 県 quiz: 沖縄 moved up next to the mainland like an inset (back in place when you zoom out) */
  okinawaInset: boolean;
  /** 県 quiz: the sea around 長崎・鹿児島・沖縄's islands counts as part of the prefecture */
  waterZones: boolean;
  /** 自由探索: colouring of the map ('none' | 'suffix' | 'type' | 'region' | 'paint') */
  colorView: ColorView;
  /** extra map layers: sea depth (every map) and, in 自由探索, rail / mountains / volcanoes */
  /** the built-in layers, and add-ons' by their names */
  mapLayers: LayerSet & Record<string, boolean>;
  /** 自由探索 search: only inside the 範囲 (the prefectures picked for 市区町村) */
  searchScoped: boolean;
  // last used game settings
  category: Category;
  mode: Mode;
  difficulty: Difficulty;
  learnOrder: LearnOrder; // 学習 list: 北から順 (north → south, rows left → right) or shuffled
  count: Record<Category, number>; // 0 = all
  muniPrefs: string[];
  landmarkPrefs: string[];
  wards: 'city' | 'ward';
  northern: boolean;
}

export const DEFAULT_CONFIG: Config = {
  theme: 'serika_dark',
  favThemes: [],
  font: 'Zen Kaku Gothic New',
  clickSound: '4',
  errorSound: '1',
  correctSound: 'chime',
  volume: 0.5,
  colorMode: 'classic',
  themeLook: 'new',
  fadeDelay: 1600,
  labelTime: 1400,
  strictSuffix: false,
  strikes: 3,
  showReadingOnAnswer: true,
  autoSpeak: true,
  ttsFallback: true,
  browserVoiceOptIn: false,
  voiceVolume: 0.9,
  audioSource: '',
  smoothZoom: true,
  cursorLabel: 'right',
  cursorStyle: 'default',
  cursorColor: 'main',
  cursorSize: 28,
  cursorImage: '',
  cursorHot: 'center',
  cursorScope: 'map',
  furigana: false,
  answerFocus: 'off',
  mapLock: false,
  quizCamera: 'follow',
  okinawaInset: true,
  waterZones: true,
  colorView: 'none',
  searchScoped: false,
  mapLayers: { sea: true, shinkansen: false, rail: false, peaks: false, volcanoes: false },
  category: 'pref',
  mode: 'click',
  difficulty: 'easy',
  learnOrder: 'geo',
  count: { pref: 0, muni: 20, landmark: 20 },
  muniPrefs: ['13'],
  landmarkPrefs: [],
  wards: 'city',
  northern: false,
};

const KEY = 'nihongeo-config';
type Listener = (key: keyof Config, value: unknown) => void;
const listeners: Listener[] = [];

function load(): Config {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}');
    delete raw.browserVoice;
    return { ...DEFAULT_CONFIG, ...raw, count: { ...DEFAULT_CONFIG.count, ...(raw.count || {}) }, mapLayers: { ...DEFAULT_CONFIG.mapLayers, ...(raw.mapLayers || {}) } };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export const config: Config = load();

export function setConfig<K extends keyof Config>(key: K, value: Config[K]): void {
  config[key] = value;
  localStorage.setItem(KEY, JSON.stringify(config));
  for (const l of listeners) l(key, value);
}

export function onConfig(l: Listener): void {
  listeners.push(l);
}

export function resetConfig(): void {
  localStorage.removeItem(KEY);
  location.reload();
}

/** Records / ticks / colours changed (the backup autosave listens). */
export function dataChanged(): void {
  window.dispatchEvent(new Event('nihongeo-data'));
}

// ---------- personal bests ----------
export interface Best { acc: number; time: number; date: number }
const PB_KEY = 'nihongeo-pb';
export function getBests(): Record<string, Best> {
  try { return JSON.parse(localStorage.getItem(PB_KEY) || '{}'); } catch { return {}; }
}
export function saveBest(key: string, b: Best): boolean {
  const all = getBests();
  const old = all[key];
  const better = !old || b.acc > old.acc || (b.acc === old.acc && b.time < old.time);
  if (better) { all[key] = b; localStorage.setItem(PB_KEY, JSON.stringify(all)); dataChanged(); }
  return better;
}
export function clearBests(): void { localStorage.removeItem(PB_KEY); dataChanged(); }
