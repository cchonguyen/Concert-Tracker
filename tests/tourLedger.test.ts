import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ledgerBadges, ledgerLegs, linkBadges, tourLedgerYears } from '../src/components/tourLedgerRows.ts';
import type { CanonicalEditionSummary } from '../src/server/entities/canonicalManage.ts';
import { FileLineupStore } from '../src/server/lineup/store/fileStore.ts';
import { isMissingNightPayload, missingNightEdition, missingNightUpdate } from '../src/server/tours/missingNight.ts';
import express from 'express';
import { rm } from 'node:fs/promises';
import { dispatch } from './helpers/testApp.ts';
import { eventsRouter } from '../src/server/events/routes.ts';
import { newEventFromEdition } from '../src/server/events/service.ts';
import { tourRouter } from '../src/server/tours/routes.ts';
import { runAsMember } from '../src/server/auth/requestScope.ts';
import type { PipelineDeps } from '../src/server/lineup/pipeline.ts';
import { fakeFetcher } from './fakes.ts';
import { missingNightLine } from '../src/services/adminInbox.ts';
import type { Edition } from '../src/server/lineup/types.ts';

function night(over: Partial<CanonicalEditionSummary>): CanonicalEditionSummary {
  return {
    id: 'ed', key: 'k', seriesSlug: 's', seriesName: 'Tour', seriesBrand: null, seriesKind: 'tour', seriesCity: null,
    seriesRegion: null, seriesCountry: null, year: 2026, name: 'Night', startDate: '2026-10-03', endDate: null,
    venue: 'Shrine', city: 'Los Angeles', region: null, country: null, status: 'provisional', weekends: [],
    performanceCount: 1, ...over,
  } as CanonicalEditionSummary;
}

test('nights are grouped by year and sorted by date, undated last', () => {
  const groups = tourLedgerYears([
    night({ id: 'c', startDate: null, year: 2026 }),
    night({ id: 'b', startDate: '2026-11-01', year: 2026 }),
    night({ id: 'a', startDate: '2025-06-01', year: 2025 }),
    night({ id: 'd', startDate: '2026-10-03', year: 2026 }),
  ]);
  assert.deepEqual(groups.map((g) => g.year), [2025, 2026]);
  assert.deepEqual(groups[1].rows.map((r) => r.id), ['d', 'b', 'c']);
});

test('the ledger flags only what is missing, and guesses nothing', () => {
  assert.deepEqual(ledgerBadges({ city: 'Chicago', startDate: '2026-10-03' }), []);
  assert.deepEqual(ledgerBadges({ city: null, startDate: '2026-10-03' }), ['Missing city']);
  assert.deepEqual(ledgerBadges({ city: 'Dublin', startDate: null }), ['Missing date']);
});

// A festival placeholder on a tour, linked to a festival edition by the owner (docs/specs/tour-ingestion-v1.md, Feature 3).
test('an open placeholder links once to a festival edition outside the tour', async () => {
  const store = new FileLineupStore(await mkdtemp(path.join(tmpdir(), 'tour-ledger-')));
  const festival: Edition = {
    id: 'ed-zedd-2024',
    key: 'zedd-in-the-park/2024-09-06',
    seriesSlug: 'zedd-in-the-park',
    seriesKind: 'festival',
    year: 2024,
    name: 'Zedd in the Park 2024',
    startDate: '2024-09-06',
    endDate: '2024-09-07',
    venue: 'Los Angeles State Historic Park',
    city: 'Los Angeles',
    status: 'verified',
    updatedAt: '2026-01-01T00:00:00.000Z',
    performances: [],
  };
  await store.upsertEdition(festival);
  const placeholder = {
    id: 'link-zedd',
    series_slug: 'zedd-telos-tour',
    edition_id: null,
    stop_type: 'festival_slot',
    leg_name: null,
    weekends: [],
    placeholder_date: '2026-09-06',
    placeholder_end_date: null,
    placeholder_event_name: 'Zedd in the Park',
    placeholder_city: 'Los Angeles',
    placeholder_region: null,
    placeholder_country: 'US',
    placeholder_key: 'zedd in the park|2026-09-06',
    status: 'scheduled',
    source_url: null,
    notes: null,
    needs_location_review: false,
    import_batch_id: null,
    created_at: '2026-01-01T00:00:00.000Z',
  };
  await store.commitTourBatch({ links: [placeholder as never] });
  assert.equal((await store.listTourLinks('zedd-telos-tour')).filter((l) => !l.edition_id).length, 1);

  const linked = await store.linkTourPlaceholder('link-zedd', 'ed-zedd-2024');
  assert.equal(linked.edition_id, 'ed-zedd-2024');
  await assert.rejects(store.linkTourPlaceholder('link-zedd', 'ed-zedd-2024'), /already linked|not an open placeholder/);
});

