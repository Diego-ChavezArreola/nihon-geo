// The romaji → hiragana input: what a player types has to match the stored reading however they spell it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KanaBuffer, finalize, keyChar, normalizeReading } from '../src/kana.ts';

const typed = (romaji) => {
  const buffer = new KanaBuffer();
  for (const ch of romaji) buffer.push(ch);
  return buffer;
};
const key = (over) => ({ key: '', code: '', ctrlKey: false, metaKey: false, altKey: false, isComposing: false, ...over });

test('typing romaji one key at a time gives the reading', () => {
  assert.equal(typed('toukyou').final, 'とうきょう');
  assert.equal(typed('sapporo').final, 'さっぽろ');
  assert.equal(typed('kagoshima').final, 'かごしま');
});

test('a trailing n becomes ん only once the answer is finalised', () => {
  const buffer = typed('sen');
  assert.equal(buffer.value, 'せn');
  assert.equal(buffer.final, 'せん');
});

test("n' separates ん from a following vowel", () => {
  assert.equal(typed("shin'ichi").final, 'しんいち');
});

test('finalize drops latin letters that never became kana', () => {
  assert.equal(finalize('おおさk'), 'おおさ');
});

test('backspace removes one character, or the whole word', () => {
  const buffer = typed('nara');
  buffer.backspace();
  assert.equal(buffer.value, 'な');
  buffer.backspace(true);
  assert.equal(buffer.value, '');
});

test('katakana, long vowels and separators do not affect the comparison', () => {
  assert.equal(normalizeReading('トウキョウ'), 'とうきょう');
  assert.equal(normalizeReading('タワー'), normalizeReading('たわあ'));
  assert.equal(normalizeReading('にし・とうきょう し'), 'にしとうきょうし');
});

test('ぢ/じ and づ/ず count as the same sound', () => {
  assert.equal(normalizeReading('ぬまづ'), normalizeReading('ぬまず'));
  assert.equal(normalizeReading('ぢ'), normalizeReading('じ'));
});

test('keyChar reads the physical key while an IME is active', () => {
  assert.equal(keyChar(key({ key: 'Process', code: 'KeyK' })), 'k');
  assert.equal(keyChar(key({ key: 'Process', code: 'Minus' })), '-');
  assert.equal(keyChar(key({ key: 'Process', code: 'F5' })), null);
});

test('keyChar normalises letters and ignores shortcuts and control keys', () => {
  assert.equal(keyChar(key({ key: 'A' })), 'a');
  assert.equal(keyChar(key({ key: 'ａ' })), 'a');
  assert.equal(keyChar(key({ key: 'か' })), 'か');
  assert.equal(keyChar(key({ key: 'r', ctrlKey: true })), null);
  assert.equal(keyChar(key({ key: 'Enter' })), null);
  assert.equal(keyChar(key({ key: '1' })), null);
});
