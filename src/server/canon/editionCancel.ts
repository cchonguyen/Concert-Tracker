// Marks a shared edition as cancelled, or clears the mark (migration 0084, .spec/plans/data-hygiene.md).
// A cancelled edition keeps its facts and status; it is only left out of suggestions and auto-linking.
// The change goes through writeEdition, so it is logged in edition_changes and can be undone.
import type { LineupStore } from '../lineup/store/types';
import type { Edition } from '../lineup/types';
import { writeEdition } from './editions';

export type CancelResult = { ok: true; changed: boolean; changeId: string | null; edition: Edition } | { ok: false; reason: 'unknown' };

export async function setEditionCancelled(
  store: LineupStore,
  input: { editionId: string; cancelled: boolean; actor: string; reason?: string },
): Promise<CancelResult> {
  const headerOnly = Boolean(store.getEditionHeader && store.updateEditionHeader);
  const raw = headerOnly ? await store.getEditionHeader!(input.editionId) : await store.getEdition(input.editionId);
  const existing: Edition | null = raw ? ('performances' in raw ? (raw as Edition) : { ...raw, performances: [] }) : null;
  if (!existing) return { ok: false, reason: 'unknown' };
  if (!!existing.cancelled === input.cancelled) return { ok: true, changed: false, changeId: null, edition: existing };
  const edition: Edition = { ...existing, cancelled: input.cancelled ? true : null, updatedAt: new Date().toISOString() };
  const result = await writeEdition(store, {
    edition,
    before: existing,
    ...(headerOnly ? { headerOnly: true } : {}),
    actor: input.actor,
    reason: input.reason ?? (input.cancelled ? 'marked cancelled by owner' : 'cancelled mark cleared by owner'),
  });
  return { ok: true, changed: result.changed, changeId: result.change?.id ?? null, edition };
}
