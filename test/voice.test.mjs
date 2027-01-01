import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { db } from '../src/data.ts';

const key = 'lm:nikko-toshogu';
const kana = 'にっこうとうしょうぐう';
const clips = [], speech = [];
const tick = () => new Promise(resolve => setImmediate(resolve));
globalThis.window = globalThis;
globalThis.localStorage = {
  getItem: k => k === 'nihongeo-config' ? '{"browserVoice":true,"voiceVolume":0.7}' : null,
  removeItem() {}, setItem() {},
};
globalThis.speechSynthesis = {
  getVoices: () => [], speak: u => speech.push(u.text), cancel() {},
};
globalThis.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
globalThis.Audio = class {
  constructor(src) { this.src = src; clips.push(this); }
  play() { return new Promise((_, reject) => { this.reject = reject; }); }
  pause() { this.paused = true; this.reject(new Error('interrupted')); }
};
const { config, DEFAULT_CONFIG } = await import('../src/config.ts');
const { speak, stopVoice, clearSourceCache } = await import('../src/voice.ts');
const initial = { ...config };
const json = file => JSON.parse(readFileSync(new URL('../public/data/' + file, import.meta.url)));
db.tts = json('tts.json');
db.ttsGain = json('tts-gain.json');
db.landmarks = json('landmarks.json');

beforeEach(() => {
  stopVoice();
  clearSourceCache();
  clips.length = speech.length = 0;
  db.audio = {};
  Object.assign(config, DEFAULT_CONFIG);
});

test('upgrading old settings keeps the voice volume without opting into device speech', () => {
  assert.equal(initial.voiceVolume, 0.7);
  assert.equal(initial.browserVoiceOptIn, false);
  assert.equal(DEFAULT_CONFIG.browserVoiceOptIn, false);
});

test('日光東照宮 uses its own level-adjusted clip, even when browser speech is allowed', () => {
  config.browserVoiceOptIn = true;
  speak(key, kana);
  assert.equal(clips[0].src, 'tts/lm-nikko-toshogu.mp3');
  assert.ok(db.ttsGain[key] > 0 && db.ttsGain[key] <= 1);
  assert.equal(clips[0].volume, db.ttsGain[key] * config.voiceVolume);
  clips[0].onended();
  assert.deepEqual(speech, []);
});

test('missing and failed MP3s are silent by default', async () => {
  speak('missing', kana);
  speak(key, kana);
  clips[0].reject(new Error('offline'));
  await tick();
  assert.deepEqual(speech, []);
});

test('opt-in fallback runs once even when both media error and rejection fire', async () => {
  config.browserVoiceOptIn = true;
  speak(key, kana);
  clips[0].onerror();
  clips[0].reject(new Error('offline'));
  await tick();
  assert.deepEqual(speech, [kana]);
});

test('rapid playback never reads a stopped name or replays a stopped clip', async () => {
  config.browserVoiceOptIn = true;
  speak('lm:hirosaki-jo', 'ひろさきじょう');
  speak(key, kana);
  stopVoice();
  await tick();
  assert.equal(clips.length, 2);
  assert.ok(clips.every(a => a.paused));
  assert.deepEqual(speech, []);
});

test('a failed local recording falls back to the bundled MP3', async () => {
  db.audio[key] = 'local.ogg';
  speak(key, kana);
  clips[0].reject(new Error('missing'));
  await tick();
  assert.deepEqual(clips.map(a => a.src), ['audio/local.ogg', 'tts/lm-nikko-toshogu.mp3']);
});

test('custom recordings take priority, and a late server response respects stop', async t => {
  config.audioSource = 'https://example.test/?term={term}&reading={reading}';
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true, json: async () => ({ audioSources: [{ name: 'recording', url: 'custom.ogg' }] }),
  }));
  speak(key, kana);
  stopVoice();
  await tick();
  assert.equal(clips.length, 0);
  speak(key, kana);
  await tick();
  assert.equal(clips[0].src, 'custom.ogg');
  clips[0].onerror();
  assert.equal(clips[1].src, 'tts/lm-nikko-toshogu.mp3');
});

test('muting either pronunciation or synthesized speech suppresses both TTS paths', () => {
  config.browserVoiceOptIn = true;
  config.voiceVolume = 0;
  speak(key, kana);
  config.voiceVolume = 1;
  config.ttsFallback = false;
  speak(key, kana);
  speak('missing', kana);
  assert.equal(clips.length, 0);
  assert.deepEqual(speech, []);
});
