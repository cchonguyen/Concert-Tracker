import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeName } from '../src/server/lineup/normalizeName.ts';

test('letters with no decomposition fold to plain letters', () => {
  assert.equal(normalizeName('Łaszewo'), normalizeName('Laszewo'));
  assert.equal(normalizeName('Shlømo'), 'shlomo');
  assert.equal(normalizeName('ÆON MODE'), 'aeon mode');
  assert.equal(normalizeName('Œuvre'), 'oeuvre');
  assert.equal(normalizeName('Straße'), 'strasse');
  assert.equal(normalizeName('Đorđe'), 'dorde');
  assert.equal(normalizeName('Þór'), 'thor');
  assert.equal(normalizeName('DJ Kıvanç'), 'dj kivanc');
});

test('existing behaviour stays the same', () => {
  assert.equal(normalizeName('Beyoncé'), 'beyonce');
  assert.equal(normalizeName('Anderson .Paak & The Free Nationals'), 'anderson paak and the free nationals');
  assert.equal(normalizeName('  MARTIN   Garrix '), 'martin garrix');
});
