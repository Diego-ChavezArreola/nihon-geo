// Monkeytype theme palettes (bg, main, caret, sub, subAlt, text, error, errorExtra).
// Each theme also has a full palette (scripts/build-palettes.mjs): eight hues in two shades, as --pal-red,
// --pal-red-2, … — the theme's published palette where it has one, else grown from its own colours.
import themesJson from './data/themes.json';
import palettesJson from './data/palettes.json';
import { config, setConfig } from './config';
import { applyCursor } from './cursor';
import { tokensOf, oldTokensOf, textOf, isDark, rgbOf, type Tokens } from './tokens';

export const THEMES = themesJson as Record<string, string[]>;
export const THEME_NAMES = Object.keys(THEMES).sort();
export const PALETTE_SLOTS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const;
/** A theme's readable text colour on its own page (theme lists). */
export const themeInk = (name: string) => (config.themeLook === 'old' ? THEMES[name][5] : textOf(THEMES[name]));
const PALETTES = palettesJson as Record<string, Record<string, string[]>>;
/** CSS variable of every shade (tokens.ts works them out from the theme's colours). */
const VARS: Record<keyof Tokens, string> = {
  bg: '--bg-color', main: '--main-color', caret: '--caret-color', text: '--text-color', error: '--error-color', errorExtra: '--error-extra-color',
  surface: '--sub-alt-color', sub: '--sub-color', subRaw: '--sub-raw', chosen: '--chosen', line: '--line',
  mainInk: '--main-ink', mainBig: '--main-big', errorInk: '--error-ink', onMain: '--on-main', onError: '--on-error', onText: '--on-text',
  land: '--land', landDim: '--land-dim', landHover: '--land-hover', border: '--map-border', outline: '--map-outline',
  correct: '--c-correct', wrong: '--c-wrong', strike: '--c-strike', correctInk: '--c-correct-ink', wrongInk: '--c-wrong-ink', strikeInk: '--c-strike-ink',
  onCorrect: '--c-on-correct', onWrong: '--c-on-wrong', tOnCorrect: '--t-on-correct', tOnWrong: '--t-on-wrong',
  tCorrect: '--t-correct', tWrong: '--t-wrong', tStrike: '--t-strike', tStrikeInk: '--t-strike-ink', tCorrectInk: '--t-correct-ink', tWrongInk: '--t-wrong-ink',
};

let previewing: string | null = null;
/** The palettes that differ in the old look: a file of its own, fetched only by those who use it. */
let oldPalettes: typeof PALETTES | null = null;
function loadOldPalettes(): Promise<void> {
  return import('./data/palettes-old.json').then((m) => { oldPalettes = m.default as unknown as typeof PALETTES; }).catch(() => { /* offline: today's palettes do */ });
}
/** Ready to draw in the chosen look (at once, unless it is the old one). */
export const themeReady = (): Promise<void> => (config.themeLook === 'old' && !oldPalettes ? loadOldPalettes().then(() => paint(previewing ?? config.theme)) : Promise.resolve());

function paint(name: string): void {
  const t = THEMES[name] || THEMES.serika_dark;
  const root = document.documentElement;
  const old = config.themeLook === 'old';
  const k = old ? oldTokensOf(t) : tokensOf(t);
  for (const [key, v] of Object.entries(VARS)) root.style.setProperty(v, k[key as keyof Tokens]);
  const pal = (old && oldPalettes?.[name]) || PALETTES[name] || PALETTES.serika_dark;
  for (const s of PALETTE_SLOTS) {
    root.style.setProperty(`--pal-${s}`, pal[s][0]);
    root.style.setProperty(`--pal-${s}-2`, pal[s][1]);
  }
  root.dataset.theme = name;
  root.dataset.look = old ? 'old' : 'new';
  const [r, g, b] = rgbOf(t[0]);
  root.classList.toggle('light', old ? 0.2126 * r + 0.7152 * g + 0.0722 * b > 127.5 : !isDark([t[0], '', '', '', '', k.text]));
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t[0]);
  const label = document.querySelector('#footer .theme-name');
  if (label) label.textContent = name.replace(/_/g, ' ');
  applyCursor(); // drawn cursors use the theme's colours
}

export function applyTheme(name = config.theme): void {
  previewing = null;
  paint(name);
}

export function setTheme(name: string): void {
  setConfig('theme', name);
  applyTheme(name);
}

export async function setThemeLook(look: 'new' | 'old'): Promise<void> {
  setConfig('themeLook', look);
  applyTheme();
  await themeReady();
}

export function previewTheme(name: string): void {
  previewing = name;
  paint(name);
}

export function clearPreview(): void {
  if (previewing) applyTheme();
}

export function randomTheme(): void {
  setTheme(THEME_NAMES[Math.floor(Math.random() * THEME_NAMES.length)]);
}

export const FONTS = ['Zen Kaku Gothic New', 'M PLUS Rounded 1c', 'Noto Sans JP', 'Zen Maru Gothic', 'DotGothic16'];
export function applyFont(name = config.font): void {
  document.documentElement.style.setProperty('--font', `"Lexend Deca", "${name}", sans-serif`);
  document.documentElement.style.setProperty('--font-jp', `"${name}", sans-serif`);
}
