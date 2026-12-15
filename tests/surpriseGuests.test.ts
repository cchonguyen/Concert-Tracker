import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LoggedEvent, SeenAct } from '../src/server/events/types.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { withEntityLinks } from '../src/server/entities/linkingStore.ts';
import { entityIdFor } from '../src/server/entities/link.ts';
import { mergeEntity, renameEntity, undoEntry } from '../src/server/entities/manage.ts';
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

// ---- 76.2: guests link to artist records ----------------------------------

const AT = '2026-10-28T00:00:00.000Z';
const night = (id: string, seen: SeenAct[]): LoggedEvent => ({
  id,
  input: '',
  name: `Night ${id}`,
  sources: {},
  details: { status: 'resolved', candidates: [], notes: [] },
  seen,
  daysAttended: [],
  companions: [],
  createdAt: AT,
  updatedAt: AT,
});
const guestOf = (name: string) => ({ key: name.toLowerCase(), name, from: 'you' as const });

async function linkedStore(events: LoggedEvent[]) {
  const store = withEntityLinks(new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'guests-'))));
  await store.putEvents(events);
  return store;
}

test('a guest points at the same artist record as that artist seen as an act', async () => {
  const store = await linkedStore([
    night('a', [{ key: 'porter robinson', name: 'Porter Robinson', from: 'you' }]),
    night('b', [{ ...madeon, guests: [guestOf('Porter Robinson')] }]),
  ]);
  const a = (await store.getEvent('a'))!;
  const b = (await store.getEvent('b'))!;
  const porter = entityIdFor('artist', 'porter robinson');
  assert.equal(a.seen[0].artistId, porter);
  assert.equal(b.seen[0].guests?.[0].artistId, porter);
  assert.equal(b.seen.length, 1);
});

test('renaming an artist renames them where they were a guest, and undo puts it back', async () => {
  const store = await linkedStore([night('b', [{ ...madeon, guests: [guestOf('Porter Robinsn')] }])]);
  const entry = await renameEntity(store, entityIdFor('artist', 'porter robinsn'), 'Porter Robinson', '2026-10-29T00:00:00.000Z');
  assert.equal((await store.getEvent('b'))!.seen[0].guests?.[0].name, 'Porter Robinson');
  await undoEntry(store, entry.id, '2026-10-30T00:00:00.000Z');
  assert.equal((await store.getEvent('b'))!.seen[0].guests?.[0].name, 'Porter Robinsn');
});

test('merging two spellings of a guest keeps one guest on the act', async () => {
  const store = await linkedStore([
    night('b', [{ ...madeon, guests: [guestOf('Porter Robinson'), guestOf('Porter Robinsn')] }]),
  ]);
  await mergeEntity(store, entityIdFor('artist', 'porter robinsn'), entityIdFor('artist', 'porter robinson'), '2026-10-29T00:00:00.000Z');
  assert.deepEqual(
    (await store.getEvent('b'))!.seen[0].guests?.map((g) => g.name),
    ['Porter Robinson'],
  );
});

test('merging a host act keeps its guests', async () => {
  const store = await linkedStore([
    night('b', [
      { key: 'madeon', name: 'Madeon', from: 'you', guests: [guestOf('Porter Robinson')] },
      { key: 'madeon dj', name: 'Madeon DJ', from: 'you', guests: [guestOf('San Holo')] },
    ]),
  ]);
  await mergeEntity(store, entityIdFor('artist', 'madeon dj'), entityIdFor('artist', 'madeon'), '2026-10-29T00:00:00.000Z');
  const seen = (await store.getEvent('b'))!.seen;
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].guests?.map((g) => g.name).sort(), ['Porter Robinson', 'San Holo']);
});

// ---- 76.3: guests share the act autocomplete ------------------------------
import { pastArtistNames } from '../src/services/format.ts';

test('guest names join the act autocomplete list', () => {
  const names = pastArtistNames([night('b', [{ ...madeon, guests: [guestOf('Porter Robinson')] }])]);
  assert.ok(names.includes('Porter Robinson'));
  assert.ok(names.includes('Madeon'));
});