// A missing-night report (docs/specs/tour-ingestion-v1.md, Feature 3): the owner adds the night to the tour, or as its own show.
test('a missing-night report becomes a provisional edition, on the tour or as its own show', () => {
  const payload = { seriesSlug: 'max-styler-2026-world-tour', date: '2026-10-04', venueText: 'Shrine Expo Hall' };
  assert.equal(isMissingNightPayload(payload), true);
  assert.equal(isMissingNightPayload({ ...payload, date: 'Oct 4' }), false, 'a report needs an exact date');
  const now = new Date('2026-11-28T22:00:00Z');
  const tour = missingNightEdition({ payload, mode: 'tour', name: 'Max Styler at Shrine', id: 'ed-n1', now });
  assert.equal(tour.status, 'provisional');
  assert.equal(tour.seriesSlug, 'max-styler-2026-world-tour');
  assert.equal(tour.seriesKind, 'tour');
  assert.equal(tour.startDate, '2026-10-04');
  assert.equal(tour.venue, 'Shrine Expo Hall');
  const own = missingNightEdition({ payload, mode: 'own', name: 'Max Styler at Shrine', id: 'ed-n2', now });
  assert.equal(own.seriesSlug, undefined, 'its own show is outside the tour');
  assert.equal(own.seriesKind, undefined);
});

test('the inbox line names the series, date and venue, and nothing personal', () => {
  const line = missingNightLine({ id: 'r1', kind: 'tour_stop', status: 'open', payload: { seriesSlug: 'max-styler-2026-world-tour', date: '2026-10-04', venueText: 'Shrine' }, createdAt: '2026-11-28' } as never);
  assert.equal(line, 'max styler 2026 world tour · 2026-10-04 · Shrine');
});

test('the night a correction made moves into the tour on "Add to tour", or keeps its series as its own show', () => {
  const payload = { seriesSlug: 'max-styler-2026-world-tour', date: '2026-10-04', venueText: 'Shrine Expo Hall' };
  const made: Edition = {
    id: 'ed-made', key: 'max-styler-at-shrine-expo-hall/2026-10-04', seriesSlug: 'max-styler-at-shrine-expo-hall', year: 2026,
    name: 'Max Styler at Shrine Expo Hall', startDate: '2026-10-04', venue: 'Shrine Expo Hall', city: 'Los Angeles',
    status: 'provisional', performances: [], updatedAt: '2026-11-28T00:00:00.000Z',
  };
  const now = new Date('2026-11-29T00:00:00.000Z');
  const tour = missingNightUpdate({ edition: made, payload, mode: 'tour', name: 'Max Styler at Shrine, night 2', now });
  assert.equal(tour.seriesSlug, 'max-styler-2026-world-tour');
  assert.equal(tour.seriesKind, 'tour');
  assert.equal(tour.venue, 'Shrine Expo Hall');
  assert.equal(tour.status, 'provisional');
  assert.equal(tour.id, 'ed-made');
  const own = missingNightUpdate({ edition: made, payload, mode: 'own', name: 'Max Styler at Shrine', now });
  assert.equal(own.seriesSlug, 'max-styler-at-shrine-expo-hall');
  assert.equal(own.name, 'Max Styler at Shrine');
});

