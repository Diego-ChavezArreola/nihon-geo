// Monkeytype theme palettes (bg, main, caret, sub, subAlt, text, error, errorExtra).
// Each theme also has a full palette (scripts/build-palettes.mjs): eight hues in two shades, as --pal-red,
// --pal-red-2, … — the theme's published palette where it has one, else grown from its own colours.
import themesJson from './data/themes.json';
import palettesJson from './data/palettes.json';
import { config, setConfig } from './config';
import { applyCursor } from './cursor';

export const THEMES = themesJson as Record<string, string[]>;
export const THEME_NAMES = Object.keys(THEMES).sort();
export const PALETTE_SLOTS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'] as const;
const PALETTES = palettesJson as Record<string, Record<string, string[]>>;
const VARS = ['--bg-color', '--main-color', '--caret-color', '--sub-color', '--sub-alt-color', '--text-color', '--error-color', '--error-extra-color'];

let previewing: string | null = null;

function paint(name: string): void {
  const t = THEMES[name] || THEMES.serika_dark;
  const root = document.documentElement;
  VARS.forEach((v, i) => root.style.setProperty(v, t[i]));
  const pal = PALETTES[name] || PALETTES.serika_dark;
  for (const s of PALETTE_SLOTS) {
    root.style.setProperty(`--pal-${s}`, pal[s][0]);
    root.style.setProperty(`--pal-${s}-2`, pal[s][1]);
  }
  root.dataset.theme = name;
  root.classList.toggle('light', luminance(t[0]) > 0.5);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t[0]);
  const label = document.querySelector('#footer .theme-name');
  if (label) label.textContent = name.replace(/_/g, ' ');
  applyCursor(); // drawn cursors use the theme's colours
}

export function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const f = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function applyTheme(name = config.theme): void {
  previewing = null;
  paint(name);
}

export function setTheme(name: string): void {
  setConfig('theme', name);
  applyTheme(name);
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