// ---- 76.4: guests in the Artists list -------------------------------------
import { artistSummaries, groupArtists, sortArtists } from '../src/services/artists.ts';

test('a guest appearance never counts as seen, and guest-only artists are listed only when asked', () => {
  const porter = { key: 'porter robinson', name: 'Porter Robinson', from: 'you' as const };
  const events = [
    { ...night('a', [porter]), startDate: '2024-05-01' },
    { ...night('b', [{ ...madeon, guests: [guestOf('Porter Robinson'), guestOf('Mother Mother')] }]), startDate: '2025-05-01' },
  ];
  const plain = artistSummaries(events);
  const p = plain.find((a) => a.key === 'porter robinson')!;
  assert.equal(p.events.length, 1);
  assert.deepEqual(p.guestAt.map((g) => g.host), ['Madeon']);
  assert.equal(plain.some((a) => a.key === 'mother mother'), false);

  const all = artistSummaries(events, { guests: true });
  const mm = all.find((a) => a.key === 'mother mother')!;
  assert.equal(mm.events.length, 0);
  assert.equal(mm.guestAt.length, 1);
  assert.equal(sortArtists(all, 'recent').at(-1)!.key, 'mother mother');
  assert.equal(groupArtists(all, 'most').at(-1)!.label, 'Guest appearances only');
});

// ---- 76.9: ticket stub and CSV -------------------------------------------
import { ticketLines } from '../src/services/ticket.ts';
import { eventRows } from '../src/services/format.ts';

test('the stub lists guests after the acts, marked as guests', () => {
  const lines = ticketLines('Madeon Live', [
    { name: 'Madeon', role: 'headliner', guests: ['Porter Robinson', 'Madeon'] },
    { name: 'San Holo', role: 'support' },
  ]);
  assert.deepEqual(lines.big, ['Madeon']);
  assert.deepEqual(lines.small, ['San Holo', 'Porter Robinson (guest)']);
});

test('the CSV has a Guests column per host act, and Saw leaves guests out', () => {
  const { header, rows } = eventRows([night('b', [{ ...madeon, guests: [guestOf('Porter Robinson'), guestOf('Mother Mother')] }])]);
  const col = (h: string) => rows[0][header.indexOf(h)];
  assert.equal(col('Guests'), 'Madeon: Porter Robinson, Mother Mother');
  assert.equal(col('Saw'), 'Madeon');
});

// Slice 76.5: migration 0085 adds the shared guests column without breaking artist rename, merge or undo.
const guestsSql = readFileSync(new URL('../supabase/migrations/0085_performance_guests.sql', import.meta.url), 'utf8');
const guestsCode = guestsSql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

test('0085 adds performances.guests as a safe, re-runnable empty array column', () => {
  assert.match(guestsCode, /add column if not exists guests jsonb not null default '\[\]'::jsonb/);
  assert.match(guestsCode, /if not exists \(select 1 from pg_constraint where conname = 'performances_guests_is_array'\)/);
  assert.match(guestsCode, /check \(jsonb_typeof\(guests\) = 'array'\)/);
  const schemaPart = guestsCode.split('create or replace function')[0];
  assert.doesNotMatch(schemaPart, /\b(drop|delete from|truncate|update)\b/i, 'schema change is additive only');
});

test('0085 keeps guests through artist changes and tolerates plans without them', () => {
  assert.match(guestsCode, /'guests', coalesce\(p\.guests, '\[\]'::jsonb\)/, 'state check reads missing guests as []');
  assert.match(guestsCode, /"set", guests\)/, 'canonical_artist_write inserts the guests column');
  assert.match(guestsCode, /coalesce\(r\.guests, '\[\]'::jsonb\)/, 'old plans insert an empty list');
});

test('0085 adds only the guests column', () => {
  assert.equal(guestsCode.match(/add column/g)?.length, 1);
});

