// Builds src/data/palettes.json: a full colour palette for every theme in src/data/themes.json — eight hues
// (red, orange, yellow, green, cyan, blue, purple, pink), each in two shades — so the map's colour views, layers and
// hand painting use the theme's own colours instead of a muted wheel.
//
// Themes with a published palette of their own (Catppuccin, Dracula, Nord, Gruvbox, Rosé Pine, Solarized, …) take
// it as published (OFFICIAL below; sources: each project's repo, cross-checked with
// https://github.com/tinted-theming/schemes). Every other theme is a monkeytype original with only a few colours;
// its palette is grown from those (see `grow`). A hue missing from an official palette is grown the same way.
//
// Usage: node scripts/build-palettes.mjs [preview.html]   (the optional page shows every palette as swatches)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const THEMES = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/themes.json'), 'utf8'));
const SLOTS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'];

// ---------------------------------------------------------------- official palettes (first colour = the main shade)
const SOLARIZED = { red: ['#dc322f'], orange: ['#cb4b16'], yellow: ['#b58900'], green: ['#859900'], cyan: ['#2aa198'], blue: ['#268bd2'], purple: ['#6c71c4'], pink: ['#d33682'] };
const NORD = { red: ['#bf616a'], orange: ['#d08770'], yellow: ['#ebcb8b'], green: ['#a3be8c'], cyan: ['#88c0d0', '#8fbcbb'], blue: ['#81a1c1', '#5e81ac'], purple: ['#b48ead'] };
const OFFICIAL = {
  // https://github.com/catppuccin/palette — Mocha
  catppuccin: { red: ['#f38ba8', '#eba0ac'], orange: ['#fab387'], yellow: ['#f9e2af'], green: ['#a6e3a1'], cyan: ['#94e2d5', '#89dceb'], blue: ['#89b4fa', '#74c7ec'], purple: ['#cba6f7', '#b4befe'], pink: ['#f5c2e7', '#f2cdcd'] },
  // https://draculatheme.com/spec
  dracula: { red: ['#ff5555', '#ff6e6e'], orange: ['#ffb86c'], yellow: ['#f1fa8c'], green: ['#50fa7b', '#69ff94'], cyan: ['#8be9fd', '#a4ffff'], purple: ['#bd93f9', '#d6acff'], pink: ['#ff79c6', '#ff92df'] },
  // https://www.nordtheme.com/docs/colors-and-palettes
  nord: NORD,
  nord_light: NORD,
  // https://github.com/morhetz/gruvbox — bright / neutral (dark), faded / neutral (light)
  gruvbox_dark: { red: ['#fb4934', '#cc241d'], orange: ['#fe8019', '#d65d0e'], yellow: ['#fabd2f', '#d79921'], green: ['#b8bb26', '#98971a'], cyan: ['#8ec07c', '#689d6a'], blue: ['#83a598', '#458588'], purple: ['#d3869b', '#b16286'] },
  gruvbox_light: { red: ['#9d0006', '#cc241d'], orange: ['#af3a03', '#d65d0e'], yellow: ['#b57614', '#d79921'], green: ['#79740e', '#98971a'], cyan: ['#427b58', '#689d6a'], blue: ['#076678', '#458588'], purple: ['#8f3f71', '#b16286'] },
  // https://rosepinetheme.com/palette — love, gold, rose, pine, foam, iris
  rose_pine: { red: ['#eb6f92'], yellow: ['#f6c177'], pink: ['#ebbcba'], blue: ['#31748f'], cyan: ['#9ccfd8'], purple: ['#c4a7e7'] },
  rose_pine_moon: { red: ['#eb6f92'], yellow: ['#f6c177'], pink: ['#ea9a97'], blue: ['#3e8fb0'], cyan: ['#9ccfd8'], purple: ['#c4a7e7'] },
  rose_pine_dawn: { red: ['#b4637a'], yellow: ['#ea9d34'], pink: ['#d7827e'], blue: ['#286983'], cyan: ['#56949f'], purple: ['#907aa9'] },
  // https://ethanschoonover.com/solarized
  solarized_dark: SOLARIZED,
  solarized_light: SOLARIZED,
  solarized_osaka: SOLARIZED,
  // https://github.com/atom/atom/tree/master/packages/one-dark-syntax
  onedark: { red: ['#e06c75', '#be5046'], orange: ['#d19a66'], yellow: ['#e5c07b'], green: ['#98c379'], cyan: ['#56b6c2'], blue: ['#61afef'], purple: ['#c678dd'] },
  // Monokai (Wimer Hazenberg)
  monokai: { red: ['#f92672'], orange: ['#fd971f'], yellow: ['#e6db74'], green: ['#a6e22e'], cyan: ['#66d9ef', '#a1efe4'], purple: ['#ae81ff'] },
  // https://github.com/material-theme/vsc-material-theme — default
  material: { red: ['#f07178', '#ff5370'], orange: ['#f78c6c'], yellow: ['#ffcb6b'], green: ['#c3e88d'], cyan: ['#80cbc4', '#89ddff'], blue: ['#82aaff'], purple: ['#c792ea'] },
  // https://primer.style/foundations/color — dark
  github: { red: ['#ff7b72', '#ffa198'], orange: ['#ffa657'], yellow: ['#e3b341', '#d29922'], green: ['#3fb950', '#56d364'], cyan: ['#39c5cf', '#56d4dd'], blue: ['#58a6ff', '#79c0ff'], purple: ['#be8fff', '#d2a8ff'], pink: ['#f778ba'] },
  // https://github.com/jolaleye/horizon-theme-vscode
  horizon: { red: ['#e95678'], orange: ['#f09483'], yellow: ['#fab795'], green: ['#29d398'], cyan: ['#59e3e3'], blue: ['#26bbd9'], purple: ['#b877db'], pink: ['#ee64ac'] },
  // https://github.com/cocopon/iceberg.vim
  iceberg_dark: { red: ['#e27878'], orange: ['#e2a478'], green: ['#b4be82'], cyan: ['#89b8c2'], blue: ['#84a0c6', '#91acd1'], purple: ['#a093c7'] },
  iceberg_light: { red: ['#cc517a'], orange: ['#c57339'], green: ['#668e3d'], cyan: ['#3f83a6'], blue: ['#2d539e'], purple: ['#7759b4'] },
  // https://github.com/sainnhe/sonokai — default
  sonokai: { red: ['#fc5d7c'], orange: ['#f39660'], yellow: ['#e7c664'], green: ['#9ed072'], cyan: ['#76cce0'], purple: ['#b39df3'] },
  // https://github.com/Everblush/everblush.nvim
  everblush: { red: ['#e57474', '#ef7e7e'], yellow: ['#e5c76b'], green: ['#8ccf7e'], cyan: ['#6cbfbf'], blue: ['#67b0e8'], purple: ['#c47fd5'] },
  // VS Code Dark+
  vscode: { red: ['#f44747', '#d16969'], orange: ['#ce9178'], yellow: ['#dcdcaa', '#d7ba7d'], green: ['#6a9955', '#b5cea8'], cyan: ['#4ec9b0', '#9cdcfe'], blue: ['#569cd6', '#007acc'], purple: ['#c586c0'] },
};

