import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeClip, measure } from '../scripts/tts-audio.mjs';

const rate = 24000;
const signal = level => new Float32Array(rate).fill(level, 0, rate * 0.8);

test('level matching ignores pauses and never boosts quiet names', () => {
  const loud = measure(signal(0.09), rate);
  const quiet = measure(signal(0.035), rate);
  assert.ok(Math.abs(loud.rms * loud.gain - 0.045) < 0.0001);
  assert.equal(quiet.gain, 1);
  assert.equal(measure(signal(0.09).slice(0, rate / 2), rate).gain, loud.gain);
});

test('a burst after the voice fails even below clipping level', () => {
  const samples = signal(0.05);
  samples.fill(0.4, rate * 0.92, rate * 0.95);
  assert.throws(() => measure(samples, rate), /burst/);
});

test('the scanner rejects silence, clipping, abnormal levels and non-audio responses', async () => {
  assert.throws(() => measure(signal(0), rate), /silent/);
  assert.throws(() => measure(signal(1), rate), /clipping/);
  assert.throws(() => measure(signal(0.4), rate), /abnormal/);
  await assert.rejects(decodeClip(Buffer.from('<html>not a clip</html>')), /decode/);
});
