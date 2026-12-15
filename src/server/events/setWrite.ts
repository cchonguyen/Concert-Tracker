// Set an act's set type on the shared edition from the event page (docs/specs/special-set-types.md).
// The owner always writes and may clear. A member fills only an empty set; a different pick on a set act stays on
// the member's own seen act and is not written here. Every write goes through writeEdition (logged, undoable).
// Only wordings that name a set type are accepted: nothing here guesses one.

import { writeEdition, ACT_SET_KEY } from '../canon/editions';
import type { LineupStore } from '../lineup/store/types';
import type { Edition } from '../lineup/types';
import { setTypeOf } from '../../shared/setTypes';

export interface SetChoice {
  artistKey: string;
  slotId?: string;
  set: string | null; // a wording that names a set type, or null to clear (owner only)
}

export type SetWriteResult =
  | { ok: true; applied: true; edition: Edition }
  | { ok: true; applied: false; personal: true }
  | { ok: false; status: number; error: string };

const MAX = 80;

export function cleanSetChoice(body: unknown): SetChoice | string {
  const b = (body ?? {}) as Record<string, unknown>;
  const artistKey = typeof b.artistKey === 'string' ? b.artistKey.trim() : '';
  if (!artistKey) return 'Which act?';
  const slotId = typeof b.slotId === 'string' && b.slotId.trim() ? b.slotId.trim() : undefined;
  if (b.set === null || b.set === '') return { artistKey, slotId, set: null };
  if (typeof b.set !== 'string') return 'That is not a set type.';
  const set = b.set.trim().replace(/\s+/g, ' ');
  if (!set || set.length > MAX || !setTypeOf(set)) return 'That is not a set type on the list.';
  return { artistKey, slotId, set };
}

export async function setActSet(
  store: LineupStore,
  editionId: string,
  choice: SetChoice,
  who: { role: 'owner' | 'member' },
): Promise<SetWriteResult> {
  const edition = await store.getEdition(editionId);
  if (!edition) return { ok: false, status: 404, error: 'That edition was not found.' };
  const idx = edition.performances.findIndex(
    (p) => p.artistKey === choice.artistKey && (!choice.slotId || p.slotId === choice.slotId),
  );
  if (idx < 0) return { ok: false, status: 404, error: 'That act is not on the shared lineup.' };
  const act = edition.performances[idx];
  const owner = who.role === 'owner';
  if (!owner && choice.set === null) return { ok: false, status: 403, error: 'Only the owner can clear a shared set type.' };
  // A member's pick on an act that already has a set stays on their own event.
  if (!owner && act.set && act.set !== choice.set) return { ok: true, applied: false, personal: true };
  if ((act.set ?? null) === choice.set) return { ok: true, applied: true, edition };
  const performances = edition.performances.map((p, i) => {
    if (i !== idx) return p;
    const next = { ...p };
    if (choice.set) next.set = choice.set;
    else delete next.set;
    return next;
  });
  const next: Edition = { ...edition, performances, updatedAt: new Date().toISOString() };
  const ref = { artistKey: act.artistKey, ...(act.slotId ? { slotId: act.slotId } : {}) };
  await writeEdition(store, {
    edition: next,
    actor: owner ? 'owner' : 'member',
    reason: owner ? 'set type' : 'member set type',
    extra: { before: { [ACT_SET_KEY]: { ...ref, set: act.set ?? null } }, after: { [ACT_SET_KEY]: { ...ref, set: choice.set } } },
  });
  return { ok: true, applied: true, edition: next };
}
