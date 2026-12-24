// From a theme's eight colours to every shade the app draws with. The theme's own colours (background, main, text)
// are its identity and stay as they are; what is worked out here are the supporting shades around them — quiet text,
// lines, land, borders, right / wrong — each moved only in lightness, and only as far as it takes to read:
//   small text ≥ 4.5 : 1, big text and symbols ≥ 3 : 1 on the page and on the panels; land clear of the sea; the
//   border clear of the land.
// Pure (no DOM), so scripts/build-palettes.mjs and scripts/audit-themes.mjs use it too.
export type RGB = [number, number, number];
type Lab = [number, number, number];

// ---------------------------------------------------------------- colour maths (sRGB 0…255, OKLab / OKLCH, WCAG)
const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
export function rgbOf(hex: string): RGB {
  let h = hex.trim().replace('#', '');
  if (h.length < 6) h = h.slice(0, 3).split('').map((x) => x + x).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export const hexOf = (c: number[]) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
/** `a` at weight t, `b` at 1 − t. */
export const mixHex = (a: string, b: string, t: number) => { const x = rgbOf(a), y = rgbOf(b); return hexOf(x.map((v, i) => v * t + y[i] * (1 - t))); };
export function oklab(hex: string): Lab {
  const [r, g, b] = rgbOf(hex).map((v) => toLin(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export function lch(hex: string): [L: number, C: number, H: number] {
  const [L, a, b] = oklab(hex);
  return [L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360];
}
/** Perceived distance (OKLab): 0.02 is barely visible, 0.1 clearly another colour. */
export function dist(x: string, y: string): number { const p = oklab(x), q = oklab(y); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); }
function rgbOfLch(L: number, C: number, H: number): RGB | null {
  const a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const o = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  if (o.some((v) => v < -0.0005 || v > 1.0005)) return null;
  return o.map((v) => Math.round(Math.max(0, Math.min(1, toSrgb(Math.max(0, v)))) * 255)) as RGB;
}
/** The colour at (L, C, H), its chroma pulled in until the screen can show it. */
export function fit(L: number, C: number, H: number): string {
  L = Math.max(0, Math.min(1, L));
  let c = rgbOfLch(L, C, H);
  while (!c && C > 0.004) c = rgbOfLch(L, (C -= 0.004), H);
  return hexOf(c ?? (L > 0.5 ? [255, 255, 255] : [0, 0, 0]));
}
const lumY = (h: string) => { const [r, g, b] = rgbOf(h).map((v) => toLin(v / 255)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** WCAG contrast (1…21). */
export function contrast(a: string, b: string): number { const x = lumY(a), y = lumY(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

/** `hex` moved lighter or darker (hue kept) by the least that satisfies `ok`; `prefer` (1 lighter, −1 darker) is
 *  tried first at each step. Null when no lightness will do. */
export function nudge(hex: string, ok: (h: string) => boolean, prefer: 1 | -1 = 1, only = false): string | null {
  if (ok(hex)) return hex;
  const [L, C, H] = lch(hex);
  for (let d = 0.01; d <= 1; d += 0.01) for (const s of only ? [prefer] : [prefer, -prefer]) {
    if (L + s * d > 1.005 || L + s * d < -0.005) continue;
    const c = fit(L + s * d, C, H);
    if (ok(c)) return c;
  }
  return null;
}
/** `hex` as an ink: readable (≥ `min`) on every one of `on`, as near to itself as that allows; when nothing in its
 *  hue gets there, whatever gets furthest. */
export function inkFor(hex: string, on: string[], min: number): string {
  const worst = (h: string) => Math.min(...on.map((b) => contrast(h, b)));
  const ok = (h: string) => worst(h) >= min;
  if (ok(hex)) return hex;
  // the shorter way, lighter or darker. A white that has to turn dark (or the reverse) would end up a dead grey: it
  // takes the page's hue instead
  const [L, C] = lch(hex), [, pc, ph] = lch(on[0]);
  const up = nudge(hex, ok, 1, true), down = nudge(hex, ok, -1, true);
  const far = (h: string | null) => (h ? Math.abs(lch(h)[0] - L) : 9);
  let c = far(up) <= far(down) ? up : down;
  if (c && C < 0.03 && pc > 0.03 && far(c) > 0.3) c = nudge(fit(lch(c)[0], Math.min(0.1, pc), ph), ok, far(up) <= far(down) ? 1 : -1, true) ?? c;
  if (c) return c;
  return ['#ffffff', '#000000'].sort((a, b) => worst(b) - worst(a))[0];
}
/** An accent as small text. On a mid-tone page the full contrast may be left to black and white alone: a little less, but
 *  still in its own colour, says more (right and wrong must not both turn black). */
export function accentInk(hex: string, on: string[], min: number): string {
  const c = inkFor(hex, on, min);
  const C = lch(hex)[1];
  if (C >= 0.06 && lch(c)[1] < 0.06) for (let m = min - 0.2; m >= Math.min(min, 3.4); m -= 0.2) {
    const d = inkFor(hex, on, m);
    if (lch(d)[1] >= 0.06) return d;
  }
  return c;
}
/** The letters for a filled colour: the first of `cands` that reads on it, else the best one pushed until it does. */
export function inkOn(fill: string, cands: string[], min = 4.5): string {
  const good = cands.find((c) => contrast(c, fill) >= min);
  if (good) return good;
  const best = [...cands].sort((a, b) => contrast(b, fill) - contrast(a, fill))[0];
  return inkFor(best, [fill], min);
}

// ---------------------------------------------------------------- the shades
export interface Tokens {
  bg: string; main: string; caret: string; text: string; error: string; errorExtra: string;
  /** panels and buttons: the theme's sub-alt, a visible step from the page */
  surface: string;
  /** quiet text and icons */
  sub: string;
  /** the theme's sub colour as published (sea tones) */
  subRaw: string;
  /** behind a chosen button: nothing, or a soft tint where the theme's main and quiet colours look alike */
  chosen: string;
  /** hairlines around panels and between rows */
  line: string;
  /** main / error as small text; `mainBig` for headings and symbols */
  mainInk: string; mainBig: string; errorInk: string;
  /** letters on a fill of main / error / text colour */
  onMain: string; onError: string; onText: string;
  /** the map: places, places out of play, the pointed-at place, lines between places, prefecture outlines */
  land: string; landDim: string; landHover: string; border: string; outline: string;
  /** right / wrong / a wrong try, as fills on the map (classic, then in the theme's own colours) and as text */
  correct: string; wrong: string; strike: string; correctInk: string; wrongInk: string; strikeInk: string;
  /** letters on those fills */
  onCorrect: string; onWrong: string; tOnCorrect: string; tOnWrong: string;
  tCorrect: string; tWrong: string; tStrike: string; tCorrectInk: string; tWrongInk: string; tStrikeInk: string;
}
/** Is the theme's page dark (its text the lighter of the two)? */
export const isDark = (t: string[]) => lumY(t[5]) > lumY(t[0]);

/** The theme's text colour; where it can't be read on the theme's own page, a step lighter or darker. A white on a
 *  pastel page has nowhere to go: it becomes a deep shade of the page's own hue. */
function readableText(text: string, bg: string): string {
  if (contrast(text, bg) >= 4.5) return text;
  const dir: 1 | -1 = lumY(text) > lumY(bg) ? 1 : -1;
  for (const min of [5.2, 4.5, 3.9]) { const c = nudge(text, (h) => contrast(h, bg) >= min, dir, true); if (c) return c; }
  const [, C, H] = lch(bg);
  const deep = fit(dir > 0 ? 0.3 : 0.95, Math.min(C, dir > 0 ? 0.08 : 0.03), H);
  return nudge(deep, (h) => contrast(h, bg) >= 5.8, dir > 0 ? -1 : 1, true) ?? inkFor(deep, [bg], 4.5);
}

/** The theme's text colour as the app draws it (cheap: theme lists ask for all of them at once). */
export const textOf = (t: string[]): string => readableText(hexOf(rgbOf(t[5])), hexOf(rgbOf(t[0])));

/** The shades as they were before v1.3 (settings → テーマの配色 → 前の色): the theme's colours used directly. */
export function oldTokensOf(t: string[]): Tokens {
  const [bg, main, caret, sub, surface, text, error, errorExtra] = t.map((h) => hexOf(rgbOf(h)));
  const land = mixHex(sub, surface, 0.58), green = '#47b36b', red = '#e0474f', yellow = '#f2c037';
  return {
    bg, main, caret, text, error, errorExtra, surface, sub, subRaw: sub, chosen: 'transparent', line: surface,
    mainInk: main, mainBig: main, errorInk: error, onMain: bg, onError: bg, onText: bg,
    land, landDim: mixHex(sub, surface, 0.22), landHover: mixHex(sub, text, 0.7), border: bg, outline: mixHex(sub, land, 0.9),
    correct: green, wrong: red, strike: yellow, correctInk: green, wrongInk: red, strikeInk: yellow, onCorrect: bg, onWrong: bg,
    tCorrect: main, tWrong: error, tStrike: yellow, tCorrectInk: main, tWrongInk: error, tStrikeInk: yellow, tOnCorrect: bg, tOnWrong: bg,
  };
}

const cache = new Map<string, Tokens>();
/** `t` = [bg, main, caret, sub, subAlt, text, error, errorExtra]. */
export function tokensOf(t: string[]): Tokens {
  const key = t.join();
  let k = cache.get(key);
  if (!k) cache.set(key, (k = derive(t.map((h) => hexOf(rgbOf(h))))));
  return k;
}
function derive([bg, main, caret, subRaw, subAlt, text0, error, errorExtra]: string[]): Tokens {
  const dark = lumY(text0) > lumY(bg);
  const away: 1 | -1 = dark ? 1 : -1; // from the page toward the text

  // panels: at least a visible step from the page, on the side the theme chose
  const [sl] = lch(subAlt), [bl] = lch(bg);
  const side: 1 | -1 = Math.abs(sl - bl) < 0.004 ? away : sl > bl ? 1 : -1;
  let surface = nudge(subAlt, (h) => dist(h, bg) >= 0.028, side) ?? subAlt;
  // …and not a slab that outshines what is on it
  if (contrast(surface, bg) > 1.75) surface = nudge(surface, (h) => contrast(h, bg) <= 1.6, side === 1 ? -1 : 1, true) ?? surface;
  // text: the theme's own, unless it cannot be read on its own page
  const text = readableText(text0, bg);
  // …and a panel must not take that away again
  if (contrast(text, surface) < 4.5) surface = nudge(surface, (h) => contrast(text, h) >= 4.5 && dist(h, bg) >= 0.028, side) ?? surface;
  const pages = [bg, surface];
  const tx = Math.min(...pages.map((b) => contrast(text, b)));
  const readable = Math.min(4.5, tx, Math.max(4, tx * 0.82)); // quiet text stays a step quieter than the text itself

  const mainInk = accentInk(main, pages, 4.5);
  const mainBig = inkFor(main, pages, 3);
  const errorInk = accentInk(error, pages, 4.5);
  let sub = inkFor(subRaw, pages, readable);
  // a chosen button (main) next to the others (sub): never the same colour
  if (dist(sub, mainInk) < 0.1) { const [L, , H] = lch(sub); sub = inkFor(fit(L, 0.015, H), pages, readable); }
  const chosen = dist(sub, mainInk) < 0.1 ? mixHex(mainInk, surface, 0.2) : 'transparent';
  const line = nudge(mixHex(text, surface, 0.12), (h) => contrast(h, bg) >= 1.32 && contrast(h, surface) >= 1.2, away) ?? surface;

  // land: the theme's sub colour resting in its panel colour, its own colour kept
  const [l0, c0, h0] = lch(mixHex(subRaw, subAlt, 0.58));
  const base = fit(l0, Math.min(c0, 0.17), h0);
  // (the names on it pick their own ink, so all it has to do is stand clear of the sea)
  const landOk = (c: number) => (h: string) => contrast(h, bg) >= c && Math.abs(lch(h)[0] - bl) >= 0.085 && (bl < 0.24 || lch(h)[0] >= 0.19); // (never a black hole in a lighter sea)
  const landSide: 1 | -1 = Math.abs(l0 - bl) < 0.03 ? away : l0 > bl ? 1 : -1;
  const land = nudge(base, landOk(1.75), landSide, true) ?? nudge(base, landOk(1.6), landSide, true) ?? nudge(base, landOk(1.6), away) ?? base;
  const landUp = lumY(land) > lumY(bg);
  const landDim = nudge(mixHex(land, bg, 0.42), (h) => contrast(h, bg) >= 1.16, landUp ? 1 : -1) ?? land;
  const landHover = nudge(mixHex(land, text, 0.72), (h) => dist(h, land) >= 0.09, away) ?? land;
  // the lines between places are cut in the page's colour, deepened where that alone would be too faint on the land
  const border = nudge(bg, (h) => contrast(h, land) >= 1.95, landUp ? -1 : 1, true) ?? (landUp ? '#000000' : '#ffffff');
  const outline = nudge(mixHex(text, land, 0.6), (h) => contrast(h, land) >= 2, away) ?? text;

  // right, wrong, a wrong try: clear of land, page and each other
  const clear = (h: string, avoid: string[]) => nudge(h, (c) => [land, bg, ...avoid].every((a) => dist(c, a) >= 0.13), away) ?? h;
  const correct = clear('#47b36b', []);
  const wrong = clear('#e0474f', [correct]);
  const strike = clear('#f2c037', [correct, wrong]);
  const tCorrect = clear(main, []);
  const tWrong = clear(error, [tCorrect]);
  // (a wrong try stays yellow unless the theme's own right or wrong is a yellow: then the first hue that is free)
  const taken = [land, bg, tCorrect, tWrong];
  const tStrike = [strike, '#f2c037', '#f08a3c', '#4aa8e0', '#b07be0', '#47b36b'].find((c) => taken.every((a) => dist(c, a) >= 0.13)) ?? clear(strike, [tCorrect, tWrong]);
  const ink = (h: string) => accentInk(h, pages, 4.5);
  return {
    bg, main, text, error, errorExtra, surface, sub, subRaw, chosen, line, mainInk, mainBig, errorInk,
    caret: inkFor(caret, [bg], 2.5),
    onMain: inkOn(main, [bg, text]), onError: inkOn(error, [bg, text]), onText: inkOn(text, [bg]),
    land, landDim, landHover, border, outline,
    correct, wrong, strike, correctInk: ink(correct), wrongInk: ink(wrong), strikeInk: ink(strike),
    onCorrect: inkOn(correct, [bg, text]), onWrong: inkOn(wrong, [bg, text]), tOnCorrect: inkOn(tCorrect, [bg, text]), tOnWrong: inkOn(tWrong, [bg, text]),
    tCorrect, tWrong, tStrike, tCorrectInk: ink(tCorrect), tWrongInk: ink(tWrong), tStrikeInk: ink(tStrike),
  };
}
