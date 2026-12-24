// Checks that every theme reads: text, quiet text and accents on page and panels (4.5 : 1; down to 3.4 on the
// few mid-tone pages where only black or white could do better), land against sea, borders against
// land, the map palette's hues against land, sea, borders and each other. Exits 1 with the failures.
//
// Usage: npm run check:themes   (after changing themes.json, src/tokens.ts or the palettes)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokensOf, contrast, dist, inkOn } from '../src/tokens.ts';

const DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/data');
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const themes = read('themes.json'), palettes = read('palettes.json');
const bad = [];
for (const [name, t] of Object.entries(themes)) {
  const k = tokensOf(t);
  const need = (what, got, min) => { if (got < min - 0.005) bad.push(`${name}: ${what} ${got.toFixed(2)} < ${min}`); };
  const pages = { page: k.bg, panel: k.surface };
  for (const [on, b] of Object.entries(pages)) {
    need(`text on ${on}`, contrast(k.text, b), 3.9);
    need(`quiet text on ${on}`, contrast(k.sub, b), 3.9);
    for (const i of ['mainInk', 'errorInk', 'correctInk', 'wrongInk', 'strikeInk', 'tCorrectInk', 'tWrongInk', 'tStrikeInk']) need(`${i} on ${on}`, contrast(k[i], b), 3.4);
    need(`mainBig on ${on}`, contrast(k.mainBig, b), 3);
  }
  for (const [ink, fill] of [['onMain', 'main'], ['onError', 'error'], ['onText', 'text'], ['onCorrect', 'correct'], ['onWrong', 'wrong'], ['tOnCorrect', 'tCorrect'], ['tOnWrong', 'tWrong']]) need(`${ink}`, contrast(k[ink], k[fill]), 4.5);
  need('panel / page', dist(k.surface, k.bg), 0.027);
  need('land / sea', contrast(k.land, k.bg), 1.6);
  need('border / land', contrast(k.border, k.land), 1.7);
  need('prefecture outline / land', contrast(k.outline, k.land), 2);
  need('right / wrong', dist(k.correct, k.wrong), 0.13);
  need('right / wrong as text', dist(k.correctInk, k.wrongInk), 0.07);
  need('right / wrong (theme)', dist(k.tCorrect, k.tWrong), 0.13);
  need('wrong try / right', dist(k.strike, k.correct), 0.13);
  need('wrong try / wrong', dist(k.strike, k.wrong), 0.13);
  need('wrong try / right (theme)', dist(k.tStrike, k.tCorrect), 0.13);
  need('wrong try / wrong (theme)', dist(k.tStrike, k.tWrong), 0.13);
  for (const c of ['correct', 'wrong', 'strike', 'tCorrect', 'tWrong', 'tStrike']) need(`${c} / land`, dist(k[c], k.land), 0.13);
  const main = Object.values(palettes[name]).map((p) => p[0]);
  for (const c of Object.values(palettes[name]).flat()) {
    need(`${c} / land`, dist(c, k.land), 0.05);
    need(`${c} / sea`, dist(c, k.bg), 0.05);
    need(`name on ${c}`, contrast(inkOn(c, [k.text, k.bg], 5), c), 4.5);
  }
  main.forEach((a, i) => main.slice(i + 1).forEach((b) => need(`${a} / ${b}`, dist(a, b), 0.07)));
}
console.log(bad.length ? bad.join('\n') : `${Object.keys(themes).length} themes pass`);
process.exit(bad.length ? 1 : 0);
