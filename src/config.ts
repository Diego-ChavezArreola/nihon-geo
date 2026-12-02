// User settings, persisted in localStorage (monkeytype-style config object).
export type Category = 'pref' | 'muni' | 'landmark';
/** yomi = 読みだけ: type the reading of the shown name, no pointing on the map */
export type Mode = 'click' | 'reading' | 'flag' | 'yomi';
/** learn = 学習: no test – スタート opens the map with the study list (自由探索 with 学習 on) */
export type Difficulty = 'easy' | 'hard' | 'hardcore' | 'learn';
export type LearnOrder = 'geo' | 'random';

export interface Config {
  theme: string;
  favThemes: string[];
  font: string;
  clickSound: string; // 'off' | '1'..'26'
  errorSound: string; // 'off' | '1'..'4'
  correctSound: 'off' | 'chime' | 'bell';
  volume: number;
  colorMode: 'classic' | 'theme';
  fadeDelay: number; // ms before a hard-mode fill fades
  labelTime: number; // ms a peek label stays visible
  strictSuffix: boolean; // reading must include 市/町/村/県 suffix
  strikes: number; // wrong tries allowed before the answer is revealed (1 = instant)
  showReadingOnAnswer: boolean;
  autoSpeak: boolean; // play the pronunciation after each answer / when opening a place
  ttsFallback: boolean; // speak the reading with TTS when there is no recording
  voiceVolume: number;
  /** your own pronunciation server (Yomitan audio-source format: {term} / {reading}); '' = off */
  audioSource: string;
  smoothZoom: boolean;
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
  fadeDelay: 1600,
  labelTime: 1400,
  strictSuffix: false,
  strikes: 3,
  showReadingOnAnswer: true,
  autoSpeak: true,
  ttsFallback: true,
  voiceVolume: 0.9,
  audioSource: '',
  smoothZoom: true,
  category: 'pref',
  mode: 'click',
  difficulty: 'easy',
  learnOrder: 'geo',
  count: { pref: 0, muni: 25, landmark: 20 },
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
    return { ...DEFAULT_CONFIG, ...raw, count: { ...DEFAULT_CONFIG.count, ...(raw.count || {}) } };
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
  if (better) { all[key] = b; localStorage.setItem(PB_KEY, JSON.stringify(all)); }
  return better;
}
export function clearBests(): void { localStorage.removeItem(PB_KEY); }
