import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupProposalInput, withProposals, type CollaborationRecord } from '../src/server/entities/collaborations.ts';
import type { ReviewQueueItem } from '../src/server/lineup/types.ts';

const verified = (alias: string, partners: string[]): CollaborationRecord => ({
  alias,
  aliasNormalized: alias.toLowerCase(),
  canonicalName: partners.join(' b2b '),
  partners,
});

const proposal = (id: string, kind: ReviewQueueItem['kind'], payload: Record<string, unknown>): ReviewQueueItem => ({
  id,
  kind,
  payload,
  status: 'open',
  createdAt: '2026-12-01T00:00:00.000Z',
});

test('groupProposalInput trims, drops empty partners and de-duplicates by name', () => {
  const out = groupProposalInput({ alias: '  Kx5 ', partners: [' Kaytranada ', '', 'kaytranada', ' Kx ', 'Kx'] });
  assert.deepEqual(out, { alias: 'Kx5', partners: ['Kaytranada', 'Kx'] });
});

test('groupProposalInput throws on a missing alias', () => {
  assert.throws(() => groupProposalInput({ alias: '   ', partners: ['A', 'B'] }), /Alias moniker name is required\./);
  assert.throws(() => groupProposalInput({ partners: ['A', 'B'] }), /Alias moniker name is required\./);
});

test('groupProposalInput throws when fewer than two partners remain', () => {
  const msg = /At least two partners are required for a collaboration\./;
  assert.throws(() => groupProposalInput({ alias: 'X', partners: ['A', ' ', 'a'] }), msg);
  assert.throws(() => groupProposalInput({ alias: 'X', partners: 'A' }), msg);
});

test('groupProposalInput caps alias at 200 chars, partners at 12 items of 200 chars', () => {
  const long = 'a'.repeat(300);
  const many = Array.from({ length: 20 }, (_, i) => `Artist ${i}`);
  const out = groupProposalInput({ alias: long, partners: [long, ...many] });
  assert.equal(out.alias.length, 200);
  assert.equal(out.partners.length, 12);
  assert.equal(out.partners[0].length, 200);
});

test('withProposals marks verified rows and adds open proposals as provisional', () => {
  const rows = withProposals(
    [verified('Zeta Duo', ['Z1', 'Z2'])],
    [proposal('p1', 'group_project', { alias: 'Alpha', partners: ['A1', 'A2'] })],
  );
  assert.deepEqual(
    rows.map((r) => [r.alias, r.status]),
    [
      ['Alpha', 'provisional'],
      ['Zeta Duo', 'verified'],
    ],
  );
  const added = rows[0];
  assert.equal(added.proposalId, 'p1');
  assert.equal(added.aliasNormalized, 'alpha');
  assert.equal(added.canonicalName, 'A1 b2b A2');
  assert.deepEqual(added.partners, ['A1', 'A2']);
});

test('withProposals skips a proposal whose alias is already verified', () => {
  const rows = withProposals(
    [verified('Kx5', ['Kaytranada', 'Kx'])],
    [proposal('p2', 'group_project', { alias: 'kx5', partners: ['Other', 'Pair'] })],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'verified');
});

test('withProposals ignores items of other kinds', () => {
  const rows = withProposals([], [proposal('p3', 'lineup_proposal', { alias: 'Nope', partners: ['A', 'B'] })]);
  assert.deepEqual(rows, []);
});
