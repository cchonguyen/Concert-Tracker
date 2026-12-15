import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SeenAct } from '../src/server/events/types.ts';
import { addGuest, cleanGuests, guestAppearances, MAX_GUESTS, removeGuest, toSeenInput } from '../src/server/events/seen.ts';
import { applyPatch, newEvent } from '../src/server/events/service.ts';

// Surprise guests (docs/specs/surprise-guests.md): a modifier on the host act,
// never a seen act of their own.

const now = new Date('2026-12-15T00:00:00Z');
const madeon: SeenAct = { key: 'madeon', name: 'Madeon', from: 'you' };

test('a guest rides on the host act and never becomes a seen act', () => {
  const event = applyPatch(newEvent('Madeon 2025', now), { seen: [{ name: 'Madeon', guests: [{ name: 'Porter Robinson' }] }] }, now);
  assert.equal(event.seen.length, 1);
  assert.deepEqual(event.seen[0].guests, [{ key: 'porter robinson', name: 'Porter Robinson', from: 'you' }]);
});

test('several guests on one act, one per artist, never the host, no placeholders', () => {
  const guests = cleanGuests('madeon', [
    { name: '  Porter   Robinson ' },
    { name: 'porter robinson' },
    { name: 'Madeon' },
    { name: 'Special Guest' },
    { name: 'Secret guests TBA' },
    { name: 'TBA' },
    { name: '' },
    { name: 'Totally Enormous Extinct Dinosaurs', from: 'lineup' },
  ]);
  assert.deepEqual(guests, [
    { key: 'porter robinson', name: 'Porter Robinson', from: 'you' },
    { key: 'totally enormous extinct dinosaurs', name: 'Totally Enormous Extinct Dinosaurs', from: 'lineup' },
  ]);
});

test('no guests list is stored when none survive cleaning, and the count is capped', () => {
  assert.equal(cleanGuests('madeon', [{ name: 'Surprise' }]), undefined);
  assert.equal(cleanGuests('madeon', 'nope'), undefined);
  const many = Array.from({ length: 30 }, (_, i) => ({ name: `Guest Act ${i}` }));
  assert.equal(cleanGuests('madeon', many)!.length, MAX_GUESTS);
});

test('a patch round trip through toSeenInput keeps guests and other marks', () => {
  const seen: SeenAct[] = [{ ...madeon, favourite: true, set: 'Live', guests: [{ key: 'porter robinson', name: 'Porter Robinson', from: 'you' }] }];
  const event = applyPatch(newEvent('Madeon 2025', now), { seen: toSeenInput(seen) }, now);
  assert.deepEqual(event.seen, seen);
});

test('add and remove a guest on one act only', () => {
  const seen: SeenAct[] = [madeon, { key: 'san holo', name: 'San Holo', from: 'you' }];
  const added = addGuest(seen, 'madeon', 'Porter Robinson');
  assert.equal(added[0].guests?.[0].name, 'Porter Robinson');
  assert.equal(added[1].guests, undefined);
  assert.deepEqual(addGuest(added, 'madeon', 'porter robinson'), added);
  assert.deepEqual(addGuest(seen, 'madeon', 'Madeon'), seen);
  const removed = removeGuest(added, 'madeon', 'porter robinson');
  assert.equal('guests' in removed[0], false);
});

test('guest appearances list each guest with its host', () => {
  const seen = addGuest(addGuest([madeon], 'madeon', 'Porter Robinson'), 'madeon', 'Mother Mother');
  assert.deepEqual(
    guestAppearances(seen).map(({ host, guest }) => `${guest.name} during ${host.name}`),
    ['Porter Robinson during Madeon', 'Mother Mother during Madeon'],
  );
});