// Slice 76.10: shared guests survive lineup re-checks and edition merges.
import { carryGuests, mergeGuests } from '../src/server/lineup/guests.ts';
import { confirmCanonicalEdition, dedupeSoloPerformances, parseCanonicalInput } from '../src/server/lineup/canonicalIngest.ts';
import type { EditionPerformance, PerformanceGuest } from '../src/server/lineup/types.ts';

const pg = (artistKey: string, verification: PerformanceGuest['verification'] = 'candidate', url = 'u1'): PerformanceGuest => ({
  artistKey,
  name: artistKey,
  verification,
  sources: [{ sourceType: 'user', sourceUrl: url, quotedSpan: artistKey } as any],
});
const ep = (artistKey: string, over: Partial<EditionPerformance> = {}): EditionPerformance => ({
  artistKey, name: artistKey, days: [], stages: [], status: 'billed', confidence: 1, sources: [], ...over,
});

test('mergeGuests: one per artist, verified wins, sources combine, host dropped', () => {
  const out = mergeGuests([pg('porter robinson')], [pg('porter robinson', 'verified', 'u2'), pg('madeon')], 'madeon');
  assert.equal(out?.length, 1);
  assert.equal(out?.[0].verification, 'verified');
  assert.deepEqual(out?.[0].sources.map((s) => s.sourceUrl), ['u1', 'u2']);
  assert.equal(mergeGuests(undefined, []), undefined);
});

test('carryGuests keeps guests on a rebuilt lineup, same set first, never on a cancelled act', () => {
  const prev = [ep('madeon', { set: 'DJ Set', guests: [pg('porter robinson')] }), ep('madeon', { guests: [pg('mother mother')] }), ep('lane 8', { guests: [pg('x')] })];
  const next = carryGuests([ep('madeon', { set: 'DJ Set' }), ep('lane 8', { status: 'cancelled' }), ep('odesza')], prev);
  assert.deepEqual(next[0].guests?.map((g) => g.artistKey), ['porter robinson']);
  assert.equal(next[1].guests, undefined);
  assert.equal(next[2].guests, undefined);
});

test('owner re-confirm of a changed act keeps its guests; edition merge unions them', async () => {
  const s = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'guests-confirm-')));
  const input = { name: 'Portola', year: 2024, startDate: '2024-09-28', performers: [{ name: 'Madeon' }], apply: true };
  await confirmCanonicalEdition(s, parseCanonicalInput(input));
  const saved = (await s.getEditionByKey('portola/2024-09-28'))!;
  saved.performances[0].guests = [pg('porter robinson', 'verified')];
  await s.upsertEdition(saved);
  await confirmCanonicalEdition(s, parseCanonicalInput({ ...input, editionId: saved.id, performers: [{ name: 'Madeon', billing: 'headliner' }] }));
  const after = (await s.getEdition(saved.id))!;
  assert.equal(after.performances[0].billing, 'headliner');
  assert.deepEqual(after.performances[0].guests?.map((g) => g.artistKey), ['porter robinson']);

  const merged = dedupeSoloPerformances([ep('madeon', { guests: [pg('porter robinson')] }), ep('Madeon', { guests: [pg('mother mother')] })]);
  assert.deepEqual(merged[0].guests?.map((g) => g.artistKey).sort(), ['mother mother', 'porter robinson']);
});

// Slice 76.11: the owner adds, removes and verifies guests in Global Editions (canonical confirm).
import { startRows } from '../src/services/reviewRows.ts';