// ---------------------------------------------------------------- OKLab / OKLCH
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function rgb(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = [...h].map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function labOfRgb([r, g, b]) {
  [r, g, b] = [r, g, b].map((v) => toLin(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const lab = (hex) => labOfRgb(rgb(hex));
const lch = (hex) => { const [L, a, b] = lab(hex); return [L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360]; };
/** sRGB of an OKLCH colour, or null outside the gamut. */
function rgbOfLch(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const o = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  if (o.some((v) => v < -0.0005 || v > 1.0005)) return null;
  return o.map((v) => Math.round(Math.max(0, Math.min(1, toSrgb(v))) * 255));
}
const hexOf = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
/** The colour at (L, C, H) with its chroma pulled in until the screen can show it. */
function fit(L, C, H) {
  L = Math.max(0.2, Math.min(0.97, L));
  let c = rgbOfLch(L, C, H);
  while (!c && C > 0.005) c = rgbOfLch(L, (C -= 0.004), H);
  return hexOf(c ?? rgbOfLch(L, 0, H));
}
const dist = (x, y) => { const p = lab(x), q = lab(y); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
const mixHex = (x, y, t) => hexOf(rgb(x).map((v, i) => Math.round(v * t + rgb(y)[i] * (1 - t))));
const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

// ---------------------------------------------------------------- growing a palette
// Where each hue sits on the OKLCH wheel, and how much lighter or darker it is drawn than the theme's "voice":
// yellows only look like themselves when light, blues and purples carry their colour best a little deeper.
const HUE = { red: 27, orange: 52, yellow: 92, green: 145, cyan: 195, blue: 255, purple: 300, pink: 350 };
const LIFT = { red: -0.02, orange: 0.02, yellow: 0.08, green: 0.02, cyan: 0.03, blue: -0.04, purple: -0.04, pink: 0 };
const nearestSlot = (h) => SLOTS.reduce((best, s) => (hueGap(h, HUE[s]) < hueGap(h, HUE[best]) ? s : best), SLOTS[0]);

// Themes imported from tinted-theming (scripts/import-themes.mjs): their published accents, each in the hue
// nearest to it (first two per hue, in the scheme's own order).
const IMPORTED_PATH = path.join(ROOT, 'scripts/imported-palettes.json');
if (fs.existsSync(IMPORTED_PATH)) {
  for (const [name, { accents }] of Object.entries(JSON.parse(fs.readFileSync(IMPORTED_PATH, 'utf8')))) {
    const pal = {};
    for (const h of accents) { const s = nearestSlot(lch(h)[2]); (pal[s] ??= []).length < 2 && pal[s].push(h); }
    OFFICIAL[name] = pal;
  }
}


/** Moves `hex` lighter or darker (same hue and chroma, as far as the screen allows) until it stands clear of the
 *  theme's land and sea, so a filled region never vanishes into the map. */
function clear(hex, env, avoid = []) {
  const ok = (h) => dist(h, env.land) >= 0.09 && dist(h, env.bg) >= 0.09 && avoid.every((a) => dist(h, a) >= 0.06);
  if (ok(hex)) return hex;
  const [L, C, H] = lch(hex);
  const dirs = env.dark ? [1, -1] : [-1, 1];
  for (let step = 0.02; step <= 0.5; step += 0.02) for (const d of dirs) {
    const c = fit(L + d * step, C, H);
    if (ok(c)) return c;
  }
  return hex;
}

/** A second shade of `hex`: a step lighter or darker (whichever the theme has room for) and a touch warmer. */
function shade(hex, env) {
  const [L, C, H] = lch(hex);
  const up = env.dark ? L < 0.74 : L < 0.58;
  // a deeper yellow turns olive: it leans to amber instead
  const yellow = Math.max(0, 1 - Math.abs(H - 95) / 30);
  return clear(fit(L + (up ? 0.09 : -0.11), C * 0.92, H + (up ? 6 : -6 - 22 * yellow)), env, [hex]);
}

function grow(name) {
  const [bg, main, caret, sub, subAlt, text, error, errorExtra] = THEMES[name];
  const env = { bg, land: mixHex(sub, subAlt, 0.58), dark: lab(bg)[0] < 0.6 };
  const pal = Object.fromEntries(SLOTS.map((s) => [s, []]));
  const from = Object.fromEntries(SLOTS.map((s) => [s, []])); // per colour: 'official' | 'theme' | 'grown'
  const put = (slot, hex, kind) => {
    if (pal[slot].length >= 2 || pal[slot].some((h) => dist(h, hex) < 0.05)) return;
    pal[slot].push(hex); from[slot].push(kind);
  };

  const official = OFFICIAL[name];
  let voice;
  if (official) {
    for (const s of SLOTS) for (const h of official[s] ?? []) put(s, h, 'official');
    const lc = Object.values(official).map((v) => lch(v[0]));
    const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
    voice = { L: med(lc.map((x) => x[0])), C: med(lc.map((x) => x[1])) };
  } else {
    // the theme's own colours (the ones with any colour in them) take the hue nearest to them
    // (its accents first, its error colours last: those are warnings, not the theme's voice)
    const own = [main, caret, sub, text, error, errorExtra].filter((h, i, a) => a.indexOf(h) === i && lch(h)[1] >= 0.05);
    for (const h of [main, caret, error, sub, text, errorExtra]) if (own.includes(h)) put(nearestSlot(lch(h)[2]), h, 'theme');
    // its voice — the lightness and strength every grown hue shares — is its main colour's, kept lively enough to fill
    // a map and light (dark theme) or deep (light theme) enough to stand off the background
    const [L, C] = own.length ? lch(own[0]) : [env.dark ? 0.74 : 0.6, 0.12];
    voice = { L: env.dark ? Math.max(0.66, Math.min(0.84, L)) : Math.max(0.52, Math.min(0.78, L)), C: Math.max(0.1, Math.min(0.19, C)) };
    if (own.length) voice.key = lab(own[0]);
  }
  // the hues the theme has no colour for: an even ring at the voice's lightness and strength, each with a little of
  // the theme's key colour in it (a shared cast, like one light falling on every colour), so the ring belongs to
  // this theme rather than being the same rainbow everywhere
  for (const s of SLOTS) if (!pal[s].length) {
    let L = voice.L + LIFT[s];
    if (s === 'yellow') L = Math.max(L, 0.76);
    let C = voice.C, H = HUE[s];
    if (voice.key) {
      const k = 0.18, a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180);
      const a2 = a * (1 - k) + voice.key[1] * k, b2 = b * (1 - k) + voice.key[2] * k;
      H = ((Math.atan2(b2, a2) * 180) / Math.PI + 360) % 360;
      C = Math.max(Math.hypot(a2, b2), C * 0.85);
    }
    put(s, fit(L, C, H), 'grown');
  }
  // every colour clear of land and sea; then a second shade where the theme gave only one
  const out = {};
  const taken = [];
  for (const s of SLOTS) {
    const p = clear(pal[s][0], env, taken);
    if (p !== pal[s][0]) from[s][0] += '*';
    taken.push(p);
    let alt = pal[s][1] ? clear(pal[s][1], env, [p]) : null;
    if (!alt || dist(alt, p) < 0.05) { alt = shade(p, env); from[s][1] = 'grown'; }
    out[s] = [p, alt];
  }
  return { pal: out, from };
}

// ---------------------------------------------------------------- build
const result = {};
const notes = {};
let official = 0, grownHues = 0, moved = 0;
for (const name of Object.keys(THEMES).sort()) {
  const { pal, from } = grow(name);
  result[name] = pal;
  notes[name] = from;
  if (OFFICIAL[name]) official++;
  for (const s of SLOTS) { if (from[s][0].startsWith('grown')) grownHues++; if (from[s][0].endsWith('*')) moved++; }
}
fs.writeFileSync(path.join(ROOT, 'src/data/palettes.json'), '{\n' + Object.entries(result).map(([n, p]) => `  ${JSON.stringify(n)}: ${JSON.stringify(p)}`).join(',\n') + '\n}\n');
console.log(`${Object.keys(result).length} themes (${official} with an official palette); ${grownHues} hues grown, ${moved} main shades moved clear of land/sea`);

const out = process.argv[2];
if (out) {
  const sw = (hex, kind) => `<i style="background:${hex}" class="${kind.replace('*', ' moved')}" title="${hex} ${kind}"></i>`;
  const rows = Object.keys(result).map((n) => {
    const [bg, main, , sub, subAlt, text] = THEMES[n];
    const land = mixHex(sub, subAlt, 0.58);
    return `<div class="row" style="background:${bg};color:${text}"><b>${n.replace(/_/g, ' ')}${OFFICIAL[n] ? ' ★' : ''}</b><span class="land" style="background:${land}">${SLOTS.map((s) => sw(result[n][s][0], notes[n][s][0])).join('')}</span><span class="land" style="background:${land}">${SLOTS.map((s) => sw(result[n][s][1], notes[n][s][1] ?? 'grown')).join('')}</span><span class="own">${THEMES[n].map((h) => `<i style="background:${h}"></i>`).join('')}</span></div>`;
  }).join('\n');
  fs.writeFileSync(out, `<!doctype html><meta charset="utf-8"><title>Theme palettes</title><style>
body{margin:0;font:13px system-ui;background:#111;color:#ddd}
.head{padding:12px 16px}.row{display:grid;grid-template-columns:170px auto auto 1fr;gap:14px;align-items:center;padding:8px 16px}
.land{display:flex;gap:4px;padding:6px;border-radius:8px}.own{display:flex;gap:2px;opacity:.8}
i{display:block;width:26px;height:26px;border-radius:5px}.own i{width:12px;height:18px;border-radius:2px}
i.grown{outline:2px dashed rgba(127,127,127,.6);outline-offset:-2px}i.moved{box-shadow:inset 0 0 0 2px rgba(255,255,255,.5)}
</style><div class="head">★ official palette · solid = the theme's own colour · dashed = grown · ringed = shifted off land/sea. Columns: main shades, second shades (on the theme's land), the 8 monkeytype colours.</div>\n${rows}`);
  console.log('preview →', out);
}
