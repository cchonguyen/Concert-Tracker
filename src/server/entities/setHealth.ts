// Data health for set notes, owner only (docs/specs/special-set-types.md): shared acts whose stored set note names no
// set type ("w/ MC Dino", "& Friends", "(Bowling For Soup)", "Set 2", or a show name without "presents" in its quote).
// Listing changes nothing. A fix is one owner tap per act: Clear the note, or keep it as a Named show. Both go
// through setActSet, so each is logged and undoable.
import type { LineupStore } from '../lineup/store/types';
import { setActSet } from '../events/setWrite';
import { setTypeOf } from '../../shared/setTypes';

export interface SetNote {
  editionId: string;
  editionName: string;
  date?: string;
  artistKey: string;
  slotId?: string;
  name: string;
  set: string;
  quote?: string;
}

export type SetNoteFix = 'clear' | 'show';

export async function setNotesToFix(store: LineupStore): Promise<SetNote[]> {
  if (!store.listActSets) return [];
  const rows = (await store.listActSets()).filter((r) => !setTypeOf(r.set, r.quote));
  if (!rows.length) return [];
  const ids = [...new Set(rows.map((r) => r.editionId))];
  const headers = new Map((await store.getEditionHeaders(ids)).map((h) => [h.id, h]));
  return rows
    .map((r) => {
      const h = headers.get(r.editionId);
      return { ...r, editionName: h?.name ?? r.editionId, ...(h?.startDate ? { date: h.startDate } : {}) };
    })
    .sort((a, b) => a.set.localeCompare(b.set) || a.editionName.localeCompare(b.editionName) || a.name.localeCompare(b.name));
}

export async function fixSetNote(
  store: LineupStore,
  input: { editionId: string; artistKey: string; slotId?: string; fix: SetNoteFix },
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const edition = await store.getEdition(input.editionId);
  if (!edition) return { ok: false, status: 404, error: 'That edition was not found.' };
  const act = edition.performances.find((p) => p.artistKey === input.artistKey && (!input.slotId || p.slotId === input.slotId));
  if (!act?.set) return { ok: false, status: 409, error: 'That act has no set note any more.' };
  const set = input.fix === 'clear' ? null : `presents ${act.set.replace(/^\(|\)$/g, '').trim()}`;
  const r = await setActSet(store, input.editionId, { artistKey: input.artistKey, slotId: input.slotId, set }, { role: 'owner' });
  if (!r.ok) return r;
  return { ok: true };
}