test('owner confirm: guests added are verified and real artists; absent keeps; [] removes; placeholders and host dropped', async () => {
  const s = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'guests-owner-')));
  const base = { name: 'Lost Lands', year: 2024, startDate: '2024-09-20', apply: true };
  await confirmCanonicalEdition(s, parseCanonicalInput({ ...base, performers: [{ name: 'Madeon', guests: ['Porter Robinson', 'Special Guest', 'Madeon'] }] }));
  const ed = (await s.getEditionByKey('lost-lands/2024-09-20'))!;
  const g = ed.performances[0].guests!;
  assert.deepEqual(g.map((x) => [x.artistKey, x.verification]), [['porter robinson', 'verified']]);
  assert.equal(g[0].sources[0].extractor, 'admin_curation');
  assert.equal((await s.getArtist('porter robinson'))?.name, 'Porter Robinson', 'a guest is a real artist record');

  // A member's candidate guest: listing it again in an owner save verifies it and keeps its source.
  ed.performances[0].guests = [...g, { artistKey: 'mother mother', name: 'Mother Mother', verification: 'candidate', sources: [{ sourceType: 'user', sourceUrl: '', quotedSpan: 'Mother Mother' } as any] }];
  await s.upsertEdition(ed);
  const preview = await confirmCanonicalEdition(s, parseCanonicalInput({ ...base, apply: false, editionId: ed.id, performers: [{ name: 'Madeon', guests: ['Porter Robinson', 'Mother Mother'] }] }));
  assert.deepEqual(preview.diff.changed, ['Madeon'], 'verifying shows as a change');
  await confirmCanonicalEdition(s, parseCanonicalInput({ ...base, editionId: ed.id, performers: [{ name: 'Madeon', guests: ['Porter Robinson', 'Mother Mother'] }] }));
  let now = (await s.getEdition(ed.id))!.performances[0].guests!;
  assert.deepEqual(now.map((x) => x.verification), ['verified', 'verified']);
  assert.equal(now[1].sources.length, 2);

  await confirmCanonicalEdition(s, parseCanonicalInput({ ...base, editionId: ed.id, performers: [{ name: 'Madeon', billing: 'headliner' }] }));
  assert.equal((await s.getEdition(ed.id))!.performances[0].guests?.length, 2, 'no guests field: unchanged');
  await confirmCanonicalEdition(s, parseCanonicalInput({ ...base, editionId: ed.id, performers: [{ name: 'Madeon', billing: 'headliner', guests: [] }] }));
  now = (await s.getEdition(ed.id))!.performances[0].guests!;
  assert.equal(now, undefined, 'an empty list removes them');

  const rows = startRows([], { ...ed, performances: [{ ...ed.performances[0], guests: g }] });
  assert.deepEqual(rows[0].guests?.map((x) => x.name), ['Porter Robinson'], 'the editor starts from stored guests');
});

// Slice 76.7: members' guests roll up to the shared edition; two members verify; the owner's are verified.
import { contributeBack, tallyTicks } from '../src/server/canon/autoLink.ts';
import { verifyGuestByMemberTicks } from '../src/server/canon/memberTick.ts';
import { undoEditionChange } from '../src/server/canon/editions.ts';

