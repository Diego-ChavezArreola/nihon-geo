// Colour maths behind the themes: known values, and the contrast floor the shades promise to keep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contrast, dist, fit, hexOf, inkFor, inkOn, lch, mixHex, nudge, rgbOf } from '../src/tokens.ts';

test('hex colours parse in short and long form and round-trip', () => {
  assert.deepEqual(rgbOf('#fff'), [255, 255, 255]);
  assert.deepEqual(rgbOf(' #323437 '), [50, 52, 55]);
  assert.equal(hexOf(rgbOf('#e2b714')), '#e2b714');
});

test('hexOf clamps channels that are out of range', () => {
  assert.equal(hexOf([-20, 300, 127.6]), '#00ff80');
});

test('mixHex weights the first colour by t', () => {
  assert.equal(mixHex('#ffffff', '#000000', 1), '#ffffff');
  assert.equal(mixHex('#ffffff', '#000000', 0), '#000000');
  assert.equal(mixHex('#ff0000', '#0000ff', 0.5), '#800080');
});

test('contrast follows WCAG and ignores argument order', () => {
  assert.ok(Math.abs(contrast('#000000', '#ffffff') - 21) < 1e-9);
  assert.equal(contrast('#777777', '#777777'), 1);
  assert.equal(contrast('#123456', '#fedcba'), contrast('#fedcba', '#123456'));
});

test('fit returns the same colour for its own lightness, chroma and hue', () => {
  for (const hex of ['#3366cc', '#808080', '#228844']) assert.ok(dist(fit(...lch(hex)), hex) < 0.005, hex);
});

test('nudge leaves a passing colour alone and gives up when nothing can pass', () => {
  assert.equal(nudge('#3366cc', () => true), '#3366cc');
  assert.equal(nudge('#3366cc', () => false), null);
});

test('inkFor reaches the requested contrast on every background', () => {
  for (const [hex, on] of [['#777777', ['#808080']], ['#3366cc', ['#101418', '#1c2228']], ['#ffee88', ['#ffffff', '#f0f0f0']]]) {
    const ink = inkFor(hex, on, 4.5);
    for (const bg of on) assert.ok(contrast(ink, bg) >= 4.5, `${ink} on ${bg}`);
  }
});

test('inkOn picks the first candidate that is readable on the fill', () => {
  assert.equal(inkOn('#ffffff', ['#eeeeee', '#222222', '#000000']), '#222222');
  assert.ok(contrast(inkOn('#ffffff', ['#eeeeee', '#dddddd']), '#ffffff') >= 4.5);
});
