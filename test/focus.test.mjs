// Which keys the focused button gets, and finding it again after a redraw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { focusSelector, pressesFocused, tabRestarts } from '../src/focus.ts';

test('tab restarts only during a quiz and on its result screen', () => {
  for (const s of ['play', 'result']) assert.equal(tabRestarts(s), true, s);
  for (const s of ['home', 'explore', 'settings', 'leaders', 'about', undefined]) assert.equal(tabRestarts(s), false, String(s));
});

test('enter and space press the focused button, enter follows a link', () => {
  assert.equal(pressesFocused('Enter', 'BUTTON', 'home'), true);
  assert.equal(pressesFocused(' ', 'BUTTON', 'explore'), true);
  assert.equal(pressesFocused('Enter', 'A', 'about'), true);
  assert.equal(pressesFocused(' ', 'A', 'about'), false);
});

test('shortcuts still work with nothing focused, for other keys, and in a quiz', () => {
  assert.equal(pressesFocused('Enter', 'BODY', 'home'), false);
  assert.equal(pressesFocused('1', 'BUTTON', 'home'), false);
  assert.equal(pressesFocused('Enter', 'BUTTON', 'play'), false);
});

test('a button is found again by its data attributes and settings row', () => {
  assert.equal(focusSelector({ k: 'mode', v: 'click' }), '[data-k="mode"][data-v="click"]');
  assert.equal(focusSelector({ v: '1' }, 'mapLock'), '[data-key="mapLock"] [data-v="1"]');
  assert.equal(focusSelector({ v: '' }), '[data-v=""]');
  assert.equal(focusSelector({ heard: '1' }), null);
});