test('roll-up: member guest is a candidate, two members verify, owner verifies, undo takes each back', async () => {
  const s = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'guests-rollup-')));
  await confirmCanonicalEdition(s, parseCanonicalInput({ name: 'Second Sky', year: 2024, startDate: '2024-10-05', apply: true, performers: [{ name: 'Madeon' }] }));
  const ed = (await s.getEditionByKey('second-sky/2024-10-05'))!;
  const ev = (id: string, guests: string[], host = 'madeon'): LoggedEvent =>
    ({
      id, name: 'Second Sky', year: 2024, companions: [], editionId: ed.id, updatedAt: '2026-12-15T00:00:00.000Z',
      seen: [{ key: host, name: host, from: 'lineup', guests: guests.map((n) => ({ key: n.toLowerCase(), name: n, from: 'you' })) }],
    }) as any;
  const report = { events: 0, acts: 0, filled: 0 };
  const now = new Date('2026-12-15T00:00:00Z');

  await contributeBack(s, ev('a', ['Porter Robinson']), false, now, report);
  await contributeBack(s, ev('x', ['Nobody'], 'not on lineup'), false, now, report);
  let host = (await s.getEdition(ed.id))!.performances[0];
  assert.deepEqual(host.guests?.map((g) => [g.artistKey, g.verification, g.sources[0].extractor]), [['porter robinson', 'candidate', 'your entry']]);
  assert.equal((await s.getArtist('porter robinson'))?.name, 'Porter Robinson');
  assert.equal((await s.getEdition(ed.id))!.performances.length, 1, 'a guest on an act the edition lacks adds nothing');

  // Two members' events with the same guest: the tally lifts it to verified.
  const tally = new Map<string, Set<string>>();
  tallyTicks(tally, ev('a', ['Porter Robinson']), 'm1');
  tallyTicks(tally, ev('b', ['Porter Robinson']), 'm2');
  const key = [...tally.keys()].find((k) => k.split('\u0000').length === 3)!;
  assert.equal(tally.get(key)!.size, 2);
  assert.equal(await verifyGuestByMemberTicks(s, ed.id, 'madeon', 'porter robinson'), true);
  host = (await s.getEdition(ed.id))!.performances[0];
  assert.equal(host.guests?.[0].verification, 'verified');

  // Undo the verify: back to candidate, and the tally never lifts it again.
  const changes = await s.listEditionChanges(ed.id);
  const verifyChange = changes.find((c) => (c.after as any)?.guestChange?.op === 'verified')!;
  assert.equal((await undoEditionChange(s, ed.id, verifyChange.id, 'owner')).ok, true);
  assert.equal((await s.getEdition(ed.id))!.performances[0].guests?.[0].verification, 'candidate');
  assert.equal(await verifyGuestByMemberTicks(s, ed.id, 'madeon', 'porter robinson'), false);

  // Undo the add: the guest is gone.
  const addChange = changes.find((c) => (c.after as any)?.guestChange?.op === 'added')!;
  assert.equal((await undoEditionChange(s, ed.id, addChange.id, 'owner')).ok, true);
  assert.equal((await s.getEdition(ed.id))!.performances[0].guests, undefined);

  // The owner's own guest is verified straight away.
  await contributeBack(s, ev('o', ['Mother Mother']), true, now, report);
  assert.deepEqual((await s.getEdition(ed.id))!.performances[0].guests?.map((g) => g.verification), ['verified']);
});

// Slice 76.14: an owner review starts with the stored guests plus any setlist.fm found, and sends the new ones.
import { startGuests } from '../src/services/reviewRows.ts';

test('startGuests: stored first (candidates marked), then setlist.fm finds, fresh only when something is new', () => {
  const stored = [pg('porter robinson', 'verified'), pg('mother mother')].map((g) => ({ ...g, name: g.artistKey === 'porter robinson' ? 'Porter Robinson' : 'Mother Mother' }));
  const candidate = { guests: [{ ...pg('porter robinson', 'verified'), name: 'Porter Robinson' }, { ...pg('san holo', 'verified'), name: 'San Holo' }] } as any;
  assert.deepEqual(startGuests({ guests: stored, candidate }), {
    guests: [{ name: 'Porter Robinson' }, { name: 'Mother Mother', candidate: true }, { name: 'San Holo' }],
    fresh: true,
  });
  assert.equal(startGuests({ guests: stored }).fresh, false);
  assert.deepEqual(startGuests({}), { guests: [], fresh: false });
});

// Slice 76.13: a linked event offers the shared lineup's verified guests, one tap each.
import { editionGuests, guestOffers } from '../src/services/editionGuests.ts';

test('editionGuests offers verified guests per act, none from cancelled acts, minus ones you already added', () => {
  const edition = {
    performances: [
      ep('madeon', { guests: [{ ...pg('porter robinson', 'verified'), name: 'Porter Robinson' }, pg('mother mother')] }),
      ep('lane 8', { status: 'cancelled', guests: [pg('x', 'verified')] }),
    ],
  } as any;
  const offers = editionGuests(edition);
  assert.deepEqual(offers.get('madeon'), [{ key: 'porter robinson', name: 'Porter Robinson' }]);
  assert.equal(offers.has('lane 8'), false);
  assert.deepEqual(guestOffers(offers, { key: 'madeon', guests: [{ key: 'porter robinson' }] }), []);
  assert.equal(editionGuests(null).size, 0);
});