test('a correction to a date off the tour links the show to a new provisional night, and "Add to tour" puts that night on the tour', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'off-tour-'));
  try {
    const store = new FileLineupStore(dir);
    const tourNight: Edition = {
      id: 'ed-tour', key: 'max-styler-2026-world-tour/2026-10-03', seriesSlug: 'max-styler-2026-world-tour', seriesKind: 'tour',
      year: 2026, name: 'Max Styler at Shrine Expo Hall', startDate: '2026-10-03', venue: 'Shrine Expo Hall', city: 'Los Angeles',
      region: 'CA', country: 'US', subjectKey: 'max styler', status: 'provisional', performances: [], updatedAt: '2026-11-01T00:00:00.000Z',
    };
    await store.upsertEdition(tourNight);
    const show = newEventFromEdition('Max Styler at the Shrine', tourNight, new Date('2026-11-28T12:00:00Z'));
    await store.putEvent(show);
    const deps: PipelineDeps = {
      store, fetcher: fakeFetcher({}).fetcher, adapters: [], lateAdapters: [], gemini: null, quota: null, search: null,
      now: () => new Date('2026-11-28T12:00:00Z'),
    };
    const memberApp = express();
    memberApp.use(express.json());
    memberApp.use('/api', eventsRouter(deps, {} as any, []));
    const res = await dispatch(memberApp, { method: 'POST', url: `/api/events/${show.id}/change-date`, body: { date: '2026-10-04' } });
    assert.equal(res.status, 200, res.body);
    const linkedId = res.json().event.editionId as string;
    assert.ok(linkedId && linkedId !== 'ed-tour', 'the show links to a new night');
    const made = await store.getEdition(linkedId);
    assert.equal(made?.status, 'provisional');
    assert.equal(made?.startDate, '2026-10-04');
    assert.equal(made?.venue, 'Shrine Expo Hall');
    assert.equal(made?.city, 'Los Angeles');
    assert.equal(made?.country, undefined, 'a member correction carries no country');
    const [row] = await store.listReviewItems({ status: 'open', kind: 'tour_stop' });
    assert.equal(row.editionId, linkedId);
    assert.equal(row.eventId, show.id);

    const ownerApp = express();
    ownerApp.use(express.json());
    ownerApp.use((_req, _res, next) => runAsMember({ role: 'owner', uid: 'u0' } as any, store as any, next));
    ownerApp.use('/api', tourRouter(store));
    const add = await dispatch(ownerApp, { method: 'POST', url: `/api/manage/canonical/tours/review/${row.id}/add-night`, body: { mode: 'tour', name: 'Max Styler at Shrine Expo Hall' } });
    assert.equal(add.status, 200, add.body);
    const after = await store.getEdition(linkedId);
    assert.equal(after?.seriesSlug, 'max-styler-2026-world-tour');
    assert.equal(after?.seriesKind, 'tour');
    assert.equal((await store.getEvent(show.id))?.editionId, linkedId, 'the show still points at the same night');
    assert.equal((await store.listReviewItems({ status: 'open', kind: 'tour_stop' })).length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('nights group by the leg their tour link names, and nights with no leg come last', () => {
  const rows = [night({ id: 'a' }), night({ id: 'b' }), night({ id: 'c' })];
  const legs = ledgerLegs(rows, new Map([['a', { leg_name: 'North America' }], ['c', { leg_name: 'North America' }], ['b', { leg_name: null }]]));
  assert.deepEqual(legs.map((l) => [l.leg, l.rows.map((r) => r.id)]), [['North America', ['a', 'c']], [null, ['b']]]);
});

test('link badges: status as the file said, a link reused at another venue, and the latest import', () => {
  const link = (over: Record<string, unknown>) => ({ edition_id: null, status: 'scheduled', source_url: null, import_batch_id: null, created_at: '2026-11-01', ...over }) as never;
  const links = [
    link({ edition_id: 'a', status: 'postponed', source_url: 'https://ra.co/events/1', import_batch_id: 'b1', created_at: '2026-11-01' }),
    link({ edition_id: 'b', source_url: 'https://ra.co/events/1', import_batch_id: 'b2', created_at: '2026-11-28' }),
  ];
  const venues = new Map([['a', 'Shrine'], ['b', 'Red Rocks']]);
  assert.deepEqual(linkBadges({ id: 'a', venue: 'Shrine' }, links, (id) => venues.get(id)), ['Postponed', 'Recycled link']);
  assert.deepEqual(linkBadges({ id: 'b', venue: 'Red Rocks' }, links, (id) => venues.get(id)), ['Recycled link', 'New from import']);
  assert.deepEqual(linkBadges({ id: 'z', venue: null }, links, () => null), [], 'a night with no link shows no link badge');
});
