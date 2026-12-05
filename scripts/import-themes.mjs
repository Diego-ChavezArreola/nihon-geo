// Imports a hand-picked set of themes from tinted-theming/schemes (MIT, https://github.com/tinted-theming/schemes)
// into src/data/themes.json, and their full published palettes into scripts/imported-palettes.json (which
// build-palettes.mjs reads as official palettes). Only themes as carefully made as Catppuccin are listed: each
// has a real red, orange, yellow, green, cyan, blue and purple of its own. A scheme that turns out to have fewer
// than six distinct hues is skipped and reported.
//
// Each picked scheme becomes a monkeytype-style theme [bg, main, caret, sub, subAlt, text, error, errorExtra]:
// bg = base00, subAlt = base01, text = base05 (or base06/07 where base05 is a grey), error = the scheme's red
// (errorExtra its second red where it has one), main = the theme's signature accent (listed below), caret = main or the listed caret, and sub = the
// scheme's muted foreground (base04), lifted toward the text until it reads on the background.
//
// Usage: node scripts/import-themes.mjs   then   npm run data:palettes
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://raw.githubusercontent.com/tinted-theming/schemes/spec-0.11/';

// [our name, scheme file, main accent, caret accent?]
const PICKS = [
  ['catppuccin_latte', 'base24/catppuccin-latte', 'base0E', 'base06'],
  ['catppuccin_frappe', 'base24/catppuccin-frappe', 'base0E', 'base06'],
  ['catppuccin_macchiato', 'base24/catppuccin-macchiato', 'base0E', 'base06'],
  ['tokyo_night', 'base24/tokyo-night-dark', 'base0D'],
  ['tokyo_night_storm', 'base24/tokyo-night-storm', 'base0D'],
  ['tokyo_night_moon', 'base24/tokyo-night-moon', 'base0D'],
  ['tokyo_night_light', 'base24/tokyo-night-light', 'base0D'],
  ['kanagawa', 'base16/kanagawa', 'base0D', 'base0A'],
  ['kanagawa_dragon', 'base24/kanagawa-dragon', 'base0E'],
  ['everforest_dark', 'base16/everforest-dark-medium', 'base0B'],
  ['everforest_light', 'base16/everforest-light-medium', 'base0B'],
  ['ayu_dark', 'base24/ayu-dark', 'base09'],
  ['ayu_mirage', 'base24/ayu-mirage', 'base0A'],
  ['ayu_light', 'base24/ayu-light', 'base09'],
  ['flexoki_dark', 'base24/flexoki-dark', 'base09'],
  ['flexoki_light', 'base24/flexoki-light', 'base09'],
  ['nightfox', 'base16/nightfox', 'base0D'],
  ['dayfox', 'base16/dayfox', 'base0D'],
  ['duskfox', 'base16/duskfox', 'base0E'],
  ['github_dimmed', 'base24/github-dark-dimmed', 'base0D'],
  ['gruvbox_material_dark', 'base16/gruvbox-material-dark-medium', 'base09'],
  ['gruvbox_material_light', 'base16/gruvbox-material-light-medium', 'base09'],
  ['eldritch', 'base24/eldritch', 'base0C'],
  ['oxocarbon', 'base16/oxocarbon-dark', 'base0E'],
  ['edge_dark', 'base16/edge-dark', 'base0D'],
  ['papercolor_light', 'base24/papercolor-light', 'base0D'],
  ['selenized_dark', 'base16/selenized-dark', 'base0D'],
  ['selenized_light', 'base16/selenized-light', 'base0D'],
  ['challenger_deep', 'base24/challenger-deep', 'base0E'],
  ['snazzy', 'base16/snazzy', 'base0E'],
];

// ---------------------------------------------------------------- colour helpers
const rgb = (h) => { const n = parseInt(h.replace('#', '').slice(0, 6), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const hexOf = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mixHex = (a, b, t) => hexOf(rgb(a).map((v, i) => v * t + rgb(b)[i] * (1 - t)));
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const Y = (h) => { const [r, g, b] = rgb(h).map((v) => lin(v / 255)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = Y(a), y = Y(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
function lch(h) {
  const [r, g, b] = rgb(h).map((v) => lin(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}
const HUE = { red: 27, orange: 52, yellow: 92, green: 145, cyan: 195, blue: 255, purple: 300, pink: 350 };
const gap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const slotOf = (h) => Object.keys(HUE).reduce((best, s) => (gap(h, HUE[s]) < gap(h, HUE[best]) ? s : best));

// ---------------------------------------------------------------- import
const parse = (yaml) => Object.fromEntries([...yaml.matchAll(/^\s*(base[0-9A-F]{2}):\s*"?(#?[0-9a-fA-F]{6})"?/gm)].map(([, k, v]) => [k, '#' + v.replace('#', '').toLowerCase()]));
const themesPath = path.join(ROOT, 'src/data/themes.json');
const themes = JSON.parse(fs.readFileSync(themesPath, 'utf8'));
const imported = {};
const skipped = [];
for (const [name, file, mainKey, caretKey] of PICKS) {
  const res = await fetch(BASE + file + '.yaml');
  if (!res.ok) { skipped.push(`${name} (${res.status})`); continue; }
  const yaml = await res.text();
  const p = parse(yaml);
  const title = yaml.match(/^name:\s*"?([^"\n]+)"?/m)?.[1] ?? name;
  // the accents, the scheme's own order: base08…base0F, then base24's bright set
  const accents = ['base08', 'base09', 'base0A', 'base0B', 'base0C', 'base0D', 'base0E', 'base0F', 'base12', 'base13', 'base14', 'base15', 'base16', 'base17', 'base06', 'base07']
    .map((k) => p[k]).filter((h, i, a) => h && a.indexOf(h) === i && lch(h)[1] >= 0.05);
  const hues = new Set(accents.map((h) => slotOf(lch(h)[2])));
  if (hues.size < 6) { skipped.push(`${name} (only ${hues.size} hues)`); continue; }
  const bg = p.base00;
  // some schemes keep their real foreground in base06/07 and a grey in base05
  const text = contrast(p.base05, bg) >= 5 ? p.base05 : ['base06', 'base07'].map((k) => p[k]).filter(Boolean).reduce((a, h) => (contrast(h, bg) > contrast(a, bg) ? h : a), p.base05);
  // error: the scheme's reds (base08 is not always one)
  const reds = accents.filter((h) => slotOf(lch(h)[2]) === 'red');
  let sub = p.base04;
  for (let t = 1; contrast(sub, bg) < 3.2 && t > 0; t -= 0.05) sub = mixHex(p.base04, text, t);
  const main = p[mainKey], error = reds[0] ?? p.base08;
  themes[name] = [bg, main, p[caretKey ?? mainKey] ?? main, sub, p.base01, text, error, reds[1] ?? mixHex(error, bg, 0.65)];
  imported[name] = { source: `tinted-theming/schemes ${file}.yaml (${title})`, accents };
}
fs.writeFileSync(themesPath, JSON.stringify(themes));
fs.writeFileSync(path.join(ROOT, 'scripts/imported-palettes.json'), '{\n' + Object.entries(imported).map(([n, v]) => `  ${JSON.stringify(n)}: ${JSON.stringify(v)}`).join(',\n') + '\n}\n');
console.log(`${Object.keys(imported).length} themes imported${skipped.length ? '; skipped: ' + skipped.join(', ') : ''}`);
