import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addedOneMessage, addedManyMessage } from '../src/services/addedToast.ts';

test('a single add names the show', () => {
  assert.equal(addedOneMessage('Dreamstate 2026'), 'Added Dreamstate 2026');
  assert.equal(addedOneMessage('  Fred again..  '), 'Added Fred again..');
});

test('a single add with no name still confirms', () => {
  assert.equal(addedOneMessage(''), 'Added your show');
  assert.equal(addedOneMessage('   '), 'Added your show');
  assert.equal(addedOneMessage(undefined), 'Added your show');
});

test('an import counts the new shows and stays quiet when none were added', () => {
  assert.equal(addedManyMessage(1), 'Added 1 show');
  assert.equal(addedManyMessage(12), 'Added 12 shows');
  assert.equal(addedManyMessage(0), null);
  assert.equal(addedManyMessage(Number.NaN), null);
});
